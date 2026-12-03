import { useEffect, useRef } from "react";
import { useLocation, useMatch, useNavigate } from "react-router";
import { LOG_ENTRY_KEY, logEntryRoute, routeKey, type ReferencePage } from "../../engines/tabs";
import { isFreeKey, useKeydown } from "../../lib/keys";
import { useArsenalStore } from "../arsenal/useArsenalStore";
import { LOG_ENTRY_TAB_ID } from "../capture/LogEntryTab/logEntryTabId";
import { useLogEntryStore } from "../capture/useLogEntryStore";
import { MANUAL_NOTE_ID, manualKeysBlocked } from "../manual/keys";
import { NOTES_PAGE_ID } from "../notes/NotesPage/notesPageId";
import { useNotesStore } from "../notes/useNotesStore";
import { usePayloadsStore } from "../payloads/usePayloadsStore";
import { GENERATOR_LIST_ID } from "../payloads/usePayloadSession/usePayloadSession";
import { useEditorTabsStore } from "./useEditorTabsStore";
import { useRoute } from "./useRoute";
import { useTargetStore } from "./useTargetStore";

/** What each reference page's key focuses when it is already in view. */
const FOCUS: Record<ReferencePage, string> = { arsenal: "arsenal-search", manual: MANUAL_NOTE_ID, payloads: GENERATOR_LIST_ID };
const KEYS: Record<string, ReferencePage> = { a: "arsenal", m: "manual", p: "payloads" };

/**
 * Opens a reference page or the field notes the way their keys do (A, M, P, N), for the rail's buttons too: the page's
 * tab where it was left, or, already on it, its first control.
 */
export function useOpenView() {
  const navigate = useNavigate();
  const location = useLocation();
  const route = useRoute();
  const engagementId = useMatch("/e/:id/*")?.params.id ?? null;
  const routeHost = useMatch("/e/:id/h/:hostId")?.params.hostId ?? null;
  const matched = {
    arsenal: [useMatch("/arsenal"), useMatch("/e/:id/arsenal")],
    manual: [useMatch("/manual/*"), useMatch("/e/:id/manual/*")],
    payloads: [useMatch("/payloads"), useMatch("/e/:id/payloads")],
  };
  const onPage = (page: ReferencePage) => matched[page].some((m) => m !== null);

  /**
   * Shows a reference page's tab where it was left (or `fresh`, a route of its own). With no engagement open there is
   * nothing for it to show, so it does nothing (owner, 2026-12-02: at home the rail's Arsenal, Payloads and Manual are
   * disabled, and A, P and M with them; design §4.1).
   */
  const showReference = (page: ReferencePage, fresh?: string) => {
    if (!engagementId) return;
    const tab = useEditorTabsStore.getState().find(engagementId, page);
    void navigate(fresh ? `/e/${engagementId}${fresh}` : (tab?.route ?? `/e/${engagementId}/${page}`));
  };
  /** The page, or on it, its first control. */
  const openReference = (page: ReferencePage) => {
    if (!engagementId) return;
    if (onPage(page)) document.getElementById(FOCUS[page])?.focus();
    else showReference(page);
  };
  /** The note's tab, or on it, its text. */
  const showNotes = (hostId: string | null) => {
    if (!engagementId) return;
    const notes = hostId ? `/e/${engagementId}/notes/${encodeURIComponent(hostId)}` : `/e/${engagementId}/notes`;
    if (notes !== location.pathname) void navigate(notes);
    else document.querySelector<HTMLTextAreaElement>(`#${NOTES_PAGE_ID} textarea`)?.focus();
  };
  /** As N: on a host page its notes, else the engagement's (the notes store's subscription opens the tab). */
  const openNotes = () => useNotesStore.getState().toggle(routeHost ? "host" : "engagement");
  /**
   * The log entry tab (L, the Explorer's Add menu; design §2.5), linked to `host` to start: Target unless given (the Add
   * menu gives none, null, on the engagement). Already in view, its paste area takes focus; elsewhere it opens (or comes
   * back with its draft) and remembers the route it left, for Save to return to.
   */
  const showLogEntry = (host?: string | null) => {
    if (!engagementId) return;
    const hostId = host !== undefined ? host : (useTargetStore.getState().byEngagement[engagementId] ?? null);
    if (routeKey(engagementId, route) === LOG_ENTRY_KEY) {
      useLogEntryStore.getState().startTab({ hostId });
      document.querySelector<HTMLElement>(`#${LOG_ENTRY_TAB_ID} [aria-label="Paste"]`)?.focus();
      return;
    }
    useLogEntryStore.getState().startTab({ hostId, returnRoute: route });
    void navigate(logEntryRoute(engagementId));
  };
  return { engagementId, routeHost, showReference, openReference, showNotes, openNotes, showLogEntry };
}

/**
 * The drawers retired (docs/specs/terminal.md §8): in the workspace shell Arsenal, Manual, Payloads and Field notes
 * open as editor tabs inside an engagement, and with no engagement open they don't open at all (design §4.1). Every
 * way in that used to open a drawer (A, P, N, ⌘K, a card link, More in Arsenal) still asks the drawer's store to open;
 * this turns that request into the page, and the drawer itself is never mounted. The log entry sheet went the same
 * way: this hands the log entry store an opener, so L opens the log entry tab (design §2.5).
 */
export function useDrawerTabs() {
  const { showReference, openReference, showNotes, showLogEntry, engagementId, routeHost } = useOpenView();

  // The stores' subscriptions outlive renders: they read the latest of these through a ref.
  const latest = useRef({ showReference, showNotes, showLogEntry, engagementId, routeHost });
  useEffect(() => {
    latest.current = { showReference, showNotes, showLogEntry, engagementId, routeHost };
  });

  useEffect(() => {
    const offArsenal = useArsenalStore.subscribe((s) => {
      if (!s.open) return;
      // A command with no card opens on its own row; a card on the card. ArsenalBrowse reads both as it mounts.
      const { cardId, solo } = s;
      useArsenalStore.setState({
        open: false,
        fromManual: false,
        solo: null,
        ...(solo ? { cardId: null, lastRead: { kind: "command" as const, id: solo.id } } : {}),
      });
      latest.current.showReference("arsenal", cardId || solo ? "/arsenal" : undefined);
    });
    const offPayloads = usePayloadsStore.subscribe((s) => {
      if (!s.open) return;
      usePayloadsStore.setState({ open: false });
      latest.current.showReference("payloads", `/payloads?generator=${encodeURIComponent(s.generator)}`);
    });
    const offNotes = useNotesStore.subscribe((s) => {
      if (!s.open) return;
      useNotesStore.setState({ open: false });
      const { engagementId: eid, routeHost: host } = latest.current;
      const target = eid ? (useTargetStore.getState().byEngagement[eid] ?? null) : null;
      latest.current.showNotes(s.scope === "host" ? (host ?? target) : null);
    });
    // L opens the log entry tab here, never the sheet.
    useLogEntryStore.getState().setOpenTab((eid) => {
      if (eid === latest.current.engagementId) latest.current.showLogEntry();
    });
    return () => {
      offArsenal();
      offPayloads();
      offNotes();
      useLogEntryStore.getState().setOpenTab(null);
    };
  }, []);

  // A, M and P: the page, or on it, its first control. With no engagement open they do nothing.
  useKeydown((e) => {
    const page = KEYS[e.key.toLowerCase()];
    if (!page || !latest.current.engagementId || !isFreeKey(e) || (page === "manual" && manualKeysBlocked())) return;
    e.preventDefault();
    openReference(page);
  });
}
