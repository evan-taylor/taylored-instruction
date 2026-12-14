"use client";
import { useQuery } from "convex/react";
import { useId, useState } from "react";
import {
  useCoupons,
  useCourses,
  useSessions,
} from "@/components/registration/catalog";
import { formatDate } from "@/components/registration/format";
import { CopyButton } from "@/components/ui/copy-button";
import { Modal } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { Notice, Skeleton } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { withCoupon } from "@/shared/registration/coupon-link";

type Coupon = Doc<"registrationCoupons">;
type CourseId = Id<"registrationCourses">;

/** A session to pick a coupon for, or a coupon to pick a class for. */
export type CouponLinkTarget =
  | { kind: "session"; code: string; courseId: CourseId; title: string }
  | { kind: "coupon"; coupon: Coupon };

type Destination = { path: string; courseId: CourseId; label: string };

/** Mirrors the checkout rules, to keep coupons that can't apply out of the pickers. */
export function couponUsable(coupon: Coupon, courseId: CourseId, now: number) {
  return (
    !coupon.disabled &&
    coupon.expires > now &&
    coupon.limit - coupon.reserved - coupon.consumed > 0 &&
    (coupon.courseIds.length === 0 || coupon.courseIds.includes(courseId))
  );
}

function siteOrigin() {
  return typeof window === "undefined" ? "" : window.location.origin;
}

/** The link plus the server's verdict on whether the coupon applies there. */
function LinkResult({
  courseId,
  code,
  path,
}: {
  courseId: CourseId;
  code: string;
  path: string;
}) {
  const check = useQuery(api.registration.couponPreview, { courseId, code });
  if (check === undefined) {
    return <Skeleton className="h-16" />;
  }
  if (check.kind === "invalid") {
    return <Notice tone="danger">{check.message}</Notice>;
  }
  const url = withCoupon(`${siteOrigin()}${path}`, check.code);
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <p className="font-medium text-slate-800 text-sm">Link with coupon</p>
      <code className="block break-all rounded bg-white px-2 py-1 font-mono text-slate-800 text-xs ring-1 ring-slate-200">
        {url}
      </code>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton label="Copy link with coupon" value={url} />
        <span className="text-slate-500 text-xs">
          Opens registration with {check.code} already applied.
        </span>
      </div>
    </div>
  );
}

function SessionCouponPicker({
  session,
}: {
  session: Extract<CouponLinkTarget, { kind: "session" }>;
}) {
  const coupons = useCoupons();
  const [now] = useState(Date.now);
  const [code, setCode] = useState("");
  const id = useId();
  if (coupons === undefined) {
    return <Skeleton className="h-10" />;
  }
  const usable = coupons.filter((c) => couponUsable(c, session.courseId, now));
  if (usable.length === 0) {
    return (
      <Notice tone="info">
        No enabled coupon with seats left applies to this course. Create one on
        the Coupons page.
      </Notice>
    );
  }
  return (
    <div className="space-y-4">
      <Field id={id} label="Coupon">
        {(props) => (
          <Select
            {...props}
            onChange={(e) => setCode(e.target.value)}
            value={code}
          >
            <option value="">Choose a coupon</option>
            {usable.map((c) => (
              <option key={c._id} value={c.code}>
                {c.code}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {code ? (
        <LinkResult
          code={code}
          courseId={session.courseId}
          path={`/s/${session.code}`}
        />
      ) : null}
    </div>
  );
}

function destinations(
  coupon: Coupon,
  sessions: Doc<"registrationSessions">[],
  courses: Doc<"registrationCourses">[],
  now: number
) {
  const inScope = (courseId: CourseId) =>
    coupon.courseIds.length === 0 || coupon.courseIds.includes(courseId);
  const classes: Destination[] = sessions
    .filter(
      (s) =>
        s.code &&
        s.state === "open" &&
        s.publication === "published" &&
        s.visibility !== "admin" &&
        s.firstStart > now &&
        inScope(s.courseId)
    )
    .map((s) => ({
      path: `/s/${s.code}`,
      courseId: s.courseId,
      label: `${s.title} · ${formatDate(s.firstStart, s.timeZone)}`,
    }));
  const pages: Destination[] = courses
    .filter((c) => c.publication === "published" && inScope(c._id))
    .map((c) => ({
      path: `/courses/${c.slug}`,
      courseId: c._id,
      label: c.delivery === "scheduled" ? `${c.title} (all dates)` : c.title,
    }));
  return { classes, pages };
}

function CouponDestinationPicker({ coupon }: { coupon: Coupon }) {
  const sessions = useSessions();
  const courses = useCourses();
  const [now] = useState(Date.now);
  const [path, setPath] = useState("");
  const id = useId();
  if (sessions === undefined || courses === undefined) {
    return <Skeleton className="h-10" />;
  }
  const { classes, pages } = destinations(coupon, sessions, courses, now);
  const chosen = [...classes, ...pages].find((d) => d.path === path);
  return (
    <div className="space-y-4">
      <Field id={id} label="Registration page">
        {(props) => (
          <Select
            {...props}
            onChange={(e) => setPath(e.target.value)}
            value={path}
          >
            <option value="">Choose a class or course</option>
            {classes.length ? (
              <optgroup label="Upcoming classes">
                {classes.map((d) => (
                  <option key={d.path} value={d.path}>
                    {d.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {pages.length ? (
              <optgroup label="Course pages">
                {pages.map((d) => (
                  <option key={d.path} value={d.path}>
                    {d.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        )}
      </Field>
      {chosen ? (
        <LinkResult
          code={coupon.code}
          courseId={chosen.courseId}
          path={chosen.path}
        />
      ) : null}
    </div>
  );
}

export function CouponLinkDialog({
  target,
  onClose,
}: {
  target: CouponLinkTarget | undefined;
  onClose: () => void;
}) {
  let title = "Copy link with coupon";
  if (target?.kind === "coupon") {
    title = `Copy link with ${target.coupon.code}`;
  }
  return (
    <Modal
      description={
        target?.kind === "session"
          ? target.title
          : "Pick the class or course page the link should open."
      }
      onClose={onClose}
      open={Boolean(target)}
      title={title}
    >
      {target?.kind === "session" ? (
        <SessionCouponPicker key={target.code} session={target} />
      ) : null}
      {target?.kind === "coupon" ? (
        <CouponDestinationPicker
          coupon={target.coupon}
          key={target.coupon._id}
        />
      ) : null}
    </Modal>
  );
}
