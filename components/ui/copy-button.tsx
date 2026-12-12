"use client";
import {
  IconCheckmark1,
  IconSquareBehindSquare1,
} from "@central-icons-react/round-outlined-radius-2-stroke-2";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export function CopyButton({
  value,
  label = "Copy link",
  className,
  compact = false,
}: {
  value: string;
  label?: string;
  className?: string;
  /** Icon-only, borderless; the label is still announced to screen readers. */
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      aria-live="polite"
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 text-xs shadow-xs transition-colors duration-150 hover:bg-slate-50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/30",
        compact &&
          "border-transparent bg-transparent px-1.5 text-slate-400 shadow-none hover:bg-slate-100 hover:text-slate-700",
        copied &&
          (compact
            ? "text-emerald-700"
            : "border-emerald-300 text-emerald-700"),
        className
      )}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      }}
      title={compact ? label : undefined}
      type="button"
    >
      {/* Both states share one grid cell so the button never changes size. */}
      <span className="grid h-3.5 w-3.5 shrink-0 place-items-center [&>*]:[grid-area:1/1]">
        <IconSquareBehindSquare1
          aria-hidden="true"
          className={cn(
            "h-3.5 w-3.5 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
            copied && "scale-50 opacity-0"
          )}
        />
        <IconCheckmark1
          aria-hidden="true"
          className={cn(
            "h-3.5 w-3.5 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
            copied ? "scale-100 opacity-100" : "scale-50 opacity-0"
          )}
        />
      </span>
      <span className={cn("grid [&>*]:[grid-area:1/1]", compact && "sr-only")}>
        <span
          aria-hidden={copied}
          className={cn(
            "transition-opacity duration-150 motion-reduce:transition-none",
            copied && "opacity-0"
          )}
        >
          {label}
        </span>
        <span
          aria-hidden={!copied}
          className={cn(
            "text-center transition-opacity duration-150 motion-reduce:transition-none",
            copied ? "opacity-100" : "opacity-0"
          )}
        >
          Copied
        </span>
      </span>
    </button>
  );
}
