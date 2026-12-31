type TextField = HTMLInputElement | HTMLTextAreaElement;

/**
 * Text entered while the page was still loading, by the field it went into.
 * React starts from empty state, so its first update would clear that text.
 * Fields are remembered by label because React can also replace the server's
 * fields with new ones that have different ids.
 */
const early = new Map<TextField, string>();
const ready = new WeakSet<TextField>();
let lastEntered: TextField | null = null;

/** Only the shared text inputs, which carry `data-early-text`, are restored. */
function isTextField(target: unknown): target is TextField {
  return (
    (target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && target.type !== "file")) &&
    target.dataset.earlyText !== undefined
  );
}

function labelOf(field: TextField) {
  return `${window.location.pathname} ${field.labels?.[0]?.textContent ?? field.id}`;
}

function remember(field: unknown) {
  if (isTextField(field) && !ready.has(field)) {
    early.set(field, labelOf(field));
    lastEntered = field;
  }
}

if (typeof document !== "undefined") {
  for (const field of document.querySelectorAll("[data-early-text]")) {
    if (isTextField(field) && field.value !== field.defaultValue) {
      remember(field);
    }
  }
  document.addEventListener("input", (event) => remember(event.target), true);
}

function sourceFor(field: TextField) {
  if (early.has(field)) {
    return field;
  }
  const label = labelOf(field);
  for (const [source, sourceLabel] of early) {
    if (!source.isConnected && sourceLabel === label) {
      return source;
    }
  }
  return null;
}

/** Hands text entered before `field` was interactive to its change handler. */
export function restoreEarlyText(field: TextField) {
  if (ready.has(field)) {
    return;
  }
  ready.add(field);
  const source = sourceFor(field);
  if (!source) {
    return;
  }
  early.delete(source);
  const { value: text, selectionStart, selectionEnd } = source;
  if (source !== field && source === lastEntered) {
    field.focus({ preventScroll: true });
  }
  // React ignores an input event whose value it has already seen, so clear the
  // field through React's own setter and put the text back through the browser's.
  field.value = "";
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  // Email fields report no cursor position. React writes the value once more
  // before this runs, which would move the cursor again.
  if (selectionStart !== null && document.activeElement === field) {
    queueMicrotask(() => field.setSelectionRange(selectionStart, selectionEnd));
  }
}
