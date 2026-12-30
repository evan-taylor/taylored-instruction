import { randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  backend,
  handoffFrom,
  headers,
  sameOrigin,
} from "@/lib/registration-handoff";
import {
  HANDOFF_COOKIE,
  HANDOFF_TTL_MS,
  handoffCookieValue,
} from "@/shared/registration/handoff";

function forget(response: NextResponse) {
  response.cookies.delete(HANDOFF_COOKIE);
  return response;
}

/**
 * Issues the checkout browser's pass to the order it just reserved. The
 * token only ever lives in this HttpOnly cookie and as a hash in Convex.
 */
export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  try {
    const body = (await request.json()) as {
      orderId?: unknown;
      requestKey?: unknown;
    };
    if (
      typeof body.orderId !== "string" ||
      typeof body.requestKey !== "string"
    ) {
      throw new Error("Invalid request");
    }
    const token = randomBytes(32).toString("base64url");
    const issued = await backend().mutation(api.registrationHandoff.issue, {
      orderId: body.orderId as Id<"registrationOrders">,
      requestKey: body.requestKey,
      token,
    });
    if (!issued) {
      return NextResponse.json(
        { error: "Sign in to open this order" },
        { status: 403, headers }
      );
    }
    const response = NextResponse.json({ ok: true }, { headers });
    response.cookies.set(
      HANDOFF_COOKIE,
      handoffCookieValue(body.orderId, token),
      {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: Math.floor(HANDOFF_TTL_MS / 1000),
      }
    );
    return response;
  } catch {
    return NextResponse.json(
      { error: "Invalid request" },
      { status: 400, headers }
    );
  }
}

/** The one order this browser may open without signing in. */
export async function GET(request: NextRequest) {
  const handoff = handoffFrom(request);
  const expected = request.nextUrl.searchParams.get("order");
  if (!handoff || (expected && expected !== handoff.orderId)) {
    return NextResponse.json(
      { error: "No order is open in this browser." },
      { status: 401, headers }
    );
  }
  try {
    const order = await backend().mutation(
      api.registrationHandoff.open,
      handoff
    );
    if (!order) {
      return forget(
        NextResponse.json(
          {
            error: "Your access to this order has ended.",
          },
          { status: 401, headers }
        )
      );
    }
    return NextResponse.json(order, { headers });
  } catch {
    return NextResponse.json(
      { error: "We couldn’t open this order. Try again or sign in." },
      { status: 503, headers }
    );
  }
}

/** The order the page is showing, with its request key when the tab has it. */
async function shownOrder(request: NextRequest) {
  const body = await request.json().catch(() => null);
  return typeof body?.orderId === "string"
    ? {
        orderId: body.orderId as Id<"registrationOrders">,
        requestKey:
          typeof body.requestKey === "string" ? body.requestKey : undefined,
      }
    : null;
}

export async function DELETE(request: NextRequest) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const handoff = handoffFrom(request);
  const shown = await shownOrder(request);
  // Another tab's checkout may have moved the cookie on to a newer order.
  const moved = Boolean(shown && handoff && shown.orderId !== handoff.orderId);
  const target = moved || !handoff ? shown : handoff;
  if (target) {
    try {
      await backend().mutation(api.registrationHandoff.revoke, target);
    } catch {
      // Keep the cookie so trying again can still reach the server's record.
      return NextResponse.json(
        { error: "We couldn’t remove this order. Try again." },
        { status: 503, headers }
      );
    }
  }
  const done = NextResponse.json({ ok: true }, { headers });
  return moved ? done : forget(done);
}
