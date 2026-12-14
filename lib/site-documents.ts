import { fetchQuery } from "convex/nextjs";
import { cacheLife, cacheTag, revalidateTag } from "next/cache";
import { api } from "@/convex/_generated/api";
import {
  SITE_DOCUMENT_CACHE_TAG,
  type SiteDocumentPage,
} from "@/shared/site-documents";

export type PublishedSiteDocument = {
  slug: string;
  title: string;
  size: number;
  version: string;
};

/** Rebuilds class pages on their next visit after a document changes. */
export function refreshSiteDocumentPages() {
  revalidateTag(SITE_DOCUMENT_CACHE_TAG, { expire: 0 });
}

/** Published PDFs for a class page; empty when the backend is unreachable. */
export async function publishedSiteDocuments(
  page: SiteDocumentPage
): Promise<PublishedSiteDocument[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(SITE_DOCUMENT_CACHE_TAG);
  try {
    return await fetchQuery(api.siteDocuments.published, { page });
  } catch {
    return [];
  }
}
