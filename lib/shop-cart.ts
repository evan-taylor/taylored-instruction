"use client";
import { useSyncExternalStore } from "react";
import {
  addLine,
  type CartLine,
  changeLineQuantity,
  parseCart,
  removeLine,
} from "@/shared/shop/cart";

const STORAGE_KEY = "ti-shop-cart";
const CHANGE_EVENT = "ti-shop-cart-change";
const EMPTY: CartLine[] = [];

let cachedRaw: string | null = null;
let cachedLines: CartLine[] = EMPTY;

function readRaw() {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function snapshot() {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedLines = parseCart(raw);
  }
  return cachedLines;
}

function write(lines: CartLine[]) {
  try {
    if (lines.length) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* Storage can be full or blocked; the cart then stays as it was. */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/** The cart, shared across tabs. Empty during server rendering. */
export function useCart() {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

export const cart = {
  /** False when the cart already holds the most lines it can. */
  add: (line: CartLine) => {
    const current = snapshot();
    const next = addLine(current, line);
    if (next === current) {
      return false;
    }
    write(next);
    return true;
  },
  changeQuantity: (
    target: Pick<CartLine, "productId" | "variantId">,
    delta: number
  ) => write(changeLineQuantity(snapshot(), target, delta)),
  remove: (target: Pick<CartLine, "productId" | "variantId">) =>
    write(removeLine(snapshot(), target)),
  clear: () => write(EMPTY),
};
