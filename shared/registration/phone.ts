import { ConvexError } from "convex/values";

const PHONE_CHARACTERS = /^\+?[\d\s().-]+$/u;
const NON_DIGITS = /\D/gu;
const NANP = /^[2-9]\d{2}[2-9]\d{6}$/u;
const DIALABLE = /[^\d+]/gu;

export const PHONE_REQUIRED = "Enter a phone number";
export const PHONE_INVALID = "Enter a 10-digit US phone number";

/**
 * A US phone number as E.164 (`+15035551234`), or undefined when the value
 * isn't one. Punctuation and a leading 1 or +1 are tolerated.
 */
export function parseUsPhone(value: string | undefined) {
  const trimmed = value?.trim() ?? "";
  if (!PHONE_CHARACTERS.test(trimmed)) {
    return;
  }
  const digits = trimmed.replace(NON_DIGITS, "");
  const national =
    digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return NANP.test(national) ? `+1${national}` : undefined;
}

/** Why a required phone number can't be accepted, or undefined when it can. */
export function phoneProblem(value: string | undefined) {
  if (!value?.trim()) {
    return PHONE_REQUIRED;
  }
  return parseUsPhone(value) ? undefined : PHONE_INVALID;
}

/** A required US phone number, normalized to E.164. */
export function requireUsPhone(value: string | undefined, whose?: string) {
  const parsed = parseUsPhone(value);
  if (!parsed) {
    const problem = phoneProblem(value) ?? PHONE_INVALID;
    throw new ConvexError(whose ? `${problem} for ${whose}` : problem);
  }
  return parsed;
}

/** `(503) 555-1234` for a US number; anything older is shown as entered. */
export function formatPhone(value: string) {
  const parsed = parseUsPhone(value);
  if (!parsed) {
    return value.trim();
  }
  return `(${parsed.slice(2, 5)}) ${parsed.slice(5, 8)}-${parsed.slice(8)}`;
}

/** A `tel:` link for a stored phone number. */
export function phoneHref(value: string) {
  return `tel:${parseUsPhone(value) ?? value.replace(DIALABLE, "")}`;
}
