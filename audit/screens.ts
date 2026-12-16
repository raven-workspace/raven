import { expect, type Locator, type Page } from "@playwright/test";
import { AUDIT_IDS, AUDIT_NOTE_IDS, AUDIT_NOW } from "../src/audit/fixtures";
import { AUDIT_PNGS } from "../src/audit/images";

export interface Screen {
  id: string;
  path: string;
  /** A Playwright selector that must be visible before checks run. */
  ready: string;
  setup?: (page: Page) => Promise<void>;
  /** The widths it runs at, when not every one of `WIDTHS` (a layout that exists only at one window size). */
  widths?: readonly number[];
  /** The clock it runs at, when not `AUDIT_NOW` (the exam's timebox before it starts, or after time is up). */
  time?: number;
  /**
   * False keeps the shot at the 900-tall window instead of growing it to show scrolled content: a dialog sits 18vh from
   * the window's top, so a grown window moves it away from where the mockup draws it.
   */
  grow?: boolean;
}

export const WIDTHS = [900, 1024, 1280, 1440] as const;
/** The widths a screen runs at. */
export const widthsOf = (screen: Pick<Screen, "widths"> | undefined): readonly number[] => screen?.widths ?? WIDTHS;

/** ⌘ on macOS; Ctrl under `AUDIT_OS=linux`, where the app reads a Linux platform (visual.spec.ts). */
const MOD = process.env.AUDIT_OS === "linux" ? "Control" : "Meta";
/** Screenshot pane: ⌘⇧S on macOS, Ctrl+Alt+S on Linux (a ⌘ chord that already has Shift, src/lib/shortcuts.ts). */
const SCREENSHOT_KEY = process.env.AUDIT_OS === "linux" ? "Control+Alt+KeyS" : "Meta+Shift+KeyS";

const E = `/e/${AUDIT_IDS.labEngagement}`;
const H = `${E}/h/${AUDIT_IDS.webHost}`;

// dispatchEvent rather than click(): it switches the tab without depending on pointer hit-testing (at 900 the Order
// button once sat over the Findings tab and swallowed a real click).
const tab = (name: string) => (page: Page) => page.getByRole("tab", { name, exact: true }).dispatchEvent("click");
/** Opens a fact group by its toggle; a group that is already open stays as it is. */
const openGroup = (name: string) => async (page: Page) => {
  // The host page measures itself first; groups fold (stacked) or stay open (two columns) only after that.
  // With no data (the `empty` state run) there is no host to measure, only "Host not found".
  await page.locator("[data-host-layout]").or(page.getByText("Host not found")).first().waitFor();
  const toggle = page.getByRole("region", { name, exact: true }).locator("button.fact-group__toggle[aria-expanded='false']");
  if ((await toggle.count()) > 0) await toggle.first().click();
};
/** Archive from the Resume box's actions menu, the one place Archive lives (design §4.9). */
async function archiveFromResume(page: Page) {
  await page.getByRole("region", { name: "Resume" }).getByRole("button", { name: /^Actions for/ }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Archive" }).click();
}
const FS01 = `${E}/h/${AUDIT_IDS.fileHost}`;
/** A command with a fill field the host does not answer, so the first Enter is held back by the copy guard. */
const GUARD_QUERY = "several ports";
const focusBody = (page: Page) => page.locator("body").click({ position: { x: 1, y: 1 } });
/**
 * Pastes a PNG (base64) into the focused element, as ⌘V with an image on the clipboard does, then waits until the
 * capture form's preview ("Pasted screenshot") has loaded it.
 */
export async function pasteImage(page: Page, base64: string) {
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "shot.png", { type: "image/png" }));
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, base64);
  await page.waitForFunction(() => {
    const i = document.querySelector("img[alt='Pasted screenshot']") as HTMLImageElement | null;
    return !!i && i.complete && i.naturalWidth > 0;
  });
}
const IIS = `/e/${AUDIT_IDS.payloadsEngagement}/h/${AUDIT_IDS.iisHost}`;
const PG = `/e/${AUDIT_IDS.payloadsEngagement}/h/${AUDIT_IDS.pgHost}`;
const EXAM_DC = `/e/${AUDIT_IDS.examEngagement}/h/h-exam-dc01`;
const DRAWER = "aside[aria-label='Payloads']";
const WORKBENCH = "main[aria-label='Payloads']";
/** Picks "Uploaded file" as where the payload is pasted, in the drawer (a chip) or the Workbench (a toggle). */
const pickUploaded = (root: string) => async (page: Page) => {
  const chip = page.locator(root).getByRole("button", { name: /^Paste into: / });
  if (await chip.count()) {
    await chip.click();
    await page.getByRole("option", { name: /^Uploaded file/ }).click();
  } else await page.locator(root).getByRole("button", { name: "Uploaded file" }).click();
};
/**
 * The Workbench's three columns (design spec §5.5) are drawn down to the window's minimum, 1100 (tauri.conf.json
 * minWidth; §1.7): narrower, the middle column has no room for a payload's longer tokens, and no window gets there.
 */
