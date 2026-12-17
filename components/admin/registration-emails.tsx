"use client";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { errorText } from "@/components/registration/errors";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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

/** On/off and recipients for the staff email about each new registration. */
function StaffNoticeSettings() {
  const settings = useQuery(api.registrationStaffNotice.settings);
  const save = useMutation(api.registrationStaffNotice.saveSettings);
  const [enabled, setEnabled] = useState(true);
  const [recipients, setRecipients] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (settings) {
      setEnabled(settings.enabled);
      setRecipients(settings.recipients.join(", "));
    }
  }, [settings]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await save({ enabled, recipients });
      setMessage("Saved.");
    } catch (error) {
      setMessage(errorText(error, "Could not save. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader className="sm:flex-col">
        <CardTitle>New registration alert</CardTitle>
        <CardDescription>
          One email to staff for each order a customer confirms: paid checkout,
          free checkout, billing code, or a paid group invoice. Enrollments and
          payments staff record themselves are skipped.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {settings ? (
          <form className="space-y-4" onSubmit={submit}>
            <Toggle
              checked={enabled}
              description="Replies go to the purchaser."
              label="Email staff about new registrations"
              onChange={setEnabled}
            />
            <Field
              hint="Separate addresses with commas."
              label="Send to"
              required
            >
              {(props) => (
                <TextInput
                  {...props}
                  autoComplete="off"
                  className="max-w-lg"
                  onChange={(e) => setRecipients(e.target.value)}
                  spellCheck={false}
                  type="text"
                  value={recipients}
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
  );
}

/** On/off and timing for the finish-your-registration email, with its results. */
function RecoverySettings() {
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
    <div className="space-y-4">
      <Card>
        <CardHeader className="sm:flex-col">
          <CardTitle>Finish-your-registration email</CardTitle>
          <CardDescription>
            One email to someone who entered their email on a class registration
            form and left before paying.
          </CardDescription>
        </CardHeader>
        <CardContent>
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

/** Settings for the emails registration sends on its own. */
export function RegistrationEmailsAdmin() {
  return (
    <div className="space-y-6">
      <PageHeader
        description="Emails registration sends on its own, to staff and to people who start registering."
        eyebrow="Setup"
        title="Registration emails"
      />
      <StaffNoticeSettings />
      <RecoverySettings />
    </div>
  );
}
