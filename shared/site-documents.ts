/** Class pages that can list downloadable documents, keyed like the course catalog. */
export const SITE_DOCUMENT_PAGES = [
  { key: "basic-life-support", label: "Basic Life Support (BLS)" },
  { key: "bls", label: "BLS (American Heart Association)" },
  { key: "heartsaver", label: "Heartsaver" },
  { key: "first-aid-cpr-aed", label: "First Aid/CPR/AED" },
  { key: "hsi-first-aid-cpr-aed", label: "HSI First Aid, CPR and AED" },
  { key: "fa-cpr-aed-instructor", label: "First Aid/CPR/AED Instructor" },
  { key: "aha-instructor-training", label: "AHA Instructor training" },
  { key: "lifeguarding", label: "Lifeguarding" },
  { key: "lifeguarding-instructor", label: "Lifeguarding Instructor" },
  { key: "water-safety-instructor", label: "Water Safety Instructor" },
] as const;

export type SiteDocumentPage = (typeof SITE_DOCUMENT_PAGES)[number]["key"];

export const SITE_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024;
export const SITE_DOCUMENT_CACHE_TAG = "site-documents";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export function isSiteDocumentPage(value: string): value is SiteDocumentPage {
  return SITE_DOCUMENT_PAGES.some((page) => page.key === value);
}

/** Lowercase words joined by single hyphens, 2 to 80 characters. */
export function isSiteDocumentSlug(value: string) {
  return value.length >= 2 && value.length <= 80 && SLUG.test(value);
}

/** Public link; the version query lets caches keep each file for a year. */
export function siteDocumentHref(slug: string, version?: string) {
  const path = `/docs/${slug}.pdf`;
  return version ? `${path}?v=${encodeURIComponent(version)}` : path;
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
