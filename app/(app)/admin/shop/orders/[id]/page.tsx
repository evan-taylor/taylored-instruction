import type { Metadata } from "next";
import { Suspense } from "react";
import { ShopOrderDetail } from "@/components/admin/shop-order-detail";
import { Skeleton } from "@/components/ui/page-header";
import type { Id } from "@/convex/_generated/dataModel";

export const metadata: Metadata = {
  title: "Shop order · Admin · Taylored Instruction",
  robots: { index: false, follow: false },
};

export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={<Skeleton className="h-96" />}>
      <ShopOrderDetail id={id as Id<"shopOrders">} />
    </Suspense>
  );
}