const WORKBENCH_WIDTHS = [1100, 1280, 1440];
const openPayloads = async (page: Page) => { await focusBody(page); await page.keyboard.press("p"); };
const MANUAL_LONG = `/manual/${AUDIT_NOTE_IDS.long}`;
const REPORT = `/e/${AUDIT_IDS.examEngagement}/s/report`;
/** A tab of the report's tab row, by its label: a target is numbered ("2 ms01"), the rest read as named ("Appendix A"). */
export const reportTab = (page: Page, label: string) => {
  // A target's tab leads with its count ("1 ms01"), a free page's with its section number ("§6 Tools and versions").
  const exact = new RegExp(`^(§?\\d+ )?${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return page.getByRole("tablist", { name: "Report pages" }).getByRole("tab").filter({ has: page.locator("[data-tab-label]", { hasText: exact }) });
};
/**
 * Opens a report page from the tab row: a target or a tab by its label, or "Report details", the first part of Front
 * matter. The row lists every section once the report has set them up (Front matter is the first tab).
 */
export const openReportItem = (label: string) => async (page: Page) => {
  await reportTab(page, "Front matter").waitFor();
  if (label === "Report details") {
    await reportTab(page, "Front matter").click();
    await page.getByRole("tablist", { name: "Front matter parts" }).getByRole("tab", { name: "Details", exact: true }).click();
  } else await reportTab(page, label).click();
};
/** The open tab's checks: the report checklist at the top of the evidence column, reached by the status bar's To do (which
 *  opens the column first under 1200px). */
export const reportChecks = async (page: Page) => {
  await page.getByRole("group", { name: "Report status" }).getByRole("button", { name: /^To do \d+$/ }).click();
  return page.getByRole("list", { name: "Checks" }).and(page.locator(":visible")).first();
};
/** Opens a part of Front matter or Closing: its tab, then the part in the segmented row ("2 Summary" reads as Summary). */
export const openReportPart = (group: "Front matter" | "Closing", part: string) => async (page: Page) => {
  await reportTab(page, "Front matter").waitFor();
  await reportTab(page, group).click();
  await page.getByRole("tablist", { name: `${group} parts` }).getByRole("tab", { name: new RegExp(`^(\\d+ )?${part}$`) }).click();
};
/** garnet's page, drafted: its machine heading carries the target's number. */
export const GARNET_HEADING = ".report-page >> role=heading[name=/^4\\.\\d+ garnet \\(10\\.10\\.30\\.31\\)$/]";
export const openGarnet = async (page: Page) => {
  await openReportItem("garnet")(page);
  await page.locator(GARNET_HEADING).waitFor();
};
/** garnet's "Identify the Jenkins version" output on the page: one plain code block copied from the log. */
export const garnetOutput = (page: Page) => page.locator(".report-page .report-codeblock").filter({ hasText: /^X-Jenkins: 2\.401\.3/ });
/** Clicks into a block's text and moves to the end of the clicked line, ready to type. ProseMirror takes up a click's
 *  selection a moment after mouseup; a key pressed sooner acts at the old selection. */
export const caretAtEnd = async (page: Page, block: Locator) => {
  await block.click();
  await page.waitForTimeout(150);
  await page.keyboard.press("End");
};
/** Opens a block's actions from its handle: the pointer moves onto the block (the handle shows for the block under
 *  it), then onto the handle's menu button. */
export const openBlockActions = async (page: Page, block: Locator) => {
  await block.scrollIntoViewIfNeeded();
  const box = (await block.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
  await page.locator(".report-handle-popup[data-state='open']").waitFor();
  await page.locator(".report-handle").getByRole("button", { name: "Block actions" }).click();
};
const NOTE_PANE = "section[aria-label='Note']";

export const SCREENS: Screen[] = [
  { id: "dashboard", path: "/", ready: "role=heading[name='Engagements']" },
  { id: "board", path: E, ready: "section[aria-label='Information gathering']" },
  { id: "host-next", path: H, ready: "role=tab[name='Next'][selected]" },
  { id: "host-log", path: H, ready: "role=tablist >> visible=true", setup: tab("Log") },
  {
    id: "host-checklist", path: H, ready: "role=button[name='Full checklist'][expanded]",
    setup: async (page) => {
      await page.getByRole("button", { name: "Full checklist" }).click();
      const notice = page.getByRole("button", { name: /New credentials since done/ }).first();
      if (await notice.count()) await notice.click();
    },
  },
  { id: "host-findings", path: H, ready: "role=tab[name='Findings'][selected]", setup: tab("Findings") },
  {
    id: "host-facts-open", path: FS01, ready: "role=region[name='Services']",
    setup: async (page) => { await openGroup("Services")(page); await openGroup("Host Credentials")(page); },
  },
  {
    id: "host-vectors-open", path: `/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`, ready: "role=region[name='Privesc vectors']",
    setup: openGroup("Privesc vectors"),
  },
  { id: "host-postfoothold", path: `/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`, ready: "role=region[name='Who am I']" },
  {
    id: "finding-split", path: H, ready: "role=region[name='Finding']",
    setup: async (page) => { await focusBody(page); await page.keyboard.press("f"); },
  },
  {
    id: "sidebar-collapsed", path: H, ready: "role=button[name='Expand sidebar']",
    // The sidebar starts collapsed below 1000px, so only press ⌘B when it is open.
    setup: async (page) => {
      await focusBody(page);
      if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press(`${MOD}+B`);
    },
  },
  {
    id: "sidebar-rail-tip", path: H, ready: "role=tooltip",
    // The collapsed rail's host tooltip (name and IP), opened by keyboard focus.
    setup: async (page) => {
      await focusBody(page);
      if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press(`${MOD}+B`);
      await page.locator(`nav[aria-label='Engagement'] a[href$='/h/${AUDIT_IDS.webHost}']`).focus();
    },
  },
  {
    id: "eng-stuck", path: `${E}/s/checklist`, ready: "role=complementary[name='Stuck check'] >> text=/^\\d+ leads?$/",
    // The engagement stuck check, always open in its column (design §5.6), scrolled to New access under it.
    setup: async (page) => { await page.getByRole("complementary", { name: "Stuck check" }).evaluate((el) => el.scrollTo(0, el.scrollHeight)); },
  },
  { id: "host-stuck", path: H, ready: "aside[aria-label^='Stuck on']", setup: async (page) => { await focusBody(page); await page.keyboard.press("h"); } },
  { id: "dc-next", path: `${E}/h/${AUDIT_IDS.dcHost}`, ready: "role=tablist >> visible=true" },
  {
    id: "eng-checklist", path: `${E}/s/checklist`, ready: "role=region[name='Engagement checklist']",
    setup: async (page) => { await page.locator("section[aria-label='Lateral movement']").first().scrollIntoViewIfNeeded(); },
  },
  { id: "credentials", path: `${E}/s/credentials`, ready: "role=tab[name='Matrix'][selected]" },
  {
    id: "credentials-hash", path: `${E}/s/credentials`, ready: "role=tab[name='Matrix'][selected]",
    setup: async (page) => {
      await page.getByRole("button", { name: "Select ACME\\Administrator" }).click();
      await page.getByRole("tab", { name: "Crack" }).waitFor();
    },
  },
  { id: "credentials-inventory", path: `${E}/s/credentials?tab=inventory`, ready: "role=tab[name='Inventory'][selected]" },
  {
    id: "credentials-nodock", path: `${E}/s/credentials`, ready: "role=tab[name='Matrix'][selected]",
    setup: async (page) => {
      await page.getByRole("button", { name: "Close credential" }).click();
      await page.getByRole("region", { name: "Credential", exact: true }).waitFor({ state: "detached" });
    },
  },
  {
    id: "findings", path: `${E}/s/findings`, ready: "role=region[name='Finding']",
    setup: async (page) => {
      await page.getByRole("button", { name: /^Edit Domain compromise via Kerberoastable/ }).click();
      await page.getByRole("region", { name: "Finding" }).waitFor();
    },
  },
  {
    id: "finding-add-screenshot", path: `${E}/s/findings`, ready: "role=group[name='Add a screenshot']",
    // Adding a screenshot from a finding's steps: the drop zone, the caption, the actions.
    setup: async (page) => {
      await page.getByRole("button", { name: /^Edit Domain compromise via Kerberoastable/ }).click();
      await page.getByRole("region", { name: "Finding" }).getByRole("button", { name: "Add screenshot" }).click();
    },
  },
  {
    id: "findings-list", path: `/e/${AUDIT_IDS.findingsListEngagement}/s/findings`, ready: "role=region[name='Findings']",
  },
  { id: "log", path: `${E}/s/log`, ready: "role=region[name='Log']" },
  {
    id: "log-images", path: `${E}/s/log`, ready: "role=region[name='Log']",
    setup: async (page) => {
      for (const title of ["Terminal strip", "Long tool output captured", "Desktop of the file server", "Cropped proof"]) {
        await page.getByRole("button", { name: new RegExp(title) }).click();
      }
      await expect(page.locator("li img")).toHaveCount(4);
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll("li img")] as HTMLImageElement[];
        return imgs.length === 4 && imgs.every((i) => i.complete && i.naturalWidth > 0);
      });
      await page.getByRole("button", { name: /Terminal strip/ }).scrollIntoViewIfNeeded();
    },
  },
  {
    id: "capture-image", path: H, ready: "img[alt='Pasted screenshot']",
    setup: async (page) => {
      await focusBody(page);
      await page.keyboard.press("l");
      await page.getByRole("dialog").waitFor();
      await page.getByLabel("Paste").first().focus();
      await pasteImage(page, AUDIT_PNGS.tall.base64);
    },
  },
  {
    // The engagement folder row (RAV-108): the lab's folder is stored, so it shows Reveal.
    id: "engagement-edit", path: E, ready: "role=dialog[name='Edit engagement'] >> role=group[name='Engagement folder'] >> role=button",
    setup: async (page) => {
      await page.getByRole("button", { name: "Edit engagement" }).click();
    },
  },
  {
    // Full-disk encryption off (the fake reads `?disk=off`): the row carries RAV-118's warning.
    id: "engagement-edit-disk-off", path: `${E}?disk=off`,
    ready: "role=dialog[name='Edit engagement'] >> text=Full-disk encryption is off.",
    setup: async (page) => {
      await page.getByRole("button", { name: "Edit engagement" }).click();
    },
  },
  {
    // Before the first session: where the folder will be.
    id: "engagement-edit-planned", path: `/e/${AUDIT_IDS.examEngagement}`,
    ready: "role=dialog[name='Edit engagement'] >> text=Raven creates it when the engagement's first terminal opens.",
    setup: async (page) => {
      await page.getByRole("button", { name: "Edit engagement" }).click();
    },
  },
  {
    // Engagement close-out (RAV-119): archiving the lab, whose folder holds files, offers to move them into the vault.
    // One capture is over 200 MB, so it is listed as staying out. Archive is in the Engagements view's actions menu
    // only (design §4.9): the lab is the Resume box's engagement.
    id: "engagement-close-out", path: "/", ready: "role=dialog[name^='Archive '] >> role=button[name='Move and delete']",
    setup: archiveFromResume,
  },
  {
    // Two open sessions of the engagement (the fake reads `?sessions=2`), one idle and one running, block Move and
    // delete and are listed under the sentence, as the Archive-closeout artboard draws them (design spec §4.9, RAV-238).
    id: "engagement-close-out-session", path: "/?sessions=2",
    ready: "role=dialog[name^='Archive '] >> role=status",
    setup: archiveFromResume,
  },
  {
    // The archived client engagement was closed out: Edit engagement lists its stored files, with Export.
    id: "engagement-stored-files", path: `/e/${AUDIT_IDS.archivedEngagement}`,
    ready: "role=dialog[name='Edit engagement'] >> role=group[name='Stored files']",
    setup: async (page) => {
      await page.getByRole("button", { name: "Edit engagement" }).click();
    },
  },
  { id: "exam-board", path: `/e/${AUDIT_IDS.examEngagement}`, ready: "role=status[name='Engagement status'] >> visible=true" },
  {
    id: "exam-host-locked", path: `/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`, ready: "role=button[name='Full checklist'][expanded]",
    setup: async (page) => { await page.getByRole("button", { name: "Full checklist" }).click(); },
  },
  {
    id: "settings", path: "/settings", ready: "role=heading[name='Field Manual']",
    setup: async (page) => { await page.getByRole("heading", { name: "Field Manual" }).scrollIntoViewIfNeeded(); },
  },
  {
    id: "palette", path: H, ready: "role=listbox[name='Results']",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox").first().fill("smb");
    },
  },
  {
    // A lookup row's key: its Lookup group comes first, the options are its commands ready to fill.
    id: "palette-lookup", path: H, ready: "role=group[name^='STATUS_ZZ_DENIED'] >> role=option >> nth=0",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox").first().fill("STATUS_ZZ_DENIED");
    },
  },
  {
    id: "palette-credmenu", path: FS01, ready: "role=listbox[name^='Fill with credential']",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox").first().waitFor();
      await page.keyboard.press("Alt+KeyC");
    },
  },
  {
    id: "palette-guard", path: FS01, ready: "text=/not filled. Press ↵ again to copy anyway/",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox", { name: "Search" }).fill(GUARD_QUERY);
      await page.keyboard.press("Enter");
    },
  },
  {
    id: "palette-suggest", path: FS01, ready: "role=listbox[name^='Suggestions for']",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox", { name: "Search" }).fill("psexec");
      // TARGET_IP is filled from the host and offers every host's address as a suggestion.
      await page.getByRole("combobox", { name: "Value for TARGET_IP" }).focus();
    },
  },
  {
    id: "palette-hostmenu", path: H, ready: "role=listbox[name='Fill for host']",
    setup: async (page) => {
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox").first().waitFor();
      await page.keyboard.press("Alt+H");
    },
  },
  {
    id: "arsenal-drawer", path: H, ready: "role=listbox[name='Arsenal results']",
    setup: async (page) => {
      await focusBody(page);
      await page.keyboard.press("a");
      await page.locator("input[aria-label='Search the Arsenal']").fill("kerberos");
    },
  },
  {
    id: "arsenal-drawer-empty", path: H, ready: "role=listbox[name='Arsenal results']",
    setup: async (page) => { await focusBody(page); await page.keyboard.press("a"); },
  },
  {
    // No host in view: the "log (no host)" label; ↵, ⌘↵, → and Esc must all still show.
    id: "arsenal-drawer-nohost", path: E, ready: "role=listbox[name='Arsenal results']",
    setup: async (page) => { await focusBody(page); await page.keyboard.press("a"); },
  },
  {
    id: "arsenal-drawer-smb", path: FS01, ready: "role=listbox[name='Arsenal results']",
    setup: async (page) => {
      await focusBody(page);
      await page.keyboard.press("a");
      await page.locator("input[aria-label='Search the Arsenal']").fill("smb");
    },
  },
  { id: "arsenal-browse", path: "/arsenal", ready: "role=tree[name='Categories']" },
  {
    id: "arsenal-browse-search", path: "/arsenal", ready: "role=listbox",
    setup: async (page) => { await page.locator("input[aria-label='Search the Arsenal']").fill("lateral movement"); },
  },
  {
    id: "arsenal-card-long", path: "/arsenal", ready: "role=article[name='Windows PrivEsc Enumeration']",
    setup: async (page) => {
      await page.locator("input[aria-label='Search the Arsenal']").fill("Windows PrivEsc Enumeration");
      await page.getByRole("option", { name: /Windows PrivEsc Enumeration/ }).first().click();
      await page.getByRole("article", { name: "Windows PrivEsc Enumeration" }).waitFor();
      // Scroll the card so "On this card" (the aside from 1100px, else the disclosure) follows it past its first entry.
      await page.getByRole("region", { name: "Reading" }).evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
      await page.waitForFunction(() => {
        const buttons = [...document.querySelectorAll("aside[aria-label='Outline'] nav[aria-label='On this card'] button")];
        return buttons.findIndex((b) => b.getAttribute("aria-current") === "location") > 0;
      });
    },
  },
  {
    id: "transfer-generator", path: "/arsenal", ready: "role=region[name='Transfer a file']",
    setup: async (page) => {
      const tree = page.getByRole("tree", { name: "Categories" });
      const category = tree.getByRole("treeitem", { name: /^Shells & transfers/ });
      if ((await category.getAttribute("aria-expanded")) !== "true") await category.click();
      await tree.getByRole("treeitem", { name: /^Transfer a file/ }).click();
      await page.getByRole("button", { name: /^Fill for host/ }).click();
      await page.getByRole("listbox", { name: "Fill for host" }).getByRole("option").nth(1).click();
    },
  },
  { id: "payloads-drawer", path: IIS, ready: "aside[aria-label='Payloads'] h2", setup: openPayloads },
  {
    // "Paste into" open in the drawer, with the Target picker's list look (RAV-341, design §6.5).
    id: "payloads-drawer-paste-into", path: IIS, ready: `${DRAWER} >> role=listbox[name='Paste into']`,
    setup: async (page) => {
      await openPayloads(page);
      await page.locator(DRAWER).getByRole("button", { name: /^Paste into: / }).click();
    },
  },
  {
    id: "payloads-drawer-misfits", path: IIS, ready: "role=list[name=\"Don't fit here\"]",
    setup: async (page) => {
      await openPayloads(page);
      await page.locator("aside[aria-label='Payloads']").getByRole("button", { name: /^Don't fit here \(\d+\)$/ }).click();
    },
  },
  {
    // Three fits in a PowerShell prompt (the owner's "where my shells went" case), the second one picked by click.
    id: "payloads-drawer-fits", path: IIS, ready: "aside[aria-label='Payloads'] >> role=option[name=/powercat/][selected]",
    setup: async (page) => {
      await openPayloads(page);
      const aside = page.locator("aside[aria-label='Payloads']");
      await aside.getByRole("button", { name: /^Paste into: / }).click();
      await aside.getByRole("option", { name: /^PowerShell prompt/ }).click();
      await aside.getByRole("listbox", { name: "Fits" }).getByRole("option", { name: /powercat/ }).click();
    },
  },
  {
    id: "payloads-sql", path: PG, ready: "aside[aria-label='Payloads'] >> role=tab[name='SQL injection'][selected]",
    setup: async (page) => { await openPayloads(page); await page.keyboard.press("Alt+Digit3"); },
  },
  {
    // In-app navigation, so the Workbench keeps the IIS host the drawer was opened on.
    id: "payloads-workbench", path: IIS, widths: WORKBENCH_WIDTHS, ready: "main[aria-label='Payloads'] h2",
    setup: async (page) => {
      await openPayloads(page);
      await page.locator("aside[aria-label='Payloads']").getByRole("button", { name: "Full screen" }).click();
    },
  },
  {
    // Two reverse shells failed on this host: the Callbacks chip is amber and the clue sits under the chips.
    id: "payloads-drawer-callbacks", path: IIS, ready: `${DRAWER} >> text=Callbacks failed here twice`, setup: openPayloads,
  },
  {
    id: "payloads-drawer-tools", path: IIS, ready: "role=listbox[name='Tools']",
    setup: async (page) => { await openPayloads(page); await page.keyboard.press("Alt+KeyT"); },
  },
  {
    id: "payloads-workbench-read", path: IIS, widths: WORKBENCH_WIDTHS, ready: `${WORKBENCH} >> text=Callbacks failed here twice`,
    setup: async (page) => {
      await openPayloads(page);
      await page.locator(DRAWER).getByRole("button", { name: "Full screen" }).click();
    },
  },
  {
    id: "payloads-drawer-upload", path: IIS, ready: `${DRAWER} >> text=/Save as|Make /`,
    setup: async (page) => { await openPayloads(page); await pickUploaded(DRAWER)(page); },
  },
  {
    id: "payloads-workbench-upload", path: IIS, widths: WORKBENCH_WIDTHS, ready: `${WORKBENCH} >> text=/Save as|Make /`,
    setup: async (page) => {
      await openPayloads(page);
      await page.locator(DRAWER).getByRole("button", { name: "Full screen" }).click();
      await pickUploaded(WORKBENCH)(page);
    },
  },
  {
    // The Nishang cradle was built for an older LHOST: its block opens with the amber "Rebuild first" line.
    id: "payloads-drawer-stale", path: IIS, ready: `${DRAWER} >> text=/Rebuild first/`,
    setup: async (page) => {
      await openPayloads(page);
      await page.locator(DRAWER).getByRole("button", { name: /^Paste into: / }).click();
      await page.getByRole("option", { name: /^PowerShell prompt/ }).click();
      await page.locator(DRAWER).getByRole("listbox", { name: "Fits" }).getByRole("option", { name: /Nishang/ }).click();
    },
  },
  {
    // Exam-sim: Metasploit is locked to ms01, so a Meterpreter payload for dc01 carries the amber lock line.
    id: "payloads-drawer-msf-lock", path: EXAM_DC, ready: `${DRAWER} >> text=/Metasploit is locked to ms01/`,
    setup: async (page) => {
      await openPayloads(page);
      await page.keyboard.press("Alt+Digit4");
      await page.locator(DRAWER).getByRole("listbox", { name: "Fits" }).getByRole("option", { name: /Meterpreter \(staged\)/ }).first().click();
    },
  },
  // The Manual: a long note (five tables, one five columns wide with long cells) with no engagement in view.
  { id: "manual-long", path: MANUAL_LONG, ready: `${NOTE_PANE} article[aria-label='Zz Status Codes'] table` },
  {
    // Opened from ⌘K: the address the palette builds, with the match bar and the current match in Table 1.
    id: "manual-search", path: `${MANUAL_LONG}?q=access%20denied#table-1`, ready: `${NOTE_PANE} mark[data-current]`,
  },
  {
    // A tool page reached with M from a host: the host chip shows the host and the commands are filled for it.
    id: "manual-tool", path: H, ready: `${NOTE_PANE} article[aria-label='Zz Scanner']`,
    setup: async (page) => {
      await page.getByRole("tablist").first().waitFor();
      await focusBody(page);
      await page.keyboard.press("m");
      await page.getByRole("navigation", { name: "Manual notes" }).getByRole("button", { name: "Zz Scanner" }).click();
    },
  },
  {
    // A card link in a note opens the Arsenal drawer over the Manual.
    id: "manual-card-drawer", path: `/manual/${AUDIT_NOTE_IDS.links}`, ready: "aside[aria-label='Arsenal'] >> text=Kerberos Enumeration",
    setup: async (page) => {
      await page.locator(`${NOTE_PANE} button`, { hasText: "Kerberos Enumeration" }).first().click();
    },
  },
  {
    // A ?q= landing on a lookup-table row: the answer card above the note, the row marked in the table.
    id: "manual-lookup-card", path: `/manual/${AUDIT_NOTE_IDS.lookup}?q=STATUS_ZZ_DENIED#table-1`, ready: "[aria-label='Answer']",
  },
  { id: "manual-empty", path: "/manual?audit=empty", ready: "text=Import your Field Manual to fill the Manual" },
  // The Report on the mock exam: the report exists with no sections, so opening it drafts every page.
  { id: "report-details", path: REPORT, ready: "role=article[name='Cover page']", setup: openReportItem("Report details") },
  { id: "report-target", path: REPORT, ready: GARNET_HEADING, setup: openReportItem("garnet") },
  {
    // The page as a US Letter sheet (design spec §5.7, Page), as the Report artboard draws it: the sidebar closed, so the
    // 857px sheet stands at full width on the pane's black.
    id: "report-sheet", path: REPORT, ready: GARNET_HEADING, widths: [1440],
    setup: async (page) => {
      await openReportItem("garnet")(page);
      await focusBody(page);
      if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press(`${MOD}+B`);
    },
  },
  {
    // A guide note open beside the sheet (design spec §5.7, Guide notes), as the Report artboard draws Service enumeration.
    id: "report-guide-open", path: REPORT, ready: "role=dialog[name='Guide: Service enumeration']", widths: [1440],
    setup: async (page) => {
      await openReportItem("garnet")(page);
      await focusBody(page);
      if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press(`${MOD}+B`);
      await page.getByRole("button", { name: "Guide: Service enumeration" }).click();
    },
  },
  {
    // Front matter's Introduction with its guide note open, as the Report-front artboard draws it.
    id: "report-front-guide-open", path: REPORT, ready: "role=dialog[name='Guide: Introduction']", widths: [1440],
    setup: async (page) => {
      await openReportPart("Front matter", "Introduction")(page);
      await focusBody(page);
      if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press(`${MOD}+B`);
      await page.getByRole("button", { name: "Guide: Introduction" }).click();
    },
  },
  { id: "report-ad", path: REPORT, ready: ".report-page >> role=heading[name=/^5 Active Directory Set$/]", setup: openReportItem("AD set") },
  { id: "report-front-introduction", path: REPORT, ready: ".report-page >> role=heading[name=/^1 OffSec Certified Professional Exam Report$/]", setup: openReportPart("Front matter", "Introduction") },
  { id: "report-front-summary", path: REPORT, ready: ".report-page >> role=heading[name=/^2 High-Level Summary$/]", setup: openReportPart("Front matter", "Summary") },
  { id: "report-front-methodology", path: REPORT, ready: ".report-page >> role=heading[name=/^3 Methodologies$/]", setup: openReportPart("Front matter", "Methodology") },
  { id: "report-closing", path: REPORT, ready: ".report-page >> role=heading[name='Further Information']", setup: openReportPart("Closing", "Further information") },
  // web01 is stored at layout 5: opening it rebuilds the plain page, keeps the old one and offers it back.
  { id: "report-web01", path: REPORT, ready: "text=This page was rebuilt for a new layout.", setup: openReportItem("web01") },
  {
    id: "report-web01-restored", path: REPORT, ready: "text=This is your page from before the new layout.",
    setup: async (page) => {
      await openReportItem("web01")(page);
      await page.getByRole("button", { name: "Restore your previous page" }).click();
    },
  },
  {
    // An edited block copied from the log: Refresh from log asks before it replaces the owner's text.
    id: "report-refresh-confirm", path: REPORT, ready: "role=dialog[name='Replace this block with the current version?']",
    setup: async (page) => {
      await openGarnet(page);
      const block = garnetOutput(page);
      await caretAtEnd(page, block.locator("pre"));
      await page.keyboard.type(" X");
      await openBlockActions(page, block);
      await page.getByRole("menu", { name: "Block actions" }).getByRole("menuitem", { name: "Refresh from log" }).click();
    },
  },
  {
    // Add new evidence's notice, held open by the pointer (it closes itself after 5s).
    id: "report-notice", path: REPORT, ready: "body > [role=status]",
    setup: async (page) => {
      await openGarnet(page);
      await page.getByRole("button", { name: "Add new evidence" }).click();
      await page.locator("body > [role=status]").hover();
    },
  },
  {
    // The AD set's report checklist: the credential that moved from ad02 to app03 with no finding.
    id: "report-todo", path: REPORT, ready: "role=list[name='Checks'] >> visible=true",
    setup: async (page) => {
      await openReportItem("AD set")(page);
      await page.locator(".report-page >> role=heading[name=/^5 Active Directory Set$/]").waitFor();
      await reportChecks(page);
    },
  },
  {
    // An owner-written free page with its Page actions menu open.
    id: "report-free-page", path: REPORT, ready: "role=menu[name='Page actions']",
    setup: async (page) => {
      await openReportItem("Tools and versions")(page);
      await page.getByRole("button", { name: "Page actions" }).click();
    },
  },
  {
    // The owner's window (1400, sidebar open): about 1160px of pane, so the evidence column opens from the tab row and
    // docks beside the page, the paper narrowing to make room.
    id: "report-dock", path: REPORT, ready: "aside[aria-label='Evidence']:not(.evidence-drawer) >> role=tablist[name='Evidence']", widths: [1400],
    setup: async (page) => {
      await openGarnet(page);
      await page.locator("section[aria-label='Report']").getByRole("button", { name: "Evidence", exact: true }).click();
    },
  },
  {
    // Under 1000px of pane the evidence column is a drawer over the page; from 1000 it docks beside the page, from
    // 1200 it is always there. Both open from the tab row's Evidence button.
    id: "report-narrow", path: REPORT, ready: "role=tablist[name='Evidence'] >> visible=true",
    setup: async (page) => {
      await openGarnet(page);
      const toggle = page.locator("section[aria-label='Report']").getByRole("button", { name: "Evidence", exact: true });
      if (await toggle.isVisible()) await toggle.click();
      // Checked once the drawer has faded in, not halfway through (a half-faded row reads as low contrast).
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
    },
  },
  // The vault screens (the fake reads `?vault=locked` or `?vault=new`), each with a password typed so the masked
  // value shows (RAV-292): its dots readable and level with the caret.
  {
    id: "vault-unlock", path: "/?vault=locked", ready: "role=button[name='Unlock']",
    setup: async (page) => { await page.getByLabel("Password").fill("correct horse battery"); },
  },
  {
    id: "vault-setup", path: "/?vault=new", ready: "role=button[name='Create password']",
    setup: async (page) => {
      await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
      await page.getByLabel("Confirm password").fill("correct horse");
    },
  },
];

