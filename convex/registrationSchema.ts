import { defineTable } from "convex/server";
import { v } from "convex/values";
import { analyticsContext } from "../shared/registration/analytics-validator";
import { billingCodeFields, chargeState } from "../shared/registration/billing";
import {
  courseMatch,
  interestStatus,
  interestTimeframe,
} from "../shared/registration/class-interest";
import {
  creditEntryKind,
  creditSource,
  orderCredit,
} from "../shared/registration/credit";
import {
  beforeExtra,
  extraPayment,
} from "../shared/registration/extra-payment";
import {
  certificateVerification,
  couponFields,
  courseFields,
  orderStatus,
  outcome,
  paymentReceipt,
  postalAddress,
  quotedSeat,
  sessionFields,
} from "../shared/registration/validators";

/** Who made an override on an order, when, and the reason they gave. */
const staffNote = v.object({
  at: v.number(),
  actor: v.string(),
  reason: v.string(),
});

export const registrationTables = {
  registrationInstructorAssignments: defineTable({
    sessionId: v.id("registrationSessions"),
    userId: v.id("users"),
  })
    .index("by_userId", ["userId"])
    .index("by_sessionId", ["sessionId"]),
  registrationTransfers: defineTable({
    from: v.id("registrationSeats"),
    to: v.id("registrationSeats"),
    actor: v.id("users"),
    reason: v.string(),
    adjustment: v.number(),
    choice: v.string(),
    at: v.number(),
  }).index("by_from", ["from"]),
  registrationCourses: defineTable(courseFields)
    .index("by_hovnId", ["hovnId"])
    .index("by_slug", ["slug"])
    .index("by_publication", ["publication"])
    .index("by_publication_and_delivery", ["publication", "delivery"]),
  registrationSessions: defineTable(sessionFields)
    .index("by_code", ["code"])
    .index("by_legacyCode", ["legacyCode"])
    .index("by_firstStart", ["firstStart"])
    .index("by_courseId", ["courseId"])
    .index("by_courseId_and_firstStart", ["courseId", "firstStart"])
    .index("by_courseId_and_visibility_and_publication", [
      "courseId",
      "visibility",
      "publication",
    ])
    .index("by_publication_and_visibility_and_firstStart", [
      "publication",
      "visibility",
      "firstStart",
    ]),
  /** Staff uploads and attendee completion certificates attached to a session. */
  registrationSessionFiles: defineTable({
    sessionId: v.id("registrationSessions"),
    storageId: v.id("_storage"),
    name: v.string(),
    type: v.string(),
    size: v.number(),
    uploadedBy: v.id("users"),
    uploadedAt: v.number(),
    certificateSeatId: v.optional(v.id("registrationSeats")),
    /** Staff uploaded this certificate on the attendee's behalf. */
    staffUpload: v.optional(v.literal(true)),
    verification: v.optional(certificateVerification),
  }).index("by_sessionId", ["sessionId"]),
  registrationLocations: defineTable({
    name: v.string(),
    address: v.string(),
    instructions: v.string(),
    archived: v.boolean(),
  }),
  registrationMaterials: defineTable({
    hovnId: v.optional(v.string()),
    sourceData: v.optional(v.string()),
    sku: v.optional(v.string()),
    description: v.optional(v.string()),
    summary: v.optional(v.string()),
    defaultPrice: v.optional(v.number()),
    title: v.string(),
    availableCount: v.optional(v.number()),
    assignedCount: v.optional(v.number()),
    retiredCount: v.optional(v.number()),
    kind: v.union(
      v.literal("pdf"),
      v.literal("link"),
      v.literal("keycode"),
      v.literal("physical")
    ),
    instructions: v.optional(v.string()),
    url: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    version: v.number(),
    archived: v.boolean(),
    taxCode: v.optional(v.string()),
    /** Keycode materials only: every session loads its own bank of links. */
    perSession: v.optional(v.boolean()),
    /**
     * Keycode materials only: staff paste each student's link by hand after
     * enrolling them with this provider (for example "HSI"), instead of
     * drawing links from a bank.
     */
    manualProvider: v.optional(v.string()),
    /** Physical materials: the shop variant whose stock is this item's count. */
    inventory: v.optional(
      v.object({ productId: v.id("shopProducts"), variantId: v.string() })
    ),
    /** Physical materials: refuse a new registration when that stock is out. */
    blockWhenOut: v.optional(v.boolean()),
  })
    .index("by_hovnId", ["hovnId"])
    .index("by_inventoryProductId", ["inventory.productId"]),
  registrationCodes: defineTable({
    materialId: v.id("registrationMaterials"),
    url: v.string(),
    fingerprint: v.string(),
    state: v.union(
      v.literal("available"),
      v.literal("assigned"),
      v.literal("retired")
    ),
    entitlementId: v.optional(v.id("registrationEntitlements")),
    /** Set when a shop order bought this code. */
    shopGrantId: v.optional(v.id("shopCodeGrants")),
    /** Set for per-session materials; absent codes belong to the shared pool. */
    sessionId: v.optional(v.id("registrationSessions")),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_materialId_and_state", ["materialId", "state"])
    .index("by_materialId_and_sessionId_and_state", [
      "materialId",
      "sessionId",
      "state",
    ])
    .index("by_sessionId", ["sessionId"]),
  registrationCoupons: defineTable(couponFields).index("by_code", ["code"]),
  registrationOrders: defineTable({
    analytics: v.optional(analyticsContext),
    parentOrderId: v.optional(v.id("registrationOrders")),
    materialSeatId: v.optional(v.id("registrationSeats")),
    materialRevision: v.optional(v.number()),
    requestKey: v.string(),
    purchaser: v.string(),
    purchaserName: v.string(),
    purchaserPhone: v.optional(v.string()),
    courseId: v.id("registrationCourses"),
    sessionId: v.optional(v.id("registrationSessions")),
    title: v.string(),
    status: orderStatus,
    seats: v.array(quotedSeat),
    total: v.number(),
    currency: v.literal("usd"),
    expires: v.number(),
    couponId: v.optional(v.id("registrationCoupons")),
    couponUses: v.number(),
    restoredUses: v.number(),
    stripeSession: v.optional(v.string()),
    paymentIntent: v.optional(v.string()),
    paymentReceipt: v.optional(paymentReceipt),
    settledAt: v.optional(v.number()),
    source: v.optional(v.string()),
    refunded: v.number(),
    refundReserved: v.number(),
    /** The part of `refunded` that went back as account credit, not money. */
    refundedToCredit: v.optional(v.number()),
    /** Account credit paying for part or all of this order. */
    credit: v.optional(orderCredit),
    /** Hosted Checkout URL from before the on-page payment flow; no longer set. */
    checkoutUrl: v.optional(v.string()),
    checkoutSecret: v.optional(v.string()),
    /** Whether that Checkout Session requires Stripe's terms-of-service consent. */
    checkoutTermsConsent: v.optional(v.boolean()),
    error: v.optional(v.string()),
    organizationId: v.optional(v.id("registrationOrganizations")),
    pricingNote: v.optional(v.string()),
    /** The purchaser redeemed a waitlist invitation for this order. */
    fromWaitlist: v.optional(v.boolean()),
    /** Sales tax collected by Stripe on top of `total`, recorded at settlement. */
    tax: v.optional(v.number()),
    /** Staff gave attendees access while the order and its invoice stay unpaid. */
    releasedBeforePayment: v.optional(staffNote),
    /** The invoice behind released access was voided; staff must follow up. */
    releaseFollowUp: v.optional(staffNote),
    /** The organization billing code that covered this registration. */
    billingCodeId: v.optional(v.id("registrationBillingCodes")),
    /** The covering organization's name when the registration was made. */
    billedTo: v.optional(v.string()),
    /** Bundles an organization's unbilled balance lines so they can be invoiced. */
    organizationBalance: v.optional(v.boolean()),
    /** Payments that arrived after the order was already settled another way. */
    extraPayments: v.optional(v.array(extraPayment)),
    /** The status and error to restore once those are returned. */
    beforeExtra: v.optional(beforeExtra),
  })
    .index("by_requestKey", ["requestKey"])
    .index("by_parentOrderId", ["parentOrderId"])
    .index("by_courseId", ["courseId"])
    .index("by_purchaser", ["purchaser"])
    .index("by_status_and_expires", ["status", "expires"])
    .index("by_sessionId", ["sessionId"])
    .index("by_stripeSession", ["stripeSession"])
    .index("by_paymentIntent", ["paymentIntent"])
    .index("by_organizationId", ["organizationId"])
    .index("by_settledAt", ["settledAt"]),
  registrationMaterialEdits: defineTable({
    requestKey: v.string(),
    input: v.string(),
    seatId: v.id("registrationSeats"),
    balanceId: v.union(v.id("registrationOrders"), v.null()),
  }).index("by_requestKey", ["requestKey"]),
  registrationOrganizations: defineTable({
    name: v.string(),
    contactName: v.string(),
    contactEmail: v.string(),
    phone: v.string(),
    address: v.string(),
    ...postalAddress,
    notes: v.string(),
    archived: v.boolean(),
  }).index("by_contactEmail", ["contactEmail"]),
  /** Codes that let an organization's people register now and be billed later. */
  registrationBillingCodes: defineTable(billingCodeFields)
    .index("by_code", ["code"])
    .index("by_organizationId", ["organizationId"]),
  /** One line on an organization's balance per seat a billing code covered. */
  registrationOrganizationCharges: defineTable({
    organizationId: v.id("registrationOrganizations"),
    billingCodeId: v.id("registrationBillingCodes"),
    code: v.string(),
    orderId: v.id("registrationOrders"),
    seatId: v.id("registrationSeats"),
    courseId: v.id("registrationCourses"),
    sessionId: v.optional(v.id("registrationSessions")),
    attendeeName: v.string(),
    attendeeEmail: v.string(),
    title: v.string(),
    classStart: v.optional(v.number()),
    /** What the seat would have cost the student, before the organization's terms. */
    listPrice: v.number(),
    /** What the organization owes for this seat now. */
    amount: v.number(),
    /** The seat's priced lines at list price, so invoices keep each tax code. */
    lines: v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        cents: v.number(),
        taxCode: v.optional(v.string()),
      })
    ),
    state: chargeState,
    /** The organization balance order this line was invoiced through. */
    billingOrderId: v.optional(v.id("registrationOrders")),
    /** Why the amount changed after the registration, such as a cancellation. */
    adjustment: v.optional(staffNote),
    /** A change after invoicing that staff must credit or reconcile by hand. */
    followUp: v.optional(staffNote),
    /** How staff handled the latest follow-up, which also clears a canceled-class warning. */
    followUpResolved: v.optional(staffNote),
  })
    .index("by_organizationId_and_state", ["organizationId", "state"])
    .index("by_seatId", ["seatId"])
    .index("by_billingOrderId", ["billingOrderId"]),
  registrationGroupRequests: defineTable({
    organization: v.string(),
    contactName: v.string(),
    email: v.string(),
    phone: v.string(),
    courseInterest: v.string(),
    headcount: v.number(),
    preferredDates: v.string(),
    location: v.string(),
    notes: v.string(),
    status: v.union(
      v.literal("new"),
      v.literal("contacted"),
      v.literal("quoted"),
      v.literal("scheduled"),
      v.literal("closed")
    ),
    internalNotes: v.string(),
    organizationId: v.optional(v.id("registrationOrganizations")),
    orderId: v.optional(v.id("registrationOrders")),
    updatedAt: v.number(),
  })
    .index("by_status", ["status"])
    .index("by_email", ["email"]),
  /**
   * Someone asked for a course that has no scheduled dates. One row per
   * course and email: `subject` is the course id, or `page:<name>` when the
   * marketing page matched no published course and `match` says which
   * courses would satisfy it.
   */
  registrationClassInterest: defineTable({
    subject: v.string(),
    courseId: v.optional(v.id("registrationCourses")),
    courseTitle: v.string(),
    match: v.optional(courseMatch),
    name: v.string(),
    email: v.string(),
    phone: v.string(),
    timeframe: v.optional(interestTimeframe),
    location: v.string(),
    headcount: v.number(),
    notes: v.string(),
    status: interestStatus,
    internalNotes: v.string(),
    /** Sessions this person was already emailed about. */
    notifiedSessions: v.array(v.id("registrationSessions")),
    contactedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_subject_and_email", ["subject", "email"])
    .index("by_courseId_and_status", ["courseId", "status"])
    .index("by_status", ["status"])
    .index("by_email", ["email"]),
  registrationInvoices: defineTable({
    orderId: v.id("registrationOrders"),
    number: v.string(),
    organizationId: v.optional(v.id("registrationOrganizations")),
    billToName: v.string(),
    billToEmail: v.string(),
    billToAddress: v.string(),
    ...postalAddress,
    poNumber: v.string(),
    notes: v.string(),
    dueAt: v.number(),
    /** Pre-tax amount from the order snapshot. */
    amount: v.number(),
    /** Sales tax computed by Stripe Tax when the invoice is finalized. */
    tax: v.optional(v.number()),
    status: v.union(
      v.literal("draft"),
      v.literal("open"),
      v.literal("paid"),
      v.literal("void")
    ),
    method: v.optional(v.union(v.literal("stripe"), v.literal("offline"))),
    stripeInvoiceId: v.optional(v.string()),
    stripeCustomerId: v.optional(v.string()),
    hostedUrl: v.optional(v.string()),
    pdfUrl: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    remindedAt: v.optional(v.number()),
    paidAt: v.optional(v.number()),
    voidedAt: v.optional(v.number()),
    actor: v.string(),
    error: v.optional(v.string()),
  })
    .index("by_orderId", ["orderId"])
    .index("by_number", ["number"])
    .index("by_status", ["status"])
    .index("by_stripeInvoiceId", ["stripeInvoiceId"]),
  /** One Stripe Customer per purchaser email, or per organization bill-to. */
  registrationStripeCustomers: defineTable({
    /** `email:<normalized email>` or `organization:<id>`. */
    key: v.string(),
    live: v.boolean(),
    email: v.string(),
    organizationId: v.optional(v.id("registrationOrganizations")),
    stripeCustomerId: v.optional(v.string()),
    /** Held while one action finds or creates the Customer. */
    claim: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
  }).index("by_key_and_live", ["key", "live"]),
  registrationCounters: defineTable({
    key: v.string(),
    value: v.number(),
  }).index("by_key", ["key"]),
  registrationSeats: defineTable({
    excludedMaterialIds: v.optional(v.array(v.id("registrationMaterials"))),
    orderId: v.id("registrationOrders"),
    courseId: v.id("registrationCourses"),
    sessionId: v.optional(v.id("registrationSessions")),
    email: v.string(),
    name: v.string(),
    state: v.union(
      v.literal("held"),
      v.literal("active"),
      v.literal("canceled"),
      v.literal("transferred")
    ),
    settledAt: v.optional(v.number()),
    snapshot: quotedSeat,
    outcomeDefinitions: v.array(outcome),
    transferredFrom: v.optional(v.id("registrationSeats")),
  })
    .index("by_sessionId_and_email", ["sessionId", "email"])
    .index("by_sessionId_and_state", ["sessionId", "state"])
    .index("by_orderId", ["orderId"])
    .index("by_email", ["email"])
    .index("by_courseId", ["courseId"]),
  registrationEntitlements: defineTable({
    seatId: v.id("registrationSeats"),
    materialId: v.id("registrationMaterials"),
    attachmentId: v.string(),
    title: v.string(),
    version: v.number(),
    kind: v.union(
      v.literal("pdf"),
      v.literal("link"),
      v.literal("keycode"),
      v.literal("physical")
    ),
    instructions: v.optional(v.string()),
    url: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    state: v.union(
      v.literal("pending"),
      v.literal("ready"),
      v.literal("fulfilled"),
      v.literal("canceled")
    ),
    firstAccessedAt: v.optional(v.number()),
    lastAccessedAt: v.optional(v.number()),
    accessCount: v.optional(v.number()),
    paidAt: v.number(),
    codeId: v.optional(v.id("registrationCodes")),
    /** The session bank a per-session keycode is drawn from. */
    sessionId: v.optional(v.id("registrationSessions")),
    /** Set when staff paste this student's link by hand; see the material. */
    manualProvider: v.optional(v.string()),
    /** When the student was last emailed their pasted link. */
    accessNotifiedAt: v.optional(v.number()),
  })
    .index("by_url_and_state", ["url", "state"])
    .index("by_seatId", ["seatId"])
    .index("by_seatId_and_state", ["seatId", "state"])
    .index("by_seatId_and_materialId", ["seatId", "materialId"])
    .index("by_seatId_and_attachmentId", ["seatId", "attachmentId"])
    .index("by_materialId_and_state_and_paidAt", [
      "materialId",
      "state",
      "paidAt",
    ])
    .index("by_materialId_and_sessionId_and_state_and_paidAt", [
      "materialId",
      "sessionId",
      "state",
      "paidAt",
    ])
    .index("by_sessionId", ["sessionId"]),
  registrationAssignments: defineTable({
    entitlementId: v.id("registrationEntitlements"),
    codeId: v.id("registrationCodes"),
    actor: v.string(),
    reason: v.string(),
    at: v.number(),
  })
    .index("by_entitlementId", ["entitlementId"])
    .index("by_codeId", ["codeId"]),
  registrationEmailEvents: defineTable({
    eventId: v.string(),
    providerId: v.string(),
    type: v.string(),
    at: v.number(),
  }).index("by_eventId", ["eventId"]),
  registrationEmailTracking: defineTable({
    providerId: v.string(),
    status: v.string(),
    statusAt: v.number(),
    deliveredAt: v.optional(v.number()),
    openedAt: v.optional(v.number()),
    clickedAt: v.optional(v.number()),
    lastOpenedAt: v.optional(v.number()),
    lastClickedAt: v.optional(v.number()),
    opens: v.number(),
    clicks: v.number(),
  }).index("by_providerId", ["providerId"]),
  registrationJobs: defineTable({
    key: v.string(),
    kind: v.union(
      v.literal("email"),
      v.literal("shortage"),
      v.literal("admin-shortage")
    ),
    recipient: v.string(),
    subject: v.string(),
    body: v.string(),
    due: v.number(),
    state: v.union(
      v.literal("pending"),
      v.literal("sending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("canceled")
    ),
    attempts: v.number(),
    seatId: v.optional(v.id("registrationSeats")),
    sessionId: v.optional(v.id("registrationSessions")),
    entitlementId: v.optional(v.id("registrationEntitlements")),
    stepId: v.optional(v.string()),
    onlyMissingCertificate: v.optional(v.boolean()),
    scheduleRevision: v.optional(v.number()),
    /** Staff stopped this email; schedule rebuilds must not revive or replace it. */
    staffCanceled: v.optional(
      v.object({ actor: v.string(), reason: v.string(), at: v.number() })
    ),
    /** This send carried the Google review ask. */
    reviewAsked: v.optional(v.boolean()),
    error: v.optional(v.string()),
    providerId: v.optional(v.string()),
    sentAt: v.optional(v.number()),
    deliveredTo: v.optional(v.string()),
    link: v.optional(v.object({ label: v.string(), url: v.string() })),
    /** Where replies go instead of the support inbox, like a purchaser for a staff notice. */
    replyTo: v.optional(v.string()),
    /** Subject and plain-text copy of the message as Resend accepted it. */
    sentCopy: v.optional(v.object({ subject: v.string(), text: v.string() })),
    /** @deprecated Legacy magic-link token; cleared by `registrationMigration.purgeLegacyPortalGrants`. Remove once no rows carry it. */
    portalToken: v.optional(v.string()),
  })
    .index("by_key", ["key"])
    .index("by_state_and_due", ["state", "due"])
    .index("by_sessionId", ["sessionId"])
    .index("by_seatId_and_state", ["seatId", "state"])
    .index("by_seatId_and_stepId_and_state", ["seatId", "stepId", "state"])
    .index("by_seatId", ["seatId"]),
  /**
   * Append-only evidence that a purchaser agreed to, or was shown, a version of
   * the cancellation policy. Only convex/registrationPolicy.ts writes it: rows
   * are inserted once, and the Stripe ids are filled in once when known.
   */
  registrationPolicyAcknowledgements: defineTable({
    /** A purchaser checked the box, or staff booked and the policy was disclosed. */
    kind: v.union(v.literal("click-through"), v.literal("disclosed")),
    channel: v.union(
      v.literal("registration-form"),
      v.literal("payment-request-page"),
      v.literal("staff-booking"),
      v.literal("invoice")
    ),
    policyVersion: v.string(),
    policyHash: v.string(),
    policySnapshot: v.string(),
    /** The checkbox label, or for a disclosure, how the policy was disclosed. */
    statement: v.string(),
    recordedAt: v.number(),
    purchaserName: v.string(),
    purchaserEmail: v.string(),
    orderId: v.id("registrationOrders"),
    seatIds: v.array(v.id("registrationSeats")),
    sessionId: v.optional(v.id("registrationSessions")),
    courseId: v.id("registrationCourses"),
    invoiceId: v.optional(v.id("registrationInvoices")),
    /** "guest" for a purchaser, otherwise the staff user who booked. */
    actor: v.string(),
    ip: v.union(v.string(), v.null()),
    userAgent: v.union(v.string(), v.null()),
    /** SHA-256 over every field above, so later tampering is detectable. */
    digest: v.string(),
    stripeCheckoutSession: v.optional(v.string()),
    stripePaymentIntent: v.optional(v.string()),
  }).index("by_orderId", ["orderId"]),
  /** One evidence draft per Stripe dispute, retried until drafted or failed. */
  registrationDisputes: defineTable({
    disputeId: v.string(),
    paymentIntent: v.string(),
    orderId: v.optional(v.id("registrationOrders")),
    state: v.union(
      v.literal("pending"),
      v.literal("drafted"),
      v.literal("failed"),
      v.literal("no-evidence"),
      /** Staff submitted evidence themselves after the draft failed. */
      v.literal("handled")
    ),
    attempts: v.number(),
    /** The uploaded evidence PDF, reused when a later attempt retries. */
    fileId: v.optional(v.string()),
    error: v.optional(v.string()),
  })
    .index("by_disputeId", ["disputeId"])
    .index("by_paymentIntent", ["paymentIntent"])
    .index("by_state", ["state"]),
  registrationEvents: defineTable({
    eventId: v.string(),
    orderId: v.id("registrationOrders"),
    type: v.string(),
    at: v.number(),
  }).index("by_eventId", ["eventId"]),
  registrationActivity: defineTable({
    actor: v.string(),
    action: v.string(),
    entity: v.string(),
    detail: v.string(),
    at: v.number(),
  }).index("by_entity", ["entity"]),
  registrationOutcomes: defineTable({
    seatId: v.id("registrationSeats"),
    fieldId: v.string(),
    version: v.number(),
    value: v.union(v.string(), v.number()),
    actor: v.id("users"),
    at: v.number(),
    certificateFileId: v.optional(v.id("registrationSessionFiles")),
  })
    .index("by_certificateFileId", ["certificateFileId"])
    .index("by_seatId", ["seatId"])
    .index("by_seatId_and_fieldId_and_version", [
      "seatId",
      "fieldId",
      "version",
    ]),
  registrationAttendance: defineTable({
    seatId: v.id("registrationSeats"),
    meetingId: v.string(),
    status: v.union(
      v.literal("present"),
      v.literal("absent"),
      v.literal("not-recorded")
    ),
    actor: v.id("users"),
  }).index("by_seatId", ["seatId"]),
  registrationOverrides: defineTable({
    seatId: v.id("registrationSeats"),
    complete: v.boolean(),
    reason: v.string(),
    actor: v.id("users"),
    at: v.number(),
  }).index("by_seatId", ["seatId"]),
  registrationWaitlist: defineTable({
    sessionId: v.id("registrationSessions"),
    name: v.string(),
    email: v.string(),
    /** E.164; entries from before phone was required have none. */
    phone: v.optional(v.string()),
    state: v.union(
      v.literal("waiting"),
      v.literal("offered"),
      v.literal("accepted"),
      v.literal("expired"),
      v.literal("declined")
    ),
    tokenHash: v.optional(v.string()),
    expires: v.optional(v.number()),
    /**
     * Queue order among waiting entries, lowest first. Rows created before
     * positions existed have none and sort ahead of numbered rows in creation
     * order, which was the queue order when they joined.
     */
    position: v.optional(v.number()),
  })
    .index("by_sessionId_and_state_and_position", [
      "sessionId",
      "state",
      "position",
    ])
    .index("by_sessionId_and_state_and_expires", [
      "sessionId",
      "state",
      "expires",
    ])
    .index("by_sessionId_and_state", ["sessionId", "state"])
    .index("by_sessionId_and_email", ["sessionId", "email"])
    .index("by_sessionId_and_email_and_state", ["sessionId", "email", "state"])
    .index("by_tokenHash", ["tokenHash"]),
  /** @deprecated Legacy portal magic links; the portal now uses Convex Auth. Emptied by `registrationMigration.purgeLegacyPortalGrants`, then this table can be removed. */
  registrationGrants: defineTable({
    hash: v.string(),
    email: v.string(),
    purpose: v.union(v.literal("challenge"), v.literal("portal")),
    expires: v.number(),
    consumed: v.boolean(),
  })
    .index("by_hash", ["hash"])
    .index("by_email", ["email"]),
  /**
   * Someone typed their email on a class's registration form. One row per
   * address and session; the recovery sweep sends at most one follow-up.
   */
  registrationRecoveries: defineTable({
    email: v.string(),
    sessionId: v.id("registrationSessions"),
    courseId: v.id("registrationCourses"),
    firstName: v.optional(v.string()),
    due: v.number(),
    state: v.union(
      v.literal("pending"),
      v.literal("sent"),
      v.literal("skipped")
    ),
    /** Why the sweep or the mailer decided not to send. */
    reason: v.optional(v.string()),
    sentAt: v.optional(v.number()),
  })
    .index("by_email_and_sessionId", ["email", "sessionId"])
    .index("by_email_and_sentAt", ["email", "sentAt"])
    .index("by_state_and_due", ["state", "due"])
    .index("by_state_and_sentAt", ["state", "sentAt"]),
  /** Staff settings for the finish-your-registration email; one row at most. */
  registrationRecoverySettings: defineTable({
    enabled: v.boolean(),
    delayHours: v.number(),
    updatedAt: v.number(),
    updatedBy: v.string(),
  }),
  /** Whether staff get an email for each confirmed registration, and where. */
  registrationStaffNoticeSettings: defineTable({
    enabled: v.boolean(),
    recipients: v.array(v.string()),
    updatedAt: v.number(),
    updatedBy: v.string(),
  }),
  registrationRates: defineTable({
    key: v.string(),
    count: v.number(),
    until: v.number(),
  }).index("by_key", ["key"]),
  /**
   * Opens one order in the portal from the checkout browser without signing
   * in. Only the SHA-256 of the cookie token is kept; it never creates an
   * auth session.
   */
  registrationHandoffs: defineTable({
    orderId: v.id("registrationOrders"),
    tokenHash: v.string(),
    expiresAt: v.number(),
    firstUsedAt: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
    uses: v.number(),
    revokedAt: v.optional(v.number()),
    /** "Forget this order" was used, so the order gets no further hand-offs. */
    forgottenAt: v.optional(v.number()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_orderId", ["orderId"]),
  registrationRefunds: defineTable({
    allocations: v.optional(
      v.array(
        v.object({ email: v.string(), lineId: v.string(), cents: v.number() })
      )
    ),
    orderId: v.id("registrationOrders"),
    key: v.string(),
    cents: v.number(),
    reason: v.string(),
    actor: v.id("users"),
    state: v.union(
      v.literal("pending"),
      v.literal("succeeded"),
      v.literal("failed")
    ),
    stripeId: v.optional(v.string()),
    error: v.optional(v.string()),
    /** The credit this refund was issued as; no money moved. */
    creditId: v.optional(v.id("registrationCredits")),
    /** Reverses the sale in Stripe Tax when the order's tax was recorded there by us. */
    taxReversal: v.optional(v.string()),
    /** Set on refunds from when only invoices could be paid twice; no longer written. */
    extraInvoiceId: v.optional(v.id("registrationInvoices")),
    /** Set when this returns an extra payment, not the order's own. */
    paymentIntent: v.optional(v.string()),
  })
    .index("by_key", ["key"])
    .index("by_orderId", ["orderId"])
    .index("by_state", ["state"]),
  /** Account credit: money a person can spend at checkout, like a gift card. */
  registrationCredits: defineTable({
    requestKey: v.string(),
    email: v.string(),
    /** What a guest types to redeem it. */
    code: v.string(),
    /** Handed to a browser that proved it knows the code, so checkout never takes a guessable one. */
    token: v.string(),
    amount: v.number(),
    /** Spendable now. */
    available: v.number(),
    /** Set aside by checkouts that haven't finished. */
    held: v.number(),
    /** Forfeited when it expired; an extension brings it back. */
    lapsed: v.number(),
    state: v.union(
      v.literal("active"),
      v.literal("expired"),
      v.literal("voided")
    ),
    expires: v.optional(v.number()),
    /** The expiration the holder was already reminded about. */
    remindedFor: v.optional(v.number()),
    source: creditSource,
    reason: v.string(),
    /** The refunded order this credit came from. */
    orderId: v.optional(v.id("registrationOrders")),
    createdBy: v.id("users"),
  })
    .index("by_requestKey", ["requestKey"])
    .index("by_email", ["email"])
    .index("by_code", ["code"])
    .index("by_token", ["token"])
    .index("by_state_and_expires", ["state", "expires"]),
  /**
   * Append-only history of every credit. `cents` is positive except for a
   * downward adjustment; `balance` is what was spendable afterwards.
   */
  registrationCreditEntries: defineTable({
    creditId: v.id("registrationCredits"),
    kind: creditEntryKind,
    cents: v.number(),
    balance: v.number(),
    orderId: v.optional(v.id("registrationOrders")),
    actor: v.string(),
    note: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_creditId", ["creditId"])
    .index("by_orderId", ["orderId"]),
  /**
   * An agency's own roster upload workbook, uploaded by staff and filled in
   * on export. Kept out of the repository because the agency owns it.
   */
  registrationRosterTemplates: defineTable({
    agency: v.literal("hsi"),
    storageId: v.id("_storage"),
    fileName: v.string(),
    uploadedBy: v.string(),
    uploadedAt: v.number(),
  }).index("by_agency", ["agency"]),
};
