import Link from "next/link";
import {
  formatMeeting,
  pluralize,
  shortZone,
} from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import {
  type BlogClassSession,
  type BlogSelfPacedCourse,
  upcomingClassesForPost,
} from "@/lib/blog-classes";
import { cityOf } from "@/lib/registration-seo";
import type { PostClass } from "@/lib/related-course";
import { parsePlace } from "@/shared/registration/catalog";
import { formatMoney } from "@/shared/registration/domain";

const LINK = "font-medium text-primary underline-offset-2 hover:underline";

function Seats({ available }: { available: number }) {
  if (available === 0) {
    return <Badge tone="danger">Full · waitlist</Badge>;
  }
  if (available <= 3) {
    return <Badge tone="warning">{pluralize(available, "seat")} left</Badge>;
  }
  return null;
}

function where(session: BlogClassSession) {
  const first = session.meetings.at(0);
  if (!first) {
    return "Online";
  }
  const { name } = parsePlace(first.location);
  const city = cityOf(first.location);
  return city && name !== "Online" ? `${name}, ${city}` : name;
}

function when(session: BlogClassSession) {
  const first = session.meetings.at(0) ?? {
    start: session.firstStart,
    end: session.lastEnd,
  };
  const rest = session.meetings.length - 1;
  const zone = shortZone(session.timeZone, session.firstStart);
  return `${formatMeeting(first, session.timeZone)} ${zone}${rest > 0 ? ` · +${pluralize(rest, "more session")}` : ""}`;
}

function SessionRow({ session }: { session: BlogClassSession }) {
  const href = `/s/${session.code}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-1">
        <p className="font-semibold text-slate-900">
          <Link className="hover:text-primary" href={href}>
            {session.title}
          </Link>
        </p>
        <p className="text-slate-600 text-sm">{when(session)}</p>
        <p className="text-slate-600 text-sm">{where(session)}</p>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold text-slate-900 tabular-nums">
            {formatMoney(session.price)}
          </span>
          <Seats available={session.available} />
        </p>
      </div>
      <Button href={href} size="sm">
        {session.available === 0 ? "Join waitlist" : "Register"}
      </Button>
    </li>
  );
}

function SelfPacedRow({ course }: { course: BlogSelfPacedCourse }) {
  const href = `/courses/${course.slug}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-1">
        <p className="font-semibold text-slate-900">
          <Link className="hover:text-primary" href={href}>
            {course.title}
          </Link>
        </p>
        <p className="text-slate-600 text-sm">
          Self-paced · start anytime ·{" "}
          <span className="font-semibold text-slate-900 tabular-nums">
            {formatMoney(course.price)}
          </span>
        </p>
      </div>
      <Button href={href} size="sm">
        Register
      </Button>
    </li>
  );
}

/**
 * The next dates for the course a post is about. A failed schedule lookup
 * renders nothing, leaving the CTA's static links in place.
 */
export async function BlogClassCta({ course }: { course: PostClass }) {
  const classes = await upcomingClassesForPost(course.key);
  if (classes.status === "unavailable") {
    return null;
  }
  return (
    <div className="mt-6 border-slate-200 border-t pt-6">
      <h3 className="font-semibold text-lg text-slate-900">
        Next {course.name} classes
      </h3>
      {classes.sessions.length || classes.selfPaced.length ? (
        <ul className="mt-4 list-none divide-y divide-slate-200 p-0">
          {classes.sessions.map((session) => (
            <SessionRow key={session.code} session={session} />
          ))}
          {classes.selfPaced.map((selfPaced) => (
            <SelfPacedRow course={selfPaced} key={selfPaced.slug} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-slate-600">
          No {course.name} dates are on the calendar right now.{" "}
          <Link className={LINK} href={`${course.href}#upcoming-classes`}>
            Request a class
          </Link>{" "}
          and we’ll email you when one is scheduled.
        </p>
      )}
    </div>
  );
}
