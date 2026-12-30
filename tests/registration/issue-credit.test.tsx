// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreditAdmin } from "@/components/admin/credits";
import { defaultExpiryDate } from "@/shared/registration/credit";

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => ({
    results: [],
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const PICKED = "2099-06-30";
let container: HTMLDivElement;
let root: Root;

const date = () =>
  container.querySelector<HTMLInputElement>('input[type="date"]');

function enter(
  target: HTMLInputElement | HTMLSelectElement | null,
  value: string
) {
  if (!target) {
    throw new Error("Field missing");
  }
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(target),
    "value"
  )?.set;
  act(() => {
    setter?.call(target, value);
    target.dispatchEvent(
      new Event(target instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}
const chooseType = (type: string) =>
  enter(container.querySelector("select"), type);
function toggleExpires() {
  const label = [...container.querySelectorAll("label")].find((item) =>
    item.textContent?.startsWith("Expires")
  );
  act(() => label?.click());
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<CreditAdmin />));
  const issue = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Issue credit"
  );
  act(() => issue?.click());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("drops the expiration for a refund and restores it for other types", () => {
  expect(date()?.value).toBe(defaultExpiryDate());
  chooseType("refund");
  expect(date()).toBeNull();
  chooseType("other");
  expect(date()?.value).toBe(defaultExpiryDate());
});

it("keeps a date staff picked when the type changes", () => {
  enter(date(), PICKED);
  chooseType("refund");
  expect(date()?.value).toBe(PICKED);
});

it("keeps expiration off once staff turn it off", () => {
  toggleExpires();
  expect(date()).toBeNull();
  chooseType("other");
  expect(date()).toBeNull();
});
