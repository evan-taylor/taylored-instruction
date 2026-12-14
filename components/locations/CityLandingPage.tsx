import {
  IconCalendarDays,
  IconMapPin,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { ClassPageSection } from "@/components/ClassPageLayout";
import {
  formatMeeting,
  pluralize,
  shortZone,
} from "@/components/registration/format";
import { ComparisonTable } from "@/components/ServicePageSections";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import type { api } from "@/convex/_generated/api";
import { BUSINESS, formatBusinessAddress } from "@/lib/business";
import { COURSE_CATALOG } from "@/lib/course-catalog";
import {
  type CardAudience,
  type CityPage,
  locationName,
  locationPath,
  type ReviewQuote,
  sessionPlace,
} from "@/lib/locations";
import { matchesCourse, parsePlace } from "@/shared/registration/catalog";
import { formatMoney } from "@/shared/registration/domain";

type Session = FunctionReturnType<
  typeof api.registration.upcomingClasses
>["sessions"][number];

const LINK = "font-medium text-primary underline-offset-2 hover:underline";

const PREVIEW = 6;

const FOCUS_COURSE_LINKS = [
  { href: "/bls", label: "AHA BLS" },
  { href: "/heartsaver", label: "AHA Heartsaver" },
  { href: "/first-aid-cpr-aed", label: "Red Cross First Aid/CPR/AED" },
  { href: "/bls#red-cross-bls", label: "Red Cross BLS" },
  { href: "/hsi-first-aid-cpr-aed", label: "HSI First Aid, CPR and AED" },
];

function DateTile({ start, timeZone }: { start: number; timeZone: string }) {
  const date = new Date(start);
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(date);
  return (
    <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-lg bg-primary text-white">
      <span className="font-medium text-[11px] uppercase tracking-wide">
        {format({ month: "short" })}
      </span>
      <span className="font-bold text-xl tabular-nums leading-none">
        {format({ day: "numeric" })}
      </span>
    </div>
  );
}

function SessionRow({ session }: { session: Session }) {
  const meetings = [...session.meetings].sort((a, b) => a.start - b.start);
  const first = meetings.at(0);
  const place = sessionPlace(meetings);
  const venue = first ? parsePlace(first.location).name : "Online";
  const extra = meetings.length - 1;
  const href = `/s/${session.code}`;
  return (
    <li className="flex items-start gap-4 py-4 first:pt-0 last:pb-0">
      <DateTile start={session.firstStart} timeZone={session.timeZone} />
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="font-semibold text-base text-slate-900 leading-snug">
          <Link className="hover:text-primary" href={href}>
            {session.title}
          </Link>
        </h3>
        {first ? (
          <p className="flex items-start gap-1.5 text-slate-600 text-sm">
            <IconCalendarDays
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-slate-400"
            />
            {formatMeeting(first, session.timeZone)}{" "}
            {shortZone(session.timeZone, session.firstStart)}
            {extra > 0 ? ` · +${pluralize(extra, "more session")}` : ""}
          </p>
        ) : null}
        <p className="flex items-start gap-1.5 text-slate-600 text-sm">
          <IconMapPin
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-slate-400"
          />
          {place ? `${venue}, ${place.city}, ${place.state}` : venue}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
          <span className="font-semibold text-slate-900 text-sm tabular-nums">
            {formatMoney(session.price)}
          </span>
          {session.available === 0 ? (
            <Badge tone="danger">Full · waitlist</Badge>
          ) : null}
          <Link className={`${LINK} text-sm`} href={href}>
            View and register
          </Link>
        </div>
      </div>
    </li>
  );
}

function SessionList({ sessions }: { sessions: Session[] }) {
  const visible = sessions.slice(0, PREVIEW);
  const hidden = sessions.length - visible.length;
  return (
    <>
      <ul className="divide-y divide-slate-200">
        {visible.map((session) => (
          <SessionRow key={session.code} session={session} />
        ))}
      </ul>
      {hidden > 0 ? (
        <p>
          <Link className={LINK} href="/classes">
            See{" "}
            {pluralize(hidden, "more upcoming class", "more upcoming classes")}
          </Link>
        </p>
      ) : null}
    </>
  );
}

type Course = { slug: string; title: string };

/**
 * Splits classes into the page's focus courses and everything else, matching
 * each class by its course template the way the schedule query does.
 */
export function splitByFocus<T extends { courseSlug: string }>(
  location: CityPage,
  courses: Course[],
  sessions: T[]
) {
  const matches = (location.focusCourses ?? []).map(
    (key) => COURSE_CATALOG[key]
  );
  const focusSlugs = new Set(
    courses
      .filter((course) => matches.some((match) => matchesCourse(course, match)))
      .map((course) => course.slug)
  );
  const isFocus = (session: T) => focusSlugs.has(session.courseSlug);
  return {
    focus: sessions.filter(isFocus),
    other: sessions.filter((session) => !isFocus(session)),
  };
}

function NoLocalClasses({ label, name }: { label: string; name: string }) {
  return (
    <p>
      No public {label} are posted in {name} right now. New dates go on the{" "}
      <Link className={LINK} href="/classes">
        class schedule
      </Link>{" "}
      first, or{" "}
      <Link className={LINK} href="/group-training">
        book a private class
      </Link>{" "}
      for your group on a date you choose.
    </p>
  );
}

function FocusSchedule({
  courses,
  location,
  nearby,
  sessions,
}: {
  courses: Course[];
  location: CityPage;
  nearby: Session[];
  sessions: Session[];
}) {
  const name = locationName(location);
  const label = location.focusLabel ?? "classes";
  const { focus, other } = splitByFocus(location, courses, sessions);
  const closest = splitByFocus(location, courses, nearby).focus;
  return (
    <>
      {focus.length > 0 ? (
        <SessionList sessions={focus} />
      ) : (
        <>
          <NoLocalClasses label={label} name={name} />
          <p>
            Need a date sooner? Call{" "}
            <a className={LINK} href={BUSINESS.phone.href}>
              {BUSINESS.phone.display}
            </a>{" "}
            or{" "}
            <Link className={LINK} href="/contact">
              send a message
            </Link>{" "}
            with the course you need, and we'll tell you when the next one is
            scheduled. Course details:{" "}
            {FOCUS_COURSE_LINKS.map((course, index) => (
              <span key={course.href}>
                {index > 0 ? ", " : ""}
                <Link className={LINK} href={course.href}>
                  {course.label}
                </Link>
              </span>
            ))}
            .
          </p>
          {closest.length > 0 ? (
            <>
              <h3 className="font-semibold text-lg text-slate-900">
                Closest upcoming {label}
              </h3>
              <SessionList sessions={closest} />
            </>
          ) : null}
        </>
      )}
      {other.length > 0 ? (
        <>
          <h3 className="font-semibold text-lg text-slate-900">
            Other classes in {name}
          </h3>
          <SessionList sessions={other} />
        </>
      ) : null}
    </>
  );
}

function Schedule({
  courses,
  location,
  nearby,
  sessions,
}: {
  courses: Course[];
  location: CityPage;
  nearby: Session[];
  sessions: Session[] | null;
}) {
  const name = locationName(location);
  if (sessions === null) {
    return (
      <p>
        Live dates couldn't be loaded right now. See every upcoming date on the{" "}
        <Link className={LINK} href="/classes">
          class schedule
        </Link>
        .
      </p>
    );
  }
  if (location.focusCourses) {
    return (
      <FocusSchedule
        courses={courses}
        location={location}
        nearby={nearby}
        sessions={sessions}
      />
    );
  }
  if (sessions.length > 0) {
    return <SessionList sessions={sessions} />;
  }
  return (
    <>
      <NoLocalClasses label="classes" name={name} />
      {nearby.length > 0 ? (
        <>
          <h3 className="font-semibold text-lg text-slate-900">
            Closest upcoming classes
          </h3>
          <SessionList sessions={nearby} />
        </>
      ) : null}
    </>
  );
}

function Reviews({ reviews }: { reviews: ReviewQuote[] }) {
  return (
    <ClassPageSection title="What students say">
      <ul className="grid gap-4 sm:grid-cols-2">
        {reviews.map((review) => (
          <li key={review.author}>
            <figure className="h-full rounded-lg border border-slate-200 bg-slate-50 p-5">
              <blockquote className="text-slate-800">
                <p>“{review.quote}”</p>
              </blockquote>
              <figcaption className="mt-3 text-slate-600 text-sm">
                {review.author}, Google review
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>
      <p>
        <a
          className={LINK}
          href={BUSINESS.googleBusinessProfileUrl}
          rel="noopener noreferrer"
          target="_blank"
        >
          Read every review on Google
        </a>
      </p>
    </ClassPageSection>
  );
}

function Audiences({
  audiences,
  name,
}: {
  audiences: CardAudience[];
  name: string;
}) {
  return (
    <ClassPageSection title="Which CPR card do you need?">
      <p>
        Most people in {name} take CPR because a job, a school or a licensing
        agency asks for it. Here is the card each group usually needs.
      </p>
      <dl className="space-y-5">
        {audiences.map((audience) => (
          <div key={audience.who}>
            <dt className="font-semibold text-lg text-slate-900">
              {audience.who}
            </dt>
            <dd className="mt-1 space-y-1">
              <p>
                Usually needs:{" "}
                <Link className={LINK} href={audience.href}>
                  {audience.card}
                </Link>
              </p>
              <p>{audience.detail}</p>
            </dd>
          </div>
        ))}
      </dl>
    </ClassPageSection>
  );
}

export default function CityLandingPage({
  courses = [],
  location,
  nearby,
  others,
  sessions,
}: {
  /** Course templates behind the sessions, used to sort them by course. */
  courses?: Course[];
  location: CityPage;
  nearby: Session[];
  others: CityPage[];
  sessions: Session[] | null;
}) {
  const name = locationName(location);
  return (
    <div className="bg-white">
      <section className="border-slate-200 border-b bg-slate-50">
        <div className="mx-auto max-w-4xl px-4 pt-10 pb-10 sm:px-6 lg:px-8">
          <nav aria-label="Breadcrumb" className="mb-5 text-slate-600 text-sm">
            <ol className="flex flex-wrap gap-2">
              <li>
                <Link className="hover:text-primary" href="/">
                  Home
                </Link>
                <span aria-hidden="true" className="ml-2">
                  /
                </span>
              </li>
              <li>
                <Link className="hover:text-primary" href="/classes">
                  Classes
                </Link>
                <span aria-hidden="true" className="ml-2">
                  /
                </span>
              </li>
              <li aria-current="page" className="text-slate-900">
                {name}
              </li>
            </ol>
          </nav>
          <h1 className="mb-0 text-balance font-bold text-4xl text-slate-950 leading-tight md:text-5xl">
            {location.heading}
          </h1>
          <p className="mt-5 max-w-3xl text-lg text-slate-700 leading-8">
            {location.lede}
          </p>
          {location.highlights ? (
            <ul className="mt-5 flex flex-wrap gap-2">
              {location.highlights.map((highlight) => (
                <li key={highlight}>
                  <Badge tone="neutral">{highlight}</Badge>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-6 flex flex-wrap gap-3">
            <Button href="/classes">See all upcoming classes</Button>
            <Button href="/group-training" variant="outline">
              Book group training
            </Button>
          </div>
        </div>
      </section>

      <div className="mx-auto max-w-4xl space-y-8 px-4 py-14 sm:px-6 sm:py-16 lg:px-8">
        <ClassPageSection
          title={`Upcoming ${location.focusLabel ?? "classes"} in ${name}`}
        >
          <Schedule
            courses={courses}
            location={location}
            nearby={nearby}
            sessions={sessions}
          />
        </ClassPageSection>

        {location.reviews?.length ? (
          <Reviews reviews={location.reviews} />
        ) : null}

        {location.comparison ? (
          <ComparisonTable comparison={location.comparison} />
        ) : null}

        {location.audiences ? (
          <Audiences audiences={location.audiences} name={name} />
        ) : null}

        <ClassPageSection title={`Training in ${location.city}`}>
          {location.intro.map((paragraph) => (
            <p key={paragraph.slice(0, 40)}>{paragraph}</p>
          ))}
        </ClassPageSection>

        <ClassPageSection title={`Courses offered in ${name}`}>
          <ul className="space-y-3">
            {location.courses.map((course) => (
              <li key={course.href}>
                <Link className={LINK} href={course.href}>
                  {course.name}
                </Link>
                <span className="text-slate-700"> · {course.summary}</span>
              </li>
            ))}
          </ul>
        </ClassPageSection>

        <ClassPageSection title="Contact">
          {location.schema === "localBusiness" ? (
            <address className="not-italic">
              Taylored Instruction
              <br />
              {BUSINESS.address.placeName}
              <br />
              {formatBusinessAddress()}
            </address>
          ) : (
            <p>
              Taylored Instruction is based in downtown Vancouver, WA and
              teaches in {name} and the surrounding area.
            </p>
          )}
          <p>
            Phone:{" "}
            <a className={LINK} href={BUSINESS.phone.href}>
              {BUSINESS.phone.display}
            </a>
            <br />
            Email:{" "}
            <a className={LINK} href={`mailto:${BUSINESS.email}`}>
              {BUSINESS.email}
            </a>
            <br />
            Hours: {BUSINESS.hours.display}
          </p>
        </ClassPageSection>

        <ClassPageSection title={`Questions about classes in ${name}`}>
          {location.faqs.map((faq) => (
            <div key={faq.question}>
              <h3 className="mb-1 font-semibold text-lg text-slate-900">
                {faq.question}
              </h3>
              <p>{faq.answer}</p>
            </div>
          ))}
        </ClassPageSection>

        <ClassPageSection title="Other locations">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {others.map((other) => (
              <li key={other.slug}>
                <Link className={LINK} href={locationPath(other)}>
                  Classes in {locationName(other)}
                </Link>
              </li>
            ))}
          </ul>
        </ClassPageSection>
      </div>
    </div>
  );
}
