import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ConvexHttpClient } from "convex/browser";
import { type FunctionReference, getFunctionName } from "convex/server";
import { convexTest } from "convex-test";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, HEAD } from "../../app/docs/[file]/route";
import { CourseDocumentLinks } from "../../components/CourseDocuments";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { createMcpServer } from "../../lib/mcp/server";
import { publishedSiteDocuments } from "../../lib/site-documents";
import { ADMIN_EMAILS } from "../../shared/adminEmails";

const { cacheLife, cacheTag, fetchQuery, revalidateTag } = vi.hoisted(() => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  fetchQuery: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock("convex/nextjs", () => ({ fetchQuery }));
vi.mock("next/cache", () => ({ cacheLife, cacheTag, revalidateTag }));

const modules = import.meta.glob("../../convex/**/*.ts");

afterEach(() => {
  vi.unstubAllGlobals();
  fetchQuery.mockReset();
  revalidateTag.mockReset();
  cacheLife.mockReset();
  cacheTag.mockReset();
});

function pdf(text: string) {
  return new Blob([`%PDF-1.7 ${text}`], { type: "application/pdf" });
}

async function setup() {
  const t = convexTest(schema, modules);
  const { admin, instructor } = await t.run(async (ctx) => ({
    admin: await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    }),
    instructor: await ctx.db.insert("users", {
      email: "instructor@example.test",
      emailVerificationTime: Date.now(),
    }),
  }));
  const store = (blob: Blob) => t.run((ctx) => ctx.storage.store(blob));
  return {
    t,
    store,
    admin: t.withIdentity({ subject: `${admin}|session` }),
    instructor: t.withIdentity({ subject: `${instructor}|session` }),
  };
}

