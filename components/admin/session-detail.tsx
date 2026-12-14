"use client";
import {
  IconArrowLeft,
  IconCalendarDays,
  IconMapPin,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useQuery } from "convex/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useCourses } from "@/components/registration/catalog";
import { SessionCertificates } from "@/components/registration/certificates";
import {
  formatDateTime,
  formatMeeting,
  pluralize,
  shortZone,
} from "@/components/registration/format";
import { InstructorRoster } from "@/components/registration/instructor";
import { OnlineAccessPendingBadge } from "@/components/registration/online-access";
import { ManualEnrollment } from "@/components/registration/operations";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Modal } from "@/components/ui/dialog";
import {
  DescriptionList,
  EmptyState,
  PageHeader,
  Skeleton,
} from "@/components/ui/page-header";
import { Meter } from "@/components/ui/stat";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ClassInterestPrompt } from "./class-interest";
import { CouponLinkDialog } from "./coupon-link";
import { staffLabel } from "./instructor-picker";
import { SessionFiles } from "./session-files";
import { SessionKeycodes } from "./session-keycodes";
import { activeWaitlistCount, SessionWaitlist } from "./session-waitlist";
import { SessionEditDialog } from "./sessions";

type DetailTab =
  | "overview"
  | "roster"
  | "waitlist"
  | "certificates"
  | "keycodes"
  | "files";
const TABS: { id: DetailTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "roster", label: "Roster" },
  { id: "waitlist", label: "Waitlist" },
  { id: "certificates", label: "Certificates" },
  { id: "keycodes", label: "Keycodes" },
  { id: "files", label: "Files" },
];

function isTab(value: string | null): value is DetailTab {
  return TABS.some((t) => t.id === value);
}

