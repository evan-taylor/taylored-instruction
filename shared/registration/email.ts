import { createElement } from "react";
import {
  type PolicyNotice,
  policyNoticeWords,
} from "../../emails/components/layout";
import { renderEmailHtml } from "../../emails/components/render";
import { PHONE } from "../../emails/components/theme";
import TransactionalEmail, {
  REVIEW_PROMPT,
} from "../../emails/TransactionalEmail";
import { GOOGLE_REVIEW_URL } from "../../lib/business";
import { renderSubject } from "./domain";
import { EmailBody, emailBodyText } from "./email-body";

type EmailDetail = { label: string; value: string };
type EmailContent = {
  title: string;
  preview: string;
  paragraphs: string[];
  body?: string;
  variables?: Record<string, string>;
  details?: EmailDetail[];
  action?: { label: string; url: string };
  secondary?: { lead: string; label: string; url: string };
  review?: { label: string; url: string };
  note?: string;
  code?: string;
  policy?: PolicyNotice;
};

const PARAGRAPHS = /\n+/u;

/** Only web links are allowed in email actions. */
export function emailUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Email links must use HTTP or HTTPS");
  }
  return url.href;
}

export function emailParagraphs(body: string) {
  return body
    .split(PARAGRAPHS)
    .map((line) => line.trim())
    .filter(Boolean);
}

const AMOUNT_LABELS = new Set(["Payment waived", "Subtotal", "Sales tax"]);
const TOTAL_LABELS = new Set(["Total paid", "Invoice total"]);

