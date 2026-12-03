import { defineMiddleware } from "astro:middleware";

import { getSession, sameOrigin } from "@/auth";
import { ADMIN_HEADERS } from "@/lib/admin/auth";
import { cacheProfile, mayHaveAds } from "@/lib/cache-profile";
import { readBool } from "@/lib/env";
import { getAllowedRolesForPath, hasRoleAccess, resolveUserRoleFromRecord } from "@/auth/authorization";
import { logError, logInfo } from "@/services/observability/logger";

export const onRequest = defineMiddleware(async (context, next) => {
  const start = Date.now();
  const requestId = crypto.randomUUID();

  context.locals.requestId = requestId;
  // Whether pages carry AdSense slots at all; the Worker's ad gate (packages/traffic) decides per request and strips them.
  context.locals.showAds = readBool("SHOW_ADS");

  try {
    const allowedRoles = getAllowedRolesForPath(context.url.pathname);
    if (allowedRoles) {
      const session = await getSession(context.request);
      if (!session?.session?.id) {
        const next = encodeURIComponent(context.url.pathname);
        return context.redirect(`/auth/login?next=${next}`, 302);
      }

      if (!session.user.onboardedAt) {
        return context.redirect(`/auth/welcome?next=${encodeURIComponent(context.url.pathname)}`, 302);
      }

      const userRecord = session.user as Record<string, unknown>;
      const role = resolveUserRoleFromRecord(userRecord);

      if (context.url.pathname === "/admin" || context.url.pathname.startsWith("/admin/")) {
        // Every POST to /admin must come from this site (its Origin, or Sec-Fetch-Site).
        if (context.request.method !== "GET" && context.request.method !== "HEAD" && !sameOrigin(context.request)) {
          return new Response("Forbidden: cross-origin request", { status: 403, headers: ADMIN_HEADERS });
        }
        context.locals.admin = session.user.email;
      }

      if (!hasRoleAccess(context.url.pathname, role)) {
        logInfo("request.forbidden", {
          requestId,
          path: context.url.pathname,
          role,
          requiredRoles: allowedRoles,
        });

        return context.redirect("/errors/403", 302);
      }
    }

    const response = await next();

    logInfo("request.completed", {
      requestId,
      method: context.request.method,
      path: context.url.pathname,
      status: response.status,
      durationMs: Date.now() - start,
    });

    // The Worker entry reads these internal headers (and removes them): the page cache contract
    // and the "this page has ad slots" marker for the ad gate.
    if (context.request.method === "GET" && !response.headers.has("set-cookie")) {
      const profile = cacheProfile(context.url.pathname);
      if (profile && [200, 404, 410].includes(response.status)) {
        response.headers.set("x-jl-cache", `${profile.maxAge},${profile.swr}`);
        response.headers.set("x-jl-tags", profile.tags.join(","));
      }
      if (context.locals.showAds && mayHaveAds(context.url.pathname)) response.headers.set("x-jl-ads", "1");
    }

    if (context.url.pathname === "/admin" || context.url.pathname.startsWith("/admin/")) {
      for (const [name, value] of Object.entries(ADMIN_HEADERS)) response.headers.set(name, value);
    }

    response.headers.set("x-request-id", requestId);
    return response;
  } catch (error) {
    if (error instanceof Response) {
      error.headers.set("x-request-id", requestId);
      return error;
    }

    logError("request.failed", {
      requestId,
      method: context.request.method,
      path: context.url.pathname,
      durationMs: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
    });

    throw error;
  }
});
