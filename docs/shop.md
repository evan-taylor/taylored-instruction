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
| Digital keycode | Charged in full | One code per unit is drawn from a shared keycode material pool and emailed |
| Digital file or link | Charged in full | The receipt email links the file; signed-in buyers also see it in their portal |

Keycode products draw from the same `registrationCodes` pool as registration.
Registration students waiting on a pool are served first. Shop orders that find
the pool empty wait, staff get a shortage email, and adding links to the
material (Admin → Materials, or the MCP `add_keycodes` tool) fills them in paid
order and emails the codes.

"Instructors only" products can only be bought by a signed-in instructor or
aligned instructor.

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

`paid` (digital codes still waiting, or shipping settled and ready to ship),
`awaiting_shipping` (shipping not charged or waived yet), `shipped`,
`fulfilled` (all codes delivered, or the shipment was delivered) and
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
`invoice.payment_failed` and `invoice.payment_action_required` on that endpoint.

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
