import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { McpContext } from "./context";

const JSON_TYPE = "application/json";

function json(uri: string, data: unknown) {
  return {
    contents: [
      { uri, mimeType: JSON_TYPE, text: JSON.stringify(data, null, 2) },
    ],
  };
}

export const GUIDE = `# Running Taylored Instruction from an agent

## Vocabulary
- Course template: a product (scheduled class or self-paced course) with settings: tuition, materials, intake questions, outcomes, automated emails, enrollment cutoff.
- Session: a dated run of a scheduled template with meetings, capacity, instructors, and optional overrides. Customers register at /s/<code>.
- Order: one purchase holding one or more seats. Status hold → settled (card) or unpaid → settled (offline/invoice). expired and exception need attention.
- Seat: one attendee in an order. States: held, active, canceled, transferred.
- Entitlement: a material granted to a seat (pdf, link, keycode, physical).
- Keycode bank: unique links handed out one per paid seat. A shared keycode material has one pool; a perSession keycode material keeps a separate bank for every session (for example agency links tied to one class record), loaded with add_keycodes and a sessionId. Students only receive links from their own session's bank, and a transfer draws a new link from the target session.
- Invoice: a Stripe-hosted or offline invoice for an unpaid order, usually for organizations.

## Daily rhythm
1. dashboard_summary and attention_queue.
2. Retry failed emails (retry_email) or stop a queued one before delivery (cancel_email), reconcile payment exceptions (get_order, record_offline_payment or refund_order), chase overdue invoices (remind_invoice).
3. Reply to new group requests: update_group_request, save_organization, enroll with payment=unpaid, then create_invoice or request_payment_email. Follow up on class requests (list_class_interest, class_interest_summary) and record progress with update_class_interest.
4. Before class: session_overview, session_roster, export_roster_csv, email_attendees for reminders.
5. After class: record_attendance, record_outcome, override_completion when needed.

## Email editing
- Read get_course first. Use save_course with settings.confirmationEmail (subject and body) to edit the automatic registration confirmation, or settings.emails to edit scheduled messages. Omitted fields are preserved; supplied email arrays replace the complete array, so retain other steps and their ids.
- Use save_session with overrides.confirmationEmail or overrides.emails for one session. clearOverrides: ["confirmationEmail"] restores inheritance from the course.
- Bodies use Markdown: **bold**, *italic*, ++underline++, [label](https://...), - bullets, and 1. numbered items. Indent nested list items four spaces. Raw HTML is displayed as text.
- Merge fields: {{attendeeName}}, {{courseTitle}}, {{meetingDates}}, {{materials}}, {{portalLink}}. Schedule, materials, and portal access are appended automatically.
- Confirmation edits apply to future queued confirmations, not already queued or sent mail. send_test_email accepts the same formatting; supply sample values in place of merge fields for standalone test messages.

## Enrollment and material edits
- Register into a session with enroll using its sessionId and courseId. Read session_overview for the course and get_course/list_materials for the selection.
- enroll.materialIds overrides the full material selection for every attendee. [] removes all materials; omit to preserve course policies and attendee selected/waived choices. Prices are resolved on the server.
- Read order_material_selection for the attendee's current materials and revision. Call edit_order_materials with the complete desired materialIds, revision, reason, and a stable operationKey. A stale revision requires rereading and reviewing the change.
- Saving never sends an invoice or issues a refund. On a paid order, what was paid for removed materials is credited toward additions in the same edit, so an equal-price swap settles at once; a net-negative swap is not refunded. Paid additions return a balanceId; order_material_balances and get_order show linked balances. They reserve no seats and deliver only after payment or an explicit waiver.
- create_invoice defaults to a draft (send=false). Use issue_invoice or explicit send=true only when instructed to send. Use record_offline_payment to settle or waive, or cancel_material_balance to close an unpaid addition without canceling the attendee. Use release_unpaid_access only when instructed to give invoiced attendees access before the invoice is paid; it keeps the order unpaid and the invoice collectable.
- For a silent staff fix, pass notify=false to edit_order_materials and record_offline_payment: no receipt, confirmation, or delivery emails, while access and portal materials are still granted. To stop an email already queued, find it in email_queue and call cancel_email; sent mail cannot be recalled.
- Removal cancels access and pending delivery. For a partial refund, call refund_order separately on the original order or balance that received the payment. Already-delivered goods/codes cannot be recalled.
- Settle an unpaid transfer before editing materials. Void draft/open invoices first; unpaid coupons or an attached card checkout require cancellation and re-enrollment. Resolve pending balances before another edit.

## Shop products
- shop_list_products and shop_get_product read the catalog. Kinds: physical (shipped, optional stock), keycode (sells a course material: shared keycode pool, PDF, or link), file (a download link), manual (delivered by staff by hand, such as AHA eCards).
- audience "instructors" hides a product from the public shop; signed-in instructors buy it at /instructor/shop.
- shop_create_product takes price in cents for one price, or options plus variants. Images download from public https URLs. Create with visible=false to review first, then shop_update_product with visible=true.
- shop_update_product merges fields; variants and images replace the whole list. shop_archive_product hides a product and archived=false restores it.
- legacy_ecard_products lists the retired /ecards catalog with its Stripe prices so it can be recreated as manual, instructors-only products.

## Physical inventory
- A physical registration material and a physical shop product share one count: the product variant's stock. inventory_list shows each material, the courses using it, and its linked item.
- To set up an unlinked material, count what's in storage, then either inventory_convert_material (new item; listed=false keeps it out of the shop) or inventory_link_material (existing physical product). Both set units aside for paid attendees of upcoming classes, so available drops by that many.
- An item can be packed with other counted items, such as 2 binders with each manual: create a stock-only item with inventory_create_item, then inventory_set_parts on the main item. Customers see and pay for the main item only; each part keeps its own count, shortages and low-stock alert.
- inventory_record logs received, damaged, or corrected stock; delta is the change, not the new count.
- inventory_set_low_stock sets or turns off an existing item's low-stock alert; inventory_list shows each item's lowStock, null when off.

## Money
- Amounts are integer cents. Tuition is pre-tax; Stripe Tax adds tax at checkout and on invoices.
- Account credit is store credit tied to an email. refund_to_credit cancels attendees and gives the purchaser credit instead of money; credit_issue gives goodwill credit; credit_list, credit_adjust and credit_void manage it. Pass notify=false for a silent fix.
- refund_order moves money; cancel_seat frees the seat. They are independent.
- Test mode (dev/preview) uses Stripe test keys and redirects all mail to the tester mailbox; live mode is production only.

## Safety
- Every action is audited under the administrator who created the token.
- Prefer reading (get_order, session_overview) before writing. Confirm destructive actions with the person when the request is ambiguous.
`;

