"use client";
import {
  IconArrowInbox,
  IconChainLink2,
  IconHistory,
  IconPackage,
  IconPackageAdd,
  IconPlusMedium,
  IconSettingsSliderHor,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import {
  useConvex,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useState } from "react";
import { errorText } from "@/components/registration/errors";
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
import { Modal } from "@/components/ui/dialog";
import {
  Field,
  Money,
  MoneyInput,
  Select,
  TextInput,
  Toggle,
} from "@/components/ui/field";
import { MenuItem, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { csv, formatMoney } from "@/shared/registration/domain";
import type { InventoryMovementKind } from "@/shared/shop/validators";

type Data = FunctionReturnType<typeof api.inventory.items>;
type Item = Data["items"][number];
type Material = Data["materials"][number];
type Movement = FunctionReturnType<
  typeof api.inventory.movements
>["page"][number];
type ItemKey = { productId: Id<"shopProducts">; variantId: string };
type Report = (message: string) => void;

const WHOLE = /^-?\d+$/;
const UNITS = /^\d+$/;
const EXPORT_PAGE = 200;

const KIND_LABELS: Record<InventoryMovementKind, string> = {
  "shop-sale": "Shop sale",
  "shop-release": "Shop checkout released",
  registration: "Registration",
  cancellation: "Cancellation",
  received: "Received",
  damaged: "Damaged or lost",
  adjustment: "Adjustment",
  "starting-count": "Starting count",
  "parts-change": "Parts changed",
};

function key(item: ItemKey) {
  return `${item.productId}:${item.variantId}`;
}

function save(name: string, rows: string[][]) {
  const url = URL.createObjectURL(new Blob([csv(rows)], { type: "text/csv" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportStock(items: Item[]) {
  save(`inventory-${new Date().toISOString().slice(0, 10)}.csv`, [
    [
      "Item",
      "SKU",
      "In the shop",
      "On hand",
      "Reserved for upcoming classes",
      "Available",
      "Short",
      "Packed with",
      "Complete sets available",
      "Limited by",
      "Low-stock alert at",
      "Our cost",
      "On-hand value",
      "Registration materials",
    ],
    ...items.map((item) => [
      item.title,
      item.sku ?? "",
      item.listed ? "yes" : "no",
      String(item.onHand),
      String(item.reserved),
      String(item.available),
      String(item.short),
      partsText(item.parts),
      item.completeSets === undefined ? "" : String(item.completeSets),
      item.limitedBy?.join("; ") ?? "",
      item.lowStock === undefined ? "" : String(item.lowStock),
      item.costCents === undefined ? "" : formatMoney(item.costCents),
      item.costCents === undefined
        ? ""
        : formatMoney(item.costCents * item.onHand),
      item.materials.map((m) => m.title).join("; "),
    ]),
  ]);
}

function partsText(parts: Item["parts"]) {
  return parts.map((part) => `${part.quantity} × ${part.title}`).join(", ");
}

function movementReason(movement: Movement) {
  return [
    KIND_LABELS[movement.kind],
    movement.partOf ? `packed with ${movement.partOf}` : "",
    movement.order ? `order ${movement.order.number}` : "",
    movement.attendee ?? "",
    movement.note ?? "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function signed(delta: number) {
  return delta > 0 ? `+${delta}` : String(delta);
}

export function Inventory() {
  const data = useQuery(api.inventory.items);
  const convex = useConvex();
  const [message, setMessage] = useState("");
  const [adjusting, setAdjusting] = useState<Item | null>(null);
  const [alerting, setAlerting] = useState<Item | null>(null);
  const [creating, setCreating] = useState(false);
  const [packing, setPacking] = useState<Item | null>(null);
  const [linking, setLinking] = useState<Material | null>(null);
  const [history, setHistory] = useState<ItemKey | null>(null);
  const [exporting, setExporting] = useState(false);
  const report: Report = (text) => setMessage(text);

  const exportMovements = async () => {
    setExporting(true);
    try {
      const read = async (cursor: string | null): Promise<Movement[]> => {
        const result = await convex.query(api.inventory.movements, {
          paginationOpts: { cursor, numItems: EXPORT_PAGE },
        });
        return result.isDone
          ? result.page
          : [...result.page, ...(await read(result.continueCursor))];
      };
      const rows = await read(null);
      save(`inventory-movements-${new Date().toISOString().slice(0, 10)}.csv`, [
        ["When", "Item", "SKU", "Change", "Available after", "Why", "By"],
        ...rows.map((row) => [
          new Date(row.at).toISOString(),
          row.item,
          row.sku ?? "",
          signed(row.delta),
          String(row.stock),
          movementReason(row),
          row.actor ?? "",
        ]),
      ]);
    } catch (error) {
      setMessage(`Export failed: ${errorText(error)}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <>
            <Button
              disabled={!data?.items.length}
              onClick={() => data && exportStock(data.items)}
              size="sm"
              variant="secondary"
            >
              <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
              Export stock
            </Button>
            <Button
              disabled={exporting}
              onClick={exportMovements}
              size="sm"
              variant="secondary"
            >
              <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
              {exporting ? "Exporting…" : "Export movements"}
            </Button>
            <Button onClick={() => setCreating(true)} size="sm">
              <IconPlusMedium aria-hidden="true" className="h-4 w-4" />
              Add stock item
            </Button>
          </>
        }
        description="One count for every physical item, whether a student gets it with a class or a customer buys it in the shop."
        title="Inventory"
      />
      <ResultNotice message={message} />
      {data === undefined ? <Skeleton className="h-48" /> : null}
      {data ? (
        <ItemsCard
          items={data.items}
          onAdjust={setAdjusting}
          onAlert={setAlerting}
          onHistory={(item) => setHistory(item)}
          onParts={setPacking}
        />
      ) : null}
      {data ? (
        <MaterialsCard
          materials={data.materials}
          onLink={setLinking}
          report={report}
        />
      ) : null}
      {data ? (
        <MovementsCard
          history={history}
          items={data.items}
          onHistory={setHistory}
        />
      ) : null}
      {adjusting ? (
        <AdjustModal
          item={adjusting}
          onClose={() => setAdjusting(null)}
          report={report}
        />
      ) : null}
      {alerting ? (
        <AlertModal
          item={alerting}
          onClose={() => setAlerting(null)}
          report={report}
        />
      ) : null}
      {creating ? (
        <CreateModal onClose={() => setCreating(false)} report={report} />
      ) : null}
      {packing && data ? (
        <PartsModal
          item={packing}
          items={data.items}
          onClose={() => setPacking(null)}
          report={report}
        />
      ) : null}
      {linking && data ? (
        <LinkModal
          material={linking}
          onClose={() => setLinking(null)}
          products={data.products}
          report={report}
        />
      ) : null}
    </div>
  );
}

function ItemsCard({
  items,
  onAdjust,
  onAlert,
  onHistory,
  onParts,
}: {
  items: Item[];
  onParts: (item: Item) => void;
  onAdjust: (item: Item) => void;
  onAlert: (item: Item) => void;
  onHistory: (item: ItemKey) => void;
}) {
  if (!items.length) {
    return (
      <EmptyState
        description="Add a stock item, track stock on a physical shop product, or turn a physical registration material into an inventory item below."
        title="No tracked items yet"
      />
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Items</CardTitle>
        <CardDescription>
          On hand is what should be in storage. Set aside units are for
          attendees of classes that haven't started; available is what's left
          for new registrations and shop orders. Short units are owed to
          attendees and missing from storage.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <THead>
            <TR>
              <TH>Item</TH>
              <TH className="text-right">On hand</TH>
              <TH className="text-right">Set aside</TH>
              <TH className="text-right">Available</TH>
              <TH className="text-right">Short</TH>
              <TH className="text-right">Alert at</TH>
              <TH className="text-right">Our cost</TH>
              <TH className="text-right">Value</TH>
              <TH>
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {items.map((item) => {
              const low =
                item.lowStock !== undefined && item.available <= item.lowStock;
              return (
                <TR key={key(item)}>
                  <TD>
                    <Link
                      className="font-medium text-slate-900 hover:underline"
                      href={`/admin/shop/${item.productId}`}
                    >
                      {item.title}
                    </Link>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-slate-500 text-xs">
                      {item.sku ? <span>{item.sku}</span> : null}
                      <Badge tone={item.listed ? "success" : "neutral"}>
                        {item.listed ? "In the shop" : "Inventory only"}
                      </Badge>
                      {low ? <Badge tone="warning">Low</Badge> : null}
                      {item.materials.map((material) => (
                        <span key={material.id}>· {material.title}</span>
                      ))}
                    </div>
                    <PartsSummary item={item} />
                  </TD>
                  <TD className="text-right tabular-nums">{item.onHand}</TD>
                  <TD className="text-right tabular-nums">{item.reserved}</TD>
                  <TD className="text-right font-medium tabular-nums">
                    {item.available}
                  </TD>
                  <TD className="text-right tabular-nums">
                    {item.short ? <Badge tone="danger">{item.short}</Badge> : 0}
                  </TD>
                  <TD className="text-right tabular-nums">
                    {item.lowStock ?? "—"}
                  </TD>
                  <TD className="text-right">
                    {item.costCents === undefined ? (
                      <span className="text-slate-500">Not set</span>
                    ) : (
                      <Money cents={item.costCents} />
                    )}
                  </TD>
                  <TD className="text-right">
                    {item.costCents === undefined ? (
                      "—"
                    ) : (
                      <Money cents={item.costCents * item.onHand} />
                    )}
                  </TD>
                  <TD className="text-right">
                    <RowMenu label={`Actions for ${item.title}`}>
                      <MenuItem
                        icon={IconPackageAdd}
                        onSelect={() => onAdjust(item)}
                      >
                        Record a change
                      </MenuItem>
                      <MenuItem
                        icon={IconSettingsSliderHor}
                        onSelect={() => onAlert(item)}
                      >
                        Low-stock alert
                      </MenuItem>
                      {item.partOf.length ? null : (
                        <MenuItem
                          icon={IconPackage}
                          onSelect={() => onParts(item)}
                        >
                          Packed with
                        </MenuItem>
                      )}
                      <MenuItem
                        icon={IconHistory}
                        onSelect={() => onHistory(item)}
                      >
                        View history
                      </MenuItem>
                    </RowMenu>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function PartsSummary({ item }: { item: Item }) {
  if (item.partOf.length) {
    return (
      <p className="mt-1 text-slate-500 text-xs">
        Goes with {item.partOf.map((main) => main.title).join(", ")}
      </p>
    );
  }
  if (item.completeSets === undefined) {
    return null;
  }
  return (
    <div className="mt-1 space-y-0.5 text-slate-600 text-xs">
      <p>Packed with {partsText(item.parts)}</p>
      <p>
        <span className="font-medium text-slate-900">
          {item.completeSets} complete{" "}
          {item.completeSets === 1 ? "set" : "sets"} available
        </span>
        {item.limitedBy?.length
          ? `, limited by ${item.limitedBy.join(" and ")}`
          : null}
      </p>
    </div>
  );
}

function MaterialsCard({
  materials,
  onLink,
  report,
}: {
  materials: Material[];
  onLink: (material: Material) => void;
  report: Report;
}) {
  const setBlock = useMutation(api.inventory.setBlockWhenOut);
  if (!materials.length) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Registration materials</CardTitle>
        <CardDescription>
          Physical materials handed out in class. Link each one to an inventory
          item so registrations draw from the same count as the shop.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-slate-100 p-0">
        {materials.map((material) => (
          <div
            className="flex flex-wrap items-start justify-between gap-4 px-4 py-3 sm:px-6"
            key={material.id}
          >
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-slate-900">{material.title}</p>
              <p className="text-slate-500 text-sm">
                {material.linked
                  ? `Counts from ${material.linked.title}`
                  : "Not linked, so registrations don't change any count yet."}
              </p>
              {material.linked ? (
                <Toggle
                  checked={material.blockWhenOut}
                  description="Off by default: students can always register, and staff are alerted about the shortage."
                  label="Stop new registrations when it's out of stock"
                  onChange={async (block) => {
                    try {
                      await setBlock({ materialId: material.id, block });
                    } catch (error) {
                      report(`Couldn't save: ${errorText(error)}`);
                    }
                  }}
                />
              ) : null}
            </div>
            <Button
              onClick={() => onLink(material)}
              size="sm"
              variant={material.linked ? "secondary" : "primary"}
            >
              <IconChainLink2 aria-hidden="true" className="h-4 w-4" />
              {material.linked ? "Change link" : "Set up inventory"}
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function MovementsCard({
  items,
  history,
  onHistory,
}: {
  items: Item[];
  history: ItemKey | null;
  onHistory: (item: ItemKey | null) => void;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.inventory.movements,
    history ? { item: history } : {},
    { initialNumItems: 25 }
  );
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <CardTitle>Movement log</CardTitle>
          <CardDescription>
            Every change to a count, newest first.
          </CardDescription>
        </div>
        <Field className="w-full sm:w-72" label="Item">
          {(p) => (
            <Select
              {...p}
              onChange={(event) => {
                const found = items.find((i) => key(i) === event.target.value);
                onHistory(
                  found
                    ? { productId: found.productId, variantId: found.variantId }
                    : null
                );
              }}
              value={history ? key(history) : ""}
            >
              <option value="">All items</option>
              {items.map((item) => (
                <option key={key(item)} value={key(item)}>
                  {item.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </CardHeader>
      <CardContent className="p-0">
        {status === "LoadingFirstPage" ? (
          <Skeleton className="m-4 h-24" />
        ) : null}
        {status !== "LoadingFirstPage" && !results.length ? (
          <p className="px-6 py-4 text-slate-500 text-sm">No changes yet.</p>
        ) : null}
        {results.length ? (
          <Table>
            <THead>
              <TR>
                <TH>When</TH>
                <TH>Item</TH>
                <TH className="text-right">Change</TH>
                <TH className="text-right">Available after</TH>
                <TH>Why</TH>
              </TR>
            </THead>
            <TBody>
              {results.map((row) => (
                <TR key={row.id}>
                  <TD className="whitespace-nowrap text-slate-600">
                    {formatDateTime(row.at)}
                  </TD>
                  <TD>{row.item}</TD>
                  <TD
                    className={
                      row.delta > 0
                        ? "text-right text-emerald-700 tabular-nums"
                        : "text-right text-rose-700 tabular-nums"
                    }
                  >
                    {signed(row.delta)}
                  </TD>
                  <TD className="text-right tabular-nums">{row.stock}</TD>
                  <TD className="text-slate-600">
                    {KIND_LABELS[row.kind]}
                    {row.partOf ? ` · packed with ${row.partOf}` : null}
                    {row.order ? (
                      <>
                        {" · "}
                        <Link
                          className="text-primary hover:underline"
                          href={`/admin/shop/orders/${row.order.id}`}
                        >
                          {row.order.number}
                        </Link>
                      </>
                    ) : null}
                    {row.attendee ? ` · ${row.attendee}` : null}
                    {row.note ? ` · ${row.note}` : null}
                    {row.actor ? (
                      <span className="block text-slate-400 text-xs">
                        {row.actor}
                      </span>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : null}
        {status === "CanLoadMore" ? (
          <div className="p-4">
            <Button onClick={() => loadMore(50)} size="sm" variant="secondary">
              Load more
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const ADJUST_KINDS = {
  received: {
    label: "Received stock",
    hint: "Units that arrived, such as a delivery from the distributor.",
  },
  damaged: {
    label: "Damaged or lost",
    hint: "Units that can't be handed out or sold.",
  },
  adjustment: {
    label: "Count correction",
    hint: "Add or remove units after a recount. Use a minus sign to remove.",
  },
} as const;
type AdjustKind = keyof typeof ADJUST_KINDS;

function AdjustModal({
  item,
  onClose,
  report,
}: {
  item: Item;
  onClose: () => void;
  report: Report;
}) {
  const adjust = useMutation(api.inventory.adjust);
  const [kind, setKind] = useState<AdjustKind>("received");
  const [units, setUnits] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const formId = "inventory-adjust-form";
  return (
    <Modal
      description={`${item.available} available now.`}
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Record change"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      title={item.title}
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          const trimmed = units.trim();
          if (!WHOLE.test(trimmed) || Number(trimmed) === 0) {
            setError("Enter a whole number of units");
            return;
          }
          const count = Number(trimmed);
          const delta = kind === "adjustment" ? count : Math.abs(count);
          setSaving(true);
          try {
            await adjust({
              productId: item.productId,
              variantId: item.variantId,
              kind,
              delta: kind === "damaged" ? -delta : delta,
              note: note.trim() || undefined,
            });
            report(`Recorded the change to ${item.title}.`);
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <Field hint={ADJUST_KINDS[kind].hint} label="What happened">
          {(p) => (
            <Select
              {...p}
              onChange={(event) => setKind(event.target.value as AdjustKind)}
              value={kind}
            >
              {Object.entries(ADJUST_KINDS).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field error={error} label="Units" required>
          {(p) => (
            <TextInput
              {...p}
              inputMode="numeric"
              onChange={(event) => setUnits(event.target.value)}
              value={units}
            />
          )}
        </Field>
        <Field
          hint='For example "Received 50 from distributor".'
          label="Note"
          required={kind === "adjustment"}
        >
          {(p) => (
            <TextInput
              {...p}
              maxLength={500}
              onChange={(event) => setNote(event.target.value)}
              value={note}
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}

function AlertModal({
  item,
  onClose,
  report,
}: {
  item: Item;
  onClose: () => void;
  report: Report;
}) {
  const setLowStock = useMutation(api.inventory.setLowStock);
  const [value, setValue] = useState(
    item.lowStock === undefined ? "" : String(item.lowStock)
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const formId = "inventory-alert-form";
  return (
    <Modal
      description="Staff get an email when available stock falls to this number. Leave it blank for no alert."
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="sm"
      title={item.title}
    >
      <form
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          const trimmed = value.trim();
          if (trimmed && !(WHOLE.test(trimmed) && Number(trimmed) >= 0)) {
            setError("Enter a whole number, or leave it blank");
            return;
          }
          setSaving(true);
          try {
            await setLowStock({
              productId: item.productId,
              variantId: item.variantId,
              lowStock: trimmed ? Number(trimmed) : undefined,
            });
            report(`Saved the alert level for ${item.title}.`);
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <Field error={error} label="Alert when available is at or below">
          {(p) => (
            <TextInput
              {...p}
              inputMode="numeric"
              onChange={(event) => setValue(event.target.value)}
              value={value}
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}

function CreateModal({
  onClose,
  report,
}: {
  onClose: () => void;
  report: Report;
}) {
  const createItem = useMutation(api.inventory.createItem);
  const [title, setTitle] = useState("");
  const [sku, setSku] = useState("");
  const [count, setCount] = useState("");
  const [cost, setCost] = useState(0);
  const [hasCost, setHasCost] = useState(false);
  const [alertAt, setAlertAt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const formId = "inventory-create-form";
  return (
    <Modal
      description="Counted here only. Customers and students never see it."
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Add item"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      title="Add stock item"
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          const units = count.trim();
          const level = alertAt.trim();
          if (!title.trim()) {
            setError("Enter a name");
            return;
          }
          if (!UNITS.test(units)) {
            setError("Enter how many are in storage now");
            return;
          }
          if (level && !UNITS.test(level)) {
            setError("Enter a whole number for the alert, or leave it blank");
            return;
          }
          setSaving(true);
          try {
            await createItem({
              title,
              sku: sku.trim() || undefined,
              costCents: hasCost ? cost : undefined,
              startingCount: Number(units),
              lowStock: level ? Number(level) : undefined,
            });
            report(`Added ${title.trim()}.`);
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <Field label="Name" required>
          {(p) => (
            <TextInput
              {...p}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              value={title}
            />
          )}
        </Field>
        <Field label="SKU">
          {(p) => (
            <TextInput
              {...p}
              maxLength={100}
              onChange={(event) => setSku(event.target.value)}
              value={sku}
            />
          )}
        </Field>
        <Field label="In storage now" required>
          {(p) => (
            <TextInput
              {...p}
              inputMode="numeric"
              onChange={(event) => setCount(event.target.value)}
              value={count}
            />
          )}
        </Field>
        <Field
          hint="Staff get an email when available stock falls to this number. Leave it blank for no alert."
          label="Low-stock alert at"
        >
          {(p) => (
            <TextInput
              {...p}
              inputMode="numeric"
              onChange={(event) => setAlertAt(event.target.value)}
              value={alertAt}
            />
          )}
        </Field>
        <Toggle
          checked={hasCost}
          label="I know what each one costs us"
          onChange={setHasCost}
        />
        {hasCost ? (
          <Field label="Our cost per unit">
            {(p) => <MoneyInput {...p} onChange={setCost} value={cost} />}
          </Field>
        ) : null}
        {error ? (
          <p className="text-rose-700 text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function PartsModal({
  item,
  items,
  onClose,
  report,
}: {
  item: Item;
  items: Item[];
  onClose: () => void;
  report: Report;
}) {
  const setParts = useMutation(api.inventory.setParts);
  const [rows, setRows] = useState(() =>
    (item.parts.length ? item.parts : [undefined]).map((part) => ({
      id: crypto.randomUUID(),
      target: part ? key(part) : "",
      quantity: String(part?.quantity ?? 1),
    }))
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const choices = items.filter(
    (choice) => key(choice) !== key(item) && !choice.parts.length
  );
  const update = (id: string, change: { target?: string; quantity?: string }) =>
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...change } : row))
    );
  const formId = "inventory-parts-form";
  return (
    <Modal
      description="Counted and taken from storage with every one that's registered or sold. Only staff see this list. Items set aside for attendees and not handed out yet are updated to match."
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      title={`Packed with each ${item.title}`}
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          if (rows.some((row) => !row.target)) {
            setError("Choose an item on each line, or remove the line");
            return;
          }
          const parts = rows.flatMap((row) => {
            const part = choices.find((choice) => key(choice) === row.target);
            return part
              ? [
                  {
                    productId: part.productId,
                    variantId: part.variantId,
                    quantity: UNITS.test(row.quantity.trim())
                      ? Number(row.quantity)
                      : 0,
                  },
                ]
              : [];
          });
          setSaving(true);
          try {
            await setParts({
              productId: item.productId,
              variantId: item.variantId,
              parts,
            });
            report(
              parts.length
                ? `Saved what ${item.title} is packed with.`
                : `${item.title} no longer has parts.`
            );
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        {rows.map((row) => (
          <div className="flex items-end gap-2" key={row.id}>
            <Field className="min-w-0 flex-1" label="Item">
              {(p) => (
                <Select
                  {...p}
                  onChange={(event) =>
                    update(row.id, { target: event.target.value })
                  }
                  value={row.target}
                >
                  <option value="">Choose an item</option>
                  {choices.map((choice) => (
                    <option key={key(choice)} value={key(choice)}>
                      {choice.title}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field className="w-20" label="Quantity">
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="numeric"
                  onChange={(event) =>
                    update(row.id, { quantity: event.target.value })
                  }
                  value={row.quantity}
                />
              )}
            </Field>
            <Button
              onClick={() =>
                setRows((current) => current.filter((r) => r.id !== row.id))
              }
              size="sm"
              variant="ghost"
            >
              Remove
            </Button>
          </div>
        ))}
        {rows.length ? null : (
          <p className="text-slate-500 text-sm">
            Nothing is packed with this item.
          </p>
        )}
        <Button
          onClick={() =>
            setRows((current) => [
              ...current,
              { id: crypto.randomUUID(), target: "", quantity: "1" },
            ])
          }
          size="sm"
          variant="secondary"
        >
          <IconPlusMedium aria-hidden="true" className="h-4 w-4" />
          Add another item
        </Button>
        {error ? (
          <p className="text-rose-700 text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function LinkModal({
  material,
  products,
  onClose,
  report,
}: {
  material: Material;
  products: Data["products"];
  onClose: () => void;
  report: Report;
}) {
  const convert = useMutation(api.inventory.convertMaterial);
  const linkMaterial = useMutation(api.inventory.linkMaterial);
  const [mode, setMode] = useState<"new" | "existing">(
    material.linked || products.length ? "existing" : "new"
  );
  const [target, setTarget] = useState(
    material.linked ? key(material.linked) : ""
  );
  const [count, setCount] = useState("");
  const [cost, setCost] = useState(0);
  const [hasCost, setHasCost] = useState(false);
  const [listed, setListed] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const chosen = products.find((p) => key(p) === target);
  const needsCount =
    mode === "new" || (chosen !== undefined && !chosen.tracked);
  const formId = "inventory-link-form";
  return (
    <Modal
      description="Registrations for this material will draw from the item's count. Paid attendees of upcoming classes get a unit set aside right away."
      footer={
        <>
          <Button onClick={onClose} size="sm" variant="secondary">
            Cancel
          </Button>
          <Button disabled={saving} form={formId} size="sm" type="submit">
            {saving ? "Saving…" : "Save"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      title={material.title}
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={async (event) => {
          event.preventDefault();
          setError("");
          const trimmed = count.trim();
          if (needsCount && !(WHOLE.test(trimmed) && Number(trimmed) >= 0)) {
            setError("Enter how many are in storage now");
            return;
          }
          setSaving(true);
          try {
            if (mode === "new") {
              await convert({
                materialId: material.id,
                startingCount: Number(trimmed),
                costCents: hasCost ? cost : undefined,
                listed,
              });
            } else if (chosen) {
              await linkMaterial({
                materialId: material.id,
                productId: chosen.productId,
                variantId: chosen.variantId,
                startingCount: needsCount ? Number(trimmed) : undefined,
              });
            } else {
              setError("Choose an item");
              return;
            }
            report(`${material.title} now counts from inventory.`);
            onClose();
          } catch (failure) {
            setError(errorText(failure));
          } finally {
            setSaving(false);
          }
        }}
      >
        <Field label="Inventory item">
          {(p) => (
            <Select
              {...p}
              onChange={(event) =>
                setMode(event.target.value as "new" | "existing")
              }
              value={mode}
            >
              <option value="new">Create a new item from this material</option>
              <option disabled={!products.length} value="existing">
                Use an existing physical shop product
              </option>
            </Select>
          )}
        </Field>
        {mode === "existing" ? (
          <Field label="Product">
            {(p) => (
              <Select
                {...p}
                onChange={(event) => setTarget(event.target.value)}
                value={target}
              >
                <option value="">Choose a product</option>
                {products.map((product) => (
                  <option key={key(product)} value={key(product)}>
                    {product.title}
                    {product.tracked ? "" : " (stock not tracked yet)"}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {needsCount ? (
          <Field
            hint="Count what's in storage. Units already promised to upcoming classes are set aside from this number."
            label="In storage now"
            required
          >
            {(p) => (
              <TextInput
                {...p}
                inputMode="numeric"
                onChange={(event) => setCount(event.target.value)}
                value={count}
              />
            )}
          </Field>
        ) : null}
        {mode === "new" ? (
          <>
            <Toggle
              checked={hasCost}
              label="I know what each one costs us"
              onChange={setHasCost}
            />
            {hasCost ? (
              <Field label="Our cost per unit">
                {(p) => <MoneyInput {...p} onChange={setCost} value={cost} />}
              </Field>
            ) : null}
            <Toggle
              checked={listed}
              description={
                material.defaultPrice
                  ? `Sold at ${formatMoney(material.defaultPrice)}. You can change the price, photos, and description on the product page.`
                  : "Give the material a price first to sell it in the shop."
              }
              disabled={!material.defaultPrice}
              label="Also sell it in the shop"
              onChange={setListed}
            />
          </>
        ) : null}
        {error ? (
          <p className="text-rose-700 text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
