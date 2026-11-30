import type { OrderLine, ShopOrderStatus } from "./validators";

export const MAX_LINE_QUANTITY = 100;
export const MAX_CART_LINES = 30;
/** Minutes a shop Checkout Session stays open; Stripe's minimum is 30. */
export const SHOP_CHECKOUT_MINUTES = 60;

/** Shown on the cart page and in Stripe Checkout above the pay button. */
export const SHIPPING_CONSENT =
  "Shipping is calculated after we order from our distributor and will be charged to this card. We'll email you the amount first.";

const NON_SLUG = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
/** Shopify allowed 255-character handles; old links must keep resolving. */
const MAX_SLUG = 255;
/** Paths under /shop that belong to the shop itself, not a product. */
const RESERVED_PRODUCT_SLUGS = new Set(["cart", "order", "category"]);

export function slugify(value: string) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(NON_SLUG, "-")
    .replaceAll(EDGE_DASHES, "")
    .slice(0, MAX_SLUG);
}

export function validSlug(value: string) {
  return SLUG.test(value) && value.length <= MAX_SLUG;
}

export function reservedProductSlug(value: string) {
  return RESERVED_PRODUCT_SLUGS.has(value);
}

export function variantTitle(options: string[]) {
  return options.filter(Boolean).join(" / ");
}

export function lineTotal(lines: Pick<OrderLine, "cents" | "quantity">[]) {
  return lines.reduce((sum, line) => sum + line.cents * line.quantity, 0);
}

export function priceRange(variants: { cents: number }[]) {
  const prices = variants.map((variant) => variant.cents);
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

export function needsShipping(lines: Pick<OrderLine, "kind">[]) {
  return lines.some((line) => line.kind === "physical");
}

type StatusInput = {
  lines: Pick<OrderLine, "kind">[];
  paidAt?: number;
  shipping?: { state: string };
  shippedAt?: number;
  deliveredAt?: number;
  staffDelivery?: { at: number };
  /** Keycodes still waiting for stock. */
  waitingCodes: number;
  paid: number;
  refunded: number;
};

/**
 * One status for the admin list, from the order's facts. Refunds win, then
 * shipping progress, then digital delivery.
 */
export function shopOrderStatus(order: StatusInput): ShopOrderStatus {
  if (order.paidAt === undefined) {
    return "checkout";
  }
  if (order.paid > 0 && order.refunded >= order.paid) {
    return "refunded";
  }
  const digitalPending =
    order.waitingCodes > 0 ||
    (order.lines.some((line) => line.kind === "manual") &&
      order.staffDelivery === undefined);
  if (needsShipping(order.lines)) {
    if (order.shippedAt !== undefined) {
      if (order.deliveredAt === undefined) {
        return "shipped";
      }
      return digitalPending ? "paid" : "fulfilled";
    }
    const settled =
      order.shipping?.state === "paid" || order.shipping?.state === "waived";
    return settled ? "paid" : "awaiting_shipping";
  }
  return digitalPending ? "paid" : "fulfilled";
}

const TAGS = /<[^>]+>/gu;
const BREAK = /<br\s*\/?>/giu;
const BLOCK_END = /<\/(p|div|h[1-6]|ul|ol)>/giu;
const LIST_ITEM = /<li[^>]*>/giu;
const HEADING = /<h([1-6])[^>]*>/giu;
const INLINE = /<(strong|b|em|i)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/giu;
const EDGE_SPACE = /^(\s*)([\s\S]*?)(\s*)$/u;
const BLANK_LINES = /\n{3,}/gu;
const SPACES = /[ \t]+/gu;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};
const ENTITY = /&(amp|lt|gt|quot|#39|nbsp);/gu;

/** Shopify's simple product HTML (paragraphs, lists, bold) as Markdown. */
export function htmlToMarkdown(html: string) {
  return html
    .replaceAll(BREAK, "\n")
    .replaceAll(
      HEADING,
      (_, level: string) => `\n\n${"#".repeat(Math.max(2, Number(level)))} `
    )
    .replaceAll(LIST_ITEM, "\n- ")
    .replaceAll(BLOCK_END, "\n\n")
    .replaceAll(INLINE, (_, tag: string, inner: string) => {
      const [, before = "", text = "", after = ""] =
        inner.match(EDGE_SPACE) ?? [];
      const marker =
        tag.toLowerCase().startsWith("b") || tag.toLowerCase() === "strong"
          ? "**"
          : "_";
      return text.replaceAll(TAGS, "").trim()
        ? `${before}${marker}${text}${marker}${after}`
        : `${before}${after}`;
    })
    .replaceAll(TAGS, "")
    .replaceAll(ENTITY, (entity) => ENTITIES[entity] ?? entity)
    .split("\n")
    .map((line) => line.replaceAll(SPACES, " ").trim())
    .join("\n")
    .replaceAll(BLANK_LINES, "\n\n")
    .trim();
}
