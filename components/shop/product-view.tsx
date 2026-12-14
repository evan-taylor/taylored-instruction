"use client";
import {
  IconCheckmark1,
  IconMinusLarge,
  IconPackage,
  IconPlusLarge,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Image from "next/image";
import Link from "next/link";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/page-header";
import { useLoginHref } from "@/hooks/useLoginHref";
import { trackShop } from "@/lib/shop-analytics";
import { cart } from "@/lib/shop-cart";
import type { ShopProduct } from "@/lib/shop-seo";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/registration/domain";
import { MAX_CART_LINES, MAX_LINE_QUANTITY } from "@/shared/shop/domain";
import { optimizable, priceLabel } from "./catalog";

type Variant = ShopProduct["variants"][number];

/** A value is offered when an in-stock variant has it after the earlier picks. */
function available(
  variants: Variant[],
  picks: string[],
  index: number,
  value: string
) {
  return variants.some(
    (variant) =>
      variant.inStock &&
      variant.options[index] === value &&
      picks.slice(0, index).every((pick, i) => variant.options[i] === pick)
  );
}

/** Applies one pick, then moves later options to values still in stock. */
function choose(
  product: ShopProduct,
  picks: string[],
  index: number,
  value: string
) {
  const next = picks.with(index, value);
  for (let i = index + 1; i < product.options.length; i += 1) {
    const current = next[i] ?? "";
    if (!available(product.variants, next, i, current)) {
      const values = product.options[i]?.values ?? [];
      const replacement = values.find((option) =>
        available(product.variants, next, i, option)
      );
      if (replacement !== undefined) {
        next[i] = replacement;
      }
    }
  }
  return next;
}

function Gallery({
  images,
  active,
  onSelect,
  title,
}: {
  images: ShopProduct["images"];
  active: number;
  onSelect: (index: number) => void;
  title: string;
}) {
  const current = images[active] ?? images[0];
  return (
    <div className="space-y-3">
      <div className="relative aspect-square overflow-hidden rounded-2xl bg-white outline outline-1 outline-black/5 -outline-offset-1">
        {current ? (
          <Image
            alt={current.alt}
            className="object-contain p-6 sm:p-10"
            fill
            priority
            sizes="(min-width: 1024px) 50vw, 100vw"
            src={current.url}
            unoptimized={!optimizable(current.url)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-slate-300">
            <IconPackage aria-hidden={false} aria-label={title} size={56} />
          </div>
        )}
      </div>
      {images.length > 1 ? (
        <ul className="grid grid-cols-5 gap-2 sm:grid-cols-6">
          {images.map((image, index) => (
            <li key={image.url}>
              <button
                aria-label={`Show image ${index + 1} of ${images.length}`}
                aria-pressed={index === active}
                className={cn(
                  "relative block aspect-square w-full overflow-hidden rounded-lg bg-white outline outline-1 -outline-offset-1 transition-[outline-color] focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2",
                  index === active
                    ? "outline-2 outline-slate-900"
                    : "outline-black/5 hover:outline-slate-300"
                )}
                onClick={() => onSelect(index)}
                type="button"
              >
                <Image
                  alt=""
                  className="object-contain p-1.5"
                  fill
                  sizes="80px"
                  src={image.url}
                  unoptimized={!optimizable(image.url)}
                />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function OptionPicker({
  product,
  picks,
  onPick,
}: {
  product: ShopProduct;
  picks: string[];
  onPick: (index: number, value: string) => void;
}) {
  return (
    <div className="space-y-5">
      {product.options.map((option, index) => (
        <fieldset key={option.name}>
          <legend className="mb-2 font-medium text-slate-900 text-sm">
            {option.name}
            <span className="ml-2 font-normal text-slate-500">
              {picks[index]}
            </span>
          </legend>
          <div className="flex flex-wrap gap-2">
            {option.values.map((value) => {
              const inStock = available(product.variants, picks, index, value);
              const selected = picks[index] === value;
              return (
                <label
                  className={cn(
                    "relative inline-flex min-h-10 pointer-coarse:min-h-11 cursor-pointer items-center rounded-lg border px-4 text-sm transition-colors has-focus-visible:ring-2 has-focus-visible:ring-primary has-focus-visible:ring-offset-2",
                    selected
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 bg-white text-slate-800 hover:border-slate-400",
                    inStock
                      ? ""
                      : "cursor-not-allowed border-dashed text-slate-400 line-through hover:border-slate-300"
                  )}
                  key={value}
                >
                  <input
                    checked={selected}
                    className="sr-only"
                    disabled={!inStock}
                    name={`option-${index}`}
                    onChange={() => onPick(index, value)}
                    type="radio"
                    value={value}
                  />
                  {value}
                  {inStock ? null : (
                    <span className="sr-only"> (sold out)</span>
                  )}
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function QuantityInput({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  const step =
    "inline-flex h-11 w-11 items-center justify-center text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white">
      <button
        aria-label="Decrease quantity"
        className={cn(step, "rounded-l-lg")}
        disabled={value <= 1}
        onClick={() => onChange(value - 1)}
        type="button"
      >
        <IconMinusLarge aria-hidden="true" size={16} />
      </button>
      <input
        aria-label="Quantity"
        className="h-11 w-12 border-slate-200 border-x text-center text-base tabular-nums focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30"
        inputMode="numeric"
        max={MAX_LINE_QUANTITY}
        min={1}
        onChange={(event) => {
          const next = Number.parseInt(event.target.value, 10);
          if (Number.isFinite(next)) {
            onChange(Math.min(MAX_LINE_QUANTITY, Math.max(1, next)));
          }
        }}
        type="number"
        value={value}
      />
      <button
        aria-label="Increase quantity"
        className={cn(step, "rounded-r-lg")}
        disabled={value >= MAX_LINE_QUANTITY}
        onClick={() => onChange(value + 1)}
        type="button"
      >
        <IconPlusLarge aria-hidden="true" size={16} />
      </button>
    </div>
  );
}

function initialPicks(product: ShopProduct) {
  const first =
    product.variants.find((variant) => variant.inStock) ?? product.variants[0];
  return first?.options ?? [];
}

const KIND_NOTE = {
  physical:
    "Ships to US addresses. Shipping is charged separately after we order it.",
  keycode:
    "Delivered by email after payment as an online access code or download.",
  file: "Download link emailed after payment.",
  manual:
    "Our staff deliver this by hand after payment, usually within one business day.",
} as const;

export function ProductView({
  product,
  description,
}: {
  product: ShopProduct;
  description: ReactNode;
}) {
  const loginUrl = useLoginHref();
  const [picks, setPicks] = useState(() => initialPicks(product));
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState<"added" | "full" | null>(null);
  const variant = product.variants.find((candidate) =>
    candidate.options.every((value, index) => picks[index] === value)
  );
  const [image, setImage] = useState(variant?.image ?? 0);
  const prices = product.variants.map((candidate) => candidate.cents);

  useEffect(() => {
    trackShop("product_viewed", {
      product_id: product.id,
      product_slug: product.slug,
      kind: product.kind,
      cents: Math.min(...product.variants.map((candidate) => candidate.cents)),
      instructors_only: product.instructorsOnly,
    });
  }, [product]);

  function pick(index: number, value: string) {
    const next = choose(product, picks, index, value);
    setPicks(next);
    setAdded(null);
    const chosen = product.variants.find((candidate) =>
      candidate.options.every((option, i) => next[i] === option)
    );
    if (chosen?.image !== undefined) {
      setImage(chosen.image);
    }
  }

  function addToCart() {
    if (!variant?.inStock) {
      return;
    }
    if (!cart.add({ productId: product.id, variantId: variant.id, quantity })) {
      setAdded("full");
      return;
    }
    setAdded("added");
    trackShop("add_to_cart", {
      product_id: product.id,
      product_slug: product.slug,
      variant_id: variant.id,
      kind: product.kind,
      cents: variant.cents,
      quantity,
    });
  }

  const purchasable = Boolean(variant?.inStock);
  return (
    <div className="grid gap-8 lg:grid-cols-2 lg:gap-14">
      <Gallery
        active={image}
        images={product.images}
        onSelect={setImage}
        title={product.title}
      />
      <div className="min-w-0">
        <h1 className="mb-3 font-semibold text-3xl text-slate-900 tracking-tight lg:text-4xl">
          {product.title}
        </h1>
        <p className="mb-6 font-medium text-2xl text-slate-900 tabular-nums">
          {variant
            ? formatMoney(variant.cents)
            : priceLabel(Math.min(...prices), Math.max(...prices))}
        </p>
        {product.instructorsOnly ? (
          <Notice className="mb-6" tone="info">
            For instructors only.{" "}
            <Link
              className="font-medium underline underline-offset-2"
              href={loginUrl}
            >
              Sign in with your instructor account
            </Link>{" "}
            to buy it.
          </Notice>
        ) : null}
        {product.options.length ? (
          <OptionPicker onPick={pick} picks={picks} product={product} />
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <QuantityInput
            onChange={(next) => {
              setQuantity(next);
              setAdded(null);
            }}
            value={quantity}
          />
          <Button
            className="min-w-44 flex-1 sm:flex-none"
            disabled={!purchasable}
            onClick={addToCart}
          >
            {purchasable ? "Add to cart" : "Sold out"}
          </Button>
        </div>
        <div aria-live="polite" className="mt-3 min-h-6 text-sm">
          {added === "full" ? (
            <p className="text-red-700">
              Your cart holds up to {MAX_CART_LINES} different items. Check out
              or{" "}
              <Link
                className="font-medium text-primary underline underline-offset-2"
                href="/shop/cart"
              >
                remove one
              </Link>{" "}
              first.
            </p>
          ) : null}
          {added === "added" ? (
            <p className="flex items-center gap-2 text-emerald-800">
              <IconCheckmark1 aria-hidden="true" size={16} />
              Added to your cart.
              <Link
                className="font-medium text-primary underline underline-offset-2"
                href="/shop/cart"
              >
                View cart
              </Link>
            </p>
          ) : null}
        </div>
        <p className="mt-4 text-slate-500 text-sm">{KIND_NOTE[product.kind]}</p>
        {variant?.sku ? (
          <p className="mt-1 text-slate-400 text-xs">SKU {variant.sku}</p>
        ) : null}
        <div className="mt-8 border-slate-200 border-t pt-8">{description}</div>
      </div>
    </div>
  );
}
