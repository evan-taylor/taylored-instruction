"use client";
import {
  IconCircleCheck,
  IconExclamationCircle,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, TextInput, Toggle } from "@/components/ui/field";
import { api } from "@/convex/_generated/api";
import { loginHref } from "@/shared/authRedirect";
import { normalizeCouponCode } from "@/shared/registration/coupon-link";
import {
  formatExpiry,
  looksLikeCreditCode,
  normalizeCreditCode,
} from "@/shared/registration/credit";
import { formatMoney } from "@/shared/registration/domain";
import { errorText } from "./errors";

export type CouponCheck = FunctionReturnType<
  typeof api.registration.couponPreview
>;
type Redeemed = Extract<
  FunctionReturnType<typeof api.registrationCredits.redeem>,
  { ok: true }
>;
/** An applied coupon or organization code; a linked one has no check yet. */
type AppliedCoupon = { code: string; check?: CouponCheck };
type Checked =
  | { kind: "coupon"; coupon: AppliedCoupon }
  | { kind: "credit"; redeemed: Redeemed }
  | { kind: "problem"; message: string };

const UNKNOWN_CODE = /recognize this (credit )?code/u;
const CREDIT_ONLY =
  "Coupons can’t be added to a payment request. Only account credit codes work here; they look like TI-XXXX-XXXX.";

/**
 * The codes a checkout will ask for, typed into one field: a coupon or
 * organization code, an account credit code, and the signed-in person's own
 * balance. The server decides what actually applies. Without `checkCoupon`,
 * only account credit is accepted.
 */
export function useCheckoutCodes(
  checkCoupon?: (code: string) => Promise<CouponCheck>
) {
  const mine = useQuery(api.registrationCredits.mine, {});
  const redeem = useMutation(api.registrationCredits.redeem);
  const [account, setAccount] = useState(true);
  const [coupon, setCoupon] = useState<AppliedCoupon | null>(null);
  const [redeemed, setRedeemed] = useState<Redeemed | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [focus, setFocus] = useState<"field" | "section" | null>(null);
  const balance = mine?.total ?? 0;
  const own = redeemed
    ? mine?.credits.some((credit) => credit.code === redeemed.code)
    : false;
  const available =
    (account ? balance : 0) +
    (redeemed && !(account && own) ? redeemed.available : 0);

  /**
   * Coupons are looked up first, so one that happens to be shaped like a
   * credit code still works, and coupon typos rarely spend credit attempts.
   */
  async function identify(typed: string): Promise<Checked> {
    const code = normalizeCouponCode(typed);
    let unknown = CREDIT_ONLY;
    if (checkCoupon) {
      const check = await checkCoupon(code);
      if (check.kind !== "invalid") {
        return { kind: "coupon", coupon: { code, check } };
      }
      if (!UNKNOWN_CODE.test(check.message)) {
        return { kind: "problem", message: check.message };
      }
      unknown = check.message;
    }
    if (!normalizeCreditCode(code)) {
      return { kind: "problem", message: unknown };
    }
    const result = await redeem({ code });
    if (result.ok) {
      return { kind: "credit", redeemed: result };
    }
    return {
      kind: "problem",
      message:
        UNKNOWN_CODE.test(result.message) && !looksLikeCreditCode(code)
          ? unknown
          : result.message,
    };
  }

  /** What is applied once the typed code is too; null means it can't be used and says why. */
  async function applyDraft() {
    if (!draft.trim()) {
      return { coupon, redeemed };
    }
    setChecking(true);
    setError("");
    const result = await identify(draft).catch(
      (cause): Checked => ({
        kind: "problem",
        message: errorText(cause, "We couldn’t check that code. Try again."),
      })
    );
    setChecking(false);
    if (result.kind === "problem") {
      setError(result.message);
      setFocus("field");
      return null;
    }
    setDraft("");
    setOpen(false);
    if (result.kind === "coupon") {
      setCoupon(result.coupon);
      return { coupon: result.coupon, redeemed };
    }
    setRedeemed(result.redeemed);
    return { coupon, redeemed: result.redeemed };
  }

  return {
    mine,
    account,
    setAccount,
    available,
    acceptsCoupons: Boolean(checkCoupon),
    coupon,
    setCoupon,
    removeCoupon: () => setCoupon(null),
    redeemed,
    removeCredit: () => setRedeemed(null),
    open,
    show: () => {
      setOpen(true);
      setFocus("field");
    },
    draft,
    setDraft: (value: string) => {
      setDraft(value);
      setError("");
    },
    error,
    checking,
    focus,
    setFocus,
    async apply() {
      if (draft.trim() && !checking && (await applyDraft())) {
        setFocus("section");
      }
    },
    /** The codes to send, applying one left in the field; null when that one is bad. */
    async claim() {
      const applied = await applyDraft();
      if (!applied) {
        return null;
      }
      const wantsAccount = account && balance > 0;
      return {
        coupon: applied.coupon?.code ?? "",
        credit:
          wantsAccount || applied.redeemed
            ? { account: wantsAccount, token: applied.redeemed?.token }
            : undefined,
      };
    },
  };
}
export type CheckoutCodesState = ReturnType<typeof useCheckoutCodes>;

/** `credits` come soonest to expire first, with those that never do last. */
function expiryNote(credits: { available: number; expires?: number }[]) {
  const note = "Comes off your total after coupons and sales tax.";
  const first = credits[0]?.expires;
  if (first === undefined) {
    return note;
  }
  const date = formatExpiry(first);
  const expiring = credits.filter(
    (credit) =>
      credit.expires !== undefined && formatExpiry(credit.expires) === date
  );
  if (expiring.length === credits.length) {
    return `${note} Expires ${date}.`;
  }
  const amount = expiring.reduce((sum, credit) => sum + credit.available, 0);
  return `${note} ${formatMoney(amount)} of it expires ${date}.`;
}

