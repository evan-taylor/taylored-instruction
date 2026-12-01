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
loaded, so saving a product doesn't undo holds or sales made meanwhile.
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

## Importing from Shopify

`convex/shopImport.ts` reads the store's public `products.json` and
`collections.json` from taylored-instruction.myshopify.com, downloads the images
into Convex storage and creates or refreshes products by Shopify id. Re-running
it refreshes titles, descriptions, options, variants and prices, skips images it
already stored, and keeps shop-only settings (visibility, order, stock,
instructor-only, tax code). Run it from Admin → Shop → Import from Shopify, or
with `bunx convex run shopImport:run`.

## Old shop URLs

`next.config.js` sends every URL on the `shop.tayloredinstruction.com` host to
the main site with a 308. It takes effect once that host is served by this
Vercel project.
