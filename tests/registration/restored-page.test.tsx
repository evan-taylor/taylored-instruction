// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Header } from "@/components/layout/Header";

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn(), push: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => mocks.router,
}));
vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signOut: vi.fn() }),
}));
vi.mock("@/hooks/useProfile", () => ({
  useProfile: () => ({ session: null }),
}));
vi.mock("@/components/layout/header-account", () => ({
  ConvexHeaderAccount: () => null,
}));

let field: HTMLInputElement;
let container: HTMLElement;
let root: Root;

const restore = (persisted: boolean) => {
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted }));
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.router.refresh.mockReset();
  window.history.replaceState(null, "", "/s/class");
  container = document.createElement("div");
  field = document.createElement("input");
  document.body.append(container, field);
  root = createRoot(container);
  await act(() => root.render(<Header />));
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("refreshes a page the browser restored, so the account menu is current", () => {
  restore(false);
  expect(mocks.router.refresh).not.toHaveBeenCalled();
  restore(true);
  expect(mocks.router.refresh).toHaveBeenCalledOnce();
});

it("leaves a restored page alone once someone typed in it", () => {
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  restore(true);
  expect(mocks.router.refresh).not.toHaveBeenCalled();

  window.history.replaceState(null, "", "/classes");
  restore(true);
  expect(mocks.router.refresh).toHaveBeenCalledOnce();
});
