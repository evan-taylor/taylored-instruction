import { formatPhone, phoneHref } from "../shared/registration/phone";
import {
  type DetailRow,
  Details,
  Paragraph,
  PrimaryButton,
  Quote,
  TextLink,
  Title,
} from "./components/blocks";
import { EmailLayout, FooterText } from "./components/layout";

export type ClassRequestEmailProps = {
  preview: string;
  name: string;
  email: string;
  phone?: string;
  course: string;
  headcount: number;
  timeframe: string;
  location?: string;
  notes?: string;
  /** No published course matched the page the request came from. */
  unmatched: boolean;
  action: { label: string; url: string };
};

/** Tells staff someone asked for a class that has no dates yet. */
export default function ClassRequestEmail({
  preview,
  name,
  email,
  phone,
  course,
  headcount,
  timeframe,
  location,
  notes,
  unmatched,
  action,
}: ClassRequestEmailProps) {
  const rows: DetailRow[] = [
    {
      label: "Email",
      value: <TextLink href={`mailto:${email}`}>{email}</TextLink>,
    },
  ];
  if (phone) {
    rows.push({
      label: "Phone",
      value: <TextLink href={phoneHref(phone)}>{formatPhone(phone)}</TextLink>,
    });
  }
  rows.push(
    { label: "People", value: String(headcount) },
    { label: "Timeframe", value: timeframe },
    { label: "Location", value: location || "Not provided" }
  );
  return (
    <EmailLayout
      footer={
        <FooterText>
          Sent to staff when someone requests a class on
          tayloredinstruction.com.
        </FooterText>
      }
      preview={preview}
    >
      <Title>New class request</Title>
      <Paragraph>
        {name} wants {course}.
        {unmatched
          ? " No published course matches this page yet. The request counts toward the next class that does."
          : ""}
      </Paragraph>
      {notes ? <Quote>{notes}</Quote> : null}
      <Details rows={rows} />
      <PrimaryButton href={action.url}>{action.label}</PrimaryButton>
    </EmailLayout>
  );
}

ClassRequestEmail.PreviewProps = {
  preview: "Class request: BLS Provider",
  name: "Ana Diaz",
  email: "ana@example.com",
  phone: "+15035550123",
  course: "BLS Provider",
  headcount: 2,
  timeframe: "In 1–3 months",
  location: "Vancouver, WA",
  notes: "Our office of six needs renewals before March. Saturdays work best.",
  unmatched: false,
  action: {
    label: "Open class requests",
    url: "https://tayloredinstruction.com/admin/groups?tab=interest",
  },
} satisfies ClassRequestEmailProps;
