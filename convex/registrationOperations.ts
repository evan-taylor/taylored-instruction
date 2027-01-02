import { getAuthUserId } from "@convex-dev/auth/server";
import {
  type PaginationOptions,
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { doc } from "convex-helpers/validators";
import { isAdminEmail } from "../shared/adminEmails";
import {
  BATCH,
  completion,
  csv,
  effective,
  inventoryPreview,
  safeUrl,
  taxCode,
} from "../shared/registration/domain";
import { formatPhone } from "../shared/registration/phone";
import { orderStatus } from "../shared/registration/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { consumeHolds, syncSeatInventory } from "./inventoryHelpers";
import { cancelCharge } from "./registrationBillingLedger";
import {
  staffCertificateStatus,
  staffCertificateStatusValidator,
} from "./registrationCertificates";
import {
  activateSeat,
  activeSeatMaterials,
  assignCode,
  audit,
  enqueue,
  grantMaterial,
  hash,
  nextCode,
  notAbandonedOrder,
  offering,
  release,
  scheduleEmails,
  settle,
  staff,
  withCurrentLink,
} from "./registrationHelpers";
import {
  onlineAccessValidator,
  seatOnlineAccess,
} from "./registrationOnlineAccess";
import schema from "./schema";
import { fillShopCodes } from "./shopHelpers";

export const materials = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(doc(schema, "registrationMaterials")),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db
      .query("registrationMaterials")
      .paginate(args.paginationOpts);
  },
});
/** How a keycode material hands out links is fixed when it is created. */
function checkKeycodeDelivery(
  previous: Doc<"registrationMaterials"> | null,
  kind: Doc<"registrationMaterials">["kind"],
  perSession: boolean,
  manualProvider: string | undefined
) {
  if (previous && (previous.perSession ?? false) !== perSession) {
    throw new ConvexError(
      "Per-session code banks can't be switched on or off after a material is created"
    );
  }
  if (manualProvider && (kind !== "keycode" || perSession)) {
    throw new ConvexError(
      "Only a keycode material without per-session banks can take links pasted by hand"
    );
  }
  if (
    previous &&
    Boolean(previous.manualProvider) !== Boolean(manualProvider)
  ) {
    throw new ConvexError(
      "Pasting links by hand can't be switched on or off after a material is created"
    );
  }
}
export const saveMaterial = mutation({
  args: {
    id: v.optional(v.id("registrationMaterials")),
    title: v.string(),
    kind: v.union(
      v.literal("pdf"),
      v.literal("link"),
      v.literal("keycode"),
      v.literal("physical")
    ),
    summary: v.optional(v.string()),
    instructions: v.optional(v.string()),
    url: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    archived: v.boolean(),
    taxCode: v.optional(v.string()),
    perSession: v.optional(v.boolean()),
    manualProvider: v.optional(v.string()),
  },
  returns: v.id("registrationMaterials"),
  handler: async (ctx, { id, ...args }) => {
    const actor = await staff(ctx);
    const previous = id ? await ctx.db.get(id) : null;
    const perSession = args.kind === "keycode" && args.perSession === true;
    const manualProvider = args.manualProvider?.trim() || undefined;
    if (!args.title.trim() || (previous && previous.kind !== args.kind)) {
      throw new ConvexError("A material needs a title and an immutable kind");
    }
    checkKeycodeDelivery(previous, args.kind, perSession, manualProvider);
    if (args.kind === "pdf") {
      const file = args.storageId
        ? await ctx.db.system.get(args.storageId)
        : null;
      if (file?.contentType !== "application/pdf") {
        throw new ConvexError("Upload a PDF");
      }
    }
    const value = {
      ...args,
      summary: args.summary?.trim() || undefined,
      url: args.kind === "link" ? safeUrl(args.url ?? "") : undefined,
      taxCode: taxCode(args.taxCode),
      perSession: perSession || undefined,
      manualProvider,
      version: (previous?.version ?? 0) + 1,
    };
    const result = id ?? (await ctx.db.insert("registrationMaterials", value));
    if (id) {
      await ctx.db.patch(id, value);
    }
    await audit(
      ctx,
      actor.userId,
      "material-saved",
      result,
      `version ${value.version}`
    );
    return result;
  },
});
export const uploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    await staff(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});
export const stock = query({
  args: {
    materialId: v.id("registrationMaterials"),
    /** Limits a per-session material to one session's bank. */
    sessionId: v.optional(v.id("registrationSessions")),
    state: v.optional(
      v.union(
        v.literal("available"),
        v.literal("assigned"),
        v.literal("retired")
      )
    ),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(doc(schema, "registrationCodes")),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    const { materialId, sessionId, state } = args;
    if (sessionId) {
      return await ctx.db
        .query("registrationCodes")
        .withIndex("by_materialId_and_sessionId_and_state", (q) =>
          state
            ? q
                .eq("materialId", materialId)
                .eq("sessionId", sessionId)
                .eq("state", state)
            : q.eq("materialId", materialId).eq("sessionId", sessionId)
        )
        .paginate(args.paginationOpts);
    }
    return await ctx.db
      .query("registrationCodes")
      .withIndex("by_materialId_and_state", (q) =>
        state
          ? q.eq("materialId", materialId).eq("state", state)
          : q.eq("materialId", materialId)
      )
      .paginate(args.paginationOpts);
  },
});
export const addStock = mutation({
  args: {
    materialId: v.id("registrationMaterials"),
    /** Required for per-session materials; the links belong to this session. */
    sessionId: v.optional(v.id("registrationSessions")),
    input: v.string(),
    preview: v.boolean(),
  },
  returns: v.object({
    added: v.number(),
    invalid: v.array(v.string()),
    duplicates: v.array(v.string()),
    valid: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const material = await ctx.db.get(args.materialId);
    if (material?.kind !== "keycode") {
      throw new ConvexError("Choose keycode inventory");
    }
    if (material.manualProvider) {
      throw new ConvexError(
        "This material has no link bank. Paste each student's link on the session roster instead."
      );
    }
    const session = await sessionBank(ctx, material, args.sessionId);
    const parsed = inventoryPreview(args.input);
    const valid: string[] = [];
    const duplicates = [...parsed.duplicates];
    await parsed.valid.reduce(async (prior, url) => {
      await prior;
      const fingerprint = await hash(url);
      const exists = await ctx.db
        .query("registrationCodes")
        .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
        .unique();
      if (exists) {
        duplicates.push(url);
        return;
      }
      valid.push(url);
      if (!args.preview) {
        await ctx.db.insert("registrationCodes", {
          materialId: args.materialId,
          url,
          fingerprint,
          state: "available",
          sessionId: session?._id,
        });
      }
    }, Promise.resolve());
    if (!args.preview) {
      await ctx.db.patch(material._id, {
        availableCount: (material.availableCount ?? 0) + valid.length,
      });
      await audit(
        ctx,
        actor.userId,
        "inventory-restocked",
        args.materialId,
        session
          ? `${valid.length} links for session ${session.code}`
          : `${valid.length} links`
      );
      await ctx.scheduler.runAfter(0, internal.registrationOperations.restock, {
        materialId: args.materialId,
        sessionId: session?._id,
      });
    }
    return {
      valid,
      invalid: parsed.invalid,
      duplicates,
      added: args.preview ? 0 : valid.length,
    };
  },
});
/** Resolves which session's bank new links join, rejecting a mismatch. */
async function sessionBank(
  ctx: QueryCtx,
  material: Doc<"registrationMaterials">,
  sessionId: Id<"registrationSessions"> | undefined
) {
  if (!material.perSession) {
    if (sessionId) {
      throw new ConvexError(
        "This material uses one shared pool; add its links without a session"
      );
    }
    return null;
  }
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  if (!session) {
    throw new ConvexError(
      "This material keeps a separate bank per session; choose the session these links belong to"
    );
  }
  return session;
}
/**
 * Per-session keycode banks for a session: every per-session material attached
 * to it, plus any that still hold links or owe links to its students after
 * being detached.
 */
export const sessionCodeBanks = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.array(
    v.object({
      materialId: v.id("registrationMaterials"),
      title: v.string(),
      attached: v.boolean(),
      available: v.number(),
      /** Every link ever handed out, including transferred and replaced ones. */
      assigned: v.number(),
      retired: v.number(),
      /** Links currently held by the session's active students. */
      inUse: v.number(),
      /** Active students still waiting for a link. */
      waiting: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    await staff(ctx);
    const session = await ctx.db.get(args.sessionId);
    const course = session ? await ctx.db.get(session.courseId) : null;
    if (!(session && course)) {
      return [];
    }
    // A session bank holds about one link per seat, so reading it whole stays small.
    const [codes, entitlements] = await Promise.all([
      ctx.db
        .query("registrationCodes")
        .withIndex("by_sessionId", (q) => q.eq("sessionId", session._id))
        .collect(),
      ctx.db
        .query("registrationEntitlements")
        .withIndex("by_sessionId", (q) => q.eq("sessionId", session._id))
        .collect(),
    ]);
    const seats = await Promise.all(
      [...new Set(entitlements.map((e) => e.seatId))].map((id) =>
        ctx.db.get(id)
      )
    );
    const active = new Set(
      seats.filter((s) => s?.state === "active").map((s) => s?._id)
    );
    const current = entitlements.filter((e) => active.has(e.seatId));
    const attached = new Set<Id<"registrationMaterials">>(
      effective(course.settings, session.overrides).materials.map(
        (m) => m.materialId
      )
    );
    const ids = new Set([
      ...attached,
      ...codes.map((c) => c.materialId),
      ...entitlements.map((e) => e.materialId),
    ]);
    const docs = await Promise.all([...ids].map((id) => ctx.db.get(id)));
    return docs
      .filter(
        (m): m is Doc<"registrationMaterials"> =>
          m?.kind === "keycode" && m.perSession === true
      )
      .map((material) => {
        const bank = codes.filter((c) => c.materialId === material._id);
        const students = current.filter((e) => e.materialId === material._id);
        const count = (state: Doc<"registrationCodes">["state"]) =>
          bank.filter((c) => c.state === state).length;
        return {
          materialId: material._id,
          title: material.title,
          attached: attached.has(material._id),
          available: count("available"),
          assigned: count("assigned"),
          retired: count("retired"),
          inUse: students.filter((e) => e.state === "ready").length,
          waiting: students.filter((e) => e.state === "pending").length,
        };
      });
  },
});
export const restock = internalMutation({
  args: {
    materialId: v.id("registrationMaterials"),
    sessionId: v.optional(v.id("registrationSessions")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { materialId, sessionId } = args;
    const pending = await ctx.db
      .query("registrationEntitlements")
      .withIndex("by_materialId_and_sessionId_and_state_and_paidAt", (q) =>
        q
          .eq("materialId", materialId)
          .eq("sessionId", sessionId)
          .eq("state", "pending")
      )
      .take(BATCH);
    const codes = await ctx.db
      .query("registrationCodes")
      .withIndex("by_materialId_and_sessionId_and_state", (q) =>
        q
          .eq("materialId", materialId)
          .eq("sessionId", sessionId)
          .eq("state", "available")
      )
      .take(BATCH);
    let assigned = 0;
    await pending.reduce(async (prior, entitlement) => {
      await prior;
      const code = codes[assigned];
      if (!code) {
        return;
      }
      const seat = await ctx.db.get(entitlement.seatId);
      const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
      if (
        !seat?.settledAt ||
        seat.state !== "active" ||
        session?.state === "canceled"
      ) {
        await ctx.db.patch(entitlement._id, { state: "canceled" });
        return;
      }
      await assignCode(ctx, entitlement._id, code, "system", "FIFO restock");
      assigned += 1;
    }, Promise.resolve());
    const shopFilled =
      sessionId === undefined && pending.length < BATCH
        ? await fillShopCodes(ctx, materialId)
        : 0;
    if (
      (pending.length === BATCH && codes.length > 0) ||
      shopFilled === BATCH
    ) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationOperations.restock,
        args
      );
    }
    return null;
  },
});
/** Takes a code out of circulation for good, whatever state it was in. */
async function retireCode(ctx: MutationCtx, code: Doc<"registrationCodes">) {
  if (code.state === "retired") {
    return;
  }
  await ctx.db.patch(code._id, { state: "retired", entitlementId: undefined });
  const material = await ctx.db.get(code.materialId);
  if (material) {
    await ctx.db.patch(material._id, {
      assignedCount:
        code.state === "assigned"
          ? Math.max(0, (material.assignedCount ?? 0) - 1)
          : material.assignedCount,
      availableCount:
        code.state === "available"
          ? Math.max(0, (material.availableCount ?? 0) - 1)
          : material.availableCount,
      retiredCount: (material.retiredCount ?? 0) + 1,
    });
  }
}
/**
 * Every entitlement carrying a code, following transfers: a transfer copies a
 * delivered code onto the new seat while the code still names the old one.
 */
