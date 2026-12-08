import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotesPage } from "../../../features/notes/NotesPage/NotesPage";
import { resetNotesStore } from "../../../features/notes/useNotesStore";
import { api } from "../../../lib/api";
import type { Engagement } from "../../../types/engagement";
import type { Host } from "../../../types/host";

vi.mock("../../../lib/api");
const m = vi.mocked(api, true);

// Synthetic fixtures only (RFC 5737 addresses, invented names).
const LONG = { id: "h1", engagementId: "e1", name: "zzweb-portal-dmz-frontend-01.dmz.zz.test", ip: "198.51.100.23" } as Host;
const BARE = { id: "h2", engagementId: "e1", name: "198.51.100.24", ip: "198.51.100.24" } as Host;

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="e/:id/notes/:hostId?" element={<NotesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  resetNotesStore();
  m.engagementGet.mockResolvedValue({ id: "e1", name: "Lab Zz", status: "active", kind: "lab" } as Engagement);
  m.hostsList.mockResolvedValue([LONG, BARE]);
  m.notesList.mockResolvedValue([]);
});

describe("the Notes page heading (design spec §2.8; README, Owner overrides, host names)", () => {
  it("names a host by its short name, the full name on hover", async () => {
    renderAt("/e/e1/notes/h1");
    const name = await screen.findByText("zzweb-portal-dmz-frontend-01");
    expect(name).toHaveClass("notes-page__name");
    expect(name).toHaveAttribute("title", LONG.name);
    expect(screen.getByRole("region", { name: `Notes: ${LONG.name}` })).toBeInTheDocument();
  });

  it("names a host named by its IP as it is", async () => {
    renderAt("/e/e1/notes/h2");
    expect(await screen.findByText("198.51.100.24")).toHaveAttribute("title", "198.51.100.24");
  });

  it("names the engagement in full", async () => {
    renderAt("/e/e1/notes");
    expect(await screen.findByText("Lab Zz")).toHaveAttribute("title", "Lab Zz");
  });
});
