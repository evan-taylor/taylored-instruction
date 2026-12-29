import { ConvexError } from "convex/values";
import { BATCH } from "../shared/registration/domain";
import type {
  InventoryMovementKind,
  StockItem,
} from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

type StockLine = StockItem & {
  quantity: number;
  /** The item these units are packed with. */
  partOf?: StockItem;
};

type Movement = {
  kind: InventoryMovementKind;
  orderId?: Id<"shopOrders">;
  seatId?: Id<"registrationSeats">;
  actor?: string;
  note?: string;
};

export function itemKey({ productId, variantId }: StockItem) {
  return `${productId}:${variantId}`;
}

/** Units on a hold; holds from before parts existed carry no quantity. */
export function holdUnits(hold: Doc<"inventoryHolds">) {
  return hold.quantity ?? 1;
}

/** Runs each step after the last one, because they change the same counts. */
async function inOrder<T>(items: T[], step: (item: T) => Promise<void>) {
  await items.reduce(async (before, item) => {
    await before;
    await step(item);
  }, Promise.resolve());
}

async function stockVariant(ctx: QueryCtx, item: StockItem) {
  const product = await ctx.db.get(item.productId);
  return product?.variants.find((variant) => variant.id === item.variantId);
}

/** Every item that has this one packed with it. */
export async function packedIn(ctx: QueryCtx, item: StockItem) {
  const products = await ctx.db.query("shopProducts").collect();
  return products.flatMap((product) =>
    product.variants
      .filter((variant) =>
        variant.parts?.some((part) => itemKey(part) === itemKey(item))
      )
      .map((variant) => ({
        productId: product._id,
        variantId: variant.id,
        title: product.title,
      }))
  );
}

/**
 * How many complete sets can go out from available stock, and the items that
 * run out first. Undefined for an item without parts.
 */
export async function completeSets(ctx: QueryCtx, item: StockItem) {
  const variant = await stockVariant(ctx, item);
  if (variant?.stock === undefined || !variant.parts?.length) {
    return;
  }
  const { productId, variantId } = item;
  const each = [{ productId, variantId, quantity: 1 }, ...variant.parts];
  const allowed = await Promise.all(
    each.map(async ({ quantity, ...stock }) => ({
      ...stock,
      sets: Math.floor(
        ((await stockVariant(ctx, stock))?.stock ?? 0) / quantity
      ),
    }))
  );
  const count = Math.min(...allowed.map(({ sets }) => sets));
  return {
    count,
    limits: allowed
      .filter(({ sets }) => sets === count)
      .map((stock) => ({
        productId: stock.productId,
        variantId: stock.variantId,
      })),
  };
}

/** Adds the stock items each line is packed with. */
async function withParts(ctx: QueryCtx, lines: StockLine[]) {
  const parts = await Promise.all(
    lines.map(async (line) => {
      const variant = await stockVariant(ctx, line);
      return (variant?.parts ?? []).map((part) => ({
        ...part,
        quantity: part.quantity * line.quantity,
        partOf: { productId: line.productId, variantId: line.variantId },
      }));
    })
  );
  return [...lines, ...parts.flat()];
}

/**
 * How many of each line its stock allows, counting the items it's packed with
 * and what earlier lines already use. Undefined when stock isn't tracked.
 */
export async function lineLimits(ctx: QueryCtx, lines: StockLine[]) {
  const needs = await Promise.all(
    lines.map(async (line) => {
      const variant = await stockVariant(ctx, line);
      if (variant?.stock === undefined) {
        return [];
      }
      const parts = await Promise.all(
        (variant.parts ?? []).map(async (part) => ({
          key: itemKey(part),
          each: part.quantity,
          stock: (await stockVariant(ctx, part))?.stock ?? 0,
        }))
      );
      return [{ key: itemKey(line), each: 1, stock: variant.stock }, ...parts];
    })
  );
  const left = new Map(
    needs.flat().map((need) => [need.key, need.stock] as const)
  );
  return lines.map((line, index) => {
    const need = needs[index] ?? [];
    const limit = need.length
      ? Math.min(
          ...need.map(({ key, each }) =>
            Math.floor((left.get(key) ?? 0) / each)
          )
        )
      : undefined;
    if (limit !== undefined && line.quantity > 0 && line.quantity <= limit) {
      for (const { key, each } of need) {
        left.set(key, (left.get(key) ?? 0) - line.quantity * each);
      }
    }
    return limit;
  });
}

