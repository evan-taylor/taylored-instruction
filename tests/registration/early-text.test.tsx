// @vitest-environment jsdom

import { act, type ReactNode, useEffect, useState } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Field, TextArea, TextInput } from "@/components/ui/field";

let container: HTMLElement;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

function Form({ children }: { children?: ReactNode }) {
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [, setLoaded] = useState(false);
  useEffect(() => setLoaded(true), []);
  return (
    <form>
      <Field label="Your first name" required>
        {(props) => (
          <TextInput
            {...props}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        )}
      </Field>
      <Field label="Note">
        {(props) => (
          <TextArea
            {...props}
            onChange={(event) => setNote(event.target.value)}
            value={note}
          />
        )}
      </Field>
      <output>{`${name}|${note}`}</output>
      {children}
    </form>
  );
}

function enter(selector: string, text: string) {
  const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector
  );
  if (!field) {
    throw new Error(`Missing ${selector}`);
  }
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function shown() {
  return [
    container.querySelector("input")?.value,
    container.querySelector("textarea")?.value,
    container.querySelector("output")?.textContent,
  ];
}

it("keeps text entered before the page is interactive", async () => {
  container.innerHTML = renderToString(<Form />);
  enter("input", "Marisol");
  enter("textarea", "Side door");
  await act(() => {
    root = hydrateRoot(container, <Form />);
  });
  expect(shown()).toEqual(["Marisol", "Side door", "Marisol|Side door"]);
});

it("keeps the text and focus when React replaces the server's fields", async () => {
  container.innerHTML = renderToString(<Form />);
  enter("input", "Marisol");
  const before = container.querySelector("input");
  await act(() => {
    root = hydrateRoot(
      container,
      <Form>
        <p>Only in the browser</p>
      </Form>,
      { onRecoverableError: vi.fn() }
    );
  });
  const after = container.querySelector("input");
  expect(after).not.toBe(before);
  expect(shown()).toEqual(["Marisol", "", "Marisol|"]);
  expect(document.activeElement).toBe(after);
});

it("leaves the cursor where the visitor put it", async () => {
  container.innerHTML = renderToString(<Form />);
  enter("input", "Marsol");
  const field = container.querySelector("input");
  field?.setSelectionRange(3, 3);
  await act(() => {
    root = hydrateRoot(container, <Form />);
  });
  expect(shown()).toEqual(["Marsol", "", "Marsol|"]);
  expect([field?.selectionStart, field?.selectionEnd]).toEqual([3, 3]);
});

it("leaves fields nobody touched empty", async () => {
  container.innerHTML = renderToString(<Form />);
  await act(() => {
    root = hydrateRoot(container, <Form />);
  });
  expect(shown()).toEqual(["", "", "|"]);
});

it("does not reuse text from other inputs with the same label", async () => {
  container.innerHTML =
    '<label for="other">Your first name*</label><input id="other" />';
  enter("input", "Marisol");
  container.innerHTML = renderToString(<Form />);
  await act(() => {
    root = hydrateRoot(container, <Form />);
  });
  expect(shown()).toEqual(["", "", "|"]);
});
