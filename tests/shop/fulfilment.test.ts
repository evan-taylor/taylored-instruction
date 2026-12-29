import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { SHIPPING_CONSENT } from "../../shared/shop/domain";

const modules = import.meta.glob("../../convex/**/*.ts");

type Params = Record<string, unknown>;
const stripe = vi.hoisted(() => ({
  sessions: [] as Params[],
  invoices: [] as Params[],
  items: [] as Params[],
  refunds: [] as Params[],
  paid: [] as string[],
  payError: undefined as { code: string; message: string } | undefined,
  voided: [] as string[],
  voidError: undefined as string | undefined,
  invoiceStatus: "open",
  noHostedUrl: false,
  refundStatus: "succeeded",
  refundThrow: undefined as "before" | "after" | undefined,
  sessionError: undefined as string | undefined,
  created: [] as {
    id: string;
    amount: number;
    status: string;
    metadata: Params;
  }[],
  customerUpdates: [] as Params[],
}));

vi.mock("stripe", async (original) => {
  const actual = await original<typeof import("stripe")>();
  const list = <T>(rows: T[]) => ({
    autoPagingToArray: () => Promise.resolve(rows),
  });
  class FakeStripe {
    static readonly errors = actual.default.errors;
    readonly customers = {
      list: () => list([]),
      search: () => list([]),
      create: (params: { email: string }) => ({
        id: "cus_shop",
        email: params.email,
        created: 1,
        metadata: {},
      }),
      retrieve: (id: string) => ({
        id,
        email: "buyer@example.test",
        metadata: {},
      }),
      update: (id: string, params: Params) => {
        stripe.customerUpdates.push(params);
        return { id };
      },
    };
    readonly checkout = {
      sessions: {
        expire: (id: string) => ({ id, status: "expired" }),
        create: (params: Params) => {
          if (stripe.sessionError) {
            throw new actual.default.errors.StripeAPIError({
              message: stripe.sessionError,
            });
          }
          stripe.sessions.push(params);
          const id = `cs_shop_${stripe.sessions.length}`;
          return {
            id,
            url: `https://checkout.stripe.test/${id}`,
            livemode: false,
          };
        },
      },
    };
    readonly invoices = {
      create: (params: Params) => {
        stripe.invoices.push(params);
        return { id: `in_${stripe.invoices.length}` };
      },
      voidInvoice: (id: string) => {
        if (stripe.voidError) {
          throw new actual.default.errors.StripeInvalidRequestError({
            type: "invalid_request_error",
            message: stripe.voidError,
          });
        }
        stripe.voided.push(id);
        return { id, status: "void" };
      },
      retrieve: (id: string) => ({ id, status: stripe.invoiceStatus }),
      finalizeInvoice: (id: string) => {
        const subtotal = stripe.items
          .filter((item) => item.invoice === id)
          .reduce((sum, item) => sum + Number(item.amount), 0);
        return {
          id,
          status: "open",
          livemode: false,
          subtotal,
          total_excluding_tax: subtotal,
          total: subtotal + 80,
          hosted_invoice_url: stripe.noHostedUrl
            ? null
            : `https://invoice.stripe.test/${id}`,
        };
      },
      pay: (id: string) => {
        if (stripe.payError) {
          throw new actual.default.errors.StripeCardError({
            type: "card_error",
            ...stripe.payError,
          });
        }
        stripe.paid.push(id);
        const amount = Number(stripe.items.at(-1)?.amount ?? 0);
        return {
          id,
          status: "paid",
          amount_paid: amount + 80,
          total: amount + 80,
          subtotal: amount,
          total_excluding_tax: amount,
          hosted_invoice_url: `https://invoice.stripe.test/${id}`,
        };
      },
    };
    readonly invoiceItems = {
      create: (params: Params) => {
        stripe.items.push(params);
        return {};
      },
    };
    readonly invoicePayments = {
      list: () => ({
        data: [{ payment: { payment_intent: "pi_shipping" } }],
      }),
    };
    readonly refunds = {
      list: () => ({ data: stripe.created }),
      create: (params: { amount: number; metadata: Params }) => {
        const lost = stripe.refundThrow;
        stripe.refundThrow = undefined;
        if (lost === "before") {
          throw new actual.default.errors.StripeConnectionError({
            message: "Network down",
          });
        }
        stripe.refunds.push(params);
        const refund = {
          id: `re_${stripe.refunds.length}`,
          amount: params.amount,
          status: stripe.refundStatus,
          metadata: params.metadata,
        };
        stripe.created.push(refund);
        if (lost === "after") {
          throw new actual.default.errors.StripeConnectionError({
            message: "Response lost",
          });
        }
        return refund;
      },
    };
  }
  return { default: FakeStripe };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("REGISTRATION_MODE", "test");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_shop");
  vi.stubEnv("SITE_URL", "https://training.example.test");
  stripe.sessions.length = 0;
  stripe.invoices.length = 0;
  stripe.items.length = 0;
  stripe.refunds.length = 0;
  stripe.paid.length = 0;
  stripe.payError = undefined;
  stripe.voided.length = 0;
  stripe.voidError = undefined;
  stripe.invoiceStatus = "open";
  stripe.noHostedUrl = false;
  stripe.refundStatus = "succeeded";
  stripe.refundThrow = undefined;
  stripe.sessionError = undefined;
  stripe.created.length = 0;
  stripe.customerUpdates.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const variant = (id: string, cents: number, stock?: number) => ({
  id,
  options: [],
  cents,
  ...(stock === undefined ? {} : { stock }),
});

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const instructor = await ctx.db.insert("users", {
      email: "teacher@example.test",
      emailVerificationTime: Date.now(),
    });
    await ctx.db.insert("profiles", { userId: instructor, isInstructor: true });
    const pool = await ctx.db.insert("registrationMaterials", {
      title: "BLS eCard",
      kind: "keycode",
      version: 1,
      archived: false,
    });
    return { admin, instructor, pool };
  });
  const admin = t.withIdentity({ subject: `${ids.admin}|session` });
  const base = {
    description: "",
    images: [],
    options: [],
    active: true,
    categoryIds: [],
    instructorsOnly: false,
  };
  const ecard = await admin.mutation(api.shopAdmin.saveProduct, {
    ...base,
    title: "BLS eCard",
    slug: "bls-ecard",
    kind: "keycode",
    variants: [variant("one", 2500)],
    taxCode: "txcd_10000000",
    materialId: ids.pool,
    instructorsOnly: true,
  });
  const manikin = await admin.mutation(api.shopAdmin.saveProduct, {
    ...base,
    title: "Adult manikin",
    slug: "adult-manikin",
    kind: "physical",
    variants: [variant("single", 19_500, 5)],
    taxCode: "txcd_99999999",
  });
  const guide = await admin.mutation(api.shopAdmin.saveProduct, {
    ...base,
    title: "Instructor guide",
    slug: "instructor-guide",
    kind: "file",
    variants: [variant("pdf", 1000)],
    file: { url: "https://files.example.test/guide.pdf", name: "Guide" },
  });
  return { t, ids, admin, ecard, manikin, guide };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

