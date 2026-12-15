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
