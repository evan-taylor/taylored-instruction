import type { Metadata } from "next";
import { Suspense } from "react";
import { NewShopProduct } from "@/components/admin/shop-product-editor";
import { Skeleton } from "@/components/ui/page-header";

export const metadata: Metadata = {
  title: "New product · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <NewShopProduct />
    </Suspense>
  );
}