async function addCodes(f: Fixture, count: number, offset = 0) {
  await f.admin.mutation(api.registrationOperations.addStock, {
    materialId: f.ids.pool,
    input: Array.from(
      { length: count },
      (_, i) => `https://ecards.example.test/code-${offset + i}`
    ).join("\n"),
    preview: false,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function order(
  f: Fixture,
  items: {
    productId: Id<"shopProducts">;
    quantity: number;
    variantId: string;
  }[],
  options: { as?: "instructor"; consent?: boolean } = {}
) {
  const client =
    options.as === "instructor"
      ? f.t.withIdentity({ subject: `${f.ids.instructor}|session` })
      : f.t;
  const requestKey = crypto.randomUUID();
  const { url } = await client.action(api.shopCheckout.checkout, {
    items,
    email: "Buyer@Example.test",
    name: "Pat Buyer",
    requestKey,
    shippingConsent: options.consent,
  });
  const stored = await f.t.run(async (ctx) =>
    ctx.db
      .query("shopOrders")
      .withIndex("by_requestKey", (q) => q.eq("requestKey", requestKey))
      .unique()
  );
  if (!stored) {
    throw new Error("Expected an order");
  }
  return { url, order: stored };
}

async function pay(
  f: Fixture,
  orderId: Id<"shopOrders">,
  tax: number,
  extra: Record<string, unknown> = {}
) {
  const stored = await f.t.run(async (ctx) => ctx.db.get(orderId));
  if (!stored?.stripeSession) {
    throw new Error("Expected a checkout session");
  }
  await f.t.mutation(internal.shopFulfillment.paid, {
    eventId: `evt_${orderId}`,
    type: "checkout.session.completed",
    orderId,
    session: stored.stripeSession,
    amount: stored.subtotal + tax,
    tax,
    currency: "usd",
    live: false,
    paid: true,
    paidAt: Date.now(),
    paymentIntent: `pi_${orderId}`,
    ...extra,
  });
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function jobs(f: Fixture) {
  return await f.t.run(async (ctx) =>
    ctx.db.query("registrationJobs").collect()
  );
}

/** The outbox runs on a cron the test harness doesn't start. */
async function sendNotices(f: Fixture) {
  await f.t.run(async (ctx) => {
    const queued = await ctx.db.query("registrationJobs").collect();
    await Promise.all(
      queued
        .filter((job) => job.key.startsWith("shop-shipping-amount:"))
        .map((job) => ctx.db.patch(job._id, { state: "sent" }))
    );
  });
}

async function load(f: Fixture, orderId: Id<"shopOrders">) {
  const stored = await f.t.run(async (ctx) => ctx.db.get(orderId));
  if (!stored) {
    throw new Error("Order missing");
  }
  return stored;
}

describe("shop checkout", () => {
  it("keeps instructor-only items, stock, and shipping consent enforced", async () => {
    const f = await setup();
    const quote = await f.t.query(api.shop.quote, {
      items: [
        { productId: f.ecard, variantId: "one", quantity: 1 },
        { productId: f.manikin, variantId: "single", quantity: 6 },
      ],
    });
    expect(quote.lines.map((line) => line.problem)).toEqual([
      "Sign in with your instructor account to buy this item",
      "Only 5 left in stock",
    ]);
    await expect(
      order(f, [{ productId: f.ecard, variantId: "one", quantity: 1 }])
    ).rejects.toThrow("instructor account");
    await expect(
      order(f, [{ productId: f.manikin, variantId: "single", quantity: 1 }])
    ).rejects.toThrow("Agree to the later shipping charge");
    await expect(
      order(
        f,
        [
          { productId: f.manikin, variantId: "single", quantity: 3 },
          { productId: f.manikin, variantId: "single", quantity: 3 },
        ],
        { consent: true }
      )
    ).rejects.toThrow("only once");
    expect(stripe.sessions).toHaveLength(0);
  });

  it("saves the card only when something ships", async () => {
    const f = await setup();
    await order(f, [{ productId: f.guide, variantId: "pdf", quantity: 1 }]);
    await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 1 }],
      { consent: true }
    );
    const [digital, physical] = stripe.sessions;
    expect(digital?.payment_intent_data).toEqual({
      metadata: { shopOrder: expect.any(String) },
    });
    expect(digital?.shipping_address_collection).toBeUndefined();
    expect(physical?.payment_intent_data).toMatchObject({
      setup_future_usage: "off_session",
    });
    expect(physical?.shipping_address_collection).toEqual({
      allowed_countries: ["US"],
    });
    expect(physical?.custom_text).toEqual({
      submit: { message: SHIPPING_CONSENT },
    });
    expect(physical?.automatic_tax).toEqual({ enabled: true });
    expect(physical?.line_items).toEqual([
      expect.objectContaining({
        quantity: 1,
        price_data: expect.objectContaining({
          unit_amount: 19_500,
          tax_behavior: "exclusive",
          product_data: { name: "Adult manikin", tax_code: "txcd_99999999" },
        }),
      }),
    ]);
  });

  it("settles once, rejects a mismatched amount, and takes stock", async () => {
    const f = await setup();
    const { order: placed } = await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 2 }],
      { consent: true }
    );
    const stored = await load(f, placed._id);
    await expect(
      f.t.mutation(internal.shopFulfillment.paid, {
        eventId: "evt_wrong",
        type: "checkout.session.completed",
        orderId: placed._id,
        session: stored.stripeSession ?? "",
        amount: 1,
        tax: 0,
        currency: "usd",
        live: false,
        paid: true,
        paidAt: Date.now(),
      })
    ).rejects.toThrow("does not match");
    await pay(f, placed._id, 3200, {
      paymentMethod: "pm_saved",
      customer: "cus_shop",
    });
    await pay(f, placed._id, 3200);
    const paid = await load(f, placed._id);
    expect(paid.status).toBe("awaiting_shipping");
    expect(paid.tax).toBe(3200);
    expect(paid.shipping).toEqual({ state: "pending" });
    const product = await f.t.run(async (ctx) => ctx.db.get(f.manikin));
    expect(product?.variants[0]?.stock).toBe(3);
    const receipts = (await jobs(f)).filter((job) =>
      job.key.startsWith("shop-receipt:")
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.body).toContain(
      "Shipping is calculated after we order"
    );
  });
});

