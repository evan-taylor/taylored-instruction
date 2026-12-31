import { fetchQuery } from "convex/nextjs";
import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { notFound, permanentRedirect } from "next/navigation";
import {
  CategoryNav,
  ProductGrid,
  ShopHeader,
} from "@/components/shop/catalog";
import { api } from "@/convex/_generated/api";
import { buildPageMetadata, SITE_URL } from "@/lib/seo";
import { categoryPath } from "@/lib/shop-seo";
import { generateJSONLD, getBreadcrumbSchema } from "@/lib/structuredData";

type Props = { params: Promise<{ slug: string }> };

/** Next needs one param to prerender the route when the shop has none. */
const PLACEHOLDER = "__no-shop-categories__";

export async function generateStaticParams() {
  "use cache";
  const { categories } = await fetchQuery(api.shop.sitemap, {}).catch(() => ({
    categories: [],
  }));
  return categories.length
    ? categories.map((slug) => ({ slug }))
    : [{ slug: PLACEHOLDER }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  "use cache";
  const { slug } = await params;
  const catalog =
    slug === PLACEHOLDER
      ? null
      : await fetchQuery(api.shop.catalog, { category: slug });
  if (!catalog?.category) {
    return { title: "Shop | Taylored Instruction" };
  }
  const { title } = catalog.category;
  return buildPageMetadata({
    title: `${title} | Taylored Instruction Shop`,
    description:
      catalog.category.description ||
      `Shop ${title.toLowerCase()} from Taylored Instruction in Vancouver, WA.`,
    path: categoryPath(slug),
    image: { title, eyebrow: "Shop" },
  });
}

export default async function CategoryPage({ params }: Props) {
  "use cache";
  cacheLife("minutes");
  const { slug } = await params;
  if (slug === PLACEHOLDER) {
    notFound();
  }
  const [catalog, categories] = await Promise.all([
    fetchQuery(api.shop.catalog, { category: slug }),
    fetchQuery(api.shop.categories, {}),
  ]);
  if (!catalog?.category) {
    permanentRedirect("/shop");
  }
  const { category } = catalog;
  const breadcrumbs = getBreadcrumbSchema([
    { name: "Home", url: SITE_URL },
    { name: "Shop", url: `${SITE_URL}/shop` },
    { name: category.title, url: `${SITE_URL}${categoryPath(slug)}` },
  ]);
  return (
    <>
      <script
        dangerouslySetInnerHTML={generateJSONLD(breadcrumbs)}
        type="application/ld+json"
      />
      <div className="container space-y-8 py-10 lg:py-14">
        <ShopHeader
          description={category.description}
          eyebrow="Shop"
          title={category.title}
        />
        <CategoryNav active={slug} categories={categories} />
        <ProductGrid products={catalog.products} />
      </div>
    </>
  );
}