/** A request and its response, as the Log entry tab artboard has pasted. */
export const LOG_ENTRY_HTTP = [
  "POST /upload HTTP/1.1", "Host: web-portal.acme.corp", "Content-Type: application/x-www-form-urlencoded", "Content-Length: 29", "",
  "url=http://127.0.0.1/&remote=1", "", "HTTP/1.1 200 OK", "Server: Apache/2.4.41 (Ubuntu)", "Content-Type: text/html; charset=UTF-8",
].join("\n");

/** Adds the audit switch for the workspace shell (src/lib/shell.ts) to a screen's path. */
const workspace = (path: string) => `${path}${path.includes("?") ? "&" : "?"}workspace`;
const HOUR = 60 * 60_000;
/** The status bar's timebox, on the exam sim. */
const TIMEBOX = ".status-bar >> role=group[name='Timebox']";
/** The chrome bar, ready once the Engagement picker shows its value. */
const chromeReady = (page: Page) => page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();

/** In the Arsenal's library tree: PrivEsc Linux open, its Sudo rights card on screen (the synthetic library's). */
async function openSudoRights(page: Page) {
  const tree = page.getByRole("tree", { name: "Categories" });
  const category = tree.getByRole("treeitem", { name: /^PrivEsc Linux/ });
  if ((await category.getAttribute("aria-expanded")) !== "true") await category.click();
  await tree.getByRole("treeitem", { name: "Sudo rights" }).click();
}

