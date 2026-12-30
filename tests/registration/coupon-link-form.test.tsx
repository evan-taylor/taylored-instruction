// @vitest-environment jsdom

import { type FunctionReference, getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RegistrationDetail } from "@/components/registration/public";

vi.mock("@/components/registration/payment-step", () => ({
  PaymentStep: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));

const previews: Record<string, unknown> = {
  SAVE25: {
    kind: "coupon",
    code: "SAVE25",
    type: "percent",
    amount: 25,
    allMaterials: false,
    materialIds: [],
    remaining: 5,
  },
  NOPE: {
    kind: "invalid",
    code: "NOPE",
    message:
      "We don't recognize this code. Check the spelling or ask whoever gave it to you.",
  },
  FIRSTAID: {
    kind: "invalid",
    code: "FIRSTAID",
    message: "Coupon is not valid for this course",
  },
};
const checked: string[] = [];
const reserve = vi.fn((_args: Record<string, unknown>) =>
  Promise.resolve({ orderId: "o1", total: 9000, status: "hold", expires: 0 })
);

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: (_ref: unknown, { code }: { code: string }) =>
      Promise.resolve(previews[code]),
  }),
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === "registration:reserve" ? reserve : vi.fn(),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (
      getFunctionName(ref) !== "registration:couponPreview" ||
      args === "skip"
    ) {
      return;
    }
    const { code } = args as { code: string };
    checked.push(code);
    return previews[code];
  },
  usePreloadedQuery: (preloaded: { value: unknown }) => preloaded.value,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/registration-analytics", () => ({
  registrationAnalyticsContext: () => undefined,
  trackRegistration: vi.fn(),
}));

type Preloaded = Parameters<typeof RegistrationDetail>[0]["preloaded"];
const START = Date.now() + 7 * 86_400_000;
const offering = {
  id: "session",
  courseId: "course",
  title: "BLS Provider",
  description: "BLS certification.",
  delivery: "scheduled",
  code: "abc123",
  timeZone: "America/Los_Angeles",
  firstStart: START,
  available: 7,
  state: "open",
  unlisted: false,
  config: {
    tuition: 12_000,
    materials: [],
    questions: [],
    outcomes: [],
    emails: [],
    cutoffMinutes: 0,
  },
  meetings: [
    { id: "1", start: START, end: START + 3_600_000, location: "Vancouver" },
  ],
};

let container: HTMLDivElement;
let root: Root;

function open(search: string) {
  window.history.replaceState(null, "", `/s/abc123${search}`);
  act(() =>
    root.render(
      <RegistrationDetail
        code="abc123"
        preloaded={{ value: offering } as unknown as Preloaded}
      />
    )
  );
}

function button(name: string) {
  const found = [...container.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
  if (!found) {
    throw new Error(`${name} button missing`);
  }
  return found;
}

const codeInput = () =>
  container.querySelector<HTMLInputElement>("[data-code-field]");

function openCodeField() {
  act(() => button("Have a code?").click());
  const input = codeInput();
  if (!input) {
    throw new Error("code field missing");
  }
  return input;
}

function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function fill(autoComplete: string, text: string) {
  const input = container.querySelector<HTMLInputElement>(
    `input[autocomplete="${autoComplete}"]`
  );
  if (!input) {
    throw new Error(`${autoComplete} missing`);
  }
  type(input, text);
}

async function submit() {
  fill("given-name", "Jane");
  fill("family-name", "Doe");
  fill("email", "jane@example.test");
  fill("tel", "503-555-0123");
  const agree = container.querySelector<HTMLInputElement>(
    'input[type="checkbox"]'
  );
  act(() => agree?.click());
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  checked.length = 0;
  reserve.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("applies a valid coupon from the link", async () => {
  open("?coupon=%20save25%20");
  expect(codeInput()).toBeNull();
  expect(checked).toContain("SAVE25");
  const text = container.textContent ?? "";
  expect(text).toContain("SAVE25 applied: 25% off per attendee.");
  expect(text).toContain("− $30.00");
  expect(text).toContain("$90.00");
  expect(text).toContain("Coupon applied.");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ coupon: "SAVE25" })
  );
});

it("accepts ?code= as the coupon parameter", () => {
  open("?code=save25");
  expect(container.textContent).toContain("SAVE25 applied");
  expect(container.textContent).toContain("− $30.00");
});

it("shows the coupon error in place and still lets an invalid link register", async () => {
  open("?coupon=nope");
  const text = container.textContent ?? "";
  expect(text).toContain("NOPE wasn’t applied.");
  expect(text).toContain("We don't recognize this code.");
  expect(text).toContain("You can still register at the regular price.");
  expect(text).not.toContain("applied:");
  expect(text).toContain("$120.00");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ coupon: undefined })
  );
});

it("explains a coupon scoped to another course", () => {
  open("?coupon=firstaid");
  const text = container.textContent ?? "";
  expect(text).toContain(
    "Coupon is not valid for this course. You can still register at the regular price."
  );
  expect(text).not.toContain("− $");
});

it("removes an applied coupon", () => {
  open("?coupon=save25");
  act(() => button("Remove SAVE25").click());
  expect(document.activeElement).toBe(button("Have a code?"));
  expect(container.textContent).not.toContain("SAVE25");
  expect(container.textContent).not.toContain("− $");
  expect(container.textContent).toContain("Before any coupon.");
});

it("leaves the form alone without a coupon in the link", () => {
  open("?utm_source=email");
  expect(codeInput()).toBeNull();
  expect(button("Have a code?")).toBeTruthy();
  expect(checked).toEqual([]);
});

it("registers at the regular price when a linked coupon expires before submit", async () => {
  reserve.mockRejectedValueOnce(
    new ConvexError("Coupon is not valid for this course")
  );
  open("?coupon=save25");
  await submit();
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(reserve.mock.calls[0]?.[0]).toMatchObject({ coupon: "SAVE25" });
  expect(reserve.mock.calls[1]?.[0]).toMatchObject({ coupon: undefined });
});

it("keeps the error for a typed coupon that checkout rejects", async () => {
  reserve.mockRejectedValueOnce(
    new ConvexError("Coupon is not valid for this course")
  );
  open("");
  type(openCodeField(), "save25");
  await submit();
  expect(reserve).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain(
    "Coupon is not valid for this course"
  );
});
