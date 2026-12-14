"use client";
import {
  IconEmail1,
  IconUserDuo,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useEffect, useId, useState } from "react";
import { errorText } from "@/components/registration/errors";
import {
  formatDateTime,
  formatRelative,
  pluralize,
} from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Modal } from "@/components/ui/dialog";
import { Field, Select, TextArea } from "@/components/ui/field";
import {
  DescriptionList,
  EmptyState,
  ListState,
  Notice,
  ResultNotice,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  INTEREST_STATUSES,
  type InterestStatus,
  timeframeLabel,
} from "@/shared/registration/class-interest";

type Interest = Doc<"registrationClassInterest">;
const STATUS_LABELS: Record<InterestStatus, string> = {
  new: "New",
  contacted: "Contacted",
  scheduled: "Scheduled",
  closed: "Closed",
};

function useInterest(status?: InterestStatus) {
  const {
    results,
    status: pageStatus,
    loadMore,
  } = usePaginatedQuery(
    api.registrationClassInterest.list,
    status ? { status } : {},
    { initialNumItems: 50 }
  );
  useEffect(() => {
    if (pageStatus === "CanLoadMore") {
      loadMore(50);
    }
  }, [pageStatus, loadMore]);
  return pageStatus === "Exhausted" ? results : undefined;
}

/** Open requests across courses, for the Groups tab badge. */
export function useOpenInterestCount() {
  const summary = useQuery(api.registrationClassInterest.summary);
  return summary?.reduce((sum, c) => sum + c.new, 0);
}

