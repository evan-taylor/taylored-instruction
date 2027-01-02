"use client";
import { IconChecklist } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation } from "convex/react";
import { useSearchParams } from "next/navigation";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useMaterials } from "@/components/registration/catalog";
import { errorText } from "@/components/registration/errors";
import { pluralize } from "@/components/registration/format";
import { InventoryManager } from "@/components/registration/inventory";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Modal } from "@/components/ui/dialog";
import {
  Field,
  Select,
  TextArea,
  TextInput,
  Toggle,
} from "@/components/ui/field";
import { MenuItem, RowMenu } from "@/components/ui/menu";
import {
  EmptyState,
  Notice,
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { Meter } from "@/components/ui/stat";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { TaxCodeSelect } from "@/components/ui/tax-code-select";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { formatMoney, inventoryPreview } from "@/shared/registration/domain";

type Material = Doc<"registrationMaterials">;
type Kind = Material["kind"];
type Filters = {
  search: string;
  kind: Kind | "";
  status: "active" | "archived" | "all";
};
type EditorState = { open: boolean; material?: Material };

const DEFAULT_FILTERS: Filters = { search: "", kind: "", status: "active" };

const LOW_STOCK = 5;
const KIND_LABELS: Record<Kind, string> = {
  physical: "Physical item",
  pdf: "PDF",
  link: "Shared link",
  keycode: "Keycode inventory",
};
const KIND_TONES = {
  physical: "neutral",
  pdf: "info",
  link: "neutral",
  keycode: "primary",
} as const;

function matchesSearchAndKind(material: Material, filters: Filters) {
  const needle = filters.search.trim().toLowerCase();
  return (
    (filters.kind === "" || material.kind === filters.kind) &&
    `${material.title} ${material.sku ?? ""}`.toLowerCase().includes(needle)
  );
}

function materialKindLabel(material: Material) {
  if (material.manualProvider) {
    return `${material.manualProvider} links pasted by hand`;
  }
  return material.perSession
    ? "Per-session keycodes"
    : KIND_LABELS[material.kind];
}

function KindBadge({ material }: { material: Material }) {
  return (
    <Badge tone={KIND_TONES[material.kind]}>
      {materialKindLabel(material)}
    </Badge>
  );
}

function StockCell({ material }: { material: Material }) {
  if (material.kind !== "keycode") {
    return <span className="text-slate-400">—</span>;
  }
  if (material.manualProvider) {
    return (
      <div className="text-slate-700 text-xs">
        Pasted per student on each roster
      </div>
    );
  }
  if (material.perSession) {
    return (
      <div className="space-y-0.5 text-xs">
        <div className="text-slate-700">Loaded on each session</div>
        <div className="text-slate-500 tabular-nums">
          {material.availableCount ?? 0} unused across sessions
        </div>
      </div>
    );
  }
  const available = material.availableCount ?? 0;
  const assigned = material.assignedCount ?? 0;
  const total = available + assigned;
  return (
    <div className="space-y-1.5">
      <Meter
        label={`${assigned} of ${total} codes assigned, ${available} available`}
        max={total}
        value={assigned}
      />
      <div className="flex flex-wrap items-center gap-1.5 text-slate-600 text-xs">
        <span className="tabular-nums">
          {available} available · {assigned} assigned
          {material.retiredCount ? ` · ${material.retiredCount} retired` : ""}
        </span>
        {available <= LOW_STOCK ? (
          <Badge tone="warning">Low stock</Badge>
        ) : null}
      </div>
    </div>
  );
}

function MaterialRow({
  material,
  onEdit,
  onRestock,
  onInventory,
  inventoryOpen,
}: {
  material: Material;
  onEdit: () => void;
  onRestock: () => void;
  onInventory: () => void;
  inventoryOpen: boolean;
}) {
  const keycode = material.kind === "keycode";
  return (
    <TR>
      <TD>
        <div className="font-medium text-slate-900">{material.title}</div>
        {material.sku ? (
          <div className="text-slate-500 text-xs">{material.sku}</div>
        ) : null}
        {material.defaultPrice === undefined ? null : (
          <div className="text-slate-500 text-xs">
            Catalog price {formatMoney(material.defaultPrice)}
          </div>
        )}
        <div className="text-slate-500 text-xs">
          {material.taxCode
            ? `Tax code ${material.taxCode}`
            : "Account default tax code"}
        </div>
        {material.kind === "link" && material.url ? (
          <div
            className="max-w-xs truncate text-slate-500 text-xs"
            title={material.url}
          >
            {material.url}
          </div>
        ) : null}
      </TD>
      <TD>
        <KindBadge material={material} />
      </TD>
      <TD>
        <StockCell material={material} />
      </TD>
      <TD>
        {material.archived ? (
          <Badge tone="neutral">Archived</Badge>
        ) : (
          <Badge tone="success">Active</Badge>
        )}
      </TD>
      <TD className="text-right">
        <div className="flex items-center justify-end gap-1">
          {keycode && !(material.perSession || material.manualProvider) ? (
            <Button
              aria-label={`Add codes to ${material.title}`}
              onClick={onRestock}
              size="xs"
              type="button"
              variant="secondary"
            >
              Add codes
            </Button>
          ) : null}
          <Button
            aria-label={`Edit ${material.title}`}
            onClick={onEdit}
            size="xs"
            type="button"
            variant="ghost"
          >
            Edit
          </Button>
          {keycode ? (
            <RowMenu label={`More actions for ${material.title}`}>
              <MenuItem icon={IconChecklist} onSelect={onInventory}>
                {inventoryOpen ? "Hide code inventory" : "View code inventory"}
              </MenuItem>
            </RowMenu>
          ) : (
            <span aria-hidden="true" className="w-8" />
          )}
        </div>
      </TD>
    </TR>
  );
}

function MaterialFilters({
  filters,
  onChange,
  statusRef,
}: {
  filters: Filters;
  onChange: (filters: Filters) => void;
  statusRef: RefObject<HTMLSelectElement | null>;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 border-slate-100 border-b p-4 sm:grid-cols-3">
      <Field
        className="col-span-2 sm:col-span-1"
        label={<span className="sr-only">Search materials</span>}
      >
        {(props) => (
          <TextInput
            {...props}
            onChange={(e) => onChange({ ...filters, search: e.target.value })}
            placeholder="Search name or SKU"
            type="search"
            value={filters.search}
          />
        )}
      </Field>
      <Field label={<span className="sr-only">Kind</span>}>
        {(props) => (
          <Select
            {...props}
            onChange={(e) =>
              onChange({ ...filters, kind: e.target.value as Filters["kind"] })
            }
            value={filters.kind}
          >
            <option value="">All kinds</option>
            <option value="physical">Physical items</option>
            <option value="pdf">PDFs</option>
            <option value="link">Shared links</option>
            <option value="keycode">Keycodes</option>
          </Select>
        )}
      </Field>
      <Field label={<span className="sr-only">Status</span>}>
        {(props) => (
          <Select
            {...props}
            onChange={(e) =>
              onChange({
                ...filters,
                status: e.target.value as Filters["status"],
              })
            }
            ref={statusRef}
            value={filters.status}
          >
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="all">All statuses</option>
          </Select>
        )}
      </Field>
    </div>
  );
}

function MaterialsCard({
  materials,
  onNew,
  ...table
}: {
  materials: Material[] | undefined;
  onNew: () => void;
  onEdit: (m: Material) => void;
  onRestock: (m: Material) => void;
  onInventory: (m: Material) => void;
  inventoryId: Id<"registrationMaterials"> | undefined;
}) {
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const statusRef = useRef<HTMLSelectElement>(null);
  if (materials?.length === 0) {
    return (
      <Card>
        <CardContent className="p-5">
          <EmptyState
            action={
              <Button onClick={onNew} size="sm" type="button">
                New material
              </Button>
            }
            description="Attach materials to course templates. Digital access is delivered after payment; staff records physical handoffs."
            title="No materials yet"
          />
        </CardContent>
      </Card>
    );
  }
  const matches = (materials ?? []).filter((m) =>
    matchesSearchAndKind(m, filters)
  );
  const visible = matches.filter(
    (m) =>
      filters.status === "all" || m.archived === (filters.status === "archived")
  );
  const hiddenArchived =
    filters.status === "active" ? matches.length - visible.length : 0;
  const filtered =
    filters.search.trim() !== "" ||
    filters.kind !== "" ||
    filters.status !== "active";
  const applyFilters = (next: Filters) => {
    setFilters(next);
    statusRef.current?.focus();
  };
  const empty = materials !== undefined && visible.length === 0;
  const actions = (
    <div className="flex flex-wrap gap-2">
      {hiddenArchived ? (
        <Button
          onClick={() => applyFilters({ ...filters, status: "all" })}
          size="xs"
          type="button"
          variant="secondary"
        >
          Show archived
        </Button>
      ) : null}
      {filtered ? (
        <Button
          onClick={() => applyFilters(DEFAULT_FILTERS)}
          size="xs"
          type="button"
          variant="secondary"
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
  return (
    <Card>
      <MaterialFilters
        filters={filters}
        onChange={setFilters}
        statusRef={statusRef}
      />
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-slate-100 border-b px-4 py-2 text-slate-600 text-sm">
        <p role="status">
          {materials
            ? `${pluralize(visible.length, "material")}${hiddenArchived ? ` · ${hiddenArchived} archived hidden` : ""}`
            : "Loading materials…"}
        </p>
        {empty ? null : actions}
      </div>
      <CardContent className="p-0">
        {empty ? (
          <div className="p-5">
            <EmptyState
              action={actions}
              description={
                hiddenArchived
                  ? "Only archived materials match."
                  : "Try a different name, kind, or status."
              }
              title={filtered ? "No matching materials" : "No active materials"}
            />
          </div>
        ) : (
          <MaterialsTable
            {...table}
            materials={materials ? visible : undefined}
          />
        )}
      </CardContent>
    </Card>
  );
}

function MaterialsTable({
  materials,
  onEdit,
  onRestock,
  onInventory,
  inventoryId,
}: {
  materials: Material[] | undefined;
  onEdit: (m: Material) => void;
  onRestock: (m: Material) => void;
  onInventory: (m: Material) => void;
  inventoryId: Id<"registrationMaterials"> | undefined;
}) {
  if (materials === undefined) {
    return (
      <div className="space-y-2 p-4">
        {["a", "b", "c", "d"].map((k) => (
          <Skeleton className="h-10 w-full" key={k} />
        ))}
      </div>
    );
  }
  return (
    <Table wrapperClassName="relative rounded-none border-0">
      <THead>
        <TR>
          <TH>Material</TH>
          <TH>Kind</TH>
          <TH>Stock</TH>
          <TH>Status</TH>
          <TH className="text-right">
            <span className="sr-only">Actions</span>
          </TH>
        </TR>
      </THead>
      <TBody>
        {materials.map((m) => (
          <MaterialRow
            inventoryOpen={inventoryId === m._id}
            key={m._id}
            material={m}
            onEdit={() => onEdit(m)}
            onInventory={() => onInventory(m)}
            onRestock={() => onRestock(m)}
          />
        ))}
      </TBody>
    </Table>
  );
}

function PdfUpload({
  fileName,
  uploading,
  storageId,
  onFile,
}: {
  fileName: string;
  uploading: boolean;
  storageId: Id<"_storage"> | undefined;
  onFile: (file: File) => void;
}) {
  let hint =
    "Saving creates a new version. Students who already received an earlier version keep it.";
  if (uploading) {
    hint = "Uploading…";
  } else if (fileName) {
    hint = `Ready to save: ${fileName}`;
  } else if (storageId) {
    hint = "The current PDF is kept unless you choose a new file.";
  }
  return (
    <Field hint={hint} label="PDF file" required={!storageId}>
      {(props) => (
        <TextInput
          {...props}
          accept="application/pdf"
          className="file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:font-medium file:text-slate-700 file:text-xs"
          disabled={uploading}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onFile(file);
            }
          }}
          type="file"
        />
      )}
    </Field>
  );
}

type KeycodeMode = "pool" | "session" | "manual";

function keycodeNotice(mode: KeycodeMode) {
  if (mode === "manual") {
    return "After saving, attach this material to a course template. Each paid student shows as pending on the session roster until you paste their link there; saving it emails them.";
  }
  return mode === "session"
    ? "After saving, attach this material to a course template, then load each session's links from that session's Keycodes tab. Paid students in the session are fulfilled oldest-first as links arrive."
    : "After saving, use Restock to paste unique links. Paid students are fulfilled oldest-first as stock arrives.";
}

function KeycodeOptions({
  mode,
  provider,
  locked,
  onModeChange,
  onProviderChange,
}: {
  mode: KeycodeMode;
  provider: string;
  locked: boolean;
  onModeChange: (mode: KeycodeMode) => void;
  onProviderChange: (provider: string) => void;
}) {
  const fixed =
    "Fixed once the material exists. Create a new material to change it.";
  return (
    <>
      <Toggle
        checked={mode === "session"}
        description={
          locked
            ? fixed
            : "Use when an agency issues a set of links for each class. Each session gets its own bank, and students only receive a link from their session."
        }
        disabled={locked}
        label="Separate links for each session"
        onChange={(checked) => onModeChange(checked ? "session" : "pool")}
      />
      <Toggle
        checked={mode === "manual"}
        description={
          locked
            ? fixed
            : "Use when the agency gives you each student's link after you enroll them on its site. Staff paste every link on the session roster."
        }
        disabled={locked}
        label="Paste each student's link by hand"
        onChange={(checked) => onModeChange(checked ? "manual" : "pool")}
      />
      {mode === "manual" ? (
        <Field
          hint="Shown to students: “We’ll email you a link to the online course once you’re enrolled with HSI.”"
          label="Agency name"
          required
        >
          {(props) => (
            <TextInput
              {...props}
              maxLength={40}
              onChange={(e) => onProviderChange(e.target.value)}
              placeholder="HSI"
              required
              value={provider}
            />
          )}
        </Field>
      ) : null}
      <Notice tone="info">{keycodeNotice(mode)}</Notice>
    </>
  );
}

function initialKeycodeMode(material: Material | undefined): KeycodeMode {
  if (material?.manualProvider) {
    return "manual";
  }
  return material?.perSession ? "session" : "pool";
}

function MaterialEditor({
  material,
  onClose,
}: {
  material: Material | undefined;
  onClose: () => void;
}) {
  const save = useMutation(api.registrationOperations.saveMaterial);
  const upload = useMutation(api.registrationOperations.uploadUrl);
  const [title, setTitle] = useState(material?.title ?? "");
  const [kind, setKind] = useState<Kind>(material?.kind ?? "link");
  const [summary, setSummary] = useState(material?.summary ?? "");
  const [instructions, setInstructions] = useState(
    material?.instructions ?? ""
  );
  const [url, setUrl] = useState(material?.url ?? "");
  const [storageId, setStorageId] = useState(material?.storageId);
  const [fileName, setFileName] = useState("");
  const [archived, setArchived] = useState(material?.archived ?? false);
  const [taxCode, setTaxCode] = useState(material?.taxCode ?? "");
  const [keycodeMode, setKeycodeMode] = useState(initialKeycodeMode(material));
  const [manualProvider, setManualProvider] = useState(
    material?.manualProvider ?? ""
  );
  const [uploading, setUploading] = useState(false);
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const uploadPdf = async (file: File) => {
    setMessage("");
    setUploading(true);
    try {
      const response = await fetch(await upload({}), {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: file,
      });
      const data = (await response.json()) as { storageId: Id<"_storage"> };
      setStorageId(data.storageId);
      setFileName(file.name);
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setUploading(false);
    }
  };

  const submit = async () => {
    setMessage("");
    setBusy(true);
    try {
      await save({
        id: material?._id,
        title,
        summary,
        instructions,
        kind,
        url: kind === "link" ? url : undefined,
        storageId,
        archived,
        taxCode: taxCode || undefined,
        perSession: kind === "keycode" && keycodeMode === "session",
        manualProvider:
          kind === "keycode" && keycodeMode === "manual"
            ? manualProvider
            : undefined,
      });
      onClose();
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      description={
        material
          ? "Changes create a new version. Versions already delivered to students are preserved."
          : "Materials are reusable: attach one to any number of course templates."
      }
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={busy || uploading}
            form={formId}
            size="sm"
            type="submit"
          >
            {busy ? "Working…" : "Save material"}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={material ? `Edit ${material.title}` : "New material"}
    >
      <form
        className="space-y-5"
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {material?.description ? (
          <p className="whitespace-pre-wrap text-slate-700 text-sm">
            {material.description}
          </p>
        ) : null}
        <Field label="Title" required>
          {(props) => (
            <TextInput
              {...props}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="BLS Provider eBook"
              required
              value={title}
            />
          )}
        </Field>
        <Field
          hint="One or two sentences shown to students on the class page and at checkout, so they know what they are choosing."
          label="Summary"
        >
          {(props) => (
            <TextArea
              {...props}
              className="min-h-16"
              maxLength={240}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Printed manual mailed before class; covers every skill taught in the course."
              value={summary}
            />
          )}
        </Field>
        <Field
          hint={
            material
              ? "Kind is immutable once a material exists."
              : "PDFs are stored and served from your portal; shared links are the same URL for everyone; keycode inventories hand each student a unique link; physical items are handed out by staff and counted on the Inventory page."
          }
          label="Kind"
          required
        >
          {(props) => (
            <Select
              {...props}
              disabled={material !== undefined}
              onChange={(e) => setKind(e.target.value as Kind)}
              value={kind}
            >
              <option value="physical">Physical item</option>
              <option value="link">Shared link</option>
              <option value="pdf">PDF</option>
              <option value="keycode">Unique keycode inventory</option>
            </Select>
          )}
        </Field>
        {kind === "link" ? (
          <Field
            hint="Must start with https://. Every student receives this same link."
            label="HTTPS link"
            required
          >
            {(props) => (
              <TextInput
                {...props}
                onChange={(e) => setUrl(e.target.value)}
                pattern="https://.*"
                placeholder="https://"
                required
                type="url"
                value={url}
              />
            )}
          </Field>
        ) : null}
        {kind === "pdf" ? (
          <PdfUpload
            fileName={fileName}
            onFile={uploadPdf}
            storageId={storageId}
            uploading={uploading}
          />
        ) : null}
        {kind === "keycode" ? (
          <KeycodeOptions
            locked={material !== undefined}
            mode={keycodeMode}
            onModeChange={setKeycodeMode}
            onProviderChange={setManualProvider}
            provider={manualProvider}
          />
        ) : null}
        <Field
          hint="Redemption steps or pickup instructions, shown in the secure portal after payment."
          label="Student instructions"
        >
          {(props) => (
            <TextArea
              {...props}
              onChange={(e) => setInstructions(e.target.value)}
              value={instructions}
            />
          )}
        </Field>
        <TaxCodeSelect
          hint="Applied to this material on checkout and invoices. Digital access codes usually use an electronically supplied services code; printed manuals use tangible goods."
          onChange={setTaxCode}
          value={taxCode}
        />
        <Toggle
          checked={archived}
          description="Archived materials stay attached to existing templates but are hidden from new ones."
          label="Archived"
          onChange={setArchived}
        />
        <ResultNotice message={message} />
      </form>
    </Modal>
  );
}

function CountBadge({
  count,
  label,
  tone,
}: {
  count: number;
  label: string;
  tone: "success" | "warning" | "danger";
}) {
  return (
    <Badge tone={count ? tone : "neutral"}>
      {count} {label}
    </Badge>
  );
}

export function RestockModal({
  material,
  session,
  onClose,
}: {
  material: Pick<Material, "_id" | "title">;
  /** Loads the links into this session's bank (per-session materials). */
  session?: Pick<Doc<"registrationSessions">, "_id" | "title">;
  onClose: () => void;
}) {
  const addStock = useMutation(api.registrationOperations.addStock);
  const [links, setLinks] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<{
    valid: number;
    duplicates: number;
    invalid: number;
  }>();

  let local: { valid: number; duplicates: number; invalid: number } = {
    valid: 0,
    duplicates: 0,
    invalid: 0,
  };
  let localError = "";
  try {
    const parsed = inventoryPreview(links);
    local = {
      valid: parsed.valid.length,
      duplicates: parsed.duplicates.length,
      invalid: parsed.invalid.length,
    };
  } catch (error) {
    localError = errorText(error);
  }

  const run = async (dryRun: boolean) => {
    setMessage("");
    setBusy(true);
    try {
      const result = await addStock({
        materialId: material._id,
        sessionId: session?._id,
        input: links,
        preview: dryRun,
      });
      if (dryRun) {
        setPreview({
          valid: result.valid.length,
          duplicates: result.duplicates.length,
          invalid: result.invalid.length,
        });
      } else {
        setPreview(undefined);
        setLinks("");
        setMessage(
          session
            ? `${pluralize(result.added, "link")} added to ${session.title}. Paid students in this session who are waiting get one oldest-first automatically.`
            : `${pluralize(result.added, "link")} added. Outstanding paid entitlements are fulfilled oldest-first automatically.`
        );
      }
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      description={
        session
          ? "Paste the links issued for this session, one per line. Only students registered for this session receive them. Duplicates already in any inventory are skipped."
          : "Paste unique HTTPS links, one per line. Duplicates already in any inventory are skipped."
      }
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Close
          </Button>
          <Button
            disabled={busy || local.valid === 0 || localError !== ""}
            onClick={() => run(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            Preview against inventory
          </Button>
          <Button
            disabled={busy || local.valid === 0 || localError !== ""}
            onClick={() => run(false)}
            size="sm"
            type="button"
          >
            {busy ? "Working…" : `Import ${pluralize(local.valid, "link")}`}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={
        session
          ? `Load ${material.title} links for ${session.title}`
          : `Restock ${material.title}`
      }
    >
      <div className="space-y-4">
        <Field
          error={localError || undefined}
          hint="Up to 200 links per batch."
          label="One HTTPS link per line"
          required
        >
          {(props) => (
            <TextArea
              {...props}
              className="min-h-48 font-mono text-xs"
              onChange={(e) => {
                setLinks(e.target.value);
                setPreview(undefined);
              }}
              placeholder={
                "https://example.com/code/abc\nhttps://example.com/code/def"
              }
              value={links}
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-slate-500 text-xs">In this paste:</span>
          <CountBadge count={local.valid} label="valid" tone="success" />
          <CountBadge
            count={local.duplicates}
            label="duplicates in paste"
            tone="warning"
          />
          <CountBadge count={local.invalid} label="invalid" tone="danger" />
        </div>
        {preview ? (
          <Notice tone={preview.valid ? "info" : "warning"}>
            <span className="font-medium">Against inventory:</span>{" "}
            {preview.valid} new · {preview.duplicates} duplicates (including
            codes already in inventory) · {preview.invalid} invalid. Importing
            adds only the new links.
          </Notice>
        ) : null}
        <ResultNotice message={message} />
      </div>
    </Modal>
  );
}

export function MaterialAdmin() {
  const params = useSearchParams();
  const materials = useMaterials();
  const [editor, setEditor] = useState<EditorState>({ open: false });
  const [restocking, setRestocking] = useState<Material>();
  const [inventoryId, setInventoryId] = useState<Id<"registrationMaterials">>();

  useEffect(() => {
    if (params.get("new") === "1") {
      setEditor({ open: true });
    }
  }, [params]);

  const inventoryMaterial = materials?.find((m) => m._id === inventoryId);

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            onClick={() => setEditor({ open: true })}
            size="sm"
            type="button"
          >
            New material
          </Button>
        }
        description="PDFs, shared links, and keycode inventories you attach to course templates."
        title="Materials & keycodes"
      />
      <MaterialsCard
        inventoryId={inventoryId}
        materials={materials}
        onEdit={(m) => setEditor({ open: true, material: m })}
        onInventory={(m) =>
          setInventoryId((current) => (current === m._id ? undefined : m._id))
        }
        onNew={() => setEditor({ open: true })}
        onRestock={setRestocking}
      />
      {inventoryMaterial ? (
        <Card id="inventory">
          <CardHeader>
            <div>
              <CardTitle>Inventory · {inventoryMaterial.title}</CardTitle>
              <CardDescription>
                {inventoryMaterial.availableCount ?? 0} available ·{" "}
                {inventoryMaterial.assignedCount ?? 0} assigned ·{" "}
                {inventoryMaterial.retiredCount ?? 0} retired
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              {inventoryMaterial.perSession ? null : (
                <Button
                  onClick={() => setRestocking(inventoryMaterial)}
                  size="xs"
                  type="button"
                  variant="secondary"
                >
                  Restock
                </Button>
              )}
              <Button
                onClick={() => setInventoryId(undefined)}
                size="xs"
                type="button"
                variant="ghost"
              >
                Close
              </Button>
            </div>
          </CardHeader>
          <CardContent className="px-0 pt-4 pb-0">
            {inventoryMaterial.perSession ? (
              <div className="px-5 pb-4">
                <Notice tone="info">
                  These are every session's links together. Load new links and
                  assign them from each session's Keycodes tab, so students only
                  get a link from their own session.
                </Notice>
              </div>
            ) : null}
            <InventoryManager
              key={inventoryMaterial._id}
              materialId={inventoryMaterial._id}
            />
          </CardContent>
        </Card>
      ) : null}
      {editor.open ? (
        <MaterialEditor
          key={editor.material?._id ?? "new"}
          material={editor.material}
          onClose={() => setEditor({ open: false })}
        />
      ) : null}
      {restocking ? (
        <RestockModal
          key={restocking._id}
          material={restocking}
          onClose={() => setRestocking(undefined)}
        />
      ) : null}
    </div>
  );
}
