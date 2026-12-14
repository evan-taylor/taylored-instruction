"use client";
import { IconSquareArrowTopRight } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation, useQuery } from "convex/react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/badge";
import { Modal } from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/field";
import { ResultNotice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "./errors";
import { formatDateTime, pluralize } from "./format";

export type OnlineAccess = {
  entitlementId: Id<"registrationEntitlements">;
  provider: string;
  title: string;
  state: "pending" | "ready";
  url?: string;
  notifiedAt?: number;
};

const HTTPS = /^https:\/\//iu;

/**
 * "Online access: pending" until staff paste the student's link, then "sent"
 * once it's emailed or "link saved" when staff chose not to email it.
 */
export function OnlineAccessBadge({
  access,
  label = "Online access",
}: {
  access: OnlineAccess;
  label?: string;
}) {
  if (access.state === "pending") {
    return <Badge tone="warning">{label}: pending</Badge>;
  }
  return access.notifiedAt ? (
    <Badge tone="success">{label}: sent</Badge>
  ) : (
    <Badge tone="info">{label}: link saved</Badge>
  );
}

/** The badge and the button that opens the paste dialog, for one roster row. */
export function OnlineAccessCell({
  access,
  name,
  email,
  showTitle = false,
}: {
  access: OnlineAccess;
  name: string;
  email: string;
  /** Names the material when a student has more than one link to paste. */
  showTitle?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = showTitle ? access.title : "Online access";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      <OnlineAccessBadge access={access} label={label} />
      <Button
        aria-label={`${access.state === "ready" ? "Edit" : "Add"} ${showTitle ? access.title : "online access"} link for ${name}`}
        onClick={() => setOpen(true)}
        size="xs"
        type="button"
        variant={access.state === "ready" ? "ghost" : "secondary"}
      >
        {access.state === "ready" ? "Edit link" : "Add link"}
      </Button>
      {open ? (
        <OnlineAccessDialog
          access={access}
          email={email}
          name={name}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

function saveLabel(busy: boolean, notify: boolean, unchanged: boolean) {
  if (busy) {
    return "Saving…";
  }
  if (unchanged) {
    return "Re-send email";
  }
  return notify ? "Save and email" : "Save without emailing";
}

function OnlineAccessDialog({
  access,
  name,
  email,
  onClose,
}: {
  access: OnlineAccess;
  name: string;
  email: string;
  onClose: () => void;
}) {
  const save = useMutation(api.registrationOnlineAccess.setOnlineAccess);
  const formId = useId();
  const [url, setUrl] = useState(access.url ?? "");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const editing = access.state === "ready";
  const trimmed = url.trim();
  const unchanged = editing && trimmed === access.url;
  const invalid = trimmed !== "" && !HTTPS.test(trimmed);

  async function submit() {
    setBusy(true);
    setMessage("");
    try {
      await save({ entitlementId: access.entitlementId, url: trimmed, notify });
      onClose();
    } catch (error) {
      setMessage(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      description={
        editing
          ? `Change or re-send ${name}’s ${access.provider} link.`
          : `Paste the link ${access.provider} gave you for ${name} after you added them to the class.`
      }
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={busy || !trimmed || invalid || (unchanged && !notify)}
            form={formId}
            size="sm"
            type="submit"
          >
            {saveLabel(busy, notify, unchanged)}
          </Button>
        </>
      }
      onClose={onClose}
      open
      size="lg"
      title={`${access.provider} online access`}
    >
      <form
        className="space-y-4"
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field
          error={invalid ? "The link must start with https://" : undefined}
          hint={`Shown in ${name}’s portal as soon as you save.`}
          label="Student’s online course link"
          required
        >
          {(props) => (
            <TextInput
              {...props}
              autoComplete="off"
              inputMode="url"
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://"
              required
              spellCheck={false}
              type="url"
              value={url}
            />
          )}
        </Field>
        {editing && access.url ? (
          <p className="break-all text-slate-600 text-sm">
            Current link:{" "}
            <a
              className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
              href={access.url}
              rel="noopener noreferrer"
              target="_blank"
            >
              {access.url}
              <IconSquareArrowTopRight
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
              />
            </a>
            {access.notifiedAt
              ? `. Last emailed ${formatDateTime(access.notifiedAt)}.`
              : ". Not emailed yet."}
          </p>
        ) : null}
        <label className="flex items-start gap-2 text-slate-700 text-sm">
          <input
            checked={notify}
            className="mt-0.5 h-4 w-4 rounded-sm border-slate-300 accent-primary"
            onChange={(event) => setNotify(event.target.checked)}
            type="checkbox"
          />
          <span>
            {editing
              ? `Email ${email} the link again`
              : `Email ${email} that their online course is ready`}
          </span>
        </label>
        <ResultNotice message={message} tone="danger" />
      </form>
    </Modal>
  );
}

/** Who still needs a link, for the whole session rather than the loaded page. */
export function OnlineAccessSummary({
  sessionId,
  pendingOnly,
  onPendingOnlyChange,
}: {
  sessionId: Id<"registrationSessions">;
  pendingOnly: boolean;
  onPendingOnlyChange: (pendingOnly: boolean) => void;
}) {
  const summary = useQuery(api.registrationOnlineAccess.sessionOnlineAccess, {
    session: sessionId,
  });
  if (!summary?.attendees.length) {
    return null;
  }
  const provider = summary.attendees.at(0)?.provider ?? "Online";
  const emailed = summary.attendees.filter(
    (row) => row.state === "ready" && row.notifiedAt
  ).length;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-white px-5 py-3 text-sm">
      <p className="font-medium text-slate-900">{provider} online access</p>
      {summary.pending ? (
        <Badge tone="warning">{summary.pending} pending</Badge>
      ) : (
        <Badge tone="success">Everyone has a link</Badge>
      )}
      <span className="text-slate-500">
        {pluralize(summary.ready, "link")} saved, {emailed} emailed
      </span>
      <label className="ml-auto flex items-center gap-2 text-slate-700">
        <input
          checked={pendingOnly}
          className="accent-primary"
          onChange={(event) => onPendingOnlyChange(event.target.checked)}
          type="checkbox"
        />
        Pending online access only
      </label>
    </div>
  );
}

/** A badge for the session header while any student is waiting for a link. */
export function OnlineAccessPendingBadge({
  sessionId,
}: {
  sessionId: Id<"registrationSessions">;
}) {
  const summary = useQuery(api.registrationOnlineAccess.sessionOnlineAccess, {
    session: sessionId,
  });
  if (!summary?.pending) {
    return null;
  }
  return <Badge tone="warning">{summary.pending} online access pending</Badge>;
}
