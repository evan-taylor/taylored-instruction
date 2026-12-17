import { createElement } from "react";
import { renderEmailHtml } from "../../emails/components/render";
import StaffRegistrationEmail from "../../emails/StaffRegistrationEmail";
import { type StaffNoticeMail, staffNoticeText } from "./staff-notice";

const REPLY_LINE = "Reply to this email to reach the purchaser.";

/**
 * The staff registration email in the branded template, with absolute admin
 * links. Without the order's details it falls back to the stored body.
 */
export function staffNoticeEmail(
  notice: {
    subject: string;
    body: string;
    links: { label: string; url: string }[];
    mail?: StaffNoticeMail;
  },
  origin: string
) {
  const links = notice.links.map((link) => ({
    label: link.label,
    url: new URL(link.url, origin).toString(),
  }));
  const body = notice.mail ? staffNoticeText(notice.mail) : notice.body;
  const text = [
    body,
    "",
    ...links.map((link) => `${link.label}: ${link.url}`),
    "",
    REPLY_LINE,
    "Taylored Instruction LLC",
  ].join("\n");
  const html = renderEmailHtml(
    createElement(StaffRegistrationEmail, {
      preview: notice.subject,
      mail: notice.mail,
      body: notice.body,
      links,
    })
  );
  return { subject: notice.subject, text, html };
}