/** Renders the shared transactional template with a plain-text twin. */
export function brandedEmail(content: EmailContent) {
  const details = content.details ?? [];
  const total = details.find(({ label }) => TOTAL_LABELS.has(label));
  const amounts = details.filter(({ label }) => AMOUNT_LABELS.has(label));
  const html = renderEmailHtml(
    createElement(TransactionalEmail, {
      title: content.title,
      preview: content.preview,
      paragraphs: content.paragraphs,
      body: content.body
        ? createElement(EmailBody, {
            body: content.body,
            variables: content.variables,
          })
        : undefined,
      code: content.code,
      amounts: total || amounts.length ? { rows: amounts, total } : undefined,
      action: content.action && {
        label: content.action.label,
        url: emailUrl(content.action.url),
      },
      secondary: content.secondary && {
        ...content.secondary,
        url: emailUrl(content.secondary.url),
      },
      review: content.review && {
        label: content.review.label,
        url: emailUrl(content.review.url),
      },
      details: details.filter(
        (detail) => detail !== total && !amounts.includes(detail)
      ),
      note: content.note,
      policy: content.policy && {
        ...content.policy,
        url: emailUrl(content.policy.url),
      },
    })
  );
  const policyWords = content.policy && policyNoticeWords(content.policy);
  const text = [
    content.title,
    ...content.paragraphs,
    content.body
      ? emailBodyText(content.body, content.variables ?? {})
      : undefined,
    content.code,
    ...details.map(({ label, value }) => `${label}: ${value}`),
    content.action
      ? `${content.action.label}: ${content.action.url}`
      : undefined,
    content.secondary
      ? `${content.secondary.lead} ${content.secondary.label}: ${content.secondary.url}`
      : undefined,
    content.review
      ? `${REVIEW_PROMPT} ${content.review.label}: ${content.review.url}`
      : undefined,
    content.note,
    content.policy && policyWords
      ? `${policyWords.before}cancellation policy${policyWords.after}\nCancellation policy: ${content.policy.url}`
      : undefined,
    `Questions? Reply to this email or call ${PHONE.label}.`,
    "Taylored Instruction LLC",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { html, text };
}

const INVITATION_PATH =
  /Register at (\/s\/[A-Za-z0-9_-]+#invitation=[A-Za-z0-9-]+)/u;
type RenderableJob = {
  body: string;
  subject: string;
  name: string;
  title: string;
  schedule: string;
  materials: { title: string; url: string | null }[];
  link?: { label: string; url: string };
  details: { label: string; value: string }[];
  category: string;
  calendar?: string;
  /** A scheduled step sent after the class ended. */
  afterClass?: boolean;
  policy?: PolicyNotice;
};
/**
 * Renders a queued job into a safe subject and HTML body with structural
 * details appended. The portal button lands on the sign-in form, which emails
 * a one-time code to the registered address.
 */
export function registrationEmail(job: RenderableJob, origin: string) {
  const portal = `${origin}/registrations`;
  const variables = {
    attendeeName: job.name,
    courseTitle: job.title,
    meetingDates: job.schedule,
    materials: job.materials
      .map((m) => `${m.title}: ${m.url ?? "Open portal"}`)
      .join("\n"),
    portalLink: portal,
  };
  const subject = renderSubject(job.subject, variables);
  const invitationPath = job.body.match(INVITATION_PATH)?.[1];
  const primaryAction = job.link
    ? { ...job.link, url: new URL(job.link.url, origin).href }
    : { label: "Open your registration portal", url: portal };
  if (invitationPath) {
    primaryAction.label = "Review your reserved opening";
    primaryAction.url = origin + invitationPath;
  }
  const details = [...job.details];
  if (job.schedule) {
    details.push({ label: "Your schedule", value: job.schedule });
  }
  if (job.materials.length) {
    details.push({
      label: "Ready in your portal",
      value: job.materials.map((m) => m.title).join("\n"),
    });
  }
  const headlines: Record<string, string> = {
    "Payment receipt": "Payment received",
    "Registration confirmed": "You’re registered",
    Invoice: "Your training invoice",
  };
  return {
    subject,
    ...brandedEmail({
      title: headlines[job.category] ?? subject,
      preview: `${job.title}. ${primaryAction.label}.`,
      paragraphs: [],
      body: job.body,
      variables,
      details,
      action: primaryAction,
      review:
        job.afterClass && GOOGLE_REVIEW_URL
          ? { label: "Leave us a Google review", url: GOOGLE_REVIEW_URL }
          : undefined,
      note: [
        job.calendar
          ? "Your calendar invitation is attached. Add it to your calendar to keep the class time and location handy."
          : "",
        "To open your portal, sign in with the email address you registered with. We’ll send a one-time code; no password needed.",
      ]
        .filter(Boolean)
        .join(" "),
      policy: job.policy,
    }),
  };
}

/** A waitlist email as the mailer claims it; paths are relative to the site. */
export type WaitlistMail =
  | {
      kind: "offer";
      name: string;
      course: string;
      schedule: string;
      registerPath: string;
      declinePath: string;
      holdUntil: string;
    }
  | {
      kind: "joined";
      name: string;
      course: string;
      schedule: string;
      classPath: string;
      offerWindow: string;
      closes: string;
    };

/**
 * Branded waitlist mail: the join confirmation explaining how offers work,
 * or a held seat with Register and Decline links.
 */
export function waitlistEmail(
  mail: WaitlistMail,
  subject: string,
  origin: string
) {
  const url = (path: string) => new URL(path, origin).href;
  const greeting = mail.name.split(" ")[0] || mail.name;
  const classDetails = [
    { label: "Class", value: mail.course },
    ...(mail.schedule
      ? [{ label: "Dates and location", value: mail.schedule }]
      : []),
  ];
  if (mail.kind === "joined") {
    return {
      subject,
      ...brandedEmail({
        title: "You’re on the waitlist",
        preview: `${mail.course}. We’ll email you if a seat opens.`,
        paragraphs: [
          `Hi ${greeting}, you’re on the waitlist for ${mail.course}. You don’t need to do anything else right now.`,
          `If a seat opens, we’ll email you at this address and hold the seat for you for ${mail.offerWindow}. Seats are offered one at a time in waitlist order. If the hold ends before you register, the seat goes to the next person.`,
          `Offers stop when registration closes on ${mail.closes}. A hold never runs past that time, so an offer made close to it is shorter.`,
        ],
        action: { label: "View class details", url: url(mail.classPath) },
        details: [
          ...classDetails,
          { label: "Seat hold", value: mail.offerWindow },
          { label: "Registration closes", value: mail.closes },
        ],
      }),
    };
  }
  const details = [
    ...classDetails,
    { label: "Seat held until", value: mail.holdUntil },
  ];
  return {
    subject,
    ...brandedEmail({
      title: "A seat opened up for you",
      preview: `${mail.course}. Your seat is held until ${mail.holdUntil}.`,
      paragraphs: [
        `Hi ${greeting}, a seat opened in ${mail.course} and we’re holding it for you until ${mail.holdUntil}.`,
        "Register before then and list yourself as an attendee with the email address this message was sent to. When the hold ends, the seat goes to the next person on the waitlist.",
      ],
      action: { label: "Register", url: url(mail.registerPath) },
      secondary: {
        lead: "Can’t make it?",
        label: "Decline this seat",
        url: url(mail.declinePath),
      },
      details,
      note: "If you decline, we’ll offer the seat to the next person right away.",
    }),
  };
}
