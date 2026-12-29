# Shop

The in-house shop replaces the Shopify storefront at shop.tayloredinstruction.com.
It lives at `/shop` on the main site and shares Stripe, Stripe Tax, Stripe
Customers, the registration email outbox and the keycode inventory with
registration. Shop orders live in their own tables (`shopOrders` and friends in
`convex/shopSchema.ts`) and never appear in registration orders or rosters.

## Products

Admins manage products under Admin → Shop. Every product has at least one
variant, and prices live on variants. A product without options has a single
variant. Products with options (up to three, such as Skin color and Quantity)
get one variant per combination, each with its own price, SKU and optional
stock. Renaming an option value keeps the variants that used it.

Tracked stock is held when a buyer opens Stripe Checkout and given back if the
checkout expires or the payment fails, so two buyers can't pay for the last
unit. Coming back from Checkout to the cart closes the Stripe session and frees
its stock, and a cron gives back stock from checkouts Stripe never reported on.
Only units actually taken from a tracked count are given back. Stock
typed into the product editor applies as a change from the count the editor
loaded, so saving a product doesn't undo holds or sales made meanwhile, and is
logged as an adjustment in the inventory movement log.
Product URLs can't be `cart`, `order` or `category`, which are shop pages.

| Kind | Checkout | Fulfilment |
| --- | --- | --- |
| Physical | Items and sales tax are charged; a US shipping address is collected and the card is saved for later | Staff charge or waive shipping, then add tracking |
| Course material | Charged in full | Sold from a registration material: a keycode pool draws one code per unit, and a PDF or link material is linked |
| Digital file or link | Charged in full | The receipt email links the file; signed-in buyers also see it in their portal |
| Delivered by staff | Charged in full | Staff are emailed to deliver it by hand (AHA eCards are assigned in Atlas), then mark it delivered on the order, which emails the buyer |

Course material products link a material from Admin → Materials, and the price
defaults to the material's price. Keycode materials draw from the same
`registrationCodes` pool as registration, and the editor shows the codes left
and how many students and shop orders are waiting. Registration students
waiting on a pool are served first. Shop orders that find the pool empty wait,
staff get a shortage email, and adding links to the material (Admin →
Materials, or the MCP `add_keycodes` tool) fills them in paid order. Shop
sales lower the same available count the dashboard's low-stock list reads.
The receipt is one email listing every code, PDF and link ready at payment,
plus how many codes are still on the way; those arrive in a later email.

"Instructors only" products are hidden from the public shop, its sitemap and
its product pages. Signed-in instructors and aligned instructors see them in
the instructor shop at `/instructor/shop`, and checkout re-checks that access
on the server. The old `/ecards` pages redirect there.

Agents manage products through the admin MCP server (`lib/mcp/tools/shop.ts`):
`shop_list_products`, `shop_get_product`, `shop_create_product`,
`shop_update_product` and `shop_archive_product` call the same
`shopAdmin` functions as the editor, so validation and the activity log are
identical. Images are downloaded from public https URLs (JPEG, PNG, WebP, GIF
or AVIF, up to 10 MB each) and uploaded through the editor's upload URL.
`legacy_ecard_products` reads the retired `products` table, which #156 left
in the schema, with each row's price read back from Stripe.

## Our cost and profit

Each variant can have an "Our cost" next to its price. Only admins see it: no
storefront page or public query returns it. Orders copy the cost onto each
line when they're placed, so later cost changes don't rewrite history. A line
without a cost is "unknown", never zero.

Admin → Shop → Profit reports, for orders paid in a date range (live or test
mode), revenue, cost and gross profit per order and per product, with a CSV.
Revenue is item sales minus the pre-tax part of item refunds; sales tax is
never revenue. Cost counts every unit sold, refunded or not, because we
usually bought it already. Shipping collected is shown apart from profit
because we charge what the carrier charged us. Any unknown cost makes that
order's, product's or total profit unknown.

## Physical inventory

Every physical item has one count, kept on a tracked variant of a physical shop
product. Admin → Shop → Inventory lists each tracked item with:

