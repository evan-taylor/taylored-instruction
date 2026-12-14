"use client";
import { IconCall } from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { Badge } from "@/components/ui/badge";
import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";
import { formatPhone, phoneHref } from "@/shared/registration/phone";

/** An attendee's phone for staff: tap to call or copy. Older records may have none. */
export function PhoneContact({
  phone,
  name,
  className,
}: {
  phone: string | undefined;
  name: string;
  className?: string;
}) {
  if (!phone) {
    return (
      <Badge className={className} tone="warning">
        No phone
      </Badge>
    );
  }
  const display = formatPhone(phone);
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)}>
      <a
        aria-label={`Call ${name} at ${display}`}
        className="inline-flex min-h-8 pointer-coarse:min-h-11 items-center gap-1.5 whitespace-nowrap rounded-sm font-medium text-primary text-sm tabular-nums underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30"
        href={phoneHref(phone)}
      >
        <IconCall aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {display}
      </a>
      <CopyButton
        className="pointer-coarse:min-h-11 pointer-coarse:min-w-11 justify-center"
        compact
        label={`Copy phone number for ${name}`}
        value={display}
      />
    </span>
  );
}
