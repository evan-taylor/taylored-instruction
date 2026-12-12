import { IconPackage } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import type { FunctionReturnType } from "convex/server";
import Image from "next/image";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { api } from "@/convex/_generated/api";
import { categoryPath, productPath } from "@/lib/shop-seo";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/registration/domain";

type Catalog = NonNullable<FunctionReturnType<typeof api.shop.catalog>>;
type ProductCard = Catalog["products"][number];
type Category = FunctionReturnType<typeof api.shop.categories>[number];

/** Convex storage URLs on hosted deployments are optimized; local ones are not. */
export function optimizable(url: string) {
  return url.startsWith("https://");
}

export function priceLabel(minCents: number, maxCents: number) {
  return minCents === maxCents
    ? formatMoney(minCents)
    : `From ${formatMoney(minCents)}`;
}

function ProductTile({
  product,
  eager,
  basePath,
}: {
  product: ProductCard;
  eager: boolean;
  basePath: string;
}) {
  return (
    <li>
      <Link
        className="group block rounded-xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-4"
        href={
          basePath ? `${basePath}/${product.slug}` : productPath(product.slug)
        }
      >
        <div className="relative aspect-square overflow-hidden rounded-xl bg-white outline outline-1 outline-black/5 -outline-offset-1">
          {product.image ? (
            <Image
              alt={product.image.alt}
              className="object-contain p-4 transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none"
              fill
              priority={eager}
              sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
              src={product.image.url}
              unoptimized={!optimizable(product.image.url)}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-slate-300">
              <IconPackage aria-hidden="true" size={40} />
            </div>
          )}
          {product.inStock ? null : (
            <Badge className="absolute top-3 left-3" tone="neutral">
              Sold out
            </Badge>
          )}
        </div>
        <div className="mt-3 space-y-1">
          <h3 className="mb-0 font-medium text-base text-slate-900 leading-snug group-hover:text-primary">
            {product.title}
          </h3>
          <p className="mb-0 text-slate-600 text-sm tabular-nums">
            {priceLabel(product.minCents, product.maxCents)}
          </p>
          {product.instructorsOnly ? (
            <p className="mb-0 text-slate-500 text-xs">Instructors only</p>
          ) : null}
        </div>
      </Link>
    </li>
  );
}

export function ProductGrid({
  products,
  basePath = "",
}: {
  products: ProductCard[];
  /** Where product links point when not the public shop. */
  basePath?: string;
}) {
  if (!products.length) {
    return (
      <div className="rounded-xl border border-slate-200 border-dashed px-6 py-16 text-center">
        <p className="mb-1 font-semibold text-slate-800">Nothing here yet</p>
        <p className="mb-0 text-slate-500 text-sm">
          Check back soon, or contact us for anything you need.
        </p>
      </div>
    );
  }
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 sm:gap-x-6 lg:grid-cols-4">
      {products.map((product, index) => (
        <ProductTile
          basePath={basePath}
          eager={index < 4}
          key={product.id}
          product={product}
        />
      ))}
    </ul>
  );
}

export function CategoryNav({
  categories,
  active,
}: {
  categories: Category[];
  active?: string;
}) {
  if (!categories.length) {
    return null;
  }
  const chip =
    "inline-flex min-h-9 items-center whitespace-nowrap rounded-full border px-4 text-sm transition-colors pointer-coarse:min-h-11";
  const chips = [
    { href: "/shop", label: "All products", current: active === undefined },
    ...categories.map((category) => ({
      href: categoryPath(category.slug),
      label: category.title,
      current: active === category.slug,
    })),
  ];
  return (
    <nav aria-label="Shop categories" className="-mx-4 overflow-x-auto px-4">
      <ul className="flex gap-2 pb-1">
        {chips.map((item) => (
          <li key={item.href}>
            <Link
              aria-current={item.current ? "page" : undefined}
              className={cn(
                chip,
                item.current
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:text-slate-900"
              )}
              href={item.href}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function ShopHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="max-w-2xl">
      <p className="mb-2 font-medium text-primary text-sm">{eyebrow}</p>
      <h1 className="mb-3 text-balance font-semibold text-3xl text-slate-900 tracking-tight lg:text-4xl">
        {title}
      </h1>
      {description ? (
        <p className="mb-0 text-pretty text-lg text-slate-600">{description}</p>
      ) : null}
    </div>
  );
}