describe("site documents backend", () => {
  it("publishes, replaces under the same slug, and unpublishes", async () => {
    const { t, store, admin } = await setup();
    const first = await store(pdf("v1"));
    const created = await admin.mutation(api.siteDocuments.save, {
      slug: "Lifeguarding-Course-Fact-Sheet",
      title: " Course fact sheet ",
      page: "lifeguarding",
      storageId: first,
    });
    expect(created).toMatchObject({
      slug: "lifeguarding-course-fact-sheet",
      replaced: false,
    });
    await admin.mutation(api.siteDocuments.save, {
      slug: "lifeguarding-ebook-access",
      title: "Lifeguarding Manual eBook access",
      page: "lifeguarding",
      storageId: await store(pdf("ebook")),
    });

    const listed = await t.query(api.siteDocuments.published, {
      page: "lifeguarding",
    });
    expect(listed.map((doc) => doc.title)).toEqual([
      "Course fact sheet",
      "Lifeguarding Manual eBook access",
    ]);
    expect(listed[0]?.size).toBe(pdf("v1").size);
    expect(await t.query(api.siteDocuments.published, { page: "bls" })).toEqual(
      []
    );

    const second = await store(pdf("version two"));
    const replaced = await admin.mutation(api.siteDocuments.save, {
      slug: "lifeguarding-course-fact-sheet",
      title: "Course fact sheet",
      page: "lifeguarding",
      storageId: second,
    });
    expect(replaced).toMatchObject({ id: created.id, replaced: true });
    expect(replaced.version).not.toBe(created.version);
    const served = await t.query(api.siteDocuments.bySlug, {
      slug: "lifeguarding-course-fact-sheet",
    });
    expect(served).toMatchObject({
      version: replaced.version,
      size: pdf("version two").size,
    });
    expect(served?.url).toEqual(expect.any(String));
    expect(await t.run((ctx) => ctx.storage.get(first))).toBeNull();

    await admin.mutation(api.siteDocuments.save, {
      id: created.id,
      slug: "lifeguarding-course-fact-sheet",
      title: "Course fact sheet",
      page: "lifeguarding",
      published: false,
    });
    expect(
      await t.query(api.siteDocuments.bySlug, {
        slug: "lifeguarding-course-fact-sheet",
      })
    ).toBeNull();
    expect(
      (await t.query(api.siteDocuments.published, { page: "lifeguarding" }))
        .length
    ).toBe(1);
    expect(await admin.query(api.siteDocuments.list, {})).toHaveLength(2);

    await admin.mutation(api.siteDocuments.remove, { id: created.id });
    expect(await t.run((ctx) => ctx.storage.get(second))).toBeNull();
    expect(await admin.query(api.siteDocuments.list, {})).toHaveLength(1);
  });

  it("rejects non-PDF uploads, bad input, slug clashes, and non-admins", async () => {
    const { store, admin, instructor } = await setup();
    const text = await store(new Blob(["hello"], { type: "text/plain" }));
    await expect(
      admin.mutation(api.siteDocuments.save, {
        slug: "notes",
        title: "Notes",
        page: "bls",
        storageId: text,
      })
    ).rejects.toThrow("Content-Type: application/pdf");
    const file = await store(pdf("a"));
    await expect(
      admin.mutation(api.siteDocuments.save, {
        slug: "bad slug",
        title: "Fact sheet",
        page: "bls",
        storageId: file,
      })
    ).rejects.toThrow("Slugs use lowercase");
    await expect(
      admin.mutation(api.siteDocuments.save, {
        slug: "fact-sheet",
        title: "Fact sheet",
        page: "nope",
        storageId: file,
      })
    ).rejects.toThrow("Unknown page");
    await expect(
      admin.mutation(api.siteDocuments.save, {
        slug: "fact-sheet",
        title: "Fact sheet",
        page: "bls",
      })
    ).rejects.toThrow("Upload a PDF");
    await expect(
      admin.mutation(api.siteDocuments.uploadUrl, { size: 60 * 1024 * 1024 })
    ).rejects.toThrow("50 MB");

    await admin.mutation(api.siteDocuments.save, {
      slug: "one",
      title: "One",
      page: "bls",
      storageId: file,
    });
    const two = await admin.mutation(api.siteDocuments.save, {
      slug: "two",
      title: "Two",
      page: "bls",
      storageId: await store(pdf("b")),
    });
    await expect(
      admin.mutation(api.siteDocuments.save, {
        id: two.id,
        slug: "one",
        title: "Two",
        page: "bls",
      })
    ).rejects.toThrow("already uses /docs/one.pdf");

    await expect(
      admin.mutation(api.siteDocuments.save, {
        slug: "three",
        title: "Three",
        page: "bls",
        storageId: file,
      })
    ).rejects.toThrow("already belongs to /docs/one.pdf");

    await expect(
      instructor.mutation(api.siteDocuments.uploadUrl, {})
    ).rejects.toThrow("Forbidden");
    await expect(instructor.query(api.siteDocuments.list, {})).rejects.toThrow(
      "Forbidden"
    );
  });
});

