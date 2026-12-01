"use client";

import { type ReactNode, type RefObject, useEffect } from "react";
import { RemoveScroll } from "react-remove-scroll";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const DESKTOP_QUERY = "(min-width: 1024px)";

const keepTabInside = (event: KeyboardEvent, container: HTMLElement) => {
  const focusable = [
    ...container.querySelectorAll<HTMLElement>(FOCUSABLE),
  ].filter((element) => element.getClientRects().length > 0);
  const first = focusable.at(0);
  const last = focusable.at(-1);
  if (!(first && last)) {
    return;
  }
  const active = document.activeElement;
  const outside = !container.contains(active);
  if (event.shiftKey && (active === first || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || outside)) {
    event.preventDefault();
    first.focus();
  }
};

/**
 * The mobile menu below the header bar. While open it scrolls on its own,
 * locks the page behind it, keeps Tab inside the header, closes on Escape and
 * closes when the viewport grows to the desktop layout.
 */
export function MobileMenuPanel({
  open,
  onClose,
  trapRef,
  toggleRef,
  children,
}: {
  open: boolean;
  onClose: () => void;
  trapRef: RefObject<HTMLElement | null>;
  toggleRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        toggleRef.current?.focus();
        return;
      }
      if (event.key === "Tab" && trapRef.current) {
        keepTabInside(event, trapRef.current);
      }
    };
    const desktop = window.matchMedia(DESKTOP_QUERY);
    const onDesktop = () => {
      if (desktop.matches) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    desktop.addEventListener("change", onDesktop);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      desktop.removeEventListener("change", onDesktop);
    };
  }, [open, onClose, trapRef, toggleRef]);

  return (
    <div
      className={`grid min-h-0 bg-background-light transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none lg:hidden ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
      id="mobile-menu"
      inert={open ? undefined : true}
    >
      <RemoveScroll
        className="min-h-0 overflow-y-auto overscroll-contain"
        enabled={open}
      >
        <div className="container pt-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
          {children}
        </div>
      </RemoveScroll>
    </div>
  );
}
