import { fetchQuery } from "convex/nextjs";
import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ShopMarkdown } from "@/components/shop/markdown";
import { ProductView } from "@/components/shop/product-view";
import { api } from "@/convex/_generated/api";
import { buildPageMetadata, SITE_URL } from "@/lib/seo";
import {
  categoryPath,
  productMetadata,
  productPath,
  productSchema,
} from "@/lib/shop-seo";
import { generateJSONLD, getBreadcrumbSchema } from "@/lib/structuredData";

type Props = { params: Promise<{ slug: string }> };

/** Next needs one param to prerender the route when the shop is empty. */
const PLACEHOLDER = "__no-shop-products__";

const productFor = cache(async (slug: string) =>
  slug === PLACEHOLDER ? null : await fetchQuery(api.shop.product, { slug })
);

export async function generateStaticParams() {
  "use cache";
  const { products } = await fetchQuery(api.shop.sitemap, {}).catch(() => ({
    products: [],
  }));
  return products.length
    ? products.map(({ slug }) => ({ slug }))
    : [{ slug: PLACEHOLDER }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  "use cache";
  const { slug } = await params;
  const product = await productFor(slug);
  return product
    ? productMetadata(product)
    : buildPageMetadata({
        title: "Product not found | Taylored Instruction",
        description: "This product is no longer available.",
        path: productPath(slug),
        noIndex: true,
      });
}

export default async function ProductPage({ params }: Props) {
  "use cache";
  cacheLife("minutes");
  const { slug } = await params;
  const product = await productFor(slug);
  if (!product) {
    notFound();
  }
  const [category] = product.categories;
  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: SITE_URL },
    { name: "Shop", url: `${SITE_URL}/shop` },
    ...(category
      ? [
          {
            name: category.title,
            url: `${SITE_URL}${categoryPath(category.slug)}`,
          },
        ]
      : []),
    { name: product.title, url: `${SITE_URL}${productPath(product.slug)}` },
  ]);
  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(productSchema(product))}
        type="application/ld+json"
      />
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbs)}
        type="application/ld+json"
      />
      <div className="container py-8 lg:py-12">
        <nav aria-label="Breadcrumb" className="mb-6 text-sm">
          <ol className="flex flex-wrap items-center gap-1.5 text-slate-500">
            <li>
              <Link className="hover:text-slate-900" href="/shop">
                Shop
              </Link>
            </li>
            {category ? (
              <>
                <li aria-hidden="true">/</li>
                <li>
                  <Link
                    className="hover:text-slate-900"
                    href={categoryPath(category.slug)}
                  >
                    {category.title}
                  </Link>
                </li>
              </>
            ) : null}
          </ol>
        </nav>
        <ProductView
          description={<ShopMarkdown source={product.description} />}
          product={product}
        />
      </div>
    </>
  );
}
