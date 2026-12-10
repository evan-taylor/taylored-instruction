const abnormalClosureCode = 1006;

type CloseHandler = (event: Pick<CloseEvent, "code" | "reason">) => void;

// Stands in for a socket the browser refused to construct, so the Convex client
// sees an ordinary failed connection and backs off instead of throwing.
class RefusedWebSocket {
  onclose: CloseHandler | null = null;
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onopen: (() => void) | null = null;
  private closed = false;

  constructor() {
    setTimeout(() => this.close(), 0);
  }

  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.onclose?.({ code: abnormalClosureCode, reason: "" });
  }

  send() {
    throw new Error("WebSocket is unavailable");
  }
}

/**
 * Wraps a WebSocket constructor so a browser that blocks WebSockets (privacy
 * extensions, embedded browsers, strict safety policies) gets the Convex
 * client's reconnect backoff and offline banner instead of a page-level crash.
 */
export const tolerateBlockedWebSocket = (
  NativeWebSocket: typeof WebSocket
): typeof WebSocket =>
  new Proxy(NativeWebSocket, {
    construct(target, args) {
      try {
        return Reflect.construct(target, args);
      } catch {
        return new RefusedWebSocket();
      }
    },
  });
