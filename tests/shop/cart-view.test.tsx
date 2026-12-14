// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CartView } from "@/components/shop/cart-view";

const quotes = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@/convex/_generated/api", () => ({
  api: {
    shop: { quote: "quote" },
    profiles: { getProfile: "profile" },
    shopCheckout: { checkout: "checkout", cancelCheckout: "cancel" },
  },
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useQuery: (query: string, args: unknown) =>
    query === "quote" ? quotes.get(JSON.stringify(args)) : null,
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const line = { productId: "bls", variantId: "default" };

function quoteFor(quantity: number) {
  quotes.set(JSON.stringify({ items: [{ ...line, quantity }] }), {
    lines: [
      {
        ...line,
        title: "BLS Provider eCard",
        variantTitle: "",
        kind: "keycode",
        cents: 2850,
        quantity,
        path: "/instructor/shop/bls-provider-ecard",
        image: null,
      },
    ],
    subtotal: 2850 * quantity,
    needsShipping: false,
  });
}

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => root.render(<CartView />));
}

function find<T extends Element>(selector: string) {
  const element = container.querySelector<T>(selector);
  if (!element) {
    throw new Error(`${selector} missing`);
  }
  return element;
}

function click(label: string) {
  act(() => find<HTMLButtonElement>(`[aria-label="${label}"]`).click());
}

function shown() {
  return {
    quantity: find("li span.w-8").textContent,
    subtotal: find("dd").textContent,
    loading: container.textContent?.includes("Loading your cart") ?? false,
    checkoutDisabled: find<HTMLButtonElement>('button[type="submit"]').disabled,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(
    "ti-shop-cart",
    JSON.stringify([{ ...line, quantity: 1 }])
  );
  quoteFor(1);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  quotes.clear();
  vi.unstubAllGlobals();
});

it("keeps the cart on screen while a quantity change is repriced", () => {
  render();
  const row = find("li");
  const name = find<HTMLInputElement>('input[autocomplete="name"]');
  expect(shown()).toEqual({
    quantity: "Quantity 1",
    subtotal: "$28.50",
    loading: false,
    checkoutDisabled: false,
  });

  click("Increase quantity of BLS Provider eCard");

  expect(shown()).toEqual({
    quantity: "Quantity 2",
    subtotal: "$57.00",
    loading: false,
    checkoutDisabled: true,
  });
  expect(find("li")).toBe(row);
  expect(find('input[autocomplete="name"]')).toBe(name);

  quoteFor(2);
  render();
  expect(shown().checkoutDisabled).toBe(false);
});

it("counts every rapid click before the quote catches up", () => {
  render();
  for (const _ of [1, 2, 3, 4]) {
    click("Increase quantity of BLS Provider eCard");
  }
  click("Decrease quantity of BLS Provider eCard");
  expect(shown().quantity).toBe("Quantity 4");
  expect(shown().subtotal).toBe("$114.00");
  expect(JSON.parse(localStorage.getItem("ti-shop-cart") ?? "[]")).toEqual([
    { ...line, quantity: 4 },
  ]);
});
