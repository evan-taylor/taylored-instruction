"use node";
import { ConvexError, v } from "convex/values";
import Stripe from "stripe";
import {
  type CreditAddress,
  type CreditPrice,
  creditAddress,
  creditPrice,
} from "../shared/registration/credit";
import {
  assertRegistrationPaymentMode,
  registrationStripeKey,
} from "../shared/registration/environment";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction } from "./_generated/server";

const MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 30_000;
const BAD_ADDRESS =
  "We couldn’t work out sales tax for that address. Check the street, city, state, and ZIP code.";

function stripe() {
  return new Stripe(registrationStripeKey(), {
    apiVersion: "2026-09-30.endive",
  });
}

/** Sales tax on the order's full price, as Stripe Checkout would charge it. */
async function calculate(
  client: Stripe,
  order: Doc<"registrationOrders">,
  address: CreditAddress
) {
  const calculation = await client.tax.calculations.create({
    currency: "usd",
    customer_details: {
      address: {
        line1: address.line1,
        line2: address.line2,
        city: address.city,
        state: address.state,
        postal_code: address.postalCode,
        country: "US",
      },
      address_source: "billing",
    },
    line_items: order.seats.flatMap((seat, index) =>
      seat.lines
        .filter((line) => line.cents > line.discount)
        .map((line) => ({
          amount: line.cents - line.discount,
          reference: `${index + 1}:${line.id}`,
          tax_behavior: "exclusive" as const,
          ...(line.taxCode ? { tax_code: line.taxCode } : {}),
        }))
    ),
  });
  assertRegistrationPaymentMode(calculation.livemode);
  if (
    !calculation.id ||
    calculation.amount_total !== order.total + calculation.tax_amount_exclusive
  ) {
    throw new Error("Tax calculation does not match the order");
  }
  return { id: calculation.id, tax: calculation.tax_amount_exclusive };
}

/**
 * Prices a checkout that uses account credit. Stripe Checkout can only take a
 * discount off before tax, so the tax is worked out here on the full price
 * and credit then pays toward the total, tax included.
 */
export const price = action({
  args: {
    orderId: v.id("registrationOrders"),
    requestKey: v.string(),
    address: creditAddress,
  },
  returns: creditPrice,
  handler: async (ctx, { address, ...args }): Promise<CreditPrice> => {
    const order = await ctx.runQuery(
      internal.registrationPayments.checkoutOrder,
      args
    );
    if (!order.credit) {
      throw new ConvexError("No account credit is applied to this order.");
    }
    if (order.stripeSession && order.credit.due !== undefined) {
      return {
        subtotal: order.total,
        tax: order.tax ?? 0,
        credit: order.credit.applied,
        due: order.credit.due,
      };
    }
    await ctx.runMutation(internal.registrationCredits.pricing, {
      orderId: args.orderId,
    });
    let result: { id: string; tax: number };
    try {
      result = await calculate(stripe(), order, address);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        // biome-ignore lint/style/useErrorCause: ConvexError only carries its data
        throw new ConvexError(BAD_ADDRESS);
      }
      throw error;
    }
    return await ctx.runMutation(internal.registrationCredits.priced, {
      ...args,
      calculation: result.id,
      tax: result.tax,
    });
  },
});

function reason(error: unknown) {
  return error instanceof Error ? error.message : "Unknown error";
}

/** Files a settled credit order's full sale and tax with Stripe Tax. */
export const recordSale = internalAction({
  args: { orderId: v.id("registrationOrders"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const sale = await ctx.runQuery(internal.registrationCredits.saleData, {
      orderId: args.orderId,
    });
    if (!sale?.calculation || sale.transaction) {
      return null;
    }
    try {
      const transaction = await stripe().tax.transactions.createFromCalculation(
        {
          calculation: sale.calculation,
          reference: `registration:${args.orderId}`,
          metadata: { registrationOrder: args.orderId },
        },
        { idempotencyKey: `registration-tax:${args.orderId}` }
      );
      await ctx.runMutation(internal.registrationCredits.saleRecorded, {
        orderId: args.orderId,
        transaction: transaction.id,
      });
    } catch (error) {
      if (args.attempt + 1 >= MAX_ATTEMPTS) {
        await ctx.runMutation(internal.registrationCredits.taxRecordFailed, {
          orderId: args.orderId,
          error: `Sale not recorded in Stripe Tax: ${reason(error)}`,
        });
        return null;
      }
      await ctx.scheduler.runAfter(
        RETRY_BASE_MS * 2 ** args.attempt,
        internal.registrationCreditCheckout.recordSale,
        { orderId: args.orderId, attempt: args.attempt + 1 }
      );
    }
    return null;
  },
});

/** Takes a refund's share back out of a sale filed by `recordSale`. */
export const reverseSale = internalAction({
  args: { refundId: v.id("registrationRefunds"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { refund, order } = await ctx.runQuery(
      internal.registrationPayments.refundData,
      { id: args.refundId }
    );
    if (refund.taxReversal) {
      return null;
    }
    try {
      const original = order.credit?.taxTransaction;
      if (!original) {
        throw new Error("The sale isn't in Stripe Tax yet");
      }
      const reversal = await stripe().tax.transactions.createReversal(
        {
          mode: "partial",
          original_transaction: original,
          reference: `registration-refund:${refund._id}`,
          flat_amount: -refund.cents,
        },
        { idempotencyKey: `registration-tax-refund:${refund._id}` }
      );
      await ctx.runMutation(internal.registrationCredits.reversalRecorded, {
        refundId: refund._id,
        reversal: reversal.id,
      });
    } catch (error) {
      if (args.attempt + 1 >= MAX_ATTEMPTS) {
        await ctx.runMutation(internal.registrationCredits.taxRecordFailed, {
          orderId: order._id,
          error: `Refund not recorded in Stripe Tax: ${reason(error)}`,
        });
        return null;
      }
      await ctx.scheduler.runAfter(
        RETRY_BASE_MS * 2 ** args.attempt,
        internal.registrationCreditCheckout.reverseSale,
        { refundId: args.refundId, attempt: args.attempt + 1 }
      );
    }
    return null;
  },
});