describe("/docs/<slug>.pdf", () => {
  const document = {
    slug: "lgi-candidate-workbook",
    title: "Candidate workbook",
    size: 11,
    version: "abc123",
    url: "https://convex.example/api/storage/xyz",
  };
  const context = (file: string) => ({ params: Promise.resolve({ file }) });

  it("streams a published PDF inline with cache headers keyed to its version", async () => {
    fetchQuery.mockResolvedValue(document);
    const upstream = vi.fn(
      () =>
        new Response("%PDF-1.7 hi", {
          headers: { "content-length": "11" },
        })
    );
    vi.stubGlobal("fetch", upstream);

    const versioned = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf?v=abc123"),
      context("lgi-candidate-workbook.pdf")
    );
    expect(fetchQuery).toHaveBeenCalledWith(expect.anything(), {
      slug: "lgi-candidate-workbook",
    });
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get("content-type")).toBe("application/pdf");
    expect(versioned.headers.get("content-disposition")).toBe(
      'inline; filename="lgi-candidate-workbook.pdf"'
    );
    expect(versioned.headers.get("cache-control")).toContain("immutable");
    expect(versioned.headers.get("etag")).toBe('"abc123"');
    expect(versioned.headers.get("content-length")).toBe("11");
    expect(await versioned.text()).toBe("%PDF-1.7 hi");

    const plain = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf"),
      context("lgi-candidate-workbook.pdf")
    );
    expect(plain.headers.get("cache-control")).toContain("max-age=300");
    const stale = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf?v=old"),
      context("lgi-candidate-workbook.pdf")
    );
    expect(stale.headers.get("cache-control")).not.toContain("immutable");
  });

  it("forwards range requests and answers conditional requests", async () => {
    fetchQuery.mockResolvedValue(document);
    const upstream = vi.fn(
      (_url: string, _init?: RequestInit) =>
        new Response("PDF", {
          status: 206,
          headers: { "content-range": "bytes 1-3/11", "content-length": "3" },
        })
    );
    vi.stubGlobal("fetch", upstream);
    const partial = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf", {
        headers: { range: "bytes=1-3" },
      }),
      context("lgi-candidate-workbook.pdf")
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 1-3/11");
    expect(upstream.mock.calls[0]?.[1]?.headers).toEqual({
      Range: "bytes=1-3",
    });

    const resumed = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf", {
        headers: { range: "bytes=1-3", "if-range": '"older"' },
      }),
      context("lgi-candidate-workbook.pdf")
    );
    expect(resumed.status).toBe(206);
    expect(upstream.mock.calls[1]?.[1]?.headers).toBeUndefined();

    const cached = await GET(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf", {
        headers: { "if-none-match": '"abc123"' },
      }),
      context("lgi-candidate-workbook.pdf")
    );
    expect(cached.status).toBe(304);
    expect(upstream).toHaveBeenCalledTimes(2);

    const head = await HEAD(
      new Request("https://site.test/docs/lgi-candidate-workbook.pdf"),
      context("lgi-candidate-workbook.pdf")
    );
    expect(head.status).toBe(206);
    expect(await head.text()).toBe("");
  });

  it("returns 404 for unknown, unpublished, or malformed names", async () => {
    fetchQuery.mockResolvedValue(null);
    const missing = await GET(
      new Request("https://site.test/docs/missing.pdf"),
      context("missing.pdf")
    );
    expect(missing.status).toBe(404);
    fetchQuery.mockClear();
    for (const file of ["../secret.pdf", "Fact.pdf", "fact-sheet.txt"]) {
      // biome-ignore lint/performance/noAwaitInLoops: each case is independent and tiny
      const response = await GET(
        new Request(`https://site.test/docs/${file}`),
        context(file)
      );
      expect(response.status).toBe(404);
    }
    expect(fetchQuery).not.toHaveBeenCalled();
  });
});

