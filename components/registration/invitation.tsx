"use client";
import { IconTicket } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ResultNotice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import { trackRegistration } from "@/lib/registration-analytics";
import { errorText } from "./errors";

/** Shown when the URL hash carries a waitlist invitation token. */
export function InvitationActions() {
  const decline = useMutation(api.registrationWaitlist.decline);
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [declining, setDeclining] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    setToken(hash.get("invitation") ?? "");
    setDeclining(hash.get("decline") === "1");
  }, []);
  useEffect(() => {
    if (token && declining) {
      panel.current?.scrollIntoView({ block: "center" });
      panel.current?.querySelector("button")?.focus();
    }
  }, [token, declining]);
  if (!token) {
    return null;
  }
  return (
    <aside
      aria-label="Waitlist invitation"
      className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 px-5 py-4"
      ref={panel}
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 rounded-lg bg-white p-2 text-primary shadow-xs">
          <IconTicket aria-hidden="true" className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">
            {declining
              ? "Decline your reserved seat?"
              : "You have a reserved opening"}
          </p>
          <p className="mt-0.5 text-slate-600 text-sm">
            {declining
              ? "Confirm below and we’ll offer the seat to the next person on the waitlist. You can’t undo this."
              : "Register using the invited attendee’s email before the expiry shown in your email. If you no longer need the seat, decline it so the next person can be offered the opening."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={busy || declined}
          onClick={async () => {
            setBusy(true);
            setMessage("");
            try {
              trackRegistration("registration_invitation_decline_submitted");
              await decline({ token });
              trackRegistration("registration_invitation_declined");
              setDeclined(true);
              setMessage(
                "Invitation declined. The next person can be offered the opening."
              );
            } catch (error) {
              trackRegistration("registration_invitation_decline_failed");
              setMessage(errorText(error));
            } finally {
              setBusy(false);
            }
          }}
          size="sm"
          type="button"
          variant={declining ? "danger" : "secondary"}
        >
          {busy ? "Working…" : "Decline this opening"}
        </Button>
      </div>
      <ResultNotice message={message} tone={declined ? "success" : "danger"} />
    </aside>
  );
}
