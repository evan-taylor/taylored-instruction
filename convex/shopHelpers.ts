import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import { ADMIN_EMAILS } from "../shared/adminEmails";
import { BATCH, formatMoney } from "../shared/registration/domain";
import { shopOrderStatus, variantTitle } from "../shared/shop/domain";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { activeAlignment } from "./aligned";
import { audit, enqueue, nextCode } from "./registrationHelpers";

/** Signed-in instructors and aligned instructors may buy instructor-only items. */
export async function instructorAccess(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) {
    return false;
  }
  const profile = await ctx.db
    .query("profiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  return Boolean(
    (profile?.isInstructor && !profile.deactivatedAt) ||
      (await activeAlignment(ctx, userId))
  );
}

export async function imageUrls(
  ctx: QueryCtx,
  images: Doc<"shopProducts">["images"]
) {
  return await Promise.all(
    images.map(async (image) => ({
      url: (await ctx.storage.getUrl(image.storageId)) ?? "",
      alt: image.alt,
      storageId: image.storageId,
    }))
  );
}

export function variantLabel(
  product: Pick<Doc<"shopProducts">, "options">,
  variant: Doc<"shopProducts">["variants"][number]
) {
  return product.options.length ? variantTitle(variant.options) : "";
}

/** Everything Stripe collected for this order, before refunds. */
export function paidTotal(order: Doc<"shopOrders">) {
  if (order.paidAt === undefined) {
    return 0;
  }
  const shipping =
    order.shipping?.state === "paid"
      ? (order.shipping.cents ?? 0) + (order.shipping.tax ?? 0)
      : 0;
  return order.subtotal + order.tax + shipping;
}

/** Recomputes the stored status from the order's facts. */
export async function refreshStatus(
  ctx: MutationCtx,
  orderId: Id<"shopOrders">
) {
  const order = await ctx.db.get(orderId);
  if (!order || order.paidAt === undefined) {
    return order;
  }
  const status = shopOrderStatus({ ...order, paid: paidTotal(order) });
  if (status !== order.status) {
    await ctx.db.patch(order._id, { status });
  }
  return { ...order, status };
}

/**
 * Queues a shop email in the registration outbox. The key's first segment
 * names the message kind; the rest makes it unique, so retries never resend.
 */
export async function shopEmail(
  ctx: MutationCtx,
  order: Doc<"shopOrders">,
  key: string,
  subject: string,
  body: string,
  link?: { label: string; url: string }
) {
  await enqueue(ctx, {
    key,
    kind: "email",
    recipient: order.email,
    subject,
    body,
    due: Date.now(),
    link: link ?? { label: "View your order", url: "/registrations" },
  });
}

/** Drops an email that hasn't gone out yet and is no longer true. */
export async function cancelShopEmail(ctx: MutationCtx, key: string) {
  const job = await ctx.db
    .query("registrationJobs")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (job?.state === "pending") {
    await ctx.db.patch(job._id, { state: "canceled" });
  }
}

/** The email asking the buyer to pay shipping on Stripe's hosted page. */
export function shippingLinkKey(orderId: Id<"shopOrders">, invoiceId: string) {
  return `shop-shipping-link:${orderId}:${invoiceId}`;
}

/** The outbox job that tells the buyer the shipping amount before the charge. */
export function shippingNoticeKey(orderId: Id<"shopOrders">, at: number) {
  return `shop-shipping-amount:${orderId}:${at}`;
}

type StockLine = {
  productId: Id<"shopProducts">;
  variantId: string;
  quantity: number;
};

/**
 * Moves tracked stock: -1 holds it when checkout opens, +1 gives it back when
 * the checkout ends unpaid. Returns the units it actually moved, so an
 * untracked variant is never given back stock it didn't hold. Tracked stock
 * never goes below zero.
 */
