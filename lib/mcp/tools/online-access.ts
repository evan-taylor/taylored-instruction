import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EXTERNAL, type McpContext, ok, READ, run } from "../context";
import { email, id } from "../shapes";

const session = z
  .string()
  .min(1)
  .describe("Session id, or the session's share code from /s/<code>");

/** Links staff paste by hand for courses whose agency enrolls each student, such as HSI. */
export function registerOnlineAccessTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "list_online_access",
    {
      title: "List online access links for a session",
      description:
        "For a course whose material pastes each student's link by hand (a keycode material with manualProvider, such as HSI), lists every active paid attendee of a session with their link state: pending (no link yet) or ready (link saved, with when they were last emailed). Pending attendees come first. pendingOnly=true leaves out ready ones.",
      inputSchema: {
        session,
        pendingOnly: z.boolean().default(false),
      },
      annotations: READ,
    },
    (args) =>
      run(async () => {
        const result = await ctx.convex.query(
          api.registrationOnlineAccess.sessionOnlineAccess,
          { session: args.session }
        );
        return ok(
          {
            ...result,
            attendees: args.pendingOnly
              ? result.attendees.filter((row) => row.state === "pending")
              : result.attendees,
          },
          `${result.title}: ${result.pending} pending, ${result.ready} ready`
        );
      })
  );

  server.registerTool(
    "set_online_access",
    {
      title: "Set a student's online access link",
      description:
        'Saves the online course link staff got from the agency (for example HSI\'s Otis) for one student, shows it in their portal, and with notify=true (default) emails it to them: "Your HSI online course is ready". Identify the student by entitlementId, by seatId, or by session (id or code) plus email. The link must be https. Saving the same link again with notify=true re-sends the email; changing it with notify=false updates the portal without emailing. A link another active student already has is refused, naming that student.',
      inputSchema: {
        entitlementId: id.optional(),
        seatId: id.optional(),
        session: session.optional(),
        email: email.optional(),
        url: z.string().min(1).describe("The student's https link"),
        notify: z.boolean().default(true),
      },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        const entitlementId =
          (args.entitlementId as Id<"registrationEntitlements"> | undefined) ??
          (await findEntitlement(ctx, args));
        const saved = await ctx.convex.mutation(
          api.registrationOnlineAccess.setOnlineAccess,
          { entitlementId, url: args.url, notify: args.notify }
        );
        return ok({ entitlementId, ...saved });
      })
  );
}

async function findEntitlement(
  ctx: McpContext,
  args: { seatId?: string; session?: string; email?: string }
) {
  if (!(args.seatId || (args.session && args.email))) {
    throw new Error(
      "Pass entitlementId, seatId, or session and email to choose the student"
    );
  }
  const found = await ctx.convex.query(
    api.registrationOnlineAccess.findOnlineAccess,
    {
      seatId: args.seatId as Id<"registrationSeats"> | undefined,
      session: args.session,
      email: args.email,
    }
  );
  if (!found) {
    throw new Error(
      "No online access to set for that student. Check the session and email, and that their course uses a material with links pasted by hand."
    );
  }
  return found.entitlementId;
}
