"use client";
import {
  IconArrowInbox,
  IconKey2,
  IconSquareArrowTopRight,
  IconTruck,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { makeUseQueryWithStatus } from "convex-helpers/react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import { formatMoney } from "@/shared/registration/domain";

type Order = FunctionReturnType<typeof api.shop.myOrders>[number];

const WEB_URL = /^https?:\/\//iu;
const useQuery = makeUseQueryWithStatus(useQueries);

const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  paid: { label: "Paid", tone: "info" },
  awaiting_shipping: { label: "Preparing shipment", tone: "warning" },
  shipped: { label: "Shipped", tone: "primary" },
  fulfilled: { label: "Complete", tone: "success" },
  refunded: { label: "Refunded", tone: "neutral" },
};

const SHIPPING: Record<string, string> = {
  pending: "We'll email the shipping charge before we bill it.",
  charging: "Charging shipping to your saved card.",
  paid: "Shipping paid",
  waived: "Free shipping",
  link_sent: "We emailed you a link to pay for shipping.",
  voiding: "Updating your shipping charge.",
};

function shippingText(shipping: NonNullable<Order["shipping"]>) {
  const text = SHIPPING[shipping.state] ?? "Shipping pending";
  return shipping.state === "paid" && shipping.cents !== undefined
    ? `${text}: ${formatMoney(shipping.cents)}`
    : text;
}

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function OrderCard({ order }: { order: Order }) {
  const status = STATUS[order.status] ?? {
    label: order.status.replaceAll("_", " "),
    tone: "neutral" as const,
  };
  const link =
    "inline-flex items-center gap-1.5 font-medium text-primary text-sm underline-offset-2 hover:underline";
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="min-w-0">
          <CardTitle>Order {order.number}</CardTitle>
          <CardDescription>
            {dateFormat.format(order.paidAt)} · {formatMoney(order.total)}
          </CardDescription>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="space-y-1 text-sm">
          {order.lines.map((line) => (
            <li
              className="flex justify-between gap-4"
              key={`${line.title}:${line.variantTitle}`}
            >
              <span className="min-w-0 text-slate-800">
                {line.quantity} × {line.title}
                {line.variantTitle ? (
                  <span className="text-slate-500"> ({line.variantTitle})</span>
                ) : null}
              </span>
              <span className="shrink-0 text-slate-600 tabular-nums">
                {formatMoney(line.cents * line.quantity)}
              </span>
            </li>
          ))}
        </ul>
        {order.shipping || order.tracking ? (
          <div className="space-y-1 border-slate-100 border-t pt-3 text-sm">
            {order.shipping ? (
              <p className="flex items-center gap-2 text-slate-600">
                <IconTruck
                  aria-hidden="true"
                  className="text-slate-400"
                  size={16}
                />
                {shippingText(order.shipping)}
              </p>
            ) : null}
            {order.tracking ? (
              <p className="text-slate-700">
                {order.tracking.carrier} tracking{" "}
                {order.tracking.url && WEB_URL.test(order.tracking.url) ? (
                  <a
                    className={link}
                    href={order.tracking.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    {order.tracking.number}
                    <IconSquareArrowTopRight aria-hidden="true" size={14} />
                  </a>
                ) : (
                  <span className="font-mono">{order.tracking.number}</span>
                )}
              </p>
            ) : null}
          </div>
        ) : null}
        {order.codes.length || order.downloads.length ? (
          <ul className="space-y-2 border-slate-100 border-t pt-3">
            {order.codes.map((code, index) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
                // biome-ignore lint/suspicious/noArrayIndexKey: an order can hold several codes for one product
                key={`${code.title}:${index}`}
              >
                <span className="flex items-center gap-2 text-slate-800">
                  <IconKey2
                    aria-hidden="true"
                    className="text-slate-400"
                    size={16}
                  />
                  {code.title}
                </span>
                {code.ready && code.url && WEB_URL.test(code.url) ? (
                  <a
                    className={link}
                    href={code.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    Open access code
                    <IconSquareArrowTopRight aria-hidden="true" size={14} />
                  </a>
                ) : (
                  <span className="text-slate-500">Being prepared</span>
                )}
              </li>
            ))}
            {order.downloads
              .filter((file) => WEB_URL.test(file.url))
              .map((file) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  key={file.url}
                >
                  <span className="text-slate-800">{file.title}</span>
                  <a
                    className={link}
                    href={file.url}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    <IconArrowInbox aria-hidden="true" size={14} />
                    Download
                  </a>
                </li>
              ))}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Shop orders for the signed-in email; renders nothing until there are some. */
export function ShopOrders() {
  const { data: orders } = useQuery(api.shop.myOrders);
  if (!orders?.length) {
    return null;
  }
  return (
    <section aria-labelledby="shop-orders" className="space-y-4">
      <h2 className="font-semibold text-lg text-slate-900" id="shop-orders">
        Shop orders
      </h2>
      {orders.map((order) => (
        <OrderCard key={order.id} order={order} />
      ))}
    </section>
  );
}
