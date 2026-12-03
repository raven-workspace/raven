import { Question, X } from "@phosphor-icons/react";
import * as Popover from "@radix-ui/react-popover";
import type { Node as PMNode } from "prosekit/pm/model";
import { useDocChange, useEditor } from "prosekit/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GUIDES, guideHidden, guidePlaces, type GuideId, type PageMeta, type ReportNode } from "../../../../engines/report/index";
import type { SectionKind } from "../../../../types/report";
import { cx } from "../../../../lib/cx";
import { IconButton } from "../../../../ui/index";
import { useGuideSettings } from "./useGuideSettings";
import "./GuideMarkers.scss";

/** The marker's box, and what it needs beside the sheet: 28 past the sheet's edge, 28 wide (design spec §5.7). */
const MARKER = 28;
const GUTTER = MARKER * 2;
/** How far above its block's top edge a marker sits, as the Report artboard draws it (level with a 22px line). */
const LIFT = 3;
/** The least distance from one marker's top to the next's, so two parts close together never stack their markers. */
const STEP = MARKER + 4;

/** Where the layer sits, in its positioned ancestor's scrolled content: over the sheet, and the gutter when it fits. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Layout {
  box: Box | null;
  tops: Partial<Record<GuideId, number>>;
  inMargin: boolean;
}

/** The position of the node at an index path from the doc root. */
function posOf(doc: PMNode, path: number[]): number | null {
  let node = doc;
  let pos = -1;
  for (const index of path) {
    if (index < 0 || index >= node.childCount) return null;
    pos += 1;
    for (let i = 0; i < index; i++) pos += node.child(i).nodeSize;
    node = node.child(index);
  }
  return pos < 0 ? null : pos;
}

/** The nearest ancestor that scrolls the page: the gutter is what it shows right of the sheet. */
function scroller(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === "auto" || y === "scroll") return p;
  }
  return null;
}

/**
 * The page's guide notes as markers beside the sheet (design spec §5.7, Guide notes): one per part that has a note,
 * level with its heading or line, in the black gutter right of the sheet, or in the sheet's right margin when the pane
 * has no room for the gutter. A click opens the note under its marker; Esc closes it. A hidden note takes its marker
 * with it, and Settings brings them back. The markers are the editor's chrome, outside the document, so they never
 * reach the PDF. Mount it beside the sheet, in the pane that scrolls it, under the page's ProseKit editor: it lays
 * itself over the sheet and the gutter, so nothing hangs out of the sheet.
 */