/** Opens the terminal panel and runs `nmap` in the audit session, which Capture files: its marks and its toast show. */
async function captureNmap(page: Page) {
  await chromeReady(page);
  await focusBody(page);
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
  await page.keyboard.press("Enter");
  await page.locator(".terminal-view__mark").first().waitFor();
  await page.locator(".notice-toast").waitFor();
}

/** As `captureNmap`, from a cleared screen, so the prompt after it has empty rows under it as the First-version artboard. */
async function clearThenCaptureNmap(page: Page) {
  await chromeReady(page);
  await focusBody(page);
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.type("clear");
  await page.keyboard.press("Enter");
  await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
  await page.keyboard.press("Enter");
  await page.locator(".terminal-view__mark").first().waitFor();
  await page.locator(".notice-toast").waitFor();
}

/**
 * Opens the terminal panel on the web host's session and splits it with a New terminal, focused, around making `host`
 * Target from the Explorer: before the split with "target", so the split pane's session is pinned to it; after, with
 * "split", so both sessions are the web host's (RAV-195).
 */
async function splitThenTarget(page: Page, first: "split" | "target", host: string) {
  const makeTarget = () => page.locator("aside.explorer").getByRole("treeitem", { name: new RegExp(`^${host}`) }).locator(":scope > .explorer__row").click();
  await chromeReady(page);
  await focusBody(page);
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  if (first === "target") await makeTarget();
  await page.getByRole("region", { name: "Terminal" }).getByRole("button", { name: "Split pane" }).click();
  await page.getByRole("menuitem", { name: "New terminal" }).click();
  await page.locator(".split-pane .terminal-view .xterm").waitFor();
  // The main pane's terminal refits to its narrower width a frame or two after the split pane opens.
  await page.waitForFunction(() => {
    const view = document.querySelector(".terminal-panel__view");
    return view !== null && view.scrollWidth <= view.clientWidth;
  });
  if (first === "split") await makeTarget();
}

