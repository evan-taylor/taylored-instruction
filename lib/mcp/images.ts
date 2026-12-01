import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { McpContext } from "./context";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 10;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;
/** SVG is left out: it can carry script and the shop serves images as-is. */
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const IP_HOST = /^\[|^\d+(?:\.\d+){3}$/u;
const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

/** Accepts only https URLs on a public host name, so a tool call cannot reach private services. */
export function imageUrl(value: string, base?: URL) {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch (error) {
    throw new Error(`Not a valid image URL: ${value}`, { cause: error });
  }
  if (url.protocol !== "https:") {
    throw new Error(`Image URLs must use https: ${url.href}`);
  }
  if (url.username || url.password) {
    throw new Error("Image URLs cannot carry credentials");
  }
  const host = url.hostname.toLowerCase();
  if (
    !host.includes(".") ||
    IP_HOST.test(host) ||
    PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new Error(`Image URLs must use a public host name: ${url.href}`);
  }
  return url;
}

/** Follows at most a few redirects, checking every hop like the first URL. */
async function fetchImage(start: URL) {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each hop depends on the previous response
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: [...IMAGE_TYPES].join(", ") },
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) {
      return response;
    }
    await response.body?.cancel();
    url = imageUrl(location, url);
  }
  throw new Error(`Too many redirects for ${start.href}`);
}

async function readCapped(response: Response, source: string) {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error(`${source} returned no image data`);
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: a stream is read one chunk at a time
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error(`${source} is larger than 10 MB`);
    }
    chunks.push(value);
  }
  return new Blob(chunks);
}

/** Downloads one image and checks its type and size before anything is stored. */
export async function downloadImage(value: string) {
  const url = imageUrl(value);
  const response = await fetchImage(url);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${url.href} returned ${response.status}`);
  }
  const type = (response.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!IMAGE_TYPES.has(type)) {
    await response.body?.cancel();
    throw new Error(
      `${url.href} is not a JPEG, PNG, WebP, GIF, or AVIF image (${type || "no content type"})`
    );
  }
  if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES) {
    await response.body?.cancel();
    throw new Error(`${url.href} is larger than 10 MB`);
  }
  const blob = await readCapped(response, url.href);
  if (!blob.size) {
    throw new Error(`${url.href} returned an empty image`);
  }
  return { type, blob };
}

/**
 * Downloads every image first and uploads only when all of them passed, so a
 * bad URL never leaves part of the set in storage. Uploads go through the
 * same upload URL the product editor uses.
 */
export async function storeImages(
  ctx: McpContext,
  images: { url: string; alt?: string }[],
  fallbackAlt: string
) {
  if (images.length > MAX_IMAGES) {
    throw new Error(`Add at most ${MAX_IMAGES} images per call`);
  }
  const downloaded = await Promise.all(
    images.map((image) => downloadImage(image.url))
  );
  return await Promise.all(
    downloaded.map(async ({ type, blob }, index) => {
      const uploadUrl = await ctx.convex.mutation(api.shopAdmin.uploadUrl, {});
      const response = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": type },
        body: blob,
      });
      if (!response.ok) {
        throw new Error(`Image upload failed with status ${response.status}`);
      }
      const { storageId } = (await response.json()) as {
        storageId: Id<"_storage">;
      };
      return {
        storageId,
        alt: images[index]?.alt?.trim() || fallbackAlt,
      };
    })
  );
}
