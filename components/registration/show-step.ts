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
