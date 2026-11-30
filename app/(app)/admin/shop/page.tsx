import type { Metadata } from "next";
import { Suspense } from "react";
import { ShopProducts } from "@/components/admin/shop-products";
import { Skeleton } from "@/components/ui/page-header";

export const metadata: Metadata = {
  title: "Shop products · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <ShopProducts />
    </Suspense>
  );
}
