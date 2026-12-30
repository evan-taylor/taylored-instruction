"use node";
import type { FunctionReturnType } from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import { PostHog } from "posthog-node";
import { Resend } from "resend";
import Stripe from "stripe";
import { SUPPORT_EMAIL } from "../shared/email";
import { attributeEmail } from "../shared/email-attribution";
import { registrationProperties } from "../shared/registration/analytics";
import { analyticsContext } from "../shared/registration/analytics-validator";
import { certificateEmail } from "../shared/registration/certificate-email";
import { classRequestEmail } from "../shared/registration/class-request-email";
import {
  creditEmail,
  onlineAccessEmail,
  recoveryEmail,
  registrationEmail,
  waitlistEmail,
} from "../shared/registration/email";
import {
  assertRegistrationPaymentMode,
  registrationRecipient,
  registrationStripeKey,
} from "../shared/registration/environment";
import { staffNoticeEmail } from "../shared/registration/staff-notice-email";
import { shopProperties } from "../shared/shop/analytics";
import { internal } from "./_generated/api";
import { action, internalAction } from "./_generated/server";
import {
  organizationCustomer,
  stripeCustomerFor,
} from "./registrationCustomers";

function stripe() {
  return new Stripe(registrationStripeKey(), {
    apiVersion: "2026-09-30.endive",
  });
}
function baseUrl() {
  const url = process.env.SITE_URL;
  if (!url) {
    throw new Error("Configure SITE_URL");
  }
  return new URL(url).origin;
}
/**
 * Creates (or reuses) the Checkout Session behind the on-page Payment Element
 * and returns its client secret. Stripe still owns line items, tax, and the
 * settlement webhook; only the card form moved onto our page.
 */
export const checkout = action({
  args: { orderId: v.id("registrationOrders"), requestKey: v.string() },
  returns: v.object({ secret: v.string(), termsConsent: v.boolean() }),
  handler: async (
    ctx,
    args
  ): Promise<{ secret: string; termsConsent: boolean }> => {
    const order = await ctx.runQuery(
      internal.registrationPayments.checkoutOrder,
      args
    );
    // Stripe's own terms-of-service checkbox; it needs a Terms of Service URL
    // in the Stripe Dashboard's public details, so it is opt-in per deployment.
    const termsConsent =
      process.env.REGISTRATION_STRIPE_TERMS_CONSENT === "required";
    if (order.credit && !order.credit.due) {
      throw new ConvexError(
        "Enter your billing address first so we can apply your credit."
      );
    }
    const due = order.credit?.due;
    if (order.checkoutSecret) {
      return {
        secret: order.checkoutSecret,
        termsConsent: order.checkoutTermsConsent ?? false,
      };
    }
    const client = stripe();
    const customer = await stripeCustomerFor(
      ctx,
      client,
      order.organizationId
        ? await organizationCustomer(ctx, order.organizationId)
        : {
            email: order.purchaser,
            name: order.purchaserName,
            phone: order.purchaserPhone,
          }
    );
    const session = await client.checkout.sessions.create(
      {
        mode: "payment",
        ui_mode: "elements",
        // Stripe Tax computes sales tax from the billing address collected on
        // our page and each line's tax code; local totals stay pre-tax.
        // Credit is a payment, so with credit the tax is already worked out on
        // the full price and the card pays one line for what's left.
        automatic_tax: { enabled: due === undefined },
        billing_address_collection: due === undefined ? "required" : "auto",
        allowed_payment_method_types: ["card"],
        ...(termsConsent
          ? { consent_collection: { terms_of_service: "required" as const } }
          : {}),
        customer,
        // Saves the billing address and name entered at checkout onto the
        // Customer, so later invoices and Stripe Tax use them.
        ...(due === undefined
          ? {
              customer_update: {
                address: "auto" as const,
                name: "auto" as const,
              },
            }
          : {}),
        client_reference_id: order._id,
        metadata: { registrationOrder: order._id },
        // Stripe requires at least 30 minutes from session creation; the local
        // hold is shorter and the expiry worker closes the session when it ends.
        // This stable timestamp keeps parameters identical across idempotent retries.
        expires_at: Math.ceil(order.expires / 1000) + 1800,
        line_items:
          due === undefined
            ? order.seats.flatMap((seat) =>
                seat.lines
                  .filter((l) => l.cents > l.discount)
                  .map((line) => ({
                    price_data: {
                      currency: "usd",
                      product_data: {
                        name: `${seat.attendee.name}: ${line.title}`,
                        ...(line.taxCode ? { tax_code: line.taxCode } : {}),
                      },
                      unit_amount: line.cents - line.discount,
                      tax_behavior: "exclusive",
                    },
                    quantity: 1,
                  }))
              )
            : [
                {
                  price_data: {
                    currency: "usd",
                    product_data: {
                      name: `${order.title} (balance after account credit)`,
                    },
                    unit_amount: due,
                  },
                  quantity: 1,
                },
              ],
        return_url: `${baseUrl()}/registration/success?session_id={CHECKOUT_SESSION_ID}`,
      },
      {
        idempotencyKey: order.credit
          ? `registration:${order._id}:${order.credit.taxCalculation}`
          : `registration:${order._id}`,
      }
    );
    assertRegistrationPaymentMode(session.livemode);
    if (!session.client_secret) {
      throw new ConvexError(
        "The payment form could not be opened. Please try again in a moment."
      );
    }
    const attached = await ctx.runMutation(
      internal.registrationPayments.attachCheckout,
      {
        orderId: order._id,
        session: session.id,
        secret: session.client_secret,
        termsConsent,
        due,
      }
    );
    if (!attached) {
      throw new ConvexError(
        "Reservation ended before the payment form was ready. Nothing was charged."
      );
    }
    return { secret: session.client_secret, termsConsent };
  },
});
export const refund = action({
  args: { id: v.id("registrationRefunds") },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Public caller cannot invent intents: only an authorized admin mutation can persist one.
    const { refund: intent, order } = await ctx.runQuery(
      internal.registrationPayments.refundData,
      args
    );
    const paymentIntent = intent.paymentIntent ?? order.paymentIntent;
    if (intent.state !== "pending" || !paymentIntent) {
      return null;
    }
    const result = await stripe().refunds.create(
      {
        payment_intent: paymentIntent,
        amount: intent.cents,
        metadata: { operation: intent._id },
      },
      { idempotencyKey: `registration-refund:${intent._id}` }
    );
    if (result.status !== "succeeded") {
      throw new ConvexError("Refund awaiting reconciliation");
    }
    await ctx.runMutation(internal.registrationPayments.finishRefund, {
      id: intent._id,
      stripeId: result.id,
    });
    return null;
  },
});

