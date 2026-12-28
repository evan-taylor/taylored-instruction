"use client";
import { IconCircleCheck } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useAction, useMutation, useQuery } from "convex/react";
import { type FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, Select, TextInput, Toggle } from "@/components/ui/field";
import { Notice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { loginHref } from "@/shared/authRedirect";
import {
  type CreditAddress,
  type CreditPrice,
  formatExpiry,
} from "@/shared/registration/credit";
import { formatMoney } from "@/shared/registration/domain";
import { errorText } from "./errors";

type Redeemed = {
  code: string;
  token: string;
  available: number;
  expires?: number;
};

/**
 * The account credit a checkout will ask for: the signed-in person's balance
 * and a code they typed. The server decides what actually applies.
 */
export function useCheckoutCredit() {
  const mine = useQuery(api.registrationCredits.mine, {});
  const redeem = useMutation(api.registrationCredits.redeem);
  const hint = useMutation(api.registrationCredits.hint);
  const [account, setAccount] = useState(true);
  const [code, setCode] = useState("");
  const [redeemed, setRedeemed] = useState<Redeemed | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const hinted = useRef("");
  const balance = mine?.total ?? 0;
  const own = redeemed
    ? mine?.credits.some((credit) => credit.code === redeemed.code)
    : false;
  const available =
    (account ? balance : 0) +
    (redeemed && !(account && own) ? redeemed.available : 0);

  /** Checks the typed code; null means it can't be used and says why. */
  async function apply(): Promise<Redeemed | null> {
    setChecking(true);
    setError("");
    try {
      const result = await redeem({ code });
      if (!result.ok) {
        setError(result.message);
        return null;
      }
      setRedeemed(result);
      setCode("");
      return result;
    } catch (cause) {
      setError(errorText(cause, "We couldn’t check that code. Try again."));
      return null;
    } finally {
      setChecking(false);
    }
  }

  return {
    mine,
    account,
    setAccount,
    code,
    setCode: (value: string) => {
      setCode(value);
      setError("");
    },
    redeemed,
    remove: () => setRedeemed(null),
    error,
    checking,
    apply,
    available,
    suggested: suggested && !mine,
    /** Asks once per address whether a guest should be told to sign in. */
    async suggest(email: string) {
      const address = email.trim().toLowerCase();
      if (mine || !address.includes("@") || hinted.current === address) {
        return;
      }
      hinted.current = address;
      try {
        setSuggested((await hint({ email: address })) === true);
      } catch {
        // Only a suggestion; checkout works the same without it.
      }
    },
    /** The claim to send, applying a code left in the field; null when that code is bad. */
    async claim() {
      const applied = code.trim() ? await apply() : redeemed;
      if (code.trim() && !applied) {
        return null;
      }
      const wantsAccount = account && balance > 0;
      return {
        credit:
          wantsAccount || applied
            ? { account: wantsAccount, token: applied?.token }
            : undefined,
      };
    },
  };
}
export type CheckoutCredit = ReturnType<typeof useCheckoutCredit>;

function expiryNote(credits: { expires?: number }[]) {
  const [first] = credits.flatMap((credit) => credit.expires ?? []);
  return first === undefined
    ? "Comes off your total after coupons and sales tax."
    : `Comes off your total after coupons and sales tax. Expires ${formatExpiry(first)}.`;
}

/** Account credit at checkout: use a balance, or redeem a code. */
export function CreditCard({
  credit,
  disabled,
}: {
  credit: CheckoutCredit;
  disabled: boolean;
}) {
  const { mine, redeemed } = credit;
  return (
    <Card>
      <CardContent className="space-y-3">
        {mine?.total ? (
          <Toggle
            checked={credit.account}
            description={expiryNote(mine.credits)}
            disabled={disabled}
            label={`Use my ${formatMoney(mine.total)} account credit`}
            onChange={credit.setAccount}
          />
        ) : null}
        {credit.suggested ? (
          <Notice>
            You may have account credit.{" "}
            <a
              className="font-medium text-primary underline underline-offset-2"
              href={loginHref(
                typeof window === "undefined"
                  ? "/"
                  : `${window.location.pathname}${window.location.search}`
              )}
            >
              Sign in to use it
            </a>
            , or enter the credit code from your email.
          </Notice>
        ) : null}
        {redeemed ? (
          <p
            className="flex items-start gap-1.5 text-emerald-800 text-sm"
            role="status"
          >
            <IconCircleCheck
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>
              <span className="font-mono font-semibold">{redeemed.code}</span>{" "}
              has {formatMoney(redeemed.available)} to use.{" "}
              <button
                className="rounded font-medium text-slate-600 underline underline-offset-2 hover:text-slate-900 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30"
                disabled={disabled}
                onClick={credit.remove}
                type="button"
              >
                Remove
              </button>
            </span>
          </p>
        ) : (
          <div className="flex items-start gap-3">
            <Field
              className="min-w-0 flex-1"
              error={credit.error || undefined}
              hint="From a refund or a gift. Works like a gift card."
              label="Account credit code"
            >
              {(props) => (
                <TextInput
                  {...props}
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  disabled={disabled || credit.checking}
                  onChange={(e) => credit.setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (credit.code.trim()) {
                        credit.apply();
                      }
                    }
                  }}
                  placeholder="TI-XXXX-XXXX"
                  spellCheck={false}
                  value={credit.code}
                />
              )}
            </Field>
            <Button
              className="mt-6.5"
              disabled={disabled || credit.checking || !credit.code.trim()}
              onClick={credit.apply}
              size="sm"
              type="button"
              variant="secondary"
            >
              {credit.checking ? "Checking…" : "Apply"}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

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
  onCard,
  onConfirming,
}: {
  orderId: Id<"registrationOrders">;
  requestKey: string;
  /** The buyer accepted a remaining balance and is ready to enter a card. */
  onCard: (price: CreditPrice) => void;
  /** Leaving mid-confirmation must not release the seats. */
  onConfirming: (confirming: boolean) => void;
}) {
  const getPrice = useAction(api.registrationCreditCheckout.price);
  const confirm = useMutation(api.registrationCredits.confirm);
  const [address, setAddress] = useState(EMPTY);
  const [price, setPrice] = useState<CreditPrice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (patch: Partial<CreditAddress>) =>
    setAddress((current) => ({ ...current, ...patch }));

  async function calculate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      setPrice(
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
          onClick={() => setPrice(null)}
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
    <form className="space-y-4" onSubmit={calculate}>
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