/**
 * Opens the terminal panel and runs `lines` in the audit session, the last `cat proof.txt`, which Capture files as a
 * flag with its pane's screenshot (design §2.3, Proof); its toast shows above the Bell.
 */
async function captureProof(page: Page, ...lines: string[]) {
  await captureFlag(page, [...lines, "cat proof.txt"]);
}

/** Opens the terminal panel and runs `lines`, the last printing a flag; waits for the proof's toast. */
async function captureFlag(page: Page, lines: string[]) {
  await chromeReady(page);
  await focusBody(page);
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  for (const line of lines) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  await page.locator(".notice-toast", { hasText: /proof\.txt captured|doesn.t show|No screenshot/ }).waitFor();
}

/** Shows the terminal with ^`, then saves its pane with Screenshot pane, whose notice toasts above the Bell. */
async function screenshotPane(page: Page) {
  await chromeReady(page);
  await focusBody(page);
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.press(SCREENSHOT_KEY);
  await page.locator(".notice-toast", { hasText: "Screenshot saved" }).waitFor();
}

/**
 * A log entry tab screen (`workspace-log-entry-<name>`, `-terminal` with the terminal panel open): L from the host page,
 * the paste area focused, then `fill` pastes or types into it.
 */
function logEntryScreen(name: string, terminal: boolean, ready: string, fill: (page: Page, tab: Locator) => Promise<void>): Screen {
  return {
    id: `workspace-log-entry-${name}${terminal ? "-terminal" : ""}`, path: workspace(H), ready: `role=region[name='New log entry'] >> ${ready}`,
    widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      if (terminal) {
        await page.keyboard.press("Control+Backquote");
        await page.locator(".terminal-view .xterm").waitFor();
        await focusBody(page);
      }
      await page.keyboard.press("l");
      const tab = page.getByRole("region", { name: "New log entry" });
      await tab.getByLabel("Paste").focus();
      await fill(page, tab);
    },
  };
}

/**
 * The workspace shell (`npm run tauri:overhaul`) at the window's minimum and its drawn size (design §1.1, §1.7). Run by
 * visual.spec only: audit:pixel compares the old shell, which must not move while the new one is built.
 */