const LINK_CLASS =
  "rounded font-medium underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-50";

function AppliedCode({
  code,
  children,
  problem,
  disabled,
  onRemove,
}: {
  code: string;
  children: ReactNode;
  problem?: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  const Icon = problem ? IconExclamationCircle : IconCircleCheck;
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon
        aria-hidden="true"
        className={
          problem
            ? "mt-0.5 h-4 w-4 shrink-0 text-rose-700"
            : "mt-0.5 h-4 w-4 shrink-0 text-emerald-700"
        }
      />
      <span
        className={
          problem
            ? "min-w-0 flex-1 text-rose-700"
            : "min-w-0 flex-1 text-slate-700"
        }
      >
        <span className="break-all font-mono font-semibold">{code}</span>{" "}
        {children}
      </span>
      <button
        aria-label={`Remove ${code}`}
        className={`${LINK_CLASS} pointer-coarse:-my-3 shrink-0 pointer-coarse:py-3 text-slate-600 hover:text-slate-900`}
        disabled={disabled}
        onClick={onRemove}
        type="button"
      >
        Remove
      </button>
    </li>
  );
}

function codeHint(codes: CheckoutCodesState) {
  if (codes.mine === null && !codes.redeemed) {
    return (
      <>
        Have account credit? Enter its code, or{" "}
        <a
          className={`${LINK_CLASS} text-primary`}
          href={loginHref(
            typeof window === "undefined"
              ? "/"
              : `${window.location.pathname}${window.location.search}`
          )}
        >
          sign in to use your balance
        </a>
        .
      </>
    );
  }
  return codes.coupon || codes.redeemed
    ? "One coupon and one credit code per order. A second of either replaces the first."
    : null;
}

function CodeField({
  codes,
  disabled,
}: {
  codes: CheckoutCodesState;
  disabled: boolean;
}) {
  const waiting = disabled || codes.checking;
  return (
    <Field
      error={codes.error || undefined}
      hint={codeHint(codes)}
      label={
        codes.acceptsCoupons
          ? "Coupon, organization, or credit code"
          : "Account credit code"
      }
    >
      {(props) => (
        <div className="flex items-center gap-3">
          <TextInput
            {...props}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            className="min-w-0 flex-1 scroll-mt-32 scroll-mb-32"
            data-code-field
            onChange={(e) => codes.setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                codes.apply();
              }
            }}
            readOnly={waiting}
            spellCheck={false}
            value={codes.draft}
          />
          <Button
            disabled={waiting || !codes.draft.trim()}
            onClick={codes.apply}
            size="sm"
            type="button"
            variant="secondary"
          >
            {codes.checking ? "Checking…" : "Apply"}
          </Button>
        </div>
      )}
    </Field>
  );
}

/** One quiet place at checkout for every kind of code, and the buyer's own credit. */
export function CheckoutCodes({
  codes,
  disabled,
  couponStatus,
}: {
  codes: CheckoutCodesState;
  disabled: boolean;
  /** What the applied coupon or organization code does, or why it can't be used. */
  couponStatus?: { text: string; problem?: boolean };
}) {
  const { mine, coupon, redeemed, focus, setFocus } = codes;
  const section = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) {
      return;
    }
    const find = (selector: string) =>
      section.current?.querySelector<HTMLElement>(selector);
    const field = find("[data-code-field]");
    (focus === "field"
      ? field
      : (find("[data-add-code]") ?? field ?? find("li button"))
    )?.focus();
    setFocus(null);
  }, [focus, setFocus]);
  const full =
    Boolean(redeemed) &&
    (!codes.acceptsCoupons || (Boolean(coupon) && !couponStatus?.problem));
  return (
    <Card>
      <CardContent>
        <div className="flex flex-col gap-3" ref={section}>
          {mine?.total ? (
            <Toggle
              checked={codes.account}
              description={expiryNote(mine.credits)}
              disabled={disabled}
              label={`Use my ${formatMoney(mine.total)} account credit`}
              onChange={codes.setAccount}
            />
          ) : null}
          <div
            className={coupon || redeemed ? undefined : "-mb-3"}
            role="status"
          >
            {coupon || redeemed ? (
              <ul className="list-none space-y-2 p-0">
                {coupon ? (
                  <AppliedCode
                    code={coupon.code}
                    disabled={disabled}
                    onRemove={() => {
                      codes.removeCoupon();
                      setFocus("section");
                    }}
                    problem={couponStatus?.problem}
                  >
                    {couponStatus?.text}
                  </AppliedCode>
                ) : null}
                {redeemed ? (
                  <AppliedCode
                    code={redeemed.code}
                    disabled={disabled}
                    onRemove={() => {
                      codes.removeCredit();
                      setFocus("section");
                    }}
                  >
                    {formatMoney(redeemed.available)} account credit
                  </AppliedCode>
                ) : null}
              </ul>
            ) : null}
          </div>
          {codes.open && !full ? (
            <CodeField codes={codes} disabled={disabled} />
          ) : null}
          {codes.open || full ? null : (
            <button
              className={`${LINK_CLASS} pointer-coarse:-my-3 self-start pointer-coarse:py-3 text-primary text-sm`}
              data-add-code
              disabled={disabled}
              onClick={codes.show}
              type="button"
            >
              {coupon || redeemed ? "Add another code" : "Have a code?"}
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