export function GuideMarkers({ kind, placement }: { kind: SectionKind; placement?: PageMeta["placement"] }) {
  const editor = useEditor();
  const { hidden, hide, hideAll } = useGuideSettings();
  const [doc, setDoc] = useState(() => editor.getDocJSON() as ReportNode);
  useDocChange(() => setDoc(editor.getDocJSON() as ReportNode));
  const places = useMemo(
    () => (hidden === null ? [] : guidePlaces(doc, kind, placement).filter((p) => !guideHidden(hidden, p.id))),
    [doc, kind, placement, hidden],
  );

  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>({ box: null, tops: {}, inMargin: false });
  const sheetOf = useCallback(() => (editor.mounted ? editor.view.dom.closest<HTMLElement>(".report-page") : null), [editor]);
  const measure = useCallback(() => {
    const sheet = sheetOf();
    const layer = root.current;
    if (!sheet || !layer) return;
    const view = editor.view;
    const box = sheet.getBoundingClientRect();
    const tops: Partial<Record<GuideId, number>> = {};
    let last = -Infinity;
    for (const p of places) {
      const pos = p.path === null ? null : posOf(view.state.doc, p.path);
      const el = p.path === null ? (sheet.querySelector(".report-title") ?? view.dom.firstElementChild) : pos === null ? null : view.nodeDOM(pos);
      if (!(el instanceof HTMLElement)) continue;
      const top = Math.max(Math.round(el.getBoundingClientRect().top - box.top) - LIFT, last + STEP);
      tops[p.id] = top;
      last = top;
    }
    const pane = scroller(sheet);
    const paneRight = pane ? pane.getBoundingClientRect().left + pane.clientLeft + pane.clientWidth : window.innerWidth;
    const inMargin = paneRight - box.right < GUTTER;
    // The layer covers the sheet, and the gutter while there's room for it, from where its own box is placed.
    const base = layer.offsetParent instanceof HTMLElement ? layer.offsetParent : document.body;
    const at = base.getBoundingClientRect();
    const next: Box = {
      // Unrounded: a sheet centred on a half pixel keeps its markers exactly 28 past its edge.
      left: box.left - at.left - base.clientLeft + base.scrollLeft,
      top: box.top - at.top - base.clientTop + base.scrollTop,
      width: box.width + (inMargin ? 0 : GUTTER),
      height: box.height,
    };
    setLayout((prev) => {
      const sameBox = prev.box !== null && (Object.keys(next) as (keyof Box)[]).every((k) => prev.box![k] === next[k]);
      const same = sameBox && prev.inMargin === inMargin && Object.keys(tops).length === Object.keys(prev.tops).length && places.every((p) => prev.tops[p.id] === tops[p.id]);
      return same ? prev : { box: next, tops, inMargin };
    });
  }, [sheetOf, places]);

  // Measured after every redraw of the page, and whenever the sheet, the page or the pane changes size (a pane
  // resized, an image loaded, a line wrapping).
  useLayoutEffect(measure, [measure, doc]);
  useEffect(() => {
    const sheet = sheetOf();
    if (!sheet || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(sheet);
    const pane = scroller(sheet);
    if (pane) observer.observe(pane);
    if (editor.mounted) observer.observe(editor.view.dom);
    return () => observer.disconnect();
  }, [editor, sheetOf, measure]);

  const [openId, setOpenId] = useState<GuideId | null>(null);
  // The open note: one at a time.
  const content = useRef<HTMLDivElement>(null);
  // Where focus goes once a hidden note's marker has gone: the next marker, else the one before, else the page.
  const focusAfter = useRef<GuideId | "page" | null>(null);
  const shown = places.filter((p) => layout.tops[p.id] !== undefined);
  useEffect(() => {
    const to = focusAfter.current;
    if (to === null) return;
    if (to !== "page" && !places.some((p) => p.id === to)) return;
    focusAfter.current = null;
    if (to === "page") {
      if (editor.mounted) editor.view.focus();
    } else root.current?.querySelector<HTMLElement>(`[data-guide="${to}"]`)?.focus();
  }, [places, editor]);

  const onHide = (id: GuideId) => {
    const i = places.findIndex((p) => p.id === id);
    focusAfter.current = places[i + 1]?.id ?? places[i - 1]?.id ?? "page";
    setOpenId(null);
    hide(id);
  };
  const onHideAll = () => {
    focusAfter.current = "page";
    setOpenId(null);
    hideAll();
  };

  return (
    <div ref={root} className={cx("guide-markers", layout.inMargin && "guide-markers--margin")} style={layout.box ?? undefined}>
      {shown.map(({ id }) => {
        const guide = GUIDES[id];
        const name = `Guide: ${guide.title}`;
        return (
          <Popover.Root key={id} open={openId === id} onOpenChange={(o) => setOpenId(o ? id : null)}>
            <Popover.Trigger asChild>
              <IconButton icon={Question} label={name} data-guide={id} className="guide-marker" style={{ top: layout.tops[id] }} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                ref={content}
                side="bottom"
                align="end"
                sideOffset={5}
                hideWhenDetached
                aria-label={name}
                tabIndex={-1}
                className="guide-popover"
                onOpenAutoFocus={(e) => {
                  // The note itself takes focus, so Hide this note's tooltip doesn't open with it; Tab reaches the buttons.
                  e.preventDefault();
                  content.current?.focus();
                }}
              >
                <div className="guide-popover__head">
                  <p className="guide-popover__title">{guide.title}</p>
                  <IconButton icon={X} label="Hide this note" onClick={() => onHide(id)} />
                </div>
                <p className="guide-popover__body">{guide.body}</p>
                <button type="button" className="guide-popover__all" onClick={onHideAll}>
                  Hide all guide notes
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
    </div>
  );
}
