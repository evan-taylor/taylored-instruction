import { BaseConvexClient } from "convex/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tolerateBlockedWebSocket } from "@/lib/convex-websocket";

class BlockedWebSocket {
  constructor() {
    throw new DOMException(
      "WebSocket is disabled by browser safety policy",
      "SecurityError"
    );
  }
}

const blocked = BlockedWebSocket as unknown as typeof WebSocket;
const address = "https://happy-animal-123.convex.cloud";
const clients: BaseConvexClient[] = [];

const connect = (webSocketConstructor: typeof WebSocket) => {
  const client = new BaseConvexClient(address, () => null, {
    webSocketConstructor,
    unsavedChangesWarning: false,
  });
  clients.push(client);
  return client;
};

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Convex client in a browser that blocks WebSockets", () => {
  it("throws from the client constructor without the guard", () => {
    expect(() => connect(blocked)).toThrow("disabled by browser safety policy");
  });

  it("retries with backoff instead of throwing", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => null);
    const client = connect(tolerateBlockedWebSocket(blocked));

    await vi.advanceTimersByTimeAsync(0);
    expect(client.connectionState()).toMatchObject({
      isWebSocketConnected: false,
      connectionRetries: 1,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(client.connectionState().connectionRetries).toBeGreaterThan(1);
  });

  it("passes through a WebSocket the browser allows", () => {
    const sockets: unknown[] = [];
    class AllowedWebSocket {
      readonly url: string;
      constructor(url: string) {
        this.url = url;
        sockets.push(this);
      }
    }
    const Guarded = tolerateBlockedWebSocket(
      AllowedWebSocket as unknown as typeof WebSocket
    );

    const socket = new Guarded("wss://example.test");

    expect(socket).toBeInstanceOf(AllowedWebSocket);
    expect(sockets).toEqual([socket]);
  });
});
