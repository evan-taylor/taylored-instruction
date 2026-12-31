"use client";
import { useAction, useMutation, useQuery } from "convex/react";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, Select, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  type CreditAddress,
  type CreditPrice,
  formatExpiry,
} from "@/shared/registration/credit";
import { formatMoney } from "@/shared/registration/domain";
import { errorText } from "./errors";
import { showInvalid } from "./show-step";

const STATES =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP".split(
    " "
  );
const ZIP = "[0-9]{5}(-[0-9]{4})?";

export function PriceLines({ price }: { price: CreditPrice }) {
  return (
    <dl className="space-y-1.5 border-slate-200 border-t pt-4 text-sm">
      <div className="flex items-center justify-between gap-3 text-slate-600">
        <dt>Subtotal</dt>
        <dd className="tabular-nums">{formatMoney(price.subtotal)}</dd>
      </div>
      <div className="flex items-center justify-between gap-3 text-slate-600">
        <dt>Sales tax</dt>
        <dd className="tabular-nums">{formatMoney(price.tax)}</dd>
      </div>
      <div className="flex items-center justify-between gap-3 text-emerald-800">
        <dt>Account credit</dt>
        <dd className="tabular-nums">− {formatMoney(price.credit)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-3 pt-1">
        <dt className="font-semibold text-slate-900">Total due today</dt>
        <dd className="font-bold text-slate-900 text-xl tabular-nums">
          {formatMoney(price.due)}
        </dd>
      </div>
    </dl>
  );
}

const EMPTY: CreditAddress = {
  line1: "",
  line2: "",
  city: "",
  state: "",
  postalCode: "",
};

/**
 * The step before the card form when credit is in play: the address sets the
 * sales tax, credit covers what it can, and only the rest needs a card.
 */
export function CreditStep({
  orderId,
  requestKey,
  price,
  onPrice,
  onCard,
  onConfirming,
}: {
  orderId: Id<"registrationOrders">;
  requestKey: string;
  /** The total after tax and credit, once the address has set it. */
  price: CreditPrice | null;
  onPrice: (price: CreditPrice | null) => void;
  /** The buyer accepted a remaining balance and is ready to enter a card. */
  onCard: (price: CreditPrice) => void;
  /** Leaving mid-confirmation must not release the seats. */
  onConfirming: (confirming: boolean) => void;
}) {
  const getPrice = useAction(api.registrationCreditCheckout.price);
  const confirm = useMutation(api.registrationCredits.confirm);
  const [address, setAddress] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch: Partial<CreditAddress>) =>
    setAddress((current) => ({ ...current, ...patch }));

  async function calculate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onPrice(
        await getPrice({
          orderId,
          requestKey,
          address: {
            line1: address.line1.trim(),
            line2: address.line2?.trim() || undefined,
            city: address.city.trim(),
            state: address.state,
            postalCode: address.postalCode.trim(),
          },
        })
      );
    } catch (cause) {
      setError(
        errorText(cause, "We couldn’t work out your total. Please try again.")
      );
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    setError("");
    onConfirming(true);
    try {
      await confirm({ orderId, requestKey });
      window.location.assign("/registration/success");
    } catch (cause) {
      onConfirming(false);
      setBusy(false);
      setError(
        errorText(
          cause,
          "We couldn’t confirm your registration. Please try again."
        )
      );
    }
  }

  if (price) {
    return (
      <div className="space-y-5">
        <PriceLines price={price} />
        {price.due === 0 ? (
          <p className="text-slate-600 text-sm" role="status">
            Your credit covers everything. No card needed.
          </p>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button
          className="w-full"
          disabled={busy}
          onClick={() => (price.due === 0 ? finish() : onCard(price))}
          type="button"
        >
          {price.due === 0
            ? (busy && "Confirming…") || "Confirm registration"
            : `Pay ${formatMoney(price.due)} by card`}
        </Button>
        <Button
          className="w-full"
          disabled={busy}
          onClick={() => onPrice(null)}
          size="sm"
          type="button"
          variant="ghost"
        >
          Change billing address
        </Button>
      </div>
    );
  }
  return (
    <form className="space-y-4" onInvalid={showInvalid} onSubmit={calculate}>
      <fieldset className="min-w-0 space-y-4 border-0 p-0" disabled={busy}>
        <legend className="mb-1 font-semibold text-slate-900">
          Billing address
        </legend>
        <p className="text-slate-500 text-sm">
          We need this to work out sales tax before taking off your credit.
        </p>
        <Field label="Street address" required>
          {(props) => (
            <TextInput
              {...props}
              autoComplete="billing address-line1"
              onChange={(e) => set({ line1: e.target.value })}
              required
              value={address.line1}
            />
          )}
        </Field>
        <Field label="Apartment or suite">
          {(props) => (
            <TextInput
              {...props}
              autoComplete="billing address-line2"
              onChange={(e) => set({ line2: e.target.value })}
              value={address.line2}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
          <Field label="City" required>
            {(props) => (
              <TextInput
                {...props}
                autoComplete="billing address-level2"
                onChange={(e) => set({ city: e.target.value })}
                required
                value={address.city}
              />
            )}
          </Field>
          <Field label="State" required>
            {(props) => (
              <Select
                {...props}
                autoComplete="billing address-level1"
                onChange={(e) => set({ state: e.target.value })}
                required
                value={address.state}
              >
                <option value="">State</option>
                {STATES.map((state) => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="ZIP code" required>
            {(props) => (
              <TextInput
                {...props}
                autoComplete="billing postal-code"
                inputMode="numeric"
                onChange={(e) => set({ postalCode: e.target.value })}
                pattern={ZIP}
                required
                title="Enter a 5-digit ZIP code"
                value={address.postalCode}
              />
            )}
          </Field>
        </div>
      </fieldset>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button className="w-full" disabled={busy} type="submit">
        {busy ? "Working out your total…" : "Apply credit and see total"}
      </Button>
    </form>
  );
}

/** The signed-in person's balance, shown in the portal only when they have one. */
export function CreditBalance() {
  const mine = useQuery(api.registrationCredits.mine, {});
  if (!mine?.total) {
    return null;
  }
  return (
    <Card>
      <CardHeader className="sm:items-center">
        <div>
          <CardTitle>Account credit</CardTitle>
          <CardDescription>
            Comes off your total when you register while signed in.
          </CardDescription>
        </div>
        <p className="font-bold text-2xl text-slate-900 tabular-nums">
          {formatMoney(mine.total)}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="list-none divide-y divide-slate-100 p-0 text-sm">
          {mine.credits.map((credit) => (
            <li
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
              key={credit.id}
            >
              <span className="ph-no-capture sentry-mask font-mono text-slate-900">
                {credit.code}
              </span>
              <span className="text-slate-600">
                <span className="font-medium text-slate-900 tabular-nums">
                  {formatMoney(credit.available)}
                </span>{" "}
                {credit.expires === undefined
                  ? "· never expires"
                  : `· expires ${formatExpiry(credit.expires)}`}
              </span>
            </li>
          ))}
        </ul>
        <Button href="/classes" size="sm" variant="secondary">
          Find a class
        </Button>
      </CardContent>
    </Card>
  );
}
