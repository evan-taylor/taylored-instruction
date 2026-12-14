"use client";
import {
  IconBasket1,
  IconMinusLarge,
  IconPackage,
  IconPlusLarge,
  IconTrashCan,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useAction, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Image from "next/image";
import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorText } from "@/components/registration/errors";
import { Button } from "@/components/ui/Button";
import { Field, TextInput } from "@/components/ui/field";
import { EmptyState, Notice, Skeleton } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { registrationAnalyticsContext } from "@/lib/registration-analytics";
import { trackShop } from "@/lib/shop-analytics";
import { cart, useCart } from "@/lib/shop-cart";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/registration/domain";
import { itemCount, quoteForCart } from "@/shared/shop/cart";
import { MAX_LINE_QUANTITY, SHIPPING_CONSENT } from "@/shared/shop/domain";
import { optimizable } from "./catalog";

type Line = FunctionReturnType<typeof api.shop.quote>["lines"][number];

function LineRow({ line }: { line: Line }) {
  const target = { productId: line.productId, variantId: line.variantId };
  const step =
    "inline-flex h-9 w-9 items-center justify-center text-slate-600 transition-colors hover:text-slate-900 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11";
  return (
    <li className="flex gap-4 py-5">
      <div className="relative size-20 shrink-0 overflow-hidden rounded-lg bg-white outline outline-1 outline-black/5 -outline-offset-1 sm:size-24">
        {line.image ? (
          <Image
            alt={line.image.alt}
            className="object-contain p-2"
            fill
            sizes="96px"
            src={line.image.url}
            unoptimized={!optimizable(line.image.url)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-slate-300">
            <IconPackage aria-hidden="true" size={28} />
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:justify-between">
        <div className="min-w-0">
          {line.path ? (
            <Link
              className="font-medium text-slate-900 hover:text-primary"
              href={line.path}
            >
              {line.title}
            </Link>
          ) : (
            <p className="font-medium text-slate-900">{line.title}</p>
          )}
          {line.variantTitle ? (
            <p className="text-slate-500 text-sm">{line.variantTitle}</p>
          ) : null}
          <p className="text-slate-500 text-sm tabular-nums">
            {formatMoney(line.cents)} each
          </p>
          {line.problem ? (
            <p className="mt-1 text-rose-700 text-sm">{line.problem}</p>
          ) : null}
        </div>
        <div className="flex items-center gap-3 sm:flex-col sm:items-end sm:justify-between">
          <p className="order-last ml-auto font-medium text-slate-900 tabular-nums sm:order-first sm:ml-0">
            {formatMoney(line.cents * line.quantity)}
          </p>
          <div className="flex items-center gap-1">
            <div className="inline-flex items-center rounded-lg border border-slate-300">
              <button
                aria-label={`Decrease quantity of ${line.title}`}
                className={step}
                disabled={line.quantity <= 1}
                onClick={() => cart.changeQuantity(target, -1)}
                type="button"
              >
                <IconMinusLarge aria-hidden="true" size={14} />
              </button>
              <span className="w-8 text-center text-sm tabular-nums">
                <span className="sr-only">Quantity </span>
                {line.quantity}
              </span>
              <button
                aria-label={`Increase quantity of ${line.title}`}
                className={step}
                disabled={line.quantity >= MAX_LINE_QUANTITY}
                onClick={() => cart.changeQuantity(target, 1)}
                type="button"
              >
                <IconPlusLarge aria-hidden="true" size={14} />
              </button>
            </div>
            <button
              aria-label={`Remove ${line.title}`}
              className="inline-flex h-9 pointer-coarse:h-11 pointer-coarse:w-11 w-9 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700"
              onClick={() => cart.remove(target)}
              type="button"
            >
              <IconTrashCan aria-hidden="true" size={16} />
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

export function CartView() {
  const lines = useCart();
  const items = lines.map((line) => ({
    productId: line.productId as Id<"shopProducts">,
    variantId: line.variantId,
    quantity: line.quantity,
  }));
  const latestQuote = useQuery(
    api.shop.quote,
    items.length ? { items } : "skip"
  );
  const [lastQuote, setLastQuote] = useState(latestQuote);
  if (latestQuote !== undefined && latestQuote !== lastQuote) {
    setLastQuote(latestQuote);
  }
  const profile = useQuery(api.profiles.getProfile);
  const checkout = useAction(api.shopCheckout.checkout);
  const cancelCheckout = useAction(api.shopCheckout.cancelCheckout);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const request = useRef<{ key: string; signature: string } | null>(null);
  const emailTouched = useRef(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    const canceled = url.searchParams.get("canceled");
    if (!canceled) {
      return;
    }
    url.searchParams.delete("canceled");
    window.history.replaceState(null, "", url);
    cancelCheckout({ requestKey: canceled }).catch(() => null);
  }, [cancelCheckout]);

  useEffect(() => {
    if (profile?.email && !emailTouched.current) {
      setEmail(profile.email);
    }
  }, [profile?.email]);

  if (!lines.length) {
    return (
      <EmptyState
        action={<Button href="/shop">Browse the shop</Button>}
        description="Add AEDs, supplies or course materials and they'll show up here."
        icon={<IconBasket1 aria-hidden="true" size={32} />}
        title="Your cart is empty"
      />
    );
  }
  const priced = latestQuote ?? lastQuote;
  if (!priced) {
    return (
      <div aria-busy="true" className="space-y-4" role="status">
        <span className="sr-only">Loading your cart…</span>
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    );
  }

  const quote = {
    ...quoteForCart(priced, lines),
    needsShipping: priced.needsShipping,
  };
  const blocked = quote.lines.some((line) => line.problem);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (blocked || !quote.current) {
      return;
    }
    setError(null);
    setSubmitting(true);
    const signature = JSON.stringify([items, name.trim(), email.trim()]);
    if (request.current?.signature !== signature) {
      request.current = { key: crypto.randomUUID(), signature };
    }
    trackShop("checkout_started", {
      line_count: quote.lines.length,
      item_count: itemCount(quote.lines),
      subtotal_cents: quote.subtotal,
      currency: "usd",
      has_physical: quote.lines.some((line) => line.kind === "physical"),
      has_keycode: quote.lines.some((line) => line.kind === "keycode"),
      has_file: quote.lines.some((line) => line.kind === "file"),
    });
    try {
      const { url } = await checkout({
        items,
        name: name.trim(),
        email: email.trim(),
        requestKey: request.current.key,
        analytics: registrationAnalyticsContext(),
        shippingConsent: quote.needsShipping ? consent : undefined,
      });
      window.location.assign(url);
    } catch (caught) {
      setError(errorText(caught));
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-12">
      <section aria-labelledby="cart-items">
        <h2 className="sr-only" id="cart-items">
          Items
        </h2>
        <ul className="divide-y divide-slate-200 border-slate-200 border-y">
          {quote.lines.map((line) => (
            <LineRow key={`${line.productId}:${line.variantId}`} line={line} />
          ))}
        </ul>
        <Link
          className="mt-4 inline-block font-medium text-primary text-sm hover:underline"
          href="/shop"
        >
          Continue shopping
        </Link>
      </section>
      <form
        className="h-fit space-y-5 rounded-2xl bg-slate-50 p-6 outline outline-1 outline-black/5 lg:sticky lg:top-28"
        onSubmit={submit}
      >
        <h2 className="mb-0 font-semibold text-lg text-slate-900">
          Order summary
        </h2>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between">
            <dt className="text-slate-600">Subtotal</dt>
            <dd className="font-medium text-slate-900 tabular-nums">
              {formatMoney(quote.subtotal)}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-600">Tax</dt>
            <dd className="text-slate-500">Calculated at checkout</dd>
          </div>
          {quote.needsShipping ? (
            <div className="flex justify-between gap-4">
              <dt className="text-slate-600">Shipping</dt>
              <dd className="text-right text-slate-500">Charged later</dd>
            </div>
          ) : null}
        </dl>
        <div className="space-y-4 border-slate-200 border-t pt-5">
          <Field label="Name" required>
            {(props) => (
              <TextInput
                {...props}
                autoComplete="name"
                maxLength={120}
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            )}
          </Field>
          <Field
            hint="Your receipt and order updates go here."
            label="Email"
            required
          >
            {(props) => (
              <TextInput
                {...props}
                autoComplete="email"
                inputMode="email"
                onChange={(event) => {
                  emailTouched.current = true;
                  setEmail(event.target.value);
                }}
                required
                spellCheck={false}
                type="email"
                value={email}
              />
            )}
          </Field>
          {quote.needsShipping ? (
            <label className="flex items-start gap-3 text-slate-700 text-sm">
              <input
                checked={consent}
                className="mt-0.5 pointer-coarse:size-5 size-4 shrink-0 accent-primary"
                onChange={(event) => setConsent(event.target.checked)}
                required
                type="checkbox"
              />
              <span>{SHIPPING_CONSENT}</span>
            </label>
          ) : null}
        </div>
        {blocked ? (
          <Notice tone="warning">
            Fix or remove the items marked above to check out.
          </Notice>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button
          className={cn("w-full", submitting && "cursor-wait")}
          disabled={
            blocked || submitting || !quote.current || !quote.lines.length
          }
          type="submit"
        >
          {submitting ? "Opening secure checkout…" : "Check out"}
        </Button>
        <p className="text-center text-slate-500 text-xs">
          You'll pay on Stripe's secure checkout page.
        </p>
      </form>
    </div>
  );
}
