"use client";
import { useMutation, useQuery } from "convex/react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, MoneyInput, Toggle } from "@/components/ui/field";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  creditRefundable,
  defaultExpiryDate,
  seatRefund,
} from "@/shared/registration/credit";
import { formatMoney } from "@/shared/registration/domain";
import { ExpirationField } from "./credit-fields";
import { pluralize } from "./format";
import { ReasonDialog } from "./reason-dialog";

type Seat = Doc<"registrationSeats">;

const REFUND_REASONS = [
  "Can't make this class",
  "Moving to another class",
  "Class canceled",
];

function enrolled(seat: Seat) {
  return seat.state === "active" || seat.state === "held";
}

/** Cancels the chosen attendees and gives the purchaser account credit for them. */
export function RefundToCreditButton({
  order,
  chosen: preset,
  label,
  size,
  onDone,
}: {
  order: Doc<"registrationOrders">;
  /** Attendees picked when the dialog opens; everyone still enrolled by default. */
  chosen?: Id<"registrationSeats">[];
  label: string;
  size: "xs" | "sm";
  onDone: (message: string) => void;
}) {
  const refund = useMutation(api.registrationCredits.refundToCredit);
  const seats = useQuery(api.registrationOperations.orderSeats, {
    orderId: order._id,
  });
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Id<"registrationSeats">[]>([]);
  const [amount, setAmount] = useState(0);
  const [expires, setExpires] = useState<string | null>(null);
  const [notify, setNotify] = useState(true);
  const key = useRef("");
  const most = creditRefundable(order);
  const active = seats?.filter(enrolled) ?? [];
  const choose = (ids: Id<"registrationSeats">[]) => {
    setChosen(ids);
    const emails = active
      .filter((seat) => ids.includes(seat._id))
      .map((seat) => seat.email);
    setAmount(emails.length ? seatRefund(order, emails) : most);
  };
  const start = () => {
    key.current = crypto.randomUUID();
    choose(preset ?? active.map((seat) => seat._id));
    setExpires(defaultExpiryDate());
    setNotify(true);
    setOpen(true);
  };
  return (
    <>
      <Button
        disabled={!seats}
        onClick={start}
        size={size}
        type="button"
        variant="secondary"
      >
        {label}
      </Button>
      <ReasonDialog
        confirmLabel={`Give ${formatMoney(amount)} credit`}
        description={`Emails ${order.purchaser} a credit code they can spend on any class. Nothing goes back to a card.`}
        onClose={() => setOpen(false)}
        onConfirm={async (reason) => {
          const result = await refund({
            orderId: order._id,
            seatIds: chosen,
            cents: amount,
            expires,
            reason,
            key: key.current,
            notify,
          });
          onDone(
            `${formatMoney(result.cents)} credit issued (${result.code}).${result.canceled ? ` Canceled ${pluralize(result.canceled, "attendee")}.` : ""}`
          );
        }}
        open={open}
        presets={REFUND_REASONS}
        title="Refund as account credit"
      >
        {active.length ? (
          <fieldset className="space-y-2 border-0 p-0">
            <legend className="mb-1 font-medium text-slate-900 text-sm">
              Cancel these attendees
            </legend>
            {active.map((seat) => (
              <Toggle
                checked={chosen.includes(seat._id)}
                description={seat.email}
                key={seat._id}
                label={seat.name}
                onChange={(on) =>
                  choose(
                    on
                      ? [...chosen, seat._id]
                      : chosen.filter((id) => id !== seat._id)
                  )
                }
              />
            ))}
          </fieldset>
        ) : null}
        <Field
          hint={`Up to ${formatMoney(most)}, including sales tax.`}
          label="Credit amount"
          required
        >
          {(props) => (
            <MoneyInput
              {...props}
              onChange={(cents) => setAmount(Math.min(cents, most))}
              value={amount}
            />
          )}
        </Field>
        <ExpirationField onChange={setExpires} value={expires} />
        <Toggle
          checked={notify}
          description="Sends the credit email, and a cancellation email to each canceled attendee."
          label="Send emails"
          onChange={setNotify}
        />
      </ReasonDialog>
    </>
  );
}
