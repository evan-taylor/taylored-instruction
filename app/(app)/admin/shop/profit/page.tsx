import type { Metadata } from "next";
import { ShopProfit } from "@/components/admin/shop-profit";

export const metadata: Metadata = {
  title: "Shop profit · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <ShopProfit />;
}
