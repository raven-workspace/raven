import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "prosekit/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GARNET_HOST, garnetFixtures } from "../audit/examFixtures";
import { buildPlainTarget, buildSectionDraft, refreshBlocks, type PageMeta, type ReportData, type ReportNode } from "../engines/report";
import { GUIDES, guidePlaces, sectionGuide, type GuideId } from "../engines/report/guides";
import { GuideMarkers } from "../features/report/editor/GuideMarkers/GuideMarkers";
import { useGuideSettings } from "../features/report/editor/GuideMarkers/useGuideSettings";
import { ReportDataContext } from "../features/report/editor/ReportDataContext/ReportDataContext";
import { ReportEditor } from "../features/report/editor/ReportEditor/ReportEditor";
import { settingsKey } from "../features/settings/queries";
import { api } from "../lib/api";
import { makeQueryClient } from "../lib/queryClient";
import type { SectionKind } from "../types/report";
import type { Settings } from "../types/settings";

vi.mock("../lib/api");
const m = vi.mocked(api, true);

const settings = (reportGuidesHidden: string[] = []) => ({ machines: ["Kali (VM)"], reportGuidesHidden }) as unknown as Settings;

const data = {
  engagement: { id: "eng", kind: "exam-sim" },
  hosts: [{ id: "h1", name: "DC01", ip: "10.0.0.5", os: "windows", access: "root", adSetEffective: false }],
  services: [],
  log: [],
  checklist: [],
  findings: [],
  findingFiles: [],
  attempts: [],
  ruledOut: [],
  grants: [],
  usernames: [],
  hops: [],
  cleanup: [],
  notes: [],
  credentials: [],
  credAttempts: [],
} as unknown as ReportData;

/** The guides a page shows, in page order: `guidePlaces` without the places. */
const guidesOf = (doc: ReportNode, kind: SectionKind, placement?: PageMeta["placement"]) => guidePlaces(doc, kind, placement).map((p) => p.id);

const para = (text: string): ReportNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: ReportNode[]): ReportNode => ({ type: "doc", content });

/** A page in the editor with its guide markers beside the sheet, as the Report view mounts it. */
function setup(page: ReportNode, kind: SectionKind = "target", qc = makeQueryClient()) {
  const onChange = vi.fn();
  const ref: { editor: Editor | null } = { editor: null };
  const utils = render(
    <QueryClientProvider client={qc}>
      <ReportDataContext.Provider value={{ data, onRemoveEvidence: vi.fn() }}>
        <ReportEditor doc={page} onChange={onChange} onReady={(e) => (ref.editor = e)} besideSheet={<GuideMarkers kind={kind} />} />
      </ReportDataContext.Provider>
    </QueryClientProvider>,
  );
  return { ...utils, onChange, editor: () => ref.editor! };
}

/** The open note. Radix hides a popover whose marker is out of view, and in jsdom every box is 0x0 at the origin, so
 *  the note counts as hidden there and Testing Library's role queries pass it by: find it by its class. */
const openNote = (name?: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(".guide-popover");
    expect(el).toHaveAttribute("role", "dialog");
    if (name) expect(el).toHaveAttribute("aria-label", name);
    return el!;
  });

