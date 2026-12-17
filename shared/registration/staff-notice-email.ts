import { escapeHtml } from "./domain";

type StaffNotice = {
  subject: string;
  body: string;
  links: { label: string; url: string }[];
};

/**
 * The staff registration email: plain text with absolute admin links, and
 * the same lines as minimal HTML so mail clients link them.
 */
export function staffNoticeEmail(notice: StaffNotice, origin: string) {
  const links = notice.links.map((link) => ({
    label: link.label,
    url: new URL(link.url, origin).toString(),
  }));
  const text = [
    notice.body,
    "",
    ...links.map((link) => `${link.label}: ${link.url}`),
    "",
    "Reply to this email to reach the purchaser.",
  ].join("\n");
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">',
    `<p style="white-space:pre-wrap;margin:0 0 16px">${escapeHtml(notice.body)}</p>`,
    ...links.map(
      (link) =>
        `<p style="margin:0 0 4px">${escapeHtml(link.label)}: <a href="${escapeHtml(link.url)}">${escapeHtml(link.url)}</a></p>`
    ),
    '<p style="margin:16px 0 0;color:#555">Reply to this email to reach the purchaser.</p>',
    "</div>",
  ].join("");
  return { subject: notice.subject, text, html };
}