async function codeHolders(
  ctx: MutationCtx,
  code: Doc<"registrationCodes">,
  seatId: Id<"registrationSeats">,
  depth = 0
): Promise<
  {
    entitlement: Doc<"registrationEntitlements">;
    seat: Doc<"registrationSeats">;
  }[]
> {
  const seat = await ctx.db.get(seatId);
  if (!seat || depth > 20) {
    return [];
  }
  const held = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_seatId_and_materialId", (q) =>
      q.eq("seatId", seat._id).eq("materialId", code.materialId)
    )
    .take(BATCH);
  const here = held
    .filter((entitlement) => entitlement.codeId === code._id)
    .map((entitlement) => ({ entitlement, seat }));
  if (seat.state !== "transferred") {
    return here;
  }
  const transfer = await ctx.db
    .query("registrationTransfers")
    .withIndex("by_from", (q) => q.eq("from", seat._id))
    .first();
  return transfer
    ? [...here, ...(await codeHolders(ctx, code, transfer.to, depth + 1))]
    : here;
}
/** Retires a delivered code only when the seat now holding it was canceled. */
async function retireCanceledSeatCode(
  ctx: MutationCtx,
  code: Doc<"registrationCodes">
) {
  const origin = code.entitlementId
    ? await ctx.db.get(code.entitlementId)
    : null;
  const holders = origin ? await codeHolders(ctx, code, origin.seatId) : [];
  const [current] = holders.slice(-1);
  const seat =
    current?.seat ?? (origin ? await ctx.db.get(origin.seatId) : null);
  if (seat?.state !== "canceled") {
    throw new ConvexError(
      "Assigned codes can be retired only when their seat is canceled"
    );
  }
  await retireCode(ctx, code);
  await Promise.all(
    holders.map(({ entitlement }) =>
      ctx.db.patch(entitlement._id, {
        state: "canceled",
        codeId: undefined,
        url: undefined,
      })
    )
  );
}
export const manageCode = mutation({
  args: {
    codeId: v.id("registrationCodes"),
    entitlementId: v.optional(v.id("registrationEntitlements")),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const code = await ctx.db.get(args.codeId);
    if (!args.entitlementId && code?.state === "assigned") {
      await retireCanceledSeatCode(ctx, code);
    } else if (code?.state !== "available") {
      throw new ConvexError("Only unused codes can be assigned or retired");
    } else if (args.entitlementId) {
      await assignCode(
        ctx,
        args.entitlementId,
        code,
        actor.userId,
        args.reason
      );
    } else {
      await retireCode(ctx, code);
    }
    await audit(
      ctx,
      actor.userId,
      args.entitlementId ? "code-assigned" : "code-retired",
      code._id,
      args.reason
    );
    return null;
  },
});
export const restoreCode = mutation({
  args: { codeId: v.id("registrationCodes"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const code = await ctx.db.get(args.codeId);
    if (code?.state !== "retired") {
      throw new ConvexError("Only retired codes can be restored");
    }
    const history = await ctx.db
      .query("registrationAssignments")
      .withIndex("by_codeId", (q) => q.eq("codeId", code._id))
      .first();
    if (code.entitlementId || history) {
      throw new ConvexError(
        "This code was delivered to a student and cannot be restored"
      );
    }
    await ctx.db.patch(code._id, { state: "available" });
    const material = await ctx.db.get(code.materialId);
    if (material) {
      await ctx.db.patch(material._id, {
        availableCount: (material.availableCount ?? 0) + 1,
        retiredCount: Math.max(0, (material.retiredCount ?? 0) - 1),
      });
    }
    await audit(ctx, actor.userId, "code-restored", code._id, args.reason);
    await ctx.scheduler.runAfter(0, internal.registrationOperations.restock, {
      materialId: code.materialId,
      sessionId: code.sessionId,
    });
    return null;
  },
});
const attendanceStatus = v.union(
  v.literal("present"),
  v.literal("absent"),
  v.literal("not-recorded")
);

/**
 * Seats that still hold a place in the session. Canceled and transferred
 * seats, abandoned checkouts included, stay findable from the Orders tab.
 */
function rosterSeats(
  ctx: QueryCtx,
  sessionId: Id<"registrationSessions">,
  paginationOpts: PaginationOptions
) {
  return ctx.db
    .query("registrationSeats")
    .withIndex("by_sessionId_and_state", (q) => q.eq("sessionId", sessionId))
    .filter((q) =>
      q.or(q.eq(q.field("state"), "held"), q.eq(q.field("state"), "active"))
    )
    .paginate(paginationOpts);
}
export const roster = query({
  args: {
    sessionId: v.id("registrationSessions"),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(
      v.object({
        ...doc(schema, "registrationSeats").fields,
        completion: v.string(),
        certificate: v.optional(staffCertificateStatusValidator),
        /** The organization a billing code charges for this seat. */
        billedTo: v.optional(v.string()),
        /** The order's payment status; administrators only. */
        payment: v.optional(orderStatus),
        attendance: v.array(
          v.object({ meetingId: v.string(), status: attendanceStatus })
        ),
        /** The links staff paste by hand, one per material delivered that way. */
        onlineAccess: v.array(onlineAccessValidator),
      })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx, args.sessionId);
    const result = await rosterSeats(ctx, args.sessionId, args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (seat) => {
        const { attendance: rows, completion: seatCompletion } =
          await seatOutcomes(ctx, seat);
        const order = await ctx.db.get(seat.orderId);
        const onlineAccess = await seatOnlineAccess(ctx, seat._id);
        return {
          ...seat,
          onlineAccess,
          ...(order?.billedTo ? { billedTo: order.billedTo } : {}),
          ...(actor.admin && order ? { payment: order.status } : {}),
          completion: seatCompletion,
          certificate: await staffCertificateStatus(ctx, seat),
          attendance: rows.map(({ meetingId, status }) => ({
            meetingId,
            status,
          })),
        };
      })
    );
    return { ...result, page };
  },
});
/** Current outcome values, attendance, and completion for one seat. */
async function seatOutcomes(ctx: QueryCtx, seat: Doc<"registrationSeats">) {
  const current = await Promise.all(
    seat.outcomeDefinitions.map((d) =>
      ctx.db
        .query("registrationOutcomes")
        .withIndex("by_seatId_and_fieldId_and_version", (q) =>
          q.eq("seatId", seat._id).eq("fieldId", d.id).eq("version", d.version)
        )
        .order("desc")
        .first()
    )
  );
  const values = current.filter(
    (value): value is NonNullable<typeof value> => value !== null
  );
  const attendance = await ctx.db
    .query("registrationAttendance")
    .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
    .take(BATCH);
  const override = await ctx.db
    .query("registrationOverrides")
    .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
    .order("desc")
    .first();
  const overridden = override?.complete
    ? "complete (admin override)"
    : "incomplete (admin override)";
  return {
    values,
    attendance,
    completion: override
      ? overridden
      : completion(seat.outcomeDefinitions, values),
  };
}
export const outcomeState = query({
  args: { seatId: v.id("registrationSeats") },
  returns: v.object({
    values: v.array(doc(schema, "registrationOutcomes")),
    attendance: v.array(doc(schema, "registrationAttendance")),
    completion: v.string(),
  }),
  handler: async (ctx, args) => {
    const seat = await ctx.db.get(args.seatId);
    if (!seat) {
      throw new ConvexError("Registration not found");
    }
    await staff(ctx, seat.sessionId);
    return await seatOutcomes(ctx, seat);
  },
});
export const recordOutcome = mutation({
  args: {
    seatId: v.id("registrationSeats"),
    fieldId: v.string(),
    value: v.union(v.string(), v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const seat = await ctx.db.get(args.seatId);
    if (!seat) {
      throw new ConvexError("Registration not found");
    }
    const actor = await staff(ctx, seat.sessionId);
    const definition = seat.outcomeDefinitions.find(
      (d) => d.id === args.fieldId
    );
    if (
      !definition ||
      (definition.type === "percentage"
        ? typeof args.value !== "number" || args.value < 0 || args.value > 100
        : typeof args.value !== "string" ||
          !definition.options.includes(args.value))
    ) {
      throw new ConvexError("Invalid outcome value");
    }
    if (definition.certificateRequired) {
      throw new ConvexError("This outcome is recorded by a certificate upload");
    }
    const previous = await ctx.db
      .query("registrationOutcomes")
      .withIndex("by_seatId_and_fieldId_and_version", (q) =>
        q
          .eq("seatId", seat._id)
          .eq("fieldId", args.fieldId)
          .eq("version", definition.version)
      )
      .order("desc")
      .first();
    const value = {
      ...args,
      version: definition.version,
      actor: actor.userId,
      at: Date.now(),
    };
    if (previous) {
      await ctx.db.patch(previous._id, value);
    } else {
      await ctx.db.insert("registrationOutcomes", value);
    }
    await audit(
      ctx,
      actor.userId,
      "outcome-edited",
      seat._id,
      JSON.stringify({
        previous: previous?.value ?? null,
        value: args.value,
        field: args.fieldId,
        version: definition.version,
      })
    );
    return null;
  },
});
async function assertAttendanceMeeting(
  ctx: MutationCtx,
  sessionId: Id<"registrationSessions">,
  meetingId: string
) {
  const session = await ctx.db.get(sessionId);
  if (!session?.meetings.some((meeting) => meeting.id === meetingId)) {
    throw new ConvexError("Meeting not found");
  }
}

async function writeAttendance(
  ctx: MutationCtx,
  actor: Id<"users">,
  args: Pick<Doc<"registrationAttendance">, "seatId" | "meetingId" | "status">
) {
  const previous = await ctx.db
    .query("registrationAttendance")
    .withIndex("by_seatId", (q) => q.eq("seatId", args.seatId))
    .filter((q) => q.eq(q.field("meetingId"), args.meetingId))
    .first();
  if ((previous?.status ?? "not-recorded") === args.status) {
    return;
  }
  if (previous) {
    await ctx.db.patch(previous._id, { status: args.status, actor });
  } else {
    await ctx.db.insert("registrationAttendance", { ...args, actor });
  }
  await audit(
    ctx,
    actor,
    "attendance",
    args.seatId,
    `${args.meetingId}: ${args.status}`
  );
}

export const attendance = mutation({
  args: {
    seatId: v.id("registrationSeats"),
    meetingId: v.string(),
    status: attendanceStatus,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const seat = await ctx.db.get(args.seatId);
    if (!seat?.sessionId) {
      throw new ConvexError("Scheduled registration required");
    }
    const actor = await staff(ctx, seat.sessionId);
    await assertAttendanceMeeting(ctx, seat.sessionId, args.meetingId);
    await writeAttendance(ctx, actor.userId, args);
    return null;
  },
});

export const bulkAttendance = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    seatIds: v.array(v.id("registrationSeats")),
    meetingId: v.string(),
    status: v.union(v.literal("present"), v.literal("absent")),
  },
  returns: v.null(),
  handler: async (ctx, { sessionId, seatIds, meetingId, status }) => {
    const actor = await staff(ctx, sessionId);
    if (!seatIds.length || seatIds.length > BATCH) {
      throw new ConvexError(`Choose 1 to ${BATCH} attendees per batch`);
    }
    await assertAttendanceMeeting(ctx, sessionId, meetingId);
    await Promise.all(
      [...new Set(seatIds)].map(async (seatId) => {
        const seat = await ctx.db.get(seatId);
        if (seat?.sessionId !== sessionId || seat.state !== "active") {
          throw new ConvexError(
            "Bulk attendance requires active attendees in this session"
          );
        }
        await writeAttendance(ctx, actor.userId, { seatId, meetingId, status });
      })
    );
    return null;
  },
});