async function editProduct(
  f: Fixture,
  changes: { slug?: string; stock: number | undefined; stockSeen?: number }
) {
  const product = await f.t.run(async (ctx) => ctx.db.get(f.manikin));
  if (!product) {
    throw new Error("Product missing");
  }
  return await f.admin.mutation(api.shopAdmin.saveProduct, {
    id: f.manikin,
    title: product.title,
    slug: changes.slug ?? product.slug,
    description: product.description,
    kind: product.kind,
    images: product.images,
    options: product.options,
    variants: [variant("single", 19_500, changes.stock)],
    taxCode: product.taxCode,
    active: product.active,
    categoryIds: product.categoryIds,
    instructorsOnly: product.instructorsOnly,
    stockSeen:
      changes.stockSeen === undefined
        ? undefined
        : [{ id: "single", stock: changes.stockSeen }],
  });
}

async function manikinStock(f: Fixture) {
  const product = await f.t.run(async (ctx) => ctx.db.get(f.manikin));
  return product?.variants[0]?.stock;
}

const PART_LEAK = /lung|partOf|"parts"/i;

describe("shop stock", () => {
  it("holds stock while a checkout is open and gives it back when it ends unpaid", async () => {
    const f = await setup();
    const manikins = (quantity: number) =>
      order(f, [{ productId: f.manikin, variantId: "single", quantity }], {
        consent: true,
      });
    const first = await manikins(3);
    expect(await manikinStock(f)).toBe(2);
    await expect(manikins(3)).rejects.toThrow("left in stock");
    const stored = await load(f, first.order._id);
    await f.t.mutation(internal.shopFulfillment.paid, {
      eventId: "evt_expired",
      type: "checkout.session.expired",
      orderId: stored._id,
      session: stored.stripeSession ?? "",
      amount: stored.subtotal,
      tax: 0,
      currency: "usd",
      live: false,
      paid: false,
      paidAt: Date.now(),
    });
    expect(await manikinStock(f)).toBe(5);

    const abandoned = await manikins(2);
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    await f.t.mutation(internal.shopFulfillment.expireCheckouts, {});
    expect((await load(f, abandoned.order._id)).status).toBe("expired");
    expect(await manikinStock(f)).toBe(5);

    const bought = await manikins(1);
    await pay(f, bought.order._id, 0);
    expect(await manikinStock(f)).toBe(4);
  });

  it("takes and returns parts with the item, sells only complete sets, and never shows parts", async () => {
    const f = await setup();
    const lung = await f.admin.mutation(api.inventory.createItem, {
      title: "Spare lung bag",
      startingCount: 5,
    });
    const setParts = (quantity: number) =>
      f.admin.mutation(api.inventory.setParts, {
        productId: f.manikin,
        variantId: "single",
        parts: [{ productId: lung, variantId: "default", quantity }],
      });
    await setParts(2);
    const stock = async () => [
      await manikinStock(f),
      (await f.t.run((ctx) => ctx.db.get(lung)))?.variants[0]?.stock,
    ];
    const manikins = (quantity: number) =>
      order(f, [{ productId: f.manikin, variantId: "single", quantity }], {
        consent: true,
      });
    await expect(manikins(3)).rejects.toThrow(
      "Adult manikin: Only 2 left in stock"
    );
    const placed = await manikins(2);
    expect(await stock()).toEqual([3, 1]);
    const page = await f.t.query(api.shop.product, { slug: "adult-manikin" });
    expect(page?.variants[0]?.inStock).toBe(false);
    await setParts(1);
    await f.t.action(api.shopCheckout.cancelCheckout, {
      requestKey: placed.order.requestKey,
    });
    expect(await stock()).toEqual([5, 5]);

    const bought = await manikins(1);
    await pay(f, bought.order._id, 0);
    expect(await stock()).toEqual([4, 4]);
    const buyer = await f.t.run((ctx) =>
      ctx.db.insert("users", {
        email: "buyer@example.test",
        emailVerificationTime: Date.now(),
      })
    );
    const seen = JSON.stringify([
      page,
      await f.t.query(api.shop.catalog, {}),
      await f.t
        .withIdentity({ subject: `${buyer}|session` })
        .query(api.shop.myOrders, {}),
      (await jobs(f)).filter((job) => job.recipient === "buyer@example.test"),
      stripe.sessions,
      stripe.invoices,
      stripe.items,
    ]);
    expect(seen).toContain("Adult manikin");
    expect(seen).not.toMatch(PART_LEAK);

    const staffOrder = await f.admin.mutation(
      api.shopStaffOrders.createStaffOrder,
      {
        email: "clinic@example.test",
        name: "Clinic",
        lines: [{ productId: f.manikin, variantId: "single", quantity: 2 }],
        shippingAddress: ADDRESS,
        daysUntilDue: 14,
      }
    );
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stock()).toEqual([2, 2]);
    expect(JSON.stringify(stripe.items)).not.toMatch(PART_LEAK);
    await f.admin.mutation(api.shopStaffOrders.voidStaffOrder, {
      id: staffOrder,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stock()).toEqual([4, 4]);
  });

  it("counts a part sold on its own against the sets in the same cart", async () => {
    const f = await setup();
    const spare = await f.admin.mutation(api.shopAdmin.saveProduct, {
      title: "Spare face",
      slug: "spare-face",
      description: "",
      kind: "physical",
      images: [],
      options: [],
      variants: [variant("one", 900, 3)],
      active: true,
      categoryIds: [],
      instructorsOnly: false,
    });
    await f.admin.mutation(api.inventory.setParts, {
      productId: f.manikin,
      variantId: "single",
      parts: [{ productId: spare, variantId: "one", quantity: 1 }],
    });
    const cart = (quantity: number) =>
      f.t.query(api.shop.quote, {
        items: [
          { productId: f.manikin, variantId: "single", quantity: 2 },
          { productId: spare, variantId: "one", quantity },
        ],
      });
    expect((await cart(1)).lines.map((line) => line.problem)).toEqual([
      undefined,
      undefined,
    ]);
    expect((await cart(2)).lines.map((line) => line.problem)).toEqual([
      undefined,
      "Only 1 left in stock",
    ]);
  });

  it("logs every shop movement against its order", async () => {
    const f = await setup();
    const placed = await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 2 }],
      { consent: true }
    );
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    await f.t.mutation(internal.shopFulfillment.expireCheckouts, {});
    const log = await f.t.run((ctx) =>
      ctx.db.query("inventoryMovements").collect()
    );
    expect(
      log.map(({ kind, delta, stock, orderId }) => ({
        kind,
        delta,
        stock,
        orderId,
      }))
    ).toEqual([
      { kind: "starting-count", delta: 5, stock: 5, orderId: undefined },
      { kind: "shop-sale", delta: -2, stock: 3, orderId: placed.order._id },
      { kind: "shop-release", delta: 2, stock: 5, orderId: placed.order._id },
    ]);
  });

  it("gives stock back when the buyer leaves Checkout, and never for untracked units", async () => {
    const f = await setup();
    const placed = await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 5 }],
      { consent: true }
    );
    expect(await manikinStock(f)).toBe(0);
    await f.t.action(api.shopCheckout.cancelCheckout, {
      requestKey: placed.order.requestKey,
    });
    expect(await manikinStock(f)).toBe(5);
    expect((await load(f, placed.order._id)).status).toBe("expired");

    await editProduct(f, { stock: undefined });
    const untracked = await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 2 }],
      { consent: true }
    );
    await editProduct(f, { stock: 5 });
    await f.t.action(api.shopCheckout.cancelCheckout, {
      requestKey: untracked.order.requestKey,
    });
    expect(await manikinStock(f)).toBe(5);
  });

  it("retries a checkout Stripe failed to open with the same request", async () => {
    const f = await setup();
    const items = [{ productId: f.manikin, variantId: "single", quantity: 2 }];
    const requestKey = crypto.randomUUID();
    const attempt = () =>
      f.t.action(api.shopCheckout.checkout, {
        items,
        email: "buyer@example.test",
        name: "Pat Buyer",
        requestKey,
        shippingConsent: true,
      });
    stripe.sessionError = "Stripe is down";
    await expect(attempt()).rejects.toThrow();
    expect(await manikinStock(f)).toBe(5);
    stripe.sessionError = undefined;
    const { url } = await attempt();
    expect(url).toContain("checkout.stripe.test");
    expect(await manikinStock(f)).toBe(3);
    const again = await attempt();
    expect(again.url).toBe(url);
    expect(await manikinStock(f)).toBe(3);
  });

  it("applies stock edits as a change from what the editor last saw", async () => {
    const f = await setup();
    await order(
      f,
      [{ productId: f.manikin, variantId: "single", quantity: 2 }],
      { consent: true }
    );
    await editProduct(f, { stock: 5, stockSeen: 5 });
    expect(await manikinStock(f)).toBe(3);
    await editProduct(f, { stock: 8, stockSeen: 5 });
    expect(await manikinStock(f)).toBe(6);
    await editProduct(f, { stock: 10 });
    expect(await manikinStock(f)).toBe(10);
  });

  it("keeps product URLs off the shop's own pages", async () => {
    const f = await setup();
    await expect(editProduct(f, { slug: "cart", stock: 5 })).rejects.toThrow(
      "is a shop page"
    );
  });
});

