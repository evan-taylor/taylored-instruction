"use client";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { errorText } from "@/components/registration/errors";
import { Button } from "@/components/ui/Button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, TextInput, Toggle } from "@/components/ui/field";
import {
  PageHeader,
  ResultNotice,
  Skeleton,
} from "@/components/ui/page-header";
import { StatTile } from "@/components/ui/stat";
import { api } from "@/convex/_generated/api";

function percent(part: number, whole: number) {
  return whole ? `${Math.round((part / whole) * 100)}% of sent` : undefined;
}

/** On/off and timing for the finish-your-registration email, with its results. */
export function RegistrationEmailsAdmin() {
  const overview = useQuery(api.registrationRecovery.overview);
  const save = useMutation(api.registrationRecovery.saveSettings);
  const [enabled, setEnabled] = useState(true);
  const [hours, setHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (overview) {
      setEnabled(overview.enabled);
      setHours(String(overview.delayHours));
    }
  }, [overview]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await save({ enabled, delayHours: Number(hours) });
      setMessage("Saved.");
    } catch (error) {
      setMessage(errorText(error, "Could not save. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-6">
      <PageHeader
        description="One email to someone who entered their email on a class registration form and left before paying."
        eyebrow="Setup"
        title="Finish-your-registration email"
      />
      <Card>
        <CardContent className="space-y-4 p-5">
          {overview ? (
            <form className="space-y-4" onSubmit={submit}>
              <Toggle
                checked={enabled}
                description="Skipped when they registered or paid for any date of the course, joined the waitlist, unsubscribed, or got one in the last 7 days, and when the class is full, canceled, or starts within 24 hours."
                label="Send the email"
                onChange={setEnabled}
              />
              <Field
                hint="Between 1 and 168 hours."
                label="Hours after the email is entered"
              >
                {(props) => (
                  <TextInput
                    {...props}
                    className="max-w-32"
                    inputMode="numeric"
                    max={168}
                    min={1}
                    onChange={(e) => setHours(e.target.value)}
                    step={1}
                    type="number"
                    value={hours}
                  />
                )}
              </Field>
              <div className="flex items-center gap-3">
                <Button disabled={busy} size="sm" type="submit">
                  {busy ? "Saving…" : "Save"}
                </Button>
                <ResultNotice message={message} />
              </div>
            </form>
          ) : (
            <Skeleton className="h-32" />
          )}
        </CardContent>
      </Card>
      {overview ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <StatTile
            hint={`Last ${overview.windowDays} days${overview.capped ? ", first 500" : ""}`}
            label="Sent"
            value={overview.sent}
          />
          <StatTile
            hint={percent(overview.converted, overview.sent)}
            label="Paid for the course afterwards"
            tone="success"
            value={overview.converted}
          />
        </div>
      ) : null}
    </div>
  );
}
