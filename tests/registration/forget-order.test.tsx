// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrderHandoffPortal } from "@/components/registration/portal";

vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
  useMutation: () => vi.fn(),
  useQuery: vi.fn(),
}));
vi.mock("@/components/auth/sign-in-form", () => ({ SignInForm: () => null }));
vi.mock("@/components/ui/dialog", () => ({ Modal: () => null }));
vi.mock("@/components/shop/shop-orders", () => ({ ShopOrders: () => null }));
vi.mock("@/lib/registration-analytics", () => ({ trackRegistration: vi.fn() }));

const KEY = "registration-order";
const revoked = { ok: true };
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  revoked.ok = true;
  sessionStorage.clear();
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === "DELETE"
        ? Response.json({}, { status: revoked.ok ? 200 : 503 })
        : Response.json({
            id: "order1",
            title: "BLS",
            status: "settled",
            total: 0,
            refunded: 0,
            expiresAt: Date.now() + 60_000,
            seats: [],
          })
    )
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function forget(stored: { orderId: string; requestKey: string }) {
  sessionStorage.setItem(KEY, JSON.stringify(stored));
  await act(async () => {
    await root.render(<OrderHandoffPortal />);
  });
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Forget this order")
  );
  if (!button) {
    throw new Error("The order did not open");
  }
  await act(async () => {
    await button.click();
  });
}

it("drops the forgotten order's request key from the tab", async () => {
  await forget({ orderId: "order1", requestKey: "secret" });
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

it("keeps the key of a different order", async () => {
  await forget({ orderId: "order2", requestKey: "secret" });
  expect(sessionStorage.getItem(KEY)).toContain("order2");
});

it("keeps the order open and says so when the server didn't record it", async () => {
  revoked.ok = false;
  await forget({ orderId: "order1", requestKey: "secret" });
  expect(sessionStorage.getItem(KEY)).toContain("order1");
  expect(container.textContent).toContain("couldn’t remove this order");
});
