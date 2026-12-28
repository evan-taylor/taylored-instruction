"use client";
import type * as React from "react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field, TextArea } from "@/components/ui/field";
import { ResultNotice } from "@/components/ui/page-header";
import { cn } from "@/lib/utils";
import { errorText } from "./errors";

/**
 * Confirmation that collects the audit reason every admin mutation requires.
 * Runs `onConfirm`, surfaces failures inline, and closes on success.
 */
export function ReasonDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel,
  danger = false,
  presets = [],
  children,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** Common reasons offered as one-tap chips; the text stays editable. */
  presets?: string[];
  children?: React.ReactNode;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (open) {
      setReason("");
      setMissing(false);
      setFailure("");
    }
  }, [open]);
  const confirm = async () => {
    if (!reason.trim()) {
      setMissing(true);
      return;
    }
    setBusy(true);
    setFailure("");
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      busy={busy}
      cancelLabel={cancelLabel}
      confirmLabel={confirmLabel}
      danger={danger}
      description={description}
      onClose={onClose}
      onConfirm={confirm}
      open={open}
      title={title}
    >
      <div className="space-y-4">
        {children}
        <Field
          error={
            missing ? "A reason is required for the audit log." : undefined
          }
          hint="Recorded in the audit log with your name and the time."
          label="Reason"
          required
        >
          {(props) => (
            <div className="space-y-2">
              {presets.length ? (
                <div className="flex flex-wrap gap-2">
                  {presets.map((preset) => {
                    const active = reason === preset;
                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          "min-h-9 rounded-full border px-3 py-1.5 font-medium text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30",
                          active
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                        )}
                        key={preset}
                        onClick={() => {
                          setReason(preset);
                          setMissing(false);
                        }}
                        type="button"
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <TextArea
                {...props}
                onChange={(e) => {
                  setReason(e.target.value);
                  setMissing(false);
                }}
                placeholder={presets.length ? "Or write your own…" : undefined}
                rows={presets.length ? 2 : 3}
                value={reason}
              />
            </div>
          )}
        </Field>
        <ResultNotice message={failure} />
      </div>
    </ConfirmDialog>
  );
}
