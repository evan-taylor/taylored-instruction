import { captureException } from "@sentry/nextjs";
import { fetchQuery } from "convex/nextjs";
import { cacheLife } from "next/cache";
import {
  CategoryNav,
  ProductGrid,
  ShopHeader,
} from "@/components/shop/catalog";
import { api } from "@/convex/_generated/api";
import { buildPageMetadata, SITE_URL } from "@/lib/seo";
import {
  generateJSONLD,
  getBreadcrumbSchema,
  getWebPageSchema,
} from "@/lib/structuredData";

const title = "Shop AEDs & CPR Training Supplies | Taylored Instruction";
const description =
  "Buy AEDs, CPR training supplies, course materials and instructor resources from Taylored Instruction in Vancouver, WA.";

export const metadata = buildPageMetadata({
  title,
  description,
  path: "/shop",
  keywords: [
    "buy AED",
    "CPR training supplies",
    "AHA instructor materials",
    "CPR manikins",
  ],
  image: { title: "Shop", eyebrow: "AEDs and training supplies" },
});

export default async function ShopPage() {
  "use cache";
  cacheLife("minutes");
  // The build prerenders this before Convex deploys the shop functions, so a
  // missing or unreachable backend renders an empty shop that revalidates.
  const [catalog, categories] = await Promise.all([
    fetchQuery(api.shop.catalog, {}).catch((error) => {
      captureException(error);
      return null;
    }),
    fetchQuery(api.shop.categories, {}).catch((error) => {
      captureException(error);
      return [];
    }),
  ]);
  const schemas = [
    getWebPageSchema({ name: title, description, path: "/shop" }),
    getBreadcrumbSchema([
      { name: "Home", url: SITE_URL },
      { name: "Shop", url: `${SITE_URL}/shop` },
    ]),
  ];
  return (
    <>
      {schemas.map((schema) => (
        <script
          dangerouslySetInnerHTML={generateJSONLD(schema)}
          key={schema["@type"]}
          type="application/ld+json"
        />
      ))}
      <div className="container space-y-8 py-10 lg:py-14">
        <ShopHeader
          description="AEDs, training supplies and course materials, chosen by the instructors who use them."
          eyebrow="Shop"
          title="Equipment and supplies"
        />
        <CategoryNav categories={categories} />
        <ProductGrid products={catalog?.products ?? []} />
      </div>
    </>
  );
}
