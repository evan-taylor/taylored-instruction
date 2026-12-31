import { ConvexProvider, ConvexReactClient } from "convex/react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ConnectionBanner } from "@/components/connection-banner";

it("opens no Convex socket while rendering on the server", async () => {
  const socket = vi.fn();
  const client = new ConvexReactClient("https://example.convex.cloud", {
    webSocketConstructor: socket as unknown as typeof WebSocket,
  });

  renderToString(
    <ConvexProvider client={client}>
      <ConnectionBanner />
    </ConvexProvider>
  );

  expect(socket).not.toHaveBeenCalled();
  await client.close();
});
