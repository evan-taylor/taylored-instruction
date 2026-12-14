"use client";
import {
  IconEyeClosed,
  IconEyeOpen,
  IconFilePdf,
  IconPencil,
  IconTrashCan,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import type React from "react";
import { useId, useState } from "react";
import { refreshSiteDocuments } from "@/app/actions/refresh-site-documents";
import { errorText } from "@/components/registration/errors";
import { formatDateTime } from "@/components/registration/format";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog, Modal } from "@/components/ui/dialog";
import { Field, Select, TextInput, Toggle } from "@/components/ui/field";
import { MenuItem, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  formatFileSize,
  isSiteDocumentSlug,
  SITE_DOCUMENT_MAX_BYTES,
  SITE_DOCUMENT_PAGES,
  type SiteDocumentPage,
  siteDocumentHref,
} from "@/shared/site-documents";

type SiteDocument = NonNullable<
  ReturnType<typeof useQuery<typeof api.siteDocuments.list>>
>[number];
type EditorState = { open: boolean; document?: SiteDocument };

const NON_SLUG = /[^a-z0-9]+/gu;
const EDGE_HYPHENS = /^-+|-+$/gu;

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(NON_SLUG, "-")
    .replace(EDGE_HYPHENS, "")
    .slice(0, 80);
}

/** Pages are cached; a failed refresh only delays the update, so it never blocks the save. */
function refreshPages() {
  refreshSiteDocuments().catch(() => undefined);
}