/** Units that can go out complete, or undefined when stock isn't tracked. */
export async function completeStock(ctx: QueryCtx, item: StockItem) {
  const [limit] = await lineLimits(ctx, [{ ...item, quantity: 1 }]);
  return limit;
}

/** Takes stock for a shop order, along with everything packed with it. */
export async function takeStock(
  ctx: MutationCtx,
  lines: StockLine[],
  movement: Movement
) {
  const wanted = lines.map(({ productId, variantId, quantity }) => ({
    productId,
    variantId,
    quantity,
  }));
  return await adjustStock(ctx, await withParts(ctx, wanted), -1, movement);
}

/** One line per variant and the item it's packed with, in the order given. */
function mergeLines(lines: StockLine[]) {
  const merged = new Map<string, StockLine>();
  for (const line of lines) {
    const key = `${line.variantId}|${line.partOf ? itemKey(line.partOf) : ""}`;
    const quantity = (merged.get(key)?.quantity ?? 0) + line.quantity;
    merged.set(key, { ...line, quantity });
  }
  return [...merged.values()];
}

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
): Promise<StockLine[]> {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const now = Date.now();
  const moved = await Promise.all(
    productIds.map(async (productId) => {
      const found = await ctx.db.get(productId);
      if (!found) {
        return [];
      }
      const counts = new Map(
        found.variants.map((variant) => [variant.id, variant.stock])
      );
      const changes: (StockLine & { before: number; after: number })[] = [];
      for (const line of mergeLines(
        lines.filter((item) => item.productId === productId)
      )) {
        const before = counts.get(line.variantId);
        if (before === undefined) {
          continue;
        }
        const after = Math.max(0, before + direction * line.quantity);
        if (after !== before) {
          counts.set(line.variantId, after);
          changes.push({
            ...line,
            quantity: Math.abs(after - before),
            before,
            after,
          });
        }
      }
      await ctx.db.patch(found._id, {
        variants: found.variants.map((variant) =>
          variant.stock === undefined
            ? variant
            : { ...variant, stock: counts.get(variant.id) }
        ),
      });
      await inOrder(changes, (change) =>
        recordMovement(ctx, found, change.variantId, change, {
          ...movement,
          partOf: change.partOf,
          at: now,
        })
      );
      return changes;
    })
  );
  const changed = moved.flat();
  if (direction === 1) {
    await inOrder(changed, (change) =>
      fillShortages(ctx, change.productId, change.variantId)
    );
  }
  return changed.map(({ before: _before, after: _after, ...line }) => line);
}

