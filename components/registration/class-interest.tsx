"use client";
import { IconCheckCircle2 } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useMutation } from "convex/react";
import Link from "next/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, Select, TextArea, TextInput } from "@/components/ui/field";
import { ResultNotice } from "@/components/ui/page-header";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { trackRegistration } from "@/lib/registration-analytics";
import {
  INTEREST_TIMEFRAMES,
  type InterestTimeframe,
} from "@/shared/registration/class-interest";
import { errorText } from "./errors";

const LINK =
  "font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/40";

/** A course page names its template; a marketing page sends its match. */
export type InterestTarget =
  | { courseId: Id<"registrationCourses"> }
  | { courseSlug: string }
  | {
      page: {
        name: string;
        match: { slugs: string[]; keywords: string[]; exclude?: string[] };
      };
    };

type FormState = {
  name: string;
  email: string;
  phone: string;
  timeframe: InterestTimeframe | "";
  location: string;
  headcount: string;
  notes: string;
  website: string;
  choice: string;
};
const EMPTY: FormState = {
  name: "",
  email: "",
  phone: "",
  timeframe: "",
  location: "",
  headcount: "1",
  notes: "",
  website: "",
  choice: "",
};

function Received({
  courseName,
  email,
  repeated,
}: {
  courseName: string;
  email: string;
  repeated: boolean;
}) {
  return (
    <div className="flex items-start gap-3">
      <IconCheckCircle2
        aria-hidden="true"
        className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600"
      />
      <div className="space-y-1">
        <p className="font-semibold text-slate-900">
          Thanks, we’ll be in touch.
        </p>
        <p className="text-slate-600 text-sm">
          {repeated
            ? `You were already on the list for ${courseName}, so there’s nothing more to do.`
            : `We’ll email ${email} when ${courseName} is scheduled, and we may reach out sooner to find a date that works.`}
        </p>
      </div>
    </div>
  );
}

/** The honeypot: hidden from people and assistive tech, filled in by bots. */
function Trap({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute -left-[10000px] h-px w-px overflow-hidden"
    >
      <label htmlFor={id}>Website</label>
      <input
        autoComplete="off"
        id={id}
        name="website"
        onChange={(e) => onChange(e.target.value)}
        tabIndex={-1}
        type="text"
        value={value}
      />
    </div>
  );
}

function ContactFields({
  form,
  update,
}: {
  form: FormState;
  update: (patch: Partial<FormState>) => void;
}) {
  return (
    <>
      <Field label="Name" required>
        {(props) => (
          <TextInput
            {...props}
            autoComplete="name"
            onChange={(e) => update({ name: e.target.value })}
            required
            value={form.name}
          />
        )}
      </Field>
      <Field label="Email" required>
        {(props) => (
          <TextInput
            {...props}
            autoComplete="email"
            inputMode="email"
            onChange={(e) => update({ email: e.target.value })}
            required
            spellCheck={false}
            type="email"
            value={form.email}
          />
        )}
      </Field>
      <Field label="Phone">
        {(props) => (
          <TextInput
            {...props}
            autoComplete="tel"
            onChange={(e) => update({ phone: e.target.value })}
            type="tel"
            value={form.phone}
          />
        )}
      </Field>
      <Field label="Number of people">
        {(props) => (
          <TextInput
            {...props}
            inputMode="numeric"
            max={100}
            min={1}
            onChange={(e) => update({ headcount: e.target.value })}
            step={1}
            type="number"
            value={form.headcount}
          />
        )}
      </Field>
    </>
  );
}

