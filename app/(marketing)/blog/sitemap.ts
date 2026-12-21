import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { buildRevnuSitemap, getRevnuPosts } from "@/lib/revnu";

// Next 16.4's build adapter ships any prerendered route ending in
// /sitemap.xml as a static file with no function behind it, so ISR and
// revalidateTag never reach it. Rendering per request keeps it a function;
// getRevnuPosts still caches the Revnu list under the revalidated tag.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const posts = await getRevnuPosts();
  return buildRevnuSitemap(posts);
}