describe("keycode fulfilment", () => {
  it("assigns codes in paid order and fills waiting orders when codes arrive", async () => {
    const f = await setup();
    await addCodes(f, 1);
    const first = await order(
      f,
      [{ productId: f.ecard, variantId: "one", quantity: 3 }],
      { as: "instructor" }
    );
    await pay(f, first.order._id, 0);
    let stored = await load(f, first.order._id);
    expect(stored.status).toBe("paid");
    expect(stored.waitingCodes).toBe(2);
    const second = await order(
      f,
      [{ productId: f.ecard, variantId: "one", quantity: 1 }],
      { as: "instructor" }
    );
    await pay(f, second.order._id, 0);
    const queued = await jobs(f);
    expect(queued.map((job) => job.key.split(":")[0])).toEqual(
      expect.arrayContaining(["shop-shortage", "shop-receipt"])
    );
    expect(
      queued.some((job) => job.key.startsWith(`shop-codes:${first.order._id}`))
    ).toBe(false);
    const firstReceipt = queued.find(
      (job) => job.key === `shop-receipt:${first.order._id}`
    );
    expect(firstReceipt?.body).toContain("https://ecards.example.test/code-0");
    expect(firstReceipt?.body).toContain("2 more keycodes are on the way");

    await addCodes(f, 2, 1);
    stored = await load(f, first.order._id);
    expect(stored.status).toBe("fulfilled");
    expect(stored.waitingCodes).toBe(0);
    expect((await load(f, second.order._id)).waitingCodes).toBe(1);

    await addCodes(f, 1, 3);
    expect((await load(f, second.order._id)).status).toBe("fulfilled");
    const codes = await f.t.run(async (ctx) =>
      ctx.db.query("registrationCodes").collect()
    );
    expect(codes.every((code) => code.state === "assigned")).toBe(true);
    expect(new Set(codes.map((code) => code.shopGrantId)).size).toBe(4);
    const material = await f.t.run(async (ctx) => ctx.db.get(f.ids.pool));
    expect(material).toMatchObject({ availableCount: 0, assignedCount: 4 });
    const buyer = await f.t.run((ctx) =>
      ctx.db.insert("users", {
        email: "buyer@example.test",
        emailVerificationTime: Date.now(),
      })
    );
    const portal = await f.t
      .withIdentity({ subject: `${buyer}|session` })
      .query(api.shop.myOrders, {});
    expect(portal).toHaveLength(2);
    expect(portal.flatMap((o) => o.codes).every((c) => c.ready)).toBe(true);
  });

  it("fills orders larger than one batch and stops when the pool runs dry", async () => {
    const f = await setup();
    await addCodes(f, 60);
    const big = await order(
      f,
      [{ productId: f.ecard, variantId: "one", quantity: 60 }],
      { as: "instructor" }
    );
    await pay(f, big.order._id, 0);
    expect(await load(f, big.order._id)).toMatchObject({
      status: "fulfilled",
      waitingCodes: 0,
    });
    await addCodes(f, 55, 60);
    const short = await order(
      f,
      [{ productId: f.ecard, variantId: "one", quantity: 100 }],
      { as: "instructor" }
    );
    await pay(f, short.order._id, 0);
    expect((await load(f, short.order._id)).waitingCodes).toBe(45);
    expect(
      (await jobs(f)).filter((job) => job.key.startsWith("shop-shortage:"))
    ).toHaveLength(1);
  });
});

