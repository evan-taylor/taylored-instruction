// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MaterialAdmin } from "@/components/admin/materials";

const paged = vi.hoisted(() => ({
  results: [] as unknown[],
  status: "Exhausted",
  loadMore: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  usePaginatedQuery: () => paged,
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const material = (
  title: string,
  kind: string,
  archived = false,
  sku?: string
) => ({ _id: title, title, kind, archived, sku, version: 1 });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  paged.status = "Exhausted";
  paged.loadMore.mockReset();
  paged.results = [
    material("BLS manual", "physical", false, "AHA-20"),
    material("BLS eBook", "keycode"),
    material("Old BLS manual", "physical", true),
    material("Skills sheet", "pdf"),
  ];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(<MaterialAdmin />));
const titles = () =>
  [
    ...container.querySelectorAll("tbody tr td:first-child > div:first-child"),
  ].map((cell) => cell.textContent);

function control(label: string) {
  const match = [...container.querySelectorAll("label")].find(
    (item) => item.textContent === label
  );
  const element = match && document.getElementById(match.htmlFor);
  if (!element) {
    throw new Error(`Missing ${label}`);
  }
  return element as HTMLInputElement | HTMLSelectElement;
}

function choose(label: string, value: string) {
  const element = control(label);
  act(() => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(
      new Event(element.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}

function click(name: string) {
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === name
  );
  if (!button) {
    throw new Error(`Missing ${name}`);
  }
  act(() => button.click());
}

it("hides archived materials until staff show them", () => {
  render();
  expect(titles()).toEqual(["BLS manual", "BLS eBook", "Skills sheet"]);
  expect(container.textContent).toContain("3 materials · 1 archived hidden");
  click("Show archived");
  expect(titles()).toContain("Old BLS manual");
  expect(document.activeElement).toBe(control("Status"));
  choose("Status", "archived");
  expect(titles()).toEqual(["Old BLS manual"]);
});

it("combines the name or SKU search with the kind filter", () => {
  render();
  choose("Search materials", " bls ");
  expect(titles()).toEqual(["BLS manual", "BLS eBook"]);
  choose("Kind", "keycode");
  expect(titles()).toEqual(["BLS eBook"]);
  choose("Kind", "");
  choose("Search materials", "aha-20");
  expect(titles()).toEqual(["BLS manual"]);
});

it("clears filters from the empty state", () => {
  render();
  choose("Search materials", "nothing");
  expect(container.textContent).toContain("No matching materials");
  click("Clear filters");
  expect(titles()).toEqual(["BLS manual", "BLS eBook", "Skills sheet"]);
});

it("says when only archived materials match", () => {
  render();
  choose("Search materials", "old bls");
  expect(container.textContent).toContain("Only archived materials match");
  click("Show archived");
  expect(titles()).toEqual(["Old BLS manual"]);
});

it("loads every page before filtering", () => {
  paged.status = "CanLoadMore";
  render();
  expect(paged.loadMore).toHaveBeenCalledWith(50);
  expect(container.textContent).toContain("Loading materials…");
  expect(titles()).toEqual([]);
});
