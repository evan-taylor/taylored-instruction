import type { Metadata } from "next";
import { OrderHandoffPortal } from "@/components/registration/portal";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Your Order | Taylored Instruction",
  description: "See the class order you just placed with Taylored Instruction.",
  path: "/registrations/order",
  image: { title: "Your order", eyebrow: "Class registration" },
  noIndex: true,
});

export default function Page() {
  return <OrderHandoffPortal />;
}
