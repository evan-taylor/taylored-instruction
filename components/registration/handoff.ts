/** Where checkout keeps the order just placed, with its request key, for this tab. */
export const STORED_ORDER = "registration-order";

/** Drops the stored request key so this tab can't open the order again. */
export function forgetStoredOrder(orderId: string) {
  try {
    const stored = sessionStorage.getItem(STORED_ORDER);
    if (stored && JSON.parse(stored)?.orderId === orderId) {
      sessionStorage.removeItem(STORED_ORDER);
    }
  } catch {
    // Storage is blocked or unreadable, so there is no usable key to drop.
  }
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
