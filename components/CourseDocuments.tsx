import {
  IconFilePdf,
  IconFileText,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import Link from "next/link";
import {
  type PublishedSiteDocument,
  publishedSiteDocuments,
} from "@/lib/site-documents";
import {
  formatFileSize,
  type SiteDocumentPage,
  siteDocumentHref,
} from "@/shared/site-documents";

export type ResourceLink = {
  href: string;
  label: string;
};

const linkClassName =
  "inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 text-sm transition-colors hover:bg-slate-50";

type CourseDocumentLinksProps = {
  documents: PublishedSiteDocument[];
  /** Shown only when the page has no published documents. */
  fallback: ResourceLink[];
};

export function CourseDocumentLinks({
  documents,
  fallback,
}: CourseDocumentLinksProps) {
  if (documents.length === 0 && fallback.length === 0) {
    return null;
  }
  return (
    <div className="mt-5 flex flex-col gap-3 border-slate-200 border-t pt-5 sm:flex-row sm:flex-wrap">
      {documents.length > 0
        ? documents.map((document) => (
            <a
              className={linkClassName}
              href={siteDocumentHref(document.slug, document.version)}
              key={document.slug}
              rel="noopener"
              target="_blank"
            >
              <IconFilePdf aria-hidden="true" className="mr-2 size-4" />
              {document.title}
              <span className="ml-2 font-normal text-slate-500 tabular-nums">
                PDF, {formatFileSize(document.size)}
              </span>
            </a>
          ))
        : fallback.map((resource) => (
            <Link
              className={linkClassName}
              href={resource.href}
              key={resource.label}
            >
              <IconFileText aria-hidden="true" className="mr-2 size-4" />
              {resource.label}
            </Link>
          ))}
    </div>
  );
}

/** Course documents published from the admin workspace, or the page's fallback links. */
export async function CourseDocuments({
  fallback,
  page,
}: {
  fallback: ResourceLink[];
  page: SiteDocumentPage;
}) {
  const documents = await publishedSiteDocuments(page);
  return <CourseDocumentLinks documents={documents} fallback={fallback} />;
}