export const WORKSPACE_SCREENS: Screen[] = [
  { id: "workspace-dashboard", path: workspace("/"), ready: ".chrome-bar >> role=button[name='Search commands, cards, this engagement, the Manual']", widths: [1100, 1440] },
  // First run (artboard Engagements-empty): no engagement at all, so the wordmark, New engagement and Open the Manual (§4.7).
  { id: "workspace-dashboard-first-run", path: workspace("/?engagements=none"), ready: "role=heading[name='No engagements yet']", widths: [1100, 1440] },
  {
    // An active card hovered: its actions button shows at the end of the name row (design §4.4).
    id: "workspace-dashboard-card-hover", path: workspace("/"), ready: "role=region[name='Active'] >> role=button[name^='Actions for']",
    widths: [1100, 1440],
    setup: async (page) => { await page.locator(".active-card").first().hover(); },
  },
  {
    // A Past row hovered: its actions button shows in the last column (design §4.5).
    id: "workspace-dashboard-row-hover", path: workspace("/"), ready: "role=table >> role=button[name^='Actions for']",
    widths: [1100, 1440],
    setup: async (page) => { await page.locator(".past-table__row").first().hover(); },
  },
  {
    // An active card's actions menu, open under its button: Open ↵, Edit…, Duplicate as new…, a rule, Archive (design §4.6).
    id: "workspace-dashboard-actions-menu", path: workspace("/"), ready: "role=menu[name^='Actions for']",
    widths: [1100, 1440],
    setup: async (page) => {
      await page.locator(".active-card").first().hover();
      await page.locator(".active-card").first().getByRole("button", { name: /^Actions for/ }).click();
    },
  },
  {
    // Archive from the Resume box's actions menu opens the close-out prompt over the Engagements view (artboard
    // Archive-closeout, design §4.9), the open sessions listed.
    id: "workspace-close-out", path: workspace("/?sessions=2"), ready: "role=dialog[name^='Archive '] >> role=status",
    widths: [1440],
    setup: archiveFromResume,
  },
  { id: "workspace-board", path: workspace(E), ready: "section[aria-label='Information gathering']", widths: [1100, 1440], setup: chromeReady },
  // The Report in front (artboard Report): the status bar's cells are the report's (design §1.5, §5.7), one status row.
  {
    id: "workspace-report", path: workspace(REPORT), ready: ".status-bar >> role=group[name='Report status'] >> role=button[name^='To do']",
    widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await openReportItem("garnet")(page);
      await page.locator(GARNET_HEADING).waitFor();
    },
  },
  // A full lane with a long host name (design §2.6): the name ends in an ellipsis on one line, every card the same height.
  {
    id: "workspace-board-sweep", path: workspace(`/e/${AUDIT_IDS.boardEngagement}`), ready: "section[aria-label='Information gathering']",
    widths: [1100, 1440], setup: chromeReady,
  },
  { id: "workspace-host", path: workspace(H), ready: "role=tab[name='Next'][selected]", widths: [1100, 1440], setup: chromeReady },
  // The host page in an editor tab (design §2.2), as on the Host View: a foothold, so Who am I and Privesc vectors open
  // and Services folded to its line. Both columns stay at 1100 (Spec 1 §1.7).
  {
    id: "workspace-host-postfoothold", path: workspace(`/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`),
    ready: "role=region[name='Who am I']", widths: [1100, 1440], setup: chromeReady,
  },
  // The same host with Coverage, then Host Credentials, opened by hand (artboards Host-coverage and Host-credentials):
  // the groups keep their one order, and the matrix has no host row (design §2.2, RAV-272).
  {
    id: "workspace-host-coverage", path: workspace(`/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`),
    ready: "role=region[name='Coverage'] >> .coverage-facts", widths: [1100, 1440],
    setup: async (page) => { await chromeReady(page); await openGroup("Coverage")(page); },
  },
  {
    id: "workspace-host-credentials", path: workspace(`/e/${AUDIT_IDS.examEngagement}/h/${AUDIT_IDS.msfHost}`),
    ready: "role=region[name='Host Credentials'] >> .host-creds", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await openGroup("Host Credentials")(page);
      await page.getByRole("region", { name: "Host Credentials", exact: true }).scrollIntoViewIfNeeded();
    },
  },
  // A Windows host like the owner's: six fact groups, some empty, no privesc vectors and a long name. A hairline divides
  // every group from the next, and the header's details sit 16px apart (owner overrides, RAV-101).
  {
    id: "workspace-host-windows", path: workspace(`/e/${AUDIT_IDS.findingsListEngagement}/h/${AUDIT_IDS.windowsHost}`),
    ready: "role=region[name='Who am I']", widths: [1100, 1440], setup: chromeReady,
  },
  // The engagement's log and a host's own log tab (design §2.7, artboards Log and Log-host): Host, Kind, Ran on on the
  // first; the host's tab has no Host filter, leaves the host's name off its rows and selects its Log row in the Explorer.
  { id: "workspace-log", path: workspace(`${E}/s/log`), ready: "role=tab[name='Log'][selected]", widths: [1100, 1440], setup: chromeReady },
  {
    id: "workspace-log-host", path: workspace(`${E}/log/${AUDIT_IDS.webHost}`), ready: "role=tab[name^='Log: '][selected]", widths: [1100, 1440],
    setup: chromeReady,
  },
  // The open entry, as Log-host draws it: a command with its output and its Extracted line, Edit and Delete ending its
  // row (dc01's log holds the fixtures' one extraction).
  {
    id: "workspace-log-host-open", path: workspace(`${E}/log/${AUDIT_IDS.dcHost}`), ready: "role=region[name='Entries'] >> role=button[name='Undo']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("region", { name: "Entries" }).getByRole("button", { name: /SMB share listing on dc01/ }).click();
    },
  },
  // The work tabs (design §2.2): Full checklist, every stage, and Stuck?, the stuck view's content in the column.
  {
    id: "workspace-host-full-checklist", path: workspace(H), ready: "role=tab[name='Full checklist'][selected]", widths: [1100, 1440],
    setup: async (page) => { await chromeReady(page); await tab("Full checklist")(page); },
  },
  {
    id: "workspace-host-stuck", path: workspace(H), ready: "role=tabpanel[name='Stuck?'] >> text=After a foothold", widths: [1100, 1440],
    setup: async (page) => { await chromeReady(page); await tab("Stuck?")(page); },
  },
  {
    // The Explorer's tree with the host in view open on its Log, Notes and Findings, as on the Host View (design §1.4).
    id: "workspace-explorer-tree", path: workspace(H), ready: "role=treeitem[name^='web-portal'][expanded=true]", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.locator("aside.explorer").getByRole("treeitem", { name: /^web-portal/ }).locator(":scope > .explorer__row > .explorer__caret").click();
    },
  },
  {
    // A finding open: its row revealed and selected, the keyboard's focus ring on another row (design §1.4).
    id: "workspace-explorer-finding", path: workspace(H), ready: "role=treeitem[selected=true][name='SNMP community string public']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      const host = page.locator("aside.explorer").getByRole("treeitem", { name: /^web-portal/ });
      await host.locator(":scope > .explorer__row > .explorer__caret").click();
      await host.getByRole("treeitem", { name: "SNMP community string public" }).locator(":scope > .explorer__row").click();
      // The finding's editor takes focus as it opens; back in the tree, Up moves the ring but not the selection.
      await page.getByRole("textbox", { name: "Title" }).waitFor();
      await host.getByRole("treeitem", { name: "Notes" }).focus();
      await page.keyboard.press("ArrowUp");
    },
  },
  {
    id: "workspace-engagement-picker", path: workspace(E), ready: "role=listbox[name='Engagements']", widths: [1100, 1440],
    setup: (page) => page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).click(),
  },
  {
    id: "workspace-target-picker", path: workspace(H), ready: "role=listbox[name='Hosts']", widths: [1100, 1440],
    setup: (page) => page.locator(".chrome-bar").getByRole("button", { name: /^Target/ }).click(),
  },
  // ⌘K drops from the chrome bar's search field (design §6.3): a click on the field, or ⌘K, at the window's minimum
  // and its drawn size. Beside rendered/Palette.html and rendered/Palette-states.html at 1440.
  {
    id: "workspace-palette", path: workspace(H), ready: "role=dialog[name='Search'] >> role=listbox[name='Results']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.locator(".chrome-bar").getByRole("button", { name: "Search commands, cards, this engagement, the Manual" }).click();
      await page.getByRole("combobox", { name: "Search" }).fill("sudo");
    },
  },
  {
    // Nothing typed (design §6.3): Next for the host, then its Recent. Beside rendered/Palette-empty.html at 1440.
    id: "workspace-palette-empty", path: workspace(H), ready: "role=dialog[name='Search'] >> role=group[name^='Recent on'] >> role=option >> nth=0", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+K`);
    },
  },
  {
    id: "workspace-palette-lookup", path: workspace(H), ready: "role=group[name^='STATUS_ZZ_DENIED'] >> role=option >> nth=0", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox", { name: "Search" }).fill("STATUS_ZZ_DENIED");
    },
  },
  {
    id: "workspace-palette-guard", path: workspace(FS01), ready: "text=/not filled. Press ↵ again to copy anyway/", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+K`);
      await page.getByRole("combobox", { name: "Search" }).fill(GUARD_QUERY);
      await page.keyboard.press("Enter");
    },
  },
  // Editor tabs (design §2.1), drawn as on the Host View: the host, its notes and a finding open, the host in view.
  {
    id: "workspace-tabs", path: workspace(H), ready: "role=tablist[name='Open editors'] >> role=tab[name=/^web-portal/][selected]", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("tab", { name: "Next", exact: true }).waitFor();
      await page.keyboard.press("n");
      // The notes tab puts the caret in the note; Esc leaves the field, then 4 opens Findings and its title the finding.
      await page.getByRole("region", { name: /^Notes: / }).waitFor();
      await page.keyboard.press("Escape");
      await page.keyboard.press("4");
      // In the Findings section: the Explorer lists the same finding once it has loaded.
      await page.getByRole("region", { name: "Findings", exact: true }).getByRole("button", { name: "SNMP community string public", exact: true }).click();
      await page.locator("role=tab[name='SNMP community string public'][selected]").waitFor();
      await page.getByRole("tablist", { name: "Open editors" }).getByRole("tab", { name: /^web-portal/ }).click();
    },
  },
  {
    // The rail's tooltip, name then key (design §1.2), opened by keyboard focus.
    id: "workspace-rail-tip", path: workspace(E), ready: "role=tooltip", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Credentials" }).focus();
    },
  },
  {
    // The rail's Shortcuts list, opened by ?, beside the rail's foot.
    id: "workspace-shortcuts", path: workspace(E), ready: "role=region[name='Everywhere']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press("?");
    },
  },
  {
    // The Shortcuts popover as the Shortcuts artboard draws it (design §6.6): on the host page, with the terminal panel
    // shown, opened from the rail's button: This host and Command blocks, Terminal, then Everywhere in two columns.
    id: "workspace-shortcuts-host", path: workspace(H), ready: "role=region[name='This host'] >> role=list", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Shortcuts" }).click();
    },
  },
  {
    // Settings over the window (design §6.1, the "Settings" artboard), opened by the rail's Gear: the section nav beside
    // the panels, the board underneath.
    id: "workspace-settings", path: workspace(E), ready: "role=dialog[name='Settings'] >> role=heading[name='Field Manual']",
    widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Settings" }).click();
    },
  },
  {
    // Opened at Field Manual, as the Manual's empty state opens it: the nav starts on Field Manual.
    id: "workspace-settings-field-manual", path: workspace(`${E}/manual?audit=empty`), ready: "role=dialog[name='Settings'] >> button[aria-current='location'] >> text=Field Manual",
    widths: [1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("button", { name: "Open Field Manual settings" }).click();
    },
  },
  {
    // The Explorer header's Plus, open on its Add menu: Host ⌘N, Note, Finding, Log entry L (design §1.4).
    id: "workspace-explorer-add-menu", path: workspace(H), ready: "role=menu[name='Add']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.locator("aside.explorer").getByRole("button", { name: "Add" }).click();
    },
  },
  {
    // A new finding's tab, from the Add menu on the Target host (design §5.1).
    id: "workspace-new-finding", path: workspace(H), ready: "role=form[name='New finding']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.locator("aside.explorer").getByRole("button", { name: "Add" }).click();
      await page.getByRole("menuitem", { name: /^Finding/ }).click();
    },
  },
  {
    // The rail's Lock button's context menu: Lock, and Lock and clear (RAV-83, the README's owner override for §1.2).
    id: "workspace-lock-menu", path: workspace(E), ready: "role=menu[name='Lock']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("navigation", { name: "Workspace" }).getByRole("button", { name: "Lock" }).click({ button: "right" });
    },
  },
  // Network (design §5.2): the lab's map (two subnets behind a pivot, a down tunnel, an unrecorded way in, hosts with
  // no hop yet); the exam sim as the "Network" artboard draws it, DMZ and Internal network included (?network=exam-sim,
  // src/audit/networkFixtures.ts); and with no hosts, Kali alone.
  { id: "workspace-network", path: workspace(`${E}/s/network`), ready: "role=group[name='Network map']", widths: [1100, 1440], setup: chromeReady },
  {
    id: "workspace-network-exam", path: workspace(`/e/${AUDIT_IDS.examEngagement}/s/network?network=exam-sim`),
    ready: "role=group[name='Network map'] >> role=button[name=/^Ligolo tunnel/]", widths: [1100, 1440], setup: chromeReady,
  },
  // Segment suggestions (RAV-245): the exam sim before anything is accepted, the DMZ host and the internal subnet each
  // only suggested and alone in its segment, so each label row fits one host column (the reason and CIDR truncate).
  {
    id: "workspace-network-exam-suggested", path: workspace(`/e/${AUDIT_IDS.examEngagement}/s/network?network=exam-sim-suggested`),
    ready: "role=group[name='Network map'] >> role=button[name=/^Accept DMZ/]", widths: [1100, 1440], setup: chromeReady,
  },
  // Segments (RAV-243): Northwind as the "Network by segment" artboard draws it (?network=segments): the Public network
  // with Kali in it, the DMZ, and the Internal network nesting Servers and Workstations, Workstations only suggested
  // (RAV-245). The Explorer closed (⌘B), as the artboard draws it.
  {
    id: "workspace-network-segments", path: workspace(`/e/${AUDIT_IDS.clientEngagement}/s/network?network=segments`),
    ready: "role=group[name='Network map'] >> role=region[name='Internal network']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+b`);
      await page.locator("aside.explorer").waitFor({ state: "detached" });
    },
  },
  // NAT (RAV-316): the same Northwind before Accept, web-ext01 and owa01 on public addresses with their interfaces
  // logged, so 172.20.10.0/24 is suggested DMZ ("published as …") with both drawn in it.
  {
    id: "workspace-network-segments-nat", path: workspace(`/e/${AUDIT_IDS.clientEngagement}/s/network?network=segments-nat`),
    ready: "role=group[name='Network map'] >> role=button[name=/^Accept DMZ/]", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+b`);
      await page.locator("aside.explorer").waitFor({ state: "detached" });
    },
  },
  // AD sites and subnets (RAV-317): the same Northwind before its subnets are named, an ldapsearch of the Subnets
  // container logged, so Servers is suggested its name alone and Workstations its name with the path's Internal.
  {
    id: "workspace-network-segments-ad", path: workspace(`/e/${AUDIT_IDS.clientEngagement}/s/network?network=segments-ad`),
    ready: "role=group[name='Network map'] >> role=button[name=/^Accept name Servers/]", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await page.keyboard.press(`${MOD}+b`);
      await page.locator("aside.explorer").waitFor({ state: "detached" });
    },
  },
  { id: "workspace-network-empty", path: workspace(`${E}/s/network?audit=empty`), ready: "text=Your first foothold records your first hop.", widths: [1100, 1440], setup: chromeReady },
  { id: "workspace-notes-tab", path: workspace(`${E}/notes/${AUDIT_IDS.webHost}`), ready: "role=region[name=/^Notes: /]", widths: [1100, 1440], setup: chromeReady },
  {
    // The closing popover (design §2.8, drawn in Spec 2 under ?x): x typed right after the ? of the nginx thread opens
    // it under that line at the caret, on Dead end with focus in Reason.
    id: "workspace-notes-close-popover", path: workspace(`${E}/notes/${AUDIT_IDS.webHost}`), ready: "role=dialog[name=/^Close thread: /]",
    widths: [1440], grow: false,
    setup: async (page) => {
      await chromeReady(page);
      const note = page.getByRole("region", { name: /^Notes: / }).getByLabel("Notes");
      await note.evaluate((ta: HTMLTextAreaElement) => {
        const at = ta.value.indexOf("? nginx") + 1;
        ta.focus();
        ta.setSelectionRange(at, at);
      });
      await page.keyboard.type("x");
    },
  },
  {
    // The Arsenal tab as on the Arsenal artboard (design spec §5.4), with synthetic cards: A from a host page opens it
    // with that host as Target, on PrivEsc Linux › Sudo rights.
    id: "workspace-arsenal-tab", path: `${workspace(H)}&library=synthetic`, ready: "role=article[name='Sudo rights']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("a");
      await openSudoRights(page);
    },
  },
  {
    // A search turns the library tree into the hit list (design spec §5.4).
    id: "workspace-arsenal-search", path: `${workspace(H)}&library=synthetic`, ready: "role=listbox[name='Arsenal results']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("a");
      await page.locator("input[aria-label='Search the Arsenal']").fill("sudo");
    },
  },
  // The Arsenal card's Credential chip open, with the Target picker's list look (RAV-341, design §6.5): the panel
  // shadow, a Check on the current value, the selected-row highlight and the trigger on --surface-hi. The workspace
  // Arsenal fills for Target, so its Host chip shows only in the full-screen Arsenal and the palette (palette-hostmenu).
  {
    id: "workspace-arsenal-cred-picker", path: `${workspace(H)}&library=synthetic`, ready: "role=listbox[name^='Fill with credential']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("a");
      await openSudoRights(page);
      await page.locator("main").getByRole("button", { name: /^Fill with credential/ }).click();
    },
  },
  { id: "workspace-manual-tab", path: workspace(`${E}${MANUAL_LONG}`), ready: `${NOTE_PANE} article[aria-label='Zz Status Codes'] table`, widths: [1100, 1440], setup: chromeReady },
  {
    // The Manual tab as on the Manual artboard (design spec §5.3): M from a host page opens it with that host as Target,
    // so the Fills row reads "Fills for" the host and its IP, and a tool note's commands fill for it.
    id: "workspace-manual-target", path: workspace(H), ready: `${NOTE_PANE} article[aria-label='Zz Scanner']`, widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("m");
      await page.getByRole("navigation", { name: "Manual notes" }).getByRole("button", { name: "Zz Scanner" }).click();
    },
  },
  { id: "workspace-payloads-tab", path: workspace(`${E}/payloads`), ready: "role=main[name='Payloads']", widths: [1100, 1440], setup: chromeReady },
  // The Payloads tab's three columns (design spec §5.5), one per artboard: Shell at a PowerShell prompt (Payloads),
  // SQL injection on the PostgreSQL host (Payloads-SQL), Transfer with no parts column (Payloads-Transfer) and msfvenom
  // (Payloads-msfvenom). P from the host page opens the tab with that host as Target.
  // Transfer reads the synthetic transfer cards (src/audit/arsenalFixtures.ts), never the Field Manual's. The exam's
  // msfvenom draws the Meterpreter rows' "uses your one Metasploit host" (amber: ms01 holds the lock).
  ...([
    { name: "shell", host: IIS, key: null, tab: "Shell" },
    { name: "sql", host: PG, key: "Alt+Digit3", tab: "SQL injection" },
    { name: "transfer", host: `${IIS}?library=synthetic`, key: "Alt+Digit2", tab: "Transfer" },
    { name: "msfvenom", host: IIS, key: "Alt+Digit4", tab: "msfvenom" },
    { name: "msfvenom-exam", host: EXAM_DC, key: "Alt+Digit4", tab: "msfvenom" },
  ] as const).map(({ name, host, key, tab }): Screen => ({
    id: `workspace-payloads-${name}`, path: workspace(host), ready: `${WORKBENCH} >> role=tab[name='${tab}'][selected]`, widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await openPayloads(page);
      await page.locator(WORKBENCH).waitFor();
      if (name === "shell") await page.locator(WORKBENCH).getByRole("button", { name: "PowerShell prompt" }).click();
      if (key) await page.keyboard.press(key);
    },
  })),
  {
    // The Payloads-SQL artboard: MSSQL, the first three steps copied and the column count found, so four steps fold to
    // one row each and step 5 is the one in focus.
    id: "workspace-payloads-sql-steps", path: workspace(PG), ready: `${WORKBENCH} >> role=button[name='4. Count the columns: 4']`, widths: [1100, 1440],
    setup: async (page) => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await chromeReady(page);
      await openPayloads(page);
      const w = page.locator(WORKBENCH);
      await w.waitFor();
      await page.keyboard.press("Alt+Digit3");
      await w.getByRole("button", { name: "MSSQL" }).click();
      for (const step of ["Break the query", "Boolean test", "Time test"]) await w.getByRole("button", { name: `Copy ${step}`, exact: true }).click();
      await w.getByRole("textbox", { name: "Columns", exact: true }).fill("4");
      await w.getByRole("textbox", { name: "Shown column", exact: true }).focus();
    },
  },
  {
    // A file picked and its fetch copied and logged with ⌘↵: "Copied and logged" at the right of the fetch's title.
    id: "workspace-payloads-transfer-logged", path: workspace(`${IIS}?library=synthetic`), ready: `${WORKBENCH} >> text=Copied and logged`, widths: [1100, 1440],
    setup: async (page) => {
      // The copy before the log needs the clipboard.
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await chromeReady(page);
      await openPayloads(page);
      await page.locator(WORKBENCH).waitFor();
      await page.keyboard.press("Alt+Digit2");
      const file = page.locator(WORKBENCH).getByRole("combobox", { name: "Value for FILE" });
      await file.fill("winPEASx64.exe");
      await page.keyboard.press("ControlOrMeta+Enter");
    },
  },
  // The log entry tab (design §2.5), as on the Log entry tab artboard: an HTTP request pasted, Target linked; then a
  // screenshot (Caption and "Saved as" in the right column, the preview spanning the paste area's width from the top)
  // and a flag (local.txt / proof.txt in the right column). Each with the terminal closed, then open as the artboard
  // draws it: the paste area fills the room there is, but never more than the right column and 32px, never the whole
  // tab (owner override of §2.5, RAV-117).
  ...[false, true].flatMap((terminal) => [
    logEntryScreen("tab", terminal, "role=radio[name=/^HTTP/][checked]", async (page) => {
      await page.keyboard.insertText(LOG_ENTRY_HTTP);
    }),
    logEntryScreen("screenshot", terminal, "img[alt='Pasted screenshot']", async (page, tab) => {
      await pasteImage(page, AUDIT_PNGS.hd.base64);
      await tab.getByRole("textbox", { name: "Caption" }).fill("Upload form accepts a PHP file");
    }),
    logEntryScreen("flag", terminal, "role=group[name='Flag file']", async (page, tab) => {
      await page.keyboard.insertText("4f1c2e9b7a3d8c6e5b0a9f8e7d6c5b4a");
      await tab.getByRole("radio", { name: /^Flag/ }).click();
    }),
  ]),
  // The Hosts combobox open (design §2.5, Spec 2's drawing): a click on the field opens it, then ↓ highlights the
  // host after the linked Target.
  logEntryScreen("hosts-open", false, "role=listbox[name='Hosts']", async (page, tab) => {
    await page.keyboard.insertText(LOG_ENTRY_HTTP);
    await tab.getByRole("textbox", { name: "Find a host" }).click();
    await page.keyboard.press("ArrowDown");
  }),
  // The terminal panel (design §2.3) under the host page, shown with ^`: one audit session pinned to the Target, its
  // greeting drawn, the pane focused. Then maximized with ^⇧M from the page, over the editor.
  {
    id: "workspace-terminal", path: workspace(H), ready: "role=tablist[name='Terminals'] >> role=tab[selected]", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
    },
  },
  // Capture's feedback (design §2.3, RAV-130): `nmap` in the audit session prints a canned scan of the web host, which
  // Capture files, so its open port lines, the services it filed, carry the 2px accent mark (RAV-140), and its notice
  // toasts above the status bar's Bell (§1.5, cell 10; RAV-217), held under the pointer so it outlasts its 5s.
  // Artboard: First-version.
  {
    id: "workspace-terminal-captured", path: workspace(H), ready: ".notice-toast", widths: [1100, 1440],
    setup: async (page) => {
      await captureNmap(page);
      await page.locator(".notice-toast").hover();
    },
  },
  // The Arsenal suggestion (design §2.3, RAV-220): after `nmap`, `ffuf … -w ` at the prompt shows the wordlist the
  // Arsenal passes ffuf as a preview after the cursor, and the compact chip under the prompt with Insert and Dismiss.
  // The screen is cleared first, so the chip has room under the prompt; the capture toast stays up under the pointer, as
  // the artboard draws it. Artboard: First-version.
  {
    id: "workspace-terminal-suggestion", path: workspace(H), ready: "role=group[name='Arsenal suggestion']", widths: [1100, 1440],
    setup: async (page) => {
      await clearThenCaptureNmap(page);
      await page.keyboard.type("ffuf -u http://10.10.20.15/FUZZ -w ");
      await page.locator(".notice-toast").hover();
    },
  },
  // Screenshot pane (design §2.3, RAV-221): ⌘⇧S saves the focused pane as a screenshot entry on the Target host, and its
  // notice toasts above the Bell with Edit, Undo and Dismiss, held under the pointer. Artboard: Spec 2, §2.3.
  {
    id: "workspace-terminal-screenshot", path: workspace(H), ready: ".notice-toast", widths: [1100, 1440],
    setup: async (page) => {
      await screenshotPane(page);
      await page.locator(".notice-toast").hover();
    },
  },
  // Proof (design §2.3, RAV-222): `ip a` shows the web host's address, then `cat proof.txt` prints a flag, which Capture
  // saves with its pane's screenshot; the shot shows the IP, so the toast is Check, the text, Undo and Dismiss, held
  // under the pointer. Artboard: Spec 2, §2.3 (the Proof row).
  {
    id: "workspace-terminal-proof", path: workspace(H), ready: ".notice-toast", widths: [1100, 1440],
    setup: async (page) => {
      await captureProof(page, "ip a");
      await page.locator(".notice-toast").hover();
    },
  },
  // The same with no `ip a` first: the shot doesn't show 10.10.20.15, so the toast warns in --warn with Retake, wraps
  // to two lines, and stays without a hover. Artboard: Spec 2, §2.3 (the Proof row).
  {
    id: "workspace-terminal-proof-missing", path: workspace(H), ready: ".notice-toast", widths: [1100, 1440],
    setup: async (page) => {
      await captureProof(page);
    },
  },
  // No screenshot (RAV-308): `cat proof.txt; clear` prints the flag and then clears the screen and its scrollback, so
  // neither the pane nor an off-screen draw shows it. The flag is saved without one, and the toast is the proof warning
  // in the IP-missing warning's shape, with Retake, staying without a hover. Spec 2, §2.3 (the Proof row's text); no
  // artboard draws it.
  {
    id: "workspace-terminal-proof-noshot", path: workspace(H), ready: ".notice-toast", widths: [1100, 1440],
    setup: async (page) => {
      await captureFlag(page, ["cat proof.txt; clear"]);
    },
  },
  // The Bell open (§1.5, cell 10; RAV-217): a pane screenshot, then the capture above, and a click on the Bell opens
  // Notifications, newest first (the capture with Undo, the screenshot with Edit and Undo), which marks them read and
  // presses the Bell. Artboard: Notifications.
  {
    id: "workspace-notifications", path: workspace(H), ready: "role=dialog[name='Notifications']", widths: [1100, 1440],
    setup: async (page) => {
      await screenshotPane(page);
      await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
      await page.keyboard.press("Enter");
      await page.locator(".notice-toast", { hasText: "captured" }).waitFor();
      await page.getByRole("button", { name: /^Notifications/ }).click();
    },
  },
  // The mismatch notice (RAV-138): a session pinned to the web host, then fs01 made Target from the Explorer. fs01 has
  // no session, so the web host's tab stays selected and the pane says so in amber, with New terminal for fs01.
  {
    id: "workspace-terminal-mismatch", path: workspace(H), ready: ".terminal-panel__mismatch", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await page.locator("aside.explorer").getByRole("treeitem", { name: /^fs01/ }).locator(":scope > .explorer__row").click();
    },
  },
  // The mismatch notice follows the active pane (RAV-195). Both sessions pinned to the web host, the split pane's active,
  // then fs01 made Target: fs01 has no session, so the split pane stays active and the notice sits under it alone.
  {
    id: "workspace-terminal-mismatch-split", path: workspace(H), ready: ".split-pane__mismatch", widths: [1100, 1440],
    setup: async (page) => {
      await splitThenTarget(page, "split", "fs01");
    },
  },
  // fs01 made Target first, then the split pane's New terminal pinned to it: the split pane is active and on Target, so
  // no notice, though the main pane's session is the web host's (RAV-195).
  {
    id: "workspace-terminal-split-on-target", path: workspace(H), ready: "role=region[name^='Split pane']", widths: [1100, 1440],
    setup: async (page) => {
      await splitThenTarget(page, "target", "fs01");
    },
  },
  // The same, then the main pane's tab selected: the main pane is active, pinned to the web host, so the notice sits
  // under it, and the split pane, on Target, shows none (RAV-195).
  {
    id: "workspace-terminal-mismatch-main-split", path: workspace(H), ready: ".terminal-panel__mismatch", widths: [1100, 1440],
    setup: async (page) => {
      await splitThenTarget(page, "target", "fs01");
      await page.getByRole("region", { name: "Terminal" }).getByRole("tab").first().click();
    },
  },
  // The split pane (design §2.3, RAV-87): Split pane's New terminal opens a second session pinned to the Target, shown
  // on the right at its default 320px beside the main pane, focused. At 1100 the main pane keeps its 480 first.
  {
    id: "workspace-terminal-split", path: workspace(H), ready: "role=region[name^='Split pane']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await page.getByRole("region", { name: "Terminal" }).getByRole("button", { name: "Split pane" }).click();
      await page.getByRole("menuitem", { name: "New terminal" }).click();
      await page.locator(".split-pane .terminal-view .xterm").waitFor();
    },
  },
  {
    id: "workspace-terminal-maximized", path: workspace(H), ready: "section[aria-label='Terminal'][data-maximized='true']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await focusBody(page);
      await page.keyboard.press("Control+Shift+M");
    },
  },
  // The terminal minimized to its header (design §2.3, Minimized; RAV-219) under the Credentials tab, the Explorer closed
  // with ⌘B: the "Credentials, more room" artboard. The matrix and dock take the editor's height.
  {
    id: "workspace-credentials-room", path: workspace(`${E}/s/credentials`),
    ready: "section[aria-label='Terminal'][data-minimized='true']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await page.getByRole("region", { name: "Terminal" }).getByRole("button", { name: "Minimize terminal" }).click();
      await focusBody(page);
      await page.keyboard.press(`${MOD}+b`);
      await page.locator("aside.explorer").waitFor({ state: "detached" });
    },
  },
  // The Engagement checklist tab (design §5.6), the terminal minimized as on the Checklist artboard: Stuck check and New
  // access, the bar and the sections, and On this checklist from 1100px of page.
  {
    id: "workspace-checklist", path: workspace(`${E}/s/checklist`),
    ready: "section[aria-label='Terminal'][data-minimized='true']", widths: [1100, 1440],
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press("Control+Backquote");
      await page.locator(".terminal-view .xterm").waitFor();
      await page.getByRole("region", { name: "Terminal" }).getByRole("button", { name: "Minimize terminal" }).click();
      await page.getByRole("complementary", { name: "Stuck check" }).getByText(/^\d+ leads?$/).waitFor();
    },
  },
  // The Findings tab (design §5.1): findings and attempts in one scroll pane, ending 24 above the terminal.
  { id: "workspace-findings", path: workspace(`${E}/s/findings`), ready: "role=region[name='Findings and attempts']", widths: [1100, 1440], setup: chromeReady },
  { id: "workspace-finding-tab", path: workspace(`${E}/f/f-3`), ready: "role=tab[name='SNMP community string public'][selected]", widths: [1100, 1440], setup: chromeReady },
  {
    // Host-add (design §6.4): an exam sim's dialog, so Part of the AD set shows with Automatic's rule for a new host.
    id: "host-add", path: workspace(`/e/${AUDIT_IDS.examEngagement}`), ready: "role=dialog[name='Add host'] >> role=radiogroup[name='Part of the AD set']", widths: [1100, 1440], grow: false,
    setup: async (page) => {
      await chromeReady(page);
      await focusBody(page);
      await page.keyboard.press(`${MOD}+KeyN`);
    },
  },
  {
    // Host-edit (design §6.4): a stored-automatic exam host with no domain controller ports open.
    id: "host-edit", path: workspace(`/e/${AUDIT_IDS.examEngagement}/h/h-exam-lnx`),
    ready: "role=dialog[name='Edit host'] >> text=Automatic: off, no domain controller ports open", widths: [1100, 1440], grow: false,
    setup: async (page) => {
      await chromeReady(page);
      await page.getByRole("button", { name: "Edit host" }).click();
    },
  },
  // The status bar (design §1.5–§1.7) on the exam sim, which has every cell: at 1100 the cells drop in their order.
  { id: "workspace-exam-host", path: workspace(EXAM_DC), ready: TIMEBOX, widths: [1100, 1440], setup: chromeReady },
  // The timebox's other states (design §1.6), and LHOST when tun0 differs from Settings.
  {
    id: "workspace-timebox-paused", path: workspace(EXAM_DC), ready: ".status-bar >> role=button[name='Resume timebox']", widths: [1100, 1440],
    setup: async (page) => { await chromeReady(page); await page.locator(".status-bar").getByRole("button", { name: "Pause timebox" }).click(); },
  },
  // The exam's timebox started 3h before AUDIT_NOW and runs 23h 45m.
  { id: "workspace-timebox-over", path: workspace(EXAM_DC), ready: TIMEBOX, widths: [1100, 1440], time: AUDIT_NOW + 22 * HOUR, setup: chromeReady },
  { id: "workspace-timebox-not-started", path: workspace(EXAM_DC), ready: TIMEBOX, widths: [1100, 1440], time: AUDIT_NOW - 4 * HOUR, setup: chromeReady },
  { id: "workspace-lhost-tun0", path: `${workspace(EXAM_DC)}&tun0=10.10.14.7`, ready: ".status-bar >> role=button[name^='LHOST']", widths: [1100, 1440], setup: chromeReady },
];

/** Every screen visual.spec runs: the old shell's, then the workspace shell's. */
export const VISUAL_SCREENS: Screen[] = [...SCREENS, ...WORKSPACE_SCREENS];

