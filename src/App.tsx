import { lazy, Suspense, useEffect } from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router";
import { Dashboard } from "./features/engagements/Dashboard/Dashboard";
import { SectionView } from "./features/engagements/sections/sections";
import { EngagementShell, HostLogRoute, HostRoute, SectionRoute } from "./features/engagements/EngagementShell/EngagementShell";
import { ArsenalBrowse } from "./features/arsenal/ArsenalBrowse/ArsenalBrowse";
import { ManualPage } from "./features/manual/ManualPage/ManualPage";
import { PayloadsWorkbench } from "./features/payloads/PayloadsWorkbench/PayloadsWorkbench";
import { SettingsPage } from "./features/settings/SettingsPage/SettingsPage";
import { sectionOfHash, useSettingsOverlay } from "./features/settings/settingsOverlay";
import { useEscapeTo } from "./lib/keys";
import { TooltipProvider } from "./ui";
import { useVault, VaultGate } from "./features/vault/VaultGate/VaultGate";
import { WorkspaceShell } from "./features/workspace/WorkspaceShell/WorkspaceShell";
import { ArsenalTab } from "./features/workspace/ArsenalTab/ArsenalTab";
import { NotesPage } from "./features/notes/NotesPage/NotesPage";
import { FindingPage } from "./features/findings/FindingPage/FindingPage";
import { NewFindingPage } from "./features/findings/NewFindingPage/NewFindingPage";
import { LogEntryTab } from "./features/capture/LogEntryTab/LogEntryTab";
import { WORKSPACE_SHELL } from "./lib/shell";
import { useTerminalCapture } from "./features/capture/useTerminalCapture";

// Dev-only component gallery. `import.meta.env.DEV` is false in builds, so the
// route and its chunk are dropped from release bundles.
const UiGallery = import.meta.env.DEV ? lazy(() => import("./dev/UiGallery")) : null;
// Dev-only too: one session drawn by the terminal renderer, before the terminal panel exists (RAV-86).
const TerminalHarness = import.meta.env.DEV ? lazy(() => import("./dev/TerminalHarness")) : null;
// Audit mode only (`npm run dev:audit`): the sample report's §4.1 beside Raven's plain draft of the garnet fixture.
const ReportCompare = import.meta.env.MODE === "audit" ? lazy(() => import("./dev/ReportCompare")) : null;

function SettingsRoute() {
  useEscapeTo("/");
  return <SettingsPage onRestored={useVault().markLocked} />;
}

/**
 * /settings in the workspace shell, for anything that still links there: Settings opens over the window (design §6.1),
 * at the section the hash names, and the route goes back to the page that linked here (home, if none did).
 */
function SettingsRedirect() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    useSettingsOverlay.getState().open(sectionOfHash(hash) ?? undefined, null);
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) void navigate(-1);
    else void navigate("/", { replace: true });
  }, [hash, navigate]);
  return null;
}

/** Capture (terminal spec §7) files finished terminal commands while the vault is open. */
function TerminalCapture() {
  useTerminalCapture();
  return null;
}

export default function App() {
  // Both shells render the same pages; the workspace shell wraps them in its window grid (src/lib/shell.ts).
  const pages = (
    <>
      <Route index element={<Dashboard />} />
      <Route path="e/:id" element={<EngagementShell layout={WORKSPACE_SHELL ? "workspace" : "sidebar"} />}>
        <Route index element={<SectionView section="board" />} />
        <Route path="s/:section" element={<SectionRoute />} />
        <Route path="h/:hostId" element={<HostRoute />} />
        <Route path="log/:hostId" element={<HostLogRoute />} />
        {/* In the workspace shell the drawers are editor tabs, and a finding (design §2.1), a new finding (§5.1)
            and the log entry (§2.5) each open in one. */}
        {WORKSPACE_SHELL && (
          <>
            <Route path="f/:findingId" element={<FindingPage />} />
            <Route path="new-finding/:hostId?" element={<NewFindingPage />} />
            <Route path="notes/:hostId?" element={<NotesPage />} />
            <Route path="arsenal" element={<ArsenalTab />} />
            <Route path="manual/:noteId?" element={<ManualPage />} />
            <Route path="payloads" element={<PayloadsWorkbench />} />
            <Route path="log-entry" element={<LogEntryTab />} />
          </>
        )}
      </Route>
      <Route path="arsenal" element={<ArsenalBrowse />} />
      <Route path="manual/:noteId?" element={<ManualPage />} />
      <Route path="payloads" element={<PayloadsWorkbench />} />
      <Route path="settings" element={WORKSPACE_SHELL ? <SettingsRedirect /> : <SettingsRoute />} />
      {ReportCompare && (
        <Route
          path="__compare/garnet"
          element={
            <Suspense fallback={null}>
              <ReportCompare />
            </Suspense>
          }
        />
      )}
      {TerminalHarness && (
        <Route
          path="__terminal"
          element={
            <Suspense fallback={null}>
              <TerminalHarness />
            </Suspense>
          }
        />
      )}
      {UiGallery && (
        <Route
          path="__ui"
          element={
            <Suspense fallback={null}>
              <UiGallery />
            </Suspense>
          }
        />
      )}
    </>
  );
  return (
    <TooltipProvider>
    <VaultGate chrome={WORKSPACE_SHELL ? "workspace" : "title-bar"}>
      <TerminalCapture />
      <Routes>{WORKSPACE_SHELL ? <Route element={<WorkspaceShell />}>{pages}</Route> : pages}</Routes>
    </VaultGate>
    </TooltipProvider>
  );
}
