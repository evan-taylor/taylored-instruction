"use server";

import { convexAuthNextjsToken } from "@convex-dev/auth/nextjs/server";
import { fetchQuery } from "convex/nextjs";
import { updateTag } from "next/cache";
import { api } from "@/convex/_generated/api";
import { SITE_DOCUMENT_CACHE_TAG } from "@/shared/site-documents";

/** Rebuilds class pages after an administrator changes a site document. */
export async function refreshSiteDocuments() {
  const token = await convexAuthNextjsToken();
  if (!token) {
    throw new Error("Sign in as an administrator");
  }
  await fetchQuery(api.siteDocuments.list, {}, { token });
  updateTag(SITE_DOCUMENT_CACHE_TAG);
}
