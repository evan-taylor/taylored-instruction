"use client";
import { Field, TextInput, Toggle } from "@/components/ui/field";
import { defaultExpiryDate, pacificDate } from "@/shared/registration/credit";

/** The last day a credit works, or never. `null` means no expiration. */
export function ExpirationField({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  return (
    <div className="space-y-3">
      <Toggle
        checked={value !== null}
        description={value === null ? "This credit never expires." : undefined}
        label="Expires"
        onChange={(expires) => onChange(expires ? defaultExpiryDate() : null)}
      />
      {value === null ? null : (
        <Field
          hint="Works through the end of this day, Pacific time."
          label="Expiration date"
          required
        >
          {(props) => (
            <TextInput
              {...props}
              min={pacificDate(Date.now())}
              onChange={(e) => onChange(e.target.value)}
              required
              type="date"
              value={value}
            />
          )}
        </Field>
      )}
    </div>
  );
}
