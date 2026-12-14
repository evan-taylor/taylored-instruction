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

/**
 * Published PDFs for a class page. Errors thrown inside a "use cache" scope fail
 * prerendering even when a caller catches them, so a failed query (for example
 * while a deploy builds before its Convex functions exist) returns an empty list
 * here with a short lifetime. The tag lets the next document change rebuild pages.
 */
export async function publishedSiteDocuments(
  page: SiteDocumentPage
): Promise<PublishedSiteDocument[]> {
  "use cache";
  cacheTag(SITE_DOCUMENT_CACHE_TAG);
  try {
    const documents = await fetchQuery(api.siteDocuments.published, { page });
    cacheLife("hours");
    return documents;
  } catch {
    cacheLife("minutes");
    return [];
  }
}
