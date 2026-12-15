import { ConvexHttpClient } from "convex/browser";
import type { NextRequest } from "next/server";
import type { Id } from "@/convex/_generated/dataModel";
import {
  HANDOFF_COOKIE,
  parseHandoffCookie,
} from "@/shared/registration/handoff";

export const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export function backend() {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) {
    throw new Error("Backend unavailable");
  }
  return new ConvexHttpClient(url);
}

/** The order and token from this browser's hand-off cookie, if any. */
export function handoffFrom(request: NextRequest) {
  const parsed = parseHandoffCookie(request.cookies.get(HANDOFF_COOKIE)?.value);
  return parsed
    ? {
        orderId: parsed.orderId as Id<"registrationOrders">,
        token: parsed.token,
      }
    : null;
}

export function sameOrigin(request: Request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}
