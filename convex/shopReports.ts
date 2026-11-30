import { ConvexError, type Infer, v } from "convex/values";
import { lineRevenue, orderProfit } from "../shared/shop/profit";
import type { Doc } from "./_generated/dataModel";
import { type QueryCtx, query } from "./_generated/server";
import { staff } from "./registrationHelpers";

/** Orders one report reads; a wider range asks for a shorter one. */
const REPORT_CAP = 2000;

const money = v.union(v.number(), v.null());

const orderProfitRow = v.object({
  id: v.id("shopOrders"),
  number: v.string(),
  paidAt: v.number(),
  name: v.string(),
  live: v.boolean(),
  staffCreated: v.boolean(),
  sales: v.number(),
  refunds: v.number(),
  revenue: v.number(),
  shipping: v.number(),
  cost: money,
  knownCost: v.number(),
  unknownUnits: v.number(),
  profit: money,
});

const productProfitRow = v.object({
  productId: v.id("shopProducts"),
  title: v.string(),
  units: v.number(),
  revenue: v.number(),
  cost: money,
  knownCost: v.number(),
  unknownUnits: v.number(),
  profit: money,
});

async function admin(ctx: QueryCtx) {
  const actor = await staff(ctx);
  if (!actor.admin) {
    throw new ConvexError("Forbidden");
  }
}

function addProducts(
  products: Map<string, Infer<typeof productProfitRow>>,
  order: Doc<"shopOrders">,
  profit: ReturnType<typeof orderProfit>
) {
  for (const { line, revenue, cost } of lineRevenue(order, profit)) {
    const row = products.get(line.productId) ?? {
      productId: line.productId,
      title: line.title,
      units: 0,
      revenue: 0,
      cost: 0,
      knownCost: 0,
      unknownUnits: 0,
      profit: 0,
    };
    row.units += line.quantity;
    row.revenue += revenue;
    row.knownCost += cost ?? 0;
    row.unknownUnits += cost === null ? line.quantity : 0;
    row.cost = row.unknownUnits ? null : row.knownCost;
    row.profit = row.cost === null ? null : row.revenue - row.cost;
    products.set(line.productId, row);
  }
}

/**
 * Revenue, our cost, and gross profit for orders paid in [from, to), per order
 * and per product. Admin-only: it is the one place costs leave the database.
 */
export const profitReport = query({
  args: { from: v.number(), to: v.number(), live: v.boolean() },
  returns: v.object({
    orders: v.array(orderProfitRow),
    products: v.array(productProfitRow),
    truncated: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await admin(ctx);
    if (!(args.from < args.to)) {
      throw new ConvexError("Choose an end date after the start date");
    }
    const paid = await ctx.db
      .query("shopOrders")
      .withIndex("by_paidAt", (q) =>
        q.gte("paidAt", args.from).lt("paidAt", args.to)
      )
      .order("desc")
      .take(REPORT_CAP + 1);
    const orders = paid
      .slice(0, REPORT_CAP)
      .filter((order) => order.live === args.live);
    const products = new Map<string, Infer<typeof productProfitRow>>();
    const rows = await Promise.all(
      orders.map(async (order) => {
        const refunds = await ctx.db
          .query("shopRefunds")
          .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
          .collect();
        const profit = orderProfit(
          order,
          refunds.filter((refund) => refund.state === "succeeded")
        );
        addProducts(products, order, profit);
        return {
          id: order._id,
          number: order.number,
          paidAt: order.paidAt ?? order._creationTime,
          name: order.name,
          live: order.live,
          staffCreated: order.staffCreated !== undefined,
          ...profit,
        };
      })
    );
    return {
      orders: rows,
      products: [...products.values()].sort((a, b) => b.revenue - a.revenue),
      truncated: paid.length > REPORT_CAP,
    };
  },
});