function InterestModal({
  row,
  onClose,
}: {
  row: Interest;
  onClose: () => void;
}) {
  const update = useMutation(api.registrationClassInterest.update);
  const [status, setStatus] = useState<InterestStatus>(row.status);
  const [notes, setNotes] = useState(row.internalNotes);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const formId = useId();
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      await update({ id: row._id, status, internalNotes: notes });
      setMessage("Request updated");
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      description={`${row.courseTitle} · received ${formatDateTime(row._creationTime)}`}
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Close
          </Button>
          <Button disabled={busy} form={formId} size="sm" type="submit">
            {busy ? "Saving…" : "Save"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={row.name}
    >
      <form
        className="space-y-5"
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <DescriptionList
          items={[
            {
              label: "Contact",
              value: (
                <>
                  <a
                    className="text-primary hover:underline"
                    href={`mailto:${row.email}`}
                  >
                    {row.email}
                  </a>
                  {row.phone ? ` · ${row.phone}` : ""}
                </>
              ),
            },
            { label: "Course", value: row.courseTitle },
            {
              label: "People",
              value: pluralize(row.headcount, "person", "people"),
            },
            { label: "Timeframe", value: timeframeLabel(row.timeframe) },
            { label: "Location", value: row.location || "Not specified" },
            {
              label: "Emailed about",
              value: row.notifiedSessions.length
                ? pluralize(row.notifiedSessions.length, "class", "classes")
                : "No classes yet",
            },
          ]}
        />
        {row.courseId ? null : (
          <Notice tone="info">
            No published course matched this page when the request came in. It
            counts toward the next public class of a matching course.
          </Notice>
        )}
        {row.notes ? (
          <div className="rounded-lg bg-slate-50 p-3 text-slate-700 text-sm">
            <p className="font-medium text-slate-500 text-xs uppercase tracking-wide">
              Their notes
            </p>
            <p className="mt-1 whitespace-pre-wrap">{row.notes}</p>
          </div>
        ) : null}
        <Field label="Status">
          {(p) => (
            <Select
              {...p}
              className="sm:w-56"
              onChange={(e) => setStatus(e.target.value as InterestStatus)}
              value={status}
            >
              {INTEREST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field hint="Visible to staff only." label="Internal notes">
          {(p) => (
            <TextArea
              {...p}
              onChange={(e) => setNotes(e.target.value)}
              value={notes}
            />
          )}
        </Field>
        <ResultNotice message={message} />
      </form>
    </Modal>
  );
}

function CourseCounts({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (subject: string) => void;
}) {
  const summary = useQuery(api.registrationClassInterest.summary);
  if (!summary?.length) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>By course</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <THead>
            <TR>
              <TH>Course</TH>
              <TH className="text-right">New</TH>
              <TH className="text-right">Contacted</TH>
              <TH className="text-right">Scheduled</TH>
              <TH className="text-right">Closed</TH>
              <TH className="text-right">Seats wanted</TH>
            </TR>
          </THead>
          <TBody>
            {summary.map((c) => (
              <TR key={c.subject}>
                <TD>
                  <button
                    aria-pressed={selected === c.subject}
                    className="text-left font-medium text-slate-900 underline-offset-2 hover:text-primary hover:underline aria-pressed:text-primary"
                    onClick={() =>
                      onSelect(selected === c.subject ? "" : c.subject)
                    }
                    type="button"
                  >
                    {c.courseTitle}
                  </button>
                  {c.courseId ? null : (
                    <div className="text-slate-500 text-xs">
                      No matching course published
                    </div>
                  )}
                </TD>
                <TD className="text-right tabular-nums">{c.new}</TD>
                <TD className="text-right tabular-nums">{c.contacted}</TD>
                <TD className="text-right tabular-nums">{c.scheduled}</TD>
                <TD className="text-right tabular-nums">{c.closed}</TD>
                <TD className="text-right tabular-nums">{c.people}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** People who asked for a course with no dates, next to group requests. */
export function ClassInterestPanel() {
  const [status, setStatus] = useState<InterestStatus | "">("");
  const [subject, setSubject] = useState("");
  const rows = useInterest(status || undefined);
  const visible = rows?.filter((r) => !subject || r.subject === subject);
  const [openId, setOpenId] = useState<Id<"registrationClassInterest">>();
  const open = rows?.find((r) => r._id === openId);
  return (
    <div className="space-y-4">
      <CourseCounts onSelect={setSubject} selected={subject} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Filter class requests by status"
            className="w-44"
            onChange={(e) => setStatus(e.target.value as InterestStatus | "")}
            value={status}
          >
            <option value="">All statuses</option>
            {INTEREST_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
          {subject ? (
            <Button
              onClick={() => setSubject("")}
              size="sm"
              type="button"
              variant="ghost"
            >
              Show every course
            </Button>
          ) : null}
        </div>
        <p className="text-slate-500 text-sm">
          Requests come from course pages with no scheduled dates.
        </p>
      </div>
      <ListState
        empty={visible?.length === 0}
        emptyState={
          <EmptyState
            description="When someone asks for a course that has no dates, they show up here with their contact details."
            icon={<IconUserDuo aria-hidden="true" className="h-8 w-8" />}
            title="No class requests"
          />
        }
        loading={visible === undefined}
        skeletonClassName="h-48"
      >
        <Table>
          <THead>
            <TR>
              <TH>Received</TH>
              <TH>Person</TH>
              <TH>Course</TH>
              <TH className="text-right">People</TH>
              <TH>When / where</TH>
              <TH>Status</TH>
              <TH className="text-right">
                <span className="sr-only">Actions</span>
              </TH>
            </TR>
          </THead>
          <TBody>
            {(visible ?? []).map((r) => (
              <TR key={r._id}>
                <TD className="whitespace-nowrap">
                  <div className="text-slate-900">
                    {formatRelative(r._creationTime)}
                  </div>
                  <div className="text-slate-500 text-xs">
                    {formatDateTime(r._creationTime)}
                  </div>
                </TD>
                <TD>
                  <div className="font-medium text-slate-900">{r.name}</div>
                  <div className="text-slate-500 text-xs">
                    {[r.email, r.phone].filter(Boolean).join(" · ")}
                  </div>
                </TD>
                <TD className="max-w-56 truncate" title={r.courseTitle}>
                  {r.courseTitle}
                </TD>
                <TD className="text-right tabular-nums">{r.headcount}</TD>
                <TD className="max-w-56">
                  <div className="truncate text-slate-900">
                    {timeframeLabel(r.timeframe)}
                  </div>
                  <div className="truncate text-slate-500 text-xs">
                    {r.location}
                  </div>
                </TD>
                <TD>
                  <StatusBadge status={r.status} />
                </TD>
                <TD className="text-right">
                  <Button
                    aria-label={`Open request from ${r.name}`}
                    onClick={() => setOpenId(r._id)}
                    size="xs"
                    type="button"
                    variant="secondary"
                  >
                    Open
                  </Button>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </ListState>
      {open ? (
        <InterestModal
          key={open._id}
          onClose={() => setOpenId(undefined)}
          row={open}
        />
      ) : null}
    </div>
  );
}

function usePromptAction(sessionId: Id<"registrationSessions">) {
  const notify = useMutation(api.registrationClassInterest.notifyInterested);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState("");
  async function send() {
    setBusy(true);
    setError("");
    try {
      setSent(await notify({ sessionId }));
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }
  return { busy, sent, error, send };
}

function promptCopy(count: number, courseTitle: string) {
  return {
    question: `${pluralize(count, "person", "people")} asked for this class. Email them?`,
    detail: `Each gets one “A ${courseTitle} class is now open” email with the registration link, and their request is marked contacted. Nothing is sent until you click.`,
  };
}

/**
 * Offers to tell everyone who asked for this course that the session is
 * open. Shown once a session is published publicly; sends only on click.
 */
export function ClassInterestPrompt({
  sessionId,
}: {
  sessionId: Id<"registrationSessions">;
}) {
  const prompt = useQuery(api.registrationClassInterest.sessionPrompt, {
    sessionId,
  });
  const { busy, sent, error, send } = usePromptAction(sessionId);
  const [dismissed, setDismissed] = useState(false);
  if (sent !== null) {
    return (
      <Notice tone="success">
        Emailed {pluralize(sent, "person", "people")} that this class is open.
      </Notice>
    );
  }
  if (!prompt?.count || dismissed) {
    return null;
  }
  const copy = promptCopy(prompt.count, prompt.courseTitle);
  return (
    <Notice tone="attention">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="font-semibold">{copy.question}</p>
          <p>{copy.detail}</p>
          {error ? <p className="text-rose-700">{error}</p> : null}
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            onClick={() => setDismissed(true)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Not now
          </Button>
          <Button disabled={busy} onClick={send} size="sm" type="button">
            <IconEmail1 aria-hidden="true" className="h-4 w-4" />
            {busy
              ? "Sending…"
              : `Email ${pluralize(prompt.count, "person", "people")}`}
          </Button>
        </div>
      </div>
    </Notice>
  );
}

/** The same offer as a dialog, right after staff publish from the list. */
export function ClassInterestDialog({
  sessionId,
  onClose,
}: {
  sessionId: Id<"registrationSessions">;
  onClose: () => void;
}) {
  const prompt = useQuery(api.registrationClassInterest.sessionPrompt, {
    sessionId,
  });
  const { busy, sent, error, send } = usePromptAction(sessionId);
  if (!(prompt?.count || sent !== null)) {
    return null;
  }
  const copy = promptCopy(prompt?.count ?? 0, prompt?.courseTitle ?? "");
  return (
    <Modal
      footer={
        sent === null ? (
          <>
            <Button
              onClick={onClose}
              size="sm"
              type="button"
              variant="secondary"
            >
              Not now
            </Button>
            <Button disabled={busy} onClick={send} size="sm" type="button">
              <IconEmail1 aria-hidden="true" className="h-4 w-4" />
              {busy
                ? "Sending…"
                : `Email ${pluralize(prompt?.count ?? 0, "person", "people")}`}
            </Button>
          </>
        ) : (
          <Button onClick={onClose} size="sm" type="button">
            Done
          </Button>
        )
      }
      onClose={onClose}
      open
      size="sm"
      title={sent === null ? copy.question : "Emails queued"}
    >
      {sent === null ? (
        <div className="space-y-3 text-slate-700 text-sm">
          <p>{copy.detail}</p>
          <p className="text-slate-500">
            They asked for {pluralize(prompt?.people ?? 0, "seat")} in total.
          </p>
          <ResultNotice message={error} />
        </div>
      ) : (
        <p className="text-slate-700 text-sm">
          Emailed {pluralize(sent, "person", "people")} that this class is open.
          Their requests are now marked contacted.
        </p>
      )}
    </Modal>
  );
}