export const overrideCompletion = mutation({
  args: {
    seatId: v.id("registrationSeats"),
    complete: v.boolean(),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    await ctx.db.insert("registrationOverrides", {
      ...args,
      actor: actor.userId,
      at: Date.now(),
    });
    await audit(
      ctx,
      actor.userId,
      "completion-override",
      args.seatId,
      args.reason
    );
    return null;
  },
});
export const exportRoster = query({
  args: {
    sessionId: v.id("registrationSessions"),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    csv: v.string(),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    const result = await rosterSeats(ctx, args.sessionId, args.paginationOpts);
    return {
      csv: csv([
        ["Name", "Email", "Phone", "State"],
        ...result.page.map((s) => [
          s.name,
          s.email,
          s.snapshot.attendee.phone
            ? formatPhone(s.snapshot.attendee.phone)
            : "",
          s.state,
        ]),
      ]),
      continueCursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});
export const selectedEmail = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    seats: v.array(v.id("registrationSeats")),
    subject: v.string(),
    body: v.string(),
    requestKey: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx, args.sessionId);
    if (args.seats.length > BATCH || !args.subject.trim()) {
      throw new ConvexError("Choose 1–50 recipients and a subject");
    }
    await Promise.all(
      args.seats.map(async (id) => {
        const seat = await ctx.db.get(id);
        if (seat?.sessionId !== args.sessionId) {
          throw new ConvexError("Recipient outside session");
        }
        if (seat.state === "canceled" || seat.state === "transferred") {
          throw new ConvexError(
            `${seat.name} is no longer on the roster. Refresh and choose again.`
          );
        }
        await enqueue(ctx, {
          key: `staff:${args.requestKey}:${id}`,
          kind: "email",
          recipient: seat.email,
          subject: args.subject,
          body: args.body,
          due: Date.now(),
          seatId: id,
          sessionId: args.sessionId,
        });
      })
    );
    await audit(
      ctx,
      actor.userId,
      "selected-email",
      args.sessionId,
      JSON.stringify({
        seats: args.seats,
        subject: args.subject,
        body: args.body,
      })
    );
    return null;
  },
});
export const recordPayment = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    source: v.union(v.literal("offline"), v.literal("waived")),
    reason: v.string(),
    /** False settles without the receipt, confirmation, or material delivery emails. */
    notify: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const order = await ctx.db.get(args.orderId);
    if (order?.status !== "unpaid") {
      throw new ConvexError("Unpaid enrollment required");
    }
    const invoices = await ctx.db
      .query("registrationInvoices")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .collect();
    if (invoices.some((i) => i.status === "draft" || i.status === "open")) {
      throw new ConvexError(
        "Record payment on the invoice, or void it before recording an order payment"
      );
    }
    const notify = args.notify ?? true;
    await settle(ctx, order, args.source, undefined, Date.now(), notify);
    await audit(
      ctx,
      actor.userId,
      args.source,
      order._id,
      notify ? args.reason : `${args.reason} (emails suppressed)`
    );
    return null;
  },
});
/**
 * Gives attendees on an invoiced, unpaid order their access, materials, and
 * confirmation emails now. The order stays unpaid and the invoice stays
 * collectable; settling it later skips everything already released.
 */