/** One of the open note's buttons, by its label or its words (role queries pass it by, as `openNote` says). */
const noteButton = (note: HTMLElement, name: string) => [...note.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;

const marker = (id: GuideId) => screen.findByRole("button", { name: `Guide: ${GUIDES[id].title}` });
const markerNames = () => screen.queryAllByRole("button", { name: /^Guide: / }).map((b) => b.getAttribute("aria-label"));

beforeEach(() => {
  vi.resetAllMocks();
  m.settingsGet.mockResolvedValue(settings());
  m.settingsUpdate.mockImplementation(async (patch) => ({ ...settings(), ...patch }) as Settings);
});

describe("guide catalog", () => {
  it("keeps every note to one to three short sentences of fixed text", () => {
    for (const [id, g] of Object.entries(GUIDES)) {
      expect(g.title, id).not.toBe("");
      const sentences = g.body.split(/(?<=[.!?])\s+/).filter(Boolean);
      expect(sentences.length, id).toBeGreaterThanOrEqual(1);
      expect(sentences.length, id).toBeLessThanOrEqual(3);
      // Never wording to copy: no quoted report sentences.
      expect(g.body, id).not.toMatch(/["“”]/);
    }
  });

  it("uses the brief's words where it gives them", () => {
    expect(GUIDES.ports.body).toBe("Keep the ports that mattered and say why in Notes. The scan itself is in the log column if you want to show it.");
    expect(GUIDES.vuln.body).toBe("Explain why the flaw works in neutral, third-person voice: what the software does wrong and what that lets anyone do.");
    expect(GUIDES.exploit.body).toBe("List every change you made to a public exploit and why. The diff marks the lines; you explain them.");
    expect(GUIDES.tested.body).toBe("What you tried that didn't work. It shows a reader the coverage. Operator mistakes stay private.");
  });

  it("matches each page to its guide", () => {
    expect(sectionGuide("summary")).toBe("summary");
    expect(sectionGuide("considerations")).toBe("considerations");
    expect(sectionGuide("methodology")).toBe("methodology");
    expect(sectionGuide("page", "appendix")).toBe("appendix");
    expect(sectionGuide("page", "body")).toBe("page");
    expect(sectionGuide("target")).toBeNull();
  });
});

describe("guidesOf", () => {
  const src = (type: string, source: string, extra: Record<string, unknown> = {}): ReportNode => ({ type, attrs: { source, ...extra } });
  const h = (text: string, source?: string): ReportNode => ({ type: "heading", attrs: { level: 2, ...(source ? { source } : {}) }, content: [{ type: "text", text }] });

  it("reads the garnet draft's guides in page order", () => {
    const garnet = buildPlainTarget(garnetFixtures(1_700_000_000_000), { key: GARNET_HOST, kind: "standalone", hostIds: [GARNET_HOST] }, {});
    expect(guidesOf(garnet, "target").slice(0, 4)).toEqual(["result", "ports", "vuln", "exploit"]);
  });

  it("reads the summary draft: the page's guide, the findings table, the Recommendations heading", () => {
    const summary = buildSectionDraft("summary", data, settings(), {});
    expect(guidesOf(summary, "summary")).toEqual(["summary", "findings-table", "recommendations"]);
  });

  it("maps every source to its guide, without repeats", () => {
    const page: ReportNode = {
      type: "doc",
      content: [
        src("paragraph", "result:h1"),
        src("table", "ports:h1"),
        src("paragraph", "finding:f1:explanation"),
        src("paragraph", "finding:f1:fix"),
        src("paragraph", "file:x1"),
        src("paragraph", "phase-steps:h1"),
        h("Post-exploitation", "phase:h1:post"),
        h("Additional findings", "phase:h1:additional"),
        h("Also tested", "phase:h1:tested"),
        h("Finding", "phase:h1:additional:f1"),
        src("paragraph", "attack-path"),
        src("table", "table:findings"),
        src("table", "table:scope-table"),
        src("table", "table:tested"),
        src("table", "table:cleanup"),
        src("paragraph", "result:h2"),
      ],
    };
    expect(guidesOf(page, "target")).toEqual(["result", "ports", "vuln", "exploit", "steps", "post", "additional", "tested", "attack-path", "findings-table", "scope", "house-cleaning"]);
    // The report-level Also tested table has its guide only on its own page.
    expect(guidesOf(page, "engagement-tested")).toContain("tested");
  });

  it("keeps a drafted heading's guide through a rename: it follows the heading's source", () => {
    const rename = (doc: ReportNode, from: string, to: string): ReportNode => ({
      ...doc,
      content: doc.content!.map((n) => (n.type === "heading" && n.content?.[0]?.text === from ? { ...n, content: [{ type: "text", text: to }] } : n)),
    });
    const draft = (kind: "introduction" | "summary" | "methodology") => buildSectionDraft(kind, data, settings(), {});
    expect(guidesOf(rename(draft("summary"), "Recommendations", "Remediation"), "summary")).toContain("recommendations");
    expect(guidesOf(rename(draft("introduction"), "Introduction", "About this report"), "introduction")).toContain("introduction");
    // Scope and House Cleaning without the tables that carry the same guide: the heading alone keeps it.
    const headingsOnly = (d: ReportNode) => ({ ...d, content: d.content!.filter((n) => n.type === "heading") });
    expect(guidesOf(headingsOnly(rename(draft("introduction"), "Scope", "Targets")), "introduction")).toContain("scope");
    expect(guidesOf(headingsOnly(rename(draft("methodology"), "House Cleaning", "Clean-up")), "methodology")).toContain("house-cleaning");
  });

  it("a drafted heading's source says nothing when renamed: no Refresh, no generated-block hash to mark it edited", () => {
    for (const kind of ["introduction", "summary", "methodology"] as const) {
      for (const n of buildSectionDraft(kind, data, settings(), {}).content!.filter((x) => String(x.attrs?.source ?? "").startsWith("heading:"))) {
        expect(n.attrs?.gen).toBeUndefined();
        expect(refreshBlocks(String(n.attrs!.source), data, null, {})).toBeNull();
      }
    }
  });

  it("finds a heading with no source (a report saved before headings carried one) by its text", () => {
    const old = (d: ReportNode): ReportNode => ({
      ...d,
      content: d.content!.map((n) => (n.type === "heading" ? { ...n, attrs: { level: n.attrs?.level } } : n)).filter((n) => n.type === "heading"),
    });
    expect(guidesOf(old(buildSectionDraft("summary", data, settings(), {})), "summary")).toEqual(["summary", "recommendations"]);
    expect(guidesOf(old(buildSectionDraft("introduction", data, settings(), {})), "introduction")).toEqual(["introduction", "scope"]);
    expect(guidesOf(old(buildSectionDraft("methodology", data, settings(), {})), "methodology")).toEqual(["methodology", "house-cleaning"]);
  });

  it("starts with the page's own guide, then takes a heading's from the page kind", () => {
    const page: ReportNode = { type: "doc", content: [h("Scope"), h("House cleaning")] };
    expect(guidesOf(page, "methodology")).toEqual(["methodology", "house-cleaning"]);
    expect(guidesOf(page, "introduction")).toEqual(["scope"]);
    expect(guidesOf({ type: "doc", content: [] }, "page", "appendix")).toEqual(["appendix"]);
  });
});

describe("guidePlaces: where each marker sits", () => {
  const h = (text: string, level: number, source?: string): ReportNode => ({ type: "heading", attrs: { level, ...(source ? { source } : {}) }, content: [{ type: "text", text }] });
  const src = (type: string, source: string): ReportNode => ({ type, attrs: { source } });

  it("puts the page's own guide at its title, and a part's beside its own block", () => {
    const page = doc(h("Recommendations", 2, "heading:recommendations"), src("table", "table:findings"));
    expect(guidePlaces(page, "summary")).toEqual([
      { id: "summary", path: null },
      { id: "recommendations", path: [0] },
      { id: "findings-table", path: [1] },
    ]);
  });

  it("lifts a block's guide to the sub-heading right above it, never to the machine's heading", () => {
    const page = doc(
      h("garnet (10.10.30.31)", 1, "facts:h1"),
      src("paragraph", "result:h1"),
      h("Service enumeration", 2, "phase:h1:enum"),
      src("table", "ports:h1"),
      h("Initial access: Jenkins", 2, "phase:h1:initial:f1"),
      src("paragraph", "finding:f1:explanation"),
      src("paragraph", "finding:f1:fix"),
      src("paragraph", "phase-steps:h1"),
    );
    expect(guidePlaces(page, "target")).toEqual([
      { id: "result", path: [1] },
      { id: "ports", path: [2] },
      { id: "vuln", path: [4] },
      { id: "steps", path: [7] },
    ]);
  });

  it("keeps a heading that carries its own guide for that guide", () => {
    const page = doc(h("Post-exploitation", 2, "phase:h1:post"), src("paragraph", "file:x1"));
    expect(guidePlaces(page, "target")).toEqual([
      { id: "post", path: [0] },
      { id: "exploit", path: [1] },
    ]);
  });

  it("places the garnet draft's guides in page order", () => {
    const garnet = buildPlainTarget(garnetFixtures(1_700_000_000_000), { key: GARNET_HOST, kind: "standalone", hostIds: [GARNET_HOST] }, {});
    // Service enumeration sits beside its heading, not the port table under it.
    const ports = guidePlaces(garnet, "target").find((p) => p.id === "ports")!;
    expect(garnet.content![ports.path![0]].type).toBe("heading");
  });
});

describe("guide markers beside the sheet", () => {
  const garnetDoc = buildPlainTarget(garnetFixtures(1_700_000_000_000), { key: GARNET_HOST, kind: "standalone", hostIds: [GARNET_HOST] }, {});

  it("shows one marker per guide, in page order, beside the sheet and never in it or the document", async () => {
    const { container } = setup(garnetDoc);
    await marker("ports");
    expect(markerNames()).toEqual(guidesOf(garnetDoc, "target").map((id) => `Guide: ${GUIDES[id].title}`));
    for (const b of screen.getAllByRole("button", { name: /^Guide: / })) {
      expect(b.closest(".guide-markers")).toBeTruthy();
      expect(b.closest(".report-page")).toBeNull();
    }
    // The document holds none of the notes' text, so the PDF can't print them.
    expect(container.querySelector(".ProseMirror")!.textContent).not.toContain(GUIDES.ports.body);
  });

  it("follows the page as it changes: a new part's marker comes, a removed one's goes", async () => {
    const { editor } = setup(doc(para("Intro")));
    await waitFor(() => expect(editor()).toBeTruthy());
    expect(markerNames()).toEqual([]);
    // Typed in, as a transaction: a Result line at the top.
    act(() => {
      const view = editor().view;
      view.dispatch(view.state.tr.insert(0, view.state.schema.nodeFromJSON({ type: "paragraph", attrs: { source: "result:h1" }, content: [{ type: "text", text: "Result" }] })));
    });
    expect(await marker("result")).toBeInTheDocument();
    act(() => {
      const view = editor().view;
      view.dispatch(view.state.tr.delete(0, view.state.doc.child(0).nodeSize));
    });
    await waitFor(() => expect(markerNames()).toEqual([]));
  });

  it("opens the note under its marker; Esc closes it and focus goes back to the marker", async () => {
    const user = userEvent.setup();
    setup(garnetDoc);
    const ports = await marker("ports");
    await user.click(ports);
    const pop = await openNote("Guide: Service enumeration");
    expect(ports).toHaveAttribute("aria-expanded", "true");
    expect(within(pop).getByText(GUIDES.ports.title)).toBeInTheDocument();
    expect(within(pop).getByText(GUIDES.ports.body)).toBeInTheDocument();
    const buttons = [...pop.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(buttons).toEqual(["Hide this note", "Hide all guide notes"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector(".guide-popover")).toBeNull());
    expect(ports).toHaveFocus();
  });

  it("Hide this note takes its marker with it, in every report, and focus moves to the next marker", async () => {
    const user = userEvent.setup();
    // Settings is stored: what one save writes, the next read returns.
    m.settingsUpdate.mockImplementation(async (patch) => {
      const next = { ...settings(), ...patch } as Settings;
      m.settingsGet.mockResolvedValue(next);
      return next;
    });
    const qc = makeQueryClient();
    const first = setup(garnetDoc, "target", qc);
    await user.click(await marker("ports"));
    // From the keyboard: in jsdom the hidden note takes no pointer (see `openNote`).
    noteButton(await openNote(), "Hide this note").focus();
    await user.keyboard("{Enter}");
    expect(m.settingsUpdate).toHaveBeenCalledWith({ reportGuidesHidden: ["ports"] });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Guide: Service enumeration" })).not.toBeInTheDocument());
    const ids = guidesOf(garnetDoc, "target");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: `Guide: ${GUIDES[ids[ids.indexOf("ports") + 1]].title}` })));
    first.unmount();
    // Another target page, same Settings: no ports marker.
    setup(garnetDoc, "target", qc);
    await marker("result");
    expect(screen.queryByRole("button", { name: "Guide: Service enumeration" })).not.toBeInTheDocument();
  });

  it("Hide all guide notes writes '*', every marker goes, and focus goes to the page", async () => {
    const user = userEvent.setup();
    const { container } = setup(garnetDoc);
    await user.click(await marker("ports"));
    noteButton(await openNote(), "Hide all guide notes").focus();
    await user.keyboard("{Enter}");
    expect(m.settingsUpdate).toHaveBeenCalledWith({ reportGuidesHidden: ["*"] });
    await waitFor(() => expect(markerNames()).toEqual([]));
    await waitFor(() => expect(container.querySelector(".ProseMirror")).toContainElement(document.activeElement as HTMLElement));
  });

  it("shows no markers while Settings hides them all, and Show guide notes again brings them back", async () => {
    m.settingsGet.mockResolvedValue(settings(["*"]));
    const qc = makeQueryClient();
    const first = setup(garnetDoc, "target", qc);
    await waitFor(() => expect(qc.getQueryData(["settings"])).toBeTruthy());
    expect(markerNames()).toEqual([]);
    first.unmount();
    qc.setQueryData(["settings"], settings([]));
    setup(garnetDoc, "target", qc);
    expect(await marker("ports")).toBeInTheDocument();
  });

  it("puts the page's own guide beside its title", async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ReportDataContext.Provider value={{ data, onRemoveEvidence: vi.fn() }}>
          <ReportEditor title="High-Level Summary" doc={doc(para("x"))} onChange={vi.fn()} onReady={vi.fn()} besideSheet={<GuideMarkers kind="summary" />} />
        </ReportDataContext.Provider>
      </QueryClientProvider>,
    );
    expect(await marker("summary")).toBeInTheDocument();
  });
});

