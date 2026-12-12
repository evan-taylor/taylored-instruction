import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import { doc } from "convex-helpers/validators";
import { ADMIN_EMAILS } from "../shared/adminEmails";
import { matchesCourse } from "../shared/registration/catalog";
import {
  courseMatch,
  interestStatus,
  interestTimeframe,
  OPEN_INTEREST,
  timeframeLabel,
} from "../shared/registration/class-interest";
import { effective, email } from "../shared/registration/domain";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { audit, enqueue, hash, rate, staff } from "./registrationHelpers";
import schema from "./schema";

const MAX_TEXT = 2000;
const MAX_NAME = 200;
const MAX_HEADCOUNT = 100;
const MAX_MATCH_TERMS = 20;
/** Requests one address may send per rate window. */
const PER_EMAIL = 5;
/** Requests the whole site accepts per rate window, against address-rotating bots. */
const SITEWIDE = 60;
/** Interest is a short list per course; this bounds every scan. */
const SCAN = 500;
const ADMIN_PATH = "/admin/groups?tab=interest";

type Interest = Doc<"registrationClassInterest">;
type Match = Infer<typeof courseMatch>;

function text(value: string, label: string, max = MAX_TEXT, required = false) {
  const trimmed = value.trim();
  if (required && !trimmed) {
    throw new ConvexError(`${label} is required`);
  }
  if (trimmed.length > max) {
    throw new ConvexError(`${label} is too long`);
  }
  return trimmed;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function address(value: string) {
  const trimmed = value.trim();
  if (trimmed.length > 254 || !EMAIL_SHAPE.test(trimmed)) {
    throw new ConvexError("Enter a valid email address");
  }
  return email(trimmed);
}

function boundedMatch(match: Match): Match {
  const terms = [...match.slugs, ...match.keywords, ...(match.exclude ?? [])];
  if (
    terms.length > MAX_MATCH_TERMS * 3 ||
    terms.some((term) => term.length > MAX_NAME)
  ) {
    throw new ConvexError("Unknown course");
  }
  return match;
}

/**
 * The course a request is for. A course page names its template; a marketing
 * page sends its match, which links the request when exactly one open course
 * fits and otherwise keeps the match so the next fitting class finds it.
 */
async function target(
  ctx: MutationCtx,
  args: {
    courseId?: Id<"registrationCourses">;
    courseSlug?: string;
    page?: { name: string; match: Match };
  }
) {
  const { courseId, courseSlug } = args;
  if (courseId !== undefined || courseSlug !== undefined) {
    const course = courseId
      ? await ctx.db.get(courseId)
      : await ctx.db
          .query("registrationCourses")
          .withIndex("by_slug", (q) => q.eq("slug", courseSlug ?? ""))
          .first();
    if (
      course?.publication !== "published" ||
      course.delivery !== "scheduled"
    ) {
      throw new ConvexError("This course isn’t available");
    }
    return {
      subject: course._id,
      courseId: course._id,
      courseTitle: course.title,
    };
  }
  if (!args.page) {
    throw new ConvexError("Choose a course");
  }
  const name = text(args.page.name, "Course", MAX_NAME, true);
  const match = boundedMatch(args.page.match);
  const courses = await ctx.db
    .query("registrationCourses")
    .withIndex("by_publication_and_delivery", (q) =>
      q.eq("publication", "published").eq("delivery", "scheduled")
    )
    .take(SCAN);
  const fits = courses.filter(
    (c) => c.enrollmentOpen && matchesCourse(c, match)
  );
  const [only] = fits;
  if (fits.length === 1 && only) {
    return { subject: only._id, courseId: only._id, courseTitle: only.title };
  }
  return { subject: `page:${name.toLowerCase()}`, courseTitle: name, match };
}

function firstName(name: string) {
  return name.split(" ")[0] ?? name;
}

/** Tells staff about the request and confirms it to the requester. */
async function announce(ctx: MutationCtx, row: Interest) {
  const now = Date.now();
  await enqueue(ctx, {
    key: `class-interest:${row._id}:${now}`,
    kind: "email",
    recipient: process.env.REGISTRATION_ADMIN_EMAIL ?? ADMIN_EMAILS[0],
    subject: `Class request: ${row.courseTitle}`,
    body: [
      `${row.name} (${row.email}) wants ${row.courseTitle}.`,
      `People: ${row.headcount}`,
      `Timeframe: ${timeframeLabel(row.timeframe)}`,
      row.location ? `Location: ${row.location}` : "",
      row.phone ? `Phone: ${row.phone}` : "",
      row.notes ? `Notes: ${row.notes}` : "",
      row.courseId
        ? ""
        : "No published course matches this page yet. The request counts toward the next class that does.",
    ]
      .filter(Boolean)
      .join("\n"),
    due: now,
    link: { label: "Open class requests", url: ADMIN_PATH },
  });
  await enqueue(ctx, {
    key: `class-interest-received:${row._id}:${now}`,
    kind: "email",
    recipient: row.email,
    subject: `We got your request for ${row.courseTitle}`,
    body: [
      `Hi ${firstName(row.name)},`,
      `Thanks for asking about ${row.courseTitle}. We’ll email you when a class is scheduled, and we may reach out sooner to find a date that works.`,
    ].join("\n"),
    due: now,
    link: { label: "See open classes", url: "/classes" },
  });
}

export const submit = mutation({
  args: {
    courseId: v.optional(v.id("registrationCourses")),
    courseSlug: v.optional(v.string()),
    page: v.optional(v.object({ name: v.string(), match: courseMatch })),
    name: v.string(),
    email: v.string(),
    phone: v.string(),
    timeframe: v.optional(interestTimeframe),
    location: v.string(),
    headcount: v.number(),
    notes: v.string(),
    /** Honeypot: people never see this field, so anything in it is a bot. */
    website: v.string(),
  },
  returns: v.union(v.literal("received"), v.literal("repeated")),
  handler: async (ctx, args) => {
    if (args.website.trim()) {
      return "received";
    }
    const contact = address(args.email);
    await rate(ctx, `class-interest:${contact}`, PER_EMAIL);
    await rate(ctx, "class-interest", SITEWIDE);
    if (
      !Number.isInteger(args.headcount) ||
      args.headcount < 1 ||
      args.headcount > MAX_HEADCOUNT
    ) {
      throw new ConvexError(
        `Enter between 1 and ${MAX_HEADCOUNT} people. For larger groups, request group training.`
      );
    }
    const details = {
      name: text(args.name, "Name", MAX_NAME, true),
      email: contact,
      phone: text(args.phone, "Phone", MAX_NAME),
      timeframe: args.timeframe,
      location: text(args.location, "Location", MAX_NAME),
      headcount: args.headcount,
      notes: text(args.notes, "Notes"),
    };
    const course = await target(ctx, args);
    const now = Date.now();
    const existing = await ctx.db
      .query("registrationClassInterest")
      .withIndex("by_subject_and_email", (q) =>
        q.eq("subject", course.subject).eq("email", contact)
      )
      .first();
    if (existing && OPEN_INTEREST.includes(existing.status)) {
      await audit(
        ctx,
        "guest",
        "class-interest-repeated",
        existing._id,
        course.courseTitle
      );
      return "repeated";
    }
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...details,
        status: "new",
        updatedAt: now,
      });
    }
    const id =
      existing?._id ??
      (await ctx.db.insert("registrationClassInterest", {
        ...course,
        ...details,
        status: "new",
        internalNotes: "",
        notifiedSessions: [],
        updatedAt: now,
      }));
    const row = await ctx.db.get(id);
    if (row) {
      await announce(ctx, row);
    }
    await audit(ctx, "guest", "class-interest", id, course.courseTitle);
    return "received";
  },
});

