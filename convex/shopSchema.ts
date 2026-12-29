import { defineTable } from "convex/server";
import { v } from "convex/values";
import { analyticsContext } from "../shared/registration/analytics-validator";
import { paymentReceipt } from "../shared/registration/validators";
import {
  inventoryHoldState,
  inventoryMovementKind,
  orderLine,
  productFields,
  shippingAddress,
  shippingState,
  shopOrderStatus,
  staffInvoiceState,
  stockItem,
} from "../shared/shop/validators";

/** The in-house shop. Kept apart from registration orders and rosters. */
export const shopTables = {
  shopCategories: defineTable({
    title: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
    sortOrder: v.number(),
    shopifyHandle: v.optional(v.string()),
  })
    .index("by_slug", ["slug"])
    .index("by_sortOrder", ["sortOrder"]),
  shopProducts: defineTable(productFields)
    .index("by_slug", ["slug"])
    .index("by_archived_and_sortOrder", ["archived", "sortOrder"])
    .index("by_materialId", ["materialId"]),
  shopOrders: defineTable({
    number: v.string(),
    email: v.string(),
    name: v.string(),
    userId: v.optional(v.id("users")),
    lines: v.array(orderLine),
    /** Pre-tax item total in cents. */
    subtotal: v.number(),
    /** Sales tax Stripe collected on the items. */
    tax: v.number(),
    status: shopOrderStatus,
    /** The cart submission this order came from, so a double click reuses it. */
    requestKey: v.string(),
    expires: v.number(),
    live: v.boolean(),
    stripeSession: v.optional(v.string()),
    checkoutUrl: v.optional(v.string()),
    stripeCustomerId: v.optional(v.string()),
    paymentIntent: v.optional(v.string()),
    /** The card saved at checkout for the later shipping charge. */
    paymentMethod: v.optional(v.string()),
    paymentReceipt: v.optional(paymentReceipt),
    paidAt: v.optional(v.number()),
    /** What the buyer agreed to at checkout about the later shipping charge. */
    shippingConsent: v.optional(
      v.object({ statement: v.string(), at: v.number() })
    ),
    shippingAddress: v.optional(shippingAddress),
    shipping: v.optional(
      v.object({
        state: shippingState,
        cents: v.optional(v.number()),
        tax: v.optional(v.number()),
        invoiceId: v.optional(v.string()),
        hostedUrl: v.optional(v.string()),
        paymentIntent: v.optional(v.string()),
        error: v.optional(v.string()),
        at: v.optional(v.number()),
        actor: v.optional(v.string()),
        note: v.optional(v.string()),
      })
    ),
    tracking: v.optional(
      v.object({
        carrier: v.string(),
        number: v.string(),
        url: v.optional(v.string()),
      })
    ),
    shippedAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    /** Staff delivered the order's hand-delivered items, such as eCards. */
    staffDelivery: v.optional(
      v.object({
        at: v.number(),
        actor: v.string(),
        note: v.optional(v.string()),
      })
    ),
    /** Keycodes still waiting for stock in their pool. */
    waitingCodes: v.number(),
    /**
     * Tracked units this order took from stock when checkout opened. Absent
     * once given back, or when the order never held any.
     */
    heldStock: v.optional(
      v.array(
        v.object({
          productId: v.id("shopProducts"),
          variantId: v.string(),
          quantity: v.number(),
          /** The ordered item these units were packed with. */
          partOf: v.optional(stockItem),
        })
      )
    ),
    /** Staff built this order and billed it with a Stripe invoice instead of checkout. */
    staffCreated: v.optional(
      v.object({
        actor: v.id("users"),
        at: v.number(),
        state: staffInvoiceState,
        /** Shipping billed on the invoice; absent when charged later or not shipped. */
        shippingCents: v.optional(v.number()),
        /** Where Stripe Tax locates the buyer when nothing ships. */
        billingAddress: v.optional(shippingAddress),
        daysUntilDue: v.number(),
        invoiceId: v.optional(v.string()),
        hostedUrl: v.optional(v.string()),
        error: v.optional(v.string()),
      })
    ),
    refunded: v.number(),
    refundReserved: v.number(),
    analytics: v.optional(analyticsContext),
    notes: v.optional(v.string()),
  })
    .index("by_number", ["number"])
    .index("by_email", ["email"])
    .index("by_email_and_paidAt", ["email", "paidAt"])
    .index("by_paidAt", ["paidAt"])
    .index("by_requestKey", ["requestKey"])
    .index("by_status", ["status"])
    .index("by_status_and_expires", ["status", "expires"])
    .index("by_stripeSession", ["stripeSession"])
    .index("by_shippingInvoice", ["shipping.invoiceId"])
    .index("by_staffInvoice", ["staffCreated.invoiceId"]),
  /** One keycode owed to a shop order, filled from the keycode pool in paid order. */
  shopCodeGrants: defineTable({
    orderId: v.id("shopOrders"),
    materialId: v.id("registrationMaterials"),
    line: v.number(),
    title: v.string(),
    state: v.union(
      v.literal("pending"),
      v.literal("ready"),
      v.literal("canceled")
    ),
    codeId: v.optional(v.id("registrationCodes")),
    url: v.optional(v.string()),
    paidAt: v.number(),
  })
    .index("by_orderId", ["orderId"])
    .index("by_materialId_and_state_and_paidAt", [
      "materialId",
      "state",
      "paidAt",
    ]),
  shopRefunds: defineTable({
    orderId: v.id("shopOrders"),
    key: v.string(),
    cents: v.number(),
    reason: v.string(),
    actor: v.id("users"),
    /** Which charge is refunded: the checkout payment or the shipping charge. */
    payment: v.union(v.literal("items"), v.literal("shipping")),
    paymentIntent: v.string(),
    state: v.union(
      v.literal("pending"),
      v.literal("succeeded"),
      v.literal("failed")
    ),
    stripeId: v.optional(v.string()),
    error: v.optional(v.string()),
  })
    .index("by_key", ["key"])
    .index("by_orderId", ["orderId"])
    .index("by_state", ["state"]),
  shopEvents: defineTable({
    eventId: v.string(),
    orderId: v.id("shopOrders"),
    type: v.string(),
    at: v.number(),
  }).index("by_eventId", ["eventId"]),
  /** Every change to a tracked variant's stock, newest last. */
  inventoryMovements: defineTable({
    productId: v.id("shopProducts"),
    variantId: v.string(),
    kind: inventoryMovementKind,
    delta: v.number(),
    /** Available stock right after this movement. */
    stock: v.number(),
    orderId: v.optional(v.id("shopOrders")),
    seatId: v.optional(v.id("registrationSeats")),
    actor: v.optional(v.string()),
    note: v.optional(v.string()),
    /** The item these units are packed with, when they moved along with it. */
    partOf: v.optional(stockItem),
    at: v.number(),
  })
    .index("by_at", ["at"])
    .index("by_productId_and_variantId_and_at", [
      "productId",
      "variantId",
      "at",
    ]),
  /**
   * A physical registration material owed to one attendee, and each stock item
   * packed with it. A partly filled part has a held row and a short row.
   */
  inventoryHolds: defineTable({
    seatId: v.id("registrationSeats"),
    materialId: v.id("registrationMaterials"),
    /** Where the unit came from, kept so a release returns it there. */
    productId: v.id("shopProducts"),
    variantId: v.string(),
    /** Units on this row; absent means one. */
    quantity: v.optional(v.number()),
    /** The item this part is packed with; absent on the item itself. */
    partOf: v.optional(stockItem),
    state: inventoryHoldState,
    at: v.number(),
  })
    .index("by_seatId", ["seatId"])
    .index("by_state", ["state"])
    .index("by_productId_and_variantId_and_state", [
      "productId",
      "variantId",
      "state",
    ]),
};
