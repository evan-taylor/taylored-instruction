import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { registrationEmail } from "../../shared/registration/email";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const OLD = "https://rclc.example.test/expired";
const CURRENT = "https://rclc.example.test/current";
const CODE = "https://codes.example.test/1";
const PASTED = "https://otis.example.test/student/ada";
const HANDOFF_TOKEN = "a".repeat(43);

type Kind = Doc<"registrationMaterials">["kind"];
type Title = "link" | "pdf" | "keycode" | "pasted" | "physical";

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const user = (email: string) =>
      ctx.db.insert("users", { email, emailVerificationTime: Date.now() });
    const material = (
      title: Title,
      kind: Kind,
      extra: Partial<Doc<"registrationMaterials">> = {}
    ) =>
      ctx.db.insert("registrationMaterials", {
        title,
        kind,
        version: 1,
        archived: false,
        ...extra,
      });
    const materials = {
      link: await material("link", "link", { url: OLD }),
      pdf: await material("pdf", "pdf", {
        storageId: await ctx.storage.store(
          new Blob(["pdf"], { type: "application/pdf" })
        ),
      }),
      keycode: await material("keycode", "keycode"),
      pasted: await material("pasted", "keycode", { manualProvider: "HSI" }),
      physical: await material("physical", "physical"),
    };
    const course = await ctx.db.insert("registrationCourses", {
      slug: "lifeguarding",
      title: "Lifeguarding",
      description: "Test",
      delivery: "self-paced",
      publication: "published",
      enrollmentOpen: true,
      revision: 1,
      settings: {
        tuition: 0,
        materials: Object.entries(materials).map(([id, materialId]) => ({
          id,
          materialId,
          title: id,
          policy: "included" as const,
          cents: 0,
        })),
        questions: [],
        outcomes: [],
        emails: [],
        confirmationEmail: {
          subject: "Registration confirmed",
          body: "Your materials:\n{{materials}}",
        },
        cutoffMinutes: 0,
      },
    });
    return {
      materials,
      course,
      admin: await user(ADMIN_EMAILS[0]),
      student: await user("ada@example.test"),
      outsider: await user("grace@example.test"),
    };
  });
  const as = (id: string) => t.withIdentity({ subject: `${id}|session` });
  const staff = as(ids.admin);
  await staff.mutation(api.registrationOperations.addStock, {
    materialId: ids.materials.keycode,
    input: CODE,
    preview: false,
  });
  const requestKey = crypto.randomUUID();
  const { orderId } = await t.mutation(api.registration.reserve, {
    courseId: ids.course,
    requestKey,
    purchaser: "buyer@example.test",
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0123",
    attendees: [
      {
        name: "Ada Lovelace",
        email: "ada@example.test",
        selected: [],
        waived: [],
        phone: "503-555-0123",
        answers: [],
      },
    ],
    cancellationPolicy: agreement,
  });
  const rows = () =>
    t.run((ctx) => ctx.db.query("registrationEntitlements").collect());
  const granted = async (title: Title) => {
    const found = (await rows()).find((row) => row.title === title);
    if (!found) {
      throw new Error(`Fixture did not grant ${title}`);
    }
    return found;
  };
  const pasted = await granted("pasted");
  await staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
    entitlementId: pasted._id,
    url: PASTED,
    notify: false,
  });
  return {
    t,
    ...ids,
    orderId,
    requestKey,
    seatId: pasted.seatId,
    staff,
    studentClient: as(ids.student),
    outsiderClient: as(ids.outsider),
    granted,
    jobs: () => t.run((ctx) => ctx.db.query("registrationJobs").collect()),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function replaceLink(f: Fixture) {
  return f.staff.mutation(api.registrationOperations.saveMaterial, {
    id: f.materials.link,
    title: "link",
    kind: "link",
    url: CURRENT,
    archived: false,
  });
}

async function claim(f: Fixture, prefix: string) {
  const job = (await f.jobs()).find((row) => row.key.startsWith(prefix));
  if (!job) {
    throw new Error(`No ${prefix} email was queued`);
  }
  const mail = await f.t.mutation(internal.registrationMail.claim, {
    id: job._id,
  });
  if (!mail) {
    throw new Error(`The ${prefix} email was not sent`);
  }
  return mail;
}

describe("replacing a link material's URL", () => {
  it("opens the current link in the portal for someone who already has it", async () => {
    const f = await fixture();
    const { _id: id } = await f.granted("link");
    const open = () =>
      f.studentClient.mutation(api.registrationPortal.accessMaterial, { id });
    expect(await open()).toBe(OLD);
    await replaceLink(f);
    expect(await open()).toBe(CURRENT);
    expect(
      await f.studentClient.query(api.registrationPortal.materialUrl, { id })
    ).toBe(CURRENT);
    expect(await f.granted("link")).toMatchObject({ url: OLD, accessCount: 2 });
  });

  it("opens the current link from the order page", async () => {
    const f = await fixture();
    const handoff = { orderId: f.orderId, token: HANDOFF_TOKEN };
    await f.t.mutation(api.registrationHandoff.issue, {
      ...handoff,
      requestKey: f.requestKey,
    });
    const { _id: id } = await f.granted("link");
    await replaceLink(f);
    expect(
      await f.t.mutation(api.registrationHandoff.accessMaterial, {
        ...handoff,
        id,
      })
    ).toBe(CURRENT);
  });

  it("puts the current link in emails sent or resent afterwards", async () => {
    const f = await fixture();
    await replaceLink(f);
    const confirmation = await claim(f, "confirmation:");
    const { text } = registrationEmail(confirmation, "https://site.test");
    expect(text).toContain(CURRENT);
    expect(text).not.toContain(OLD);
    await f.staff.mutation(api.registrationOperations.resendMaterials, {
      seatId: f.seatId,
      key: "again",
    });
    const resent = await claim(f, "resend:");
    expect(resent.materials).toContainEqual({ title: "link", url: CURRENT });
  });

  it("shows staff the link the participant gets", async () => {
    const f = await fixture();
    await replaceLink(f);
    const materials = await f.staff.query(
      api.registrationOperations.seatMaterials,
      { seatId: f.seatId }
    );
    const urls = Object.fromEntries(materials.map((m) => [m.title, m.url]));
    expect(urls).toMatchObject({
      link: CURRENT,
      keycode: CODE,
      pasted: PASTED,
    });
  });

  it("emails nobody", async () => {
    const f = await fixture();
    const before = await f.jobs();
    await replaceLink(f);
    expect(await f.jobs()).toEqual(before);
  });

  it("leaves keycodes, pasted links, PDFs and physical items as assigned", async () => {
    const f = await fixture();
    const pdf = await f.granted("pdf");
    const pdfUrl = await f.studentClient.query(
      api.registrationPortal.materialUrl,
      { id: pdf._id }
    );
    expect(pdfUrl).toBeTruthy();
    await f.t.run(async (ctx) => {
      const storageId = await ctx.storage.store(
        new Blob(["new pdf"], { type: "application/pdf" })
      );
      await ctx.db.patch(f.materials.pdf, { storageId, url: CURRENT });
      await ctx.db.patch(f.materials.keycode, { url: CURRENT });
      await ctx.db.patch(f.materials.pasted, { url: CURRENT });
      await ctx.db.patch(f.materials.physical, { url: CURRENT });
    });
    const url = async (title: Title) =>
      f.studentClient.query(api.registrationPortal.materialUrl, {
        id: (await f.granted(title))._id,
      });
    expect(await url("pdf")).toBe(pdfUrl);
    expect(await url("keycode")).toBe(CODE);
    expect(await url("pasted")).toBe(PASTED);
    expect(await url("physical")).toBeNull();
  });

  it("stays closed to other people and after cancellation", async () => {
    const f = await fixture();
    await replaceLink(f);
    const { _id: id } = await f.granted("link");
    await expect(
      f.outsiderClient.mutation(api.registrationPortal.accessMaterial, { id })
    ).rejects.toThrow("Material access denied");
    await expect(
      f.outsiderClient.query(api.registrationPortal.materialUrl, { id })
    ).rejects.toThrow("Material access denied");
    await f.t.run((ctx) => ctx.db.patch(id, { state: "canceled" }));
    await expect(
      f.studentClient.mutation(api.registrationPortal.accessMaterial, { id })
    ).rejects.toThrow("Material access denied");
    await expect(
      f.studentClient.query(api.registrationPortal.materialUrl, { id })
    ).rejects.toThrow("Material access denied");
    const confirmation = await claim(f, "confirmation:");
    expect(confirmation.materials.map((m) => m.title)).not.toContain("link");
  });
});