export const list = query({
  args: {
    status: v.optional(interestStatus),
    courseId: v.optional(v.id("registrationCourses")),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(doc(schema, "registrationClassInterest")),
  handler: async (ctx, args) => {
    await staff(ctx);
    const { status, courseId } = args;
    if (courseId) {
      return await ctx.db
        .query("registrationClassInterest")
        .withIndex("by_courseId_and_status", (q) =>
          status
            ? q.eq("courseId", courseId).eq("status", status)
            : q.eq("courseId", courseId)
        )
        .order("desc")
        .paginate(args.paginationOpts);
    }
    if (status) {
      return await ctx.db
        .query("registrationClassInterest")
        .withIndex("by_status", (q) => q.eq("status", status))
        .order("desc")
        .paginate(args.paginationOpts);
    }
    return await ctx.db
      .query("registrationClassInterest")
      .order("desc")
      .paginate(args.paginationOpts);
  },
});

const courseCount = v.object({
  subject: v.string(),
  courseId: v.optional(v.id("registrationCourses")),
  courseTitle: v.string(),
  new: v.number(),
  contacted: v.number(),
  scheduled: v.number(),
  closed: v.number(),
  /** Seats the open requests ask for. */
  people: v.number(),
});

/** Request counts per course, busiest first. */
export const summary = query({
  args: {},
  returns: v.array(courseCount),
  handler: async (ctx) => {
    await staff(ctx);
    const rows = await ctx.db.query("registrationClassInterest").collect();
    const counts = new Map<string, Infer<typeof courseCount>>();
    for (const row of rows) {
      const entry = counts.get(row.subject) ?? {
        subject: row.subject,
        courseId: row.courseId,
        courseTitle: row.courseTitle,
        new: 0,
        contacted: 0,
        scheduled: 0,
        closed: 0,
        people: 0,
      };
      entry[row.status] += 1;
      if (OPEN_INTEREST.includes(row.status)) {
        entry.people += row.headcount;
      }
      counts.set(row.subject, entry);
    }
    return [...counts.values()].sort(
      (a, b) =>
        b.new + b.contacted - (a.new + a.contacted) ||
        a.courseTitle.localeCompare(b.courseTitle)
    );
  },
});

/** Staff edits. Omitted fields keep their stored value. */
export const update = mutation({
  args: {
    id: v.id("registrationClassInterest"),
    status: v.optional(interestStatus),
    internalNotes: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const row = await ctx.db.get(args.id);
    if (!row) {
      throw new ConvexError("Request not found");
    }
    const status = args.status ?? row.status;
    await ctx.db.patch(row._id, {
      status,
      internalNotes:
        args.internalNotes === undefined
          ? row.internalNotes
          : text(args.internalNotes, "Internal notes", 5000),
      contactedAt:
        status === "contacted" && row.status !== "contacted"
          ? Date.now()
          : row.contactedAt,
      updatedAt: Date.now(),
    });
    await audit(
      ctx,
      actor.userId,
      "class-interest-updated",
      row._id,
      `${row.status} -> ${status}`
    );
    return null;
  },
});

/** A session people could register for right now. */
function announceable(
  session: Doc<"registrationSessions">,
  course: Doc<"registrationCourses"> | null
): course is Doc<"registrationCourses"> {
  return (
    session.publication === "published" &&
    session.visibility === "public" &&
    session.state === "open" &&
    course?.publication === "published" &&
    course.delivery === "scheduled" &&
    course.enrollmentOpen &&
    Date.now() <
      session.firstStart -
        effective(course.settings, session.overrides).cutoffMinutes * 60_000
  );
}

/**
 * Open requests this session answers and that weren't emailed about it yet:
 * the course's own, plus page requests whose match fits the course.
 */
async function waiting(
  ctx: QueryCtx,
  session: Doc<"registrationSessions">,
  course: Doc<"registrationCourses">
) {
  const [linked, unlinked] = await Promise.all(
    [course._id, undefined].map(async (courseId) =>
      (
        await Promise.all(
          OPEN_INTEREST.map((status) =>
            ctx.db
              .query("registrationClassInterest")
              .withIndex("by_courseId_and_status", (q) =>
                q.eq("courseId", courseId).eq("status", status)
              )
              .collect()
          )
        )
      ).flat()
    )
  );
  return [
    ...(linked ?? []),
    ...(unlinked ?? []).filter(
      (row) => row.match && matchesCourse(course, row.match)
    ),
  ].filter((row) => !row.notifiedSessions.includes(session._id));
}

async function promptFor(
  ctx: QueryCtx,
  session: Doc<"registrationSessions"> | null
) {
  const course = session ? await ctx.db.get(session.courseId) : null;
  if (!(session && announceable(session, course))) {
    return null;
  }
  return { session, course, rows: await waiting(ctx, session, course) };
}

/**
 * How many people asked for this session's course and haven't heard about
 * it. Staff see it after publishing; nothing is sent until they confirm.
 */
export const sessionPrompt = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.union(
    v.object({
      count: v.number(),
      people: v.number(),
      courseTitle: v.string(),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    await staff(ctx);
    const found = await promptFor(ctx, await ctx.db.get(args.sessionId));
    if (!found) {
      return null;
    }
    const recipients = new Set(found.rows.map((row) => row.email));
    return {
      count: recipients.size,
      people: found.rows.reduce((sum, row) => sum + row.headcount, 0),
      courseTitle: found.course.title,
    };
  },
});

/**
 * Emails everyone waiting on this course that a class is open, once per
 * address, and marks their requests contacted.
 */
export const notifyInterested = mutation({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.number(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const found = await promptFor(ctx, await ctx.db.get(args.sessionId));
    if (!found) {
      throw new ConvexError("Publish this session publicly before emailing");
    }
    const { session, course, rows } = found;
    const now = Date.now();
    const first = new Map(rows.map((row) => [row.email, row]));
    const recipients = [...first.values()];
    await Promise.all([
      ...recipients.map(async (row) =>
        enqueue(ctx, {
          key: `class-open:${session._id}:${await hash(row.email)}`,
          kind: "email",
          recipient: row.email,
          subject: `A ${course.title} class is now open`,
          body: [
            `Hi ${firstName(row.name)},`,
            `You asked us to let you know when we scheduled ${course.title}. A class is open for registration now, and the schedule is below.`,
          ].join("\n"),
          due: now,
          sessionId: session._id,
          link: { label: "View class and register", url: `/s/${session.code}` },
        })
      ),
      ...rows.map((row) =>
        ctx.db.patch(row._id, {
          status: "contacted" as const,
          contactedAt: now,
          notifiedSessions: [...row.notifiedSessions, session._id],
          updatedAt: now,
        })
      ),
    ]);
    await audit(
      ctx,
      actor.userId,
      "class-interest-notified",
      session._id,
      `${recipients.length} emailed about ${session.title}`
    );
    return recipients.length;
  },
});
