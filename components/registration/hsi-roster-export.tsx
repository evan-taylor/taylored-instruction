"use client";

import { IconArrowInbox } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/dialog";
import { Field, Select, TextInput } from "@/components/ui/field";
import { ResultNotice } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  type AgencyAttendee,
  collectAgencyAttendees,
} from "@/shared/registration/agency-roster";
import { parsePlace } from "@/shared/registration/catalog";
import {
  defaultHsiClassType,
  fillHsiTemplate,
  type HsiTemplate,
  hsiClassDate,
  readHsiTemplate,
} from "@/shared/registration/hsi-roster";
import { errorText } from "./errors";
import { formatDateTime, pluralize } from "./format";

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const NAME_COLUMNS = [
  { key: "lastName", label: "Last name", type: "text" },
  { key: "firstName", label: "First name", type: "text" },
  { key: "email", label: "Email", type: "email" },
] as const;

type Loaded = { bytes: Uint8Array; template: HsiTemplate };

async function fileBytes(file: Blob) {
  return new Uint8Array(await file.arrayBuffer());
}

function download(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(
    new Blob([bytes.slice().buffer], { type: XLSX_TYPE })
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Fills HSI's Student Upload Form with a session's active attendees. */
export function HsiRosterExport({
  session,
}: {
  session: Doc<"registrationSessions">;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
        variant="secondary"
      >
        <IconArrowInbox aria-hidden="true" className="h-4 w-4" />
        Export for HSI
      </Button>
      {open ? (
        <HsiExportDialog onClose={() => setOpen(false)} session={session} />
      ) : null}
    </>
  );
}

function TemplateUpload({
  replacing,
  onSaved,
}: {
  replacing: boolean;
  onSaved: () => void;
}) {
  const uploadUrl = useMutation(api.registrationOperations.uploadUrl);
  const saveTemplate = useMutation(
    api.registrationRosterTemplates.saveHsiTemplate
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function upload(file: File) {
    setBusy(true);
    setMessage("");
    try {
      readHsiTemplate(await fileBytes(file));
      const response = await fetch(await uploadUrl({}), {
        method: "POST",
        headers: { "Content-Type": file.type || XLSX_TYPE },
        body: file,
      });
      if (!response.ok) {
        throw new Error("The upload didn’t finish. Try again.");
      }
      const { storageId } = (await response.json()) as {
        storageId: Id<"_storage">;
      };
      await saveTemplate({ storageId, fileName: file.name });
      onSaved();
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Field
        hint={
          replacing
            ? "Replaces the saved form for every HSI export."
            : "Download the Student Upload Form from HSI and upload it once. Every HSI export fills in a copy of it."
        }
        label={
          replacing ? "Replace HSI’s form" : "HSI’s Student Upload Form (.xlsx)"
        }
      >
        {(props) => (
          <TextInput
            {...props}
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:font-medium file:text-slate-700 file:text-xs"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) {
                upload(file);
              }
            }}
            type="file"
          />
        )}
      </Field>
      {busy ? <p role="status">Checking and saving the form…</p> : null}
      <ResultNotice message={message} tone="danger" />
    </div>
  );
}

function MissingTemplate({
  canUpload,
  onSaved,
}: {
  canUpload: boolean;
  onSaved: () => void;
}) {
  return canUpload ? (
    <TemplateUpload onSaved={onSaved} replacing={false} />
  ) : (
    <p className="text-slate-700 text-sm">
      HSI’s Student Upload Form hasn’t been uploaded yet. Ask an administrator
      to upload it from this dialog, then try again.
    </p>
  );
}

function TemplateFooter({
  canUpload,
  fileName,
  uploadedAt,
  replacing,
  onReplacing,
}: {
  canUpload: boolean;
  fileName: string;
  uploadedAt: number;
  replacing: boolean;
  onReplacing: (replacing: boolean) => void;
}) {
  return (
    <div className="border-slate-100 border-t pt-4 text-slate-500 text-sm">
      {replacing && canUpload ? (
        <TemplateUpload onSaved={() => onReplacing(false)} replacing />
      ) : (
        <p>
          Using {fileName}, uploaded {formatDateTime(uploadedAt)}.
          {canUpload ? (
            <>
              {" "}
              <button
                className="font-medium text-primary underline-offset-2 hover:underline"
                onClick={() => onReplacing(true)}
                type="button"
              >
                Replace
              </button>
            </>
          ) : null}
        </p>
      )}
    </div>
  );
}

function HsiExportDialog({
  session,
  onClose,
}: {
  session: Doc<"registrationSessions">;
  onClose: () => void;
}) {
  const convex = useConvex();
  const sessionId = session._id;
  const data = useQuery(api.registrationRosterTemplates.hsiExport, {
    sessionId,
  });
  const [loaded, setLoaded] = useState<{ url: string; value: Loaded }>();
  const [attendees, setAttendees] = useState<AgencyAttendee[]>();
  const [classType, setClassType] = useState<string>();
  const [classDate, setClassDate] = useState(
    hsiClassDate(session.firstStart, session.timeZone)
  );
  const [siteName, setSiteName] = useState("");
  const [instructor, setInstructor] = useState<string>();
  const [location, setLocation] = useState(
    parsePlace(session.meetings.at(0)?.location ?? "").name
  );
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [succeeded, setSucceeded] = useState(false);
  const template = data?.template;
  const templateUrl = template?.url;
  const ready = template && loaded?.url === template.url ? loaded.value : null;

  useEffect(() => {
    if (!templateUrl) {
      return;
    }
    let active = true;
    setBusy(true);
    setMessage("");
    Promise.all([
      fetch(templateUrl).then(async (response) => {
        if (!response.ok) {
          throw new Error("Couldn’t load HSI’s form. Try again.");
        }
        const bytes = await fileBytes(await response.blob());
        return { bytes, template: readHsiTemplate(bytes) };
      }),
      collectAgencyAttendees((cursor) =>
        convex.query(api.registrationOperations.roster, {
          sessionId,
          paginationOpts: { numItems: 100, cursor },
        })
      ),
    ])
      .then(([value, students]) => {
        if (!active) {
          return;
        }
        setLoaded({ url: templateUrl, value });
        setAttendees((current) => current ?? students);
        setClassType(
          (current) => current ?? defaultHsiClassType(value.template.classTypes)
        );
      })
      .catch((error: unknown) => {
        if (active) {
          setMessage(errorText(error));
        }
      })
      .finally(() => {
        if (active) {
          setBusy(false);
        }
      });
    return () => {
      active = false;
    };
  }, [convex, sessionId, templateUrl]);

  const instructorValue = instructor ?? data?.instructors.join(", ") ?? "";

  function submit() {
    if (!(ready && attendees)) {
      return;
    }
    setMessage("");
    setSucceeded(false);
    try {
      const bytes = fillHsiTemplate(ready.bytes, attendees, {
        classType: classType ?? "",
        classDate: classDate.trim(),
        siteName,
        instructor: instructorValue,
        location,
      });
      download(bytes, `hsi-roster-${session.code}.xlsx`);
      setSucceeded(true);
      setMessage(
        `Exported ${pluralize(attendees.length, "student")}. Upload it in HSI’s Build Class Roster step, then paste each student’s link on the roster.`
      );
    } catch (error) {
      setMessage(errorText(error));
    }
  }

  return (
    <Modal
      description="Fills HSI’s Student Upload Form with every active attendee, ready for HSI’s roster upload. Held, cancelled, and transferred seats are left out."
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Close
          </Button>
          <Button
            disabled={!(ready && attendees?.length) || busy}
            form="hsi-export"
            size="sm"
            type="submit"
          >
            Download HSI form
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="xl"
      title="Export for HSI"
    >
      <div className="space-y-5">
        {data === undefined || (template && !ready && busy) ? (
          <p role="status">Preparing export…</p>
        ) : null}
        {data && !template ? (
          <MissingTemplate
            canUpload={data.canUpload}
            onSaved={() => setReplacing(false)}
          />
        ) : null}
        {ready && attendees ? (
          <form
            className="space-y-5"
            id="hsi-export"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                hint="From the dropdown in HSI’s form."
                label="Class type"
                required
              >
                {(props) => (
                  <Select
                    {...props}
                    onChange={(event) => setClassType(event.target.value)}
                    required
                    value={classType ?? ""}
                  >
                    <option value="">Choose a class type</option>
                    {ready.template.classTypes.map((option) => (
                      <option key={option} value={option}>
                        {option.trim()}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                hint="mm/dd/yyyy, the skills session date."
                label="Class date"
              >
                {(props) => (
                  <TextInput
                    {...props}
                    inputMode="numeric"
                    onChange={(event) => setClassDate(event.target.value)}
                    placeholder="mm/dd/yyyy"
                    value={classDate}
                  />
                )}
              </Field>
              <Field label="Instructor">
                {(props) => (
                  <TextInput
                    {...props}
                    onChange={(event) => setInstructor(event.target.value)}
                    value={instructorValue}
                  />
                )}
              </Field>
              <Field label="Location">
                {(props) => (
                  <TextInput
                    {...props}
                    onChange={(event) => setLocation(event.target.value)}
                    value={location}
                  />
                )}
              </Field>
              <Field
                hint="Leave blank unless it must match a site in your HSI account."
                label="Site name"
              >
                {(props) => (
                  <TextInput
                    {...props}
                    onChange={(event) => setSiteName(event.target.value)}
                    value={siteName}
                  />
                )}
              </Field>
            </div>
            <p className="text-slate-600 text-sm">
              Department and Acct code stay blank. Check names before exporting,
              especially compound surnames; changes here apply only to this
              download.
            </p>
            {attendees.length ? (
              <Table>
                <THead>
                  <TR>
                    {NAME_COLUMNS.map((column) => (
                      <TH key={column.key}>{column.label}</TH>
                    ))}
                  </TR>
                </THead>
                <TBody>
                  {attendees.map((attendee, index) => (
                    <TR key={attendee.id}>
                      {NAME_COLUMNS.map((column) => (
                        <TD key={column.key}>
                          <TextInput
                            aria-label={`${column.label} for student ${index + 1}`}
                            className="min-w-40"
                            onChange={(event) =>
                              setAttendees((current) =>
                                current?.map((row) =>
                                  row.id === attendee.id
                                    ? {
                                        ...row,
                                        [column.key]: event.target.value,
                                      }
                                    : row
                                )
                              )
                            }
                            required
                            type={column.type}
                            value={attendee[column.key]}
                          />
                        </TD>
                      ))}
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <p>No active attendees to export.</p>
            )}
          </form>
        ) : null}
        <ResultNotice
          message={message}
          tone={succeeded ? "success" : "danger"}
        />
        {template ? (
          <TemplateFooter
            canUpload={data?.canUpload ?? false}
            fileName={template.fileName}
            onReplacing={setReplacing}
            replacing={replacing}
            uploadedAt={template.uploadedAt}
          />
        ) : null}
      </div>
    </Modal>
  );
}