export async function adjustStock(
  ctx: MutationCtx,
  lines: StockLine[],
  direction: 1 | -1
) {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const moved = await Promise.all(
    productIds.map(async (productId) => {
      const found = await ctx.db.get(productId);
      if (!found) {
        return [];
      }
      const ordered = lines.filter((line) => line.productId === productId);
      const changes: StockLine[] = [];
      const variants = found.variants.map((variant) => {
        const count = ordered
          .filter((line) => line.variantId === variant.id)
          .reduce((sum, line) => sum + line.quantity, 0);
        if (variant.stock === undefined || count === 0) {
          return variant;
        }
        const stock = Math.max(0, variant.stock + direction * count);
        changes.push({
          productId,
          variantId: variant.id,
          quantity: Math.abs(stock - variant.stock),
        });
        return { ...variant, stock };
      });
      await ctx.db.patch(found._id, { variants });
      return changes;
    })
  );
  return moved.flat().filter((line) => line.quantity > 0);
}

/** Gives back the stock an unpaid checkout was holding. */
export async function releaseStock(ctx: MutationCtx, order: Doc<"shopOrders">) {
  if (!order.heldStock || order.paidAt !== undefined) {
    return;
  }
  await adjustStock(ctx, order.heldStock, 1);
  await ctx.db.patch(order._id, { heldStock: undefined });
}

/** Marks shipping free, emails the buyer, and logs who waived it. */
export async function waiveShippingCharge(
  ctx: MutationCtx,
  order: Doc<"shopOrders">,
  actor: string,
  note: string | undefined
) {
  const invoiceId = order.shipping?.invoiceId;
  if (invoiceId) {
    await cancelShopEmail(ctx, shippingLinkKey(order._id, invoiceId));
  }
  await ctx.db.patch(order._id, {
    shipping: {
      state: "waived",
      cents: 0,
      at: Date.now(),
      actor,
      note,
      invoiceId: order.shipping?.invoiceId,
    },
  });
  await refreshStatus(ctx, order._id);
  await shopEmail(
    ctx,
    order,
    `shop-shipping-waived:${order._id}`,
    `Free shipping on order ${order.number}`,
    `Good news: there's no shipping charge on order ${order.number}. ${order.shipping?.invoiceId ? "The payment link we sent earlier no longer works and there's nothing to pay. " : ""}We'll email you tracking details when it ships.`
  );
  await audit(ctx, actor, "shop-shipping-waived", order._id, note ?? "");
}

export function itemSummary(lines: Doc<"shopOrders">["lines"]) {
  return lines
    .map(
      (line) =>
        `- ${line.quantity} × ${line.title}${line.variantTitle ? ` (${line.variantTitle})` : ""}: ${formatMoney(line.cents * line.quantity)}`
    )
    .join("\n");
}

/** Keycode products draw from a shared keycode pool, never a session bank. */
/** A shared keycode pool, a PDF, or a link: what a material product can sell. */
export function sellableMaterial(material: Doc<"registrationMaterials">) {
  if (material.kind === "keycode") {
    return !material.perSession;
  }
  if (material.kind === "pdf" || material.kind === "link") {
    return Boolean(material.storageId || material.url);
  }
  return false;
}

export async function materialForSale(
  ctx: QueryCtx,
  materialId: Id<"registrationMaterials"> | undefined
) {
  const material = materialId ? await ctx.db.get(materialId) : null;
  if (!(material && !material.archived && sellableMaterial(material))) {
    throw new ConvexError(
      "Choose a keycode pool, PDF, or link material from Materials"
    );
  }
  return material;
}

/** Registration students waiting on the shared pool are served first. */
async function registrationWaiting(
  ctx: QueryCtx,
  materialId: Id<"registrationMaterials">
) {
  const pending = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_materialId_and_sessionId_and_state_and_paidAt", (q) =>
      q
        .eq("materialId", materialId)
        .eq("sessionId", undefined)
        .eq("state", "pending")
    )
    .first();
  return pending !== null;
}

async function assignShopCode(
  ctx: MutationCtx,
  grant: Doc<"shopCodeGrants">,
  code: Doc<"registrationCodes">
) {
  const material = await ctx.db.get(code.materialId);
  if (material) {
    await ctx.db.patch(material._id, {
      availableCount: Math.max(0, (material.availableCount ?? 0) - 1),
      assignedCount: (material.assignedCount ?? 0) + 1,
    });
  }
  await ctx.db.patch(code._id, { state: "assigned", shopGrantId: grant._id });
  await ctx.db.patch(grant._id, {
    state: "ready",
    codeId: code._id,
    url: code.url,
  });
}

