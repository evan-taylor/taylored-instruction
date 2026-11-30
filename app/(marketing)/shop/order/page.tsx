import type { Metadata } from "next";
import { OrderComplete } from "@/components/shop/order-complete";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Order received | Taylored Instruction",
  description: "Thanks for your order.",
  path: "/shop/order",
  noIndex: true,
});

export default function OrderPage() {
  return (
    <div className="container py-16 lg:py-24">
      <OrderComplete />
    </div>
  );
}
