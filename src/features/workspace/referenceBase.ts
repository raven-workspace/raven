import { useMatch } from "react-router";
import { WORKSPACE_SHELL } from "../../lib/shell";

/**
 * Where Arsenal, Manual and Payloads routes start: "" for their full pages (the Dashboard, and the old shell), and
 * `/e/:id` inside an engagement in the workspace shell, where they open as editor tabs (docs/specs/terminal.md §8).
 * Prefix a reference path with it: `${base}/manual/…`.
 */
export function useReferenceBase(): string {
  const engagementId = useMatch("/e/:id/*")?.params.id;
  return WORKSPACE_SHELL && engagementId ? `/e/${engagementId}` : "";
}

/**
 * Whether Arsenal, Manual and Payloads can open from here. In the workspace shell they open only inside an engagement,
 * as editor tabs: with no engagement open there is nothing for them to show, and the full pages are not reached from the
 * Engagements view (owner, 2026-12-02; design §4.1). The old shell always reaches its full pages.
 */
export function useReferencesReachable(): boolean {
  const engagementId = useMatch("/e/:id/*")?.params.id;
  return !WORKSPACE_SHELL || engagementId !== undefined;
}
