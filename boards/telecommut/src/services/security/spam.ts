export function isHoneypotTripped(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

export function isPlausibleEmail(value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }

  const email = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function sanitizeFreeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim().slice(0, maxLength);
}

/** Link spam: a message with this many links or more is dropped (real messages rarely have more than one or two). */
export const MAX_LINKS = 3;

export function isLinkSpam(text: string): boolean {
  return (text.match(/https?:\/\/|www\./gi) ?? []).length >= MAX_LINKS;
}

/** A message shorter than this is not a real enquiry. */
export const MIN_MESSAGE_LENGTH = 20;
