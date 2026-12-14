"use client";
import {
  IconArrowDown,
  IconArrowUp,
  IconArrowWallUp,
  IconSend,
  IconTrashCan,
  IconUserDuo,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { errorText } from "@/components/registration/errors";
import {
  formatDateTime,
  pluralize,
  shortZone,
} from "@/components/registration/format";
import { PhoneContact } from "@/components/registration/phone-contact";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { MenuItem, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  Notice,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";

type Waitlist = FunctionReturnType<typeof api.registrationWaitlist.list>;
type Entry = Waitlist["entries"][number];
type Pending = { kind: "offer" | "remove"; entry: Entry };

function offerWindow(minutes: number) {
  return minutes % 60 === 0
    ? pluralize(minutes / 60, "hour")
    : pluralize(minutes, "minute");
}

function stamp(ms: number, zone: string) {
  return `${formatDateTime(ms, zone)} ${shortZone(zone, ms)}`;
}

function EntryActions({
  entry,
  busy,
  last,
  onReorder,
  onPending,
}: {
  entry: Entry;
  busy: boolean;
  last: number;
  onReorder: (entry: Entry, to: "up" | "down" | "top") => void;
  onPending: (pending: Pending) => void;
}) {
  const waiting = entry.state === "waiting";
  return (
    <div className="flex items-center justify-end gap-1">
      {waiting ? (
        <>
          <Button
            aria-label={`Move ${entry.name} up`}
            disabled={busy || entry.rank === 1}
            onClick={() => onReorder(entry, "up")}
            size="xs"
            title="Move up"
            variant="ghost"
          >
            <IconArrowUp aria-hidden="true" className="h-4 w-4" />
          </Button>
          <Button
            aria-label={`Move ${entry.name} down`}
            disabled={busy || entry.rank === last}
            onClick={() => onReorder(entry, "down")}
            size="xs"
            title="Move down"
            variant="ghost"
          >
            <IconArrowDown aria-hidden="true" className="h-4 w-4" />
          </Button>
        </>
      ) : null}
      <RowMenu label={`More actions for ${entry.name}`}>
        {waiting ? (
          <MenuItem
            disabled={busy || entry.rank === 1}
            icon={IconArrowWallUp}
            onSelect={() => onReorder(entry, "top")}
          >
            Move to top
          </MenuItem>
        ) : null}
        {waiting || entry.state === "expired" ? (
          <MenuItem
            icon={IconSend}
            onSelect={() => onPending({ kind: "offer", entry })}
          >
            {waiting ? "Offer a seat now" : "Offer the seat again"}
          </MenuItem>
        ) : null}
        <MenuItem
          danger
          icon={IconTrashCan}
          onSelect={() => onPending({ kind: "remove", entry })}
        >
          Remove from waitlist
        </MenuItem>
      </RowMenu>
    </div>
  );
}

/** Waiting and offered entries: the people the waitlist still serves. */
export function activeWaitlistCount(waitlist: Waitlist | undefined) {
  return waitlist?.entries.filter(
    (entry) => entry.state === "waiting" || entry.state === "offered"
  ).length;
}

/** A session's waitlist: offers out, the queue in offer order, and past entries. */
export function SessionWaitlist({
  session,
  waitlist,
}: {
  session: Doc<"registrationSessions">;
  waitlist: Waitlist | undefined;
}) {
  const move = useMutation(api.registrationWaitlist.move);
  const offer = useMutation(api.registrationWaitlist.offer);
  const remove = useMutation(api.registrationWaitlist.remove);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"success" | "danger">("success");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const zone = session.timeZone;
  const open = Math.max(0, session.capacity - session.reserved);

  if (waitlist === undefined) {
    return <Skeleton className="h-40" />;
  }
  const { canManage, entries } = waitlist;
  const queued = entries.filter((e) => e.state === "waiting").length;
  const offered = entries.filter((e) => e.state === "offered").length;

  async function reorder(entry: Entry, to: "up" | "down" | "top") {
    setBusy(true);
    setMessage("");
    try {
      const { rank } = await move({ entryId: entry._id, to });
      setTone("success");
      setMessage(`${entry.name} is now #${rank} in the queue.`);
    } catch (error) {
      setTone("danger");
      setMessage(errorText(error, "The waitlist couldn’t be reordered."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
          <p className="text-slate-700 text-sm">
            <span className="font-semibold text-slate-900">
              {pluralize(queued, "person", "people")} waiting
            </span>
            {" · "}
            {pluralize(offered, "open offer")}
            {" · "}
            {pluralize(open, "seat")} unreserved
          </p>
          <p className="text-slate-600 text-sm">
            Seats are offered in queue order and held for{" "}
            {offerWindow(session.offerMinutes)}.
          </p>
        </CardContent>
      </Card>
      {canManage ? null : (
        <Notice tone="info">
          You can view this waitlist. Only administrators can reorder it or
          offer seats.
        </Notice>
      )}
      <ResultNotice message={message} tone={tone} />
      {entries.length === 0 ? (
        <EmptyState
          description="When the session is full, people can join the waitlist from the class page."
          icon={<IconUserDuo aria-hidden="true" className="h-6 w-6" />}
          title="No one is on the waitlist"
        />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH className="w-12">#</TH>
              <TH>Person</TH>
              <TH>State</TH>
              <TH>Joined</TH>
              <TH>Offer expires</TH>
              {canManage ? (
                <TH className="text-right">
                  <span className="sr-only">Actions</span>
                </TH>
              ) : null}
            </tr>
          </THead>
          <TBody>
            {entries.map((entry) => (
              <TR key={entry._id}>
                <TD className="text-slate-500 tabular-nums">
                  {entry.rank ?? "–"}
                </TD>
                <TD>
                  <div className="font-medium text-slate-900">{entry.name}</div>
                  <div className="text-slate-600 text-xs">{entry.email}</div>
                  <PhoneContact
                    className="mt-0.5"
                    name={entry.name}
                    phone={entry.phone}
                  />
                </TD>
                <TD>
                  <StatusBadge status={entry.state} />
                </TD>
                <TD className="whitespace-nowrap">
                  {stamp(entry._creationTime, zone)}
                </TD>
                <TD className="whitespace-nowrap">
                  {entry.expires ? stamp(entry.expires, zone) : "–"}
                </TD>
                {canManage ? (
                  <TD className="whitespace-nowrap text-right">
                    <EntryActions
                      busy={busy}
                      entry={entry}
                      last={queued}
                      onPending={setPending}
                      onReorder={reorder}
                    />
                  </TD>
                ) : null}
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <ConfirmDialog
        confirmLabel={
          pending?.kind === "offer" ? "Offer seat" : "Remove from waitlist"
        }
        danger={pending?.kind === "remove"}
        description={
          pending?.kind === "offer"
            ? `${pending.entry.name} gets an email with a registration link. The seat is held for ${offerWindow(session.offerMinutes)}, or until registration closes if that’s sooner.`
            : "They won’t be offered a seat. If they hold an offer now, the seat goes to the next person in the queue."
        }
        onClose={() => setPending(null)}
        onConfirm={async () => {
          if (!pending) {
            return;
          }
          if (pending.kind === "offer") {
            const { expires } = await offer({ entryId: pending.entry._id });
            setMessage(
              `Seat offered to ${pending.entry.name} until ${stamp(expires, zone)}.`
            );
          } else {
            await remove({ entryId: pending.entry._id });
            setMessage(`Removed ${pending.entry.name} from the waitlist.`);
          }
          setTone("success");
          setPending(null);
        }}
        open={pending !== null}
        title={
          pending?.kind === "offer"
            ? `Offer a seat to ${pending.entry.name}?`
            : `Remove ${pending?.entry.name ?? "this person"}?`
        }
      >
        {pending?.kind === "offer" && open === 0 ? (
          <Notice tone="warning">
            Every seat is registered or held right now, so this offer will be
            refused until a seat opens.
          </Notice>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

/** The waitlist on an instructor's roster page: read-only unless they're an administrator. */
export function RosterWaitlist({
  sessionId,
}: {
  sessionId: Id<"registrationSessions">;
}) {
  const session = useQuery(api.registrationOperations.sessionForStaff, {
    sessionId,
  });
  const waitlist = useQuery(api.registrationWaitlist.list, { sessionId });
  if (!session) {
    return <Skeleton className="h-40" />;
  }
  return <SessionWaitlist session={session} waitlist={waitlist} />;
}
