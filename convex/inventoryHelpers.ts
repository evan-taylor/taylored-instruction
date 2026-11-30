import { ConvexError } from "convex/values";
import { BATCH } from "../shared/registration/domain";
import type { InventoryMovementKind } from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

type StockLine = {
  productId: Id<"shopProducts">;
  variantId: string;
  quantity: number;
};

type Movement = {
  kind: InventoryMovementKind;
  orderId?: Id<"shopOrders">;
  seatId?: Id<"registrationSeats">;
  actor?: string;
  note?: string;
};

/**
 * Moves tracked stock and logs each change: -1 takes units, +1 gives them
 * back. Returns the units it actually moved, so an untracked variant is never
 * given back stock it didn't hold. Tracked stock never goes below zero. Units
 * given back go to attendees still waiting on a short item first.
 */
export async function adjustStock(
  ctx: MutationCtx,
  lines: StockLine[],
  direction: 1 | -1,
  movement: Movement
) {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const now = Date.now();
  const moved = await Promise.all(
    productIds.map(async (productId) => {
      const found = await ctx.db.get(productId);
      if (!found) {
        return [];
      }
      const ordered = lines.filter((line) => line.productId === productId);
      const changes: (StockLine & { before: number; after: number })[] = [];
      const variants = found.variants.map((variant) => {
        const count = ordered
          .filter((line) => line.variantId === variant.id)
          .reduce((sum, line) => sum + line.quantity, 0);
        if (variant.stock === undefined || count === 0) {
          return variant;
        }
        const stock = Math.max(0, variant.stock + direction * count);
        if (stock !== variant.stock) {
          changes.push({
            productId,
            variantId: variant.id,
            quantity: Math.abs(stock - variant.stock),
            before: variant.stock,
            after: stock,
          });
        }
        return { ...variant, stock };
      });
      await ctx.db.patch(found._id, { variants });
      await Promise.all(
        changes.map((change) =>
          recordMovement(ctx, found, change.variantId, change, {
            ...movement,
            at: now,
          })
        )
      );
      return changes;
    })
  );
  const changed = moved.flat();
  if (direction === 1) {
    await changed.reduce(async (before, change) => {
      await before;
      await fillShortages(ctx, change.productId, change.variantId);
    }, Promise.resolve());
  }
  return changed.map(({ productId, variantId, quantity }) => ({
    productId,
    variantId,
    quantity,
  }));
}

/** Logs one stock change and alerts staff when it crosses the low-stock line. */
export async function recordMovement(
  ctx: MutationCtx,
  product: Doc<"shopProducts">,
  variantId: string,
  { before, after }: { before: number; after: number },
  movement: Movement & { at: number }
) {
  await ctx.db.insert("inventoryMovements", {
    productId: product._id,
    variantId,
    delta: after - before,
    stock: after,
    ...movement,
  });
  const lowStock = product.variants.find((v) => v.id === variantId)?.lowStock;
  if (lowStock !== undefined && before > lowStock && after <= lowStock) {
    await ctx.scheduler.runAfter(0, internal.inventory.lowStockAlert, {
      productId: product._id,
      variantId,
    });
  }
}

/**
 * Whether a seat's class ran, so a unit set aside for it is gone. A canceled
 * class never used its units. A class canceled after it ran keeps them because
 * `settleStartedHolds` already marked them consumed once its date passed.
 */
async function classStarted(
  ctx: QueryCtx,
  seat: Doc<"registrationSeats"> | null
) {
  const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
  return Boolean(
    session && session.state !== "canceled" && session.firstStart <= Date.now()
  );
}

/** The class is still ahead, or the seat has no class and the item is owed. */
export async function upcoming(
  ctx: QueryCtx,
  seat: Doc<"registrationSeats"> | null
) {
  if (!seat) {
    return false;
  }
  const session = seat.sessionId ? await ctx.db.get(seat.sessionId) : null;
  return !session || session.firstStart > Date.now();
}

