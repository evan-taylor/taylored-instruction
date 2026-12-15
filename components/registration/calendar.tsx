"use client";
import {
  IconChevronLeftMedium,
  IconChevronRightMedium,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
  dateSpan,
  dayKey,
  type MeetingDay,
  meetingDays,
} from "@/shared/registration/meeting-days";
import { formatTime, formatWeekday } from "./format";

type CalendarSession = {
  code: string;
  title: string;
  timeZone: string;
  meetings: { start: number }[];
};

type CalendarEntry = MeetingDay & { session: CalendarSession; span: string };

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function monthKey(month: Date, day: number) {
  return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function NavButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 shadow-xs transition-colors hover:bg-slate-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30"
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}

function entryLabel({ session, start, day, days, span }: CalendarEntry) {
  const when = `${formatWeekday(start, session.timeZone)} at ${formatTime(start, session.timeZone)}`;
  return days > 1
    ? `${session.title}, day ${day} of ${days}, ${when}. Runs ${span}.`
    : `${session.title}, ${when}`;
}

function DayCell({
  day,
  entries,
  today,
}: {
  day: number;
  entries: CalendarEntry[];
  today: boolean;
}) {
  return (
    <div
      className={cn(
        "min-h-24 border-slate-100 border-t border-l p-1.5 sm:min-h-28",
        today && "bg-primary/5"
      )}
    >
      <span
        className={cn(
          "inline-flex h-6 w-6 items-center justify-center rounded-full font-medium text-xs",
          today ? "bg-primary text-white" : "text-slate-600"
        )}
      >
        {day}
      </span>
      <ul className="mt-1 list-none space-y-1 p-0">
        {entries.map((entry) => (
          <li key={entry.session.code}>
            <Link
              aria-label={entryLabel(entry)}
              className="block rounded-md bg-primary/10 px-1.5 py-1.5 font-medium text-primary text-xs leading-tight hover:bg-primary/20"
              href={`/s/${entry.session.code}`}
              title={entryLabel(entry)}
            >
              <span className="block truncate sm:line-clamp-2 sm:whitespace-normal">
                <span className="mr-1 hidden text-primary/70 tabular-nums sm:inline">
                  {formatTime(entry.start, entry.session.timeZone)}
                </span>
                {entry.session.title}
              </span>
              {entry.days > 1 ? (
                <span className="block truncate font-normal text-primary/70">
                  <span className="sm:hidden">
                    {entry.day}/{entry.days}
                  </span>
                  <span className="hidden sm:inline">
                    Day {entry.day} of {entry.days}
                  </span>
                </span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SessionCalendar({ sessions }: { sessions: CalendarSession[] }) {
  const [offset, setOffset] = useState(0);
  const now = new Date();
  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const count = new Date(
    month.getFullYear(),
    month.getMonth() + 1,
    0
  ).getDate();
  const leading = month.getDay();
  const total = Math.ceil((leading + count) / 7) * 7;
  const cells = Array.from({ length: total }, (_, i) => i - leading + 1);
  const todayKey = dayKey(now.getTime());
  const byDay = new Map<string, CalendarEntry[]>();
  for (const session of sessions) {
    const span = dateSpan(session.meetings, session.timeZone);
    for (const day of meetingDays(session.meetings, session.timeZone)) {
      const entries = byDay.get(day.date) ?? [];
      entries.push({ ...day, session, span });
      byDay.set(day.date, entries);
    }
  }
  for (const entries of byDay.values()) {
    entries.sort((a, b) => a.start - b.start);
  }
  return (
    <section
      aria-label="Monthly class calendar"
      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <NavButton label="Previous month" onClick={() => setOffset(offset - 1)}>
          <IconChevronLeftMedium aria-hidden="true" className="h-4 w-4" />
        </NavButton>
        <h2 className="font-semibold text-base text-slate-900">
          {month.toLocaleString("en-US", { month: "long", year: "numeric" })}
        </h2>
        <NavButton label="Next month" onClick={() => setOffset(offset + 1)}>
          <IconChevronRightMedium aria-hidden="true" className="h-4 w-4" />
        </NavButton>
      </div>
      <div className="grid grid-cols-7 border-slate-200 border-t bg-slate-50 text-center">
        {WEEKDAYS.map((day) => (
          <p
            className="py-2 font-medium text-slate-500 text-xs uppercase tracking-wide"
            key={day}
          >
            {day}
          </p>
        ))}
      </div>
      <div className="grid grid-cols-7 border-slate-100 border-r border-b">
        {cells.map((day) => {
          if (day < 1 || day > count) {
            return (
              <div
                className="min-h-24 border-slate-100 border-t border-l bg-slate-50/50 sm:min-h-28"
                key={`pad-${day}`}
              />
            );
          }
          const key = monthKey(month, day);
          return (
            <DayCell
              day={day}
              entries={byDay.get(key) ?? []}
              key={key}
              today={key === todayKey}
            />
          );
        })}
      </div>
      <p className="px-4 py-3 text-slate-500 text-xs">
        Dates use each class’s local time zone. Load more classes below to
        include additional results.
      </p>
    </section>
  );
}
