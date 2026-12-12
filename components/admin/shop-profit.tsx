"use client";
import { IconArrowInbox } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useState } from "react";
import { formatDateTime } from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, Money, Select, TextInput } from "@/components/ui/field";
import {
  EmptyState,
  Notice,
  PageHeader,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import { csv, formatMoney } from "@/shared/registration/domain";

type Report = FunctionReturnType<typeof api.shopReports.profitReport>;
type OrderRow = Report["orders"][number];

function units(count: number) {
  return count === 1 ? "1 unit" : `${count} units`;
}

function isoDay(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Local midnight of a yyyy-mm-dd day, or of the day after it. */
function midnight(day: string, after = 0) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year ?? 0, (month ?? 1) - 1, (date ?? 1) + after).getTime();
}

function defaultRange() {
  const now = new Date();
  return {
    from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: isoDay(now),
  };
}

function Amount({ cents }: { cents: number | null }) {
  return cents === null ? (
    <span className="text-slate-500">Unknown</span>
  ) : (
    <Money cents={cents} />
  );
}

type Summable =
  | "sales"
  | "refunds"
  | "revenue"
  | "shipping"
  | "knownCost"
  | "unknownUnits";

function sum(rows: OrderRow[], field: Summable) {
  return rows.reduce((total, row) => total + row[field], 0);
}

function totals(orders: OrderRow[]) {
  const unknown = orders.some((order) => order.cost === null);
  const revenue = sum(orders, "revenue");
  const cost = unknown ? null : sum(orders, "knownCost");
  return {
    sales: sum(orders, "sales"),
    refunds: sum(orders, "refunds"),
    revenue,
    shipping: sum(orders, "shipping"),
    knownCost: sum(orders, "knownCost"),
    unknownUnits: sum(orders, "unknownUnits"),
    cost,
    profit: cost === null ? null : revenue - cost,
  };
}

const dollars = (cents: number | null) =>
  cents === null ? "unknown" : (cents / 100).toFixed(2);

