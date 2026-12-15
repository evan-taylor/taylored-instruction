/**
 * The checkout browser's short-lived pass to one order in the portal. The
 * cookie holds the order id and a random token; the backend keeps only the
 * token's hash.
 */
export const HANDOFF_COOKIE = "ti_order_access";
export const HANDOFF_TTL_MS = 60 * 60_000;
/** 32 random bytes, base64url without padding. */
export const HANDOFF_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export function handoffCookieValue(orderId: string, token: string) {
  return `${orderId}.${token}`;
}

export function parseHandoffCookie(value: string | undefined) {
  const [orderId, token, ...rest] = (value ?? "").split(".");
  if (!(orderId && token && rest.length === 0 && HANDOFF_TOKEN.test(token))) {
    return null;
  }
  return { orderId, token };
}
