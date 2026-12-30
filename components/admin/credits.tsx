"use client";
import {
  IconCircleBanSign,
  IconPencil,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { type FormEvent, useId, useRef, useState } from "react";
import { ExpirationField } from "@/components/registration/credit-fields";
import { errorText } from "@/components/registration/errors";
import { formatDateTime } from "@/components/registration/format";
import { ReasonDialog } from "@/components/registration/reason-dialog";
import { Button } from "@/components/ui/Button";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Modal } from "@/components/ui/dialog";
import {
  Field,
  Money,
  MoneyInput,
  Select,
  TextArea,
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
import {
  type CreditEntryKind,
  defaultExpiryDate,
  formatExpiry,
  pacificDate,
  startingExpiry,
} from "@/shared/registration/credit";
import { formatMoney } from "@/shared/registration/domain";

type Credit = FunctionReturnType<
  typeof api.registrationCredits.list
>["page"][number];
type Entry = FunctionReturnType<
  typeof api.registrationCredits.ledger
>["page"][number];

const SOURCES: Record<Credit["source"], string> = {
  refund: "Refund",
  goodwill: "Goodwill",
  other: "Other",
};

function status(credit: Credit): { label: string; tone: BadgeTone } {
  if (credit.state === "voided") {
    return { label: "Voided", tone: "neutral" };
  }
  if (
    credit.state === "expired" ||
    (credit.expires !== undefined && credit.expires <= Date.now())
  ) {
    return { label: "Expired", tone: "danger" };
  }
  if (credit.available > 0) {
    return { label: "Active", tone: "success" };
  }
  return credit.held > 0
    ? { label: "In checkout", tone: "info" }
    : { label: "Used", tone: "neutral" };
}

const KIND_LABELS: Record<CreditEntryKind, string> = {
  issued: "Issued",
  held: "Held for a checkout",
  released: "Returned from a checkout",
  used: "Spent",
  adjusted: "Adjusted",
  voided: "Voided",
  expired: "Expired",
  reinstated: "Brought back",
};
const TAKES_AWAY = new Set<CreditEntryKind>([
  "held",
  "used",
  "voided",
  "expired",
]);

function signed(entry: Entry) {
  const down = TAKES_AWAY.has(entry.kind) || entry.cents < 0;
  return `${down ? "−" : "+"}${formatMoney(Math.abs(entry.cents))}`;
}

function IssueDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const issue = useMutation(api.registrationCredits.issue);
  const formId = useId();
  const key = useRef(crypto.randomUUID());
  const [email, setEmail] = useState("");
  const [amount, setAmount] = useState(0);
  const [source, setSource] = useState<Credit["source"]>("goodwill");
  /** Undefined until staff touch it, so the type decides until then. */
  const [pickedExpiry, setPickedExpiry] = useState<string | null>();
  const expires =
    pickedExpiry === undefined ? startingExpiry(source) : pickedExpiry;
  const [reason, setReason] = useState("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { code } = await issue({
        requestKey: key.current,
        email,
        cents: amount,
        expires,
        source,
        reason,
        notify,
      });
      onDone(
        `${formatMoney(amount)} credit issued to ${email.trim()} (${code}).`
      );
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }
  return (
    <Modal
      description="They can use it on any class or self-paced course, like a gift card."
      footer={
        <>
          <Button
            disabled={busy}
            onClick={onClose}
            size="sm"
            type="button"
            variant="secondary"
          >
            Cancel
          </Button>
          <Button
            disabled={busy || amount <= 0}
            form={formId}
            size="sm"
            type="submit"
          >
            {busy ? "Issuing…" : "Issue credit"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      title="Issue account credit"
    >
      <form className="space-y-4" id={formId} onSubmit={save}>
        <Field label="Email" required>
          {(props) => (
            <TextInput
              {...props}
              autoComplete="off"
              onChange={(e) => setEmail(e.target.value)}
              required
              type="email"
              value={email}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount" required>
            {(props) => (
              <MoneyInput {...props} onChange={setAmount} value={amount} />
            )}
          </Field>
          <Field label="Type">
            {(props) => (
              <Select
                {...props}
                onChange={(e) => setSource(e.target.value as Credit["source"])}
                value={source}
              >
                <option value="goodwill">{SOURCES.goodwill}</option>
                <option value="refund">{SOURCES.refund}</option>
                <option value="other">{SOURCES.other}</option>
              </Select>
            )}
          </Field>
        </div>
        <ExpirationField onChange={setPickedExpiry} value={expires} />
        <Field hint="Only staff see this." label="Reason" required>
          {(props) => (
            <TextArea
              {...props}
              onChange={(e) => setReason(e.target.value)}
              required
              value={reason}
            />
          )}
        </Field>
        <Toggle
          checked={notify}
          description="Sends the amount, code, and expiration."
          label="Email them"
          onChange={setNotify}
        />
        <ResultNotice message={error} tone="danger" />
      </form>
    </Modal>
  );
}

function AdjustDialog({
  credit,
  onClose,
  onDone,
}: {
  credit: Credit;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const adjust = useMutation(api.registrationCredits.adjust);
  const expired = credit.state === "expired";
  const balance = expired ? credit.lapsed : credit.available;
  const current =
    credit.expires === undefined ? null : pacificDate(credit.expires);
  const [amount, setAmount] = useState(balance);
  const [expires, setExpires] = useState(
    expired ? defaultExpiryDate() : current
  );
  const [notify, setNotify] = useState(true);
  return (
    <ReasonDialog
      confirmLabel="Save changes"
      description={
        expired
          ? `This credit expired with ${formatMoney(credit.lapsed)} left. Saving a new date brings it back.`
          : `${credit.email} has ${formatMoney(credit.available)} to spend.`
      }
      onClose={onClose}
      onConfirm={async (reason) => {
        await adjust({
          id: credit._id,
          available: amount === balance ? undefined : amount,
          expires: expired || expires !== current ? expires : undefined,
          reason,
          notify,
        });
        onDone(`${credit.code} updated.`);
      }}
      open
      title={`Adjust ${credit.code}`}
    >
      <Field label="Balance" required>
        {(props) => (
          <MoneyInput {...props} onChange={setAmount} value={amount} />
        )}
      </Field>
      <ExpirationField onChange={setExpires} value={expires} />
      <Toggle
        checked={notify}
        description="Tells them the new balance and expiration."
        label="Email them"
        onChange={setNotify}
      />
    </ReasonDialog>
  );
}

function VoidDialog({
  credit,
  onClose,
  onDone,
}: {
  credit: Credit;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const voidCredit = useMutation(api.registrationCredits.voidCredit);
  const [notify, setNotify] = useState(true);
  return (
    <ReasonDialog
      cancelLabel="Keep credit"
      confirmLabel="Void credit"
      danger
      description={`Takes away the remaining ${formatMoney(credit.available)} from ${credit.email}. This can’t be undone.${credit.held > 0 ? ` A checkout already holding ${formatMoney(credit.held)} can still finish.` : ""}`}
      onClose={onClose}
      onConfirm={async (reason) => {
        await voidCredit({ id: credit._id, reason, notify });
        onDone(`${credit.code} voided.`);
      }}
      open
      title={`Void ${credit.code}`}
    >
      <Toggle
        checked={notify}
        description="Tells them the code no longer works."
        label="Email them"
        onChange={setNotify}
      />
    </ReasonDialog>
  );
}

function LedgerTable({ entries }: { entries: Entry[] }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>When</TH>
          <TH>What happened</TH>
          <TH className="text-right">Amount</TH>
          <TH className="text-right">Balance</TH>
        </TR>
      </THead>
      <TBody>
        {entries.map((entry) => (
          <TR key={entry._id}>
            <TD className="whitespace-nowrap text-slate-600">
              {formatDateTime(entry.at)}
            </TD>
            <TD>
              <div className="text-slate-900">{KIND_LABELS[entry.kind]}</div>
              <div className="text-slate-500 text-xs">
                {entry.actorName}
                {entry.note ? ` · ${entry.note}` : ""}
              </div>
              {entry.orderId ? (
                <Link
                  className="text-primary text-xs underline-offset-2 hover:underline"
                  href={`/admin/registrations?order=${entry.orderId}`}
                >
                  {entry.orderTitle ?? "View order"}
                </Link>
              ) : null}
            </TD>
            <TD className="text-right tabular-nums">{signed(entry)}</TD>
            <TD className="text-right">
              <Money cents={entry.balance} />
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

function LedgerDialog({
  credit,
  onClose,
}: {
  credit: Credit;
  onClose: () => void;
}) {
  const {
    results,
    status: loading,
    loadMore,
  } = usePaginatedQuery(
    api.registrationCredits.ledger,
    { id: credit._id },
    { initialNumItems: 50 }
  );
  return (
    <Modal
      description={`${credit.email} · issued ${formatMoney(credit.amount)} · ${credit.reason}`}
      onClose={onClose}
      open
      size="lg"
      title={`History of ${credit.code}`}
    >
      {loading === "LoadingFirstPage" ? (
        <Skeleton className="h-40" />
      ) : (
        <LedgerTable entries={results} />
      )}
      {loading === "CanLoadMore" || loading === "LoadingMore" ? (
        <Button
          className="mt-4"
          disabled={loading === "LoadingMore"}
          onClick={() => loadMore(50)}
          size="sm"
          type="button"
          variant="secondary"
        >
          Show older entries
        </Button>
      ) : null}
    </Modal>
  );
}

type Dialog = { kind: "history" | "adjust" | "void"; credit: Credit };

function CreditRow({
  credit,
  onOpen,
}: {
  credit: Credit;
  onOpen: (kind: Dialog["kind"]) => void;
}) {
  const { label, tone } = status(credit);
  const voided = credit.state === "voided";
  return (
    <TR>
      <TD>
        <div className="font-medium text-slate-900">{credit.email}</div>
        <div className="max-w-64 truncate text-slate-500 text-xs">
          {SOURCES[credit.source]} · {credit.reason}
        </div>
      </TD>
      <TD>
        <div className="flex items-center gap-1 whitespace-nowrap font-mono text-slate-900">
          {credit.code}
          <CopyButton
            compact
            label={`Copy code ${credit.code}`}
            value={credit.code}
          />
        </div>
      </TD>
      <TD className="text-right">
        <div className="font-medium text-slate-900">
          <Money cents={credit.available} />
        </div>
        <div className="text-slate-500 text-xs">
          of <Money cents={credit.amount} />
          {credit.held > 0 ? (
            <>
              {" · "}
              <Money cents={credit.held} /> held
            </>
          ) : null}
        </div>
      </TD>
      <TD className="whitespace-nowrap">
        {credit.expires === undefined ? "Never" : formatExpiry(credit.expires)}
      </TD>
      <TD>
        <Badge tone={tone}>{label}</Badge>
      </TD>
      <TD className="text-right">
        <div className="flex items-center justify-end gap-1">
          <Button
            aria-label={`History of ${credit.code}`}
            onClick={() => onOpen("history")}
            size="xs"
            type="button"
            variant="ghost"
          >
            History
          </Button>
          <RowMenu label={`More actions for ${credit.code}`}>
            <MenuItem
              disabled={voided}
              icon={IconPencil}
              onSelect={() => onOpen("adjust")}
            >
              Adjust balance or date
            </MenuItem>
            <MenuItem
              danger
              disabled={voided}
              icon={IconCircleBanSign}
              onSelect={() => onOpen("void")}
            >
              Void credit
            </MenuItem>
          </RowMenu>
        </div>
      </TD>
    </TR>
  );
}

function CreditTable({
  credits,
  loading,
  searching,
  onIssue,
  onOpen,
}: {
  credits: Credit[];
  loading: boolean;
  searching: boolean;
  onIssue: () => void;
  onOpen: (dialog: Dialog) => void;
}) {
  if (loading) {
    return (
      <div className="space-y-2 p-4">
        {["a", "b", "c"].map((key) => (
          <Skeleton className="h-10 w-full" key={key} />
        ))}
      </div>
    );
  }
  if (!credits.length) {
    return (
      <div className="p-5">
        <EmptyState
          action={
            <Button onClick={onIssue} size="sm" type="button">
              Issue credit
            </Button>
          }
          description={
            searching
              ? "Search matches the start of an email address."
              : "Issue credit here, or refund an order as credit from its registration."
          }
          title={searching ? "No credit for that email" : "No credit yet"}
        />
      </div>
    );
  }
  return (
    <Table wrapperClassName="rounded-none border-0">
      <THead>
        <TR>
          <TH>Person</TH>
          <TH>Code</TH>
          <TH className="text-right">Balance</TH>
          <TH>Expires</TH>
          <TH>Status</TH>
          <TH className="text-right">
            <span className="sr-only">Actions</span>
          </TH>
        </TR>
      </THead>
      <TBody>
        {credits.map((credit) => (
          <CreditRow
            credit={credit}
            key={credit._id}
            onOpen={(kind) => onOpen({ kind, credit })}
          />
        ))}
      </TBody>
    </Table>
  );
}

export function CreditAdmin() {
  const [search, setSearch] = useState("");
  const [issuing, setIssuing] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [message, setMessage] = useState("");
  const {
    results,
    status: page,
    loadMore,
  } = usePaginatedQuery(
    api.registrationCredits.list,
    { search: search.trim() || undefined },
    { initialNumItems: 50 }
  );
  const close = () => setDialog(null);
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button onClick={() => setIssuing(true)} size="sm" type="button">
            Issue credit
          </Button>
        }
        description="Money people can spend on any class, from a refund or as a goodwill gesture."
        title="Account credit"
      />
      <ResultNotice message={message} />
      <Field className="max-w-sm" label="Search by email">
        {(props) => (
          <TextInput
            {...props}
            autoComplete="off"
            onChange={(e) => setSearch(e.target.value)}
            type="search"
            value={search}
          />
        )}
      </Field>
      <Card>
        <CardContent className="p-0">
          <CreditTable
            credits={results}
            loading={page === "LoadingFirstPage"}
            onIssue={() => setIssuing(true)}
            onOpen={setDialog}
            searching={Boolean(search.trim())}
          />
        </CardContent>
      </Card>
      {page === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button
            onClick={() => loadMore(50)}
            size="sm"
            type="button"
            variant="secondary"
          >
            Load more
          </Button>
        </div>
      ) : null}
      {issuing ? (
        <IssueDialog onClose={() => setIssuing(false)} onDone={setMessage} />
      ) : null}
      {dialog?.kind === "history" ? (
        <LedgerDialog credit={dialog.credit} onClose={close} />
      ) : null}
      {dialog?.kind === "adjust" ? (
        <AdjustDialog
          credit={dialog.credit}
          onClose={close}
          onDone={setMessage}
        />
      ) : null}
      {dialog?.kind === "void" ? (
        <VoidDialog
          credit={dialog.credit}
          onClose={close}
          onDone={setMessage}
        />
      ) : null}
    </div>
  );
}
