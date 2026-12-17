import { createElement } from "react";
import ClassRequestEmail from "../../emails/ClassRequestEmail";
import { renderEmailHtml } from "../../emails/components/render";
import type { ClassRequestMail } from "./class-interest";
import { formatPhone } from "./phone";

/** The staff email for a class request, with an absolute admin link. */
export function classRequestEmail(
  mail: ClassRequestMail,
  subject: string,
  link: { label: string; url: string },
  origin: string
) {
  const action = { label: link.label, url: new URL(link.url, origin).href };
  const text = [
    "New class request",
    `${mail.name} wants ${mail.course}.`,
    mail.unmatched
      ? "No published course matches this page yet. The request counts toward the next class that does."
      : "",
    mail.notes ? `Notes: ${mail.notes}` : "",
    [
      `Email: ${mail.email}`,
      mail.phone ? `Phone: ${formatPhone(mail.phone)}` : "",
      `People: ${mail.headcount}`,
      `Timeframe: ${mail.timeframe}`,
      `Location: ${mail.location || "Not provided"}`,
    ]
      .filter(Boolean)
      .join("\n"),
    `${action.label}: ${action.url}`,
    "Taylored Instruction LLC",
  ]
    .filter(Boolean)
    .join("\n\n");
  const html = renderEmailHtml(
    createElement(ClassRequestEmail, { ...mail, preview: subject, action })
  );
  return { subject, text, html };
}
