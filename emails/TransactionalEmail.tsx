import type { ReactNode } from "react";
import {
  Amounts,
  Code,
  type DetailRow,
  Details,
  Note,
  Paragraph,
  PrimaryButton,
  TextLink,
  Title,
} from "./components/blocks";
import { EmailLayout, type PolicyNotice } from "./components/layout";

export type TransactionalEmailProps = {
  title: string;
  preview: string;
  paragraphs: string[];
  body?: ReactNode;
  code?: string;
  amounts?: { rows: DetailRow[]; total?: DetailRow };
  action?: { label: string; url: string };
  /** A quieter link under the button, introduced by `lead`. */
  secondary?: { lead: string; label: string; url: string };
  review?: { label: string; url: string };
  details?: DetailRow[];
  note?: string;
  policy?: PolicyNotice;
  /** Opt-out link for reminder and marketing mail, and why they get it. */
  unsubscribe?: { url: string; reason: string };
};

export const REVIEW_PROMPT =
  "Enjoyed your class? A short review helps others find CPR training near them.";

/**
 * Sign-in codes, access links, and registration mail sent from Convex.
 * Rendered synchronously by `brandedEmail` in shared/registration/email.ts.
 */
export default function TransactionalEmail({
  title,
  preview,
  paragraphs,
  body,
  code,
  amounts,
  action,
  secondary,
  review,
  details,
  note,
  policy,
  unsubscribe,
}: TransactionalEmailProps) {
  return (
    <EmailLayout
      policy={policy}
      preview={preview}
      unsubscribeReason={unsubscribe?.reason}
      unsubscribeUrl={unsubscribe?.url}
    >
      <Title>{title}</Title>
      {body}
      {paragraphs.map((paragraph) => (
        <Paragraph key={paragraph}>{paragraph}</Paragraph>
      ))}
      {code ? <Code>{code}</Code> : null}
      {amounts ? <Amounts {...amounts} /> : null}
      {action ? (
        <PrimaryButton href={action.url}>{action.label}</PrimaryButton>
      ) : null}
      {secondary ? (
        <Paragraph>
          {secondary.lead}{" "}
          <TextLink href={secondary.url}>{secondary.label}</TextLink>
        </Paragraph>
      ) : null}
      {review ? (
        <Paragraph>
          {REVIEW_PROMPT} <TextLink href={review.url}>{review.label}</TextLink>
        </Paragraph>
      ) : null}
      {details?.length ? <Details rows={details} /> : null}
      {note ? <Note>{note}</Note> : null}
    </EmailLayout>
  );
}

TransactionalEmail.PreviewProps = {
  title: "You’re registered",
  preview: "BLS Provider (AHA). Open your registration portal.",
  paragraphs: [
    "Hi Jordan, your place is confirmed. Your class details are below. Please review your materials before class.",
  ],
  action: {
    label: "Open your registration portal",
    url: "https://tayloredinstruction.com/registrations",
  },
  details: [
    { label: "Course", value: "BLS Provider (AHA)" },
    { label: "Attendee", value: "Jordan Reyes" },
    {
      label: "Your schedule",
      value:
        "Saturday, November 14, 2026\n9:00 AM – 1:00 PM PST\n2101 E 4th Plain Blvd, Vancouver, WA",
    },
  ],
  note: "Your calendar invitation is attached.",
} satisfies TransactionalEmailProps;
