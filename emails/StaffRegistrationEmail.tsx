import { Link, Section, Text } from "react-email";
import { formatMoney } from "../shared/registration/domain";
import { formatPhone, phoneHref } from "../shared/registration/phone";
import {
  discountLabel,
  itemLabel,
  type StaffNoticeContact,
  type StaffNoticeMail,
  seatCounts,
} from "../shared/registration/staff-notice";
import {
  Amounts,
  ButtonRow,
  type DetailRow,
  Paragraph,
  Title,
} from "./components/blocks";
import { EmailLayout, FooterText } from "./components/layout";
import { colors } from "./components/theme";

type StaffRegistrationEmailProps = {
  preview: string;
  /** The order's details; absent only when the order is gone. */
  mail?: StaffNoticeMail;
  /** The stored plain body, shown when `mail` is absent. */
  body: string;
  links: { label: string; url: string }[];
};

function Heading({ children }: { children: string }) {
  return <Text style={styles.heading}>{children}</Text>;
}

function SeatMeter({ filled, capacity }: { filled: number; capacity: number }) {
  const percent = capacity > 0 ? Math.round((filled / capacity) * 100) : 0;
  return (
    <table
      aria-hidden="true"
      cellPadding={0}
      cellSpacing={0}
      role="presentation"
      style={styles.meter}
      width="100%"
    >
      <tbody>
        <tr>
          {percent > 0 ? (
            <td style={{ ...styles.meterFill, width: `${percent}%` }} />
          ) : null}
          {percent < 100 ? <td style={styles.meterRest} /> : null}
        </tr>
      </tbody>
    </table>
  );
}

function ClassCard({ mail }: { mail: StaffNoticeMail }) {
  const { session } = mail;
  const seats = session ? seatCounts(session) : null;
  return (
    <Section style={styles.card}>
      <Text style={styles.cardTitle}>{mail.course}</Text>
      {session?.title ? (
        <Text style={styles.cardMuted}>{session.title}</Text>
      ) : null}
      <Text style={styles.cardBody}>
        {session
          ? session.schedule
          : "Self-paced. The attendee starts on their own schedule."}
      </Text>
      {session && seats ? (
        <>
          <Text style={styles.seats}>
            <strong style={styles.seatsCount}>
              {`${session.reserved} of ${session.capacity} filled`}
            </strong>
            {` · ${seats.open} open`}
          </Text>
          <SeatMeter capacity={session.capacity} filled={seats.filled} />
        </>
      ) : null}
    </Section>
  );
}