describe("hiding guide notes: saves in order", () => {
  type Call = { list: string[]; resolve(): void; reject(e: Error): void };
  let calls: Call[];
  beforeEach(() => {
    calls = [];
    m.settingsUpdate.mockImplementation(
      (patch) =>
        new Promise<Settings>((resolve, reject) => {
          const list = patch.reportGuidesHidden ?? [];
          calls.push({ list, resolve: () => resolve(settings(list)), reject });
        }),
    );
  });
  async function mountHook(stored: Settings = settings()) {
    m.settingsGet.mockResolvedValue(stored);
    const qc = makeQueryClient();
    const hook = renderHook(() => useGuideSettings(), { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
    // Settings loaded, as on a page the owner reads before hiding a note.
    await waitFor(() => expect(hook.result.current.hidden).not.toBeNull());
    const cached = () => qc.getQueryData<Settings>(settingsKey)?.reportGuidesHidden;
    return { ...hook, cached };
  }
  /** Settles every save sent so far, the newest first (as a slower reply to an older save lands last), until none waits. */
  async function settleNewestFirst(how: (c: Call) => void = (c) => c.resolve()) {
    // Let the first save go out.
    await act(async () => {});
    expect(calls.length).toBeGreaterThan(0);
    for (let done = 0; done < calls.length; ) {
      const open = calls.slice(done).reverse();
      done = calls.length;
      await act(async () => {
        for (const c of open) how(c);
      });
      await act(async () => {});
    }
  }

  it("two hides back to back both stay hidden, whatever order the replies land in", async () => {
    const { result, cached } = await mountHook();
    act(() => result.current.hide("ports"));
    act(() => result.current.hide("steps"));
    expect(cached()).toEqual(["ports", "steps"]);
    await settleNewestFirst();
    expect(cached()).toEqual(["ports", "steps"]);
    // What was stored last holds both.
    expect(calls.at(-1)!.list).toEqual(["ports", "steps"]);
  });

  it("a failed save undoes only its own hide, and a later hide that saved stays", async () => {
    const { result, cached } = await mountHook();
    act(() => result.current.hide("ports"));
    act(() => result.current.hide("steps"));
    // The first save (hiding ports) fails; the next one succeeds.
    await settleNewestFirst((c) => (c === calls[0] ? c.reject(new Error("db busy")) : c.resolve()));
    expect(cached()).toEqual(["steps"]);
    expect(calls.at(-1)!.list).toEqual(["steps"]);
  });

  it("keeps the same hidden list from one render to the next while Settings doesn't change", async () => {
    // Settings saved before the list existed: none stored.
    const { result, rerender } = await mountHook({ machines: ["Kali (VM)"] } as unknown as Settings);
    expect(result.current.hidden).toEqual([]);
    const first = result.current.hidden;
    rerender();
    expect(result.current.hidden).toBe(first);
  });
});
