"use client";
import {
  IconArrowInbox,
  IconArrowUpRight,
  IconChevronDownMedium,
  IconChevronTopMedium,
  IconEmail1,
  IconMagnifyingGlass,
  IconMapPin,
  IconSquareArrowTopRight,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import {
  useConvex,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { SessionFiles } from "@/components/admin/session-files";
import { RosterWaitlist } from "@/components/admin/session-waitlist";
import { Button } from "@/components/ui/Button";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Modal } from "@/components/ui/dialog";
import { Field, Select, TextArea, TextInput } from "@/components/ui/field";
import {
  DescriptionList,
  EmptyState,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Meter } from "@/components/ui/stat";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { parsePlace } from "@/shared/registration/catalog";
import { BATCH, csvRows } from "@/shared/registration/domain";
import { AgencyRosterExport } from "./agency-roster-export";
import { useAssignedSessions } from "./catalog";
import { RegistrationEngagement } from "./engagement";
import { errorText } from "./errors";
import {
  formatDateTime,
  formatMeeting,
  formatRelative,
  formatWeekday,
  pluralize,
  shortZone,
} from "./format";
import { HsiRosterExport } from "./hsi-roster-export";
import {
  type OnlineAccess,
  OnlineAccessCell,
  OnlineAccessSummary,
} from "./online-access";
import { OutcomeField } from "./outcome-field";
import { PhoneContact } from "./phone-contact";
import {
  CertificateBadge,
  type StaffCertificate,
  StaffCertificateUpload,
} from "./staff-certificate-upload";
import { WhatToBring } from "./what-to-bring";

type AttendanceStatus = Doc<"registrationAttendance">["status"];
type Seat = Doc<"registrationSeats"> & {
  attendance: Pick<Doc<"registrationAttendance">, "meetingId" | "status">[];
  completion: string;
  certificate?: StaffCertificate;
  billedTo?: string;
  payment?: Doc<"registrationOrders">["status"];
  onlineAccess: OnlineAccess[];
};
const EMAIL_BATCH = 50;
const ATTENDANCE_CHOICES = [
  { status: "present", label: "Present" },
  { status: "absent", label: "Absent" },
  { status: "not-recorded", label: "Clear" },
] as const;
const ROSTER_PAGE_SIZE = 50;
const HSI_SESSION = /\bHSI\b/u;

/* ---------------------------- Session list --------------------------- */

/** Our sessions this instructor is assigned to teach. */
export function AssignedSessions() {
  const sessions = useAssignedSessions();
  return (
    <section aria-labelledby="assigned-heading" className="space-y-4">
      <div>
        <h2
          className="font-semibold text-lg text-slate-900"
          id="assigned-heading"
        >
          Assigned by Taylored Instruction
        </h2>
        <p className="text-slate-600 text-sm">
          Our sessions you are assigned to teach. Open a roster to record
          attendance and outcomes.
        </p>
      </div>
      {sessions === undefined ? (
        <div aria-busy="true" className="space-y-3" role="status">
          <span className="sr-only">Loading sessions…</span>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : null}
      {sessions?.length === 0 ? (
        <EmptyState
          description="When an administrator assigns you to a session it will appear here."
          title="No assigned sessions"
        />
      ) : null}
      {sessions?.length ? (
        <Card>
          <CardContent className="p-0">
            <Table wrapperClassName="rounded-none border-0">
              <THead>
                <TR>
                  <TH>Starts</TH>
                  <TH>Session</TH>
                  <TH>Seats</TH>
                  <TH>Status</TH>
                  <TH className="text-right">Roster</TH>
                </TR>
              </THead>
              <TBody>
                {sessions.map((s) => (
                  <TR key={s._id}>
                    <TD className="whitespace-nowrap">
                      <div className="font-medium text-slate-900">
                        {formatWeekday(s.firstStart, s.timeZone)}
                      </div>
                      <div className="text-slate-500 text-xs">
                        {formatRelative(s.firstStart)}
                      </div>
                    </TD>
                    <TD>
                      <Link
                        className="font-medium text-slate-900 hover:text-primary"
                        href={`/instructor/sessions/${s._id}`}
                      >
                        {s.title}
                      </Link>
                      <div className="text-slate-500 text-xs">
                        {pluralize(s.meetings.length, "meeting")} ·{" "}
                        {shortZone(s.timeZone, s.firstStart)}
                      </div>
                      <div className="flex items-start gap-1 text-slate-500 text-xs">
                        <IconMapPin
                          aria-hidden="true"
                          className="mt-0.5 h-3 w-3 shrink-0"
                        />
                        {[
                          ...new Set(
                            s.meetings.map((m) => parsePlace(m.location).name)
                          ),
                        ].join(" · ")}
                      </div>
                    </TD>
                    <TD>
                      <Meter
                        label={`${s.reserved} of ${s.capacity} seats reserved`}
                        max={s.capacity}
                        value={s.reserved}
                      />
                    </TD>
                    <TD>
                      <StatusBadge status={s.state} />
                    </TD>
                    <TD className="text-right">
                      <Button
                        href={`/instructor/sessions/${s._id}`}
                        size="xs"
                        variant="secondary"
                      >
                        Open roster
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}

/* ------------------------------- Roster ------------------------------ */

type Meeting = Doc<"registrationSessions">["meetings"][number];

function SessionLocations({
  meetings,
  timeZone,
}: {
  meetings: Meeting[];
  timeZone: string;
}) {
  const venues = new Map<string, { meeting: Meeting; times: string[] }>();
  for (const meeting of meetings) {
    const key = [meeting.location, meeting.instructions, meeting.onlineUrl]
      .map((part) => part?.trim() ?? "")
      .join("\n");
    const venue = venues.get(key) ?? { meeting, times: [] };
    venue.times.push(formatMeeting(meeting, timeZone));
    venues.set(key, venue);
  }
  if (!venues.size) {
    return null;
  }
  return (
    <Card>
      <CardContent className="divide-y divide-slate-100 p-0">
        {[...venues.entries()].map(([key, { meeting, times }]) => {
          const { name, address } = parsePlace(meeting.location);
          return (
            <div className="space-y-2 px-5 py-4 text-sm" key={key}>
              <div className="flex items-start gap-2">
                <IconMapPin
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                />
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">{name}</p>
                  {address ? (
                    <a
                      className="text-primary underline-offset-2 hover:underline"
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`}
                      rel="noopener noreferrer"
                      target="_blank"
                    >
                      {address}
                    </a>
                  ) : null}
                  {venues.size > 1 ? (
                    <p className="text-slate-500 text-xs">
                      {times.join(" · ")}
                    </p>
                  ) : null}
                </div>
              </div>
              {meeting.instructions ? (
                <p className="whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-slate-700 text-xs">
                  {meeting.instructions}
                </p>
              ) : null}
              {meeting.onlineUrl ? (
                <a
                  className="inline-flex items-center gap-1 font-medium text-primary text-xs underline-offset-2 hover:underline"
                  href={meeting.onlineUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <IconSquareArrowTopRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                  />
                  Join online meeting
                </a>
              ) : null}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function completionTone(completion: string | undefined) {
  if (completion === "complete") {
    return "success" as const;
  }
  if (completion === "incomplete") {
    return "warning" as const;
  }
  return "neutral" as const;
}
function completionLabel(completion: string | undefined) {
  if (!completion) {
    return "Loading…";
  }
  return completion === "not-evaluated"
    ? "No outcomes"
    : completion.replaceAll("-", " ");
}

function AnswerList({ seat }: { seat: Seat }) {
  if (!seat.snapshot.questions.length) {
    return <p className="text-slate-500 text-sm">No questions asked.</p>;
  }
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {seat.snapshot.questions.map((q) => {
        const value = seat.snapshot.attendee.answers.find(
          (a) => a.id === q.id
        )?.value;
        return (
          <div key={q.id}>
            <dt className="text-slate-500 text-xs uppercase tracking-wide">
              {q.title}
            </dt>
            <dd className="mt-0.5 text-slate-900 text-sm">
              {value === undefined ? "Not answered" : String(value)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function AttendanceCell({
  seat,
  meetingId,
  bulkSaving,
}: {
  seat: Seat;
  meetingId: string;
  bulkSaving: boolean;
}) {
  const record = useMutation(api.registrationOperations.attendance);
  const [pending, setPending] = useState<AttendanceStatus>();
  const [error, setError] = useState("");
  const current =
    seat.attendance.find((row) => row.meetingId === meetingId)?.status ??
    "not-recorded";

  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        {ATTENDANCE_CHOICES.map(({ status, label }) => (
          <Button
            aria-label={`${label} attendance for ${seat.name}`}
            aria-pressed={
              status === "not-recorded" ? undefined : current === status
            }
            disabled={bulkSaving || pending !== undefined}
            key={status}
            onClick={async () => {
              if (current === status) {
                return;
              }
              setPending(status);
              setError("");
              try {
                await record({ seatId: seat._id, meetingId, status });
              } catch (failure) {
                setError(errorText(failure));
              } finally {
                setPending(undefined);
              }
            }}
            size="xs"
            type="button"
            variant={
              current === status && status !== "not-recorded"
                ? "primary"
                : "secondary"
            }
          >
            {label}
          </Button>
        ))}
      </div>
      <span aria-live="polite" className="text-slate-500 text-xs">
        {pending ? "Saving…" : null}
        {!pending && current === "not-recorded" ? "Not recorded" : null}
      </span>
      <ResultNotice message={error} tone="danger" />
    </>
  );
}

/** Who registered and how; payment and the order link are administrator-only. */
function RegistrationSummary({ seat }: { seat: Seat }) {
  const { phone } = seat.snapshot.attendee;
  const payment =
    seat.payment || seat.billedTo ? (
      <span className="flex flex-wrap items-center gap-1.5">
        {seat.payment ? <StatusBadge status={seat.payment} /> : null}
        {seat.billedTo ? (
          <Badge tone="info">Billed to {seat.billedTo}</Badge>
        ) : null}
      </span>
    ) : null;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold text-slate-900 text-sm">Registration</h3>
        {seat.payment ? (
          <Button
            href={`/admin/registrations?order=${seat.orderId}`}
            size="xs"
            variant="secondary"
          >
            View registration
            <IconArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
        ) : null}
      </div>
      <DescriptionList
        className="lg:grid-cols-4"
        items={[
          {
            label: "Email",
            value: (
              <a
                className="break-all text-primary underline-offset-2 hover:underline"
                href={`mailto:${seat.email}`}
              >
                {seat.email}
              </a>
            ),
          },
          {
            label: "Phone",
            value: <PhoneContact name={seat.name} phone={phone} />,
          },
          {
            label: "Registered",
            value: (
              <span className="tabular-nums">
                {formatDateTime(seat._creationTime)}
              </span>
            ),
          },
          ...(payment ? [{ label: "Payment", value: payment }] : []),
          ...(seat.certificate
            ? [
                {
                  label: "Pre-class certificate",
                  value: <CertificateBadge certificate={seat.certificate} />,
                },
              ]
            : []),
        ]}
      />
    </section>
  );
}

function SeatDetails({
  seat,
  data,
}: {
  seat: Seat;
  data: { values: Doc<"registrationOutcomes">[] } | undefined;
}) {
  return (
    <div className="space-y-6">
      <RegistrationSummary seat={seat} />
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-2">
          <h3 className="font-semibold text-slate-900 text-sm">Answers</h3>
          <AnswerList seat={seat} />
        </section>
        <section className="space-y-3">
          <h3 className="font-semibold text-slate-900 text-sm">Outcomes</h3>
          {seat.certificate ? (
            <StaffCertificateUpload
              attendeeName={seat.name}
              certificate={seat.certificate}
              seatId={seat._id}
            />
          ) : null}
          {data?.values &&
            seat.outcomeDefinitions
              .filter((definition) => !definition.certificateRequired)
              .map((definition) => (
                <OutcomeField
                  current={
                    data.values.find(
                      (value) =>
                        value.fieldId === definition.id &&
                        value.version === definition.version
                    )?.value
                  }
                  definition={definition}
                  key={`${definition.id}:${definition.version}`}
                  seatId={seat._id}
                />
              ))}
          {!data && seat.outcomeDefinitions.length > 0 ? (
            <p role="status">Loading outcomes…</p>
          ) : null}
          {seat.outcomeDefinitions.length === 0 ? (
            <p className="text-slate-500 text-sm">
              This course has no outcome fields.
            </p>
          ) : null}
          <p className="text-slate-500 text-xs">
            Completion overrides are handled by administrators.
          </p>
        </section>
      </div>
      {seat.payment ? <RegistrationEngagement seatId={seat._id} /> : null}
    </div>
  );
}

function RosterRow({
  seat,
  meetingId,
  bulkSaving,
  selected,
  onSelect,
}: {
  seat: Seat;
  meetingId: string | undefined;
  bulkSaving: boolean;
  selected: boolean;
  onSelect: (checked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const data = useQuery(
    api.registrationOperations.outcomeState,
    open ? { seatId: seat._id } : "skip"
  );
  return (
    <>
      <TR className={cn(open && "bg-slate-50/70")}>
        <TD>
          <input
            aria-label={`Select ${seat.name}`}
            checked={selected}
            className="h-4 w-4 rounded-sm border-slate-300 accent-primary"
            onChange={(e) => onSelect(e.target.checked)}
            type="checkbox"
          />
        </TD>
        <TD>
          <div className="font-medium text-slate-900">{seat.name}</div>
          <div className="text-slate-500 text-xs">{seat.email}</div>
          <PhoneContact
            className="mt-0.5"
            name={seat.name}
            phone={seat.snapshot.attendee.phone}
          />
          {seat.billedTo ? (
            <div className="mt-1">
              <Badge tone="info">Billed to {seat.billedTo}</Badge>
            </div>
          ) : null}
          {seat.payment && seat.payment !== "settled" ? (
            <div className="mt-1">
              <StatusBadge status={seat.payment} />
            </div>
          ) : null}
          {seat.certificate ? (
            <div className="mt-1">
              <CertificateBadge certificate={seat.certificate} />
            </div>
          ) : null}
          {seat.onlineAccess.map((access) => (
            <OnlineAccessCell
              access={access}
              email={seat.email}
              key={access.entitlementId}
              name={seat.name}
              showTitle={seat.onlineAccess.length > 1}
            />
          ))}
        </TD>
        <TD>
          <StatusBadge status={seat.state} />
        </TD>
        <TD>
          <Badge className="capitalize" tone={completionTone(seat.completion)}>
            {completionLabel(seat.completion)}
          </Badge>
        </TD>
        {meetingId ? (
          <TD>
            <AttendanceCell
              bulkSaving={bulkSaving}
              key={meetingId}
              meetingId={meetingId}
              seat={seat}
            />
          </TD>
        ) : null}
        <TD className="text-right">
          <Button
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} details for ${seat.name}`}
            onClick={() => setOpen(!open)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {open ? (
              <IconChevronTopMedium aria-hidden="true" className="h-4 w-4" />
            ) : (
              <IconChevronDownMedium aria-hidden="true" className="h-4 w-4" />
            )}
            {open ? "Hide" : "Details"}
          </Button>
        </TD>
      </TR>
      {open ? (
        <TR className="hover:bg-white">
          <TD className="bg-slate-50/40 px-6 py-5" colSpan={meetingId ? 6 : 5}>
            <SeatDetails data={data} seat={seat} />
          </TD>
        </TR>
      ) : null}
    </>
  );
}

function EmailDialog({
  open,
  onClose,
  sessionId,
  seats,
  onResult,
}: {
  open: boolean;
  onClose: () => void;
  sessionId: Id<"registrationSessions">;
  seats: Id<"registrationSeats">[];
  onResult: (message: string) => void;
}) {
  const send = useMutation(api.registrationOperations.selectedEmail);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  // One attempt per message: the key and the recipients already queued survive
  // a failed batch, so a retry skips them even if the selection changed. The
  // backend also keys each queued email by this request key and the seat.
  const attempt = useRef({
    signature: "",
    key: "",
    queued: new Set<Id<"registrationSeats">>(),
  });
  async function submit() {
    setBusy(true);
    try {
      const signature = JSON.stringify({ subject, body });
      if (attempt.current.signature !== signature) {
        attempt.current = {
          signature,
          key: crypto.randomUUID(),
          queued: new Set(),
        };
      }
      const { key, queued } = attempt.current;
      const remaining = seats.filter((id) => !queued.has(id));
      // The backend accepts up to EMAIL_BATCH recipients per call.
      while (remaining.length) {
        const batch = remaining.splice(0, EMAIL_BATCH);
        // biome-ignore lint/performance/noAwaitInLoops: batches must be sequential so progress is tracked
        await send({ sessionId, seats: batch, subject, body, requestKey: key });
        for (const id of batch) {
          queued.add(id);
        }
      }
      attempt.current = { signature: "", key: "", queued: new Set() };
      onResult("Selected-attendee message queued");
      setSubject("");
      setBody("");
      onClose();
    } catch (error) {
      onResult(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      description={`Sends to ${pluralize(seats.length, "selected attendee")}.`}
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={busy || !seats.length || !subject.trim() || !body.trim()}
            onClick={submit}
            size="sm"
            type="button"
          >
            {busy ? "Sending…" : `Send to ${seats.length} selected attendees`}
          </Button>
        </>
      }
      onClose={onClose}
      open={open}
      size="lg"
      title="Email selected attendees"
    >
      <div className="space-y-4">
        <Field label="Subject">
          {(props) => (
            <TextInput
              {...props}
              onChange={(e) => setSubject(e.target.value)}
              required
              value={subject}
            />
          )}
        </Field>
        <Field label="Message">
          {(props) => (
            <TextArea
              {...props}
              className="min-h-40"
              onChange={(e) => setBody(e.target.value)}
              required
              value={body}
            />
          )}
        </Field>
      </div>
    </Modal>
  );
}

type RosterPage = { csv: string; isDone: boolean; continueCursor: string };
type FetchPage = (cursor: string | null) => Promise<RosterPage>;

/** Pages are sequential by design: each cursor comes from the prior page. */
async function collectPages(
  fetchPage: FetchPage,
  cursor: string | null,
  pages: string[]
): Promise<string[]> {
  const page = await fetchPage(cursor);
  pages.push(cursor ? csvRows(page.csv) : page.csv);
  if (page.isDone) {
    return pages;
  }
  return collectPages(fetchPage, page.continueCursor, pages);
}
async function downloadRoster(fetchPage: FetchPage) {
  const pages = await collectPages(fetchPage, null, []);
  const url = URL.createObjectURL(
    new Blob([pages.filter(Boolean).join("\n")], { type: "text/csv" })
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "internal-roster-not-for-agency-upload.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}

function AttendanceToolbar({
  attendanceSeats,
  bulkSaving,
  meetingId,
  meetings,
  onMeetingChange,
  onSavingChange,
  sessionId,
  timeZone,
}: {
  attendanceSeats: Id<"registrationSeats">[];
  bulkSaving: boolean;
  meetingId: string;
  meetings: Doc<"registrationSessions">["meetings"];
  onMeetingChange: (meetingId: string) => void;
  onSavingChange: (saving: boolean) => void;
  sessionId: Id<"registrationSessions">;
  timeZone?: string;
}) {
  const recordBulk = useMutation(api.registrationOperations.bulkAttendance);
  const [attendanceResult, setAttendanceResult] = useState<{
    message: string;
    tone: "danger" | "success";
  }>();
  async function markSelected(status: "present" | "absent") {
    if (!attendanceSeats.length || bulkSaving) {
      return;
    }
    onSavingChange(true);
    setAttendanceResult(undefined);
    let processed = 0;
    try {
      while (processed < attendanceSeats.length) {
        // biome-ignore lint/performance/noAwaitInLoops: finish each batch before starting the next
        await recordBulk({
          sessionId,
          meetingId,
          status,
          seatIds: attendanceSeats.slice(processed, processed + BATCH),
        });
        processed = Math.min(processed + BATCH, attendanceSeats.length);
      }
      setAttendanceResult({
        message: `Marked ${pluralize(processed, "attendee")} ${status}.`,
        tone: "success",
      });
    } catch (error) {
      setAttendanceResult({
        message: `Saved ${processed} of ${attendanceSeats.length} attendance updates. ${errorText(error)}`,
        tone: "danger",
      });
    } finally {
      onSavingChange(false);
    }
  }
  return (
    <Card>
      <CardContent className="space-y-3">
        <h2 className="font-semibold text-slate-900">Attendance</h2>
        <div className="flex flex-wrap items-end gap-3">
          {meetings.length > 1 ? (
            <Field label="Meeting">
              {(props) => (
                <Select
                  {...props}
                  disabled={bulkSaving}
                  onChange={(event) => {
                    setAttendanceResult(undefined);
                    onMeetingChange(event.target.value);
                  }}
                  value={meetingId}
                >
                  {meetings.map((meeting) => (
                    <option key={meeting.id} value={meeting.id}>
                      {formatMeeting(meeting, timeZone)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={bulkSaving || !attendanceSeats.length}
              onClick={() => markSelected("present")}
              size="sm"
              type="button"
            >
              Mark selected present
            </Button>
            <Button
              disabled={bulkSaving || !attendanceSeats.length}
              onClick={() => markSelected("absent")}
              size="sm"
              type="button"
              variant="secondary"
            >
              Mark selected absent
            </Button>
          </div>
        </div>
        <p aria-live="polite" className="text-slate-500 text-sm">
          {bulkSaving
            ? "Saving attendance…"
            : `${pluralize(attendanceSeats.length, "active attendee")} selected for attendance. Use the roster checkboxes to select attendees.`}
        </p>
        {attendanceResult ? <ResultNotice {...attendanceResult} /> : null}
      </CardContent>
    </Card>
  );
}

/** The agency upload exports; HSI's only for HSI classes. */
function AgencyExports({ session }: { session: Doc<"registrationSessions"> }) {
  return (
    <>
      <AgencyRosterExport session={session} />
      {HSI_SESSION.test(session.title) ? (
        <HsiRosterExport session={session} />
      ) : null}
    </>
  );
}

function rosterMatches(
  seat: Seat,
  needle: string,
  missingOnly: boolean,
  accessPendingOnly: boolean
) {
  return (
    (!missingOnly || seat.certificate?.uploaded === false) &&
    (!accessPendingOnly ||
      seat.onlineAccess.some((access) => access.state === "pending")) &&
    `${seat.name} ${seat.email}`.toLowerCase().includes(needle)
  );
}

function rosterEmptyDescription(
  needle: string,
  missingOnly: boolean,
  accessPendingOnly: boolean
) {
  if (missingOnly) {
    return "No loaded attendees with missing certificates match this view.";
  }
  if (accessPendingOnly) {
    return "No loaded attendees are still waiting for an online access link.";
  }
  return needle
    ? "No loaded attendees match your search."
    : "Attendees appear here as registrations are paid.";
}

function CertificateFilter({
  checked,
  onChange,
  seats,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  seats: Seat[];
}) {
  if (!(checked || seats.some((seat) => seat.certificate))) {
    return null;
  }
  return (
    <label className="flex items-center gap-2 text-slate-700 text-sm">
      <input
        checked={checked}
        className="accent-primary"
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      Missing certificates only
    </label>
  );
}

export function InstructorRoster({
  sessionId,
  embedded = false,
}: {
  sessionId: Id<"registrationSessions">;
  /** Renders without the page chrome, for use inside the admin session page. */
  embedded?: boolean;
}) {
  const session = useQuery(api.registrationOperations.sessionForStaff, {
    sessionId,
  });
  const roster = usePaginatedQuery(
    api.registrationOperations.roster,
    { sessionId },
    { initialNumItems: ROSTER_PAGE_SIZE }
  );
  const convex = useConvex();
  const [chosenMeeting, setChosenMeeting] = useState<string>();
  const [bulkSaving, setBulkSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [accessPendingOnly, setAccessPendingOnly] = useState(false);
  const [chosen, setSelected] = useState<Id<"registrationSeats">[]>([]);
  const [emailOpen, setEmailOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState("");
  const needle = search.trim().toLowerCase();
  const visible = roster.results.filter((seat) =>
    rosterMatches(seat, needle, missingOnly, accessPendingOnly)
  );
  const loadedIds = new Set(roster.results.map((seat) => seat._id));
  const selected = chosen.filter((id) => loadedIds.has(id));
  const selectedIds = new Set(selected);
  const allVisibleSelected =
    visible.length > 0 && visible.every((s) => selectedIds.has(s._id));
  const attendanceSeats = roster.results
    .filter((seat) => seat.state === "active" && selectedIds.has(seat._id))
    .map((seat) => seat._id);
  const meetings = session?.meetings ?? [];
  const meetingId =
    meetings.find((meeting) => meeting.id === chosenMeeting)?.id ??
    meetings.at(0)?.id;

  if (session === null) {
    return (
      <div className="bg-slate-50">
        <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
          <EmptyState
            action={
              <Button href="/instructor/sessions" size="sm">
                Assigned sessions
              </Button>
            }
            description="It may have been removed, or you aren’t assigned to teach it."
            title="This session isn’t available to you."
          />
        </div>
      </div>
    );
  }
  const actions = (
    <>
      <Button
        disabled={!selected.length}
        onClick={() => {
          setMessage("");
          setEmailOpen(true);
        }}
        size="sm"
        type="button"
        variant="secondary"
      >
        <IconEmail1 aria-hidden="true" className="h-4 w-4" />
        Email selected ({selected.length})
      </Button>
      <Button
        disabled={exporting}
        onClick={async () => {
          setExporting(true);
          setMessage("");
          try {
            await downloadRoster((cursor) =>
              convex.query(api.registrationOperations.exportRoster, {
                sessionId,
                paginationOpts: { numItems: 100, cursor },
              })
            );
            setMessage(
              "Roster CSV downloaded. Use Export agency roster for ARC or AHA uploads."
            );
          } catch (error) {
            setMessage(errorText(error));
          } finally {
            setExporting(false);
          }
        }}
        size="sm"
        type="button"
        variant="secondary"
      >
        <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
        {exporting ? "Exporting…" : "Download CSV"}
      </Button>
      {session ? <AgencyExports session={session} /> : null}
    </>
  );
  const body = (
    <>
      <ResultNotice message={message} />
      <WhatToBring sessionId={sessionId} />
      <OnlineAccessSummary
        onPendingOnlyChange={setAccessPendingOnly}
        pendingOnly={accessPendingOnly}
        sessionId={sessionId}
      />
      <Card>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <Field className="w-full sm:max-w-sm" label="Search loaded attendees">
            {(props) => (
              <div className="relative">
                <IconMagnifyingGlass
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-3 my-auto h-4 w-4 text-slate-400"
                />
                <TextInput
                  {...props}
                  className="pl-9"
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Name or email"
                  type="search"
                  value={search}
                />
              </div>
            )}
          </Field>
          <CertificateFilter
            checked={missingOnly}
            onChange={setMissingOnly}
            seats={roster.results}
          />
          <p className="text-slate-500 text-sm">
            {pluralize(visible.length, "attendee")} shown ·{" "}
            {pluralize(selected.length, "selected", "selected")}
          </p>
        </CardContent>
      </Card>
      {meetingId ? (
        <AttendanceToolbar
          attendanceSeats={attendanceSeats}
          bulkSaving={bulkSaving}
          meetingId={meetingId}
          meetings={meetings}
          onMeetingChange={setChosenMeeting}
          onSavingChange={setBulkSaving}
          sessionId={sessionId}
          timeZone={session?.timeZone}
        />
      ) : null}
      <Card>
        <CardContent className="p-0">
          {roster.status === "LoadingFirstPage" ? (
            <div aria-busy="true" className="space-y-3 p-5" role="status">
              <span className="sr-only">Loading roster…</span>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          ) : null}
          {roster.status !== "LoadingFirstPage" && !visible.length ? (
            <div className="p-5">
              <EmptyState
                description={rosterEmptyDescription(
                  needle,
                  missingOnly,
                  accessPendingOnly
                )}
                title="No attendees"
              />
            </div>
          ) : null}
          {visible.length ? (
            <Table wrapperClassName="rounded-none border-0">
              <THead>
                <TR>
                  <TH className="w-10">
                    <input
                      aria-label="Select all shown attendees"
                      checked={allVisibleSelected}
                      className="h-4 w-4 rounded-sm border-slate-300 accent-primary"
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [
                                ...new Set([
                                  ...selected,
                                  ...visible.map((s) => s._id),
                                ]),
                              ]
                            : selected.filter(
                                (id) => !visible.some((s) => s._id === id)
                              )
                        )
                      }
                      type="checkbox"
                    />
                  </TH>
                  <TH>Attendee</TH>
                  <TH>State</TH>
                  <TH>Completion</TH>
                  {meetingId ? <TH>Attendance</TH> : null}
                  <TH className="text-right">Record</TH>
                </TR>
              </THead>
              <TBody>
                {visible.map((seat) => (
                  <RosterRow
                    bulkSaving={bulkSaving}
                    key={seat._id}
                    meetingId={meetingId}
                    onSelect={(checked) =>
                      setSelected(
                        checked
                          ? [...selected, seat._id]
                          : selected.filter((id) => id !== seat._id)
                      )
                    }
                    seat={seat}
                    selected={selectedIds.has(seat._id)}
                  />
                ))}
              </TBody>
            </Table>
          ) : null}
        </CardContent>
      </Card>
      {["CanLoadMore", "LoadingMore"].includes(roster.status) ? (
        <div className="flex justify-center">
          <Button
            disabled={roster.status === "LoadingMore"}
            onClick={() => roster.loadMore(ROSTER_PAGE_SIZE)}
            size="sm"
            type="button"
            variant="secondary"
          >
            {roster.status === "LoadingMore"
              ? "Loading…"
              : "Load more attendees"}
          </Button>
        </div>
      ) : null}
      <EmailDialog
        onClose={() => setEmailOpen(false)}
        onResult={setMessage}
        open={emailOpen}
        seats={selected}
        sessionId={sessionId}
      />
    </>
  );
  if (embedded) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {actions}
        </div>
        {body}
      </div>
    );
  }
  return (
    <div className="bg-slate-50">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:py-12">
        <Link
          className="font-medium text-primary text-sm underline-offset-2 hover:underline"
          href="/instructor/sessions"
        >
          ← Assigned sessions
        </Link>
        <PageHeader
          actions={actions}
          description={
            session
              ? `${meetings.map((m) => formatMeeting(m, session.timeZone)).join(" · ")} ${shortZone(session.timeZone, session.firstStart)} · ${session.reserved} of ${session.capacity} seats reserved`
              : "Loading session details…"
          }
          eyebrow="Roster"
          title={session?.title ?? "Session roster"}
        />
        {session ? (
          <SessionLocations meetings={meetings} timeZone={session.timeZone} />
        ) : null}
        {body}
        <section className="space-y-4">
          <h2 className="font-semibold text-slate-900 text-xl">Files</h2>
          <p className="text-slate-500 text-sm">
            Sign-in sheets, handouts, and paperwork shared by administrators for
            this session. You can add files too.
          </p>
          <SessionFiles sessionId={sessionId} />
        </section>
        <section className="space-y-4">
          <h2 className="font-semibold text-slate-900 text-xl">Waitlist</h2>
          <RosterWaitlist sessionId={sessionId} />
        </section>
      </div>
    </div>
  );
}
