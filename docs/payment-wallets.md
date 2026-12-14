# Apple Pay and Google Pay

Every checkout on the site is already a Stripe surface that shows wallets on its
own. No Card Element remains, so there is nothing to migrate:

| Flow | Stripe UI | Wallets appear when |
| --- | --- | --- |
| Class registration (`/courses/[slug]`, `/s/[code]`) and emailed payment requests | Checkout Session with `ui_mode: "elements"` and the Payment Element (`components/registration/payment-step.tsx`) | The domain is a registered payment method domain and the browser has a wallet |
| Public shop and instructor shop (shared cart at `/shop/cart`) | Hosted Checkout (`convex/shopCheckout.ts`) on checkout.stripe.com | The browser has a wallet; no domain registration needed |
| Group invoices, shipping invoices, staff shop orders | Stripe-hosted invoice page | Controlled by the invoice payment settings in the Dashboard |

Both Checkout Sessions pass `allowed_payment_method_types: ["card"]`. Stripe
treats Apple Pay and Google Pay as card wallets, so they stay enabled with that
setting, and no other payment method (bank debits, BNPL) is switched on. The
Payment Element's `wallets` option defaults to showing them. Wallet payments
go through the same `checkout.confirm()`, webhook and settlement path as
cards, so coupons, $0 orders, billing codes, group invoices and waitlist offers
are unchanged.

## Production setup (Stripe Dashboard, live mode)

1. **Settings → Payments → Payment methods**: in the default payment method
   configuration, turn on **Apple Pay** and **Google Pay**.
2. **Settings → Payments → Payment method domains**: add
   `tayloredinstruction.com`. `www` redirects to the apex domain and never shows
   a payment form, so registering it is optional. Or use the API with the live
   secret key:

   ```bash
   curl https://api.stripe.com/v1/payment_method_domains \
     -u "$STRIPE_LIVE_SECRET_KEY:" \
     -d domain_name=tayloredinstruction.com
   ```

3. Check that `apple_pay.status` and `google_pay.status` are `active`:

   ```bash
   curl -G https://api.stripe.com/v1/payment_method_domains \
     -u "$STRIPE_LIVE_SECRET_KEY:" -d domain_name=tayloredinstruction.com
   ```

   If either is `inactive`, fix the reason in `status_details` and call
   `POST /v1/payment_method_domains/{id}/validate`.

Stripe does Apple's merchant validation for registered payment method domains.
The site does not need a `/.well-known/apple-developer-merchantid-domain-association`
file, an Apple Merchant ID or a CSR
([Stripe: register domains](https://docs.stripe.com/payments/payment-methods/pmd-registration)).

To see wallets in a sandbox, register the sandbox domain there too, in the
sandbox Dashboard. Preview URLs change per deployment, so register only a stable
test host.

## Known limits

- Wallets only appear on a device and browser that has one: Safari or an iPhone
  with a card in Apple Wallet, or Chrome with a card in Google Pay.
- Stripe documents that Checkout Sessions using Stripe Tax show Google Pay only
  when the session collects a shipping address. Physical shop orders collect
  one. Digital-only shop orders (eCards, keycodes, files) may show Apple Pay and
  Link but not Google Pay. The on-page registration form collects the billing
  address before payment for tax, so this limit is not expected to apply there.
  Confirm it in live mode after the domain is registered.
