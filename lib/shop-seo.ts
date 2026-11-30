import type { FunctionReturnType } from "convex/server";
import type { Metadata } from "next";
import { markdownText } from "@/components/shop/markdown";
import type { api } from "@/convex/_generated/api";
import { buildPageMetadata, SITE_NAME, SITE_URL } from "@/lib/seo";
import { priceRange } from "@/shared/shop/domain";

export type ShopProduct = NonNullable<
  FunctionReturnType<typeof api.shop.product>
>;

const DESCRIPTION_LENGTH = 160;

function clip(text: string) {
  if (text.length <= DESCRIPTION_LENGTH) {
    return text;
  }
  const cut = text.slice(0, DESCRIPTION_LENGTH - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")) || cut}…`;
}

export function productPath(slug: string) {
  return `/shop/${slug}`;
}

export function categoryPath(slug: string) {
  return `/shop/category/${slug}`;
}

export function productDescription(product: ShopProduct) {
  return (
    clip(markdownText(product.description)) ||
    `Buy ${product.title} from ${SITE_NAME}.`
  );
}

export function productMetadata(product: ShopProduct): Metadata {
  const description = productDescription(product);
  const title = `${product.title} | ${SITE_NAME} Shop`;
  const base = buildPageMetadata({
    title,
    description,
    path: productPath(product.slug),
    image: { title: product.title, eyebrow: "Shop" },
  });
  const [first] = product.images;
  if (!first) {
    return base;
  }
  const images = [{ url: first.url, alt: first.alt }];
  return {
    ...base,
    openGraph: { ...base.openGraph, images },
    twitter: { ...base.twitter, images },
  };
}

function money(cents: number) {
  return (cents / 100).toFixed(2);
}

export function productSchema(product: ShopProduct) {
  const url = `${SITE_URL}${productPath(product.slug)}`;
  const { min, max } = priceRange(product.variants);
  const availability = product.variants.some((variant) => variant.inStock)
    ? "https://schema.org/InStock"
    : "https://schema.org/OutOfStock";
  const [only] = product.variants;
  const offers =
    min === max
      ? {
          "@type": "Offer",
          price: money(min),
          priceCurrency: "USD",
          availability,
          url,
          seller: { "@id": `${SITE_URL}/#organization` },
        }
      : {
          "@type": "AggregateOffer",
          lowPrice: money(min),
          highPrice: money(max),
          offerCount: product.variants.length,
          priceCurrency: "USD",
          availability,
          url,
          seller: { "@id": `${SITE_URL}/#organization` },
        };
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    name: product.title,
    description: productDescription(product),
    url,
    image: product.images.map((image) => image.url),
    ...(product.variants.length === 1 && only?.sku ? { sku: only.sku } : {}),
    ...(product.categories[0] ? { category: product.categories[0].title } : {}),
    offers,
  };
}
