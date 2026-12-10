"use client";

import { ConvexAuthNextjsProvider } from "@convex-dev/auth/nextjs";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import type { ReactNode } from "react";
import { tolerateBlockedWebSocket } from "@/lib/convex-websocket";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;

if (!convexUrl) {
  throw new Error(
    "Missing NEXT_PUBLIC_CONVEX_URL. Ensure CONVEX_DEPLOY_KEY is set in Vercel and the Convex Preview Deployments integration is enabled. For local development, add NEXT_PUBLIC_CONVEX_URL to .env.local. See https://docs.convex.dev/production/hosting/preview-deployments"
  );
}

const convex = new ConvexReactClient(convexUrl, {
  webSocketConstructor:
    typeof WebSocket === "undefined"
      ? undefined
      : tolerateBlockedWebSocket(WebSocket),
});

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <ConvexAuthNextjsProvider client={convex}>
      {children}
    </ConvexAuthNextjsProvider>
  );
}

/**
 * The same client without auth context, for static marketing content. Auth
 * attaches to the shared client once the header's auth provider mounts.
 */
export function ConvexPublicProvider({ children }: { children: ReactNode }) {
  return <ConvexProvider client={convex}>{children}</ConvexProvider>;
}