export const releaseUnpaidAccess = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    /** Attendees to release; omit to release every held attendee. */
    seatIds: v.optional(v.array(v.id("registrationSeats"))),
    reason: v.string(),
  },
  returns: v.object({ released: v.number(), alreadyReleased: v.number() }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const reason = args.reason.trim();
    if (!reason) {
      throw new ConvexError("Reason required");
    }
    const order = await ctx.db.get(args.orderId);
    if (order?.status !== "unpaid" || order.materialSeatId) {
      throw new ConvexError(
        "Access can only be released on an unpaid registration order"
      );
    }
    const invoice = await ctx.db
      .query("registrationInvoices")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .filter((q) =>
        q.or(q.eq(q.field("status"), "draft"), q.eq(q.field("status"), "open"))
      )
      .first();
    if (!invoice) {
      throw new ConvexError(
        "Create an invoice first so the balance stays collectable after access is released"
      );
    }
    const { session, config } = await offering(
      ctx,
      order.courseId,
      order.sessionId
    );
    if (session?.state === "canceled") {
      throw new ConvexError("This session is canceled");
    }
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .collect();
    const requested = args.seatIds ? new Set(args.seatIds) : null;
    const chosen = requested
      ? seats.filter((seat) => requested.has(seat._id))
      : seats.filter(
          (seat) => seat.state === "held" || seat.state === "active"
        );
    if (requested && chosen.length !== requested.size) {
      throw new ConvexError("Choose attendees on this order");
    }
    if (chosen.some((s) => s.state !== "held" && s.state !== "active")) {
      throw new ConvexError(
        "Canceled or transferred attendees cannot be released"
      );
    }
    const held = chosen.filter((seat) => seat.state === "held");
    if (held.length === 0) {
      return { released: 0, alreadyReleased: chosen.length };
    }
    const now = Date.now();
    // Sequential so keycodes are assigned in a stable order.
    await held.reduce(async (previous, seat) => {
      await previous;
      await activateSeat(ctx, seat, session, config, now);
    }, Promise.resolve());
    await ctx.db.patch(order._id, {
      releasedBeforePayment: { at: now, actor: actor.userId, reason },
    });
    await audit(
      ctx,
      actor.userId,
      "released-before-payment",
      order._id,
      `${held.map((seat) => seat.name).join(", ")}: ${reason}`
    );
    return {
      released: held.length,
      alreadyReleased: chosen.length - held.length,
    };
  },
});
export const restoreCoupon = mutation({
  args: { orderId: v.id("registrationOrders"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const order = await ctx.db.get(args.orderId);
    if (!order?.couponId || order.status !== "settled" || !args.reason.trim()) {
      throw new ConvexError("Settled coupon use and reason required");
    }
    const uses = order.couponUses - order.restoredUses;
    const coupon = await ctx.db.get(order.couponId);
    if (coupon && uses > 0) {
      await ctx.db.patch(coupon._id, { consumed: coupon.consumed - uses });
      await ctx.db.patch(order._id, { restoredUses: order.couponUses });
      await audit(ctx, actor.userId, "coupon-restored", order._id, args.reason);
    }
    return null;
  },
});
type CancelArgs = {
  reason: string;
  notify: boolean;
  /** The payment came back as account credit, so the email shouldn't say otherwise. */
  refundedToCredit?: boolean;
};

const CANCELED_WITH_CREDIT =
  "Your registration was canceled. The payment was returned as account credit to the person who paid, who gets a separate email about using it.";
const CANCELED_WITHOUT_REFUND =
  "Your registration was canceled. A cancellation does not automatically refund your payment. Please contact us for assistance.";

function cancellationBody(
  paid: Doc<"registrationOrders"> | null,
  refundedToCredit = false
) {
  if (paid?.billedTo) {
    return `Your registration was canceled. It was covered by ${paid.billedTo}, so nothing is due from you. Please contact us for assistance.`;
  }
  return refundedToCredit ? CANCELED_WITH_CREDIT : CANCELED_WITHOUT_REFUND;
}

/**
 * Cancels one seat, or releases its whole unpaid order when asked. Returns
 * how many seats this call canceled so bulk callers can report truthfully.
 */
export async function cancelOne(
  ctx: MutationCtx,
  actor: { userId: string },
  seat: Doc<"registrationSeats">,
  args: CancelArgs & { cancelWholeOrder: boolean }
) {
  const order = await ctx.db.get(seat.orderId);
  let count = 1;
  if (order && (order.status === "hold" || order.status === "unpaid")) {
    if (order.seats.length > 1 && !args.cancelWholeOrder) {
      throw new ConvexError(
        "This unpaid group must be canceled as a whole order. Confirm cancellation of all attendees."
      );
    }
    count = order.seats.length;
    await release(ctx, order, args.reason);
    if (args.notify) {
      await Promise.all(
        order.seats
          .filter((s) => s.attendee.email !== seat.email)
          .map((s) =>
            enqueue(ctx, {
              key: `cancel-order:${order._id}:${s.attendee.email}`,
              kind: "email",
              recipient: s.attendee.email,
              subject: "Registration canceled",
              body: "Your unpaid group registration was canceled. Contact us for assistance.",
              due: Date.now(),
            })
          )
      );
    }
  } else {
    await ctx.db.patch(seat._id, { state: "canceled" });
    const billing = await cancelCharge(ctx, seat, actor.userId, args.reason);
    if (billing) {
      await audit(
        ctx,
        actor.userId,
        "billing-line-adjusted",
        seat._id,
        billing
      );
    }
    if (seat.sessionId) {
      const session = await ctx.db.get(seat.sessionId);
      if (session) {
        await ctx.db.patch(session._id, { reserved: session.reserved - 1 });
        await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
          sessionId: session._id,
        });
      }
    }
  }
  const pendingEntitlements = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
    .take(BATCH);
  await Promise.all(
    pendingEntitlements
      .filter((e) => e.state === "pending")
      .map((e) => ctx.db.patch(e._id, { state: "canceled" }))
  );
  await syncSeatInventory(ctx, seat._id);
  if (args.notify) {
    await enqueue(ctx, {
      key: `cancel:${seat._id}`,
      kind: "email",
      recipient: seat.email,
      subject: "Registration canceled",
      body: cancellationBody(order, args.refundedToCredit),
      due: Date.now(),
    });
  }
  await audit(
    ctx,
    actor.userId,
    "registration-canceled",
    seat._id,
    `${args.reason}; notify=${args.notify}`
  );
  return count;
}

