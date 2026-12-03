import { betterAuth, generateId } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import bcrypt from "bcryptjs";

import { getDb } from "@/db";
import * as schema from "@/db/schema";
import { readBool, readEnv, requiredEnv } from "@/lib/env";
import {
  resetPasswordTemplate,
  sendMail,
  verifyEmailTemplate,
} from "@/services/mail";

function parseTrustedOrigins(): string[] {
  const configured = readEnv("BETTER_AUTH_TRUSTED_ORIGINS");
  if (!configured) {
    return [requiredEnv("BETTER_AUTH_URL")];
  }

  return configured
    .split(",")
    .map((origin: string) => origin.trim())
    .filter(Boolean);
}

function parsePositiveIntEnv(name: string, defaultValue: number): number {
  const value = readEnv(name);
  if (!value) {
    return defaultValue;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer setting: ${name}`);
  }

  return parsed;
}

export function createAuth(options: { db?: ReturnType<typeof getDb> } = {}) {
  const appName = "Telecommut";
  const requireEmailVerification = readBool("BETTER_AUTH_REQUIRE_EMAIL_VERIFICATION", true);
  const db = options.db ?? getDb();

  return betterAuth({
    appName,
    baseURL: requiredEnv("BETTER_AUTH_URL"),
    secret: requiredEnv("BETTER_AUTH_SECRET"),
    trustedOrigins: parseTrustedOrigins(),
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
      camelCase: true,
    }),
    advanced: {
      database: {
        generateId: ({ model, size }: { model: string; size?: number }) =>
          model === "user" ? false : generateId(size),
      },
    },
    user: {
      modelName: "authUsers",
      additionalFields: {
        role: {
          type: "string",
          defaultValue: "candidate",
          input: true,
        },
        subscribe: {
          type: "number",
          defaultValue: 0,
          input: true,
        },
        subscribePartners: {
          type: "number",
          defaultValue: 0,
          input: true,
        },
        candidatePhoto: {
          type: "string",
          defaultValue: "",
          input: false,
        },
        companyLogo: {
          type: "string",
          defaultValue: "",
          input: false,
        },
      },
    },
    session: {
      modelName: "authSessions",
    },
    account: {
      modelName: "authAccounts",
    },
    verification: {
      modelName: "authVerifications",
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: parsePositiveIntEnv("BETTER_AUTH_VERIFY_TOKEN_TTL_SECONDS", 3600),
      sendVerificationEmail: async ({ user, url }) => {
        const template = verifyEmailTemplate({
          appName,
          actionUrl: url,
          recipientEmail: user.email,
        });

        await sendMail({
          to: user.email,
          subject: template.subject,
          text: template.text,
          html: template.html,
        });
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      password: {
        // New and reset passwords use better-auth's own hash. Laravel's bcrypt hashes
        // ($2y$, migrated as they are) are still accepted until the next reset.
        hash: async (password: string): Promise<string> => hashPassword(password),
        verify: async ({ hash, password }: { hash: string; password: string }): Promise<boolean> => {
          if (hash.startsWith("$2")) {
            return bcrypt.compare(password, hash.startsWith("$2y$") ? `$2b$${hash.slice(4)}` : hash);
          }
          return verifyPassword({ hash, password });
        },
      },
      resetPasswordTokenExpiresIn: parsePositiveIntEnv("BETTER_AUTH_RESET_TOKEN_TTL_SECONDS", 3600),
      sendResetPassword: async ({ user, url }) => {
        const template = resetPasswordTemplate({
          appName,
          actionUrl: url,
          recipientEmail: user.email,
        });

        await sendMail({
          to: user.email,
          subject: template.subject,
          text: template.text,
          html: template.html,
        });
      },
    },
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
