import { describe, expect, it } from "vitest";
import {
  addLine,
  changeLineQuantity,
  itemCount,
  parseCart,
  quoteForCart,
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

  it("applies every rapid step to the stored quantity", () => {
    const steps = [1, 1, 1, 1, 1, -2];
    const lines = steps.reduce(
      (current, step) => changeLineQuantity(current, line, step),
      addLine(addLine([], line), { ...line, variantId: "v2" })
    );
    expect(lines[0]?.quantity).toBe(4);
    expect(lines[1]?.quantity).toBe(1);
    expect(changeLineQuantity(lines, line, -10)[0]?.quantity).toBe(1);
    expect(
      changeLineQuantity(lines, { ...line, variantId: "missing" }, 1)
    ).toBe(lines);
  });

  it("shows the last quote with the cart's current quantities", () => {
    const quote = {
      lines: [
        { ...line, cents: 500 },
        { ...line, variantId: "v2", cents: 300, problem: "Out of stock" },
      ],
      subtotal: 500,
    };
    expect(quoteForCart(quote, [line, { ...line, variantId: "v2" }])).toEqual({
      lines: quote.lines,
      subtotal: 500,
      current: true,
    });
    const raised = quoteForCart(quote, [
      { ...line, quantity: 3 },
      { ...line, variantId: "v2" },
    ]);
    expect(raised.lines[0]?.quantity).toBe(3);
    expect(raised.subtotal).toBe(1500);
    expect(raised.current).toBe(false);
    const removed = quoteForCart(quote, [line]);
    expect(removed.lines).toHaveLength(1);
    expect(removed.current).toBe(false);
    const added = quoteForCart(quote, [
      line,
      { ...line, variantId: "v2" },
      { ...line, variantId: "v3" },
    ]);
    expect(added.lines).toHaveLength(2);
    expect(added.current).toBe(false);
  });
});