export const cancelSeat = mutation({
  args: {
    seatId: v.id("registrationSeats"),
    reason: v.string(),
    notify: v.boolean(),
    cancelWholeOrder: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const seat = await ctx.db.get(args.seatId);
    if (!seat) {
      throw new ConvexError("This registration no longer exists.");
    }
    if (seat.state === "canceled" || seat.state === "transferred") {
      throw new ConvexError(
        `This registration is already ${seat.state}; nothing was changed.`
      );
    }
    await cancelOne(ctx, actor, seat, {
      reason: args.reason,
      notify: args.notify,
      cancelWholeOrder: args.cancelWholeOrder ?? false,
    });
    return null;
  },
});
/**
 * Cancels every cancelable seat on an order in one transaction, so the
 * decision about group release and the reported counts come from the same
 * database state. Used by the bulk action on the registrations page.
 */
export const cancelOrderSeats = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    reason: v.string(),
    notify: v.boolean(),
  },
  returns: v.object({ canceled: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", args.orderId))
      .collect();
    const cancelable = seats.filter(
      (seat) => seat.state === "held" || seat.state === "active"
    );
    let canceled = 0;
    // Sequential on purpose: releasing an unpaid group cancels every seat,
    // and each step must see the previous one's writes.
    await cancelable.reduce(async (previous, seat) => {
      await previous;
      const current = await ctx.db.get(seat._id);
      if (!current || current.state !== seat.state) {
        return;
      }
      canceled += await cancelOne(ctx, actor, current, {
        reason: args.reason,
        notify: args.notify,
        cancelWholeOrder: true,
      });
    }, Promise.resolve());
    return {
      canceled: Math.min(canceled, cancelable.length),
      skipped: seats.length - cancelable.length,
    };
  },
});
export const cancelSession = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    notify: v.boolean(),
    reason: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Reason required");
    }
    const session = await ctx.db.get(args.sessionId);
    if (!session || session.state === "canceled") {
      return null;
    }
    await ctx.db.patch(session._id, {
      state: "canceled",
      revision: session.revision + 1,
      meetings: session.meetings.map((m) => ({
        ...m,
        sequence: m.sequence + 1,
      })),
    });
    await ctx.scheduler.runAfter(
      0,
      internal.registrationOperations.reschedule,
      { sessionId: session._id, notify: args.notify, cursor: null }
    );
    await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
      sessionId: session._id,
    });
    if (args.notify) {
      await Promise.all(
        session.instructors.map(async (userId) => {
          const user = await ctx.db.get(userId);
          if (user?.email) {
            await enqueue(ctx, {
              key: `instructor-cancel:${session._id}:${userId}`,
              kind: "email",
              recipient: user.email,
              subject: `Session canceled: ${session.title}`,
              body: "Your assigned session has been canceled. Review the roster for registration follow-up.",
              due: Date.now(),
            });
          }
        })
      );
    }
    await audit(
      ctx,
      actor.userId,
      "session-canceled",
      session._id,
      `${args.reason}; notify=${args.notify}`
    );
    return null;
  },
});
async function cancelPendingSteps(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">
) {
  const jobs = await ctx.db
    .query("registrationJobs")
    .withIndex("by_seatId_and_state", (q) =>
      q.eq("seatId", seatId).eq("state", "pending")
    )
    .take(100);
  await Promise.all(
    jobs
      .filter((j) => j.stepId && j.state === "pending")
      .map((j) => ctx.db.patch(j._id, { state: "canceled" }))
  );
}

