import type { BadgeTone } from "@/components/ui/badge";
import type { Doc } from "@/convex/_generated/dataModel";
import { formatMoney } from "@/shared/registration/domain";
import { priceRange } from "@/shared/shop/domain";
import type { ProductKind, ShopOrderStatus } from "@/shared/shop/validators";

export const KIND_LABELS: Record<ProductKind, string> = {
  physical: "Physical",
  keycode: "Course material",
  file: "Digital file or link",
  manual: "Delivered by staff",
};

export const ORDER_STATUS: Record<
  ShopOrderStatus,
  { label: string; tone: BadgeTone }
> = {
  checkout: { label: "Checkout open", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
  invoiced: { label: "Invoice sent", tone: "warning" },
  voided: { label: "Voided", tone: "neutral" },
  paid: { label: "Paid", tone: "info" },
  awaiting_shipping: { label: "Awaiting shipping", tone: "attention" },
  shipped: { label: "Shipped", tone: "primary" },
  fulfilled: { label: "Fulfilled", tone: "success" },
  refunded: { label: "Refunded", tone: "neutral" },
};

export function priceLabel(variants: { cents: number }[]) {
  const { min, max } = priceRange(variants);
  return min === max
    ? formatMoney(min)
    : `${formatMoney(min)} – ${formatMoney(max)}`;
}

/** Everything the buyer paid: items, item tax, and a collected shipping charge. */
export function orderTotal(order: Doc<"shopOrders">) {
  const shipping =
    order.shipping?.state === "paid"
      ? (order.shipping.cents ?? 0) + (order.shipping.tax ?? 0)
      : 0;
  return order.subtotal + order.tax + shipping;
}