function download(report: Report, from: string, to: string) {
  const rows = [
    [
      "Order",
      "Paid",
      "Customer",
      "Staff-created",
      "Item sales",
      "Item refunds (pre-tax)",
      "Revenue",
      "Our cost",
      "Gross profit",
      "Units without a cost",
      "Shipping collected (pre-tax)",
    ],
    ...report.orders.map((order) => [
      order.number,
      new Date(order.paidAt).toISOString(),
      order.name,
      order.staffCreated ? "yes" : "no",
      dollars(order.sales),
      dollars(order.refunds),
      dollars(order.revenue),
      dollars(order.cost),
      dollars(order.profit),
      String(order.unknownUnits),
      dollars(order.shipping),
    ]),
  ];
  const url = URL.createObjectURL(new Blob([csv(rows)], { type: "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `shop-profit-${from}-to-${to}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function Summary({ report }: { report: Report }) {
  const total = totals(report.orders);
  const items = [
    {
      label: "Revenue",
      value: <Money cents={total.revenue} />,
      hint: `${report.orders.length === 1 ? "1 order" : `${report.orders.length} orders`}, after refunds`,
    },
    {
      label: "Our cost",
      value: <Amount cents={total.cost} />,
      hint: total.unknownUnits
        ? `${units(total.unknownUnits)} with no cost; known costs total ${formatMoney(total.knownCost)}`
        : "Every unit has a cost",
    },
    {
      label: "Gross profit",
      value: <Amount cents={total.profit} />,
      hint:
        total.profit !== null && total.revenue > 0
          ? `${Math.round((total.profit / total.revenue) * 100)}% margin`
          : "Revenue minus our cost",
    },
    {
      label: "Shipping collected",
      value: <Money cents={total.shipping} />,
      hint: "Passed through, not in profit",
    },
  ];
  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((item) => (
        <div
          className="rounded-xl border border-slate-200 bg-white p-4"
          key={item.label}
        >
          <dt className="text-slate-500 text-sm">{item.label}</dt>
          <dd className="mt-1 font-semibold text-2xl text-slate-900 tabular-nums">
            {item.value}
          </dd>
          <dd className="mt-1 text-slate-500 text-xs">{item.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

function ProductTable({ products }: { products: Report["products"] }) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>By product</CardTitle>
          <CardDescription>
            Refunds are spread across an order's items by their share of its
            sales.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <Table className="min-w-[640px]">
          <THead>
            <tr>
              <TH>Product</TH>
              <TH className="text-right">Units</TH>
              <TH className="text-right">Revenue</TH>
              <TH className="text-right">Our cost</TH>
              <TH className="text-right">Gross profit</TH>
            </tr>
          </THead>
          <TBody>
            {products.map((product) => (
              <TR key={product.productId}>
                <TD>
                  <Link
                    className="text-slate-900 hover:underline"
                    href={`/admin/shop/${product.productId}`}
                  >
                    {product.title}
                  </Link>
                  {product.unknownUnits ? (
                    <span className="block text-slate-500 text-xs">
                      {units(product.unknownUnits)} sold without a cost
                    </span>
                  ) : null}
                </TD>
                <TD className="text-right tabular-nums">{product.units}</TD>
                <TD className="text-right">
                  <Money cents={product.revenue} />
                </TD>
                <TD className="text-right">
                  <Amount cents={product.cost} />
                </TD>
                <TD className="text-right">
                  <Amount cents={product.profit} />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function OrderTable({ orders }: { orders: OrderRow[] }) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>By order</CardTitle>
          <CardDescription>
            Revenue is item sales minus the pre-tax part of item refunds. Sales
            tax is never revenue.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <Table className="min-w-[720px]">
          <THead>
            <tr>
              <TH>Order</TH>
              <TH>Paid</TH>
              <TH className="text-right">Revenue</TH>
              <TH className="text-right">Our cost</TH>
              <TH className="text-right">Gross profit</TH>
              <TH className="text-right">Shipping</TH>
            </tr>
          </THead>
          <TBody>
            {orders.map((order) => (
              <TR key={order.id}>
                <TD className="whitespace-nowrap">
                  <Link
                    className="font-medium text-slate-900 tabular-nums hover:underline"
                    href={`/admin/shop/orders/${order.id}`}
                  >
                    {order.number}
                  </Link>
                  {order.staffCreated ? (
                    <Badge className="ml-2" tone="neutral">
                      Staff
                    </Badge>
                  ) : null}
                  <span className="block truncate text-slate-500 text-xs">
                    {order.name}
                  </span>
                </TD>
                <TD className="whitespace-nowrap">
                  {formatDateTime(order.paidAt)}
                </TD>
                <TD className="text-right">
                  <Money cents={order.revenue} />
                  {order.refunds ? (
                    <span className="block text-slate-500 text-xs">
                      after <Money cents={order.refunds} /> refunded
                    </span>
                  ) : null}
                </TD>
                <TD className="text-right">
                  <Amount cents={order.cost} />
                </TD>
                <TD className="text-right">
                  <Amount cents={order.profit} />
                </TD>
                <TD className="text-right">
                  <Money cents={order.shipping} />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export function ShopProfit() {
  const [range, setRange] = useState(defaultRange);
  const [mode, setMode] = useState<"live" | "test">("live");
  const valid = Boolean(range.from && range.to && range.from <= range.to);
  const report = useQuery(
    api.shopReports.profitReport,
    valid
      ? {
          from: midnight(range.from),
          to: midnight(range.to, 1),
          live: mode === "live",
        }
      : "skip"
  );
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            disabled={!report?.orders.length}
            onClick={() => report && download(report, range.from, range.to)}
            size="sm"
            variant="secondary"
          >
            <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
            Export CSV
          </Button>
        }
        description="Revenue, what we paid, and gross profit for paid shop orders. Only admins see costs."
        eyebrow="Shop"
        title="Profit"
      />
      <div className="flex flex-wrap items-end gap-4">
        <Field className="w-44" label="From">
          {(p) => (
            <TextInput
              {...p}
              max={range.to}
              onChange={(e) => setRange({ ...range, from: e.target.value })}
              type="date"
              value={range.from}
            />
          )}
        </Field>
        <Field className="w-44" label="To">
          {(p) => (
            <TextInput
              {...p}
              min={range.from}
              onChange={(e) => setRange({ ...range, to: e.target.value })}
              type="date"
              value={range.to}
            />
          )}
        </Field>
        <Field className="w-44" label="Payments">
          {(p) => (
            <Select
              {...p}
              onChange={(e) => setMode(e.target.value as "live" | "test")}
              value={mode}
            >
              <option value="live">Live</option>
              <option value="test">Stripe test mode</option>
            </Select>
          )}
        </Field>
      </div>
      {valid ? null : (
        <Notice tone="warning">
          Choose a start date on or before the end date.
        </Notice>
      )}
      {valid && report === undefined ? <Skeleton className="h-96" /> : null}
      {report?.truncated ? (
        <Notice tone="warning">
          This range has more orders than one report reads. Choose a shorter
          range for complete totals.
        </Notice>
      ) : null}
      {report && !report.orders.length ? (
        <EmptyState
          description="No shop orders were paid in this range."
          title="Nothing to report"
        />
      ) : null}
      {report?.orders.length ? (
        <>
          <Summary report={report} />
          <ProductTable products={report.products} />
          <OrderTable orders={report.orders} />
        </>
      ) : null}
    </div>
  );
}
