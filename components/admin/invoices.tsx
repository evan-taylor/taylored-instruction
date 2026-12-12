"use client";
import {
  IconBanknote1,
  IconCircleBanSign,
  IconFileText,
  IconSquareArrowTopRight,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import {
  useAction,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react";
import Link from "next/link";
import { useId, useState } from "react";
import { useOrganizations } from "@/components/registration/catalog";
import { errorText } from "@/components/registration/errors";
import {
  formatDate,
  formatDateTime,
  formatRelative,
  pluralize,
} from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { ConfirmDialog, Modal } from "@/components/ui/dialog";
import {
  Field,
  Money,
  Select,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui/field";
import { MenuItem, MenuSeparator, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  ListState,
  Notice,
  ResultNotice,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { formatMoney, INVOICE_TERMS_DAYS } from "@/shared/registration/domain";
import {
  invoicePrefill,
  missingOrganizationBilling,
  usePrefill,
} from "./billing-prefill";

type InvoiceRow = {
  invoice: Doc<"registrationInvoices">;
  order: Doc<"registrationOrders"> | null;
};
type InvoiceStatus = Doc<"registrationInvoices">["status"];

export const TERMS: { days: number; label: string }[] = [
  { days: 0, label: "Due on receipt" },
  { days: 15, label: "Net 15" },
  { days: 30, label: "Net 30" },
  { days: 45, label: "Net 45" },
  { days: 60, label: "Net 60" },
];

export type InvoiceDraft = {
  billToName: string;
  billToEmail: string;
  billToAddress: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  poNumber: string;
  notes: string;
  dueDays: number;
};
export const emptyInvoiceDraft: InvoiceDraft = {
  billToName: "",
  billToEmail: "",
  billToAddress: "",
  city: "",
  state: "",
  postalCode: "",
  country: "US",
  poNumber: "",
  notes: "Thank you for training with Taylored Instruction.",
  dueDays: INVOICE_TERMS_DAYS,
};

export type PostalAddress = {
  city: string;
  state: string;
  postalCode: string;
  country: string;
};
/** City, state, ZIP, and country inputs shared by invoices and organizations. */
export function AddressFields({
  value,
  onChange,
  section,
}: {
  value: PostalAddress;
  onChange: (patch: Partial<PostalAddress>) => void;
  section?: "billing";
}) {
  const prefix = section ? `${section} ` : "";
  return (
    <>
      <Field label="City" required>
        {(p) => (
          <TextInput
            {...p}
            autoComplete={`${prefix}address-level2`}
            onChange={(e) => onChange({ city: e.target.value })}
            required
            value={value.city}
          />
        )}
      </Field>
      <div className="grid grid-cols-3 gap-3">
        <Field label="State" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete={`${prefix}address-level1`}
              maxLength={2}
              onChange={(e) =>
                onChange({ state: e.target.value.toUpperCase() })
              }
              placeholder="WA"
              required
              value={value.state}
            />
          )}
        </Field>
        <Field label="ZIP" required>
          {(p) => (
            <TextInput
              {...p}
              autoComplete={`${prefix}postal-code`}
              inputMode="numeric"
              onChange={(e) => onChange({ postalCode: e.target.value })}
              required
              value={value.postalCode}
            />
          )}
        </Field>
        <Field label="Country">
          {(p) => (
            <TextInput
              {...p}
              autoComplete={`${prefix}country`}
              maxLength={2}
              onChange={(e) =>
                onChange({ country: e.target.value.toUpperCase() })
              }
              value={value.country}
            />
          )}
        </Field>
      </div>
    </>
  );
}
/** Bill-to and terms fields shared by the create modal and the group wizard. */
export function InvoiceFields({
  value,
  onChange,
}: {
  value: InvoiceDraft;
  onChange: (value: InvoiceDraft) => void;
}) {
  const set = (patch: Partial<InvoiceDraft>) =>
    onChange({ ...value, ...patch });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Bill to" required>
        {(p) => (
          <TextInput
            {...p}
            autoComplete="billing organization"
            onChange={(e) => set({ billToName: e.target.value })}
            placeholder="Accounts payable contact or organization"
            required
            value={value.billToName}
          />
        )}
      </Field>
      <Field
        hint="The invoice and payment link are emailed here."
        label="Billing email"
        required
      >
        {(p) => (
          <TextInput
            {...p}
            autoComplete="billing email"
            onChange={(e) => set({ billToEmail: e.target.value })}
            required
            type="email"
            value={value.billToEmail}
          />
        )}
      </Field>
      <Field
        className="sm:col-span-2"
        hint="Stripe Tax calculates sales tax from this address."
        label="Street address"
        required
      >
        {(p) => (
          <TextInput
            {...p}
            autoComplete="billing address-line1"
            onChange={(e) => set({ billToAddress: e.target.value })}
            required
            value={value.billToAddress}
          />
        )}
      </Field>
      <AddressFields
        onChange={(patch) => set(patch)}
        section="billing"
        value={value}
      />
      <Field label="PO number">
        {(p) => (
          <TextInput
            {...p}
            autoComplete="off"
            onChange={(e) => set({ poNumber: e.target.value })}
            value={value.poNumber}
          />
        )}
      </Field>
      <Field label="Payment terms">
        {(p) => (
          <Select
            {...p}
            onChange={(e) => set({ dueDays: Number(e.target.value) })}
            value={value.dueDays}
          >
            {TERMS.map((t) => (
              <option key={t.days} value={t.days}>
                {t.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field
        className="sm:col-span-2"
        hint="Printed in the invoice footer."
        label="Invoice notes"
      >
        {(p) => (
          <TextArea
            {...p}
            onChange={(e) => set({ notes: e.target.value })}
            value={value.notes}
          />
        )}
      </Field>
    </div>
  );
}

/** Opt-in, off by default: adds invoice details the organization lacks so the next invoice prefills. */
export function SaveToOrganization({
  organizationName,
  missing,
  checked,
  onChange,
}: {
  organizationName: string;
  missing: string[];
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  if (missing.length === 0) {
    return null;
  }
  return (
    <Toggle
      checked={checked}
      description={`Adds the ${new Intl.ListFormat("en", { type: "conjunction" }).format(missing)} to ${organizationName || "the organization"} so the next invoice is prefilled. Existing details are never changed.`}
      label="Save to organization"
      onChange={onChange}
    />
  );
}

function dueBadge(invoice: Doc<"registrationInvoices">) {
  if (invoice.status !== "open") {
    return null;
  }
  const overdue = invoice.dueAt < Date.now();
  return (
    <Badge tone={overdue ? "danger" : "info"}>
      {overdue ? "Overdue" : `Due ${formatRelative(invoice.dueAt)}`}
    </Badge>
  );
}

function InvoiceActions({
  row,
  onMessage,
}: {
  row: InvoiceRow;
  onMessage: (text: string) => void;
}) {
  const issue = useAction(api.registrationInvoiceActions.issue);
  const remind = useMutation(api.registrationGroups.remindInvoice);
  const record = useMutation(api.registrationGroups.recordInvoicePayment);
  const voidInvoice = useMutation(api.registrationGroups.voidInvoice);
  const [dialog, setDialog] = useState<"record" | "void" | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const { invoice } = row;
  async function run(task: () => Promise<string>) {
    setBusy(true);
    setDialogError("");
    try {
      onMessage(await task());
      setDialog(null);
      setReason("");
    } catch (error) {
      setDialogError(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  const closed = invoice.status === "paid" || invoice.status === "void";
  return (
    <div className="flex items-center justify-end gap-1 whitespace-nowrap">
      {invoice.status === "draft" ? (
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const url = await issue({ id: invoice._id });
              return `Invoice ${invoice.number} sent. Pay link: ${url}`;
            })
          }
          size="xs"
          type="button"
        >
          {busy ? "Sending…" : "Send invoice"}
        </Button>
      ) : null}
      {invoice.status === "open" ? (
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              await remind({ id: invoice._id });
              return `Reminder queued for ${invoice.billToEmail}`;
            })
          }
          size="xs"
          type="button"
          variant="secondary"
        >
          Send reminder
        </Button>
      ) : null}
      {closed && !invoice.hostedUrl ? null : (
        <RowMenu label={`More actions for ${invoice.number}`}>
          {invoice.hostedUrl ? (
            <MenuItem
              external
              href={invoice.hostedUrl}
              icon={IconSquareArrowTopRight}
            >
              Open hosted invoice
            </MenuItem>
          ) : null}
          {closed ? null : (
            <>
              <MenuItem
                icon={IconBanknote1}
                onSelect={() => setDialog("record")}
              >
                Record payment
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                danger
                icon={IconCircleBanSign}
                onSelect={() => setDialog("void")}
              >
                Void invoice
              </MenuItem>
            </>
          )}
        </RowMenu>
      )}
      <ConfirmDialog
        busy={busy}
        confirmLabel="Record payment"
        description={`Marks ${invoice.number} paid for ${formatMoney(invoice.amount + (invoice.tax ?? 0))}, settles the order, and releases materials. The hosted Stripe invoice is closed so it cannot be paid twice.`}
        onClose={() => setDialog(null)}
        onConfirm={() =>
          run(async () => {
            await record({ id: invoice._id, reason });
            return `Payment recorded for ${invoice.number}; materials are being delivered.`;
          })
        }
        open={dialog === "record"}
        title="Record offline payment"
      >
        <Field label="How was it paid?" required>
          {(p) => (
            <TextInput
              {...p}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Check #1042, ACH, purchase card…"
              value={reason}
            />
          )}
        </Field>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy}
        confirmLabel="Void invoice"
        danger
        description={
          row.order?.releasedBeforePayment
            ? "Voiding cancels this invoice and its payment link. The enrollment stays awaiting payment so you can invoice again or record a payment."
            : "Voiding cancels this invoice and its payment link. The enrollment stays awaiting payment so you can invoice again or send a card payment link."
        }
        onClose={() => setDialog(null)}
        onConfirm={() =>
          run(async () => {
            await voidInvoice({ id: invoice._id, reason });
            return `Invoice ${invoice.number} voided.`;
          })
        }
        open={dialog === "void"}
        title={`Void ${invoice.number}?`}
      >
        {row.order?.releasedBeforePayment && row.order.status === "unpaid" ? (
          <Notice className="mb-3" tone="warning">
            Attendee access on this order was released before payment. Voiding
            leaves their access, materials, and keycodes in place with nothing
            left to collect. The order is flagged for follow-up in the attention
            queue.
          </Notice>
        ) : null}
        <Field label="Reason" required>
          {(p) => (
            <TextInput
              {...p}
              onChange={(e) => setReason(e.target.value)}
              value={reason}
            />
          )}
        </Field>
        <ResultNotice className="mt-3" message={dialogError} tone="danger" />
      </ConfirmDialog>
    </div>
  );
}

function createLabel(busy: boolean, sendNow: boolean) {
  if (busy) {
    return "Working…";
  }
  return sendNow ? "Create and send" : "Create draft";
}

export function CreateInvoiceModal({
  open,
  onClose,
  orderId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  orderId?: Id<"registrationOrders">;
  onCreated?: (id: Id<"registrationInvoices">) => void;
}) {
  const unpaid = usePaginatedQuery(
    api.registrationOperations.orders,
    { unpaid: true },
    { initialNumItems: 50 }
  );
  const organizations = useOrganizations();
  const create = useMutation(api.registrationGroups.createInvoice);
  const completeOrganization = useMutation(
    api.registrationGroups.completeOrganizationBilling
  );
  const issue = useAction(api.registrationInvoiceActions.issue);
  const [selected, setSelected] = useState<Id<"registrationOrders"> | "">(
    orderId ?? ""
  );
  const [chosenOrganizationId, setOrganizationId] = useState<
    Id<"registrationOrganizations"> | ""
  >();
  const [draft, setDraft] = useState<InvoiceDraft>(emptyInvoiceDraft);
  const [saveBillingTo, setSaveBillingTo] = useState("");
  const [sendNow, setSendNow] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<Id<"registrationInvoices">>();
  const formId = useId();
  const order = useQuery(
    api.registrationOperations.order,
    selected ? { orderId: selected } : "skip"
  );
  const organizationId = chosenOrganizationId ?? order?.organizationId ?? "";
  const organization = organizations?.find((o) => o._id === organizationId);
  usePrefill(
    {
      ...(order
        ? { billToName: order.purchaserName, billToEmail: order.purchaser }
        : {}),
      ...invoicePrefill(organization),
    },
    setDraft,
    emptyInvoiceDraft
  );
  const missing = missingOrganizationBilling(organization, draft);
  const saveToOrganization =
    organizationId !== "" && saveBillingTo === organizationId;
  return (
    <Modal
      description="Invoices are only for enrollments awaiting payment. Totals come from the order and cannot be edited here."
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Cancel
          </Button>
          {createdId ? (
            <Button onClick={onClose} size="sm" type="button">
              Done
            </Button>
          ) : (
            <Button disabled={busy} form={formId} size="sm" type="submit">
              {createLabel(busy, sendNow)}
            </Button>
          )}
        </>
      }
      onClose={onClose}
      open={open}
      size="lg"
      title="Create invoice"
    >
      <form
        className="space-y-5"
        id={formId}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!order) {
            setMessage("Choose an unpaid enrollment to invoice.");
            return;
          }
          if (createdId) {
            return;
          }
          setBusy(true);
          setMessage("");
          try {
            const id = await create({
              orderId: order._id,
              ...draft,
              organizationId: organizationId || undefined,
            });
            setCreatedId(id);
            if (organization && saveToOrganization && missing.labels.length) {
              await completeOrganization({
                id: organization._id,
                ...missing.patch,
              });
            }
            let text = "Invoice created as a draft.";
            if (sendNow) {
              const url = await issue({ id });
              text = `Invoice sent to ${draft.billToEmail}. Pay link: ${url}`;
            }
            onCreated?.(id);
            setMessage(text);
          } catch (error) {
            setMessage(errorText(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field
          hint="Only orders awaiting payment can be invoiced."
          label="Order"
          required
        >
          {(p) => (
            <Select
              {...p}
              onChange={(e) => {
                setOrganizationId(undefined);
                setSelected(e.target.value as Id<"registrationOrders"> | "");
              }}
              value={selected}
            >
              <option value="">Choose an unpaid enrollment…</option>
              {(order && !unpaid.results.some((o) => o._id === order._id)
                ? [order, ...unpaid.results]
                : unpaid.results
              ).map((o) => (
                <option key={o._id} value={o._id}>
                  {o.title} · {o.purchaserName} ·{" "}
                  {pluralize(o.seats.length, "seat")} · {formatMoney(o.total)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {unpaid.status === "CanLoadMore" || unpaid.status === "LoadingMore" ? (
          <Button
            disabled={unpaid.status === "LoadingMore"}
            onClick={() => unpaid.loadMore(50)}
            type="button"
            variant="secondary"
          >
            {unpaid.status === "LoadingMore"
              ? "Loading…"
              : "Load more unpaid orders"}
          </Button>
        ) : null}
        {order ? (
          <Notice tone="info">
            Invoicing <strong>{formatMoney(order.total)}</strong> for{" "}
            {pluralize(order.seats.length, "attendee")} in {order.title}.
          </Notice>
        ) : null}
        <Field label="Organization">
          {(p) => (
            <Select
              {...p}
              onChange={(e) =>
                setOrganizationId(
                  e.target.value as Id<"registrationOrganizations"> | ""
                )
              }
              value={organizationId}
            >
              <option value="">No organization</option>
              {organizations
                ?.filter((o) => !o.archived)
                .map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <InvoiceFields onChange={setDraft} value={draft} />
        {organization ? (
          <SaveToOrganization
            checked={saveToOrganization}
            missing={missing.labels}
            onChange={(on) => setSaveBillingTo(on ? organizationId : "")}
            organizationName={organization.name}
          />
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <input
            checked={sendNow}
            className="h-4 w-4 accent-primary"
            onChange={(e) => setSendNow(e.target.checked)}
            type="checkbox"
          />
          Send the invoice email now with a hosted pay link
        </label>
        <ResultNotice message={message} />
      </form>
    </Modal>
  );
}

function InvoiceRowView({
  row,
  onMessage,
}: {
  row: InvoiceRow;
  onMessage: (text: string) => void;
}) {
  return (
    <TR key={row.invoice._id}>
      <TD>
        <div className="flex items-center gap-1 whitespace-nowrap font-medium font-mono text-slate-900 text-xs">
          {row.invoice.number}
          <CopyButton
            compact
            label={`Copy invoice number ${row.invoice.number}`}
            value={row.invoice.number}
          />
        </div>
        <div className="whitespace-nowrap text-slate-500 text-xs">
          Created {formatDateTime(row.invoice._creationTime)}
          {row.invoice.poNumber ? ` · PO ${row.invoice.poNumber}` : ""}
        </div>
      </TD>
      <TD>
        <div className="text-slate-900">{row.invoice.billToName}</div>
        <div className="text-slate-500 text-xs">{row.invoice.billToEmail}</div>
      </TD>
      <TD>
        {row.order ? (
          <>
            <Link
              className="text-slate-900 hover:text-primary"
              href={`/admin/registrations?order=${row.order._id}`}
            >
              {row.order.title}
            </Link>
            <div className="text-slate-500 text-xs">
              {pluralize(row.order.seats.length, "attendee")} ·{" "}
              <StatusBadge status={row.order.status} />
            </div>
          </>
        ) : (
          <span className="text-slate-400">Order removed</span>
        )}
      </TD>
      <TD className="text-right">
        <Money cents={row.invoice.amount + (row.invoice.tax ?? 0)} />
        {row.invoice.tax ? (
          <div className="text-slate-500 text-xs">
            incl. <Money cents={row.invoice.tax} /> tax
          </div>
        ) : null}
      </TD>
      <TD className="whitespace-nowrap">
        <div className="text-slate-900">{formatDate(row.invoice.dueAt)}</div>
        <div className="mt-0.5">{dueBadge(row.invoice)}</div>
      </TD>
      <TD>
        <StatusBadge status={row.invoice.status} />
        {row.invoice.method ? (
          <div className="mt-0.5 text-slate-500 text-xs capitalize">
            {row.invoice.method === "stripe" ? "Paid online" : "Paid offline"}
          </div>
        ) : null}
        {row.invoice.error ? (
          <div
            className="mt-0.5 max-w-48 truncate text-rose-700 text-xs"
            title={row.invoice.error}
          >
            {row.invoice.error}
          </div>
        ) : null}
      </TD>
      <TD>
        <InvoiceActions onMessage={onMessage} row={row} />
      </TD>
    </TR>
  );
}

export function InvoicesPanel({
  focusOrder,
}: {
  focusOrder?: Id<"registrationOrders">;
}) {
  const [status, setStatus] = useState<InvoiceStatus | "">("");
  const invoicePage = usePaginatedQuery(
    api.registrationGroups.invoices,
    status ? { status } : {},
    { initialNumItems: 50 }
  );
  const rows =
    invoicePage.status === "LoadingFirstPage" ? undefined : invoicePage.results;
  const [creating, setCreating] = useState(Boolean(focusOrder));
  const [message, setMessage] = useState("");
  const open = rows?.filter((r) => r.invoice.status === "open") ?? [];
  const outstanding = open.reduce(
    (sum, r) => sum + r.invoice.amount + (r.invoice.tax ?? 0),
    0
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Select
            aria-label="Filter invoices by status"
            className="w-44"
            onChange={(e) => setStatus(e.target.value as InvoiceStatus | "")}
            value={status}
          >
            <option value="">All invoices</option>
            <option value="draft">Draft</option>
            <option value="open">Open</option>
            <option value="paid">Paid</option>
            <option value="void">Voided</option>
          </Select>
          {rows ? (
            <p className="text-slate-500 text-sm">
              {pluralize(open.length, "open invoice")} ·{" "}
              <Money cents={outstanding} /> outstanding among the invoices shown
            </p>
          ) : null}
        </div>
        <Button onClick={() => setCreating(true)} size="sm" type="button">
          <IconFileText aria-hidden="true" className="h-4 w-4" />
          Create invoice
        </Button>
      </div>
      <ResultNotice message={message} />
      <ListState
        empty={rows?.length === 0}
        emptyState={
          <EmptyState
            action={
              <Button onClick={() => setCreating(true)} size="sm" type="button">
                Create invoice
              </Button>
            }
            description="Create an unpaid group enrollment, then invoice it with net terms and a hosted pay link."
            icon={<IconFileText aria-hidden="true" className="h-8 w-8" />}
            title="No invoices yet"
          />
        }
        loading={rows === undefined}
        skeletonClassName="h-48"
      >
        <Table>
          <THead>
            <TR>
              <TH>Invoice</TH>
              <TH>Bill to</TH>
              <TH>Order</TH>
              <TH className="text-right">Amount</TH>
              <TH>Due</TH>
              <TH>Status</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {(rows ?? []).map((row) => (
              <InvoiceRowView
                key={row.invoice._id}
                onMessage={setMessage}
                row={row}
              />
            ))}
          </TBody>
        </Table>
      </ListState>
      {invoicePage.status === "CanLoadMore" ||
      invoicePage.status === "LoadingMore" ? (
        <Button
          disabled={invoicePage.status === "LoadingMore"}
          onClick={() => invoicePage.loadMore(50)}
          type="button"
          variant="secondary"
        >
          {invoicePage.status === "LoadingMore"
            ? "Loading…"
            : "Load more invoices"}
        </Button>
      ) : null}
      {creating ? (
        <CreateInvoiceModal
          onClose={() => setCreating(false)}
          open={creating}
          orderId={focusOrder}
        />
      ) : null}
    </div>
  );
}
