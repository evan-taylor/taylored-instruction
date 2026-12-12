"use client";
import {
  IconKey2,
  IconPackageCheck,
  IconSquareArrowTopRight,
  IconTruck,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import type * as React from "react";
import { useState } from "react";
import {
  activityDetail,
  activityLabel,
} from "@/components/admin/activity-format";
import { KIND_LABELS, ORDER_STATUS } from "@/components/admin/shop-format";
import { errorText } from "@/components/registration/errors";
import { formatDateTime } from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import {
  Field,
  Money,
  MoneyInput,
  Select,
  TextArea,
  TextInput,
} from "@/components/ui/field";
import {
  EmptyState,
  Notice,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { formatMoney } from "@/shared/registration/domain";

type Detail = NonNullable<FunctionReturnType<typeof api.shopAdmin.orderDetail>>;
type Order = Detail["order"];
type Shipping = NonNullable<Order["shipping"]>;
type Report = (message: string, tone: "success" | "danger") => void;

const CARRIERS = ["UPS", "USPS", "FedEx"] as const;
const SHOP_PREFIX = /^shop-/u;

function trackingDefaults(tracking: Order["tracking"]) {
  const known = CARRIERS.find((c) => c === tracking?.carrier);
  if (!tracking) {
    return { carrier: "UPS", other: "", number: "", url: "" };
  }
  return known
    ? { carrier: known, other: "", number: tracking.number, url: "" }
    : {
        carrier: "Other",
        other: tracking.carrier,
        number: tracking.number,
        url: tracking.url ?? "",
      };
}

function deliveryBadge(order: Order) {
  if (order.deliveredAt) {
    return <Badge tone="success">Delivered</Badge>;
  }
  if (order.shippedAt) {
    return <Badge tone="primary">Shipped</Badge>;
  }
  return <Badge tone="neutral">Not shipped</Badge>;
}

const SHIPPING_STATE: Record<
  Shipping["state"],
  { label: string; tone: BadgeTone }
> = {
  pending: { label: "Not charged yet", tone: "attention" },
  charging: { label: "Charging", tone: "info" },
  paid: { label: "Paid", tone: "success" },
  waived: { label: "Waived", tone: "neutral" },
  link_sent: { label: "Payment link sent", tone: "warning" },
  voiding: { label: "Waiving", tone: "info" },
};

const REFUND_TONE: Record<string, BadgeTone> = {
  pending: "info",
  succeeded: "success",
  failed: "danger",
};

function Row({
  label,
  children,
  strong,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  strong?: boolean;
}) {
  return (
    <div
      className={
        strong
          ? "flex justify-between gap-4 border-slate-100 border-t pt-2 font-semibold text-slate-900"
          : "flex justify-between gap-4 text-slate-600"
      }
    >
      <dt>{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

function shippingLine(shipping: Shipping | undefined) {
  if (!shipping) {
    return null;
  }
  if (shipping.state === "paid") {
    return <Money cents={(shipping.cents ?? 0) + (shipping.tax ?? 0)} />;
  }
  if (shipping.state === "waived") {
    return "Waived";
  }
  return (
    <span className="text-slate-500">
      {SHIPPING_STATE[shipping.state].label}
    </span>
  );
}

function ItemsCard({ detail }: { detail: Detail }) {
  const { order } = detail;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Items</CardTitle>
      </CardHeader>
      <Table className="min-w-[560px]" wrapperClassName="rounded-none border-0">
        <THead>
          <tr>
            <TH>Product</TH>
            <TH>SKU</TH>
            <TH className="text-right">Qty</TH>
            <TH className="text-right">Price</TH>
            <TH className="text-right">Total</TH>
          </tr>
        </THead>
        <TBody>
          {order.lines.map((line) => (
            <TR key={`${line.productId}:${line.variantId}`}>
              <TD>
                <Link
                  className="font-medium text-slate-900 hover:underline"
                  href={`/admin/shop/${line.productId}`}
                >
                  {line.title}
                </Link>
                <span className="block text-slate-500 text-xs">
                  {[line.variantTitle, KIND_LABELS[line.kind]]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </TD>
              <TD className="text-slate-500">{line.sku ?? "—"}</TD>
              <TD className="text-right tabular-nums">{line.quantity}</TD>
              <TD className="text-right">
                <Money cents={line.cents} />
              </TD>
              <TD className="text-right">
                <Money cents={line.cents * line.quantity} />
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <CardContent className="border-slate-100 border-t">
        <dl className="ml-auto max-w-72 space-y-1.5 text-sm">
          <Row label="Subtotal">
            <Money cents={order.subtotal} />
          </Row>
          <Row label="Sales tax">
            <Money cents={order.tax} />
          </Row>
          {order.shipping ? (
            <Row label="Shipping">{shippingLine(order.shipping)}</Row>
          ) : null}
          <Row label="Paid" strong>
            <Money cents={detail.paid} />
          </Row>
          {order.refunded ? (
            <Row label="Refunded">
              <span className="text-rose-700">
                −<Money cents={order.refunded} />
              </span>
            </Row>
          ) : null}
        </dl>
      </CardContent>
    </Card>
  );
}

function ShippingCharge({ order, report }: { order: Order; report: Report }) {
  const charge = useMutation(api.shopAdmin.chargeShipping);
  const [cents, setCents] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const savedCard = Boolean(order.stripeCustomerId && order.paymentMethod);
  const invoiceLater = Boolean(
    order.stripeCustomerId && !order.paymentMethod && order.staffCreated
  );
  const chargeable = savedCard || invoiceLater;
  return (
    <div className="space-y-4">
      {chargeable ? null : (
        <Notice tone="warning">
          No card was saved at checkout, so shipping can't be charged. Waive it
          or contact the buyer.
        </Notice>
      )}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setConfirm(true);
        }}
      >
        <Field className="w-40" label="Shipping cost">
          {(p) => <MoneyInput {...p} onChange={setCents} value={cents} />}
        </Field>
        <Button disabled={!chargeable || cents <= 0} size="sm" type="submit">
          {invoiceLater ? "Invoice shipping" : "Charge shipping"}
        </Button>
        <WaiveShipping order={order} report={report} />
      </form>
      <p className="text-slate-500 text-xs">
        {invoiceLater
          ? "This staff order has no saved card, so the buyer is emailed the amount and a Stripe invoice to pay it plus any sales tax."
          : "Charging emails the buyer the amount, then charges the card saved at checkout plus any sales tax."}
      </p>
      <ConfirmDialog
        confirmLabel={
          invoiceLater
            ? `Invoice ${formatMoney(cents)}`
            : `Charge ${formatMoney(cents)}`
        }
        description={
          invoiceLater
            ? `${order.name} gets an email with the amount and a link to pay ${formatMoney(cents)} plus tax.`
            : `${order.name} gets an email with the amount, then the card from checkout is charged ${formatMoney(cents)} plus tax.`
        }
        onClose={() => setConfirm(false)}
        onConfirm={async () => {
          await charge({ id: order._id, cents });
          report(`Charging ${formatMoney(cents)} for shipping.`, "success");
          setConfirm(false);
        }}
        open={confirm}
        title={`Charge ${formatMoney(cents)} for shipping?`}
      />
    </div>
  );
}

function WaiveShipping({ order, report }: { order: Order; report: Report }) {
  const waive = useMutation(api.shopAdmin.waiveShipping);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const linkSent = order.shipping?.state === "link_sent";
  return (
    <>
      <Button onClick={() => setOpen(true)} size="sm" variant="secondary">
        Waive shipping
      </Button>
      <ConfirmDialog
        confirmLabel="Waive shipping"
        description={
          linkSent
            ? `The payment link stops working and ${order.name} gets an email saying there's nothing to pay.`
            : `${order.name} gets an email saying there's no shipping charge.`
        }
        onClose={() => setOpen(false)}
        onConfirm={async () => {
          await waive({ id: order._id, note });
          report(
            linkSent ? "Waiving shipping." : "Shipping waived.",
            "success"
          );
          setOpen(false);
        }}
        open={open}
        title="Waive shipping?"
      >
        <Field hint="Only staff see this." label="Note">
          {(p) => (
            <TextArea
              {...p}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Picked up in class"
              value={note}
            />
          )}
        </Field>
      </ConfirmDialog>
    </>
  );
}

function PaymentLinkSent({ order, report }: { order: Order; report: Report }) {
  const { shipping } = order;
  if (!shipping) {
    return null;
  }
  return (
    <div className="space-y-2">
      <p className="text-slate-600">
        {order.paymentMethod
          ? "The buyer was emailed a payment page because the saved card couldn't be charged "
          : "The buyer was emailed a payment page for "}
        <Money cents={shipping.cents ?? 0} />.
      </p>
      {shipping.error ? <Notice tone="warning">{shipping.error}</Notice> : null}
      {shipping.hostedUrl ? (
        <a
          className="inline-flex items-center gap-1.5 text-primary underline-offset-2 hover:underline"
          href={shipping.hostedUrl}
          rel="noopener noreferrer"
          target="_blank"
        >
          Open the payment page
          <IconSquareArrowTopRight aria-hidden="true" className="h-3.5 w-3.5" />
        </a>
      ) : null}
      <div>
        <WaiveShipping order={order} report={report} />
      </div>
    </div>
  );
}

function ShippingCard({ order, report }: { order: Order; report: Report }) {
  const { shipping } = order;
  if (!shipping) {
    return null;
  }
  const state = SHIPPING_STATE[shipping.state];
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Shipping charge</CardTitle>
          <CardDescription>
            Charged after you order from the distributor and know the cost.
          </CardDescription>
        </div>
        <Badge tone={state.tone}>{state.label}</Badge>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {shipping.state === "pending" && shipping.error ? (
          <Notice tone="warning">
            The last charge didn't go through: {shipping.error}
          </Notice>
        ) : null}
        {shipping.state === "pending" ? (
          <ShippingCharge order={order} report={report} />
        ) : null}
        {shipping.state === "charging" ? (
          <p className="text-slate-600">
            Emailing the buyer the amount, then billing{" "}
            <Money cents={shipping.cents ?? 0} />
            {order.paymentMethod
              ? " to the saved card"
              : " as a Stripe invoice"}
            . This updates on its own.
          </p>
        ) : null}
        {shipping.state === "voiding" ? (
          <p className="text-slate-600">
            Canceling the payment link in Stripe before waiving shipping. This
            updates on its own.
          </p>
        ) : null}
        {shipping.state === "paid" ? (
          <p className="text-slate-600">
            <Money cents={shipping.cents ?? 0} /> plus{" "}
            <Money cents={shipping.tax ?? 0} /> tax collected
            {shipping.at ? ` on ${formatDateTime(shipping.at)}` : ""}.
          </p>
        ) : null}
        {shipping.state === "waived" ? (
          <p className="text-slate-600">
            Waived{shipping.at ? ` on ${formatDateTime(shipping.at)}` : ""}
            {shipping.note ? `: ${shipping.note}` : "."}
          </p>
        ) : null}
        {shipping.state === "link_sent" ? (
          <PaymentLinkSent order={order} report={report} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function TrackingCard({ order, report }: { order: Order; report: Report }) {
  const ship = useMutation(api.shopAdmin.markShipped);
  const deliver = useMutation(api.shopAdmin.markDelivered);
  const [defaults] = useState(() => trackingDefaults(order.tracking));
  const [carrier, setCarrier] = useState<string>(defaults.carrier);
  const [other, setOther] = useState(defaults.other);
  const [number, setNumber] = useState(defaults.number);
  const [url, setUrl] = useState(defaults.url);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [delivering, setDelivering] = useState(false);
  if (!order.shipping) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Fulfillment</CardTitle>
          <CardDescription>
            Saving tracking emails the buyer and marks the order shipped.
          </CardDescription>
        </div>
        {deliveryBadge(order)}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {order.tracking ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-slate-50 px-4 py-3">
            <IconTruck aria-hidden="true" className="h-4 w-4 text-slate-400" />
            <span className="text-slate-900">
              {order.tracking.carrier}{" "}
              <span className="font-mono">{order.tracking.number}</span>
            </span>
            {order.tracking.url ? (
              <a
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                href={order.tracking.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                Track
                <IconSquareArrowTopRight
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                />
              </a>
            ) : null}
            <span className="text-slate-500">
              {order.shippedAt
                ? `Shipped ${formatDateTime(order.shippedAt)}`
                : ""}
              {order.deliveredAt
                ? ` · Delivered ${formatDateTime(order.deliveredAt)}`
                : ""}
            </span>
          </div>
        ) : null}
        <form
          className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]"
          onSubmit={async (event) => {
            event.preventDefault();
            setError("");
            setSaving(true);
            try {
              await ship({
                id: order._id,
                carrier: carrier === "Other" ? other : carrier,
                number,
                url: carrier === "Other" ? url : undefined,
              });
              report(
                order.tracking
                  ? "Tracking updated and emailed to the buyer."
                  : "Marked shipped and emailed tracking to the buyer.",
                "success"
              );
            } catch (failure) {
              setError(errorText(failure));
            } finally {
              setSaving(false);
            }
          }}
        >
          <Field label="Carrier">
            {(p) => (
              <Select
                {...p}
                onChange={(e) => setCarrier(e.target.value)}
                value={carrier}
              >
                {CARRIERS.map((c) => (
                  <option key={c}>{c}</option>
                ))}
                <option>Other</option>
              </Select>
            )}
          </Field>
          <Field label="Tracking number">
            {(p) => (
              <TextInput
                {...p}
                autoComplete="off"
                className="font-mono"
                onChange={(e) => setNumber(e.target.value)}
                spellCheck={false}
                value={number}
              />
            )}
          </Field>
          {carrier === "Other" ? (
            <>
              <Field label="Carrier name">
                {(p) => (
                  <TextInput
                    {...p}
                    autoComplete="off"
                    onChange={(e) => setOther(e.target.value)}
                    value={other}
                  />
                )}
              </Field>
              <Field hint="Optional." label="Tracking link">
                {(p) => (
                  <TextInput
                    {...p}
                    autoComplete="off"
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://"
                    spellCheck={false}
                    type="url"
                    value={url}
                  />
                )}
              </Field>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button disabled={saving} size="sm" type="submit">
              <IconTruck aria-hidden="true" className="h-4 w-4" />
              {order.tracking ? "Update tracking" : "Mark shipped"}
            </Button>
            {order.shippedAt && !order.deliveredAt ? (
              <Button
                disabled={delivering}
                onClick={async () => {
                  setDelivering(true);
                  try {
                    await deliver({ id: order._id });
                    report("Marked delivered.", "success");
                  } catch (failure) {
                    setError(errorText(failure));
                  } finally {
                    setDelivering(false);
                  }
                }}
                size="sm"
                variant="secondary"
              >
                <IconPackageCheck aria-hidden="true" className="h-4 w-4" />
                Mark delivered
              </Button>
            ) : null}
          </div>
          <ResultNotice
            className="sm:col-span-2"
            message={error}
            tone="danger"
          />
        </form>
      </CardContent>
    </Card>
  );
}

const INVOICE_STATE: Record<
  NonNullable<Order["staffCreated"]>["state"],
  { label: string; tone: BadgeTone }
> = {
  sending: { label: "Sending", tone: "info" },
  open: { label: "Waiting for payment", tone: "warning" },
  paid: { label: "Paid", tone: "success" },
  voiding: { label: "Voiding", tone: "info" },
  void: { label: "Void", tone: "neutral" },
  failed: { label: "Not sent", tone: "danger" },
};

function StaffInvoiceCard({ order, report }: { order: Order; report: Report }) {
  const voidOrder = useMutation(api.shopStaffOrders.voidStaffOrder);
  const retry = useMutation(api.shopStaffOrders.retryStaffInvoice);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const created = order.staffCreated;
  if (!created) {
    return null;
  }
  const state = INVOICE_STATE[created.state];
  const voidable = created.state === "open" || created.state === "failed";
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Staff invoice</CardTitle>
          <CardDescription>
            Created {formatDateTime(created.at)}. Due {created.daysUntilDue}{" "}
            days after sending.
            {created.shippingCents === undefined
              ? ""
              : ` Includes ${formatMoney(created.shippingCents)} shipping.`}
          </CardDescription>
        </div>
        <Badge tone={state.tone}>{state.label}</Badge>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {created.error ? <Notice tone="warning">{created.error}</Notice> : null}
        {created.hostedUrl && created.state !== "void" ? (
          <a
            className="inline-flex items-center gap-1.5 text-primary underline-offset-2 hover:underline"
            href={created.hostedUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Open the payment page
            <IconSquareArrowTopRight
              aria-hidden="true"
              className="h-3.5 w-3.5"
            />
          </a>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {created.state === "failed" ? (
            <Button
              onClick={async () => {
                setError("");
                try {
                  await retry({ id: order._id });
                  report("Sending the invoice again.", "success");
                } catch (failure) {
                  setError(errorText(failure));
                }
              }}
              size="sm"
            >
              Send again
            </Button>
          ) : null}
          {voidable ? (
            <Button
              onClick={() => setConfirm(true)}
              size="sm"
              variant="secondary"
            >
              Void invoice
            </Button>
          ) : null}
        </div>
        <ResultNotice message={error} tone="danger" />
        <ConfirmDialog
          confirmLabel="Void invoice"
          description={`The payment link stops working and order ${order.number} is canceled. ${order.name} isn't emailed.`}
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await voidOrder({ id: order._id });
            report("Voiding the invoice.", "success");
            setConfirm(false);
          }}
          open={confirm}
          title="Void this invoice?"
        />
      </CardContent>
    </Card>
  );
}

function StaffDeliveryCard({
  order,
  report,
}: {
  order: Order;
  report: Report;
}) {
  const markDelivered = useMutation(api.shopAdmin.markStaffDelivered);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const manual = order.lines.filter((line) => line.kind === "manual");
  if (!(order.paidAt && manual.length)) {
    return null;
  }
  const delivered = order.staffDelivery;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Delivered by staff</CardTitle>
          <CardDescription>
            Assign these by hand, such as eCards in the AHA portal, then mark
            them delivered. That emails the buyer.
          </CardDescription>
        </div>
        {delivered ? (
          <Badge tone="success">Delivered</Badge>
        ) : (
          <Badge tone="attention">To deliver</Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <ul className="space-y-1 text-slate-700">
          {manual.map((line) => (
            <li key={line.variantId}>
              <span className="tabular-nums">{line.quantity}</span> ×{" "}
              {line.title}
              {line.variantTitle ? ` (${line.variantTitle})` : ""}
            </li>
          ))}
        </ul>
        {delivered ? (
          <p className="text-slate-500">
            Delivered {formatDateTime(delivered.at)}
            {delivered.note ? `: ${delivered.note}` : ""}
          </p>
        ) : (
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              setError("");
              setSaving(true);
              try {
                await markDelivered({ id: order._id, note: note || undefined });
                report("Marked delivered and emailed the buyer.", "success");
              } catch (failure) {
                setError(errorText(failure));
              } finally {
                setSaving(false);
              }
            }}
          >
            <Field hint="Optional. Included in the buyer's email." label="Note">
              {(p) => (
                <TextArea
                  {...p}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Your eCards are in your AHA Atlas account."
                  rows={2}
                  value={note}
                />
              )}
            </Field>
            <Button disabled={saving} size="sm" type="submit">
              <IconPackageCheck aria-hidden="true" className="h-4 w-4" />
              Mark delivered
            </Button>
            <ResultNotice message={error} tone="danger" />
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function CodesCard({ codes }: { codes: Detail["codes"] }) {
  if (!codes.length) {
    return null;
  }
  const waiting = codes.filter((c) => c.state === "pending").length;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Keycodes</CardTitle>
          <CardDescription>
            {waiting
              ? `${waiting} waiting for codes. They're sent in order as soon as codes are added to the pool.`
              : "Sent to the buyer when the order was paid."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="list-none divide-y divide-slate-100 p-0">
          {codes.map((code) => (
            <li
              className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm"
              key={code._id}
            >
              <IconKey2 aria-hidden="true" className="h-4 w-4 text-slate-400" />
              <span className="min-w-0 flex-1 text-slate-900">
                {code.title}
              </span>
              {code.state === "ready" && code.url ? (
                <a
                  className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                  href={code.url}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Open code
                  <IconSquareArrowTopRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                  />
                </a>
              ) : null}
              <Badge
                tone={
                  { ready: "success", pending: "warning", canceled: "neutral" }[
                    code.state
                  ] as BadgeTone
                }
              >
                {code.state === "pending" ? "Waiting for stock" : code.state}
              </Badge>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function remaining(detail: Detail, payment: "items" | "shipping") {
  const { order } = detail;
  const charged =
    payment === "items"
      ? order.subtotal + order.tax
      : (order.shipping?.cents ?? 0) + (order.shipping?.tax ?? 0);
  const used = detail.refunds
    .filter((r) => r.payment === payment && r.state !== "failed")
    .reduce((sum, r) => sum + r.cents, 0);
  return Math.max(0, charged - used);
}

function RefundsCard({ detail, report }: { detail: Detail; report: Report }) {
  const { order, refunds } = detail;
  const request = useMutation(api.shopAdmin.requestRefund);
  const shippingRefundable =
    order.shipping?.state === "paid" && Boolean(order.shipping.paymentIntent);
  const [open, setOpen] = useState(false);
  const [payment, setPayment] = useState<"items" | "shipping">("items");
  const [cents, setCents] = useState(0);
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const left = remaining(detail, payment);
  const refundable =
    remaining(detail, "items") > 0 ||
    (shippingRefundable && remaining(detail, "shipping") > 0);
  const sorted = [...refunds].sort((a, b) => b._creationTime - a._creationTime);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Refunds</CardTitle>
          <CardDescription>
            Refunds go back to the card through Stripe. Items and shipping were
            separate charges, so they're refunded separately.
          </CardDescription>
        </div>
        <Button
          disabled={!(order.paidAt && refundable)}
          onClick={() => {
            const next = remaining(detail, "items") > 0 ? "items" : "shipping";
            setPayment(next);
            setCents(remaining(detail, next));
            setReason("");
            setOpen(true);
          }}
          size="sm"
          variant="secondary"
        >
          Issue refund
        </Button>
      </CardHeader>
      {sorted.length ? (
        <CardContent className="p-0">
          <ul className="list-none divide-y divide-slate-100 p-0">
            {sorted.map((refund) => (
              <li className="space-y-1 px-5 py-3 text-sm" key={refund._id}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-slate-900">
                    <Money cents={refund.cents} />
                  </span>
                  <span className="text-slate-500">
                    {refund.payment === "items" ? "Items" : "Shipping"} ·{" "}
                    {formatDateTime(refund._creationTime)}
                  </span>
                  <Badge
                    className="ml-auto capitalize"
                    tone={REFUND_TONE[refund.state] ?? "neutral"}
                  >
                    {refund.state}
                  </Badge>
                </div>
                <p className="text-slate-600">{refund.reason}</p>
                {refund.error ? (
                  <p className="text-rose-700 text-xs">{refund.error}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </CardContent>
      ) : (
        <CardContent>
          <p className="text-slate-500 text-sm">No refunds.</p>
        </CardContent>
      )}
      <ConfirmDialog
        confirmLabel={`Refund ${formatMoney(cents)}`}
        danger
        description={`Up to ${formatMoney(left)} of this payment can still be refunded.`}
        onClose={() => setOpen(false)}
        onConfirm={async () => {
          await request({ id: order._id, payment, cents, reason, key });
          report(`Refund of ${formatMoney(cents)} sent to Stripe.`, "success");
          setKey(crypto.randomUUID());
          setOpen(false);
        }}
        open={open}
        title={`Refund order ${order.number}`}
      >
        <div className="space-y-4">
          {shippingRefundable ? (
            <Field label="Payment">
              {(p) => (
                <Select
                  {...p}
                  onChange={(e) => {
                    const next = e.target.value as "items" | "shipping";
                    setPayment(next);
                    setCents(remaining(detail, next));
                  }}
                  value={payment}
                >
                  <option value="items">
                    Items ({formatMoney(remaining(detail, "items"))} left)
                  </option>
                  <option value="shipping">
                    Shipping ({formatMoney(remaining(detail, "shipping"))} left)
                  </option>
                </Select>
              )}
            </Field>
          ) : null}
          <Field label="Amount">
            {(p) => <MoneyInput {...p} onChange={setCents} value={cents} />}
          </Field>
          <Field hint="Recorded in the activity log." label="Reason" required>
            {(p) => (
              <TextArea
                {...p}
                onChange={(e) => setReason(e.target.value)}
                value={reason}
              />
            )}
          </Field>
        </div>
      </ConfirmDialog>
    </Card>
  );
}

function BuyerCard({ order }: { order: Order }) {
  const address = order.shippingAddress;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Buyer</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div>
          <p className="font-medium text-slate-900">{order.name}</p>
          <a
            className="break-all text-primary underline-offset-2 hover:underline"
            href={`mailto:${order.email}`}
          >
            {order.email}
          </a>
          {order.userId ? (
            <p className="mt-1 text-slate-500 text-xs">Signed in at checkout</p>
          ) : null}
        </div>
        {address ? (
          <div className="border-slate-100 border-t pt-4">
            <p className="mb-1 text-slate-500 text-xs uppercase tracking-wide">
              Ship to
            </p>
            <address className="text-slate-800 not-italic leading-relaxed">
              {address.name}
              <br />
              {address.line1}
              {address.line2 ? (
                <>
                  <br />
                  {address.line2}
                </>
              ) : null}
              <br />
              {address.city}, {address.state} {address.postalCode}
              {address.country === "US" ? null : (
                <>
                  <br />
                  {address.country}
                </>
              )}
              {address.phone ? (
                <>
                  <br />
                  {address.phone}
                </>
              ) : null}
            </address>
          </div>
        ) : null}
        {order.shippingConsent ? (
          <div className="border-slate-100 border-t pt-4">
            <p className="mb-1 text-slate-500 text-xs uppercase tracking-wide">
              Agreed at checkout
            </p>
            <p className="text-slate-600">
              “{order.shippingConsent.statement}”
            </p>
            <p className="mt-1 text-slate-500 text-xs">
              {formatDateTime(order.shippingConsent.at)}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function NotesCard({ order }: { order: Order }) {
  const save = useMutation(api.shopAdmin.saveNotes);
  const [notes, setNotes] = useState(order.notes ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | string>(
    "idle"
  );
  const dirty = notes !== (order.notes ?? "");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notes</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <TextArea
          aria-label="Staff notes"
          className="min-h-28"
          maxLength={4000}
          onChange={(e) => {
            setNotes(e.target.value);
            setState("idle");
          }}
          placeholder="Only staff see these."
          value={notes}
        />
        <div className="flex items-center gap-3">
          <Button
            disabled={!dirty || state === "saving"}
            onClick={async () => {
              setState("saving");
              try {
                await save({ id: order._id, notes });
                setState("saved");
              } catch (error) {
                setState(errorText(error));
              }
            }}
            size="xs"
            variant="secondary"
          >
            {state === "saving" ? "Saving…" : "Save notes"}
          </Button>
          <span
            aria-live="polite"
            className={
              ["idle", "saving", "saved"].includes(state)
                ? "text-slate-500 text-xs"
                : "text-rose-700 text-xs"
            }
          >
            {state === "saved" ? "Saved." : null}
            {["idle", "saving", "saved"].includes(state) ? null : state}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function ActivityCard({ activity }: { activity: Detail["activity"] }) {
  const entries = [...activity].sort((a, b) => b.at - a.at);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
      </CardHeader>
      <CardContent>
        {entries.length ? (
          <ol className="list-none space-y-3 p-0">
            {entries.map((entry) => (
              <li className="text-sm" key={entry._id}>
                <p className="font-medium text-slate-800">
                  {activityLabel(entry.action.replace(SHOP_PREFIX, ""))}
                </p>
                {entry.detail ? (
                  <p className="break-words text-slate-600">
                    {activityDetail(entry.detail)}
                  </p>
                ) : null}
                <p className="text-slate-500 text-xs">
                  {formatDateTime(entry.at)}
                  {entry.actor === "system" ? " · Automatic" : ""}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-slate-500 text-sm">Nothing recorded yet.</p>
        )}
      </CardContent>
    </Card>
  );
}

export function ShopOrderDetail({ id }: { id: Id<"shopOrders"> }) {
  const detail = useQuery(api.shopAdmin.orderDetail, { id });
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"success" | "danger">("success");
  const report: Report = (text, nextTone) => {
    setMessage(text);
    setTone(nextTone);
  };
  if (detail === undefined) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Skeleton className="h-96" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }
  if (detail === null) {
    return (
      <EmptyState
        action={
          <Button href="/admin/shop/orders" size="sm">
            Back to orders
          </Button>
        }
        title="Order not found"
      />
    );
  }
  const { order } = detail;
  const status = ORDER_STATUS[order.status];
  return (
    <div className="space-y-6">
      <PageHeader
        actions={<Badge tone={status.tone}>{status.label}</Badge>}
        description={
          order.paidAt
            ? `Paid ${formatDateTime(order.paidAt)}`
            : `Started ${formatDateTime(order._creationTime)}, not paid`
        }
        eyebrow={
          <Link className="hover:underline" href="/admin/shop/orders">
            Shop · Orders
          </Link>
        }
        title={<span className="tabular-nums">Order {order.number}</span>}
      />
      {order.live ? null : (
        <Notice tone="info">Test order: paid in Stripe test mode.</Notice>
      )}
      <ResultNotice message={message} tone={tone} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="min-w-0 space-y-6">
          <StaffInvoiceCard order={order} report={report} />
          <ItemsCard detail={detail} />
          <ShippingCard order={order} report={report} />
          <TrackingCard
            key={order.tracking?.number ?? "none"}
            order={order}
            report={report}
          />
          <StaffDeliveryCard order={order} report={report} />
          <CodesCard codes={detail.codes} />
          <RefundsCard detail={detail} report={report} />
        </div>
        <div className="space-y-6">
          <BuyerCard order={order} />
          <NotesCard order={order} />
          <ActivityCard activity={detail.activity} />
        </div>
      </div>
    </div>
  );
}
