import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { withCoupon } from "@/shared/registration/coupon-link";
import { startingExpiry } from "@/shared/registration/credit";
import {
  DESTRUCTIVE_EXTERNAL,
  EXTERNAL,
  errorMessage,
  fill,
  formatMoney,
  type McpContext,
  ok,
  operationKey,
  READ,
  requestKey,
  run,
  UPSERT,
} from "../context";
import {
  creditExpires,
  email,
  groupStatus,
  id,
  instant,
  interestStatus,
  invoiceStatus,
  pagination,
  paginationOpts,
  postalAddress,
  toEpoch,
} from "../shapes";

const INVOICE_TERMS_DAYS = 30;
const creditNotify = z
  .boolean()
  .default(true)
  .describe("False makes the change without emailing anyone");

export function registerSalesTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "list_coupons",
    {
      title: "List coupons",
      description:
        "Discount codes with type, amount, scope, expiry, limits, and usage counts.",
      inputSchema: pagination,
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registration.coupons, {
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "save_coupon",
    {
      title: "Create or update coupon",
      description:
        "Creates a coupon or merges fields into an existing one. percent amounts are whole percents; fixed amounts are cents per seat. Scope: tuition only by default, allMaterials=true for tuition plus every material, or materialIds for specific materials. courseIds limits the coupon to templates (empty = any).",
      inputSchema: {
        id: id.optional(),
        code: z.string().min(1).optional(),
        type: z.enum(["percent", "fixed"]).optional(),
        amount: z.number().int().min(0).optional(),
        materialIds: z.array(id).optional(),
        allMaterials: z.boolean().optional(),
        courseIds: z.array(id).optional(),
        expires: instant.optional(),
        limit: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Total uses allowed"),
        disabled: z.boolean().optional(),
      },
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const previous = args.id
          ? ((await ctx.convex.query(api.mcp.record, {
              table: "registrationCoupons",
              id: args.id,
            })) as Doc<"registrationCoupons"> | null)
          : null;
        if (args.id && !previous) {
          throw new Error("Coupon not found");
        }
        const expires =
          args.expires === undefined ? undefined : toEpoch(args.expires);
        const value = fill(
          {
            code: "",
            type: "percent" as Doc<"registrationCoupons">["type"],
            amount: -1,
            materialIds: [] as Id<"registrationMaterials">[],
            allMaterials: false,
            courseIds: [] as Id<"registrationCourses">[],
            expires: -1,
            limit: 0,
            reserved: 0,
            consumed: 0,
            disabled: false,
          },
          previous,
          {
            code: args.code,
            type: args.type,
            amount: args.amount,
            materialIds: args.materialIds as
              | Id<"registrationMaterials">[]
              | undefined,
            allMaterials: args.allMaterials,
            courseIds: args.courseIds as
              | Id<"registrationCourses">[]
              | undefined,
            expires,
            limit: args.limit,
            disabled: args.disabled,
          }
        );
        if (!value.code || value.amount < 0 || value.expires < 0) {
          throw new Error("New coupons need code, amount, and expires");
        }
        const { code } = value;
        const saved = await ctx.convex.mutation(api.registration.saveCoupon, {
          id: previous?._id,
          ...value,
        });
        return ok(
          { id: saved, code },
          previous ? "Coupon updated" : "Coupon created"
        );
      })
  );

  server.registerTool(
    "coupon_link",
    {
      title: "Coupon link",
      description:
        "Builds a registration link that opens with a coupon already applied: /s/<sessionCode>?coupon=CODE for a class, or /courses/<courseSlug>?coupon=CODE for a course page (self-paced checkout, or a scheduled course's date list, whose class links keep the coupon). Checks the coupon with the same rules checkout uses (enabled, not expired, course scope, uses left) and fails if it would not apply. Pass exactly one of sessionCode or courseSlug.",
      inputSchema: {
        sessionCode: z.string().min(1).optional(),
        courseSlug: z.string().min(1).optional(),
        couponCode: z.string().min(1),
      },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        if (Boolean(args.sessionCode) === Boolean(args.courseSlug)) {
          throw new Error("Pass exactly one of sessionCode or courseSlug");
        }
        const offering = await ctx.convex.query(
          api.registration.detail,
          args.sessionCode
            ? { code: args.sessionCode }
            : { slug: args.courseSlug }
        );
        if (!offering) {
          throw new Error(
            args.sessionCode
              ? "No published session has that code"
              : "No published course has that slug"
          );
        }
        const check = await ctx.convex.query(api.registration.couponPreview, {
          courseId: offering.courseId,
          code: args.couponCode,
        });
        if (check.kind === "invalid") {
          throw new Error(`${check.code}: ${check.message}`);
        }
        const path = args.sessionCode
          ? `/s/${encodeURIComponent(args.sessionCode)}`
          : `/courses/${encodeURIComponent(args.courseSlug ?? "")}`;
        return ok({
          url: withCoupon(`${ctx.siteUrl}${path}`, check.code),
          title: offering.title,
          enrollment: offering.state,
          coupon: check,
        });
      })
  );

  server.registerTool(
    "credit_list",
    {
      title: "List account credit",
      description:
        "Account credit (store credit people spend at checkout like a gift card), newest first, or for one email. Amounts are cents: available is spendable now, held is reserved by unfinished checkouts. Pass creditId instead for one credit's history, newest first; page through it with cursor.",
      inputSchema: {
        email: z.string().optional().describe("Email, or the start of one"),
        creditId: id.optional(),
        ...pagination,
      },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          args.creditId
            ? await ctx.convex.query(api.registrationCredits.ledger, {
                id: args.creditId as Id<"registrationCredits">,
                paginationOpts: paginationOpts(args),
              })
            : await ctx.convex.query(api.registrationCredits.list, {
                search: args.email,
                paginationOpts: paginationOpts(args),
              })
        )
      )
  );

  server.registerTool(
    "credit_issue",
    {
      title: "Issue account credit",
      description:
        "Gives someone account credit for any class or self-paced course and emails them the code. To return money from an order, use refund_to_credit instead so the order can't be refunded twice.",
      inputSchema: {
        email,
        cents: z.number().int().min(1),
        expires: creditExpires
          .optional()
          .describe(
            "Last day the credit works, YYYY-MM-DD Pacific, or null for no expiration. Left out, a refund never expires and anything else expires in one year."
          ),
        reason: z.string().min(1).describe("Internal note; not shown to them"),
        source: z.enum(["goodwill", "refund", "other"]).default("goodwill"),
        notify: creditNotify,
        operationKey,
      },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        const issued = await ctx.convex.mutation(
          api.registrationCredits.issue,
          {
            requestKey: args.operationKey ?? requestKey(),
            email: args.email,
            cents: args.cents,
            expires:
              args.expires === undefined
                ? startingExpiry(args.source)
                : args.expires,
            source: args.source,
            reason: args.reason,
            notify: args.notify,
          }
        );
        return ok(
          issued,
          `${formatMoney(args.cents)} credit issued to ${args.email}`
        );
      })
  );

  server.registerTool(
    "credit_adjust",
    {
      title: "Adjust account credit",
      description:
        "Sets a credit's spendable balance, its expiration, or both. A new expiration on an expired credit brings its balance back.",
      inputSchema: {
        creditId: id,
        availableCents: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("New spendable balance, not the change"),
        expires: creditExpires.optional(),
        reason: z.string().min(1),
        notify: creditNotify,
      },
      annotations: DESTRUCTIVE_EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationCredits.adjust, {
          id: args.creditId as Id<"registrationCredits">,
          available: args.availableCents,
          expires: args.expires,
          reason: args.reason,
          notify: args.notify,
        });
        return ok({ adjusted: args.creditId });
      })
  );

  server.registerTool(
    "credit_void",
    {
      title: "Void account credit",
      description:
        "Permanently takes away a credit's remaining balance. A checkout already holding some of it can still finish.",
      inputSchema: {
        creditId: id,
        reason: z.string().min(1),
        notify: creditNotify,
      },
      annotations: DESTRUCTIVE_EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationCredits.voidCredit, {
          id: args.creditId as Id<"registrationCredits">,
          reason: args.reason,
          notify: args.notify,
        });
        return ok({ voided: args.creditId });
      })
  );

  server.registerTool(
    "list_group_requests",
    {
      title: "List group training requests",
      description:
        "Inbound group training inquiries from the website with status and internal notes.",
      inputSchema: { status: groupStatus.optional(), ...pagination },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationGroups.groupRequests, {
            status: args.status,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "update_group_request",
    {
      title: "Update group request",
      description:
        "Updates a group request in one step. Only the fields given change; notes, organization, and order links are kept unless supplied (null unlinks).",
      inputSchema: {
        id,
        status: groupStatus.optional(),
        internalNotes: z
          .string()
          .optional()
          .describe("Replaces the stored notes; omitted notes are kept"),
        organizationId: id
          .nullable()
          .optional()
          .describe("Link an organization; null unlinks; omitted keeps"),
        orderId: id
          .nullable()
          .optional()
          .describe(
            "Link the order created for it; null unlinks; omitted keeps"
          ),
      },
      annotations: { ...UPSERT, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.mcp.patchGroupRequest, {
          id: args.id as Id<"registrationGroupRequests">,
          status: args.status,
          internalNotes: args.internalNotes,
          organizationId: args.organizationId as
            | Id<"registrationOrganizations">
            | null
            | undefined,
          orderId: args.orderId as Id<"registrationOrders"> | null | undefined,
        });
        return ok({ id: args.id, status: args.status ?? "unchanged" });
      })
  );

  server.registerTool(
    "list_class_interest",
    {
      title: "List class requests",
      description:
        "People who asked for a course with no scheduled dates: contact details, course, headcount, timeframe, location preference, status, and internal notes. Newest first. courseId narrows to one course template; requests from pages with no matching course have no courseId.",
      inputSchema: {
        status: interestStatus.optional(),
        courseId: id.optional(),
        ...pagination,
      },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationClassInterest.list, {
            status: args.status,
            courseId: args.courseId as Id<"registrationCourses"> | undefined,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "class_interest_summary",
    {
      title: "Class request counts",
      description:
        "Class requests per course, by status, with the seats open requests ask for.",
      annotations: READ,
    },
    () =>
      run(async () =>
        ok(await ctx.convex.query(api.registrationClassInterest.summary, {}))
      )
  );

  server.registerTool(
    "update_class_interest",
    {
      title: "Update class request",
      description:
        "Sets a class request's status and/or internal notes. Omitted fields are kept. This sends no email; staff email interested people from the session page after publishing.",
      inputSchema: {
        id,
        status: interestStatus.optional(),
        internalNotes: z
          .string()
          .optional()
          .describe("Replaces the stored notes; omitted notes are kept"),
      },
      annotations: { ...UPSERT, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationClassInterest.update, {
          id: args.id as Id<"registrationClassInterest">,
          status: args.status,
          internalNotes: args.internalNotes,
        });
        return ok({ id: args.id, status: args.status ?? "unchanged" });
      })
  );

  server.registerTool(
    "list_organizations",
    {
      title: "List organizations",
      description:
        "Group customers (employers, agencies) with billing contacts.",
      inputSchema: pagination,
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationGroups.organizations, {
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "save_organization",
    {
      title: "Create or update organization",
      description:
        "Creates an organization or merges fields into an existing one.",
      inputSchema: {
        id: id.optional(),
        name: z.string().min(1).optional(),
        contactName: z.string().optional(),
        contactEmail: email.optional(),
        phone: z.string().optional(),
        address: z.string().optional().describe("Street address line"),
        ...postalAddress,
        notes: z.string().optional(),
        archived: z.boolean().optional(),
      },
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const previous = args.id
          ? ((await ctx.convex.query(api.mcp.record, {
              table: "registrationOrganizations",
              id: args.id,
            })) as Doc<"registrationOrganizations"> | null)
          : null;
        if (args.id && !previous) {
          throw new Error("Organization not found");
        }
        const value = fill(
          {
            name: "",
            contactName: "",
            contactEmail: "",
            phone: "",
            address: "",
            city: undefined as string | undefined,
            state: undefined as string | undefined,
            postalCode: undefined as string | undefined,
            country: undefined as string | undefined,
            notes: "",
            archived: false,
          },
          previous,
          args
        );
        if (!value.name) {
          throw new Error("name is required");
        }
        const { name } = value;
        const saved = await ctx.convex.mutation(
          api.registrationGroups.saveOrganization,
          { id: previous?._id, ...value }
        );
        return ok({ id: saved, name });
      })
  );

  server.registerTool(
    "organization_orders",
    {
      title: "Organization orders",
      description: "Orders placed for one organization.",
      inputSchema: { organizationId: id, ...pagination },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationGroups.organizationOrders, {
            id: args.organizationId as Id<"registrationOrganizations">,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "list_invoices",
    {
      title: "List invoices",
      description:
        "Invoices with their orders. draft = created locally, open = sent via Stripe and awaiting payment, paid, void.",
      inputSchema: { status: invoiceStatus.optional(), ...pagination },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationGroups.invoices, {
            status: args.status,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "create_invoice",
    {
      title: "Create invoice",
      description:
        "Creates a draft invoice for an unpaid registration order or linked material balance. With explicit send=true it is also issued through Stripe, which emails the hosted invoice and returns its payment URL. Sales tax is computed by Stripe Tax from the billing address.",
      inputSchema: {
        orderId: id,
        billToName: z.string().min(1),
        billToEmail: email,
        billToAddress: z.string().default(""),
        ...postalAddress,
        poNumber: z.string().default(""),
        notes: z.string().default(""),
        dueDays: z.number().int().min(1).default(INVOICE_TERMS_DAYS),
        organizationId: id.optional(),
        send: z.boolean().default(false),
      },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        const invoiceId = await ctx.convex.mutation(
          api.registrationGroups.createInvoice,
          {
            orderId: args.orderId as Id<"registrationOrders">,
            billToName: args.billToName,
            billToEmail: args.billToEmail,
            billToAddress: args.billToAddress,
            city: args.city,
            state: args.state,
            postalCode: args.postalCode,
            country: args.country,
            poNumber: args.poNumber,
            notes: args.notes,
            dueDays: args.dueDays,
            organizationId: args.organizationId as
              | Id<"registrationOrganizations">
              | undefined,
          }
        );
        if (!args.send) {
          return ok({ invoiceId, status: "draft" }, "Draft invoice created");
        }
        try {
          const hostedUrl = await ctx.convex.action(
            api.registrationInvoiceActions.issue,
            { id: invoiceId }
          );
          return ok({ invoiceId, hostedUrl }, "Invoice issued through Stripe");
        } catch (error) {
          return ok(
            { invoiceId, status: "draft", error: errorMessage(error) },
            `Invoice ${invoiceId} was saved as a draft but Stripe could not issue it. Fix the problem and call issue_invoice.`
          );
        }
      })
  );

  server.registerTool(
    "issue_invoice",
    {
      title: "Issue invoice via Stripe",
      description:
        "Sends a draft invoice through Stripe (or retries a failed send) and returns the hosted payment URL.",
      inputSchema: { invoiceId: id },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () =>
        ok(
          {
            hostedUrl: await ctx.convex.action(
              api.registrationInvoiceActions.issue,
              { id: args.invoiceId as Id<"registrationInvoices"> }
            ),
          },
          "Invoice issued"
        )
      )
  );

  server.registerTool(
    "record_invoice_payment",
    {
      title: "Record invoice paid offline",
      description:
        "Marks an invoice paid by check, ACH, or PO, settles the order, and voids the Stripe copy.",
      inputSchema: { invoiceId: id, reason: z.string().min(1) },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationGroups.recordInvoicePayment, {
          id: args.invoiceId as Id<"registrationInvoices">,
          reason: args.reason,
        });
        return ok({ paid: args.invoiceId });
      })
  );

  server.registerTool(
    "void_invoice",
    {
      title: "Void invoice",
      description: "Voids an invoice locally and in Stripe.",
      inputSchema: { invoiceId: id, reason: z.string().min(1) },
      annotations: DESTRUCTIVE_EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationGroups.voidInvoice, {
          id: args.invoiceId as Id<"registrationInvoices">,
          reason: args.reason,
        });
        return ok({ voided: args.invoiceId });
      })
  );

  server.registerTool(
    "remind_invoice",
    {
      title: "Send invoice reminder",
      description: "Emails a payment reminder for an open invoice.",
      inputSchema: { invoiceId: id },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationGroups.remindInvoice, {
          id: args.invoiceId as Id<"registrationInvoices">,
        });
        return ok({ reminded: args.invoiceId });
      })
  );

  server.registerTool(
    "stripe_tax_codes",
    {
      title: "Stripe tax codes",
      description:
        "Tax codes available for tuition and materials (for example txcd_20030000 for training).",
      annotations: READ,
    },
    () =>
      run(async () =>
        ok(await ctx.convex.action(api.registrationInvoiceActions.taxCodes, {}))
      )
  );
}