/** Logs one stock change and alerts staff when it crosses the low-stock line. */
export async function recordMovement(
  ctx: MutationCtx,
  product: Doc<"shopProducts">,
  variantId: string,
  { before, after }: { before: number; after: number },
  movement: Movement & { partOf?: StockItem; at: number }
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

function outstanding(hold: Doc<"inventoryHolds">) {
  return hold.state === "held" || hold.state === "short";
}

/**
 * Short rows come first: giving units back fills shortages, and a row about to
 * be released must not be handed one of them.
 */
function shortFirst(holds: Doc<"inventoryHolds">[]) {
  return [
    ...holds.filter((hold) => hold.state === "short"),
    ...holds.filter((hold) => hold.state !== "short"),
  ];
}

function seatHolds(ctx: QueryCtx, seatId: Id<"registrationSeats">) {
  return ctx.db
    .query("inventoryHolds")
    .withIndex("by_seatId", (q) => q.eq("seatId", seatId))
    .collect();
}

/**
 * Brings a seat's set-aside physical items in line with what it is owed:
 * takes a unit for each newly owed item and what it's packed with, and gives
 * back what each hold recorded once it's no longer owed, unless the class
 * already started. Registration never fails for stock unless `block` is set
 * and the material refuses registrations when it is out.
 */
export async function syncSeatInventory(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  block = false
) {
  const seat = await ctx.db.get(seatId);
  const [{ owed, handedOut }, holds] = await Promise.all([
    owedMaterials(ctx, seat),
    seatHolds(ctx, seatId),
  ]);
  const owedIds = new Set(owed.map((material) => material._id));
  const stale = shortFirst(
    holds.filter((hold) => outstanding(hold) && !owedIds.has(hold.materialId))
  );
  const started = stale.length ? await classStarted(ctx, seat) : false;
  await inOrder(stale, async (hold) => {
    const kept = hold.state === "held" && started;
    if (kept) {
      await ctx.db.patch(hold._id, { state: "consumed", at: Date.now() });
      return;
    }
    await releaseUnits(ctx, hold, holdUnits(hold), "cancellation");
  });
  const mains = holds.filter(
    (hold) =>
      !hold.partOf && hold.state !== "released" && owedIds.has(hold.materialId)
  );
  const missing = owed.filter(
    (material) =>
      !(
        handedOut.has(material._id) ||
        mains.some((hold) => hold.materialId === material._id)
      )
  );
  await inOrder(missing, (material) => takeUnit(ctx, seatId, material, block));
  const waiting = mains.filter(
    (hold) => outstanding(hold) && !handedOut.has(hold.materialId)
  );
  if (waiting.length && (await upcoming(ctx, seat))) {
    await inOrder(waiting, (hold) => syncParts(ctx, hold));
  }
}

/** Lets go of some or all of a hold, returning any units it had set aside. */
async function releaseUnits(
  ctx: MutationCtx,
  hold: Doc<"inventoryHolds">,
  units: number,
  kind: "cancellation" | "parts-change"
) {
  await ctx.db.patch(hold._id, {
    at: Date.now(),
    ...(units < holdUnits(hold)
      ? { quantity: holdUnits(hold) - units }
      : { state: "released" as const }),
  });
  if (hold.state === "held") {
    const { productId, variantId, partOf } = hold;
    await adjustStock(
      ctx,
      [{ productId, variantId, quantity: units, partOf }],
      1,
      { kind, seatId: hold.seatId }
    );
  }
}

async function takeUnit(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  material: Doc<"registrationMaterials">,
  block: boolean
) {
  const link = material.inventory;
  const variant = link ? await stockVariant(ctx, link) : null;
  if (!(link && variant) || variant.stock === undefined) {
    return;
  }
  if (
    block &&
    material.blockWhenOut &&
    ((await completeStock(ctx, link)) ?? 1) < 1
  ) {
    throw new ConvexError(
      `${material.title} is out of stock, so this class can't take new registrations right now. Contact us and we'll help.`
    );
  }
  const owner = { seatId, materialId: material._id };
  await setAside(ctx, owner, { ...link, quantity: 1 }, "registration");
  await inOrder(variant.parts ?? [], (part) =>
    setAside(ctx, owner, { ...part, partOf: link }, "registration")
  );
}

/**
 * Takes what's available for an attendee and records the rest as short. Staff
 * are emailed about a new registration's shortage; after a parts change they
 * see it on the Inventory page instead of getting an email per attendee.
 */
async function setAside(
  ctx: MutationCtx,
  owner: Pick<Doc<"inventoryHolds">, "seatId" | "materialId">,
  line: StockLine,
  kind: "registration" | "parts-change"
) {
  const [moved] = await adjustStock(ctx, [line], -1, {
    kind,
    seatId: owner.seatId,
  });
  const taken = moved?.quantity ?? 0;
  const { quantity, ...item } = line;
  const insert = (state: "held" | "short", units: number) =>
    ctx.db.insert("inventoryHolds", {
      ...owner,
      ...item,
      quantity: item.partOf ? units : undefined,
      state,
      at: Date.now(),
    });
  if (taken) {
    await insert("held", taken);
  }
  if (taken < quantity) {
    const holdId = await insert("short", quantity - taken);
    if (kind === "registration") {
      await ctx.scheduler.runAfter(0, internal.inventory.shortageAlert, {
        holdId,
      });
    }
  }
}

/**
 * Matches the parts set aside with an attendee's item to what it's packed with
 * now, so changing the parts reaches items that haven't been handed out yet.
 */
async function syncParts(ctx: MutationCtx, main: Doc<"inventoryHolds">) {
  const { seatId, materialId, productId, variantId } = main;
  const [variant, holds] = await Promise.all([
    stockVariant(ctx, main),
    seatHolds(ctx, seatId),
  ]);
  const wanted = variant?.parts ?? [];
  const current = shortFirst(
    holds.filter(
      (hold) =>
        hold.partOf && hold.materialId === materialId && outstanding(hold)
    )
  );
  const keep = new Map(wanted.map((part) => [itemKey(part), part.quantity]));
  const excess = [...current].reverse().flatMap((hold) => {
    const key = itemKey(hold);
    const kept = Math.min(keep.get(key) ?? 0, holdUnits(hold));
    keep.set(key, (keep.get(key) ?? 0) - kept);
    return kept < holdUnits(hold)
      ? [{ hold, units: holdUnits(hold) - kept }]
      : [];
  });
  await inOrder(excess.reverse(), ({ hold, units }) =>
    releaseUnits(ctx, hold, units, "parts-change")
  );
  await inOrder(wanted, async (part) => {
    const quantity = keep.get(itemKey(part)) ?? 0;
    if (quantity) {
      await setAside(
        ctx,
        { seatId, materialId },
        { ...part, quantity, partOf: { productId, variantId } },
        "parts-change"
      );
    }
  });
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
    const { partOf } = hold;
    const wanted = holdUnits(hold);
    const [moved] = await adjustStock(
      ctx,
      [{ productId, variantId, quantity: wanted, partOf }],
      -1,
      { kind: "registration", seatId: hold.seatId, note: "Filled a shortage" }
    );
    if (!moved) {
      return true;
    }
    if (moved.quantity === wanted) {
      await ctx.db.patch(hold._id, { state: "held", at: Date.now() });
      return false;
    }
    const { _id, _creationTime, ...row } = hold;
    await ctx.db.insert("inventoryHolds", {
      ...row,
      quantity: moved.quantity,
      state: "held",
      at: Date.now(),
    });
    await ctx.db.patch(_id, { quantity: wanted - moved.quantity });
    return true;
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
    seatHolds(ctx, from),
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

/** Staff handed the item over, so it and its parts have left storage. */
export async function consumeHolds(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  materialId: Id<"registrationMaterials">
) {
  // A parts change reaches attendees a page at a time, so catch up first.
  const main = (await seatHolds(ctx, seatId)).find(
    (hold) =>
      hold.materialId === materialId && !hold.partOf && outstanding(hold)
  );
  if (main && (await upcoming(ctx, await ctx.db.get(seatId)))) {
    await syncParts(ctx, main);
  }
  const holds = await seatHolds(ctx, seatId);
  await Promise.all(
    holds
      .filter((hold) => hold.materialId === materialId && outstanding(hold))
      .map((hold) =>
        ctx.db.patch(hold._id, { state: "consumed", at: Date.now() })
      )
  );
}
