import type { Metadata } from "next";
import { CartView } from "@/components/shop/cart-view";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Your cart | Taylored Instruction",
  description: "Review your cart and check out.",
  path: "/shop/cart",
  noIndex: true,
});

export default function CartPage() {
  return (
    <div className="container py-10 lg:py-14">
      <h1 className="mb-8 font-semibold text-3xl text-slate-900 tracking-tight">
        Your cart
      </h1>
      <CartView />
    </div>
  );
}