function People({ people }: { people: StaffNoticeContact[] }) {
  return (
    <table cellPadding={0} cellSpacing={0} style={styles.people} width="100%">
      <tbody>
        {people.map((person) => (
          <tr key={`${person.name}:${person.email}`}>
            <td style={styles.person}>
              <Text style={styles.personName}>{person.name}</Text>
              <Text style={styles.personContact}>
                <Link href={`mailto:${person.email}`} style={styles.link}>
                  {person.email}
                </Link>
                {person.phone ? (
                  <>
                    {" · "}
                    <Link href={phoneHref(person.phone)} style={styles.link}>
                      {formatPhone(person.phone)}
                    </Link>
                  </>
                ) : null}
              </Text>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function paymentRows(mail: StaffNoticeMail) {
  const rows: DetailRow[] = mail.items.map((item) => ({
    label: itemLabel(item),
    value:
      item.material && item.cents === 0 ? "Included" : formatMoney(item.cents),
  }));
  const discount = discountLabel(mail);
  if (discount && mail.discount > 0) {
    rows.push({ label: discount, value: `−${formatMoney(mail.discount)}` });
  }
  if (mail.tax) {
    rows.push({ label: "Sales tax", value: formatMoney(mail.tax) });
  }
  return rows;
}

/** The staff alert for a confirmed registration or self-paced order. */
export default function StaffRegistrationEmail({
  preview,
  mail,
  body,
  links,
}: StaffRegistrationEmailProps) {
  return (
    <EmailLayout
      footer={
        <FooterText>
          Sent to staff when a customer confirms a registration. Reply to this
          email to reach the purchaser.
        </FooterText>
      }
      preview={preview}
    >
      {mail ? (
        <>
          <Title>
            {mail.session ? "New registration" : "New self-paced order"}
          </Title>
          <Paragraph>{mail.how}.</Paragraph>
          <ClassCard mail={mail} />
          <Heading>{`Attendees (${mail.attendees.length})`}</Heading>
          <People people={mail.attendees} />
          {mail.purchaser ? (
            <>
              <Heading>Purchaser</Heading>
              <People people={[mail.purchaser]} />
            </>
          ) : null}
          <Heading>Payment</Heading>
          <Amounts
            rows={paymentRows(mail)}
            total={{ label: "Total paid", value: formatMoney(mail.total) }}
          />
          {mail.credit ? (
            <Text style={styles.small}>
              {`Paid with account credit: ${formatMoney(mail.credit)}. Card: ${formatMoney(mail.total - mail.credit)}.`}
            </Text>
          ) : null}
          {mail.coveredBy ? (
            <Text style={styles.small}>Covered by {mail.coveredBy}.</Text>
          ) : null}
          <Text style={styles.small}>
            Order reference{" "}
            <strong style={styles.reference}>{mail.reference}</strong>
          </Text>
        </>
      ) : (
        <>
          <Title>New registration</Title>
          <Text style={styles.fallback}>{body}</Text>
        </>
      )}
      {links.length ? <ButtonRow links={links} /> : null}
    </EmailLayout>
  );
}

StaffRegistrationEmail.PreviewProps = {
  preview: "New registration: BLS Provider, Sat, Jan 9: Sam Lee (+1)",
  body: "",
  links: [
    {
      label: "Open roster",
      url: "https://tayloredinstruction.com/admin/sessions/s1?tab=roster",
    },
    {
      label: "View order",
      url: "https://tayloredinstruction.com/admin/registrations?order=o1",
    },
  ],
  mail: {
    how: "Public checkout",
    course: "BLS Provider",
    session: {
      schedule:
        "Saturday, January 9, 2027\n9:00 AM – 1:00 PM PST\n2101 E 4th Plain Blvd, Vancouver, WA",
      reserved: 7,
      capacity: 10,
    },
    attendees: [
      { name: "Sam Lee", email: "sam@example.com", phone: "+15035550123" },
      { name: "Ana Ruiz", email: "ana@example.com" },
    ],
    purchaser: {
      name: "Tori Birdsong",
      email: "tori@example.com",
      phone: "+15035550199",
    },
    items: [
      { title: "Tuition", attendee: "Sam Lee", cents: 10_000, material: false },
      {
        title: "Pocket mask",
        attendee: "Sam Lee",
        cents: 1500,
        material: true,
      },
      {
        title: "Tuition",
        attendee: "Ana Ruiz",
        cents: 10_000,
        material: false,
      },
    ],
    discount: 2000,
    coupon: "SAVE10",
    tax: 0,
    total: 19_500,
    reference: "K7Q2-M9XD",
  },
} satisfies StaffRegistrationEmailProps;

const styles = {
  heading: {
    margin: "32px 0 4px",
    fontSize: "13px",
    lineHeight: "20px",
    fontWeight: 600,
    letterSpacing: "0.4px",
    textTransform: "uppercase" as const,
    color: colors.muted,
  },
  card: {
    margin: "8px 0 0",
    padding: "18px 20px",
    borderRadius: "8px",
    border: `1px solid ${colors.rule}`,
  },
  cardTitle: {
    margin: "0",
    fontSize: "17px",
    lineHeight: "25px",
    fontWeight: 600,
    color: colors.ink,
  },
  cardMuted: {
    margin: "2px 0 0",
    fontSize: "14px",
    lineHeight: "21px",
    color: colors.muted,
  },
  cardBody: {
    margin: "8px 0 0",
    fontSize: "15px",
    lineHeight: "23px",
    color: colors.body,
    whiteSpace: "pre-line" as const,
  },
  seats: {
    margin: "14px 0 8px",
    fontSize: "14px",
    lineHeight: "21px",
    color: colors.muted,
  },
  seatsCount: { fontWeight: 600, color: colors.ink },
  meter: {
    borderCollapse: "collapse" as const,
    tableLayout: "fixed" as const,
  },
  meterFill: {
    height: "6px",
    padding: "0",
    fontSize: "0",
    lineHeight: "0",
    borderRadius: "3px",
    backgroundColor: colors.primary,
  },
  meterRest: {
    height: "6px",
    padding: "0",
    fontSize: "0",
    lineHeight: "0",
    borderRadius: "3px",
    backgroundColor: colors.rule,
  },
  people: { borderCollapse: "collapse" as const },
  person: {
    padding: "12px 0",
    borderBottom: `1px solid ${colors.rule}`,
  },
  personName: {
    margin: "0",
    fontSize: "15px",
    lineHeight: "23px",
    fontWeight: 600,
    color: colors.ink,
  },
  personContact: {
    margin: "2px 0 0",
    fontSize: "14px",
    lineHeight: "22px",
    color: colors.muted,
    overflowWrap: "anywhere" as const,
  },
  link: { color: colors.primary, textDecoration: "underline" },
  small: {
    margin: "12px 0 0",
    fontSize: "14px",
    lineHeight: "22px",
    color: colors.muted,
  },
  reference: {
    fontWeight: 600,
    color: colors.ink,
    letterSpacing: "0.5px",
  },
  fallback: {
    margin: "0 0 16px",
    fontSize: "15px",
    lineHeight: "24px",
    color: colors.body,
    whiteSpace: "pre-line" as const,
  },
};
