import { type NextRequest, NextResponse } from "next/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  backend,
  handoffFrom,
  headers,
  sameOrigin,
} from "@/lib/registration-handoff";

/** Opens a material on the hand-off order and records the access. */
export async function POST(request: NextRequest) {
  const handoff = handoffFrom(request);
  if (!(sameOrigin(request) && handoff)) {
    return NextResponse.json(
      { error: "Sign in required" },
      { status: 401, headers }
    );
  }
  try {
    const { material } = (await request.json()) as { material?: unknown };
    if (typeof material !== "string") {
      throw new Error("Invalid request");
    }
    const url = await backend().mutation(
      api.registrationHandoff.accessMaterial,
      { ...handoff, id: material as Id<"registrationEntitlements"> }
    );
    if (!url) {
      throw new Error("Material unavailable");
    }
    return NextResponse.json({ url }, { headers });
  } catch {
    return NextResponse.json(
      { error: "Material unavailable" },
      { status: 403, headers }
    );
  }
}
