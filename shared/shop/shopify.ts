import { htmlToMarkdown, reservedProductSlug, slugify } from "./domain";

export const SHOPIFY_DOMAIN = "taylored-instruction.myshopify.com";
const MYSHOPIFY = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/u;
const QUERY = /\?.*$/u;

export type ShopifyImage = {
  id: number;
  src: string;
  alt?: string | null;
  position?: number;
};
export type ShopifyVariant = {
  id: number;
  title: string;
  option1: string | null;
  option2: string | null;
  option3: string | null;
  sku?: string | null;
  price: string;
  requires_shipping?: boolean;
  featured_image?: { id: number } | null;
};
export type ShopifyProduct = {
  id: number;
  title: string;
  handle: string;
  body_html: string | null;
  images: ShopifyImage[];
  options: { name: string; values: string[] }[];
  variants: ShopifyVariant[];
};
export type ShopifyCollection = {
  id: number;
  handle: string;
  title: string;
  description?: string | null;
  products_count?: number;
};

export function shopifyDomain(value: string | undefined) {
  const domain = (value ?? SHOPIFY_DOMAIN).trim().toLowerCase();
  if (!MYSHOPIFY.test(domain)) {
    throw new Error("Use the store's myshopify.com domain");
  }
  return domain;
}

/** Image identity across imports: the CDN path without its cache-busting query. */
export function imageSource(src: string) {
  return src.replace(QUERY, "");
}

/** Shopify's placeholder option for products without real options. */
function hasRealOptions(product: ShopifyProduct) {
  const [first] = product.options;
  return !(
    product.options.length === 1 &&
    first?.name === "Title" &&
    first.values.length === 1 &&
    first.values[0] === "Default Title"
  );
}

/** Collections worth a storefront category: visible ones with products. */
export function storefrontCollection(collection: ShopifyCollection) {
  return (
    !collection.title.toLowerCase().startsWith("hidden") &&
    (collection.products_count ?? 1) > 0
  );
}

function priceCents(price: string) {
  const cents = Math.round(Number(price) * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new Error(`Unexpected Shopify price ${price}`);
  }
  return cents;
}

function productSlug(product: ShopifyProduct) {
  const slug = slugify(product.handle) || slugify(product.title);
  return reservedProductSlug(slug) ? `${slug}-product` : slug;
}

/** The catalog fields of a Shopify product, before images are stored. */
export function fromShopify(product: ShopifyProduct) {
  const real = hasRealOptions(product);
  const imageIds = [...product.images]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((image) => image.id);
  return {
    title: product.title.trim(),
    slug: productSlug(product),
    description: htmlToMarkdown(product.body_html ?? ""),
    options: real
      ? product.options.map((option) => ({
          name: option.name,
          values: option.values,
        }))
      : [],
    variants: product.variants.map((variant) => {
      const image = variant.featured_image
        ? imageIds.indexOf(variant.featured_image.id)
        : -1;
      return {
        id: `shopify-${variant.id}`,
        options: real
          ? [variant.option1, variant.option2, variant.option3]
              .slice(0, product.options.length)
              .map((value) => value ?? "")
          : [],
        cents: priceCents(variant.price),
        sku: variant.sku?.trim() || undefined,
        image: image >= 0 ? image : undefined,
        shopifyId: String(variant.id),
      };
    }),
    shopify: { id: String(product.id), handle: product.handle },
  };
}