/**
 * Fills waiting shop keycodes in the order they were paid, after any
 * registration students waiting on the same pool. Each order that received
 * codes gets one email listing them.
 */
/**
 * Fills pending shop grants from the pool in paid order and emails each
 * buyer their new codes. `quiet` is an order being paid right now: its
 * codes go in the receipt instead of an email of their own.
 */
export async function fillShopCodes(
  ctx: MutationCtx,
  materialId: Id<"registrationMaterials">,
  quiet?: Id<"shopOrders">
) {
  if (await registrationWaiting(ctx, materialId)) {
    return 0;
  }
  const grants = await ctx.db
    .query("shopCodeGrants")
    .withIndex("by_materialId_and_state_and_paidAt", (q) =>
      q.eq("materialId", materialId).eq("state", "pending")
    )
    .take(BATCH);
  const filled = new Map<Id<"shopOrders">, Doc<"shopCodeGrants">[]>();
  let count = 0;
  for (const grant of grants) {
    // biome-ignore lint/performance/noAwaitInLoops: each assignment changes the pool the next read sees
    const code = await nextCode(ctx, materialId, undefined);
    if (!code) {
      break;
    }
    await assignShopCode(ctx, grant, code);
    count += 1;
    filled.set(grant.orderId, [
      ...(filled.get(grant.orderId) ?? []),
      { ...grant, url: code.url, codeId: code._id, state: "ready" },
    ]);
  }
  await Promise.all(
    [...filled].map(([orderId, ready]) =>
      codesReady(ctx, orderId, ready, orderId === quiet)
    )
  );
  return count;
}

async function codesReady(
  ctx: MutationCtx,
  orderId: Id<"shopOrders">,
  ready: Doc<"shopCodeGrants">[],
  quiet: boolean
) {
  const order = await ctx.db.get(orderId);
  if (!order) {
    return;
  }
  const grants = await ctx.db
    .query("shopCodeGrants")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .collect();
  const waiting = grants.filter((grant) => grant.state === "pending").length;
  await ctx.db.patch(order._id, { waitingCodes: waiting });
  await refreshStatus(ctx, order._id);
  if (quiet) {
    return;
  }
  const delivered = grants.filter((grant) => grant.state === "ready").length;
  const codes = ready.map((grant) => `- ${grant.title}: ${grant.url}`);
  await shopEmail(
    ctx,
    order,
    `shop-codes:${order._id}:${delivered}`,
    `Your keycodes for order ${order.number}`,
    [
      `Here ${ready.length === 1 ? "is your keycode" : `are your ${ready.length} keycodes`} for order ${order.number}. Open each link to redeem it.`,
      ...codes,
      waiting
        ? `${waiting} more ${waiting === 1 ? "keycode is" : "keycodes are"} on the way. We'll email ${waiting === 1 ? "it" : "them"} as soon as ${waiting === 1 ? "it's" : "they're"} ready.`
        : "Your keycodes are also saved in your order history when you sign in with this email address.",
    ].join("\n")
  );
}

/** Tells staff a paid shop order is waiting on keycode stock. */
export async function reportShortage(
  ctx: MutationCtx,
  order: Doc<"shopOrders">,
  material: Doc<"registrationMaterials">,
  waiting: number
) {
  await enqueue(ctx, {
    key: `shop-shortage:${order._id}:${material._id}`,
    kind: "email",
    recipient: process.env.REGISTRATION_ADMIN_EMAIL ?? ADMIN_EMAILS[0] ?? "",
    subject: `Keycodes needed for shop order ${order.number}`,
    body: `Shop order ${order.number} (${order.email}) is waiting for ${waiting} ${material.title} ${waiting === 1 ? "keycode" : "keycodes"}. Add links to that material's inventory and they are sent automatically.`,
    due: Date.now(),
  });
  await audit(
    ctx,
    "system",
    "shop-code-shortage",
    order._id,
    `${waiting} × ${material.title}`
  );
}
