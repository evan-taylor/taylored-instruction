/** Browser shop telemetry. Product and cart facts only, never buyer details. */
export const SHOP_EVENTS = [
  "product_viewed",
  "add_to_cart",
  "checkout_started",
] as const;
export type ShopEvent = (typeof SHOP_EVENTS)[number];

const PROPERTY_NAMES = new Set([
  "order_id",
  "product_id",
  "product_slug",
  "variant_id",
  "kind",
  "cents",
  "quantity",
  "instructors_only",
  "line_count",
  "item_count",
  "subtotal_cents",
  "tax_cents",
  "currency",
  "has_physical",
  "has_keycode",
  "has_file",
]);

export function shopProperties(properties: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(properties).filter(
      ([key, value]) =>
        PROPERTY_NAMES.has(key) &&
        (typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value)) ||
          (typeof value === "string" && value.length <= 200))
    )
  );
}