type ClaimedJob = NonNullable<
  FunctionReturnType<typeof internal.registrationMail.claim>
>;

/** RFC 8058 one-click unsubscribe headers pointing at the Convex HTTP route. */
function unsubscribeHeaders(
  token: string | undefined,
  page: string | undefined
) {
  const site = process.env.CONVEX_SITE_URL;
  return token && site && page
    ? {
        "List-Unsubscribe": `<${site}/email/unsubscribe?token=${encodeURIComponent(token)}>, <${page}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      }
    : undefined;
}

/**
 * Certificate and finish-your-registration mail have their own templates;
 * reminders and registration follow-ups carry unsubscribe headers.
 */
function renderJob(job: ClaimedJob, send: string) {
  const attribution = { campaign: job.campaign, send };
  if (job.staffNotice) {
    return {
      rendered: staffNoticeEmail(
        {
          subject: job.subject,
          body: job.body,
          links: job.staffNotice.links,
          mail: job.staffNotice.mail,
        },
        baseUrl()
      ),
      headers: undefined,
    };
  }
  if (job.classRequest && job.link) {
    return {
      rendered: classRequestEmail(
        job.classRequest,
        job.subject,
        job.link,
        baseUrl()
      ),
      headers: undefined,
    };
  }
  if (job.recovery) {
    const rendered = attributeEmail(
      recoveryEmail(job.recovery, job.subject, baseUrl(), attribution),
      attribution,
      baseUrl()
    );
    return {
      rendered,
      headers: unsubscribeHeaders(
        job.recovery.unsubscribeToken,
        rendered.unsubscribeUrl
      ),
    };
  }
  if (job.onlineAccess) {
    return {
      rendered: attributeEmail(
        onlineAccessEmail(job.onlineAccess, job.subject),
        attribution,
        baseUrl()
      ),
      headers: undefined,
    };
  }
  if (job.credit) {
    return {
      rendered: attributeEmail(
        creditEmail(job.credit, job.subject, baseUrl()),
        attribution,
        baseUrl()
      ),
      headers: undefined,
    };
  }
  if (job.waitlist) {
    return {
      rendered: attributeEmail(
        waitlistEmail(job.waitlist, job.subject, baseUrl()),
        attribution,
        baseUrl()
      ),
      headers: undefined,
    };
  }
  if (!job.certificate) {
    return {
      rendered: attributeEmail(
        registrationEmail(job, baseUrl()),
        attribution,
        baseUrl()
      ),
      headers: undefined,
    };
  }
  const rendered = attributeEmail(
    certificateEmail(job.certificate, baseUrl()),
    attribution,
    baseUrl()
  );
  return {
    rendered,
    headers: unsubscribeHeaders(
      job.certificate.unsubscribeToken,
      rendered.unsubscribeUrl
    ),
  };
}

export const deliver = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const ids = await ctx.runQuery(internal.registrationMail.due, {});
    await Promise.all(
      ids.map(async (id) => {
        const job = await ctx.runMutation(internal.registrationMail.claim, {
          id,
        });
        if (!job) {
          return;
        }
        try {
          const recipient = registrationRecipient(job.recipient);
          const from = process.env.AUTH_EMAIL_FROM;
          if (!(recipient && from && process.env.RESEND_API_KEY)) {
            throw new Error("Recipient, sender, and Resend key required");
          }
          const { rendered, headers } = renderJob(job, id);
          const response = await new Resend(
            process.env.RESEND_API_KEY
          ).emails.send(
            {
              from,
              to: recipient,
              subject: rendered.subject,
              replyTo: job.replyTo ?? SUPPORT_EMAIL,
              text: rendered.text,
              headers,
              attachments: job.calendar
                ? [
                    {
                      filename: "class.ics",
                      content: Buffer.from(job.calendar).toString("base64"),
                      contentType: "text/calendar",
                    },
                  ]
                : undefined,
              html: rendered.html,
            },
            { idempotencyKey: `registration-mail:${id}` }
          );
          if (response.error) {
            throw new Error(response.error.message);
          }
          await ctx.runMutation(internal.registrationMail.result, {
            id,
            success: true,
            providerId: response.data?.id,
            deliveredTo: recipient,
            copy: { subject: rendered.subject, text: rendered.text },
          });
        } catch (error) {
          await ctx.runMutation(internal.registrationMail.result, {
            id,
            success: false,
            error: error instanceof Error ? error.message : "Email failed",
          });
          return;
        }
        await capture(
          "email_sent",
          {
            distinctId: job.analytics?.distinctId ?? `email_send:${id}`,
          },
          {
            email_campaign: job.campaign,
            email_send: id,
          }
        );
      })
    );
    return null;
  },
});
export const reconcileRefunds = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const ids = await ctx.runQuery(
      internal.registrationPayments.pendingRefunds,
      {}
    );
    await Promise.all(
      ids.map(async (id) => {
        try {
          const { refund: intent, order } = await ctx.runQuery(
            internal.registrationPayments.refundData,
            { id }
          );
          const paymentIntent = intent.paymentIntent ?? order.paymentIntent;
          if (!paymentIntent || intent.state !== "pending") {
            return;
          }
          const result = await stripe().refunds.create(
            {
              payment_intent: paymentIntent,
              amount: intent.cents,
              metadata: { operation: intent._id },
            },
            { idempotencyKey: `registration-refund:${intent._id}` }
          );
          if (result.status === "failed" || result.status === "canceled") {
            await ctx.runMutation(internal.registrationPayments.refundEvent, {
              id,
              stripeId: result.id,
              amount: intent.cents,
              paymentIntent,
              succeeded: false,
              failed: true,
            });
          }
          if (result.status === "succeeded") {
            await ctx.runMutation(internal.registrationPayments.finishRefund, {
              id,
              stripeId: result.id,
            });
          }
        } catch (error) {
          await ctx.runMutation(internal.registrationPayments.refundFailure, {
            id,
            terminal: error instanceof Stripe.errors.StripeInvalidRequestError,
            error:
              error instanceof Error
                ? error.message
                : "Refund reconciliation failed",
          });
        }
      })
    );
    return null;
  },
});

export const expireCheckout = internalAction({
  args: { session: v.string(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    try {
      const client = stripe();
      const session = await client.checkout.sessions.retrieve(args.session);
      if (session.status === "open") {
        await client.checkout.sessions.expire(args.session);
      }
    } catch (error) {
      if (args.attempt >= 5) {
        throw error;
      }
      await ctx.scheduler.runAfter(
        60_000 * (args.attempt + 1),
        internal.registrationExternal.expireCheckout,
        { ...args, attempt: args.attempt + 1 }
      );
    }
    return null;
  },
});

/**
 * Personless server capture with allowlisted properties. Analytics failures
 * are swallowed: they must never fail a payment or an email send.
 */
async function capture(
  event: string,
  analytics: Infer<typeof analyticsContext>,
  properties: Record<string, string | number | boolean>,
  shop = false
) {
  const token =
    process.env.POSTHOG_PROJECT_TOKEN ||
    process.env.NEXT_PUBLIC_POSTHOG_KEY ||
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
  if (!token) {
    return;
  }
  const client = new PostHog(token, {
    host:
      process.env.POSTHOG_HOST ||
      process.env.NEXT_PUBLIC_POSTHOG_HOST ||
      "https://us.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
  });
  client.capture({
    distinctId: analytics.distinctId,
    event,
    properties: {
      ...(shop
        ? shopProperties(properties)
        : registrationProperties(properties)),
      $session_id: analytics.sessionId,
      $process_person_profile: false,
      source: "server",
      schema_version: 1,
      environment: process.env.REGISTRATION_MODE ?? "test",
    },
  });
  await client.shutdown().catch(() => {
    /* Delivery is best effort. */
  });
}

/** Network delivery runs outside payment transactions and cannot fail checkout. */
export const captureAnalytics = internalAction({
  args: {
    event: v.string(),
    analytics: analyticsContext,
    properties: v.record(
      v.string(),
      v.union(v.string(), v.number(), v.boolean())
    ),
    /** Shop events keep cart facts that registration events never carry. */
    shop: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (_ctx, args) => {
    await capture(args.event, args.analytics, args.properties, args.shop);
    return null;
  },
});