function DocumentEditor({
  document,
  onClose,
  onSaved,
}: {
  document?: SiteDocument;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const uploadUrl = useMutation(api.siteDocuments.uploadUrl);
  const save = useMutation(api.siteDocuments.save);
  const formId = useId();
  const [title, setTitle] = useState(document?.title ?? "");
  const [slug, setSlug] = useState(document?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(document !== undefined);
  const [page, setPage] = useState<string>(
    document?.page ?? SITE_DOCUMENT_PAGES[0].key
  );
  const [published, setPublished] = useState(document?.published ?? true);
  const [file, setFile] = useState<File | null>(null);
  const [uploaded, setUploaded] = useState<{
    file: File;
    storageId: Id<"_storage">;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const upload = async (picked: File) => {
    if (picked.size > SITE_DOCUMENT_MAX_BYTES) {
      throw new Error(`${picked.name} is larger than 50 MB`);
    }
    setBusy(`Uploading ${picked.name} (${formatFileSize(picked.size)})…`);
    const url = await uploadUrl({ size: picked.size });
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: picked,
    });
    if (!response.ok) {
      throw new Error(`${picked.name} could not be uploaded`);
    }
    const { storageId } = (await response.json()) as {
      storageId: Id<"_storage">;
    };
    return storageId;
  };

  const submit = async () => {
    setMessage("");
    try {
      if (!(document || file)) {
        throw new Error("Choose a PDF to upload");
      }
      if (!isSiteDocumentSlug(slug.trim())) {
        throw new Error(
          "Slugs use lowercase letters, numbers, and single hyphens (2-80 characters)"
        );
      }
      let storageId: Id<"_storage"> | undefined;
      if (file) {
        storageId =
          uploaded?.file === file ? uploaded.storageId : await upload(file);
        setUploaded({ file, storageId });
      }
      setBusy("Saving…");
      const result = await save({
        id: document?._id,
        slug,
        title,
        page,
        storageId,
        published,
      });
      refreshPages();
      onSaved(
        result.replaced
          ? `Replaced the PDF at /docs/${result.slug}.pdf.`
          : `Saved /docs/${result.slug}.pdf.`
      );
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  let fileHint = "PDF only, up to 50 MB.";
  if (file) {
    fileHint = `Ready to upload: ${file.name} (${formatFileSize(file.size)})`;
  } else if (document) {
    fileHint =
      "The current PDF stays unless you choose a new one. A new PDF keeps the same link.";
  }

  return (
    <Modal
      description="Documents are public. Anyone with the link can open them."
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={busy !== null}
            form={formId}
            size="sm"
            type="submit"
          >
            {busy ?? "Save document"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={document ? `Edit ${document.title}` : "New site document"}
    >
      <form
        className="space-y-5"
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field
          hint="The button label on the class page."
          label="Title"
          required
        >
          {(props) => (
            <TextInput
              {...props}
              maxLength={120}
              onChange={(e) => {
                setTitle(e.target.value);
                if (!slugEdited) {
                  setSlug(slugify(e.target.value));
                }
              }}
              placeholder="Course fact sheet"
              required
              value={title}
            />
          )}
        </Field>
        <Field label="Page" required>
          {(props) => (
            <Select
              {...props}
              onChange={(e) => setPage(e.target.value as SiteDocumentPage)}
              value={page}
            >
              {SITE_DOCUMENT_PAGES.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          hint={`Public link: /docs/${slug || "…"}.pdf. Changing it breaks links already shared.`}
          label="Slug"
          required
        >
          {(props) => (
            <TextInput
              {...props}
              maxLength={80}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder="lifeguarding-course-fact-sheet"
              required
              value={slug}
            />
          )}
        </Field>
        <Field hint={fileHint} label="PDF file" required={!document}>
          {(props) => (
            <TextInput
              {...props}
              accept="application/pdf"
              className="file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:font-medium file:text-slate-700 file:text-xs"
              disabled={busy !== null}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              type="file"
            />
          )}
        </Field>
        <Toggle
          checked={published}
          description="Published documents replace the page's request links."
          label="Published"
          onChange={setPublished}
        />
        <ResultNotice message={message} tone="danger" />
      </form>
    </Modal>
  );
}

function DocumentsTable({
  documents,
  onEdit,
  onDelete,
  onTogglePublished,
}: {
  documents: SiteDocument[];
  onEdit: (document: SiteDocument) => void;
  onDelete: (document: SiteDocument) => void;
  onTogglePublished: (document: SiteDocument) => void;
}) {
  return (
    <Table>
      <THead>
        <tr>
          <TH>Document</TH>
          <TH>Page</TH>
          <TH>Size</TH>
          <TH>Status</TH>
          <TH>Updated</TH>
          <TH className="text-right">
            <span className="sr-only">Actions</span>
          </TH>
        </tr>
      </THead>
      <TBody>
        {documents.map((document) => (
          <TR key={document._id}>
            <TD>
              <div className="flex items-start gap-2">
                <IconFilePdf
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-slate-400"
                />
                <div className="min-w-0">
                  <a
                    className="font-medium text-slate-900 hover:underline"
                    href={siteDocumentHref(document.slug, document.version)}
                    rel="noopener"
                    target="_blank"
                  >
                    {document.title}
                  </a>
                  <div className="truncate text-slate-500 text-xs">
                    /docs/{document.slug}.pdf
                  </div>
                </div>
              </div>
            </TD>
            <TD>{document.pageLabel}</TD>
            <TD className="whitespace-nowrap tabular-nums">
              {formatFileSize(document.size)}
            </TD>
            <TD>
              {document.published ? (
                <Badge tone="success">Published</Badge>
              ) : (
                <Badge tone="neutral">Hidden</Badge>
              )}
            </TD>
            <TD className="whitespace-nowrap">
              {formatDateTime(document.updatedAt)}
            </TD>
            <TD className="text-right">
              <RowMenu label={`More actions for ${document.title}`}>
                <MenuItem icon={IconPencil} onSelect={() => onEdit(document)}>
                  Edit or replace PDF
                </MenuItem>
                <MenuItem
                  icon={document.published ? IconEyeClosed : IconEyeOpen}
                  onSelect={() => onTogglePublished(document)}
                >
                  {document.published ? "Unpublish" : "Publish"}
                </MenuItem>
                <MenuItem
                  danger
                  icon={IconTrashCan}
                  onSelect={() => onDelete(document)}
                >
                  Delete
                </MenuItem>
              </RowMenu>
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** Public PDFs linked from class pages: fact sheets, manuals, workbooks. */
export function SiteDocumentsAdmin() {
  const documents = useQuery(api.siteDocuments.list);
  const save = useMutation(api.siteDocuments.save);
  const remove = useMutation(api.siteDocuments.remove);
  const [editor, setEditor] = useState<EditorState>({ open: false });
  const [deleting, setDeleting] = useState<SiteDocument | null>(null);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<"success" | "danger">("success");

  const report = (text: string, nextTone: "success" | "danger") => {
    setTone(nextTone);
    setMessage(text);
  };

  const togglePublished = async (document: SiteDocument) => {
    try {
      await save({
        id: document._id,
        slug: document.slug,
        title: document.title,
        page: document.page,
        published: !document.published,
      });
      refreshPages();
      report(
        document.published
          ? `Unpublished ${document.title}.`
          : `Published ${document.title}.`,
        "success"
      );
    } catch (error) {
      report(errorText(error), "danger");
    }
  };

  let list: React.ReactNode;
  if (documents === undefined) {
    list = <Skeleton className="h-40" />;
  } else if (documents.length === 0) {
    list = (
      <EmptyState
        description="Upload a fact sheet or manual to show it on a class page."
        icon={<IconFilePdf aria-hidden="true" className="h-6 w-6" />}
        title="No site documents yet"
      />
    );
  } else {
    list = (
      <DocumentsTable
        documents={documents}
        onDelete={setDeleting}
        onEdit={(document) => setEditor({ open: true, document })}
        onTogglePublished={togglePublished}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            onClick={() => setEditor({ open: true })}
            size="sm"
            type="button"
          >
            Upload document
          </Button>
        }
        description="Public PDFs linked from class pages. Replacing a file keeps its link."
        title="Site documents"
      />
      <ResultNotice message={message} tone={tone} />
      <Card>
        <CardContent className="p-0">{list}</CardContent>
      </Card>
      {editor.open ? (
        <DocumentEditor
          document={editor.document}
          key={editor.document?._id ?? "new"}
          onClose={() => setEditor({ open: false })}
          onSaved={(text) => {
            setEditor({ open: false });
            report(text, "success");
          }}
        />
      ) : null}
      <ConfirmDialog
        confirmLabel="Delete document"
        danger
        description="The PDF is removed from storage and its link stops working."
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) {
            return;
          }
          try {
            await remove({ id: deleting._id });
            refreshPages();
            report(`Deleted ${deleting.title}.`, "success");
          } catch (error) {
            report(errorText(error), "danger");
          }
          setDeleting(null);
        }}
        open={deleting !== null}
        title={`Delete ${deleting?.title ?? "this document"}?`}
      />
    </div>
  );
}
