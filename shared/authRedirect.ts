export const LOGIN_PATH = "/login";
export const REDIRECT_PARAM = "redirectTo";
export const DEFAULT_SIGNED_IN_PATH = "/my-account";

const MAX_REDIRECT_LENGTH = 2048;
const MAX_DECODE_PASSES = 3;
const WHITESPACE = /\s/u;
const LAST_CONTROL_CODE = 0x1f;
const DELETE_CODE = 0x7f;
const PROBE_ORIGIN = "https://redirect.invalid";
const TRAILING_SLASH = /\/$/u;

const hasControlCharacter = (value: string) =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= LAST_CONTROL_CODE || code === DELETE_CODE;
  });

/** `allowSpaces` admits decoded spaces such as "?q=a%20b" once decoded. */
const isSingleSlashPath = (value: string, allowSpaces: boolean) =>
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("\\") &&
  !hasControlCharacter(value) &&
  (allowSpaces || !WHITESPACE.test(value));

const ENCODED_ASCII = /%([0-7][0-9a-f])/giu;
const HEX_RADIX = 16;

/**
 * Decodes only percent-encoded ASCII, the range that can turn a path into
 * "//host" or "/\\host". Literal "%" signs and other bytes are left alone.
 */
const decodeAscii = (value: string) =>
  value.replace(ENCODED_ASCII, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, HEX_RADIX))
  );

const decodeFully = (value: string) => {
  let current = value;
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    const next = decodeAscii(current);
    if (next === current) {
      return current;
    }
    current = next;
  }
  return decodeAscii(current) === current ? current : null;
};

const isLoginPath = (pathname: string) =>
  pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`);

/**
 * Returns `value` when it is a same-origin path to send someone to after
 * sign-in, or null. Only a single leading "/" is accepted: protocol-relative
 * URLs, schemes, backslashes, whitespace, and percent-encoded forms of those
 * are refused, as is the login page itself.
 */
export function safeRedirectPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_REDIRECT_LENGTH) {
    return null;
  }
  if (!isSingleSlashPath(value, false)) {
    return null;
  }
  const decoded = decodeFully(value);
  if (decoded === null || !isSingleSlashPath(decoded, true)) {
    return null;
  }
  const url = new URL(value, PROBE_ORIGIN);
  if (url.origin !== PROBE_ORIGIN || isLoginPath(url.pathname)) {
    return null;
  }
  return value;
}

/** Where to go after signing in, given the login page's redirect param. */
export function signedInDestination(value: unknown): string {
  return safeRedirectPath(value) ?? DEFAULT_SIGNED_IN_PATH;
}

/** The login URL that returns the user to `path` (path plus query) afterwards. */
export function loginHref(path: string | null | undefined): string {
  const destination = safeRedirectPath(path);
  if (!destination || destination === DEFAULT_SIGNED_IN_PATH) {
    return LOGIN_PATH;
  }
  return `${LOGIN_PATH}?${new URLSearchParams({ [REDIRECT_PARAM]: destination })}`;
}

/** Where Convex Auth sends someone back after OAuth: a safe path on SITE_URL. */
export function oauthReturnUrl(
  siteUrl: string | undefined,
  redirectTo: string
) {
  const path = safeRedirectPath(redirectTo);
  if (!path) {
    throw new Error(`Invalid redirectTo: ${redirectTo}`);
  }
  const base = siteUrl?.replace(TRAILING_SLASH, "");
  if (!base) {
    throw new Error("SITE_URL is not set");
  }
  return `${base}${path}`;
}
