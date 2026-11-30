import type { Metadata } from "next";
import { Suspense } from "react";
import { ShopOrders } from "@/components/admin/shop-orders";
import { Skeleton } from "@/components/ui/page-header";

export const metadata: Metadata = {
  title: "Shop orders · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <ShopOrders />
    </Suspense>
  );
}
