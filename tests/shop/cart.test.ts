import { describe, expect, it } from "vitest";
import {
  addLine,
  itemCount,
  parseCart,
  removeLine,
  setLineQuantity,
} from "@/shared/shop/cart";
import { MAX_CART_LINES, MAX_LINE_QUANTITY } from "@/shared/shop/domain";

const line = { productId: "p1", variantId: "v1", quantity: 1 };

describe("shop cart", () => {
  it("drops malformed stored data", () => {
    expect(parseCart(null)).toEqual([]);
    expect(parseCart("not json")).toEqual([]);
    expect(parseCart('{"a":1}')).toEqual([]);
    expect(
      parseCart(JSON.stringify([line, { productId: "p2" }, null, "x"]))
    ).toEqual([line]);
  });

  it("clamps stored quantities and line counts", () => {
    const many = Array.from({ length: MAX_CART_LINES + 5 }, (_, i) => ({
      ...line,
      variantId: `v${i}`,
      quantity: 500,
    }));
    const parsed = parseCart(JSON.stringify(many));
    expect(parsed).toHaveLength(MAX_CART_LINES);
    expect(parsed[0]?.quantity).toBe(MAX_LINE_QUANTITY);
    expect(
      parseCart(JSON.stringify([{ ...line, quantity: -3 }]))[0]?.quantity
    ).toBe(1);
  });

  it("merges the same variant and keeps others separate", () => {
    const once = addLine([], line);
    const twice = addLine(once, { ...line, quantity: 2 });
    expect(twice).toEqual([{ ...line, quantity: 3 }]);
    const mixed = addLine(twice, { ...line, variantId: "v2" });
    expect(mixed).toHaveLength(2);
    expect(itemCount(mixed)).toBe(4);
  });

  it("updates and removes lines", () => {
    const lines = addLine(addLine([], line), { ...line, variantId: "v2" });
    expect(setLineQuantity(lines, line, 7)[0]?.quantity).toBe(7);
    expect(setLineQuantity(lines, line, 0)[0]?.quantity).toBe(1);
    expect(removeLine(lines, line)).toEqual([{ ...line, variantId: "v2" }]);
  });
});