async function releaseCanceledOrder(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  session: Doc<"registrationSessions">,
  notify: boolean
) {
  const order = await ctx.db.get(seat.orderId);
  if (order && (order.status === "hold" || order.status === "unpaid")) {
    // Release cancels the whole order, including seats on later pages.
    // Queue every attendee before those seats lose their held state.
    if (notify) {
      const orderSeats = await ctx.db
        .query("registrationSeats")
        .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
        .collect();
      await Promise.all(
        orderSeats
          .filter((item) => item.state === "held")
          .map((item) =>
            enqueue(ctx, {
              key: `schedule:${item._id}:${session.revision}`,
              kind: "email",
              recipient: item.email,
              subject: `Session canceled: ${session.title}`,
              body: "Your session has been canceled. Contact us for assistance with another session.",
              due: Date.now(),
              seatId: item._id,
              sessionId: session._id,
            })
          )
      );
    }
    await release(ctx, order, "Session canceled");
  }
}

export const reschedule = internalMutation({
  args: {
    sessionId: v.id("registrationSessions"),
    notify: v.boolean(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (!session) {
      return null;
    }
    const { config } = await offering(ctx, session.courseId, session._id);
    const page = await ctx.db
      .query("registrationSeats")
      .withIndex("by_sessionId_and_state", (q) =>
        q.eq("sessionId", session._id)
      )
      .paginate({ cursor: args.cursor, numItems: BATCH });
    await page.page.reduce(async (prior, seat) => {
      await prior;
      if (session.state === "canceled") {
        await cancelPendingSteps(ctx, seat._id);
      }
      if (session.state === "canceled" && seat.state === "held") {
        await releaseCanceledOrder(ctx, seat, session, args.notify);
      }
      const paid = seat.state === "active" && Boolean(seat.settledAt);
      const canceledHold =
        session.state === "canceled" && seat.state === "held";
      if (!(paid || canceledHold)) {
        return;
      }
      if (session.state === "open") {
        // Grades recorded against a past session stay on their original rules.
        if (session.firstStart > Date.now()) {
          await ctx.db.patch(seat._id, {
            outcomeDefinitions: config.outcomes,
          });
        }
        await scheduleEmails(ctx, seat, session, config);
      }
      if (args.notify) {
        await enqueue(ctx, {
          key: `schedule:${seat._id}:${session.revision}`,
          kind: "email",
          recipient: seat.email,
          subject: `Session ${session.state === "canceled" ? "canceled" : "updated"}: ${session.title}`,
          body: "Your session has changed. View the latest schedule in your portal. Contact us for assistance.",
          due: Date.now(),
          seatId: seat._id,
          sessionId: session._id,
        });
      }
    }, Promise.resolve());
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationOperations.reschedule,
        { ...args, cursor: page.continueCursor }
      );
    }
    return null;
  },
});
async function advanceMaterialRevision(
  ctx: MutationCtx,
  orderId: Id<"registrationOrders">
) {
  const order = await ctx.db.get(orderId);
  if (order) {
    await ctx.db.patch(orderId, {
      materialRevision: (order.materialRevision ?? 0) + 1,
    });
  }
}

