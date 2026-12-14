import { fetchQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";

const PDF_FILE = /^([a-z0-9-]{2,80})\.pdf$/u;
const VERSIONED_CACHE = "public, max-age=31536000, immutable";
const UNVERSIONED_CACHE =
  "public, max-age=300, s-maxage=300, stale-while-revalidate=86400";
const PASSTHROUGH = ["content-length", "content-range", "last-modified"];

type RouteContext = { params: Promise<{ file: string }> };

function notFound() {
  return new Response("Document not found", {
    status: 404,
    headers: { "Cache-Control": "public, max-age=60" },
  });
}

/** Streams a published site document from Convex storage under a stable URL. */
async function serve(request: Request, context: RouteContext, head: boolean) {
  const { file } = await context.params;
  const slug = PDF_FILE.exec(file)?.[1];
  if (!slug) {
    return notFound();
  }
  const document = await fetchQuery(api.siteDocuments.bySlug, { slug });
  if (!document) {
    return notFound();
  }
  const requested = new URL(request.url).searchParams.get("v");
  const etag = `"${document.version}"`;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control":
      requested === document.version ? VERSIONED_CACHE : UNVERSIONED_CACHE,
    "Content-Disposition": `inline; filename="${document.slug}.pdf"`,
    "Content-Type": "application/pdf",
    ETag: etag,
    "X-Content-Type-Options": "nosniff",
  });
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  const ifRange = request.headers.get("if-range");
  const range =
    ifRange && ifRange !== etag ? null : request.headers.get("range");
  const upstream = await fetch(document.url, {
    method: head ? "HEAD" : "GET",
    headers: range ? { Range: range } : undefined,
    cache: "no-store",
  });
  if (!(upstream.ok || upstream.status === 416)) {
    return new Response("Document unavailable", { status: 502 });
  }
  for (const name of PASSTHROUGH) {
    const value = upstream.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  if (!(headers.has("content-length") || range)) {
    headers.set("Content-Length", String(document.size));
  }
  return new Response(head ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export function GET(request: Request, context: RouteContext) {
  return serve(request, context, false);
}

export function HEAD(request: Request, context: RouteContext) {
  return serve(request, context, true);
}
