"use client";

import { useMutation, useQuery } from "convex/react";
import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/card";
import { Notice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  registrationAnalyticsContext,
  trackRegistration,
} from "@/lib/registration-analytics";
import {
  CHECKOUT_HOLD_MINUTES,
  formatMoney,
} from "@/shared/registration/domain";
import { CheckoutCodes, useCheckoutCodes } from "./checkout-codes";
import { errorText } from "./errors";
import { STORED_ORDER } from "./handoff";
import { PaymentStep } from "./payment-step";
import { PolicyAgreement, policyAgreement } from "./policy-agreement";
import { showStep } from "./show-step";

/** Emailed payment request: review the order, then pay on this page. */
export function RequestedPayment() {
  const params = useSearchParams();
  const orderId = params.get("order") as Id<"registrationOrders"> | null;
  const requestKey = params.get("key");
  const begin = useMutation(api.registrationPayments.beginRequestedPayment);
  const quote = useQuery(
    api.registrationPortal.review,
    orderId && requestKey ? { orderId, requestKey } : "skip"
  );
  const codes = useCheckoutCodes();
  const [creditHeld, setCreditHeld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [expires, setExpires] = useState<number | null>(null);
  const [error, setError] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const start = async () => {
    if (!(orderId && requestKey)) {
      return;
    }
    setBusy(true);
    setError("");
    const claimed = await codes.claim();
    if (!claimed) {
      setBusy(false);
      setError("Fix or clear the code you entered to continue.");
      return;
    }
    try {
      const args = { orderId, requestKey };
      trackRegistration("registration_requested_payment_started", {
        order_id: orderId,
      });
      const result = await begin({
        ...args,
        analytics: registrationAnalyticsContext(),
        cancellationPolicy: policyAgreement(agreed),
        credit: claimed.credit,
      });
      trackRegistration("registration_requested_payment_ready", {
        order_id: orderId,
      });
      sessionStorage.setItem(STORED_ORDER, JSON.stringify(args));
      setCreditHeld(Boolean(result.credit));
      setExpires(result.expires);
    } catch (cause) {
      trackRegistration("registration_requested_payment_failed", {
        order_id: orderId,
      });
      setError(errorText(cause, "Unable to open payment. Please try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bg-slate-50">
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-12 sm:px-6 lg:py-16">
        <div>
          <p className="font-medium text-primary text-xs uppercase tracking-wide">
            Taylored Instruction
          </p>
          <h1
            className="mt-2 scroll-mt-32 font-bold text-3xl text-slate-900 outline-hidden"
            ref={title}
            tabIndex={-1}
          >
            Complete your training payment
          </h1>
        </div>
        {orderId && requestKey ? null : (
          <Notice tone="danger">
            This payment link is incomplete. Please open the full link from your
            email.
          </Notice>
        )}
        {quote ? (
          <Card>
            <CardContent className="space-y-3">
              {quote.seats.map((seat) => (
                <div className="text-sm" key={seat.email}>
                  <p className="font-medium text-slate-900">{seat.name}</p>
                  {seat.lines.map((line) => (
                    <div
                      className="flex items-center justify-between gap-3 text-slate-600"
                      key={line.id}
                    >
                      <span>{line.title}</span>
                      <span className="tabular-nums">
                        {formatMoney(line.cents - line.discount)}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-3 border-slate-200 border-t pt-3">
                <span className="font-semibold text-slate-900">
                  Subtotal before tax
                </span>
                <span className="font-bold text-slate-900 text-xl tabular-nums">
                  {formatMoney(quote.total)}
                </span>
              </div>
            </CardContent>
          </Card>
        ) : null}
        {expires && orderId && requestKey ? (
          <Card>
            <CardContent className="p-6">
              <PaymentStep
                credit={creditHeld}
                expires={expires}
                onStartOver={() => {
                  setExpires(null);
                  showStep(title.current);
                }}
                orderId={orderId}
                requestKey={requestKey}
              />
            </CardContent>
          </Card>
        ) : (
          <>
            <CheckoutCodes codes={codes} disabled={busy} />
            <Card>
              <CardContent className="space-y-4">
                <p className="text-slate-600">
                  Your seats are reserved for {CHECKOUT_HOLD_MINUTES} minutes
                  once you continue. Sales tax is calculated from your billing
                  address before you pay, and we’ll email your confirmation when
                  payment completes.
                </p>
                <PolicyAgreement
                  checked={agreed}
                  disabled={busy}
                  onChange={setAgreed}
                />
                {error ? <Notice tone="danger">{error}</Notice> : null}
                <Button
                  disabled={busy || !agreed || !(orderId && requestKey)}
                  onClick={start}
                  type="button"
                >
                  {busy ? "Reserving seats…" : "Continue to payment"}
                </Button>
                <p className="text-slate-500 text-sm">
                  Already paid or need help? Reply to your payment request email
                  before paying again.
                </p>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
