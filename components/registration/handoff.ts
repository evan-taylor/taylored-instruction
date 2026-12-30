/** Where checkout keeps the order just placed, with its request key, for this tab. */
export const STORED_ORDER = "registration-order";

function storedRequestKey(orderId: string): string | undefined {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORED_ORDER) ?? "null");
    return stored?.orderId === orderId ? stored.requestKey : undefined;
  } catch {
    // Storage is blocked or unreadable, so there is no usable key.
  }
}

/**
 * Forgets one order on this device: the server ends its hand-off for good and
 * this tab drops the request key. Returns whether the server recorded it.
 */
export async function forgetOrder(orderId: string) {
  const requestKey = storedRequestKey(orderId);
  const response = await fetch("/api/registration/handoff", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId, requestKey }),
  });
  if (response.ok && requestKey) {
    sessionStorage.removeItem(STORED_ORDER);
  }
  return response.ok;
}

/**
 * Asks the server for this browser's short-lived pass to the order just
 * reserved, so the success page can open it without a sign-in code. A
 * failure only means the portal asks for the usual sign-in.
 */
export async function rememberOrderInBrowser(order: {
  orderId: string;
  requestKey: string;
}) {
  try {
    await fetch("/api/registration/handoff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: order.orderId,
        requestKey: order.requestKey,
      }),
    });
  } catch {
    // The portal falls back to the email sign-in.
  }
}