export function registerResources(server: McpServer, ctx: McpContext) {
  server.registerResource(
    "guide",
    "taylored://guide",
    {
      title: "Operations guide",
      description:
        "How the registration business fits together and the daily routine.",
      mimeType: "text/markdown",
    },
    async (uri) =>
      await Promise.resolve({
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: GUIDE }],
      })
  );

  server.registerResource(
    "dashboard",
    "taylored://dashboard",
    {
      title: "Dashboard summary",
      description: "Live admin dashboard numbers.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(
        uri.href,
        await ctx.convex.query(api.registrationDashboard.summary, {})
      )
  );

  server.registerResource(
    "attention",
    "taylored://attention",
    {
      title: "Needs attention",
      description:
        "Failed emails, unpaid orders, exceptions, refunds, overdue invoices, new requests.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(
        uri.href,
        await ctx.convex.query(api.registrationOperations.attention, {})
      )
  );

  server.registerResource(
    "courses",
    "taylored://courses",
    {
      title: "Course templates",
      description: "First 100 course templates with settings.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(
        uri.href,
        await ctx.convex.query(api.registration.courses, {
          paginationOpts: { cursor: null, numItems: 100 },
        })
      )
  );

  server.registerResource(
    "upcoming",
    "taylored://sessions/upcoming",
    {
      title: "Upcoming public classes",
      description: "What the public /classes page lists right now.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(uri.href, await ctx.convex.query(api.registration.publicCatalog, {}))
  );

  server.registerResource(
    "locations",
    "taylored://locations",
    {
      title: "Locations",
      description: "Saved training locations.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(
        uri.href,
        await ctx.convex.query(api.registrationOperations.locations, {})
      )
  );

  server.registerResource(
    "staff",
    "taylored://staff",
    {
      title: "Approved instructors",
      description: "Assignable instructors.",
      mimeType: JSON_TYPE,
    },
    async (uri) =>
      json(
        uri.href,
        await ctx.convex.query(api.registrationOperations.staffDirectory, {})
      )
  );

  server.registerResource(
    "session",
    new ResourceTemplate("taylored://sessions/{sessionId}", {
      list: undefined,
    }),
    {
      title: "Session overview",
      description:
        "Session, course, seat counts, waitlist, instructors, files.",
      mimeType: JSON_TYPE,
    },
    async (uri, variables) =>
      json(
        uri.href,
        await ctx.convex.query(api.mcp.sessionOverview, {
          sessionId: String(variables.sessionId) as Id<"registrationSessions">,
        })
      )
  );

  server.registerResource(
    "roster-csv",
    new ResourceTemplate("taylored://sessions/{sessionId}/roster.csv", {
      list: undefined,
    }),
    {
      title: "Roster CSV",
      description: "First 200 roster rows as CSV.",
      mimeType: "text/csv",
    },
    async (uri, variables) => {
      const page = await ctx.convex.query(
        api.registrationOperations.exportRoster,
        {
          sessionId: String(variables.sessionId) as Id<"registrationSessions">,
          paginationOpts: { cursor: null, numItems: 200 },
        }
      );
      return {
        contents: [{ uri: uri.href, mimeType: "text/csv", text: page.csv }],
      };
    }
  );

  server.registerResource(
    "order",
    new ResourceTemplate("taylored://orders/{orderId}", { list: undefined }),
    {
      title: "Order detail",
      description: "Order with seats, invoices, refunds, and emails.",
      mimeType: JSON_TYPE,
    },
    async (uri, variables) =>
      json(
        uri.href,
        await ctx.convex.query(api.mcp.orderDetail, {
          orderId: String(variables.orderId) as Id<"registrationOrders">,
        })
      )
  );
}