- **On hand**: what should be in storage, available plus reserved.
- **Reserved**: units set aside for attendees of classes that haven't started
  (or, for a course without sessions, until the item is handed over).
- **Available**: what's left for new registrations and shop orders.
- **Short**: units owed to upcoming attendees and missing from storage.
- The low-stock alert level, "Our cost", and the on-hand value at cost.

A product is listed in the shop only when "Visible in the shop" is on. An
inventory-only item stays hidden and can have no price. The product editor
refuses to remove a variant, turn off its stock tracking, or change its type
while a registration material or an upcoming attendee counts from it.

**Stock-only items.** "Add stock item" creates something staff only count, such
as a binder: a name, optional SKU, cost, starting count and low-stock alert. It
has no price or registration material and stays hidden from the shop.

**Parts.** "Packed with" in an item's menu lists other tracked items that go out
with each unit, such as 2 three-inch binders with an instructor's manual.
Customers and students see and pay for the main item only. Part names and counts
stay on staff pages, staff emails and the admin MCP; never add them to a public
or portal query, a customer email or a Stripe line. The list is one level deep:
a part can't have parts of its own.

- Everything that takes or returns the main item does the same for its parts, in
  the same mutation. Each hold and shop order records what it took, and that's
  what comes back.
- Shortages are per part: with 1 binder left, the manual and 1 binder are set
  aside and 1 binder is short. New stock fills it.
- Changing the list matches items set aside for upcoming attendees and not handed
  out yet to the new list, adding or giving back parts. Items already handed out
  and shop orders already placed don't change. No shortage email goes out for
  this; the Inventory page shows what's short.
- The Inventory page shows how many complete sets available stock allows and what
  limits it. The shop and staff orders sell only complete sets, the same rule as
  any out-of-stock item. Registration is blocked by a missing part only when the
  material stops registrations while it's out of stock.
- Order profit uses the main item's own cost, not the cost of its parts.

**Registration materials.** A physical registration material links to one
inventory item. A seat takes one unit for every linked material it includes,
whether it's included in the course or a paid add-on, as soon as the seat is
reserved, the same way shop checkout holds stock. The unit comes back when the
seat stops owing it before class starts: an abandoned or expired checkout, a
canceled registration (with or without a refund), or a material removed from
the registration. Once the class has started, or staff record the handoff, the unit
has left storage and is never given back; every 15 minutes a scheduled job marks
units for classes whose date has passed as used, except for canceled classes,
whose units stay returnable. A transfer carries set-aside
and handed-out items to the new seat, so it never takes a second unit. Add-ons bought after registration take their unit when they're paid.

