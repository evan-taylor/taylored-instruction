import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval(
  "Release registration holds",
  { minutes: 1 },
  internal.registrationPayments.expire
);
crons.interval(
  "Deliver registration outbox",
  { minutes: 1 },
  internal.registrationMail.kickDelivery
);
crons.interval(
  "Send finish-your-registration emails",
  { minutes: 15 },
  internal.registrationRecovery.sweep,
  {}
);
crons.interval(
  "Reconcile registration refunds",
  { minutes: 5 },
  internal.registrationPayments.kickRefundReconciliation
);
crons.interval(
  "Expire abandoned shop checkouts",
  { minutes: 15 },
  internal.shopFulfillment.expireCheckouts
);
crons.interval(
  "Settle inventory for started classes",
  { minutes: 15 },
  internal.inventory.settleStarted,
  { state: "held", cursor: null }
);
crons.interval(
  "Retry shop refunds",
  { minutes: 5 },
  internal.shopFulfillment.retryRefunds
);
crons.interval(
  "Expire account credit",
  { hours: 1 },
  internal.registrationCredits.expire,
  {}
);
crons.daily(
  "Remind people about expiring credit",
  { hourUTC: 17, minuteUTC: 0 },
  internal.registrationCredits.remind,
  {}
);
// 16:00 UTC is 8 or 9 a.m. in the Pacific time zone.
crons.daily(
  "Instructor certification reminders",
  { hourUTC: 16, minuteUTC: 0 },
  internal.instructorCertifications.runReminders,
  {}
);
// After the instructor reminders; reminders queue into the registration outbox.
crons.daily(
  "Student certificate expiry reminders",
  { hourUTC: 16, minuteUTC: 30 },
  internal.studentCertificates.runReminders,
  {}
);
crons.daily(
  "Delete abandoned student certificate uploads",
  { hourUTC: 11, minuteUTC: 0 },
  internal.studentCertificates.sweepUploads,
  {}
);
crons.weekly(
  "Instructor certification staff digest",
  { dayOfWeek: "monday", hourUTC: 16, minuteUTC: 15 },
  internal.instructorCertifications.runDigest,
  {}
);
export default crons;
