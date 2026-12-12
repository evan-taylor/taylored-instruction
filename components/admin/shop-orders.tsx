"use client";
import {
  IconArrowInbox,
  IconPlusLarge,
  IconReceiptBill,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useConvex, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useState } from "react";
import { ORDER_STATUS, orderTotal } from "@/components/admin/shop-format";
import { errorText } from "@/components/registration/errors";
import { formatDateTime, pluralize } from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import { Money } from "@/components/ui/field";
import {
  EmptyState,
  ListState,
  PageHeader,
  ResultNotice,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { api } from "@/convex/_generated/api";
import { csvRows } from "@/shared/registration/domain";
import type { ShopOrderStatus } from "@/shared/shop/validators";

const PAGE = 25;
/** The server counts this many orders per status, plus one to show "+". */
const ORDER_COUNT_CAP = 1000;
const EXPORT_PAGE = 200;
type Filter =
  | "all"
  | Exclude<ShopOrderStatus, "checkout" | "expired" | "voided">;
const FILTERS: Filter[] = [
  "all",
  "invoiced",
  "awaiting_shipping",
  "paid",
  "shipped",
  "fulfilled",
  "refunded",
];

function itemsSummary(lines: { title: string; quantity: number }[]) {
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const first = lines.at(0)?.title ?? "";
  return { count, first, more: lines.length - 1 };
}

type ExportPage = FunctionReturnType<typeof api.shopAdmin.exportOrders>;

/** Pages are sequential by design: each cursor comes from the page before. */
async function collectPages(
  fetchPage: (cursor: string | null) => Promise<ExportPage>,
  cursor: string | null,
  pages: string[]
): Promise<string[]> {
  const page = await fetchPage(cursor);
  pages.push(cursor ? csvRows(page.csv) : page.csv);
  return page.isDone
    ? pages
    : collectPages(fetchPage, page.continueCursor, pages);
}

function ExportButton({ onError }: { onError: (message: string) => void }) {
  const convex = useConvex();
  const [busy, setBusy] = useState(false);
  async function exportAll() {
    setBusy(true);
    try {
      const pages = await collectPages(
        (cursor) =>
          convex.query(api.shopAdmin.exportOrders, {
            paginationOpts: { cursor, numItems: EXPORT_PAGE },
          }),
        null,
        []
      );
      const url = URL.createObjectURL(
        new Blob([pages.filter(Boolean).join("\r\n")], { type: "text/csv" })
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `shop-orders-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      onError(errorText(error, "The export could not be built."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button disabled={busy} onClick={exportAll} size="sm" variant="secondary">
      <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
      {busy ? "Exporting…" : "Export CSV"}
    </Button>
  );
}

export function ShopOrders() {
  const [filter, setFilter] = useState<Filter>("all");
  const [message, setMessage] = useState("");
  const counts = useQuery(api.shopAdmin.orderCounts);
  const paged = usePaginatedQuery(
    api.shopAdmin.orders,
    { status: filter === "all" ? undefined : filter },
    { initialNumItems: PAGE }
  );
  const capped = counts
    ? Object.values(counts).some((n) => n > ORDER_COUNT_CAP)
    : false;
  const total = counts
    ? Object.values(counts).reduce(
        (sum, n) => sum + Math.min(n, ORDER_COUNT_CAP),
        0
      )
    : undefined;
  const shown = (n: number | undefined, more = false) =>
    n === undefined || !(more || n > ORDER_COUNT_CAP)
      ? n
      : `${Math.min(n, ORDER_COUNT_CAP)}+`;
  const orders = paged.results;
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <div className="flex flex-wrap gap-2">
            <ExportButton onError={setMessage} />
            <Button href="/admin/shop/orders/new" size="sm">
              <IconPlusLarge aria-hidden="true" className="h-4 w-4" />
              New order
            </Button>
          </div>
        }
        description="Paid shop orders and staff invoices. Class registrations are under Registrations."
        eyebrow="Shop"
        title="Orders"
      />
      <ResultNotice message={message} tone="danger" />
      <div className="space-y-5">
        <Tabs
          label="Order status"
          onChange={setFilter}
          tabs={FILTERS.map((id) => ({
            id,
            label: id === "all" ? "All" : ORDER_STATUS[id].label,
            count: id === "all" ? shown(total, capped) : shown(counts?.[id]),
          }))}
          value={filter}
        />
        <div
          aria-labelledby={`${filter}-tab`}
          className="space-y-4"
          id={`${filter}-panel`}
          role="tabpanel"
        >
          <ListState
            empty={orders.length === 0 && paged.status === "Exhausted"}
            emptyState={
              <EmptyState
                description={
                  filter === "all"
                    ? "Orders appear here once a buyer pays at checkout."
                    : `No orders are ${ORDER_STATUS[filter].label.toLowerCase()} right now.`
                }
                icon={
                  <IconReceiptBill aria-hidden="true" className="h-6 w-6" />
                }
                title="No orders"
              />
            }
            loading={paged.status === "LoadingFirstPage"}
            skeletonClassName="h-72"
          >
            <Table>
              <THead>
                <tr>
                  <TH>Order</TH>
                  <TH>Paid</TH>
                  <TH>Buyer</TH>
                  <TH>Items</TH>
                  <TH className="text-right">Total</TH>
                  <TH>Status</TH>
                </tr>
              </THead>
              <TBody>
                {orders.map((order) => {
                  const items = itemsSummary(order.lines);
                  const status = ORDER_STATUS[order.status];
                  return (
                    <TR className="relative" key={order._id}>
                      <TD className="whitespace-nowrap">
                        <Link
                          className="font-medium text-slate-900 tabular-nums after:absolute after:inset-0 hover:underline focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-primary/40 focus-visible:after:ring-inset"
                          href={`/admin/shop/orders/${order._id}`}
                        >
                          {order.number}
                        </Link>
                        {order.staffCreated ? (
                          <span className="block text-slate-500 text-xs">
                            Staff invoice
                          </span>
                        ) : null}
                      </TD>
                      <TD className="whitespace-nowrap">
                        {formatDateTime(order.paidAt ?? order._creationTime)}
                      </TD>
                      <TD className="max-w-56">
                        <span className="block truncate text-slate-900">
                          {order.name}
                        </span>
                        <span className="block truncate text-slate-500 text-xs">
                          {order.email}
                        </span>
                      </TD>
                      <TD className="max-w-64">
                        <span className="block truncate">{items.first}</span>
                        <span className="block text-slate-500 text-xs">
                          {pluralize(items.count, "item")}
                          {items.more > 0 ? ` · ${items.more} more` : ""}
                        </span>
                      </TD>
                      <TD className="whitespace-nowrap text-right">
                        <Money cents={orderTotal(order)} />
                        {order.refunded ? (
                          <span className="block text-slate-500 text-xs">
                            <Money cents={order.refunded} /> refunded
                          </span>
                        ) : null}
                      </TD>
                      <TD className="whitespace-nowrap">
                        <Badge tone={status.tone}>{status.label}</Badge>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
            {paged.status === "CanLoadMore" ||
            paged.status === "LoadingMore" ? (
              <div className="flex justify-center">
                <Button
                  disabled={paged.status === "LoadingMore"}
                  onClick={() => paged.loadMore(PAGE)}
                  size="sm"
                  variant="secondary"
                >
                  {paged.status === "LoadingMore" ? "Loading…" : "Load more"}
                </Button>
              </div>
            ) : null}
          </ListState>
        </div>
      </div>
    </div>
  );
}