export const propagate = internalMutation({
  args: {
    courseId: v.id("registrationCourses"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const course = await ctx.db.get(args.courseId);
    if (!course) {
      return null;
    }
    const page = await ctx.db
      .query("registrationSeats")
      .withIndex("by_courseId", (q) => q.eq("courseId", args.courseId))
      .paginate({ cursor: args.cursor, numItems: BATCH });
    await page.page.reduce(async (prior, seat) => {
      await prior;
      if (!seat.settledAt || seat.state !== "active") {
        return;
      }
      const session = seat.sessionId ? await ctx.db.get(seat.sessionId) : null;
      if (session?.state === "canceled") {
        return;
      }
      if (
        session?.overrides.outcomes === undefined &&
        session &&
        session.firstStart > Date.now()
      ) {
        await ctx.db.patch(seat._id, {
          outcomeDefinitions: course.settings.outcomes,
        });
      }
      if (session?.overrides.emails === undefined) {
        await scheduleEmails(
          ctx,
          seat,
          session,
          effective(course.settings, session?.overrides ?? {})
        );
      }
      if (
        session?.state !== "open" ||
        session.firstStart <= Date.now() ||
        session.overrides.materials !== undefined
      ) {
        return;
      }
      const included = course.settings.materials.filter(
        (m) =>
          m.policy === "included" &&
          !seat.excludedMaterialIds?.includes(m.materialId)
      );
      await included.reduce(async (before, material) => {
        await before;
        await grantMaterial(ctx, seat, material);
      }, Promise.resolve());
      const added = included.filter(
        (item) =>
          !seat.snapshot.materials.some(
            (current) => current.materialId === item.materialId
          )
      );
      if (added.length) {
        await advanceMaterialRevision(ctx, seat.orderId);
        await ctx.db.patch(seat._id, {
          snapshot: {
            ...seat.snapshot,
            materials: [
              ...seat.snapshot.materials,
              ...added.map((item) => ({ ...item, cents: 0 })),
            ],
          },
        });
        await syncSeatInventory(ctx, seat._id);
      }
    }, Promise.resolve());
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationOperations.propagate,
        { ...args, cursor: page.continueCursor }
      );
    }
    return null;
  },
});
export const orders = query({
  args: {
    paginationOpts: paginationOptsValidator,
    unpaid: v.optional(v.boolean()),
    includeAbandoned: v.optional(v.boolean()),
  },
  returns: v.object({
    page: v.array(doc(schema, "registrationOrders")),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    const orderQuery = ctx.db.query("registrationOrders");
    const ordered = (
      args.unpaid
        ? orderQuery.withIndex("by_status_and_expires", (q) =>
            q.eq("status", "unpaid")
          )
        : orderQuery
    ).order("desc");
    return await (args.includeAbandoned
      ? ordered
      : ordered.filter(notAbandonedOrder)
    ).paginate(args.paginationOpts);
  },
});
export const activity = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(doc(schema, "registrationActivity")),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db
      .query("registrationActivity")
      .order("desc")
      .paginate(args.paginationOpts);
  },
});
/** Display names for the user ids recorded as audit actors. */
export const activityActors = query({
  args: { ids: v.array(v.string()) },
  returns: v.array(v.object({ id: v.string(), label: v.string() })),
  handler: async (ctx, args) => {
    await staff(ctx);
    const users = await Promise.all(
      args.ids.slice(0, 200).map(async (id) => {
        const userId = ctx.db.normalizeId("users", id);
        return userId ? await ctx.db.get(userId) : null;
      })
    );
    return users
      .filter((u) => u !== null)
      .map((u) => ({
        id: u._id as string,
        label:
          u.name?.trim() ||
          [u.firstName, u.lastName].filter(Boolean).join(" ").trim() ||
          u.email ||
          "Unknown user",
      }));
  },
});
export const attention = query({
  args: {},
  returns: v.object({
    emails: v.array(doc(schema, "registrationJobs")),
    unpaid: v.array(doc(schema, "registrationOrders")),
    payments: v.array(doc(schema, "registrationOrders")),
    refunds: v.array(doc(schema, "registrationRefunds")),
    invoices: v.array(doc(schema, "registrationInvoices")),
    requests: v.array(doc(schema, "registrationGroupRequests")),
    disputes: v.array(doc(schema, "registrationDisputes")),
  }),
  handler: async (ctx) => {
    await staff(ctx);
    const now = Date.now();
    const openInvoices = await ctx.db
      .query("registrationInvoices")
      .withIndex("by_status", (q) => q.eq("status", "open"))
      .take(BATCH);
    return {
      invoices: openInvoices.filter((i) => i.dueAt < now),
      requests: await ctx.db
        .query("registrationGroupRequests")
        .withIndex("by_status", (q) => q.eq("status", "new"))
        .take(BATCH),
      disputes: await ctx.db
        .query("registrationDisputes")
        .withIndex("by_state", (q) => q.eq("state", "failed"))
        .take(BATCH),
      refunds: await ctx.db
        .query("registrationRefunds")
        .withIndex("by_state", (q) => q.eq("state", "pending"))
        .take(BATCH),
      emails: await ctx.db
        .query("registrationJobs")
        .withIndex("by_state_and_due", (q) => q.eq("state", "failed"))
        .take(BATCH),
      unpaid: await ctx.db
        .query("registrationOrders")
        .withIndex("by_status_and_expires", (q) => q.eq("status", "unpaid"))
        .take(BATCH),
      payments: await ctx.db
        .query("registrationOrders")
        .withIndex("by_status_and_expires", (q) => q.eq("status", "exception"))
        .take(BATCH),
    };
  },
});
export const retryEmail = mutation({
  args: { id: v.id("registrationJobs") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const job = await ctx.db.get(args.id);
    if (job?.state === "failed") {
      await ctx.db.patch(job._id, {
        state: "pending",
        due: Date.now(),
        attempts: 0,
      });
      await audit(
        ctx,
        actor.userId,
        "email-retry",
        job._id,
        "Retry existing delivery"
      );
    }
    return null;
  },
});
/** Stops a queued or scheduled email before delivery; sent and in-flight emails are final. */
export const cancelEmail = mutation({
  args: { id: v.id("registrationJobs"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const reason = args.reason.trim();
    if (!reason) {
      throw new ConvexError("Reason required");
    }
    const job = await ctx.db.get(args.id);
    if (!job) {
      throw new ConvexError("Email not found");
    }
    if (job.state !== "pending") {
      throw new ConvexError(
        `Only pending or scheduled emails can be canceled; this email is ${job.state}`
      );
    }
    await ctx.db.patch(job._id, {
      state: "canceled",
      staffCanceled: { actor: actor.userId, reason, at: Date.now() },
    });
    await audit(
      ctx,
      actor.userId,
      "email-canceled",
      job._id,
      JSON.stringify({
        key: job.key,
        recipient: job.recipient,
        subject: job.subject,
        due: job.due,
        reason,
      })
    );
    return null;
  },
});
export const assignedSessions = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(doc(schema, "registrationSessions")),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    const profile = userId
      ? await ctx.db
          .query("profiles")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .unique()
      : null;
    if (
      !(userId && user?.email) ||
      user.emailVerificationTime === undefined ||
      (!isAdminEmail(user.email) &&
        (!profile?.isInstructor || Boolean(profile.deactivatedAt)))
    ) {
      throw new ConvexError("Active verified instructor required");
    }
    const assignments = await ctx.db
      .query("registrationInstructorAssignments")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .paginate(args.paginationOpts);
    const sessions = await Promise.all(
      assignments.page.map((a) => ctx.db.get(a.sessionId))
    );
    return {
      ...assignments,
      page: sessions.filter((s): s is NonNullable<typeof s> =>
        Boolean(s?.instructors.includes(userId))
      ),
    };
  },
});
export const sessionForStaff = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.union(doc(schema, "registrationSessions"), v.null()),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    return await ctx.db.get(args.sessionId);
  },
});
/** Attendees on the session's roster: held and active seats, as rosterSeats lists them. */
export const rosterCount = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.number(),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    const [held, active] = await Promise.all(
      (["held", "active"] as const).map((state) =>
        ctx.db
          .query("registrationSeats")
          .withIndex("by_sessionId_and_state", (q) =>
            q.eq("sessionId", args.sessionId).eq("state", state)
          )
          .collect()
      )
    );
    return (held?.length ?? 0) + (active?.length ?? 0);
  },
});
export const staffDirectory = query({
  args: {},
  returns: v.array(
    v.object({
      id: v.id("users"),
      email: v.string(),
      name: v.optional(v.string()),
    })
  ),
  handler: async (ctx) => {
    await staff(ctx);
    // Approved instructors are a short list; read all of them so newly
    // approved teachers can always be assigned.
    const profiles = await ctx.db
      .query("profiles")
      .withIndex("by_instructor_status", (q) => q.eq("isInstructor", true))
      .collect();
    const users = await Promise.all(
      profiles.filter((p) => !p.deactivatedAt).map((p) => ctx.db.get(p.userId))
    );
    return users
      .filter((u) => u !== null)
      .filter((u) => u.emailVerificationTime !== undefined && Boolean(u.email))
      .map((u) => ({
        id: u._id,
        email: u.email ?? "",
        name:
          u.name?.trim() ||
          [u.firstName, u.lastName].filter(Boolean).join(" ").trim() ||
          undefined,
      }));
  },
});
export const saveLocation = mutation({
  args: {
    id: v.optional(v.id("registrationLocations")),
    name: v.string(),
    address: v.string(),
    instructions: v.string(),
    archived: v.boolean(),
  },
  returns: v.id("registrationLocations"),
  handler: async (ctx, { id, ...value }) => {
    const actor = await staff(ctx);
    if (!value.name.trim()) {
      throw new ConvexError("Location name required");
    }
    const saved = id ?? (await ctx.db.insert("registrationLocations", value));
    if (id) {
      await ctx.db.patch(id, value);
    }
    await audit(ctx, actor.userId, "location-saved", saved, value.name);
    return saved;
  },
});
export const locations = query({
  args: {},
  returns: v.array(doc(schema, "registrationLocations")),
  handler: async (ctx) => {
    await staff(ctx);
    return await ctx.db.query("registrationLocations").collect();
  },
});
export const order = query({
  args: { orderId: v.id("registrationOrders") },
  returns: v.union(doc(schema, "registrationOrders"), v.null()),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db.get(args.orderId);
  },
});
export const orderSeats = query({
  args: { orderId: v.id("registrationOrders") },
  returns: v.array(doc(schema, "registrationSeats")),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", args.orderId))
      .collect();
  },
});
export const seatMaterials = query({
  args: { seatId: v.id("registrationSeats") },
  returns: v.array(doc(schema, "registrationEntitlements")),
  handler: async (ctx, args) => {
    await staff(ctx);
    const entitlements = await activeSeatMaterials(ctx, args.seatId);
    return await Promise.all(
      entitlements.map((entitlement) => withCurrentLink(ctx, entitlement))
    );
  },
});
export const missingMaterials = query({
  args: {
    materialId: v.id("registrationMaterials"),
    sessionId: v.optional(v.id("registrationSessions")),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(doc(schema, "registrationEntitlements")),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    const { materialId, sessionId } = args;
    if (sessionId) {
      return await ctx.db
        .query("registrationEntitlements")
        .withIndex("by_materialId_and_sessionId_and_state_and_paidAt", (q) =>
          q
            .eq("materialId", materialId)
            .eq("sessionId", sessionId)
            .eq("state", "pending")
        )
        .paginate(args.paginationOpts);
    }
    return await ctx.db
      .query("registrationEntitlements")
      .withIndex("by_materialId_and_state_and_paidAt", (q) =>
        q.eq("materialId", materialId).eq("state", "pending")
      )
      .paginate(args.paginationOpts);
  },
});
export const resendMaterials = mutation({
  args: { seatId: v.id("registrationSeats"), key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const seat = await ctx.db.get(args.seatId);
    if (!seat?.settledAt) {
      throw new ConvexError("Settled registration required");
    }
    await enqueue(ctx, {
      key: `resend:${args.key}:${seat._id}`,
      kind: "email",
      recipient: seat.email,
      subject: "Your course materials",
      body: "Your assigned materials are available in your secure portal. Sign in with this email address to view them.",
      due: Date.now(),
      seatId: seat._id,
    });
    await audit(
      ctx,
      actor.userId,
      "materials-resent",
      seat._id,
      "Existing assignments retained"
    );
    return null;
  },
});
export const testEmail = mutation({
  args: {
    subject: v.string(),
    body: v.string(),
    recipient: v.string(),
    key: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (
      !process.env.REGISTRATION_TEST_RECIPIENT ||
      args.recipient !== process.env.REGISTRATION_TEST_RECIPIENT
    ) {
      throw new ConvexError("Choose the configured safe test recipient");
    }
    await enqueue(ctx, {
      key: `test:${args.key}`,
      kind: "email",
      recipient: args.recipient,
      subject: args.subject,
      body: args.body,
      due: Date.now(),
    });
    await audit(ctx, actor.userId, "email-test", args.key, args.subject);
    return null;
  },
});
export const replaceCode = mutation({
  args: {
    entitlementId: v.id("registrationEntitlements"),
    reason: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const entitlement = await ctx.db.get(args.entitlementId);
    if (entitlement?.kind !== "keycode" || !args.reason.trim()) {
      throw new ConvexError(
        "Choose a keycode entitlement and provide a reason"
      );
    }
    if (entitlement.manualProvider) {
      throw new ConvexError(
        "This student's link is pasted by hand. Edit it on the session roster instead."
      );
    }
    const code = await nextCode(
      ctx,
      entitlement.materialId,
      entitlement.sessionId
    );
    if (!code) {
      throw new ConvexError(
        entitlement.sessionId
          ? "Load more links for this session before replacing a code"
          : "Restock this inventory before replacing a code"
      );
    }
    const previous = entitlement.codeId
      ? await ctx.db.get(entitlement.codeId)
      : null;
    await assignCode(
      ctx,
      entitlement._id,
      code,
      actor.userId,
      args.reason,
      true,
      args.notify ?? true
    );
    if (previous) {
      await retireCode(ctx, previous);
    }
    await audit(
      ctx,
      actor.userId,
      "keycode-replaced",
      entitlement._id,
      args.reason
    );
    return null;
  },
});

