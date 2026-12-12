"use client";
import { IconCircleCheck } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { cart } from "@/lib/shop-cart";

export function OrderComplete() {
  useEffect(() => {
    cart.clear();
    window.history.replaceState(null, "", "/shop/order");
  }, []);
  return (
    <div className="mx-auto max-w-xl text-center">
      <IconCircleCheck
        aria-hidden="true"
        className="mx-auto mb-5 text-emerald-600"
        size={48}
      />
      <h1 className="mb-3 font-semibold text-3xl text-slate-900 tracking-tight">
        Thanks for your order
      </h1>
      <p className="mb-2 text-lg text-slate-600">
        Your receipt is on its way by email. Access codes and downloads arrive
        in their own email as soon as they're ready.
      </p>
      <p className="mb-8 text-slate-600">
        If your order ships, we'll email you the shipping charge before we bill
        it, then a tracking number once it's on the way.
      </p>
      <div className="flex flex-col justify-center gap-3 sm:flex-row">
        <Button href="/registrations">View your orders</Button>
        <Button href="/shop" variant="secondary">
          Keep shopping
        </Button>
      </div>
      <p className="mt-6 text-slate-500 text-sm">
        Sign in with the email you used at checkout to see order history,
        tracking and downloads.
      </p>
    </div>
  );
}
