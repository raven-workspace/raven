import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { isTerminalTarget } from "./shortcuts";

/** True when the key went to a text field, select or editable element. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // isContentEditable, or the attribute itself where the DOM doesn't implement it (jsdom).
  if (target.isContentEditable || target.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(type);
  }
  // Radix Select trigger and open listbox.
  return target.closest('[role="combobox"], [role="listbox"]') !== null;
}

/**
 * Controls, and the menus and popovers that hold them: focus inside one of these is not on the page. Every input
 * counts, a checkbox or range too (Enter does nothing on those, so it mustn't fall through to the page).
 */
const CONTROLS =
  'a[href], button, input, select, textarea, [role="textbox"], [role="radio"], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="checkbox"], [role="switch"], [role="menu"], [data-radix-popper-content-wrapper], [tabindex]:not([tabindex="-1"])';

/**
 * True when focus is on the page itself: nothing focused (the body), or an element that is no control and sits in no
 * menu or popover. A page's own Return action (the Dashboard's Resume) fires only then, as a macOS default button does.
 */
export function isPageTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target === document.body || target === document.documentElement) return true;
  return !isTypingTarget(target) && target.closest(CONTROLS) === null;
}

/** True while any modal dialog (Radix) is open. The report page's bubble menu is a ProseKit popover that keeps
 *  role="dialog" while closed too; it is no modal, so it never counts. */
export function isDialogOpen(): boolean {
  return document.querySelector('[role="dialog"]:not(prosekit-inline-popover-popup), [role="alertdialog"]') !== null;
}

/**
 * True when `e` is an Esc Raven may act on: Esc, from anywhere but a terminal pane. In a pane Esc is the shell's (vim
 * needs it), and a window capture listener hears it before xterm.js does, so every capture-phase Esc listener checks
 * this rather than `e.key` (design spec §3.2). xterm.js stops the Esc it types, so bubble-phase listeners never hear it.
 */
export function isRavenEscape(e: KeyboardEvent): boolean {
  return e.key === "Escape" && !isTerminalTarget(e.target);
}

/** True when a plain app shortcut (no ⌘/Ctrl/Alt) may handle this key. */
export function isFreeKey(e: KeyboardEvent): boolean {
  return !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target) && !isDialogOpen();
}

/**
 * While `active`, Esc runs `onEscape` and nothing else: a window capture listener runs before a drawer's, a dialog's or
 * Radix's own Esc handlers, and preventDefault stops Radix dismissing. For a picker whose open list Esc should close.
 */
export function useEscapeWhile(active: boolean, onEscape: () => void) {
  const ref = useRef(onEscape);
  useEffect(() => {
    ref.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isRavenEscape(e)) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);
}

/** Global keydown listener whose handler always sees the latest props. */
export function useKeydown(handler: (e: KeyboardEvent) => void) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => ref.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

/**
 * Esc navigates to `path`, unless a dialog is open (Radix closes it first) or
 * focus is in a text field (Esc then just leaves the field). In a terminal pane Esc is the shell's, so it neither
 * navigates nor blurs (`isRavenEscape`).
 */
export function useEscapeTo(path: string) {
  const navigate = useNavigate();
  useKeydown((e) => {
    if (!isRavenEscape(e) || e.defaultPrevented || isDialogOpen()) return;
    if (isTypingTarget(e.target)) {
      (e.target as HTMLElement).blur();
      return;
    }
    e.preventDefault();
    void navigate(path);
  });
}

/**
 * Esc goes back to the screen this one was opened from (the board, a host page, the log…), as the Payloads workbench
 * does; the session's first entry has nowhere to go back to, so it goes home. Same rules as `useEscapeTo` otherwise.
 */
export function useEscapeBack() {
  const navigate = useNavigate();
  const location = useLocation();
  useKeydown((e) => {
    if (!isRavenEscape(e) || e.defaultPrevented || isDialogOpen()) return;
    if (isTypingTarget(e.target)) {
      (e.target as HTMLElement).blur();
      return;
    }
    e.preventDefault();
    void (location.key === "default" ? navigate("/") : navigate(-1));
  });
}

/** The current time, refreshed every `everyMs`. */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
