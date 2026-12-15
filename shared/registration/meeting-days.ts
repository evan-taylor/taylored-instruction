type Meeting = { start: number };

const INTL_SPACES = /[\u2009\u202f]/gu;

export type MeetingDay = {
  /** "YYYY-MM-DD" in the session's zone. */
  date: string;
  /** Earliest meeting start on that day. */
  start: number;
  /** 1-based position among the session's class days. */
  day: number;
  days: number;
};

/** "YYYY-MM-DD" for an instant in the given zone. */
export function dayKey(ms: number, timeZone?: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/**
 * One entry per local day a session meets on, keyed by each meeting's start
 * so a meeting that runs past midnight stays on the day it begins.
 */
export function meetingDays(meetings: Meeting[], timeZone: string) {
  const firsts = new Map<string, number>();
  for (const { start } of meetings) {
    const date = dayKey(start, timeZone);
    firsts.set(date, Math.min(start, firsts.get(date) ?? start));
  }
  const dates = [...firsts.keys()].sort();
  return dates.map(
    (date, index): MeetingDay => ({
      date,
      start: firsts.get(date) ?? 0,
      day: index + 1,
      days: dates.length,
    })
  );
}

export function meetsOn(meetings: Meeting[], timeZone: string, date: string) {
  return meetings.some(({ start }) => dayKey(start, timeZone) === date);
}

/** "Jan 8 – 10, 2027" across a session's first and last class days. */
export function dateSpan(meetings: Meeting[], timeZone: string) {
  const starts = meetings.map((m) => m.start);
  if (!starts.length) {
    return "";
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: "numeric",
  })
    .formatRange(Math.min(...starts), Math.max(...starts))
    .replace(INTL_SPACES, " ");
}
