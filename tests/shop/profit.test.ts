import { describe, expect, it } from "vitest";
import { lineRevenue, orderProfit } from "../../shared/shop/profit";

const line = (cents: number) => ({
  productId: "p" as never,
  variantId: "v",
  title: "Item",
  variantTitle: "",
  kind: "physical" as const,
  cents,
  quantity: 1,
});

describe("profit", () => {
  it("spreads refunded cents across lines so they add up to the order", () => {
    const order = {
      lines: [line(100), line(100), line(100)],
      subtotal: 300,
      tax: 0,
    };
    const profit = orderProfit(order, [{ payment: "items", cents: 1 }]);
    const lines = lineRevenue(order, profit);
    expect(lines.reduce((sum, l) => sum + l.revenue, 0)).toBe(profit.revenue);
    expect(profit.revenue).toBe(299);
  });
});
