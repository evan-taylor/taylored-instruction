import type { FormEvent } from "react";

/**
 * Brings the start of a new checkout step into view and moves focus there.
 * Swapping steps in place leaves the page scrolled to the button that was
 * pressed. The jump is instant, like loading a page, so it needs no
 * reduced-motion variant. Pass it as a `ref` to run when the element mounts,
 * with `scroll-mt-32` on the element to clear the sticky header.
 */
export function showStep(element: HTMLElement | null) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ behavior: "instant", block: "start" });
}

/** Focuses a field in the middle of the screen, clear of the sticky bars. */
export function showField(field: HTMLElement | null) {
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ behavior: "instant", block: "center" });
}

/**
 * Shows the first field the browser rejects. This runs before the browser
 * focuses that field itself, which can leave it under the sticky header.
 */
export function showInvalid(event: FormEvent<HTMLFormElement>) {
  const { target } = event;
  const first = [...event.currentTarget.elements].find(
    (field) =>
      "validity" in field && !(field as HTMLInputElement).validity.valid
  );
  if (target === first && target instanceof HTMLElement) {
    showField(target);
  }
}