When none are left, registration still succeeds. The attendee's item is marked
short, staff get an "Out of stock" email, and the dashboard lists it with
low stock. The next units that come back or arrive go to short attendees of
upcoming classes first, oldest first. A material can instead stop new public
registrations while its item is out ("Stop new registrations when it's out of
stock"), off by default; admin registrations are never blocked.

**Movement log.** Every change is logged with its reason: shop sale, shop
checkout released, registration, cancellation, received, damaged or lost, count
correction (with a required note), starting count, and parts changed. A part's
entry names the item it was packed with. Staff record received
and damaged stock and corrections from the item's menu. Both the stock list and
the movement log export to CSV. Staff get a low-stock email when available
stock falls to the item's alert level.

**What to bring.** The session roster shows instructors and staff the physical
items each paid attendee gets, totals to bring, what's already handed out, and
anything out of stock.

**Setting up existing materials.** Under "Registration materials" on the
Inventory page, each unlinked physical material has "Set up inventory":

1. Count what's in storage.
2. Either create a new inventory item from the material, with its cost and
   whether to sell it in the shop, or link it to an existing physical shop
   product. Enter the count as "In storage now".
3. Paid attendees of upcoming classes who are owed the item get a unit set
   aside from that count right away, so available drops by that many.
4. Set the low-stock alert level from the item's menu, and turn on "Stop new
   registrations when it's out of stock" only where a class can't run without
   the item.

## Staff-created orders

Admin → Shop → Orders → New order bills a customer (an existing account found
by email, or a new name and email) for any products, hidden and
instructor-only ones included, with optional per-line prices. Physical orders
need a US shipping address, and shipping is either added to the invoice now or
charged later from the order as usual. Orders where nothing ships need a US
billing address instead, so Stripe Tax can locate the buyer. Tracked stock is
held from creation until the invoice is paid or voided. If Stripe can't close
an invoice that failed partway, the order keeps its ID so a payment still
settles it, and "Send again" refuses until it's voided in Stripe. The order is
sent as a Stripe invoice
(`send_invoice`, Stripe Tax on, tax code per item) with metadata
`shopInvoice: order`, and the customer is emailed its hosted payment page.
Paying it (`invoice.paid`) fulfils the order exactly like checkout: stock,
codes, receipt and staff delivery notices. Staff can void the invoice until
it's paid, and a void in the Stripe dashboard cancels the order too. These
orders are marked "Staff invoice" in the orders list and count in the profit
report. Without a saved card, a later shipping charge is sent as its own
invoice to pay by link.

## Shipping is charged later

A Stripe authorization hold can't be raised later and lapses after about seven
days, which is shorter than distributor lead times. So:

1. Checkout charges items plus tax and saves the card with
   `payment_intent_data.setup_future_usage = off_session`. Stripe Checkout shows
   the consent text above the pay button, and the cart requires the same box to
   be checked: "Shipping is calculated after we order from our distributor and
   will be charged to this card. We'll email you the amount first."
2. When staff enter the shipping cost on the order, the buyer is emailed the
   amount. Once the outbox has sent that email, a Stripe invoice for it (tax
   code `txcd_92010001`, Stripe Tax on) is paid off-session with the saved
   card. If the email hasn't sent within 30 minutes, nothing is charged and
   the order shows the error so staff can try again. Before invoicing, the
   order's shipping address is set as the Stripe customer's shipping address
   (and on the invoice), because Stripe Tax locates invoices by the customer's
   shipping address first
   ([customer locations](https://docs.stripe.com/tax/customer-locations)). Using an invoice instead of a bare
   PaymentIntent gives Stripe Tax on shipping, a Stripe receipt, and a hosted
   payment page that is reused if the charge fails.
3. If the card is declined or needs authentication (SCA), the buyer is emailed
   the invoice's hosted page. Paying it marks shipping paid through the
   `invoice.paid` webhook.
4. Staff can instead waive shipping (free shipping or local pickup). Once
   shipping is paid or waived, staff add tracking, which emails the buyer, and finally mark the order delivered.
   Waiving after a payment link went out first voids the open invoice
   ([void an invoice](https://docs.stripe.com/invoicing/overview#void)), so the
   link stops working; the order shows "Waiving" until Stripe confirms. If
   Stripe refuses because the buyer already paid, the order returns to
   "Payment link sent" with the error and `invoice.paid` settles it.

## Statuses

`invoiced` (a staff invoice waiting for payment), `voided` (a staff invoice
voided before payment), `paid` (codes or staff deliveries still pending, or
shipping settled and ready to ship),
`awaiting_shipping` (shipping not charged or waived yet), `shipped`,
`fulfilled` (all codes and staff deliveries done, and any shipment delivered) and
`refunded` (everything collected was refunded). Open and expired checkouts are
hidden from the admin list.

Refunds work per payment: the checkout payment or the shipping charge, each up
to what it collected. A full refund cancels any keycodes the order was still
waiting for. A refund request that never got an answer from Stripe is retried
every five minutes; the retry first looks for a refund Stripe already made
for it, so a lost response never refunds twice.

## Stripe webhook events

The shop uses the registration endpoint (`/registration/stripe` on the Convex
site URL). Besides the events registration already needs
(`checkout.session.*`, `invoice.paid`, `refund.*`), enable
`invoice.payment_failed`, `invoice.payment_action_required`, `invoice.voided`
and `invoice.marked_uncollectible` on that endpoint.

## Old shop URLs

`next.config.js` sends every URL on the `shop.tayloredinstruction.com` host to
the main site with a 308. It takes effect once that host is served by this
Vercel project.