function PreferenceFields({
  form,
  update,
}: {
  form: FormState;
  update: (patch: Partial<FormState>) => void;
}) {
  return (
    <>
      <Field label="When could you take it?">
        {(props) => (
          <Select
            {...props}
            onChange={(e) =>
              update({ timeframe: e.target.value as FormState["timeframe"] })
            }
            value={form.timeframe}
          >
            <option value="">No preference</option>
            {INTEREST_TIMEFRAMES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="City or location">
        {(props) => (
          <TextInput
            {...props}
            autoComplete="address-level2"
            onChange={(e) => update({ location: e.target.value })}
            placeholder="e.g. Vancouver, WA"
            value={form.location}
          />
        )}
      </Field>
      <Field className="sm:col-span-2" label="Notes">
        {(props) => (
          <TextArea
            {...props}
            onChange={(e) => update({ notes: e.target.value })}
            placeholder="Days or times that work, a certification deadline, anything else."
            value={form.notes}
          />
        )}
      </Field>
    </>
  );
}

/**
 * Asks to be told when a course with no dates gets one. Shown wherever a
 * scheduled course's public page has nothing to register for.
 */
export function ClassInterestForm({
  courseName,
  target,
  choices = [],
  browseHref = "/classes",
}: {
  courseName: string;
  target: InterestTarget;
  /** Courses the page covers, when it covers more than one. */
  choices?: { slug: string; title: string }[];
  browseHref?: string;
}) {
  const submit = useMutation(api.registrationClassInterest.submit);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"received" | "repeated" | null>(null);
  const update = (patch: Partial<FormState>) =>
    setForm((prev) => ({ ...prev, ...patch }));
  const titleId = useId();
  const chosen = choices.find((c) => c.slug === form.choice);
  const requested = chosen?.title ?? courseName;

  async function handleSubmit() {
    setBusy(true);
    setError("");
    const headcount = Number(form.headcount || "1");
    trackRegistration("registration_class_interest_submitted", {
      attendee_count: headcount,
    });
    try {
      const result = await submit({
        ...(chosen ? { courseSlug: chosen.slug } : target),
        name: form.name,
        email: form.email,
        phone: form.phone,
        timeframe: form.timeframe || undefined,
        location: form.location,
        headcount,
        notes: form.notes,
        website: form.website,
      });
      trackRegistration("registration_class_interest_succeeded", {
        attendee_count: headcount,
      });
      setDone(result);
    } catch (caught) {
      trackRegistration("registration_class_interest_failed");
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="relative rounded-lg border border-slate-200 bg-white p-5 text-left shadow-xs sm:p-6"
    >
      <h3 className="font-semibold text-lg text-slate-900" id={titleId}>
        Want this class?
      </h3>
      <p className="mt-1 text-pretty text-slate-600 text-sm">
        No dates are scheduled right now. Tell us and we’ll reach out when we
        schedule it.
      </p>
      <div aria-live="polite" className="mt-5">
        {done ? (
          <Received
            courseName={requested}
            email={form.email.trim()}
            repeated={done === "repeated"}
          />
        ) : null}
      </div>
      {done ? null : (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <Trap
            onChange={(website) => update({ website })}
            value={form.website}
          />
          <fieldset
            className="grid min-w-0 gap-4 border-0 p-0 sm:grid-cols-2"
            disabled={busy}
          >
            <legend className="sr-only">Your details for {courseName}</legend>
            {choices.length > 1 ? (
              <Field className="sm:col-span-2" label="Which class?">
                {(props) => (
                  <Select
                    {...props}
                    onChange={(e) => update({ choice: e.target.value })}
                    value={form.choice}
                  >
                    <option value="">Any of these</option>
                    {choices.map((c) => (
                      <option key={c.slug} value={c.slug}>
                        {c.title}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : null}
            <ContactFields form={form} update={update} />
            <PreferenceFields form={form} update={update} />
          </fieldset>
          <ResultNotice message={error} />
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-slate-500 text-xs">
              We only use your details to contact you about this class.
            </p>
            <Button className="w-full sm:w-auto" disabled={busy} type="submit">
              {busy ? "Sending…" : "Request this class"}
            </Button>
          </div>
        </form>
      )}
      <p className="mt-5 border-slate-100 border-t pt-4 text-slate-600 text-sm">
        Training a team?{" "}
        <Link className={LINK} href="/group-training">
          Ask us to host this course for your group
        </Link>
        , or{" "}
        <Link className={LINK} href={browseHref}>
          browse every open class
        </Link>
        .
      </p>
    </section>
  );
}