async function shippedOrder(f: Fixture) {
  const placed = await order(
    f,
    [
      { productId: f.manikin, variantId: "single", quantity: 1 },
      { productId: f.guide, variantId: "pdf", quantity: 1 },
    ],
    { consent: true }
  );
  await pay(f, placed.order._id, 1600, {
    paymentMethod: "pm_saved",
    customer: "cus_shop",
    shippingAddress: {
      name: "Pat Buyer",
      line1: "1 Main St",
      city: "Chico",
      state: "CA",
      postalCode: "95928",
      country: "US",
    },
  });
  return placed.order._id;
}

describe("shipping charge", () => {
  it("emails the amount, charges the saved card off-session, then ships", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.invoices[0]).toMatchObject({
      customer: "cus_shop",
      collection_method: "charge_automatically",
      default_payment_method: "pm_saved",
      automatic_tax: { enabled: true },
    });
    expect(stripe.items[0]).toMatchObject({
      amount: 2400,
      tax_code: "txcd_92010001",
    });
    const shipTo = {
      name: "Pat Buyer",
      address: expect.objectContaining({ postal_code: "95928", state: "CA" }),
    };
    expect(stripe.customerUpdates).toContainEqual(
      expect.objectContaining({ shipping: expect.objectContaining(shipTo) })
    );
    expect(stripe.invoices[0]).toMatchObject({ shipping_details: shipTo });
    let stored = await load(f, id);
    expect(stored.shipping).toMatchObject({
      state: "paid",
      cents: 2400,
      tax: 80,
      paymentIntent: "pi_shipping",
    });
    expect(stored.status).toBe("paid");
    const kinds = (await jobs(f)).map((job) => job.key.split(":")[0]);
    expect(kinds.indexOf("shop-shipping-amount")).toBeLessThan(
      kinds.indexOf("shop-shipping-paid")
    );
    await f.admin.mutation(api.shopAdmin.markShipped, {
      id,
      carrier: "UPS",
      number: "1Z999",
    });
    stored = await load(f, id);
    expect(stored.status).toBe("shipped");
    expect(stored.tracking?.url).toContain("ups.com");
    await f.admin.mutation(api.shopAdmin.markDelivered, { id });
    expect((await load(f, id)).status).toBe("fulfilled");
    await expect(
      f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 100 })
    ).rejects.toThrow("already charged");
  });

  it("charges only after the buyer was emailed the amount", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.invoices).toHaveLength(0);
    const stored = await load(f, id);
    expect(stored.shipping).toMatchObject({
      state: "pending",
      error: expect.stringContaining("didn't send"),
    });
    const notice = (await jobs(f)).find((job) =>
      job.key.startsWith("shop-shipping-amount:")
    );
    expect(notice?.state).toBe("canceled");
  });

  it("won't mark an order shipped until shipping is settled", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    await expect(
      f.admin.mutation(api.shopAdmin.markShipped, {
        id,
        carrier: "UPS",
        number: "1Z999",
      })
    ).rejects.toThrow("Charge or waive shipping");
  });

  it("emails a hosted payment link when the card needs authentication", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    stripe.payError = {
      code: "authentication_required",
      message: "This payment requires authentication",
    };
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    let stored = await load(f, id);
    expect(stored.shipping).toMatchObject({
      state: "link_sent",
      hostedUrl: "https://invoice.stripe.test/in_1",
    });
    expect(stored.status).toBe("awaiting_shipping");
    const link = (await jobs(f)).find((job) =>
      job.key.startsWith("shop-shipping-link:")
    );
    expect(link?.link).toEqual({
      label: "Pay for shipping",
      url: "https://invoice.stripe.test/in_1",
    });
    await f.t.mutation(internal.shopFulfillment.shippingPaid, {
      orderId: id,
      invoiceId: "in_1",
      amount: 2400,
      tax: 0,
      paymentIntent: "pi_link",
    });
    stored = await load(f, id);
    expect(stored.shipping?.state).toBe("paid");
    expect(stored.status).toBe("paid");
    const unsent = (await jobs(f)).find((job) =>
      job.key.startsWith("shop-shipping-link:")
    );
    expect(unsent?.state).toBe("canceled");
  });

  it("lets staff waive shipping", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    await f.admin.mutation(api.shopAdmin.waiveShipping, {
      id,
      note: "Local pickup",
    });
    expect((await load(f, id)).shipping).toMatchObject({
      state: "waived",
      note: "Local pickup",
    });
    expect(stripe.invoices).toHaveLength(0);
    await expect(
      f.t.mutation(api.shopAdmin.waiveShipping, { id, note: "" })
    ).rejects.toThrow();
  });

  it("voids the open invoice when staff waive shipping after a payment link", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    stripe.payError = {
      code: "authentication_required",
      message: "This payment requires authentication",
    };
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    await f.admin.mutation(api.shopAdmin.waiveShipping, {
      id,
      note: "Buyer picked up",
    });
    expect((await load(f, id)).shipping?.state).toBe("voiding");
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.voided).toEqual(["in_1"]);
    const stored = await load(f, id);
    expect(stored.shipping).toMatchObject({
      state: "waived",
      cents: 0,
      note: "Buyer picked up",
    });
    expect(stored.status).toBe("paid");
    const waived = (await jobs(f)).find((job) =>
      job.key.startsWith("shop-shipping-waived:")
    );
    expect(waived?.body).toContain("no longer works");
    await f.t.mutation(internal.shopFulfillment.shippingNeedsPayment, {
      orderId: id,
      invoiceId: "in_1",
      hostedUrl: "https://invoice.stripe.test/in_1",
      error: "invoice.payment_failed",
    });
    expect((await load(f, id)).shipping?.state).toBe("waived");
  });

  it("keeps the payment link when Stripe refuses to void a paid invoice", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    stripe.payError = {
      code: "authentication_required",
      message: "This payment requires authentication",
    };
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    stripe.voidError = "You can only void open invoices";
    stripe.invoiceStatus = "paid";
    await f.admin.mutation(api.shopAdmin.waiveShipping, { id, note: "" });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await load(f, id)).shipping).toMatchObject({
      state: "link_sent",
      error: "Couldn't waive shipping: You can only void open invoices",
    });
    await f.t.mutation(internal.shopFulfillment.shippingPaid, {
      orderId: id,
      invoiceId: "in_1",
      amount: 2400,
      tax: 0,
    });
    expect((await load(f, id)).shipping?.state).toBe("paid");
  });
});

