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
import { attributedUrl, type EmailAttribution } from "../email-attribution";
import type { CreditMail } from "./credit";
import { formatMoney, renderSubject } from "./domain";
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
  unsubscribe?: { url: string; reason: string };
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
      unsubscribe: content.unsubscribe && {
        ...content.unsubscribe,
        url: emailUrl(content.unsubscribe.url),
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
    content.unsubscribe
      ? `${content.unsubscribe.reason} Unsubscribe from reminder and marketing emails: ${content.unsubscribe.url}`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { html, text };
}

/** Mail to people who asked about a class; they have no registration or portal yet. */
const PROSPECT_CATEGORIES = new Set([
  "Class request",
  "Class request received",
  "Class now open",
]);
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
  secondary?: { lead: string; label: string; url: string };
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
  const prospect = PROSPECT_CATEGORIES.has(job.category);
  const details = [...job.details];
  if (job.schedule) {
    details.push({
      label: prospect ? "Schedule" : "Your schedule",
      value: job.schedule,
    });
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
      secondary: job.secondary,
      review:
        job.afterClass && GOOGLE_REVIEW_URL
          ? { label: "Leave us a Google review", url: GOOGLE_REVIEW_URL }
          : undefined,
      note: [
        job.calendar
          ? "Your calendar invitation is attached. Add it to your calendar to keep the class time and location handy."
          : "",
        prospect
          ? ""
          : "To open your portal, sign in with the email address you registered with. We’ll send a one-time code; no password needed.",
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
      when: string;
    }
  | {
      kind: "joined";
      name: string;
      course: string;
      schedule: string;
      classPath: string;
      offerWindow: string;
      closes: string;
      when: string;
    };

/**
 * Branded waitlist mail: the join confirmation, or a held seat with Register
 * and Decline links.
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
          `Hi ${greeting}, you’re on the waitlist for ${mail.course} ${mail.when}.`,
          `If a seat opens, we’ll email you and hold it for ${mail.offerWindow}.`,
          `Waitlist offers end when registration closes on ${mail.closes}.`,
        ],
        action: { label: "View class details", url: url(mail.classPath) },
        details: classDetails,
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
        `Hi ${greeting}, a seat opened up in ${mail.course} ${mail.when}. We’re holding it for you until ${mail.holdUntil}.`,
        "To take it, register before then and add yourself as an attendee using this email address.",
      ],
      action: { label: "Register", url: url(mail.registerPath) },
      secondary: {
        lead: "Can’t make it?",
        label: "Decline this seat",
        url: url(mail.declinePath),
      },
      details,
    }),
  };
}

/** A student's online-course link, pasted by staff, as the mailer claims it. */
export type OnlineAccessMail = {
  name: string;
  provider: string;
  course: string;
  url: string;
  schedule: string;
  when: string;
};

/** The one email that tells a student their online course link is ready. */
export function onlineAccessEmail(mail: OnlineAccessMail, subject: string) {
  const greeting = mail.name.split(" ")[0] || mail.name;
  const finish = mail.when
    ? `Please finish it before your skills session ${mail.when}.`
    : "Please finish it before your skills session.";
  return {
    subject,
    ...brandedEmail({
      title: `Your ${mail.provider} online course is ready`,
      preview: `${mail.course}. Finish the online course before your skills session.`,
      paragraphs: [
        `Hi ${greeting}, we’ve enrolled you with ${mail.provider}. Your online course for ${mail.course} is ready.`,
        finish,
      ],
      action: { label: "Start the online course", url: mail.url },
      details: [
        { label: "Class", value: mail.course },
        ...(mail.schedule
          ? [{ label: "Skills session", value: mail.schedule }]
          : []),
      ],
    }),
  };
}

function creditWords(mail: CreditMail) {
  const amount = formatMoney(mail.balance);
  const until = mail.expires ? ` It expires on ${mail.expires}.` : "";
  const from = mail.refundOf
    ? `We refunded your payment for ${mail.refundOf} as account credit.`
    : "We added account credit for you.";
  return {
    issued: {
      title: `You have ${amount} in credit`,
      lead: `${from} You can spend it on any class or self-paced course.`,
    },
    updated: {
      title: `Your credit is now ${amount}`,
      lead: `We updated your account credit. You have ${amount} to spend on any class or self-paced course.`,
    },
    reminder: {
      title: `Your ${amount} in credit expires soon`,
      lead: `You still have ${amount} to spend on any class or self-paced course.${until}`,
    },
  };
}

/** Tells someone about account credit they hold and how to spend it. */
export function creditEmail(mail: CreditMail, subject: string, origin: string) {
  if (mail.event === "voided") {
    return {
      subject,
      ...brandedEmail({
        title: "Your credit was canceled",
        preview: `Credit code ${mail.code} can no longer be used.`,
        paragraphs: [
          `Credit code ${mail.code} was canceled and can no longer be used at checkout.`,
          "If you weren’t expecting this, reply to this email and we’ll look into it.",
        ],
      }),
    };
  }
  if (mail.balance === 0) {
    return {
      subject,
      ...brandedEmail({
        title: "Your credit is now $0.00",
        preview: `Credit code ${mail.code} has nothing left on it.`,
        paragraphs: [
          `We updated your account credit. Credit code ${mail.code} has nothing left to spend.`,
          "If you weren’t expecting this, reply to this email and we’ll look into it.",
        ],
      }),
    };
  }
  const words = creditWords(mail)[mail.event];
  return {
    subject,
    ...brandedEmail({
      title: words.title,
      preview: `Use it on any class.${mail.expires ? ` Expires ${mail.expires}.` : ""}`,
      paragraphs: [
        words.lead,
        "To use it, sign in with this email address when you register and it comes off your total. Or enter this code at checkout without signing in:",
      ],
      code: mail.code,
      action: { label: "Find a class", url: new URL("/classes", origin).href },
      details: [
        { label: "Credit", value: formatMoney(mail.balance) },
        { label: "Expires", value: mail.expires ?? "Never" },
      ],
      note: "If a class costs less than your credit, the rest stays on your account. Anyone with this code can spend the credit, so keep it private.",
    }),
  };
}

/** A finish-your-registration email as the mailer claims it. */
export type RecoveryMail = {
  firstName: string;
  email: string;
  course: string;
  schedule: string;
  registerPath: string;
  when: string;
  unsubscribeToken: string;
};

/**
 * The one follow-up to someone who entered their email on a class's
 * registration form and left before paying. The link fills their email back
 * in from the URL fragment, which never reaches the server or analytics, so
 * the campaign tags go on before it.
 */
export function recoveryEmail(
  mail: RecoveryMail,
  subject: string,
  origin: string,
  attribution: EmailAttribution
) {
  const greeting = mail.firstName ? `Hi ${mail.firstName}` : "Hi";
  const register = `${attributedUrl(new URL(mail.registerPath, origin).href, attribution, origin)}#email=${encodeURIComponent(mail.email)}`;
  const unsubscribeUrl = `${origin}/unsubscribe?token=${encodeURIComponent(mail.unsubscribeToken)}`;
  return {
    subject,
    unsubscribeUrl,
    ...brandedEmail({
      title: "Finish your registration",
      preview: `${mail.course}. Seats are still available.`,
      paragraphs: [
        `${greeting}, you started registering for ${mail.course} ${mail.when} but didn’t finish.`,
        "Seats are still available. Your seat is confirmed once you pay.",
      ],
      action: { label: "Finish registering", url: register },
      details: [
        { label: "Class", value: mail.course },
        ...(mail.schedule
          ? [{ label: "Dates and location", value: mail.schedule }]
          : []),
      ],
      unsubscribe: {
        url: unsubscribeUrl,
        reason:
          "You’re receiving this because you started registering for this class.",
      },
    }),
  };
}
