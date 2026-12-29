import { type Infer, v } from "convex/values";

export const productKind = v.union(
  v.literal("physical"),
  /** A course material from registration: a keycode pool, PDF, or link. */
  v.literal("keycode"),
  v.literal("file"),
  /** Delivered by staff by hand after payment, such as AHA eCards. */
  v.literal("manual")
);
export type ProductKind = Infer<typeof productKind>;

export const productImage = v.object({
  storageId: v.id("_storage"),
  alt: v.string(),
  /** The Shopify image this was imported from. */
  source: v.optional(v.string()),
});

export const productOption = v.object({
  name: v.string(),
  values: v.array(v.string()),
});

/** One stock item: a variant of a physical product, counted on its own. */
export const stockItem = v.object({
  productId: v.id("shopProducts"),
  variantId: v.string(),
});
export type StockItem = Infer<typeof stockItem>;

export const productVariant = v.object({
  /** Stable within the product; cart lines and order lines refer to it. */
  id: v.string(),
  /** One value per product option, in option order. */
  options: v.array(v.string()),
  cents: v.number(),
  sku: v.optional(v.string()),
  /** What this variant costs us. Admin-only; never sent to the storefront. */
  costCents: v.optional(v.number()),
  /** Physical products only. Absent means stock is not tracked. */
  stock: v.optional(v.number()),
  /** Staff are alerted when available stock falls to this. Admin-only. */
  lowStock: v.optional(v.number()),
  /**
   * Other stock items packed with each unit. They are taken and given back
   * with it. Set on the Inventory page, never by a product save. Admin-only.
   */
  parts: v.optional(
    v.array(v.object({ ...stockItem.fields, quantity: v.number() }))
  ),
  /** Index into the product's images shown when this variant is chosen. */
  image: v.optional(v.number()),
  shopifyId: v.optional(v.string()),
});

export const productFields = {
  title: v.string(),
  slug: v.string(),
  /** Markdown. */
  description: v.string(),
  kind: productKind,
  images: v.array(productImage),
  options: v.array(productOption),
  variants: v.array(productVariant),
  taxCode: v.optional(v.string()),
  active: v.boolean(),
  archived: v.boolean(),
  categoryIds: v.array(v.id("shopCategories")),
  sortOrder: v.number(),
  /** Only signed-in instructors and aligned instructors can buy it. */
  instructorsOnly: v.boolean(),
  /**
   * Material products: the registration material sold, drawn from the same
   * keycode pool, PDF, or link that class registrations use.
   */
  materialId: v.optional(v.id("registrationMaterials")),
  /** File products: an uploaded file or an HTTPS link. */
  file: v.optional(
    v.object({
      storageId: v.optional(v.id("_storage")),
      url: v.optional(v.string()),
      name: v.string(),
    })
  ),
  shopify: v.optional(v.object({ id: v.string(), handle: v.string() })),
  updatedAt: v.number(),
};

export const orderLine = v.object({
  productId: v.id("shopProducts"),
  variantId: v.string(),
  title: v.string(),
  /** "Medium / Single", or empty for a product without options. */
  variantTitle: v.string(),
  kind: productKind,
  sku: v.optional(v.string()),
  cents: v.number(),
  quantity: v.number(),
  taxCode: v.optional(v.string()),
  materialId: v.optional(v.id("registrationMaterials")),
  /** Our cost per unit when the order was placed; absent when unknown. */
  costCents: v.optional(v.number()),
});
export type OrderLine = Infer<typeof orderLine>;

export const shopOrderStatus = v.union(
  /** Checkout opened; nothing charged yet. */
  v.literal("checkout"),
  /** Checkout expired or was abandoned before payment. */
  v.literal("expired"),
  /** Staff created the order and its Stripe invoice is waiting for payment. */
  v.literal("invoiced"),
  /** Staff voided the order's unpaid invoice. */
  v.literal("voided"),
  /** Paid; digital items are still being delivered or shipping is settled. */
  v.literal("paid"),
  /** Items are paid; staff still owe the shipping charge or waiver. */
  v.literal("awaiting_shipping"),
  v.literal("shipped"),
  /** Everything delivered: codes sent, files sent, or the order was received. */
  v.literal("fulfilled"),
  v.literal("refunded")
);
export type ShopOrderStatus = Infer<typeof shopOrderStatus>;

export const shippingState = v.union(
  v.literal("pending"),
  v.literal("charging"),
  v.literal("paid"),
  v.literal("waived"),
  /** The saved card failed or needs authentication; a payment link was emailed. */
  v.literal("link_sent"),
  /** Staff waived shipping after a payment link; its invoice is being voided. */
  v.literal("voiding")
);

export const staffInvoiceState = v.union(
  /** The Stripe invoice is being created and sent. */
  v.literal("sending"),
  v.literal("open"),
  v.literal("paid"),
  v.literal("voiding"),
  v.literal("void"),
  /** Creating or sending the invoice failed; staff can retry or void. */
  v.literal("failed")
);

export const shippingAddress = v.object({
  name: v.string(),
  line1: v.string(),
  line2: v.optional(v.string()),
  city: v.string(),
  state: v.string(),
  postalCode: v.string(),
  country: v.string(),
  phone: v.optional(v.string()),
});
export type ShippingAddress = Infer<typeof shippingAddress>;

/** Why tracked stock moved. The sign of the movement's delta is the direction. */
export const inventoryMovementKind = v.union(
  /** A shop checkout or staff invoice took units. */
  v.literal("shop-sale"),
  /** A shop checkout ended unpaid or its invoice was voided. */
  v.literal("shop-release"),
  /** A class registration took a unit for an attendee. */
  v.literal("registration"),
  /** A canceled, refunded, or changed registration gave its unit back. */
  v.literal("cancellation"),
  v.literal("received"),
  v.literal("damaged"),
  v.literal("adjustment"),
  /** The count entered when a registration material became an inventory item. */
  v.literal("starting-count"),
  /** Staff changed what an item is packed with while units were set aside. */
  v.literal("parts-change")
);
export type InventoryMovementKind = Infer<typeof inventoryMovementKind>;

export const inventoryHoldState = v.union(
  /** Set aside for the attendee. */
  v.literal("held"),
  /** None was left when the attendee registered; staff were alerted. */
  v.literal("short"),
  /** Handed out, or the class started, so the unit has left storage. */
  v.literal("consumed"),
  /** Given back, or no longer owed. */
  v.literal("released")
);

export const cartItem = v.object({
  productId: v.id("shopProducts"),
  variantId: v.string(),
  quantity: v.number(),
});