/** The linked physical materials a seat is owed right now. */
async function owedMaterials(
  ctx: QueryCtx,
  seat: Doc<"registrationSeats"> | null
) {
  if (!seat || (seat.state !== "held" && seat.state !== "active")) {
    return { owed: [], handedOut: new Set<string>() };
  }
  const entitlements = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
    .take(BATCH);
  const ids = [
    ...new Set(seat.snapshot.materials.map((item) => item.materialId)),
  ].filter((id) => !seat.excludedMaterialIds?.includes(id));
  const materials = await Promise.all(ids.map((id) => ctx.db.get(id)));
  const owed = materials.filter(
    (material): material is Doc<"registrationMaterials"> => {
      if (!(material?.kind === "physical" && material.inventory)) {
        return false;
      }
      const granted = entitlements.filter((e) => e.materialId === material._id);
      return !(granted.length && granted.every((e) => e.state === "canceled"));
    }
  );
  const handedOut = new Set<string>(
    entitlements.filter((e) => e.state === "fulfilled").map((e) => e.materialId)
  );
  return { owed, handedOut };
}

/**
 * Brings a seat's set-aside physical items in line with what it is owed:
 * takes a unit for each newly owed item, and gives back units no longer owed
 * unless the class already started. Registration never fails for stock unless
 * `block` is set and the material refuses registrations when it is out.
 */
export async function syncSeatInventory(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  block = false
) {
  const seat = await ctx.db.get(seatId);
  const [{ owed, handedOut }, holds] = await Promise.all([
    owedMaterials(ctx, seat),
    ctx.db
      .query("inventoryHolds")
      .withIndex("by_seatId", (q) => q.eq("seatId", seatId))
      .take(BATCH),
  ]);
  const owedIds = new Set(owed.map((material) => material._id));
  const stale = holds.filter(
    (hold) =>
      (hold.state === "held" || hold.state === "short") &&
      !owedIds.has(hold.materialId)
  );
  const started = stale.length ? await classStarted(ctx, seat) : false;
  await stale.reduce(async (before, hold) => {
    await before;
    const kept = hold.state === "held" && started;
    await ctx.db.patch(hold._id, {
      state: kept ? "consumed" : "released",
      at: Date.now(),
    });
    if (hold.state === "held" && !started) {
      await adjustStock(
        ctx,
        [{ productId: hold.productId, variantId: hold.variantId, quantity: 1 }],
        1,
        { kind: "cancellation", seatId }
      );
    }
  }, Promise.resolve());
  const missing = owed.filter(
    (material) =>
      !(
        handedOut.has(material._id) ||
        holds.some(
          (hold) =>
            hold.materialId === material._id && hold.state !== "released"
        )
      )
  );
  await missing.reduce(async (before, material) => {
    await before;
    await takeUnit(ctx, seatId, material, block);
  }, Promise.resolve());
}

async function takeUnit(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  material: Doc<"registrationMaterials">,
  block: boolean
) {
  const link = material.inventory;
  const product = link ? await ctx.db.get(link.productId) : null;
  const variant = product?.variants.find((v) => v.id === link?.variantId);
  if (!(link && variant) || variant.stock === undefined) {
    return;
  }
  if (block && material.blockWhenOut && variant.stock < 1) {
    throw new ConvexError(
      `${material.title} is out of stock, so this class can't take new registrations right now. Contact us and we'll help.`
    );
  }
  const moved = await adjustStock(
    ctx,
    [{ productId: link.productId, variantId: link.variantId, quantity: 1 }],
    -1,
    { kind: "registration", seatId }
  );
  const holdId = await ctx.db.insert("inventoryHolds", {
    seatId,
    materialId: material._id,
    productId: link.productId,
    variantId: link.variantId,
    state: moved.length ? "held" : "short",
    at: Date.now(),
  });
  if (!moved.length) {
    await ctx.scheduler.runAfter(0, internal.inventory.shortageAlert, {
      holdId,
    });
  }
}

