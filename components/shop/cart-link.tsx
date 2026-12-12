"use client";
import { IconBasket1 } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Link from "next/link";
import { useCart } from "@/lib/shop-cart";
import { cn } from "@/lib/utils";
import { itemCount } from "@/shared/shop/cart";

/** Header cart button, shown once the cart holds something. */
export function CartLink({
  className,
  onClick,
}: {
  className?: string;
  onClick?: () => void;
}) {
  const count = itemCount(useCart());
  if (!count) {
    return null;
  }
  return (
    <Link
      aria-label={`Cart, ${count} ${count === 1 ? "item" : "items"}`}
      className={cn(
        "relative inline-flex h-11 w-11 items-center justify-center rounded-md text-text-light transition-colors hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary",
        className
      )}
      href="/shop/cart"
      onClick={onClick}
    >
      <IconBasket1 aria-hidden="true" size={22} />
      <span className="absolute top-1 right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 font-semibold text-[11px] text-white tabular-nums">
        {count > 99 ? "99+" : count}
      </span>
    </Link>
  );
}
