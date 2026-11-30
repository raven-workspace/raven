import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type { Editor } from "prosekit/core";
import { TextSelection } from "prosekit/pm/state";
import { afterEach, describe, expect, it, vi } from "vitest";

// ⌘⇧S only collides on macOS, so this file runs as macOS: ProseMirror reads the platform once, when it loads, to make
// "Mod" ⌘, and so does `currentOs`. Hoisted above the imports below.
vi.hoisted(() => Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true }));

import type { ReportData, ReportNode } from "../engines/report";
import { ReportDataContext } from "../features/report/editor/ReportDataContext/ReportDataContext";
import { ReportEditor } from "../features/report/editor/ReportEditor/ReportEditor";
import { makeQueryClient } from "../lib/queryClient";
import { currentOs, matches, SHORTCUTS } from "../lib/shortcuts";

vi.mock("../lib/api");

const data = {
  engagement: { id: "eng", kind: "exam-sim" },
  hosts: [], services: [], log: [], checklist: [], findings: [], findingFiles: [], attempts: [], ruledOut: [], grants: [],
  usernames: [], hops: [], cleanup: [], notes: [], credentials: [], credAttempts: [],
} as unknown as ReportData;

const page: ReportNode = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "cleartext creds" }] }] };

/** ⌘⇧S as macOS reports it. */
const cmdShiftS = { key: "S", code: "KeyS", keyCode: 83, metaKey: true, ctrlKey: false, altKey: false, shiftKey: true };

/** A Screenshot pane handler as the terminal panel will have one: a window listener matching the shortcut. */
function listenForScreenshot() {
  const fired = vi.fn();
  const on = (e: KeyboardEvent) => {
    if (matches(SHORTCUTS.screenshotPane, e)) fired();
  };
  window.addEventListener("keydown", on);
  return { fired, stop: () => window.removeEventListener("keydown", on) };
}

let stop = () => {};
afterEach(() => stop());

describe("⌘⇧S is scoped by focus (RAV-147)", () => {
  it("runs as macOS", () => expect(currentOs()).toBe("mac"));

  it("in the report editor it strikes through and doesn't reach Screenshot pane", async () => {
    const ref: { editor: Editor | null } = { editor: null };
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ReportDataContext.Provider value={{ data, onRemoveEvidence: vi.fn() }}>
          <ReportEditor doc={page} onChange={vi.fn()} onReady={(e) => (ref.editor = e)} />
        </ReportDataContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(ref.editor?.mounted).toBe(true));
    const view = ref.editor!.view;
    act(() => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 10))));
    const screenshot = listenForScreenshot();
    stop = screenshot.stop;

    act(() => void fireEvent.keyDown(view.dom, cmdShiftS));

    expect(ref.editor!.getDocJSON().content?.[0].content).toEqual([
      { type: "text", text: "cleartext", marks: [{ type: "strike" }] },
      { type: "text", text: " creds" },
    ]);
    expect(screenshot.fired).not.toHaveBeenCalled();
  });

  it("outside the report editor it is Screenshot pane's, and strikethrough doesn't apply", () => {
    const pane = document.createElement("div");
    pane.dataset.terminal = "";
    pane.tabIndex = 0;
    document.body.append(pane);
    const screenshot = listenForScreenshot();
    stop = () => {
      screenshot.stop();
      pane.remove();
    };

    fireEvent.keyDown(pane, cmdShiftS);
    fireEvent.keyDown(document.body, cmdShiftS);

    expect(screenshot.fired).toHaveBeenCalledTimes(2);
    expect(matches(SHORTCUTS.strikethrough, { ...cmdShiftS, target: pane })).toBe(false);
  });
});