describe("course page document buttons", () => {
  it("falls back without failing the prerender when the query is missing", async () => {
    fetchQuery.mockRejectedValue(new Error("Server Error"));
    await expect(publishedSiteDocuments("lifeguarding")).resolves.toEqual([]);
    expect(cacheLife).toHaveBeenCalledWith("minutes");
    expect(cacheTag).toHaveBeenCalledWith("site-documents");

    const documents = [{ slug: "a", title: "A", size: 1, version: "v" }];
    fetchQuery.mockResolvedValue(documents);
    await expect(publishedSiteDocuments("lifeguarding")).resolves.toEqual(
      documents
    );
    expect(cacheLife).toHaveBeenLastCalledWith("hours");
  });

  it("links each published PDF in a new tab with its size", () => {
    const html = renderToStaticMarkup(
      <CourseDocumentLinks
        documents={[
          {
            slug: "fa-cpr-aed-instructor-manual",
            title: "Instructor's manual (r.25)",
            size: 23_110_686,
            version: "v1",
          },
        ]}
        fallback={[{ href: "/contact", label: "Request course fact sheet" }]}
      />
    );
    expect(html).toContain(
      'href="/docs/fa-cpr-aed-instructor-manual.pdf?v=v1"'
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
    expect(html).toContain("Instructor&#x27;s manual (r.25)");
    expect(html).toContain("22.0 MB");
    expect(html).not.toContain("Request course fact sheet");
  });

  it("keeps the request links when nothing is published", () => {
    const html = renderToStaticMarkup(
      <CourseDocumentLinks
        documents={[]}
        fallback={[{ href: "/contact", label: "Request course fact sheet" }]}
      />
    );
    expect(html).toContain('href="/contact"');
    expect(html).toContain("Request course fact sheet");
    expect(html).not.toContain("_blank");
    expect(
      renderToStaticMarkup(<CourseDocumentLinks documents={[]} fallback={[]} />)
    ).toBe("");
  });
});

describe("site document MCP tools", () => {
  async function connect(answers: Record<string, unknown>) {
    const calls: { name: string; args: unknown }[] = [];
    const respond = (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as FunctionReference<"query">);
      calls.push({ name, args });
      return Promise.resolve(answers[name] ?? null);
    };
    const convex = {
      query: respond,
      mutation: respond,
      action: respond,
    } as unknown as ConvexHttpClient;
    const server = createMcpServer({
      convex,
      actor: { userId: "user1", email: "admin@example.test", label: "Test" },
      siteUrl: "https://example.test",
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    return { client, calls };
  }

  it("uploads by URL, finalizes by slug, and unpublishes", async () => {
    const existing = {
      _id: "doc1" as Id<"siteDocuments">,
      slug: "lifeguarding-course-fact-sheet",
      title: "Course fact sheet",
      page: "lifeguarding",
      pageLabel: "Lifeguarding",
      size: 10,
      version: "v1",
      published: true,
      position: 0,
      updatedAt: 1,
    };
    const { client, calls } = await connect({
      "siteDocuments:uploadUrl": "https://convex.example/upload?token=1",
      "siteDocuments:save": {
        id: "doc1",
        slug: "lifeguarding-course-fact-sheet",
        version: "v2",
        replaced: true,
      },
      "siteDocuments:list": [existing],
    });
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_site_documents",
        "create_site_document_upload",
        "finalize_site_document",
        "update_site_document",
        "delete_site_document",
      ])
    );

    const upload = await client.callTool({
      name: "create_site_document_upload",
      arguments: { sizeBytes: 23_110_686 },
    });
    expect(upload.structuredContent).toMatchObject({
      uploadUrl: "https://convex.example/upload?token=1",
      contentType: "application/pdf",
    });

    const finalized = await client.callTool({
      name: "finalize_site_document",
      arguments: {
        slug: "lifeguarding-course-fact-sheet",
        title: "Course fact sheet",
        page: "lifeguarding",
        storageId: "kg2abc",
      },
    });
    expect(finalized.isError).toBeFalsy();
    expect(finalized.structuredContent).toMatchObject({
      url: "https://example.test/docs/lifeguarding-course-fact-sheet.pdf?v=v2",
    });
    expect(revalidateTag).toHaveBeenCalledWith("site-documents", {
      expire: 0,
    });

    await client.callTool({
      name: "update_site_document",
      arguments: { slug: "lifeguarding-course-fact-sheet", published: false },
    });
    const saves = calls.filter((call) => call.name === "siteDocuments:save");
    expect(saves.map((call) => call.args)).toEqual([
      {
        slug: "lifeguarding-course-fact-sheet",
        title: "Course fact sheet",
        page: "lifeguarding",
        storageId: "kg2abc",
        published: undefined,
        position: undefined,
      },
      {
        id: "doc1",
        slug: "lifeguarding-course-fact-sheet",
        title: "Course fact sheet",
        page: "lifeguarding",
        published: false,
        position: undefined,
      },
    ]);

    const rejected = await client.callTool({
      name: "finalize_site_document",
      arguments: {
        slug: "x",
        title: "X",
        page: "not-a-page",
        storageId: "kg2abc",
      },
    });
    expect(rejected.isError).toBe(true);
  });
});