/** Gives returned or received units to attendees still waiting, oldest first. */
async function fillShortages(
  ctx: MutationCtx,
  productId: Id<"shopProducts">,
  variantId: string
) {
  const short = await ctx.db
    .query("inventoryHolds")
    .withIndex("by_productId_and_variantId_and_state", (q) =>
      q
        .eq("productId", productId)
        .eq("variantId", variantId)
        .eq("state", "short")
    )
    .take(BATCH);
  const outOfStock = await short.reduce(async (before, hold) => {
    if (await before) {
      return true;
    }
    const seat = await ctx.db.get(hold.seatId);
    const owed = seat?.state === "held" || seat?.state === "active";
    if (!(owed && (await upcoming(ctx, seat)))) {
      await ctx.db.patch(hold._id, { state: "released", at: Date.now() });
      return false;
    }
    const moved = await adjustStock(
      ctx,
      [{ productId, variantId, quantity: 1 }],
      -1,
      { kind: "registration", seatId: hold.seatId, note: "Filled a shortage" }
    );
    if (!moved.length) {
      return true;
    }
    await ctx.db.patch(hold._id, { state: "held", at: Date.now() });
    return false;
  }, Promise.resolve(false));
  if (!outOfStock && short.length === BATCH) {
    await fillShortages(ctx, productId, variantId);
  }
}

/**
 * A transferred attendee keeps the items set aside for them and the items they
 * already have, so the new seat never takes a second unit of either. A unit
 * set aside for a class that already happened was used by that class.
 */
export async function moveHolds(
  ctx: MutationCtx,
  from: Id<"registrationSeats">,
  to: Id<"registrationSeats">
) {
  const [source, holds, entitlements] = await Promise.all([
    ctx.db.get(from),
    ctx.db
      .query("inventoryHolds")
      .withIndex("by_seatId", (q) => q.eq("seatId", from))
      .take(BATCH),
    ctx.db
      .query("registrationEntitlements")
      .withIndex("by_seatId", (q) => q.eq("seatId", from))
      .take(BATCH),
  ]);
  const started = await classStarted(ctx, source);
  await Promise.all(
    holds
      .filter((hold) => hold.state !== "released")
      .map((hold) =>
        ctx.db.patch(hold._id, {
          seatId: to,
          ...(started && hold.state === "held"
            ? { state: "consumed" as const, at: Date.now() }
            : {}),
        })
      )
  );
  const handedOut = entitlements.filter(
    (e) =>
      e.kind === "physical" &&
      e.state === "fulfilled" &&
      !holds.some((hold) => hold.materialId === e.materialId)
  );
  await Promise.all(
    handedOut.map(async (entitlement) => {
      const material = await ctx.db.get(entitlement.materialId);
      if (!material?.inventory) {
        return;
      }
      await ctx.db.insert("inventoryHolds", {
        seatId: to,
        materialId: material._id,
        ...material.inventory,
        state: "consumed",
        at: Date.now(),
      });
    })
  );
  await syncSeatInventory(ctx, to);
}

/**
 * Units set aside for a class whose date has passed have been used, and
 * attendees still short for it no longer need one. Runs on a schedule so a
 * later cancellation, date change, or transfer can't give those units back.
 */
export async function settleStartedHolds(
  ctx: MutationCtx,
  state: "held" | "short",
  cursor: string | null
) {
  const page = await ctx.db
    .query("inventoryHolds")
    .withIndex("by_state", (q) => q.eq("state", state))
    .paginate({ cursor, numItems: BATCH });
  await Promise.all(
    page.page.map(async (hold) => {
      if (await classStarted(ctx, await ctx.db.get(hold.seatId))) {
        await ctx.db.patch(hold._id, {
          state: state === "held" ? "consumed" : "released",
          at: Date.now(),
        });
      }
    })
  );
  return page;
}

/** Staff handed the item over, so its unit has left storage. */
export async function consumeHolds(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  materialId: Id<"registrationMaterials">
) {
  const holds = await ctx.db
    .query("inventoryHolds")
    .withIndex("by_seatId", (q) => q.eq("seatId", seatId))
    .take(BATCH);
  await Promise.all(
    holds
      .filter(
        (hold) =>
          hold.materialId === materialId &&
          (hold.state === "held" || hold.state === "short")
      )
      .map((hold) =>
        ctx.db.patch(hold._id, { state: "consumed", at: Date.now() })
      )
  );
}