describe("shop refunds", () => {
  it("refunds each payment up to what it collected", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 2400 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const key = () => crypto.randomUUID();
    await expect(
      f.admin.mutation(api.shopAdmin.requestRefund, {
        id,
        payment: "shipping",
        cents: 2481,
        key: key(),
        reason: "Too much",
      })
    ).rejects.toThrow("exceeds");
    await f.admin.mutation(api.shopAdmin.requestRefund, {
      id,
      payment: "shipping",
      cents: 2480,
      key: key(),
      reason: "Shipping refund",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.refunds.at(-1)).toMatchObject({
      payment_intent: "pi_shipping",
      amount: 2480,
    });
    let stored = await load(f, id);
    expect(stored).toMatchObject({ refunded: 2480, refundReserved: 0 });
    expect(stored.status).toBe("paid");
    await f.admin.mutation(api.shopAdmin.requestRefund, {
      id,
      payment: "items",
      cents: stored.subtotal + stored.tax,
      key: key(),
      reason: "Returned",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    stored = await load(f, id);
    expect(stored.status).toBe("refunded");
    expect(stripe.refunds.at(-1)?.payment_intent).toBe(`pi_${id}`);
  });

  it("retries a refund that never reached Stripe without refunding twice", async () => {
    const f = await setup();
    const id = await shippedOrder(f);
    const refund = async () => {
      await f.admin.mutation(api.shopAdmin.requestRefund, {
        id,
        payment: "items",
        cents: 1000,
        key: crypto.randomUUID(),
        reason: "Partial",
      });
      await f.t.finishAllScheduledFunctions(vi.runAllTimers).catch(() => null);
    };
    const retry = async () => {
      vi.advanceTimersByTime(10 * 60 * 1000);
      await f.t.mutation(internal.shopFulfillment.retryRefunds, {});
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    stripe.refundThrow = "before";
    await refund();
    expect(await load(f, id)).toMatchObject({
      refunded: 0,
      refundReserved: 1000,
    });
    await retry();
    expect(stripe.refunds).toHaveLength(1);
    expect(await load(f, id)).toMatchObject({
      refunded: 1000,
      refundReserved: 0,
    });

    stripe.refundThrow = "after";
    await refund();
    expect(stripe.refunds).toHaveLength(2);
    await retry();
    expect(stripe.refunds).toHaveLength(2);
    expect(await load(f, id)).toMatchObject({
      refunded: 2000,
      refundReserved: 0,
    });
  });

  it("releases the reservation when Stripe rejects a refund and cancels owed codes on a full refund", async () => {
    const f = await setup();
    const placed = await order(
      f,
      [{ productId: f.ecard, variantId: "one", quantity: 2 }],
      { as: "instructor" }
    );
    await pay(f, placed.order._id, 0);
    stripe.refundStatus = "failed";
    await f.admin.mutation(api.shopAdmin.requestRefund, {
      id: placed.order._id,
      payment: "items",
      cents: 5000,
      key: crypto.randomUUID(),
      reason: "Duplicate",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await load(f, placed.order._id)).toMatchObject({
      refunded: 0,
      refundReserved: 0,
    });
    stripe.refundStatus = "succeeded";
    await f.admin.mutation(api.shopAdmin.requestRefund, {
      id: placed.order._id,
      payment: "items",
      cents: 5000,
      key: crypto.randomUUID(),
      reason: "Duplicate",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const stored = await load(f, placed.order._id);
    expect(stored).toMatchObject({ status: "refunded", waitingCodes: 0 });
    await addCodes(f, 2);
    const grants = await f.t.run(async (ctx) =>
      ctx.db.query("shopCodeGrants").collect()
    );
    expect(grants.every((grant) => grant.state === "canceled")).toBe(true);
    const material = await f.t.run(async (ctx) => ctx.db.get(f.ids.pool));
    expect(material?.availableCount).toBe(2);
  });
});

describe("instructor-only products", () => {
  it("keeps them out of the public shop and shows them to instructors", async () => {
    const f = await setup();
    const instructor = f.t.withIdentity({
      subject: `${f.ids.instructor}|session`,
    });
    const catalog = await f.t.query(api.shop.catalog, {});
    expect(catalog?.products.map((p) => p.slug)).not.toContain("bls-ecard");
    expect(await f.t.query(api.shop.product, { slug: "bls-ecard" })).toBeNull();
    expect(await f.t.query(api.shop.instructorCatalog, {})).toBeNull();
    expect(
      await f.t.query(api.shop.instructorProduct, { slug: "bls-ecard" })
    ).toBeNull();
    const own = await instructor.query(api.shop.instructorCatalog, {});
    expect(own?.map((p) => p.slug)).toEqual(["bls-ecard"]);
    expect(
      await instructor.query(api.shop.instructorProduct, { slug: "bls-ecard" })
    ).toMatchObject({ slug: "bls-ecard", instructorsOnly: true });
    const sitemap = await f.t.query(api.shop.sitemap, {});
    expect(sitemap.products.map((p) => p.slug)).not.toContain("bls-ecard");
    await expect(
      order(f, [{ productId: f.ecard, variantId: "one", quantity: 2 }])
    ).rejects.toThrow("Sign in with your instructor account");
  });
});

async function saveManual(f: Fixture, costCents?: number) {
  return await f.admin.mutation(api.shopAdmin.saveProduct, {
    title: "AHA BLS eCard",
    slug: "aha-bls-ecard",
    description: "",
    kind: "manual",
    images: [],
    options: [],
    variants: [{ id: "card", options: [], cents: 3800, costCents }],
    active: true,
    categoryIds: [],
    instructorsOnly: true,
  });
}

describe("delivered by staff", () => {
  it("asks staff to deliver, then emails the buyer when they mark it delivered", async () => {
    const f = await setup();
    const ecards = await saveManual(f);
    const placed = await order(
      f,
      [{ productId: ecards, variantId: "card", quantity: 12 }],
      { as: "instructor" }
    );
    await pay(f, placed.order._id, 0);
    expect((await load(f, placed.order._id)).status).toBe("paid");
    const queued = await jobs(f);
    const notice = queued.find(
      (job) => job.key === `shop-deliver:${placed.order._id}`
    );
    expect(notice?.recipient).toBe(ADMIN_EMAILS[0]);
    expect(notice?.body).toContain("12 × AHA BLS eCard");
    await expect(
      f.t.mutation(api.shopAdmin.markStaffDelivered, { id: placed.order._id })
    ).rejects.toThrow();
    await f.admin.mutation(api.shopAdmin.markStaffDelivered, {
      id: placed.order._id,
      note: "Assigned in Atlas",
    });
    const stored = await load(f, placed.order._id);
    expect(stored.status).toBe("fulfilled");
    expect(stored.staffDelivery?.note).toBe("Assigned in Atlas");
    const delivered = (await jobs(f)).find(
      (job) => job.key === `shop-delivered:${placed.order._id}`
    );
    expect(delivered?.body).toContain("Assigned in Atlas");
    await expect(
      f.admin.mutation(api.shopAdmin.markStaffDelivered, {
        id: placed.order._id,
      })
    ).rejects.toThrow("Already marked delivered");
  });
});

describe("registration materials in the shop", () => {
  it("sells a PDF material and lists its link in the receipt and portal", async () => {
    const f = await setup();
    const pdf = await f.t.run((ctx) =>
      ctx.db.insert("registrationMaterials", {
        title: "BLS Provider Manual",
        kind: "pdf",
        url: "https://files.example.test/bls.pdf",
        defaultPrice: 3800,
        version: 1,
        archived: false,
      })
    );
    const materials = await f.admin.query(api.shopAdmin.shopMaterials, {});
    expect(materials.find((m) => m.id === pdf)).toMatchObject({
      kind: "pdf",
      defaultPrice: 3800,
    });
    expect(materials.find((m) => m.id === f.ids.pool)).toMatchObject({
      kind: "keycode",
      available: 0,
      studentsWaiting: 0,
      shopWaiting: 0,
    });
    const manual = await f.admin.mutation(api.shopAdmin.saveProduct, {
      title: "BLS Provider Manual (eBook)",
      slug: "bls-manual",
      description: "",
      kind: "keycode",
      images: [],
      options: [],
      variants: [{ id: "book", options: [], cents: 3800 }],
      active: true,
      categoryIds: [],
      instructorsOnly: false,
      materialId: pdf,
    });
    const placed = await order(f, [
      { productId: manual, variantId: "book", quantity: 1 },
    ]);
    await pay(f, placed.order._id, 0);
    const stored = await load(f, placed.order._id);
    expect(stored.status).toBe("fulfilled");
    const receipt = (await jobs(f)).find(
      (job) => job.key === `shop-receipt:${placed.order._id}`
    );
    expect(receipt?.body).toContain("https://files.example.test/bls.pdf");
    expect(
      await f.t.run((ctx) => ctx.db.query("shopCodeGrants").collect())
    ).toHaveLength(0);
  });

  it("rejects a material that can't be sold", async () => {
    const f = await setup();
    const physical = await f.t.run((ctx) =>
      ctx.db.insert("registrationMaterials", {
        title: "Pocket mask",
        kind: "physical",
        version: 1,
        archived: false,
      })
    );
    await expect(
      f.admin.mutation(api.shopAdmin.saveProduct, {
        title: "Mask",
        slug: "mask",
        description: "",
        kind: "keycode",
        images: [],
        options: [],
        variants: [{ id: "m", options: [], cents: 500 }],
        active: true,
        categoryIds: [],
        instructorsOnly: false,
        materialId: physical,
      })
    ).rejects.toThrow("Choose a keycode pool, PDF, or link material");
  });
});

describe("our cost and profit", () => {
  it("keeps cost out of public data, snapshots it, and reports profit", async () => {
    const f = await setup();
    const ecards = await saveManual(f, 2100);
    const instructor = f.t.withIdentity({
      subject: `${f.ids.instructor}|session`,
    });
    const shown = JSON.stringify([
      await instructor.query(api.shop.instructorCatalog, {}),
      await instructor.query(api.shop.instructorProduct, {
        slug: "aha-bls-ecard",
      }),
      await instructor.query(api.shop.quote, {
        items: [{ productId: ecards, variantId: "card", quantity: 1 }],
      }),
    ]);
    expect(shown).not.toContain("costCents");
    expect(shown).not.toContain("2100");
    await expect(
      f.t.query(api.shopReports.profitReport, {
        from: 0,
        to: Date.now() + 1,
        live: false,
      })
    ).rejects.toThrow();

    const known = await order(
      f,
      [{ productId: ecards, variantId: "card", quantity: 2 }],
      { as: "instructor" }
    );
    await pay(f, known.order._id, 600);
    expect((await load(f, known.order._id)).lines[0]?.costCents).toBe(2100);
    const unknown = await order(f, [
      { productId: f.guide, variantId: "pdf", quantity: 1 },
    ]);
    await pay(f, unknown.order._id, 0);
    await f.admin.mutation(api.shopAdmin.requestRefund, {
      id: known.order._id,
      payment: "items",
      cents: 4100,
      key: crypto.randomUUID(),
      reason: "One card unused",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);

    const report = await f.admin.query(api.shopReports.profitReport, {
      from: 0,
      to: Date.now() + 1,
      live: false,
    });
    const first = report.orders.find((row) => row.id === known.order._id);
    expect(first).toMatchObject({
      sales: 7600,
      refunds: 3800,
      revenue: 3800,
      cost: 4200,
      profit: -400,
    });
    const second = report.orders.find((row) => row.id === unknown.order._id);
    expect(second).toMatchObject({
      revenue: 1000,
      cost: null,
      profit: null,
      unknownUnits: 1,
    });
    expect(report.products.find((p) => p.productId === f.guide)).toMatchObject({
      units: 1,
      cost: null,
      profit: null,
    });
    const live = await f.admin.query(api.shopReports.profitReport, {
      from: 0,
      to: Date.now() + 1,
      live: true,
    });
    expect(live.orders).toHaveLength(0);
  });
});

const ADDRESS = {
  name: "Front desk",
  line1: "1 Main St",
  city: "Vancouver",
  state: "WA",
  postalCode: "98660",
  country: "US",
};

describe("staff-created invoice orders", () => {
  it("invoices the customer and fulfils the order like checkout once paid", async () => {
    const f = await setup();
    await expect(
      f.t.mutation(api.shopStaffOrders.createStaffOrder, {
        email: "clinic@example.test",
        name: "Clinic",
        lines: [{ productId: f.guide, variantId: "pdf", quantity: 1 }],
        daysUntilDue: 14,
      })
    ).rejects.toThrow();
    const id = await f.admin.mutation(api.shopStaffOrders.createStaffOrder, {
      email: "Clinic@Example.test",
      name: "Riverside Clinic",
      lines: [
        {
          productId: f.manikin,
          variantId: "single",
          quantity: 2,
          cents: 18_000,
        },
        { productId: f.guide, variantId: "pdf", quantity: 1 },
      ],
      shippingAddress: ADDRESS,
      shippingCents: 2500,
      daysUntilDue: 30,
      notes: "Quote from phone call",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const open = await load(f, id);
    expect(open).toMatchObject({
      status: "invoiced",
      email: "clinic@example.test",
      subtotal: 37_000,
      staffCreated: { state: "open", invoiceId: "in_1", shippingCents: 2500 },
    });
    expect(stripe.invoices[0]).toMatchObject({
      collection_method: "send_invoice",
      days_until_due: 30,
      automatic_tax: { enabled: true },
      metadata: { shopOrder: id, shopInvoice: "order" },
    });
    expect(stripe.items.map((item) => item.amount).sort()).toEqual([
      1000, 2500, 36_000,
    ]);
    const invoiceEmail = (await jobs(f)).find(
      (job) => job.key === "shop-staff-invoice:in_1"
    );
    expect(invoiceEmail?.recipient).toBe("clinic@example.test");
    expect(await manikinStock(f)).toBe(3);

    await expect(
      f.t.mutation(internal.shopStaffOrders.invoicePaid, {
        invoiceId: "in_1",
        amount: 1,
        tax: 0,
        shippingTax: 0,
        currency: "usd",
        live: false,
        paidAt: Date.now(),
      })
    ).rejects.toThrow("Payment does not match");
    await f.t.mutation(internal.shopStaffOrders.invoicePaid, {
      invoiceId: "in_1",
      amount: 37_000 + 2500 + 3200,
      tax: 3200,
      shippingTax: 200,
      currency: "usd",
      live: false,
      paidAt: Date.now(),
      paymentIntent: "pi_invoice",
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    const paid = await load(f, id);
    expect(paid).toMatchObject({
      status: "paid",
      tax: 3000,
      paymentIntent: "pi_invoice",
      shipping: { state: "paid", cents: 2500, tax: 200 },
      staffCreated: { state: "paid" },
    });
    expect(await manikinStock(f)).toBe(3);
    const receipt = (await jobs(f)).find(
      (job) => job.key === `shop-receipt:${id}`
    );
    expect(receipt?.body).toContain("Total paid: $427.00");
    expect(receipt?.body).toContain("https://files.example.test/guide.pdf");
  });

  it("bills shipping later by invoice when there is no saved card", async () => {
    const f = await setup();
    const id = await f.admin.mutation(api.shopStaffOrders.createStaffOrder, {
      email: "clinic@example.test",
      name: "Riverside Clinic",
      lines: [{ productId: f.manikin, variantId: "single", quantity: 1 }],
      shippingAddress: ADDRESS,
      daysUntilDue: 14,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    await f.t.mutation(internal.shopStaffOrders.invoicePaid, {
      invoiceId: "in_1",
      amount: 19_500 + 900,
      tax: 900,
      shippingTax: 0,
      currency: "usd",
      live: false,
      paidAt: Date.now(),
    });
    expect((await load(f, id)).status).toBe("awaiting_shipping");
    await f.admin.mutation(api.shopAdmin.chargeShipping, { id, cents: 3000 });
    await sendNotices(f);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.invoices[1]).toMatchObject({
      collection_method: "send_invoice",
    });
    expect(stripe.paid).toHaveLength(0);
    const stored = await load(f, id);
    expect(stored.shipping).toMatchObject({
      state: "link_sent",
      hostedUrl: "https://invoice.stripe.test/in_2",
    });
  });

  it("voids an unpaid invoice, and a void from Stripe cancels the order too", async () => {
    const f = await setup();
    const create = (billingAddress?: typeof ADDRESS) =>
      f.admin.mutation(api.shopStaffOrders.createStaffOrder, {
        email: "clinic@example.test",
        name: "Riverside Clinic",
        lines: [{ productId: f.guide, variantId: "pdf", quantity: 1 }],
        billingAddress,
        daysUntilDue: 14,
      });
    await expect(create()).rejects.toThrow("Enter the full billing address");
    const first = await create(ADDRESS);
    const second = await create(ADDRESS);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.customerUpdates).toContainEqual({
      address: {
        line1: "1 Main St",
        line2: undefined,
        city: "Vancouver",
        state: "WA",
        postal_code: "98660",
        country: "US",
      },
    });
    await f.admin.mutation(api.shopStaffOrders.voidStaffOrder, { id: first });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.voided).toEqual(["in_1"]);
    expect(await load(f, first)).toMatchObject({
      status: "voided",
      staffCreated: { state: "void" },
    });
    await f.t.mutation(internal.shopStaffOrders.invoiceClosed, {
      invoiceId: "in_2",
    });
    expect((await load(f, second)).status).toBe("voided");
    const list = await f.admin.query(api.shopAdmin.orders, {
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(list.page.map((o) => o._id)).toEqual(
      expect.arrayContaining([first, second])
    );
  });

  it("holds stock while the invoice is payable and gives it back when voided", async () => {
    const f = await setup();
    const create = () =>
      f.admin.mutation(api.shopStaffOrders.createStaffOrder, {
        email: "clinic@example.test",
        name: "Riverside Clinic",
        lines: [{ productId: f.manikin, variantId: "single", quantity: 4 }],
        shippingAddress: ADDRESS,
        daysUntilDue: 14,
      });
    const id = await create();
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await manikinStock(f)).toBe(1);
    await expect(create()).rejects.toThrow("Only 1 of");
    await f.admin.mutation(api.shopStaffOrders.voidStaffOrder, { id });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await manikinStock(f)).toBe(5);
  });

  it("keeps an invoice Stripe couldn't close, so paying it still settles the order", async () => {
    const f = await setup();
    stripe.noHostedUrl = true;
    stripe.voidError = "Stripe is unreachable";
    const id = await f.admin.mutation(api.shopStaffOrders.createStaffOrder, {
      email: "clinic@example.test",
      name: "Riverside Clinic",
      lines: [{ productId: f.manikin, variantId: "single", quantity: 1 }],
      shippingAddress: ADDRESS,
      daysUntilDue: 14,
    });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await load(f, id)).toMatchObject({
      stripeCustomerId: "cus_shop",
      staffCreated: { state: "failed", invoiceId: "in_1" },
    });

    await f.admin.mutation(api.shopStaffOrders.retryStaffInvoice, { id });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stripe.invoices).toHaveLength(1);
    expect(await load(f, id)).toMatchObject({
      staffCreated: { state: "failed", invoiceId: "in_1" },
    });

    await f.t.mutation(internal.shopStaffOrders.invoicePaid, {
      invoiceId: "in_1",
      amount: 19_500 + 80,
      tax: 80,
      shippingTax: 0,
      currency: "usd",
      live: false,
      paidAt: Date.now(),
    });
    expect((await load(f, id)).paidAt).toBeDefined();
    expect(await manikinStock(f)).toBe(4);
  });
});