export const assignmentHistory = query({
  args: { entitlementId: v.id("registrationEntitlements") },
  returns: v.array(
    v.object({ at: v.number(), reason: v.string(), url: v.string() })
  ),
  handler: async (ctx, args) => {
    await staff(ctx);
    const rows = await ctx.db
      .query("registrationAssignments")
      .withIndex("by_entitlementId", (q) =>
        q.eq("entitlementId", args.entitlementId)
      )
      .take(100);
    return await Promise.all(
      rows.map(async (row) => ({
        at: row.at,
        reason: row.reason,
        url: (await ctx.db.get(row.codeId))?.url ?? "Unavailable",
      }))
    );
  },
});

export const advanceCourseWaitlists = internalMutation({
  args: {
    courseId: v.id("registrationCourses"),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("registrationSessions")
      .withIndex("by_courseId_and_firstStart", (q) =>
        q.eq("courseId", args.courseId).gt("firstStart", Date.now())
      )
      .paginate({ numItems: BATCH, cursor: args.cursor });
    await Promise.all(
      page.page.map((s) =>
        ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
          sessionId: s._id,
        })
      )
    );
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationOperations.advanceCourseWaitlists,
        { ...args, cursor: page.continueCursor }
      );
    }
    return null;
  },
});

/* ------------------------------- Session files ------------------------------- */

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function validateFile(name: string, size: number) {
  if (!name.trim() || name.trim().length > 200) {
    throw new ConvexError("Give the file a name under 200 characters");
  }
  if (size <= 0 || size > MAX_FILE_BYTES) {
    throw new ConvexError("Files must be between 1 byte and 25 MB");
  }
}

/**
 * Validates before any blob exists: a mutation that throws rolls back its own
 * storage delete, so rejecting at attach time would orphan the upload.
 */
export const fileUploadUrl = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    name: v.string(),
    size: v.number(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    validateFile(args.name, args.size);
    return await ctx.storage.generateUploadUrl();
  },
});
export const attachFile = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    storageId: v.id("_storage"),
    name: v.string(),
    type: v.string(),
    size: v.number(),
  },
  returns: v.id("registrationSessionFiles"),
  handler: async (ctx, args) => {
    const actor = await staff(ctx, args.sessionId);
    validateFile(args.name, args.size);
    const name = args.name.trim();
    const id = await ctx.db.insert("registrationSessionFiles", {
      sessionId: args.sessionId,
      storageId: args.storageId,
      name,
      type: args.type,
      size: args.size,
      uploadedBy: actor.userId,
      uploadedAt: Date.now(),
    });
    await audit(ctx, actor.userId, "session-file-added", args.sessionId, name);
    return id;
  },
});
export const sessionFiles = query({
  args: {
    sessionId: v.id("registrationSessions"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      _id: v.id("registrationSessionFiles"),
      name: v.string(),
      type: v.string(),
      size: v.number(),
      uploadedAt: v.number(),
      uploadedBy: v.string(),
      attendeeName: v.optional(v.string()),
      url: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    const result = await ctx.db
      .query("registrationSessionFiles")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
      .order("desc")
      .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (file) => {
        const [user, attendee] = await Promise.all([
          ctx.db.get(file.uploadedBy),
          file.certificateSeatId ? ctx.db.get(file.certificateSeatId) : null,
        ]);
        return {
          _id: file._id,
          name: file.name,
          type: file.type,
          size: file.size,
          uploadedAt: file.uploadedAt,
          uploadedBy: user?.email ?? "Staff",
          attendeeName: attendee?.name,
          url: await ctx.storage.getUrl(file.storageId),
        };
      })
    );
    return { ...result, page };
  },
});
export const removeFile = mutation({
  args: { id: v.id("registrationSessionFiles") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.id);
    if (!file) {
      return null;
    }
    const actor = await staff(ctx, file.sessionId);
    if (file.certificateSeatId) {
      const outcome = await ctx.db
        .query("registrationOutcomes")
        .withIndex("by_certificateFileId", (q) =>
          q.eq("certificateFileId", file._id)
        )
        .unique();
      if (outcome) {
        await ctx.db.delete(outcome._id);
      }
    }
    await ctx.storage.delete(file.storageId);
    await ctx.db.delete(file._id);
    await audit(
      ctx,
      actor.userId,
      "session-file-removed",
      file.sessionId,
      file.name
    );
    return null;
  },
});

/** Record handoff of a paid physical material without allocating digital inventory. */
export const fulfillPhysical = mutation({
  args: { entitlementId: v.id("registrationEntitlements") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const entitlement = await ctx.db.get(args.entitlementId);
    const seat = entitlement ? await ctx.db.get(entitlement.seatId) : null;
    if (
      entitlement?.kind !== "physical" ||
      !seat?.settledAt ||
      seat.state !== "active"
    ) {
      throw new ConvexError(
        "A physical material requires an active, paid registration"
      );
    }
    if (entitlement.state === "fulfilled") {
      return null;
    }
    if (entitlement.state !== "pending") {
      throw new ConvexError("This material is not awaiting fulfillment");
    }
    await ctx.db.patch(entitlement._id, { state: "fulfilled" });
    await consumeHolds(ctx, seat._id, entitlement.materialId);
    await audit(
      ctx,
      actor.userId,
      "physical-material-fulfilled",
      entitlement._id,
      entitlement.title
    );
    return null;
  },
});
