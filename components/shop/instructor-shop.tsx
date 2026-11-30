"use client";
import { useQuery } from "convex/react";
import Link from "next/link";
import { ProductGrid, ShopHeader } from "@/components/shop/catalog";
import { ShopMarkdown } from "@/components/shop/markdown";
import { ProductView } from "@/components/shop/product-view";
import { Button } from "@/components/ui/Button";
import { EmptyState, Skeleton } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import { useProfile } from "@/hooks/useProfile";

const BASE_PATH = "/instructor/shop";

function NoAccess() {
  return (
    <EmptyState
      action={
        <Button href="/shop" size="sm">
          Browse the shop
        </Button>
      }
      description="The instructor shop is for signed-in instructors and aligned instructors. Sign in with your instructor account, or contact us if you think you should have access."
      title="Instructors only"
    />
  );
}

export function InstructorShop() {
  const { session, loading } = useProfile();
  const products = useQuery(api.shop.instructorCatalog, session ? {} : "skip");
  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-10">
      <ShopHeader
        description="eCards and course materials for our instructors and aligned instructors. eCards are assigned by our staff after you pay."
        eyebrow="Instructor shop"
        title="eCards and materials"
      />
      {loading || (session && products === undefined) ? (
        <Skeleton className="h-64" />
      ) : null}
      {!loading && (!session || products === null) ? <NoAccess /> : null}
      {products ? (
        <ProductGrid basePath={BASE_PATH} products={products} />
      ) : null}
    </div>
  );
}

export function InstructorProduct({ slug }: { slug: string }) {
  const { session, loading } = useProfile();
  const product = useQuery(
    api.shop.instructorProduct,
    session ? { slug } : "skip"
  );
  if (loading || (session && product === undefined)) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10">
        <Skeleton className="h-96" />
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 lg:py-12">
      <nav aria-label="Breadcrumb" className="mb-6 text-sm">
        <Link className="text-slate-500 hover:text-slate-900" href={BASE_PATH}>
          Instructor shop
        </Link>
      </nav>
      {product ? (
        <ProductView
          description={<ShopMarkdown source={product.description} />}
          product={product}
        />
      ) : (
        <NoAccess />
      )}
    </div>
  );
}
