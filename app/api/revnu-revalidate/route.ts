import { timingSafeEqual } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { isBlogPostPath } from "@/lib/blogPostPath";
import {
  getRevnuPostCacheTag,
  getRevnuPostHref,
  REVNU_CACHE_TAG,
} from "@/lib/revnu";

const isAuthorized = (request: Request) => {
  const expected = process.env.REVNU_REVALIDATE_KEY;
  const provided = new URL(request.url).searchParams.get("key");
  if (!(expected && provided)) {
    return false;
  }
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  return (
    expectedBytes.length === providedBytes.length &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
};

// Revnu's rebuild ping is unsigned and carries no content, only
// { event, blogSlug, postSlug, updatedAt }. The slug only picks which
// post's cache to expire; the post itself is re-read from the API.
const readPostSlug = async (request: Request) => {
  const body: unknown = await request.json().catch(() => null);
  if (!(body && typeof body === "object" && "postSlug" in body)) {
    return null;
  }
  const { postSlug } = body;
  return typeof postSlug === "string" && isBlogPostPath(`/${postSlug}`)
    ? postSlug
    : null;
};

export async function POST(request: Request) {
  if (!isAuthorized(request)) {
    return Response.json({ revalidated: false }, { status: 401 });
  }

  const postSlug = await readPostSlug(request);
  if (postSlug) {
    revalidateTag(getRevnuPostCacheTag(postSlug), { expire: 0 });
    revalidatePath(getRevnuPostHref(`/${postSlug}`));
  }
  revalidateTag(REVNU_CACHE_TAG, { expire: 0 });
  revalidatePath("/blog", "layout");

  return Response.json({ revalidated: true, postSlug });
}