/** One session, with its roster and files. Linked from the sessions list. */
export function SessionDetail({
  sessionId,
}: {
  sessionId: Id<"registrationSessions">;
}) {
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [couponLinkOpen, setCouponLinkOpen] = useState(false);
  const session = useQuery(api.registrationOperations.sessionForStaff, {
    sessionId,
  });
  const rosterCount = useQuery(api.registrationOperations.rosterCount, {
    sessionId,
  });
  const waitlist = useQuery(api.registrationWaitlist.list, { sessionId });
  const waitlistCount = activeWaitlistCount(waitlist);
  const courses = useCourses();
  const directory = useQuery(api.registrationOperations.staffDirectory);
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const requested = params.get("tab");
  const tab: DetailTab = isTab(requested) ? requested : "overview";
  const go = (next: DetailTab) => {
    router.replace(next === "overview" ? pathname : `${pathname}?tab=${next}`, {
      scroll: false,
    });
  };
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  if (session === undefined) {
    return (
      <div aria-busy="true" className="space-y-6" role="status">
        <span className="sr-only">Loading session…</span>
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-10 w-80" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (session === null) {
    return (
      <EmptyState
        action={
          <Button href="/admin/sessions" size="sm">
            All sessions
          </Button>
        }
        description="It may have been removed, or you don’t have access to it."
        title="This session isn’t available."
      />
    );
  }
  const course = courses?.find((c) => c._id === session.courseId);
  const zone = session.timeZone;
  return (
    <div className="space-y-6">
      <Link
        className="inline-flex items-center gap-1.5 font-medium text-primary text-sm underline-offset-2 hover:underline"
        href="/admin/sessions"
      >
        <IconArrowLeft aria-hidden="true" className="h-4 w-4" />
        All sessions
      </Link>
      <PageHeader
        actions={
          <>
            <CopyButton
              className="min-h-9 px-3 text-sm"
              label="Copy share link"
              value={`${origin}/s/${session.code}`}
            />
            <Button
              onClick={() => setCouponLinkOpen(true)}
              size="sm"
              type="button"
              variant="secondary"
            >
              Link with coupon
            </Button>
            <Button
              onClick={() => setEditOpen(true)}
              size="sm"
              type="button"
              variant="secondary"
            >
              Edit session
            </Button>
            <Button onClick={() => setEnrollOpen(true)} size="sm" type="button">
              Add registration
            </Button>
          </>
        }
        description={`${course?.title ?? "Course"} · ${pluralize(session.meetings.length, "meeting")} · ${formatDateTime(session.firstStart, zone)} ${shortZone(zone, session.firstStart)}`}
        eyebrow="Session"
        title={session.title}
      />
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={session.state} />
        <StatusBadge status={session.publication} />
        <StatusBadge status={session.visibility} />
        <OnlineAccessPendingBadge sessionId={sessionId} />
      </div>
      <ClassInterestPrompt sessionId={sessionId} />
      <Modal
        description={`Register an attendee for ${session.title}.`}
        onClose={() => setEnrollOpen(false)}
        open={enrollOpen}
        size="lg"
        title="Manual enrollment"
      >
        {enrollOpen ? <ManualEnrollment initialSessionId={sessionId} /> : null}
      </Modal>
      <CouponLinkDialog
        onClose={() => setCouponLinkOpen(false)}
        target={
          couponLinkOpen
            ? {
                kind: "session",
                code: session.code,
                courseId: session.courseId,
                title: session.title,
              }
            : undefined
        }
      />
      {editOpen ? (
        <SessionEditDialog
          onClose={() => setEditOpen(false)}
          session={session}
        />
      ) : null}
      <Tabs
        label="Session sections"
        onChange={go}
        tabs={TABS.map((entry) => {
          if (entry.id === "roster") {
            return { ...entry, count: rosterCount };
          }
          return entry.id === "waitlist"
            ? { ...entry, count: waitlistCount }
            : entry;
        })}
        value={tab}
      />
      <TabPanel active={tab === "overview"} id="overview">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card>
            <CardHeader>
              <CardTitle>Schedule</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="list-none divide-y divide-slate-100 p-0">
                {session.meetings.map((m) => (
                  <li className="space-y-1 py-3 text-sm" key={m.id}>
                    <p className="flex items-start gap-2 text-slate-900">
                      <IconCalendarDays
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                      />
                      {formatMeeting(m, zone)} {shortZone(zone, m.start)}
                    </p>
                    <p className="flex items-start gap-2 text-slate-600">
                      <IconMapPin
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0 text-slate-400"
                      />
                      {m.location || "Online"}
                    </p>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Meter
                label={`${session.reserved} of ${session.capacity} seats reserved`}
                max={session.capacity}
                value={session.reserved}
              />
              <DescriptionList
                className="sm:grid-cols-1"
                items={[
                  { label: "Course", value: course?.title ?? "Unknown course" },
                  { label: "Code", value: session.code },
                  { label: "Time zone", value: zone.replaceAll("_", " ") },
                  {
                    label: "Instructors",
                    value: directory
                      ? session.instructors
                          .map((id) => {
                            const person = directory.find(
                              (entry) => entry.id === id
                            );
                            return person
                              ? staffLabel(person)
                              : "Inactive instructor";
                          })
                          .join(", ") || "Unassigned"
                      : pluralize(session.instructors.length, "instructor"),
                  },
                  {
                    label: "Waitlist",
                    value:
                      waitlistCount === undefined
                        ? "Loading…"
                        : pluralize(waitlistCount, "person", "people"),
                  },
                  {
                    label: "Waitlist offer window",
                    value:
                      session.offerMinutes % 60 === 0
                        ? pluralize(session.offerMinutes / 60, "hour")
                        : pluralize(session.offerMinutes, "minute"),
                  },
                ]}
              />
            </CardContent>
          </Card>
        </div>
      </TabPanel>
      <TabPanel active={tab === "roster"} id="roster">
        <InstructorRoster embedded sessionId={sessionId} />
      </TabPanel>
      <TabPanel active={tab === "waitlist"} id="waitlist">
        <SessionWaitlist session={session} waitlist={waitlist} />
      </TabPanel>
      <TabPanel active={tab === "certificates"} id="certificates">
        <SessionCertificates target={{ kind: "session", id: sessionId }} />
      </TabPanel>
      <TabPanel active={tab === "keycodes"} id="keycodes">
        <SessionKeycodes session={session} />
      </TabPanel>
      <TabPanel active={tab === "files"} id="files">
        <SessionFiles sessionId={sessionId} />
      </TabPanel>
    </div>
  );
}
