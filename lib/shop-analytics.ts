"use client";
import { withPostHog } from "@/lib/posthog-browser";
import { type ShopEvent, shopProperties } from "@/shared/shop/analytics";

export function trackShop(
  event: ShopEvent,
  properties: Record<string, unknown>
) {
  withPostHog((client) => {
    try {
      client.capture(event, {
        ...shopProperties(properties),
        schema_version: 1,
        source: "browser",
      });
    } catch {
      /* Analytics must never interrupt shopping. */
    }
  });
}
