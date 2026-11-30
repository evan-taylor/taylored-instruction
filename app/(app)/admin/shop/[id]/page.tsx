import type { Metadata } from "next";
import { Suspense } from "react";
import { EditShopProduct } from "@/components/admin/shop-product-editor";
import { Skeleton } from "@/components/ui/page-header";
import type { Id } from "@/convex/_generated/dataModel";

export const metadata: Metadata = {
  title: "Product · Admin · Taylored Instruction",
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
      <EditShopProduct id={id as Id<"shopProducts">} />
    </Suspense>
  );
}
