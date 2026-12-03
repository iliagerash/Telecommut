import { bindings } from "@/lib/env";

const IMAGE_PREFIXES = ["/images/candidates/", "/images/employers/"] as const;

function encodePathSegments(input: string): string {
  return input
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function buildMediaUrlFromKey(key: string): string {
  const encoded = encodePathSegments(key);
  return encoded.startsWith("/") ? encoded : `/${encoded}`;
}

/** The R2 object key for a media key ("images/candidates/12-1700000000.jpg"); throws on anything odd. */
export function resolveMediaKey(key: string): string {
  const normalized = key
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .join("/");

  if (!normalized || normalized.includes("..") || normalized.includes("\\")) {
    throw new Error("Invalid media key");
  }

  return normalized;
}

export async function putMedia(key: string, body: ArrayBuffer, contentType: string): Promise<void> {
  await bindings().FILES.put(resolveMediaKey(key), body, { httpMetadata: { contentType } });
}

export async function deleteMedia(key: string): Promise<void> {
  try {
    await bindings().FILES.delete(resolveMediaKey(key));
  } catch {
    // A missing or invalid key is not an error for the caller.
  }
}

export function extractMediaKeyFromUrl(value: string | null | undefined): string | null {
  if (!value || typeof value !== "string") {
    return null;
  }

  const normalized = value.trim();
  let pathname = normalized;
  if (pathname.startsWith("http://") || pathname.startsWith("https://")) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return null;
    }
  }

  const matchingPrefix = IMAGE_PREFIXES.find((prefix) => pathname.startsWith(prefix));
  if (matchingPrefix) {
    const encodedKey = pathname.slice(1);
    if (!encodedKey) {
      return null;
    }

    try {
      return encodedKey
        .split("/")
        .map((segment) => decodeURIComponent(segment))
        .join("/");
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveImageExtension(contentType: string): string | null {
  const normalized = contentType.trim().toLowerCase();
  if (normalized === "image/jpeg" || normalized === "image/jpg") {
    return "jpg";
  }
  if (normalized === "image/png") {
    return "png";
  }
  if (normalized === "image/gif") {
    return "gif";
  }
  if (normalized === "image/webp") {
    return "webp";
  }

  return null;
}
