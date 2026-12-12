import { v } from "convex/values";

/** What a requester can say about when they could take the class. */
export const INTEREST_TIMEFRAMES = [
  { value: "next-month", label: "Within the next month" },
  { value: "1-3-months", label: "In 1–3 months" },
  { value: "flexible", label: "I’m flexible" },
] as const;
export type InterestTimeframe = (typeof INTEREST_TIMEFRAMES)[number]["value"];

export const INTEREST_STATUSES = [
  "new",
  "contacted",
  "scheduled",
  "closed",
] as const;
export type InterestStatus = (typeof INTEREST_STATUSES)[number];

/** Requests that still want to hear about the next class. */
export const OPEN_INTEREST: readonly InterestStatus[] = ["new", "contacted"];

export const interestStatus = v.union(
  v.literal("new"),
  v.literal("contacted"),
  v.literal("scheduled"),
  v.literal("closed")
);
export const interestTimeframe = v.union(
  v.literal("next-month"),
  v.literal("1-3-months"),
  v.literal("flexible")
);
export const courseMatch = v.object({
  slugs: v.array(v.string()),
  keywords: v.array(v.string()),
  exclude: v.optional(v.array(v.string())),
});

export function timeframeLabel(value: InterestTimeframe | undefined) {
  return (
    INTEREST_TIMEFRAMES.find((t) => t.value === value)?.label ?? "Not given"
  );
}
