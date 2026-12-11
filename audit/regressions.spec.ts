import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { AUDIT_NOTE_IDS, AUDIT_NOW, FIXTURES } from "../src/audit/fixtures";
import { MEANS_HEADER } from "../src/engines/manual/lookup";
import { AUDIT_PNGS } from "../src/audit/images";
import { caretAtEnd, garnetOutput, LOG_ENTRY_HTTP, openGarnet, openReportItem, openReportPart, pasteImage, SCREENS } from "./screens";

// Hard regressions: unlike the audit checks, these fail the run.

/**
 * Waits for the app shell: the title bar's Search button, which is up only past the vault gate, where ⌘K is bound.
 * Its accessible name is exactly "Search" (the ⌘K key cap is aria-hidden). It's matched exactly because a looser
 * /Search/ also matches command copy buttons, such as "Copy command: Search the disk for …" on a host page.
 */
async function waitForShell(page: Page) {
  await page.getByRole("button", { name: "Search", exact: true }).waitFor();
}

test("an active card's tooltip spans sit above its link's layer, and a click on one still opens the card (RAV-236)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.install({ time: AUDIT_NOW });
  await page.goto("/");
  await waitForShell(page);
  // Fabrikam's card: the lab, active last, is the Resume box's, so it has no card (design §4.3).
  const card = page.locator(".active-card").filter({ hasText: "Fabrikam Inc" });
  const scope = card.locator(".engagement-progress__scope");
  const subLabel = card.getByText("Fabrikam Inc");
  // What the pointer hits at each span's centre: the span itself (so its title tooltip shows), not the name's link.
  for (const span of [scope, subLabel]) {
    const box = (await span.boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest("[title]")?.getAttribute("title") ?? null,
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(hit, "the span under the pointer keeps its own tooltip").toBe(await span.getAttribute("title"));
  }
  expect(await scope.getAttribute("title")).toBe("10.70.8.0/24");
  // Away from the spans, the card's empty space is the link: no tooltip at all, not the name's.
  const cardBox = (await card.boundingBox())!;
  const empty = await page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x!, y!);
      return { link: !!el?.closest("a"), title: el?.closest("[title]")?.getAttribute("title") ?? null };
    },
    [cardBox.x + cardBox.width - 24, cardBox.y + cardBox.height / 2],
  );
  expect(empty).toEqual({ link: true, title: null });
  await scope.click();
  await expect(page).toHaveURL(/\/e\/e-client/);
});

for (const path of ["/arsenal", "/"]) {
  test(`search from ${path}: the field stays usable next to a long engagement name`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.clock.install({ time: AUDIT_NOW });
    await page.goto(path);
    await waitForShell(page);
    await page.keyboard.press("Meta+K");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    const bar = dialog.getByRole("search");
    const input = dialog.getByRole("combobox", { name: "Search" });

    // The input keeps most of the bar; the host chip never covers it.
    const barBox = (await bar.boundingBox())!;
    const inputBox = (await input.boundingBox())!;
    expect(inputBox.width).toBeGreaterThan(barBox.width * 0.5);

    // Clicking where you type lands in the search field, not the host chip (which has no overlay and no Tab stop).
    await page.mouse.click(inputBox.x + inputBox.width / 2, inputBox.y + inputBox.height / 2);
    await expect(input).toBeFocused();

    // Results are selectable: typing filters, ArrowDown moves the selection, the preview follows.
    await input.fill("nmap");
    const options = dialog.getByRole("listbox", { name: "Results" }).getByRole("option");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    const before = await dialog.locator("pre").textContent();
    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(dialog.locator("pre")).not.toHaveText(before ?? "");
  });
}

// A scroll pane must keep every focusable (plus a 2px focus outline) inside its client box:
// clipped outlines and controls under the overlay scrollbar are both caught here.
const PANE_CHECK = `(() => {
  const bad = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  // Inside the host page's container (or the finding split's, which takes the same name), whatever class declares it.
  const inHost = (el) => { for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).containerName === "host") return true; return false; };
  const focusables = document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
  for (const el of focusables) {
    if (!visible(el)) continue;
    let pane = el.parentElement;
    while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    if (!pane || pane === document.body) continue;
    // Overlay scrollbars (macOS WKWebView) reserve no gutter: the pane itself must pad the right edge.
    if (inHost(pane) && parseFloat(getComputedStyle(pane).paddingRight) < 12) bad.push("padding-right < 12px: " + (pane.getAttribute("aria-label") || pane.className.slice(0, 40)));
    const p = pane.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const left = p.left + pane.clientLeft;
    const right = left + pane.clientWidth;
    if (r.left - 2 < left - 0.5 || r.right + 2 > right + 0.5) {
      bad.push((el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40) + " in " + (pane.getAttribute("aria-label") || pane.className.slice(0, 40)));
    }
  }
  return bad;
})()`;

test("scroll panes never clip focus or hide controls under the scrollbar", async ({ page }) => {
  await page.clock.install({ time: AUDIT_NOW });
  const ready = async (path: string, width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    await waitForShell(page);
  };

  for (const width of [1280, 900]) {
    await ready("/e/e-exam/h/h-exam-ms01", width);
    await page.getByRole("button", { name: "Edit who am I" }).waitFor();
    expect(await page.evaluate(PANE_CHECK), `ms01 at ${width}`).toEqual([]);

    await page.getByRole("button", { name: "Edit who am I" }).click();
    const input = page.getByRole("textbox", { name: "User", exact: true });
    await input.focus();
    const fits = await input.evaluate((el) => {
      let pane = el.parentElement;
      while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
      const p = pane!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const left = p.left + pane!.clientLeft;
      return r.left - 2 >= left - 0.5 && r.right + 2 <= left + pane!.clientWidth + 0.5;
    });
    expect(fits, `who am I input at ${width}`).toBe(true);
  }

  await ready("/e/e-lab/h/h-web", 1280);
  await page.keyboard.press("f");
  await page.getByRole("region", { name: "Finding" }).waitFor();
  expect(await page.evaluate(PANE_CHECK), "finding split").toEqual([]);
  // RAV-300: the panes keep their 12 by pulling out 8, so the rows and fields still end 4 inside their columns.
  const ends = await page.evaluate(() =>
    ([[".finding-split__context", ".split-left-pane__panel"], [".finding-split__editor", ".finding-editor__body"]] as const).map(([sel, pane]) => {
      // The column's own track: its box less the 8 it pads back.
      const col = document.querySelector(sel)!;
      const track = col.getBoundingClientRect().right - parseFloat(getComputedStyle(col).paddingRight);
      return Math.round(track - document.querySelector(pane)!.firstElementChild!.getBoundingClientRect().right);
    }),
  );
  expect(ends, "finding split: content ends 4 inside each column").toEqual([4, 4]);

  // The step picker's list is a scroll pane too.
  await page.getByRole("button", { name: "Add step" }).click();
  const picker = page.getByRole("group", { name: "Reproduction steps section" });
  const candidate = picker.locator("ul button[aria-label^='Add ']").first();
  await candidate.waitFor();
  // The candidate list is its own scroll pane inside the picker, and PANE_CHECK covers its rows.
  const pane = await candidate.evaluate((el, group) => {
    let p = el.parentElement;
    while (p && !/auto|scroll/.test(getComputedStyle(p).overflowY)) p = p.parentElement;
    return { found: !!p && document.querySelector(group)!.contains(p), padRight: p ? parseFloat(getComputedStyle(p).paddingRight) : 0 };
  }, "[aria-label='Reproduction steps section']");
  expect(pane, "step picker list is a scroll pane").toEqual({ found: true, padRight: expect.any(Number) });
  expect(pane.padRight).toBeGreaterThanOrEqual(12);
  expect(await page.evaluate(PANE_CHECK), "finding split with the step picker open").toEqual([]);
});

// Host page, finding split and sidebar (redesign).

const LAB_HOST = "/e/e-lab/h/h-web";
const WEB_SHORT = "web-portal-dmz-frontend-01";

/** Opens a path at a width with a frozen clock and waits for the app shell. */
async function open(page: Page, path: string, width: number, height = 900) {
  await page.clock.install({ time: AUDIT_NOW });
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await waitForShell(page);
}

test("host page never scrolls sideways", async ({ page }) => {
  for (const width of [800, 900, 1024, 1280, 1440]) {
    await open(page, LAB_HOST, width);
    await page.getByRole("tab", { name: "Next" }).waitFor();
    const r = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
      outside: [...document.querySelectorAll('[role="tab"]')]
        .map((t) => ({ name: (t.textContent ?? "").trim(), r: t.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.left < 0 || r.right > window.innerWidth))
        .map(({ name }) => name),
    }));
    expect(r.scroll, `scrollWidth at ${width}`).toBeLessThanOrEqual(r.inner);
    expect(r.outside, `tabs outside the viewport at ${width}`).toEqual([]);
  }
});

test("credentials notice stays one line", async ({ page }) => {
  await open(page, LAB_HOST, 900);
  await page.getByRole("tab", { name: "Next" }).click();
  await page.getByRole("button", { name: "Full checklist" }).click();
  const notice = page.getByText(/New credentials since done/).first();
  await notice.waitFor();
  const { height, lineHeight } = await notice.evaluate((el) => {
    const s = getComputedStyle(el);
    const fs = parseFloat(s.fontSize);
    return { height: el.getBoundingClientRect().height, lineHeight: s.lineHeight === "normal" ? fs * 1.2 : parseFloat(s.lineHeight) };
  });
  expect(height).toBeLessThanOrEqual(2 * lineHeight);
});

test("add finding opens beside the log", async ({ page }) => {
  await open(page, LAB_HOST, 1280);
  await page.getByRole("tab", { name: "Next" }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("f");
  const finding = page.getByRole("region", { name: "Finding" });
  await finding.waitFor();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const logTab = page.getByRole("tab", { name: "Log" });
  await expect(logTab).toBeVisible();
  await logTab.click();

  const steps = page.getByRole("list", { name: "Reproduction steps" }).getByRole("listitem");
  await expect(steps).toHaveCount(0);
  await page.getByRole("tabpanel", { name: "Log" }).getByRole("button", { name: /^Add .* as a step$/ }).first().click();
  await expect(steps).toHaveCount(1);

  await finding.getByRole("textbox", { name: "Title" }).fill("Kept title");
  await page.keyboard.press("Escape");
  await expect(finding).toHaveCount(0);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("f");
  await expect(page.getByRole("region", { name: "Finding" }).getByRole("textbox", { name: "Title" })).toHaveValue("Kept title");
});

test("finding services are the selected hosts' only", async ({ page }) => {
  await open(page, LAB_HOST, 1280);
  await page.getByRole("tab", { name: "Next" }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("f");
  const finding = page.getByRole("region", { name: "Finding" });
  await finding.waitFor();
  const services = finding.getByRole("group", { name: "Affected services" });
  await services.waitFor();
  await expect(services.getByText(/dc01/i)).toHaveCount(0);
  await expect(services.getByRole("button").first()).toBeVisible();
});

test("sidebar collapses without sideways scroll and shows IPs", async ({ page }) => {
  await open(page, LAB_HOST, 1280);
  await page.getByRole("tab", { name: "Next" }).waitFor();
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const hostRows = page.locator('nav a[href*="/h/"]');

  await page.keyboard.press("Meta+B");
  await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
  expect(await fits(), "collapsed").toBe(true);

  await page.keyboard.press("Meta+B");
  await page.getByRole("button", { name: "Collapse sidebar" }).waitFor();
  expect(await fits(), "expanded").toBe(true);
  const rows = await hostRows.evaluateAll((els) =>
    els.map((a) => ({ text: (a.textContent ?? "").trim(), title: a.getAttribute("title") ?? "" })),
  );
  // One row per e-lab host in the fixtures, each showing its short name and its own IP.
  const ips: Record<string, string> = Object.fromEntries(
    FIXTURES.hosts.filter((h) => h.engagementId === "e-lab").map((h) => [h.name.split(".")[0], h.ip ?? ""]),
  );
  expect(rows).toHaveLength(Object.keys(ips).length);
  for (const r of rows) {
    const short = Object.keys(ips).find((n) => r.text.includes(n));
    expect(short, `row "${r.text}" shows a known short name`).toBeDefined();
    expect(r.text, `row ${short} shows its IP`).toContain(ips[short!]);
    expect(r.text, "no clipped host name").not.toMatch(/^web-fin…/);
    expect(r.text, "short name, not the FQDN").not.toContain(".dmz.finance");
  }
  expect(rows.some((r) => r.text.includes(WEB_SHORT))).toBe(true);
});

test("rail: 32px section boxes on the host glyphs' centre line, names inside the rail", async ({ page }) => {
  for (const width of [900, 1280]) {
    await open(page, LAB_HOST, width);
    await page.getByRole("tab", { name: "Next" }).waitFor();
    if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.keyboard.press("Meta+B");
    await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
    const nav = page.getByRole("navigation", { name: "Engagement" });
    // The rail is 56px including its 1px hairline; let the width transition settle.
    await expect.poll(async () => (await nav.boundingBox())!.width).toBe(55);
    const geo = await nav.evaluate((el) => {
      const rail = el.getBoundingClientRect();
      const box = (e: Element) => e.getBoundingClientRect();
      const cx = (r: DOMRect) => r.left + r.width / 2;
      const sections = [...el.querySelectorAll('a:not([href*="/h/"])')].map(box);
      const hosts = [...el.querySelectorAll('a[href*="/h/"]')];
      const glyphs = hosts.map((a) => box(a.firstElementChild!));
      const labels = hosts.map((a) => a.querySelector("span[aria-hidden]")!);
      return {
        railCx: cx(rail), railRight: rail.right,
        sections: sections.map((r) => ({ w: r.width, h: r.height, cx: cx(r), top: r.top })),
        glyphCx: glyphs.map(cx),
        hostRight: hosts.map((a) => box(a).right),
        labelFits: labels.map((l) => l.scrollWidth <= l.clientWidth + 0.5 && box(l).right <= rail.right),
      };
    });
    // One box per engagement section (seven since Network).
    expect(geo.sections).toHaveLength(7);
    for (const s of geo.sections) {
      expect(s.w, `${width}: section box width`).toBe(32);
      expect(s.h, `${width}: section box height`).toBe(32);
      expect(Math.abs(s.cx - geo.railCx), `${width}: section centred in the rail`).toBeLessThanOrEqual(0.5);
    }
    for (let i = 1; i < geo.sections.length; i++)
      expect(geo.sections[i].top - geo.sections[i - 1].top, `${width}: section pitch`).toBeGreaterThanOrEqual(36);
    expect(geo.glyphCx.length).toBeGreaterThan(0);
    for (const g of geo.glyphCx) expect(Math.abs(g - geo.sections[0].cx), `${width}: host glyph on the section centre line`).toBeLessThanOrEqual(0.5);
    for (const r of geo.hostRight) expect(r, `${width}: host row inside the rail`).toBeLessThanOrEqual(geo.railRight);
    expect(geo.labelFits.every(Boolean), `${width}: rail host names fit`).toBe(true);
  }
});

test("log rows on a host page have no chip for that host", async ({ page }) => {
  await open(page, LAB_HOST, 1280);
  await page.getByRole("tab", { name: "Log" }).click();
  const rows = page.getByRole("tabpanel", { name: "Log" }).locator("button[aria-expanded]");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(3);
  // Host names load after the rows; wait for the sidebar host row before asserting zero.
  await expect(page.getByRole("navigation", { name: "Engagement" }).getByText(WEB_SHORT).first()).toBeVisible();
  await expect(rows.filter({ hasText: WEB_SHORT })).toHaveCount(0);

  // Positive control: the engagement Log shows that host's chip on the same entries.
  await page.goto("/e/e-lab/s/log");
  const all = page.getByRole("region", { name: "Log" }).locator("button[aria-expanded]");
  await expect(all.first()).toBeVisible();
  await expect(all.filter({ hasText: WEB_SHORT }).first(), "engagement Log has chips for the web host").toBeVisible();
});

test("post-foothold facts show without scrolling", async ({ page }) => {
  await open(page, "/e/e-exam/h/h-exam-ms01", 1280);
  for (const text of ["Who am I", "SeImpersonatePrivilege (potato)"]) {
    const el = page.getByText(text).first();
    await el.waitFor();
    const box = await el.boundingBox();
    expect(box && box.y >= 0 && box.y + box.height <= 900, `${text} is inside the 900px viewport`).toBe(true);
    // In the viewport is not enough: it must not be clipped inside a scroll pane either.
    const inPane = await el.evaluate((node) => {
      const r = node.getBoundingClientRect();
      for (let a = node.parentElement; a; a = a.parentElement) {
        if (!/^(auto|scroll)$/.test(getComputedStyle(a).overflowY)) continue;
        const p = a.getBoundingClientRect();
        // The client rect: inside the borders, without a horizontal scrollbar.
        const top = p.top + a.clientTop;
        const bottom = top + a.clientHeight;
        const left = p.left + a.clientLeft;
        const right = left + a.clientWidth;
        return { ok: r.top >= top && r.bottom <= bottom && r.left >= left && r.right <= right, pane: { top, bottom, left, right }, el: { top: r.top, bottom: r.bottom, left: r.left, right: r.right } };
      }
      return { ok: true, pane: null, el: null };
    });
    expect(inPane.ok, `${text} is inside its scroll pane: ${JSON.stringify(inPane)}`).toBe(true);
  }
});

// Arsenal reference round.

const FS01 = "/e/e-lab/h/h-fs01";

test("host picker is a Tab stop", async ({ page }) => {
  await open(page, FS01, 1280);
  await page.keyboard.press("Meta+K");
  const search = page.getByRole("dialog").getByRole("combobox", { name: "Search" });
  await search.waitFor();
  await search.fill("smb");
  const chip = page.getByRole("button", { name: /^Fill for host/ });
  await expect(chip).not.toHaveAttribute("tabindex", "-1");
  let reached = false;
  for (let i = 0; i < 8 && !reached; i++) {
    await page.keyboard.press("Tab");
    reached = await chip.evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);
  // Triage 8e: the focused picker shows a ring (it used to be an opacity-0 native select with no visible focus).
  const ring = await chip.evaluate((el) => {
    const s = getComputedStyle(el);
    return { visible: s.opacity !== "0" && s.visibility !== "hidden", outline: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 1 };
  });
  expect(ring).toEqual({ visible: true, outline: true });
});

test("Enter in the drawer copies", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, FS01, 1280);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("a");
  const input = page.locator("input[aria-label='Search the Arsenal']");
  await input.fill("smb");
  await page.getByRole("listbox", { name: "Arsenal results" }).getByRole("option").first().waitFor();
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("10.10.20.21");
  await expect(page.getByText(/^Copied for fs01/)).toBeVisible();
});

async function holdBack(page: Page, context: import("@playwright/test").BrowserContext) {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, FS01, 1280);
  await page.keyboard.press("Meta+K");
  await page.getByRole("combobox", { name: "Search" }).fill("several ports");
  await page.getByRole("option", { name: /Listen on several ports at once/ }).waitFor();
  // A sentinel, so "not copied" cannot pass on an empty or stale clipboard.
  await page.evaluate(() => navigator.clipboard.writeText("SENTINEL"));
  await page.keyboard.press("Enter");
  await expect(page.getByText("{SECOND_LPORT} not filled. Press ↵ again to copy anyway")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Value for SECOND_LPORT" })).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SENTINEL");
}

test("copy guard focuses the first unfilled field, and a second Enter copies anyway", async ({ page, context }) => {
  await holdBack(page, context);
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("{SECOND_LPORT}");
});

test("copy guard: filling the field then Enter copies the filled command", async ({ page, context }) => {
  await holdBack(page, context);
  await page.keyboard.type("5555");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("4444,5555");
});

test("browse pane 3: a held-back copy focuses the field, and Enter copies the filled command", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/arsenal", 1280);
  await page.locator("input[aria-label='Search the Arsenal']").fill("several ports");
  await page.getByRole("option", { name: /Listen on several ports at once/ }).first().waitFor();
  await page.keyboard.press("Enter");
  await page.evaluate(() => navigator.clipboard.writeText("SENTINEL"));
  await page.keyboard.press("c");
  const field = page.getByRole("combobox", { name: "Value for SECOND_LPORT" });
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SENTINEL");
  await page.keyboard.type("5555");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(",5555");
});

test("lateral movement finds Pivoting", async ({ page }) => {
  await open(page, "/arsenal", 1280);
  await page.locator("input[aria-label='Search the Arsenal']").fill("lateral movement");
  // A search turns the tree into the hit list, grouped by category.
  const pivoting = page.getByRole("listbox", { name: "Arsenal results" }).getByRole("group", { name: "Pivoting" });
  await expect(pivoting).toBeVisible();
  await expect(pivoting.getByRole("option").first()).toBeVisible();
});

test("browse never shows 'Pick a card.'", async ({ page }) => {
  await page.goto("/arsenal");
  await page.getByRole("tree", { name: "Categories" }).waitFor();
  // Wait for the reading pane to show a card before asserting the empty-state text is absent.
  await expect(page.getByRole("region", { name: "Reading" }).getByRole("heading").first()).toBeVisible();
  await expect(page.getByText("Pick a card.")).toHaveCount(0);
});

test("TokenInput suggestions stay inside the palette", async ({ page }) => {
  for (const width of [900, 1280]) {
    await open(page, FS01, width);
    await page.keyboard.press("Meta+K");
    const dialog = page.getByRole("dialog");
    await page.getByRole("combobox", { name: "Search" }).fill("psexec");
    await page.getByRole("combobox", { name: "Value for TARGET_IP" }).focus();
    const list = dialog.getByRole("listbox", { name: "Suggestions for TARGET_IP" });
    await list.waitFor();
    const box = (await list.boundingBox())!;
    const dlg = (await dialog.boundingBox())!;
    expect(box.x, `list left edge at ${width}`).toBeGreaterThanOrEqual(dlg.x);
    expect(box.x + box.width, `list right edge at ${width}`).toBeLessThanOrEqual(dlg.x + dlg.width);
    expect(box.y, `list top at ${width}`).toBeGreaterThanOrEqual(dlg.y);
    expect(box.y + box.height, `list bottom at ${width}`).toBeLessThanOrEqual(dlg.y + dlg.height);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
});

test("⌘K's body scrolls when the panel would pass the window's height less 27 (design §6.3)", async ({ page }) => {
  // The workspace shell, whose chrome bar field the panel drops from; it has no title bar Search button to wait for.
  await page.clock.install({ time: AUDIT_NOW });
  await page.setViewportSize({ width: 1100, height: 240 });
  await page.goto(`${FS01}?workspace`);
  await page.locator(".chrome-bar").getByRole("button", { name: "Search commands, cards, this engagement, the Manual" }).click();
  await page.getByRole("combobox", { name: "Search" }).fill("several ports");
  const panel = page.getByRole("dialog", { name: "Search" });
  const body = panel.locator("[data-popup-bounds]");
  await panel.getByRole("group", { name: /^Command: / }).waitFor();
  const box = (await panel.boundingBox())!;
  expect(box.height, "panel height").toBeLessThanOrEqual(240 - 27 + 1);
  const { client, scroll } = await body.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
  expect(scroll, "body content taller than the body").toBeGreaterThan(client);
  // The last fill field can be reached: the body scrolls to it, nothing clips it.
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const field = panel.locator(".fill-bar__input").last();
  const f = (await field.boundingBox())!;
  expect(f.y + f.height, "last fill field inside the panel").toBeLessThanOrEqual(box.y + box.height);
});

test("the credential list in ⌘K stays inside the dialog", async ({ page }) => {
  for (const width of [900, 1280]) {
    await open(page, FS01, width);
    await page.keyboard.press("Meta+K");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Search" }).waitFor();
    await page.keyboard.press("Alt+KeyC");
    const list = dialog.getByRole("listbox", { name: /Fill with credential/ });
    await list.waitFor();
    const box = (await list.boundingBox())!;
    const dlg = (await dialog.boundingBox())!;
    expect(box.x, `list left edge at ${width}`).toBeGreaterThanOrEqual(dlg.x);
    expect(box.x + box.width, `list right edge at ${width}`).toBeLessThanOrEqual(dlg.x + dlg.width);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
});

// Arsenal layout: the drawer keeps a steady split, and no Arsenal pane scrolls sideways or clips focus.

/** Every scroll pane under `root` with its sideways overflow, and focusables (plus a 2px outline) outside their pane. */
const ARSENAL_PANES = (root: string) => `(() => {
  const bad = [];
  const scope = document.querySelector(${JSON.stringify(root)});
  const panes = [...scope.querySelectorAll("*")].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) || /auto|scroll/.test(getComputedStyle(e).overflowX));
  // A [data-scroll-x] row scrolls sideways on purpose (the card's contents strip).
  for (const p of panes) if (!p.hasAttribute("data-scroll-x") && p.scrollWidth > p.clientWidth + 1) bad.push("sideways: " + (p.getAttribute("aria-label") || p.className.slice(0, 40)) + " " + p.scrollWidth + ">" + p.clientWidth);
  for (const p of panes) {
    if (!/auto|scroll/.test(getComputedStyle(p).overflowY)) continue;
    // Overlay scrollbars (macOS WKWebView) reserve no gutter: a pane with controls pads its right edge.
    if (p.scrollHeight > p.clientHeight + 1 && p.querySelector("button, input") && parseFloat(getComputedStyle(p).paddingRight) < 12) bad.push("padding-right < 12px: " + (p.getAttribute("aria-label") || p.className.slice(0, 40)));
  }
  const focusables = scope.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
  for (const el of focusables) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || el.closest("[data-scroll-x]")) continue;
    let pane = el.parentElement;
    while (pane && pane !== scope.parentElement && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
    if (!pane || pane === scope.parentElement) continue;
    const p = pane.getBoundingClientRect();
    const left = p.left + pane.clientLeft;
    const right = left + pane.clientWidth;
    if (r.left - 2 < left - 0.5 || r.right + 2 > right + 0.5) bad.push("clipped: " + (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40));
  }
  return bad;
})()`;

test("drawer: a long command never squeezes the list or hides its fields, and the split never moves", async ({ page }) => {
  await open(page, FS01, 1280);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("a");
  const aside = page.locator("aside[aria-label='Arsenal']");
  await page.locator("input[aria-label='Search the Arsenal']").fill("library");
  const options = aside.getByRole("listbox", { name: "Arsenal results" }).getByRole("option");
  await options.first().waitFor();
  const listPane = aside.locator("#arsenal-results").locator("..");
  const heights = new Set<number>();
  const n = Math.min(await options.count(), 8);
  let sawLong = false;
  for (let i = 0; i < n; i++) {
    if (i > 0) await page.keyboard.press("ArrowDown");
    heights.add(Math.round((await listPane.boundingBox())!.height));
    if (/Create the \.Library-ms file/.test((await options.nth(i).textContent()) ?? "")) {
      sawLong = true;
      // Every field of the long command can be scrolled to and seen inside the drawer.
      const fields = aside.getByRole("combobox", { name: /^Value for / });
      for (let f = 0; f < (await fields.count()); f++) {
        await fields.nth(f).scrollIntoViewIfNeeded();
        await expect(fields.nth(f)).toBeInViewport();
      }
    }
  }
  expect(sawLong, "the long command was among the results").toBe(true);
  expect([...heights], "list height is the same for every selection").toHaveLength(1);
  expect([...heights][0]).toBeGreaterThanOrEqual(300);
  expect(await page.evaluate(ARSENAL_PANES("aside[aria-label='Arsenal']"))).toEqual([]);
});

test("browse: no pane scrolls sideways or clips focus, and each column scrolls on its own", async ({ page }) => {
  for (const width of [1280, 1100, 900]) {
    await open(page, "/arsenal", width);
    const reading = page.getByRole("region", { name: "Reading" });
    await reading.getByRole("heading").first().waitFor();
    await page.locator("input[aria-label='Search the Arsenal']").fill("library");
    await page.getByRole("option", { name: /Library-ms/ }).first().click();
    await reading.getByRole("heading", { name: /Library/ }).first().waitFor();
    expect(await page.evaluate(ARSENAL_PANES("[data-arsenal-browse]")), `panes at ${width}`).toEqual([]);

    // The whole card: blocks, fill fields, and no strip of block names over them (design §5.4).
    await reading.getByRole("button", { name: /^From card / }).click();
    await reading.getByRole("article").first().waitFor();
    expect(await page.evaluate(ARSENAL_PANES("[data-arsenal-browse]")), `card panes at ${width}`).toEqual([]);
    await expect(reading.locator("article nav[aria-label='On this card']")).toHaveCount(0);
    // The card scrolls under the Fills row, which never moves.
    const fills = page.locator("[data-fills-row]");
    const before = (await fills.boundingBox())!.y;
    await reading.evaluate((el) => el.scrollTo(0, 400));
    expect((await fills.boundingBox())!.y, `Fills row at ${width}`).toBe(before);
  }
});

test("a [[link]] in a note opens its card, in browse and in the drawer", async ({ page }) => {
  await open(page, "/arsenal", 1280);
  const reading = page.getByRole("region", { name: "Reading" });
  await page.locator("input[aria-label='Search the Arsenal']").fill("full tcp scan of a target list");
  await page.getByRole("option", { name: /Full TCP scan of a target list/ }).first().click();
  const link = reading.getByRole("button", { name: "Host-Discovery" });
  await expect(link).toBeVisible();
  await expect(reading.getByText(/\[\[/)).toHaveCount(0);
  await link.click();
  await expect(reading.getByRole("heading", { name: "Host Discovery" })).toBeVisible();

  await open(page, FS01, 1280);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("a");
  await page.locator("input[aria-label='Search the Arsenal']").fill("full tcp scan of a target list");
  await page.getByRole("option", { name: /Full TCP scan of a target list/ }).first().waitFor();
  await page.keyboard.press("ArrowRight");
  const aside = page.locator("aside[aria-label='Arsenal']");
  await aside.getByRole("button", { name: "Host-Discovery" }).click();
  await expect(aside.getByRole("heading", { name: "Host Discovery" })).toBeVisible();
});

test("jumping to a block from On this card leaves its outline inside the card column", async ({ page }) => {
  for (const width of [1280, 900]) {
    await open(page, "/arsenal", width);
    const reading = page.getByRole("region", { name: "Reading" });
    await page.locator("input[aria-label='Search the Arsenal']").fill("library");
    await page.getByRole("option", { name: /Library-ms/ }).first().click();
    await reading.getByRole("button", { name: /^From card / }).click();
    // From 1100px the aside lists the card; narrower, the disclosure at the top of the card does.
    const aside = page.getByRole("complementary", { name: "Outline" }).getByRole("navigation", { name: "On this card" });
    let outline = aside;
    if (!(await aside.isVisible())) {
      await reading.getByRole("button", { name: /^On this card/ }).click();
      outline = reading.getByRole("navigation", { name: "On this card" });
    }
    await outline.waitFor();
    for (const i of [1, 3]) {
      await outline.getByRole("button").nth(i).click();
      await page.waitForTimeout(600);
      const block = reading.locator("[data-block]:focus");
      await expect(block).toHaveCount(1);
      await expect(outline.getByRole("button").nth(i)).toHaveAttribute("aria-current", "location");
      const [pane, b] = await Promise.all([reading.boundingBox(), block.boundingBox()]);
      // The focus ring stands 6px clear of the block and is 1px wide: it must start inside the pane.
      expect(b!.y - 7, `block ${i} at ${width}`).toBeGreaterThanOrEqual(pane!.y);
    }
  }
});

// The Arsenal tab in the workspace (design §5.4, RAV-116): the long library tree and the card column scroll inside their
// own panes; the window and the frame never do, whether the owner wheels over them, jumps from On this card, or leaves a
// search for a card's command (which focuses its block).
test("workspace Arsenal tab: only its panes scroll, never the window or the frame", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace&library=synthetic");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("a");
  const tree = page.getByRole("tree", { name: "Categories" });
  const category = tree.getByRole("treeitem", { name: /^PrivEsc Linux/ });
  if ((await category.getAttribute("aria-expanded")) !== "true") await category.click();
  await tree.getByRole("treeitem", { name: "Sudo rights" }).click();
  await page.getByRole("article", { name: "Sudo rights" }).waitFor();
  const panes = ["arsenal-tree", "arsenal-browse__results", "arsenal-browse__pane", "arsenal-browse__aside"];
  const still = async (label: string) => {
    const moved = await page.evaluate((own) => ({
      window: window.scrollY !== 0 || document.documentElement.scrollHeight > window.innerHeight,
      others: [document.documentElement, document.body, ...document.querySelectorAll<HTMLElement>("*")]
        .filter((e) => (e.scrollTop > 0 || e.scrollLeft > 0) && !own.some((c) => e.classList.contains(c)))
        .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]}`),
    }), panes);
    expect(moved.window, `${label}: the window never scrolls`).toBe(false);
    expect(moved.others, `${label}: only the Arsenal's panes scroll`).toEqual([]);
  };
  await page.mouse.move(450, 600);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 2000);
  await page.mouse.move(900, 600);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(300);
  await still("wheel over the tree and the card");
  const outline = page.getByRole("complementary", { name: "Outline" });
  for (const entry of [/Run it as root/, /Also in Raven/]) {
    await outline.getByRole("button", { name: entry }).click();
    await page.waitForTimeout(600);
    await still(`jump to ${entry.source}`);
  }
  await page.getByRole("textbox", { name: "Search the Arsenal" }).fill("getcap");
  await page.getByRole("option", { name: /Binaries with capabilities/ }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("article", { name: "Capabilities" }).waitFor();
  await page.waitForTimeout(600);
  await still("Esc to a card's command");
});

// ---------------------------------------------------------------- interpreters and the save summary

const NXC_PASTE = [
  "$ nxc smb 10.10.20.10 -u zoe omar -p 'Synth123!' 'Guess1' --continue-on-success",
  "SMB  10.10.20.10  445  DC01  [+] acme.corp\\zoe:Synth123! (Pwn3d!)",
  "SMB  10.10.20.10  445  DC01  [-] acme.corp\\omar:Guess1 STATUS_LOGON_FAILURE",
].join("\n");

/** Opens the capture sheet on a host page, pastes `text` and saves with the Save button. */
async function captureAndSave(page: Page, text: string) {
  await page.keyboard.press("l");
  const paste = page.getByRole("textbox", { name: "Paste" });
  await paste.waitFor();
  await paste.fill(text);
  await page.getByRole("button", { name: /^Save/ }).click();
}

test("saving nxc spray output shows the win in the toast and the Extracted line, and Undo removes the credential", async ({ page }) => {
  await open(page, "/e/e-lab/h/h-dc01", 1280);
  await captureAndSave(page, NXC_PASTE);
  const toast = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Close summary" }) });
  await expect(toast.getByText(/zoe:Synth123! works on SMB/)).toBeVisible();

  // The new entry's own Extracted line shows without a reload.
  await page.getByRole("tab", { name: "Log" }).click();
  await page.getByRole("button", { name: /nxc/ }).first().click();
  const extracted = page.getByRole("button", { name: /Extracted: zoe:Synth123! works on SMB/ });
  await expect(extracted).toBeVisible();

  // Navigating inside the app keeps the fake backend's state (a reload would restore the fixtures).
  const credentialsNav = page.getByRole("link", { name: "Credentials", exact: true });
  await credentialsNav.click();
  await expect(page.getByText("Synth123!").first()).toBeVisible();

  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(toast).toBeHidden();
  await expect(page.getByText("Synth123!")).toHaveCount(0);
});

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("the toast never covers the capture Save button", async ({ page }) => {
  for (const width of [900, 1280]) {
    await open(page, "/e/e-lab/h/h-dc01", width);
    await captureAndSave(page, NXC_PASTE);
    const toast = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Close summary" }) });
    await toast.waitFor();
    await toast.hover(); // hovering holds the toast open while the boxes are measured
    const toastBox = (await toast.boundingBox())!;

    await page.keyboard.press("l");
    const save = page.getByRole("button", { name: /^Save/ });
    await save.waitFor();
    expect(overlaps(toastBox, (await save.boundingBox())!), `toast over Save at ${width}`).toBe(false);
    await page.keyboard.press("Escape");
  }
});

test("tried pairs render muted in the test matrix with no sideways scroll", async ({ page }) => {
  for (const width of [900, 1280]) {
    await open(page, "/e/e-lab/s/credentials", width);
    const tried = page.locator("tr[data-tried]");
    await tried.first().waitFor();
    await expect(tried.first()).toContainText("omar");
    await expect(tried.first()).toContainText("tried");
    await expect(tried.first()).toHaveClass(/test-grid__row--tried/); // muted (TestGrid.scss)
    await expect(tried.first().getByRole("img", { name: /failed \(tried\)/ }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `the page scrolls sideways at ${width}`).toBe(true);
  }
});

// ---------------------------------------------------------------- Payloads

const IIS = "/e/e-pay/h/h-pay-iis";
const PG = "/e/e-pay/h/h-pay-pg";
const PAYLOADS_WIDTHS = [900, 1100, 1280, 1440];
const DRAWER = "aside[aria-label='Payloads']";
const WORKBENCH = "main[aria-label='Payloads']";

/**
 * Controls cut off by an ancestor that hides overflow (a tab row, a chip row), or poking out of the view itself.
 * ARSENAL_PANES only looks at scroll panes; this catches `overflow: hidden` rows and grid tracks wider than the view.
 */
const CLIPPED = (root: string) => `(() => {
  const bad = [];
  const scope = document.querySelector(${JSON.stringify(root)});
  const s = scope.getBoundingClientRect();
  for (const el of scope.querySelectorAll('button, input, [role="tab"], [role="option"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const name = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40);
    if (r.left < s.left - 0.5 || r.right > s.right + 0.5) { bad.push("outside the view: " + name); continue; }
    for (let a = el.parentElement; a && a !== scope.parentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const p = a.getBoundingClientRect();
      const left = p.left + a.clientLeft;
      if (r.left < left - 0.5 || r.right > left + a.clientWidth + 0.5) { bad.push("clipped: " + name); break; }
    }
  }
  return bad;
})()`;

/**
 * The context chips whose value is cut short (an ellipsis): OS, paste context and port must always read in full.
 * Each of the three must exist, so a renamed or missing chip fails instead of passing with nothing to check.
 */
async function truncatedChips(aside: import("@playwright/test").Locator) {
  const chips = aside.getByRole("button", { name: /^(OS|Paste into|Port): / });
  const names = await chips.evaluateAll((els) => els.map((c) => (c.getAttribute("aria-label") ?? "").split(":")[0]));
  const missing = ["OS", "Paste into", "Port"].filter((n) => names.filter((x) => x === n).length !== 1).map((n) => `expected one ${n} chip`);
  const cut = await chips.evaluateAll((els) =>
    els.filter((c) => [c, ...c.querySelectorAll("*")].some((e) => e.scrollWidth > e.clientWidth + 0.5)).map((c) => c.getAttribute("aria-label")),
  );
  return [...missing, ...cut];
}

/** Opens the Payloads drawer on a host page and waits for the payload in view. */
async function openDrawer(page: Page, path: string, width: number) {
  await open(page, path, width);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("p");
  const aside = page.locator(DRAWER);
  await aside.getByRole("heading", { level: 2 }).waitFor();
  return aside;
}

/** The IIS host's drawer, settled on its best fit (the host and its log have loaded). */
async function openIisDrawer(page: Page, width: number) {
  const aside = await openDrawer(page, IIS, width);
  await expect(aside.getByText("Fits: Windows, Web shell ?cmd=")).toBeVisible();
  await expect(aside.getByRole("heading", { level: 2 })).toHaveText("PowerShell base64 (-e)");
  return aside;
}

// Owner, 2026-11-10: the drawer's pickers flow in runs, so any of them can end a line at the drawer's right edge. Its
// list must open from that side instead of running past the drawer.
test("payloads drawer: every picker list stays inside the drawer", async ({ page }) => {
  for (const path of [IIS, "/e/e-lab/h/h-sql01"]) {
    for (const width of PAYLOADS_WIDTHS) {
      const aside = await openDrawer(page, path, width);
      await aside.getByRole("button", { name: /^Port:/ }).waitFor();
      const pickers = aside.locator("[data-picker-trigger][aria-haspopup='listbox']");
      for (let i = 0; i < (await pickers.count()); i++) {
        const name = await pickers.nth(i).getAttribute("aria-label");
        await pickers.nth(i).click();
        const list = page.locator(`[id="${await pickers.nth(i).getAttribute("aria-controls")}"]`);
        await list.waitFor();
        const [box, pane] = [(await list.boundingBox())!, (await aside.boundingBox())!];
        expect(box.x + box.width, `${name} list right edge, ${path} at ${width}`).toBeLessThanOrEqual(pane.x + pane.width);
        expect(box.x, `${name} list left edge, ${path} at ${width}`).toBeGreaterThanOrEqual(pane.x);
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "detached" });
      }
    }
  }
});

test("payloads drawer and workbench: no pane scrolls sideways or clips focus", async ({ page }) => {
  for (const width of PAYLOADS_WIDTHS) {
    const aside = await openIisDrawer(page, width);
    // The long host name and "Paste into Web shell ?cmd=" share the chip row; every generator tab shows.
    await expect(aside.getByRole("button", { name: /^Paste into: Web shell \?cmd=/ })).toBeVisible();
    expect(await truncatedChips(aside), `chips cut short at ${width}`).toEqual([]);
    await aside.getByRole("button", { name: /^Don't fit here \(\d+\)$/ }).click();
    await aside.getByRole("list", { name: "Don't fit here" }).waitFor();
    expect(await page.evaluate(ARSENAL_PANES(DRAWER)), `drawer panes at ${width}`).toEqual([]);
    expect(await page.evaluate(CLIPPED(DRAWER)), `drawer controls at ${width}`).toEqual([]);

    await aside.getByRole("button", { name: "Full screen" }).click();
    const main = page.locator(WORKBENCH);
    await expect(main.getByRole("heading", { level: 2, name: "PowerShell base64 (-e)" })).toBeVisible();
    expect(await page.evaluate(ARSENAL_PANES(WORKBENCH)), `workbench panes at ${width}`).toEqual([]);
    expect(await page.evaluate(CLIPPED(WORKBENCH)), `workbench controls at ${width}`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `page at ${width}`).toBe(true);

    // The Postgres host, with the longest paste context picked, then its SQL generator (long steps, fields, Copy buttons).
    const pg = await openDrawer(page, PG, width);
    await pg.getByRole("button", { name: /^Paste into: / }).click();
    await pg.getByRole("option", { name: "Injected command (Linux)" }).click();
    await expect(pg.getByRole("button", { name: "Paste into: Injected command (Linux)" })).toBeVisible();
    expect(await truncatedChips(pg), `chips cut short on the Postgres host at ${width}`).toEqual([]);
    expect(await page.evaluate(CLIPPED(DRAWER)), `Postgres drawer controls at ${width}`).toEqual([]);
    await page.keyboard.press("Alt+Digit3");
    await expect(pg.getByRole("tab", { name: "SQL injection" })).toHaveAttribute("aria-selected", "true");
    await expect(pg.getByText("PostgreSQL").first()).toBeVisible();
    expect(await page.evaluate(ARSENAL_PANES(DRAWER)), `SQL panes at ${width}`).toEqual([]);
    expect(await page.evaluate(CLIPPED(DRAWER)), `SQL controls at ${width}`).toEqual([]);
  }
});

test("long ps-b64 payload wraps inside its block", async ({ page }) => {
  /** The block's overflow and how far it sits outside its scroll pane (0 when inside). */
  const measure = (root: string) =>
    page.locator(`${root} pre[aria-label='Command: Payload']`).evaluate((el) => {
      let pane = el.parentElement;
      while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
      const r = el.getBoundingClientRect();
      const p = pane!.getBoundingClientRect();
      return {
        length: (el.textContent ?? "").length, sideways: el.scrollWidth - el.clientWidth,
        paneSideways: pane!.scrollWidth - pane!.clientWidth, outside: Math.max(0, r.right - (p.left + pane!.clientWidth)),
      };
    });
  for (const width of PAYLOADS_WIDTHS) {
    const aside = await openIisDrawer(page, width);
    const drawer = await measure(DRAWER);
    expect(drawer.length, "the base64 payload is the long one").toBeGreaterThan(1000);
    expect(drawer, `drawer at ${width}`).toMatchObject({ sideways: 0, paneSideways: 0, outside: 0 });

    await aside.getByRole("button", { name: "Full screen" }).click();
    await expect(page.locator(WORKBENCH).getByRole("heading", { level: 2, name: "PowerShell base64 (-e)" })).toBeVisible();
    const bench = await measure(WORKBENCH);
    expect(bench.length).toBe(drawer.length);
    expect(bench, `workbench at ${width}`).toMatchObject({ sideways: 0, paneSideways: 0, outside: 0 });
  }
});

test("P opens on the best fit for the IIS host and ↵ copies it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const aside = await openIisDrawer(page, 1280);
  await expect(aside.getByText("Best fit", { exact: true })).toBeVisible();
  const shown = await aside.locator("pre[aria-label='Command: Payload']").textContent();
  expect(shown).toMatch(/^powershell/);
  // A sentinel, so a stale or empty clipboard cannot pass.
  await page.evaluate(() => navigator.clipboard.writeText("SENTINEL"));
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shown);
});

test("a payload that failed here stays a fit, marked, and sorts below the unmarked ones", async ({ page }) => {
  const aside = await openIisDrawer(page, 1280);
  // A marked payload sorts down but stays a fit (spec 2b-C): nc.exe -e failed here before, so it is listed with the mark.
  const fits = aside.getByRole("listbox", { name: "Fits" }).getByRole("option");
  const nc = fits.filter({ hasText: "nc.exe -e" }).filter({ hasNotText: "bind" });
  await expect(nc).toHaveCount(1);
  await expect(nc).toContainText("Failed here before");
  const names = await fits.evaluateAll((els) => els.map((e) => e.textContent ?? ""));
  const firstMarked = names.findIndex((t) => t.includes("Failed here before"));
  expect(firstMarked, "a marked fit exists").toBeGreaterThan(0);
  expect(names.slice(firstMarked).every((t) => t.includes("Failed here before") || /Needs /.test(t)), "marked fits sort below the unmarked").toBe(true);
});

test("an uploaded file's name keeps its case in the heading (no text-transform)", async ({ page }) => {
  for (const width of PAYLOADS_WIDTHS) {
    const aside = await openIisDrawer(page, width);
    await aside.getByRole("button", { name: /^Paste into: / }).click();
    await page.getByRole("option", { name: /^Uploaded file/ }).click();
    const file = aside.locator("h3 [data-upload-file]");
    await expect(file).toHaveText("shell.php");
    expect(await file.evaluate((el) => getComputedStyle(el).textTransform), `file name text-transform at ${width}`).toBe("none");
    // The words around it are still the label style.
    expect(await file.evaluate((el) => getComputedStyle(el.parentElement!).textTransform)).toBe("uppercase");
  }
});

// Board: lanes share their header row, so every lane's first card starts on one line (DESIGN.md Layout rule 5).

test("board: first cards share a top line at 900/1100/1280/1440", async ({ page }) => {
  // e-board has a 20-host lane, three one-host lanes and two empty lanes; e-lab has a long host name.
  for (const id of ["e-board", "e-lab"]) {
    for (const width of [900, 1100, 1280, 1440]) {
      await open(page, `/e/${id}`, width);
      await page.locator("section[aria-label='Information gathering'] [data-lane-body]").waitFor();
      const r = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("section[aria-label]:has(> [data-lane-body])")].map((lane) => {
          const body = lane.querySelector<HTMLElement>("[data-lane-body]")!;
          const cards = [...body.querySelectorAll<HTMLElement>("a[data-host-id]")];
          const overflow = cards.flatMap((card) => {
            const box = card.getBoundingClientRect();
            return [...card.querySelectorAll<HTMLElement>("[data-variant], img[data-brand]")]
              .filter((el) => {
                const b = el.getBoundingClientRect();
                return b.left < box.left - 0.5 || b.right > box.right + 0.5;
              })
              .map((el) => `${card.dataset.hostId}: ${el.textContent || el.dataset.brand}`);
          });
          return {
            lane: lane.getAttribute("aria-label")!,
            cards: cards.length,
            top: (cards[0] ?? body).getBoundingClientRect().top,
            overflow,
          };
        }),
      );
      expect(r, `${id} lanes at ${width}`).toHaveLength(6);
      if (id === "e-board") {
        expect(r.map((l) => l.cards), "fixture shape").toEqual([20, 1, 1, 1, 0, 0]);
      }
      for (const l of r) {
        expect(Math.abs(l.top - r[0].top), `${id} "${l.lane}" first card top at ${width}`).toBeLessThanOrEqual(1);
        if (width === 900) expect(l.overflow, `${id} "${l.lane}" chips inside cards at 900`).toEqual([]);
      }
    }
  }
});

test("status strip drops by its own free space: LHOST stays while it fits", async ({ page }) => {
  for (const path of ["/e/e-lab", "/e/e-lab/h/h-web", "/e/e-exam"]) {
    await open(page, path, 900);
    await page.getByRole("tab", { name: "Next" }).or(page.getByRole("status", { name: "Engagement status" })).first().waitFor();
    // Below 1000px the sidebar starts as the 56px rail (strip ~844px); expanded it is ~660px. LHOST outlasts Cleanup and Threads.
    const strip = page.getByRole("status", { name: "Engagement status" });
    for (const expanded of [false, true]) {
      await page.getByRole("button", { name: /(Expand|Collapse) sidebar/ }).waitFor();
      // The choice persists across pages, so press only when the sidebar is not already in the wanted state.
      if (await page.getByRole("button", { name: expanded ? "Expand sidebar" : "Collapse sidebar" }).isVisible()) await page.keyboard.press("Meta+B");
      await page.getByRole("button", { name: expanded ? "Collapse sidebar" : "Expand sidebar" }).waitFor();
      await expect(strip.getByRole("link", { name: /LHOST/ }), `${path}: LHOST, sidebar ${expanded ? "expanded" : "collapsed"}`).toBeVisible();
    }
    // Nothing hidden that would have fit: un-hide the first hidden part and it must overflow.
    const wasteful = await strip.evaluate((el) => {
      const box = el.firstElementChild as HTMLElement;
      const hidden = [...box.querySelectorAll<HTMLElement>("[data-drop]")]
        .filter((p) => p.style.display === "none")
        .sort((a, b) => Number(a.dataset.drop) - Number(b.dataset.drop));
      if (!hidden.length) return false;
      hidden[hidden.length - 1].style.display = "";
      const fits = box.scrollWidth <= box.clientWidth;
      hidden[hidden.length - 1].style.display = "none";
      return fits;
    });
    expect(wasteful, `${path}: the last dropped part would still fit`).toBe(false);
    expect(await strip.evaluate((el) => el.firstElementChild!.scrollWidth <= el.firstElementChild!.clientWidth), `${path}: strip content fits`).toBe(true);
  }
});

// Owner, 2026-11-10: header actions sit right after the title at every width, never out at the pane's far edge.
test("headers: actions are icon buttons right after the title, at every width", async ({ page }) => {
  await open(page, LAB_HOST, 900);
  await page.getByRole("tab", { name: "Next" }).waitFor();
  await expect(page.getByRole("button", { name: "Edit host" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stuck?" })).toBeVisible();
  for (const width of [900, 1440]) {
    await open(page, "/e/e-lab", width);
    const edit = page.getByRole("button", { name: "Edit engagement" });
    await expect(edit).toBeVisible();
    // Archive lives only in the Engagements view's actions menu (design §4.9).
    await expect(page.getByRole("button", { name: "Archive" })).toHaveCount(0);
    const title = (await page.getByRole("heading", { level: 1 }).first().boundingBox())!;
    const pencil = (await edit.boundingBox())!;
    expect(pencil.x - (title.x + title.width), `pencil follows the title at ${width}`).toBeLessThanOrEqual(8);
  }
});

// Owner, 2026-11-09 (adc414c, 1f74942): the title bar is pinned to the window edges on every screen: the controls at
// pr-6 (24px from the right), the wordmark 94px from the left (the traffic lights' 78px plus 16px). It no longer
// follows the centred page column.
const TITLE_BAR_CASES = [
  ...(["/", "/settings", LAB_HOST] as const).flatMap((path) => [900, 1024, 1440].map((width) => [path, width] as const)),
  ["/settings", 1280] as const,
];

test("title bar: wordmark at the window's left inset, controls at its right edge (dashboard, settings, host)", async ({ page }) => {
  for (const [path, width] of TITLE_BAR_CASES) {
    await open(page, path, width);
    const bar = page.locator("[data-tauri-drag-region]").first();
    const mark = await bar.getByRole("img", { name: "Raven" }).evaluate((el) => el.getBoundingClientRect().left);
    expect(Math.abs(mark - 94), `${path} @${width}: wordmark left edge at 94px`).toBeLessThanOrEqual(1);
    const gear = await page.getByRole("button", { name: "Settings" }).evaluate((el) => el.getBoundingClientRect().right);
    expect(Math.abs(gear - (width - 24)), `${path} @${width}: gear right edge vs the window's right edge less pr-6`).toBeLessThanOrEqual(1);
    const g = await page.getByRole("button", { name: "Settings" }).evaluate((el) => {
      const svg = el.querySelector("svg")!.getBoundingClientRect();
      return { w: el.getBoundingClientRect().width, svg: svg.width, color: getComputedStyle(el).color };
    });
    expect([g.w, g.svg], `${path} @${width}: 28px box with a 16px gear`).toEqual([28, 16]);
    // Accent lime on /settings only (accent is #c6ff3d-ish: green channel far above blue).
    const lime = (c: string) => { const [r, gr, b] = c.match(/\d+/g)!.map(Number); return gr > 200 && b < 120 && r > 120; };
    expect(lime(g.color), `${path} @${width}: gear accent only on /settings`).toBe(path === "/settings");
  }
});

test("a screenshot's caption shows only when it says more than the title", async ({ page }) => {
  await open(page, "/e/e-lab/s/log", 1024);
  const log = page.getByRole("region", { name: "Log" });
  await log.getByRole("button", { name: /Cropped proof of the hostname/ }).click();
  await log.getByRole("button", { name: /Desktop of the file server/ }).click();
  await expect(log.locator("li img")).toHaveCount(2);
  // Caption = title (as capture saves it): the title is the only line saying it.
  await expect(log.getByText("Cropped proof of the hostname", { exact: true })).toHaveCount(1);
  // A caption that adds to its title still shows (positive control).
  await expect(log.getByText("Desktop of the file server: the finance share is mapped as F:", { exact: true })).toBeVisible();
});

test("capture: the screenshot's file name is labelled, not loose under the caption", async ({ page }) => {
  const screen = SCREENS.find((s) => s.id === "capture-image")!;
  await open(page, screen.path, 1024);
  await screen.setup!(page);
  const dialog = page.getByRole("dialog");
  const row = dialog.getByTestId("capture-file-name");
  await expect(row).toContainText("Saved as");
  await expect(row).toContainText(".png");
  // Label and name share a line.
  const [label, name] = await row.locator("span").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(Math.abs(label - name)).toBeLessThan(6);
});

test("payloads: the Other… port field opens under the Port chip and keeps the drawer its width", async ({ page }) => {
  for (const width of [900, 1024]) {
    const aside = await openIisDrawer(page, width);
    const before = await aside.evaluate((el) => el.scrollWidth);
    await aside.getByRole("button", { name: /^Port/ }).click();
    await page.getByRole("option", { name: /Other/ }).click();
    const field = aside.getByRole("textbox", { name: "Custom port" });
    await expect(field).toBeFocused();
    const chip = (await aside.getByRole("button", { name: /^Port/ }).boundingBox())!;
    const box = (await field.boundingBox())!;
    const drawer = (await aside.boundingBox())!;
    expect(box.y, `field under the chip at ${width}`).toBeGreaterThanOrEqual(chip.y + chip.height);
    expect(Math.abs(box.x - chip.x), `field lines up with the chip at ${width}`).toBeLessThan(2);
    expect(box.x + box.width, `field inside the drawer at ${width}`).toBeLessThanOrEqual(drawer.x + drawer.width);
    expect(await aside.evaluate((el) => el.scrollWidth), `drawer width unchanged at ${width}`).toBe(before);
    expect(await page.evaluate(CLIPPED(DRAWER)), `drawer controls with the port field at ${width}`).toEqual([]);
    await page.keyboard.type("8443");
    await page.keyboard.press("Enter");
    await expect(aside.getByRole("button", { name: /^Port: 8443/ })).toBeVisible();
  }
});

// The Manual's five-column table: as a table its auto layout squeezed the code columns until every status code broke
// mid-token. Now a table that can't fit its codes stacks each row as name/value lines; one that can stays a table.
test("Manual: a wide table stacks when its codes don't fit, stays a table when they do, and no code breaks", async ({ page }) => {
  // In Jost the table fits from 1024 up (the outline column appears at 1100px), its means column at or over its 14ch
  // floor; in Instrument Sans, a little wider, it stacked at 1024 and 1280 too. At 900 it still can't fit its codes.
  for (const [width, stacked] of [[900, true], [1024, false], [1280, false], [1440, false]] as const) {
    await open(page, `/manual/${AUDIT_NOTE_IDS.long}`, width);
    const pane = page.getByRole("region", { name: "Note" });
    const table = pane.locator("[id='table-1'] + div table");
    await table.waitFor();
    expect(await table.getAttribute("data-stacked"), `stacked at ${width}`).toBe(stacked ? "" : null);
    // Stacked, each value shows its column name; as a table the header row does.
    await expect(table.getByRole("cell").first().locator("[data-column-label]")).toBeVisible({ visible: stacked });
    await expect(table.getByRole("columnheader").first()).toBeVisible({ visible: !stacked });
    const [t, p] = await Promise.all([table.boundingBox(), pane.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: r.left + el.clientWidth - parseFloat(getComputedStyle(el).paddingRight) };
    })]);
    expect(t!.x + t!.width, `table inside the pane at ${width}`).toBeLessThanOrEqual(p.right + 0.5);
    const broken = await table.evaluate((el) => [...el.querySelectorAll("code")].filter((c) => {
      const tops = new Set([...c.getClientRects()].map((r) => Math.round(r.top)));
      return tops.size > 1;
    }).map((c) => c.textContent));
    expect(broken, `codes on one line at ${width}`).toEqual([]);
  }
});

// A flags table (Flag | Does): auto layout squeezed the flag column until `-m MODE` broke at its space while the
// description column had room to spare. A short key cell now keeps to one line and its column sizes to it.
test("Manual: short key cells in a flags table stay on one line", async ({ page }) => {
  for (const width of [1280, 1440]) {
    await open(page, `/manual/${AUDIT_NOTE_IDS.long}`, width);
    const pane = page.getByRole("region", { name: "Note" });
    const table = pane.locator("[id='table-6'] + div table");
    await table.scrollIntoViewIfNeeded();
    expect(await table.getAttribute("data-stacked"), `a table at ${width}`).toBeNull();
    const keys = await table.evaluate((el) => [...el.querySelectorAll("tbody tr")].map((tr) => {
      const code = tr.querySelector("td code")!;
      const lineHeight = parseFloat(getComputedStyle(code).lineHeight);
      const tops = new Set([...code.getClientRects()].map((r) => Math.round(r.top)));
      return { text: code.textContent, lines: tops.size, oneLine: code.getBoundingClientRect().height <= lineHeight * 1.5 };
    }));
    expect(keys.length, `flag rows at ${width}`).toBe(5);
    for (const k of keys) {
      expect(k.lines, `${k.text} on one line at ${width}`).toBe(1);
      expect(k.oneLine, `${k.text} one line tall at ${width}`).toBe(true);
    }
    const [t, p] = await Promise.all([table.boundingBox(), pane.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { right: r.left + el.clientWidth - parseFloat(getComputedStyle(el).paddingRight) };
    })]);
    expect(t!.x + t!.width, `table inside the pane at ${width}`).toBeLessThanOrEqual(p.right + 0.5);
  }
});

// A lookup table's Means column was squeezed to a word or two a line at 900px while the table stayed a table. Prose
// columns now keep a 14ch floor that counts in the fit: the cause column drops, then the table stacks, before that.
test("Manual: a lookup table's prose (means) column is never narrower than 14ch in table layout", async ({ page }) => {
  for (const id of [AUDIT_NOTE_IDS.lookup, AUDIT_NOTE_IDS.long]) {
    for (const width of [900, 1024, 1280, 1440]) {
      await open(page, `/manual/${id}`, width);
      const pane = page.getByRole("region", { name: "Note" });
      await pane.locator("table").first().waitFor();
      const r = await pane.evaluate((el, src) => {
        const means = new RegExp(src, "i");
        const out: { table: number; text: string; width: number; floor: number }[] = [];
        let tables = 0;
        el.querySelectorAll("table").forEach((t, ti) => {
          if (t.hasAttribute("data-stacked")) return;
          const heads = [...t.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").trim());
          const col = heads.findIndex((h) => means.test(h));
          if (col < 0) return;
          tables++;
          for (const tr of t.querySelectorAll("tbody tr")) {
            const td = tr.children[col] as HTMLElement | undefined;
            if (!td) continue;
            const probe = document.createElement("span");
            probe.style.cssText = "position:absolute;visibility:hidden;width:14ch";
            td.append(probe);
            const floor = probe.getBoundingClientRect().width;
            probe.remove();
            out.push({ table: ti, text: (td.textContent ?? "").slice(0, 40), width: td.getBoundingClientRect().width, floor });
          }
        });
        return { tables, narrow: out.filter((c) => c.width < c.floor - 0.5) };
      }, MEANS_HEADER.source);
      expect(r.narrow, `prose cells under 14ch in ${id} at ${width}`).toEqual([]);
      // The lookup note's table stays a table at the wide sizes, so the check is not vacuous there.
      if (id === AUDIT_NOTE_IDS.lookup && width >= 1280) expect(r.tables, `a measured lookup table at ${width}`).toBeGreaterThan(0);
    }
  }
});

// Note links and card links sat in 16-18px lines: under the 24px target floor when they stand alone (a list item, a cell).
test("Manual: every link in a note is a 24px target", async ({ page }) => {
  await open(page, `/manual/${AUDIT_NOTE_IDS.links}`, 1280);
  const note = page.locator("section[aria-label='Note'] article");
  await note.getByRole("button", { name: "the card" }).waitFor();
  const small = await note.evaluate((el) => [...el.querySelectorAll("a, button")]
    .map((c) => ({ name: c.textContent, h: c.getBoundingClientRect().height }))
    .filter((c) => c.h < 24));
  expect(small).toEqual([]);
});

// The outline's scroll-spy and lime bar, in a real layout: the current entry follows the reading, the bar sits beside
// it, and a pick scrolls the note in place without a history entry (Esc leaves the Manual in one press).
test("Manual: On this page follows the scroll, and a pick adds no history entry", async ({ page }) => {
  // Short window: the outline shows every h2 and only the current section's entries, so it overflows only when short.
  await open(page, `/manual/${AUDIT_NOTE_IDS.long}`, 1440, 240);
  const aside = page.locator("aside[aria-label='Outline']");
  const current = aside.locator("[aria-current=location]");
  await expect(current).toHaveText("Core concept");
  const pane = page.getByRole("region", { name: "Note" });
  await pane.evaluate((el) => (el.scrollTop = el.querySelector("#kerberos")!.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop));
  await expect(current).toHaveText("Kerberos");
  await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(current).toHaveText("Related");
  // The aside followed the outline to its end; its label stays on top, and the current entry clear of it.
  await expect.poll(() => aside.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const [box, head, row] = await Promise.all([
    aside.boundingBox(), aside.getByRole("heading", { name: "On this page" }).boundingBox(), current.boundingBox(),
  ]);
  expect(Math.abs(head!.y - box!.y)).toBeLessThan(1);
  expect(row!.y).toBeGreaterThanOrEqual(head!.y + head!.height - 1);
  const bar = aside.getByTestId("section-indicator");
  await expect(async () => {
    const [b, c] = await Promise.all([bar.boundingBox(), current.boundingBox()]);
    expect(Math.abs(b!.y - c!.y)).toBeLessThan(1);
    expect(Math.abs(b!.height - c!.height)).toBeLessThan(1);
  }).toPass();
  const before = await page.evaluate(() => history.length);
  await aside.getByRole("button", { name: "Is this normal?", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Is this normal?" })).toBeFocused();
  await expect(current).toHaveText("Is this normal?");
  await expect.poll(() => pane.evaluate((el) => {
    const h = el.querySelector("#is-this-normal")!;
    return Math.round(h.getBoundingClientRect().top - el.getBoundingClientRect().top);
  })).toBeLessThan(40);
  expect(await page.evaluate(() => history.length)).toBe(before);
  expect(new URL(page.url()).hash).toBe("");
  await page.screenshot({ path: "audit-output/shots/manual-outline-pick@1440.png" });
});

// An inline command is a 24px target, but must not make its line taller than a line without one (text-read is 26px).
test("Manual: a prose line or list item holding an inline command is as tall as one without", async ({ page }) => {
  await open(page, `/manual/${AUDIT_NOTE_IDS.tool}`, 1280);
  const article = page.locator("section[aria-label='Note'] article[aria-label='Zz Scanner']");
  await article.getByRole("button", { name: /^Copy command: zzscan --list/ }).first().waitFor();
  const h = await article.evaluate((el) => {
    const pick = (sel: string, withCmd: boolean) => [...el.querySelectorAll(sel)].find((n) => !!n.querySelector('button[aria-label^="Copy command"]') === withCmd && /(Plain|with nothing|in it)/.test(n.textContent ?? ""))!.getBoundingClientRect().height;
    return { p: [pick("p", false), pick("p", true)], li: [pick("li", false), pick("li", true)] };
  });
  expect(h.p[1], "paragraph with an inline command").toBe(h.p[0]);
  expect(h.li[1], "list item with an inline command").toBe(h.li[0]);
});

// The subnet in "eth1 … reaches 172.16.5.0/24" is a 24px target, but must not make its sentence taller than one line.
test("Interfaces: the inline subnet is a 24px target and keeps its line height", async ({ page }) => {
  await open(page, LAB_HOST, 1280);
  const p = page.locator("section[aria-label='Network interfaces'] li p").first();
  await p.waitFor();
  const h = await p.evaluate((el) => {
    const btn = el.querySelector("button")!;
    const sized = { btn: btn.getBoundingClientRect().height, line: el.getBoundingClientRect().height };
    // The same sentence with a plain inline button: the height the line would have without the 24px target.
    btn.style.cssText = "display:inline;min-height:0;margin:0";
    return { ...sized, plain: el.getBoundingClientRect().height };
  });
  expect(h.btn).toBeGreaterThanOrEqual(24);
  expect(h.line, "not grown by the button").toBe(h.plain);
});

// ---------------------------------------------------------------- Report: the page as a grader reads it

/** The owner's window: about 1400 wide, the sidebar folded to its rail, so the evidence rail is a column. */
async function openReportAt1400(page: Page, target: string) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.clock.install({ time: AUDIT_NOW });
  await page.goto("/e/e-exam/s/report");
  const fold = page.getByRole("button", { name: "Collapse sidebar" });
  await fold.first().waitFor();
  await fold.first().click();
  await openReportItem(target)(page);
  await page.locator(".report-page .ProseMirror > *").first().waitFor();
}

/** Runs a check in Chromium (the test's page), then in WebKit at the owner's 1400x900: the owner's app is a WKWebView. */
async function inBothEngines(page: Page, playwright: { webkit: { launch(): Promise<Browser> } }, baseURL: string | undefined, run: (p: Page) => Promise<void>) {
  await run(page);
  const browser = await playwright.webkit.launch();
  try {
    await run(await browser.newPage({ baseURL, viewport: { width: 1400, height: 900 } }));
  } finally {
    await browser.close();
  }
}

test("Report: code shows the characters typed, with no font ligatures", async ({ page }) => {
  await openReportAt1400(page, "garnet");
  const code = page.locator(".report-page .report-code").first();
  expect(await code.evaluate((el) => getComputedStyle(el).fontVariantLigatures)).toBe("none");
});

test("Report: the formatting bar fits its pane at 1400 with the evidence rail open, the core controls in reach", async ({ page }) => {
  await openReportAt1400(page, "garnet");
  await expect(page.getByRole("tablist", { name: "Evidence" })).toBeVisible();
  const bar = page.getByRole("toolbar", { name: "Formatting" });
  const add = page.getByRole("button", { name: "Add new evidence" });
  const barBox = (await bar.boundingBox())!;
  const addBox = (await add.boundingBox())!;
  // Every control on the bar ends before Add new evidence; the rest are under More.
  const rights = await bar.locator("button, [role=combobox]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
  for (const r of rights) expect(r).toBeLessThanOrEqual(addBox.x);
  expect(barBox.x + barBox.width).toBeLessThanOrEqual(addBox.x);
  // The owner's order of what must stay: the core marks, the headings, the two lists, undo and redo.
  const kept = ["Bold", "Italic", "Inline code", "Link", "Heading 1", "Heading 2", "Heading 3", "Bulleted list", "Numbered list", "Undo", "Redo"];
  for (const name of kept) await expect(bar.getByRole("button", { name })).toBeVisible();
  // Find and replace is in reach: on the bar when it fits, else under More.
  const find = bar.getByRole("button", { name: "Find and replace" });
  if (!(await find.isVisible())) {
    await bar.getByRole("button", { name: "More formatting" }).click();
    await expect(page.getByRole("dialog", { name: "More formatting" }).getByRole("button", { name: "Find and replace" })).toBeVisible();
  }
});

test("Report: Esc closes the evidence drawer and stays on the report, in WebKit too", async ({ page, playwright, baseURL }) => {
  // A 1200 window with the sidebar open: under 1000px of pane, so the rail is a drawer. The drawer mounts after the
  // engagement's own Esc (back to the dashboard), which once heard the key first.
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1200, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    await p.locator("section[aria-label='Report']").getByRole("button", { name: "Evidence", exact: true }).click();
    const drawer = p.locator("aside.evidence-drawer[aria-label='Evidence']");
    await expect(drawer).toBeVisible();
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    expect(new URL(p.url()).pathname).toBe("/e/e-exam/s/report");
  });
});

test("Report: at the owner's 1400 with the sidebar open, the evidence column opens beside the page, never over it, in WebKit too", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    await expect(p.getByRole("button", { name: "Collapse sidebar" }).first()).toBeVisible();
    const toggle = p.locator("section[aria-label='Report']").getByRole("button", { name: "Evidence", exact: true });
    const paper = p.locator(".report-page");
    const closedWidth = (await paper.boundingBox())!.width;
    await toggle.click();
    const column = p.locator("aside[aria-label='Evidence']");
    await expect(column.getByRole("tablist", { name: "Evidence" })).toBeVisible();
    expect(await column.evaluate((el) => getComputedStyle(el).position), "docked, not a drawer").not.toBe("fixed");
    const page_ = (await paper.boundingBox())!;
    const col = (await column.boundingBox())!;
    expect(page_.x + page_.width).toBeLessThanOrEqual(col.x + 0.5);
    expect(page_.width, "the paper narrows").toBeLessThan(closedWidth);
    // The paper keeps a readable measure, and its code blocks stay inside it.
    const text = (await p.locator(".report-page .ProseMirror").boundingBox())!;
    expect(text.width).toBeGreaterThanOrEqual(560);
    const over = await p.locator(".report-page .ProseMirror pre").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
    expect(over).toBe(0);
    // A toggle the owner controls: the tab row's Evidence button closes it again and the paper takes the room back.
    await toggle.click();
    await expect(column).toHaveCount(0);
    await expect.poll(async () => (await paper.boundingBox())!.width).toBe(closedWidth);
  });
});

test("Report: every block type takes typing and the log stays as it was, in WebKit", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    const doc = p.locator(".report-page .ProseMirror");
    const notesColumn = await doc.locator("table").first().locator("tr").first().locator("th, td").evaluateAll((cells) => cells.findIndex((c) => c.textContent?.trim() === "Notes"));
    expect(notesColumn, "the ports table has a Notes column").toBeGreaterThanOrEqual(0);
    const blocks: [string, Locator][] = [
      ["paragraph", doc.locator(":scope > p").filter({ hasText: /^Vulnerability explanation:/ }).first()],
      ["step sentence", doc.locator("[data-list-kind='ordered'] .list-content > p").first()],
      ["code block", garnetOutput(p).locator("pre")],
      ["ports Notes cell", doc.locator("table").first().locator("tr").nth(1).locator("td").nth(notesColumn)],
      ["figure caption", doc.locator("figcaption").first()],
    ];
    const xs = (l: Locator) => l.evaluate((el) => (el.textContent ?? "").split("X").length - 1);
    for (const [name, block] of blocks) {
      const before = await xs(block);
      await caretAtEnd(p, block);
      await p.keyboard.type("X");
      await expect.poll(() => xs(block), name).toBe(before + 1);
    }
    // The summary's first hint paragraph: empty, its hint showing, until the owner types.
    await openReportPart("Front matter", "Summary")(p);
    const hint = p.locator(".report-page .ProseMirror > p[data-hint]").first();
    const hintText = await hint.getAttribute("data-hint");
    await hint.click();
    await p.waitForTimeout(150);
    await p.keyboard.type("X");
    const typed = p.locator(".report-page .ProseMirror > p", { hasText: /^X$/ });
    await expect(typed, "summary hint paragraph").toHaveCount(1);
    // Its hint no longer shows: no empty hint paragraph carries that hint any more.
    const stillShown = await p.locator(".report-page .ProseMirror > p.report-hint").evaluateAll((els, h) => els.filter((e) => e.getAttribute("data-hint") === h).length, hintText);
    expect(stillShown).toBe(0);
    // The page is the owner's copy: the command's output in the log is what the terminal printed.
    await p.getByRole("link", { name: /^Log\b/ }).first().click();
    await expect.poll(() => new URL(p.url()).pathname).toBe("/e/e-exam/s/log");
    await p.getByText("Identify the Jenkins version", { exact: true }).click();
    const output = p.locator("pre").filter({ hasText: /^X-Jenkins: 2\.401\.3/ });
    await expect(output).toHaveText("X-Jenkins: 2.401.3");
  });
});

test("Report: consecutive blocks never touch, in WebKit at 1400", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    const gaps = await p.locator(".report-page .ProseMirror").evaluate((root) => {
      const shown = (el: Element) => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && getComputedStyle(el).display !== "none";
      };
      const out: { pair: string; gap: number; inList: boolean }[] = [];
      for (const parent of [root, ...root.querySelectorAll(".list-content")]) {
        const kids = [...parent.children].filter(shown);
        for (let i = 1; i < kids.length; i++) {
          const prev = kids[i - 1]!.getBoundingClientRect();
          const next = kids[i]!.getBoundingClientRect();
          const name = (el: Element) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").slice(0, 30)}"`;
          out.push({ pair: `${name(kids[i - 1]!)} → ${name(kids[i]!)}`, gap: Math.round((next.top - prev.bottom) * 10) / 10, inList: parent !== root });
        }
      }
      return out;
    });
    expect(gaps.length).toBeGreaterThan(20);
    expect(gaps.filter((g) => g.inList).length, "pairs inside a step").toBeGreaterThan(0);
    expect(gaps.filter((g) => g.gap < 8)).toEqual([]);
  });
});

test("Report: the notice sits clear of the sidebar, expanded and collapsed", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.clock.install({ time: AUDIT_NOW });
  await page.goto("/e/e-exam/s/report");
  await openGarnet(page);
  await page.getByRole("button", { name: "Add new evidence" }).click();
  const notice = page.locator("body > [role=status]");
  // The gap reserves the sidebar's width in the layout but has no height (never "visible"); the fixed container beside
  // it is the sidebar as drawn, and ends where the gap does.
  const sidebar = page.locator("[data-slot='sidebar-container']");
  const clearance = async () => {
    const gap = (await sidebar.boundingBox())!;
    return (await notice.boundingBox())!.x - (gap.x + gap.width);
  };
  await expect(sidebar).toBeVisible();
  await expect(notice).toBeVisible();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
  expect(await clearance()).toBeGreaterThanOrEqual(8);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
  // The notice may have closed itself (5s): ask again, and it opens where the folded sidebar leaves room.
  if (!(await notice.isVisible())) await page.getByRole("button", { name: "Add new evidence" }).click();
  await expect(notice).toBeVisible();
  await expect(sidebar).toBeVisible();
  await expect.poll(clearance).toBeGreaterThanOrEqual(8);
});

test("Report: a long note with an IP in the ports table stays in its cell and on the page, in WebKit", async ({ page, playwright, baseURL }) => {
  // The owner's app is WebKit (WKWebView), where an automatic table layout once let an IP overprint the next column.
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    const table = p.locator(".report-page .ProseMirror table").first();
    const notes = await table.locator("tr").first().locator("th, td").evaluateAll((cells) => cells.findIndex((c) => c.textContent?.trim() === "Notes"));
    expect(notes).toBeGreaterThanOrEqual(0);
    await caretAtEnd(p, table.locator("tr").nth(1).locator("td").nth(notes));
    await p.keyboard.type("10.10.20.143 WORKSTATION-FINANCE-WWW-01 admin panel behind basic auth, default credentials rejected");
    await expect(table).toContainText("10.10.20.143");
    const result = await table.evaluate((t) => {
      const doc = t.closest(".ProseMirror")!;
      const style = getComputedStyle(doc);
      const contentRight = doc.getBoundingClientRect().right - parseFloat(style.paddingRight);
      const bad: string[] = [];
      for (const row of t.querySelectorAll("tr")) {
        const cells = [...row.querySelectorAll("th, td")];
        cells.forEach((c, i) => {
          if (c.scrollWidth > c.clientWidth + 1) bad.push(`cell ${i} overflows: "${c.textContent?.slice(0, 30)}"`);
          // The cell's text never reaches into the next cell.
          const range = document.createRange();
          range.selectNodeContents(c);
          const textRight = Math.max(...[...range.getClientRects()].map((r) => r.right), 0);
          const next = cells[i + 1];
          if (next && textRight > next.getBoundingClientRect().left + 0.5) bad.push(`cell ${i} overlaps cell ${i + 1}: "${c.textContent?.slice(0, 30)}"`);
        });
      }
      return { bad, tableRight: t.getBoundingClientRect().right, contentRight };
    });
    expect(result.bad).toEqual([]);
    expect(result.tableRight).toBeLessThanOrEqual(result.contentRight + 0.5);
  });
});

test("Report: table columns size to their content and a word that fits never breaks inside, in WebKit too", async ({ page, playwright, baseURL }) => {
  // Equal columns once broke "SeImpersonatePrivil|ege" and "CVE-|2023-0386" while # and Step wasted room.
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    /** The table whose header row starts with `first`: each column's width, and every word that fits its cell yet
     *  spans two lines. */
    const measure = async (first: string) => {
      const table = p.locator(".report-page .ProseMirror table").filter({ has: p.locator("tr:first-child > :first-child", { hasText: new RegExp(`^${first}$`) }) }).first();
      await expect(table).toBeVisible();
      const read = () => table.evaluate((t: HTMLTableElement) => {
        const widths = Object.fromEntries([...t.rows[0]!.cells].map((c) => [c.textContent?.trim() ?? "", c.getBoundingClientRect().width]));
        const broken: string[] = [];
        for (const cell of t.querySelectorAll("td, th")) {
          const style = getComputedStyle(cell);
          const room = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
            for (const m of n.data.matchAll(/\S+/g)) {
              const range = document.createRange();
              range.setStart(n, m.index);
              range.setEnd(n, m.index + m[0].length);
              const rects = [...range.getClientRects()].filter((r) => r.width > 0);
              const lines = new Set(rects.map((r) => Math.round(r.top)));
              const wide = Math.max(...rects.map((r) => r.right)) - Math.min(...rects.map((r) => r.left));
              if (lines.size > 1 && wide <= room) broken.push(m[0]);
            }
          }
        }
        const range = document.createRange();
        const word = [...t.querySelectorAll("td")].flatMap((c) => {
          const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
          const out: [Text, number][] = [];
          for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
            const i = n.data.indexOf("SeImpersonatePrivilege");
            if (i >= 0) out.push([n, i]);
          }
          return out;
        })[0];
        let rects = -1;
        if (word) {
          range.setStart(word[0], word[1]);
          range.setEnd(word[0], word[1] + "SeImpersonatePrivilege".length);
          rects = range.getClientRects().length;
        }
        return { widths, broken, seImpersonateRects: rects };
      });
      // Laid out: a page just opened draws its table a frame or more after the heading, and WebKit can read every
      // column at 0 just after one has measured wider, so keep only a reading where every column has a width and the
      // widths match the reading before it.
      let reading: Awaited<ReturnType<typeof read>> | undefined;
      let last = "";
      await expect
        .poll(async () => {
          reading = await read();
          const widths = Object.values(reading.widths);
          const key = JSON.stringify(reading.widths);
          const settled = widths.length > 0 && widths.every((w) => w > 0) && key === last;
          last = key;
          return settled;
        }, { message: `the table under ${first} laid out` })
        .toBe(true);
      return reading!;
    };

    await openReportPart("Front matter", "Summary")(p);
    // With the evidence column docked: the paper at its narrowest at the owner's width.
    await p.locator("section[aria-label='Report']").getByRole("button", { name: "Evidence", exact: true }).click();
    await p.getByRole("tablist", { name: "Evidence" }).waitFor();
    const findings = await measure("#");
    expect(findings.broken, "words broken in the findings table").toEqual([]);
    expect(findings.seImpersonateRects, "SeImpersonatePrivilege on one line").toBe(1);
    expect(findings.widths["#"]!).toBeLessThan(findings.widths["Finding"]!);

    await openReportItem("AD set")(p);
    await p.locator(".report-page >> role=heading[name=/^5 Active Directory Set$/]").waitFor();
    const path = await measure("Step");
    expect(path.broken, "words broken in the attack path").toEqual([]);
    expect(path.widths["Step"]!).toBeLessThan(path.widths["Technique"]!);
  });
});

test("Report: a code token never reaches past its block, at the narrowest report width", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.clock.install({ time: AUDIT_NOW });
  await page.goto("/e/e-exam/s/report");
  await openGarnet(page);
  await page.locator(".report-page .report-token").first().waitFor();
  const past = await page.locator(".report-page .ProseMirror").evaluate((root) =>
    [...root.querySelectorAll(".report-token")].flatMap((t) => {
      const box = (t.closest("pre") ?? t.closest("p, td, th, figcaption"))!.getBoundingClientRect();
      const r = t.getBoundingClientRect();
      return r.right > box.right + 0.5 || r.left < box.left - 0.5 ? [`"${t.textContent}" ${Math.round(r.right - box.right)}px past`] : [];
    }),
  );
  expect(past).toEqual([]);
});

test("Report: dragging a screenshot's corner resizes it, and Full width puts it back, in WebKit too", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1400, height: 900 });
    await p.clock.install({ time: AUDIT_NOW });
    await p.goto("/e/e-exam/s/report");
    await openGarnet(p);
    const fig = p.locator(".report-page .report-plain-figure").first();
    await fig.scrollIntoViewIfNeeded();
    const img = fig.locator(".report-resizable img");
    await expect(img).toBeVisible();
    const before = (await img.boundingBox())!.width;
    await fig.hover();
    const handle = fig.locator(".report-resize-handle");
    await expect(handle).toBeVisible();
    const h = (await handle.boundingBox())!;
    await p.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await p.mouse.down();
    await p.mouse.move(h.x - 200, h.y - 100, { steps: 8 });
    await p.mouse.up();
    await expect.poll(async () => (await img.boundingBox())!.width).toBeLessThan(before - 100);
    // The size is the page's: Full width in the block menu clears it.
    await fig.hover();
    await p.getByRole("button", { name: "Block actions" }).first().click();
    await p.getByRole("menuitem", { name: "Full width" }).click();
    await expect.poll(async () => Math.round((await img.boundingBox())!.width)).toBe(Math.round(before));
  });
});

// The workspace status bar (design §1.7): as it narrows, cells drop in the strip's order (Listeners, Cleanup, Threads,
// Metasploit, then Flags and Rooted); LHOST and the timebox never drop. The exam sim has every cell but Threads, and
// no listening session, so no Listeners (design §1.5: zero hides it).
// Which cells fit at a given width follows the font, so each width checks the order, not a fixed list: the cells shown
// are always the ones that outlast the rest, and no more were dropped than the room needs. The bar only narrows here,
// and a narrowed bar that still fits keeps the cells it has, so "fits" is the wait: a bar not yet refitted for its new
// width overflows.
test("workspace status bar: cells drop in order, LHOST and the timebox never", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.clock.install({ time: AUDIT_NOW });
  await page.goto("/e/e-exam/h/h-exam-dc01?workspace");
  const bar = page.locator(".status-bar[role=status]");
  await bar.getByRole("group", { name: "Cleanup 1" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Each cell by the first word of its label, or of its text when it has none. Listeners has no label and its text
  // starts with the count ("2 listeners"), so it's named by its last word.
  const read = () => bar.locator(".status-bar__cells").evaluate((cells) => ({
    shown: [...cells.children].filter((e) => getComputedStyle(e).display !== "none").map((e) => {
      const text = e.getAttribute("aria-label") ?? e.textContent ?? "";
      return / listeners?$/.test(text) ? "Listeners" : text.split(" ")[0];
    }),
    fits: cells.scrollWidth <= cells.clientWidth,
  }));
  const settled = async () => {
    await expect.poll(async () => { const r = await read(); return r.fits || r.shown.length === 1; }).toBe(true);
    return (await read()).shown;
  };
  // Whether the bar had no room for the cell it dropped last: shown again, it overflows. The cell is put back and
  // hidden in one task, so the bar never paints or refits in between. Null when nothing has dropped.
  const noRoomForLastDrop = () => bar.locator(".status-bar__cells").evaluate((cells) => {
    const hidden = [...cells.querySelectorAll<HTMLElement>("[data-drop]")].filter((e) => e.style.display === "none");
    if (hidden.length === 0) return null;
    const last = hidden.reduce((a, b) => (Number(b.dataset.drop) > Number(a.dataset.drop) ? b : a));
    last.style.display = "";
    const overflows = cells.scrollWidth > cells.clientWidth;
    last.style.display = "none";
    return overflows;
  });
  // In the order they outlast each other: n cells shown must be the first n of these, in the bar's own order.
  const outlast = ["LHOST", "Rooted", "Flags", "Metasploit", "Cleanup"];
  const barOrder = ["LHOST", "Rooted", "Flags", "Metasploit", "Cleanup"];
  const expected = (n: number) => barOrder.filter((c) => outlast.slice(0, n).includes(c));
  const seen = [await settled()];
  expect(await noRoomForLastDrop(), "1100px dropped a cell it had room for").not.toBe(false);
  for (const w of [1000, 900, 800, 700, 600, 470]) {
    await page.evaluate((w) => { document.querySelector<HTMLElement>("[data-slot=status-bar]")!.style.width = `${w}px`; }, w);
    seen.push(await settled());
    // Null while every cell still fits.
    expect(await noRoomForLastDrop(), `${w}px dropped a cell it had room for`).not.toBe(false);
    await expect(bar.getByRole("group", { name: "Timebox" })).toBeVisible();
  }
  for (const s of seen) expect(s).toEqual(expected(s.length));
  // Narrower never shows more; the run starts with every engagement cell and ends on LHOST alone.
  for (const [i, s] of seen.slice(1).entries()) expect(s.length).toBeLessThanOrEqual(seen[i]!.length);
  expect(seen[0]!.length).toBeGreaterThanOrEqual(5);
  expect(seen.at(-1)).toEqual(["LHOST"]);
});

// The rail (design §1.2): 56 × 36 slots with 28 × 28 buttons, the views 8px apart, the app group at the foot, and the
// current view's 2 × 20 accent bar at its slot's left edge, 8px down, following the route.
test("workspace rail: slots, buttons, app group at the foot, and the current-view bar on the route's view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/e/e-lab?workspace");
  const rail = page.getByRole("navigation", { name: "Workspace" });
  await rail.getByRole("button", { name: "Board", exact: true }).waitFor();
  const geo = () => rail.evaluate((nav) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const slots = [...nav.querySelectorAll("[data-rail-slot]")];
    const current = nav.querySelector('[data-rail-slot][data-current="true"]');
    const bar = nav.querySelector("[data-tab-marker]")!;
    const before = getComputedStyle(bar, "::before");
    const b = box(bar);
    return {
      slots: slots.map((s) => [Math.round(box(s).width), Math.round(box(s).height)]),
      buttons: slots.map((s) => [Math.round(box(s.querySelector("button")!).width), Math.round(box(s.querySelector("button")!).height)]),
      gaps: slots.slice(1).map((s, i) => Math.round(box(s).top - box(slots[i]!).bottom)),
      current: current?.getAttribute("data-rail-slot") ?? null,
      bar: current ? { dx: Math.round(b.left - box(current).left), dy: Math.round(b.top - box(current).top) } : null,
      barSize: [before.width, before.height, before.top],
      appBottom: Math.round(nav.getBoundingClientRect().bottom - box(nav.querySelector("[aria-label='Settings']")!).bottom),
    };
  });
  const g = await geo();
  expect(g.slots.every(([w, h]) => w === 56 && h === 36)).toBe(true);
  expect(g.buttons.every(([w, h]) => w === 28 && h === 28)).toBe(true);
  // 8px between slots; 24 = 8 + the separator's 8 + 8, between Terminals and Board.
  expect(g.gaps).toEqual([8, 24, 8, 8, 8, 8, 8, 8, 8, 8, 8]);
  expect(g.current).toBe("board");
  expect(g.bar).toEqual({ dx: 0, dy: 0 });
  expect(g.barSize).toEqual(["2px", "20px", "8px"]);
  expect(g.appBottom).toBe(8);
  await rail.getByRole("button", { name: "Network" }).click();
  await expect(page).toHaveURL(/\/s\/network/);
  await expect.poll(async () => (await geo()).current).toBe("network");
  expect((await geo()).bar).toEqual({ dx: 0, dy: 0 });
});

// The log entry tab's body (owner override of §2.5, RAV-117): the paste area is as tall as the page has room for, but
// never more than the right column and 32px, and never less than the right column. With the 360px terminal open the
// HTTP entry matches the Capture tab mockup at 1440 × 900 (paste from 173, Observations 383–441); the paste ends at 473,
// the right column and 32px, where the 2026-12-05 mockup, with the status bar under the frame, runs it on to 479. With
// the terminal closed the paste stops 32px past the fields instead of stretching to the whole editor. When the fields
// are taller than the page, the paste ends with them and only the page scrolls, keeping its 24px bottom padding
// (RAV-116). The linked host's tag and the Hosts input share a line, as drawn. In Chromium and in WebKit (the app's WKWebView).
test("workspace log entry tab: the paste area fills the room there is, up to the right column and 32px", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1440, height: 900 });
    const tab = p.getByRole("region", { name: "New log entry" });
    const box = async (l: Locator) => (await l.boundingBox())!;
    for (const terminal of [false, true]) {
      await p.goto("/e/e-lab/h/h-web?workspace");
      await p.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
      await p.locator("body").click({ position: { x: 1, y: 1 } });
      if (terminal) {
        await p.keyboard.press("Control+Backquote");
        await p.locator(".terminal-view .xterm").waitFor();
        await p.locator("body").click({ position: { x: 1, y: 1 } });
      }
      await p.keyboard.press("l");
      await tab.getByLabel("Paste").focus();
      await p.keyboard.insertText(LOG_ENTRY_HTTP);
      const check = async (kind: string, area: Locator) => {
        const label = `${kind}, terminal ${terminal ? "open" : "closed"}`;
        const a = await box(area);
        const fields = await box(tab.locator(".log-entry-tab__fields"));
        const room = await tab.locator("xpath=..").evaluate((page) => page.getBoundingClientRect().bottom - parseFloat(getComputedStyle(page).paddingBottom));
        const bottom = Math.max(fields.y + fields.height, Math.min(fields.y + fields.height + 32, room));
        expect(Math.round(a.y + a.height), `${label}: paste bottom`).toBe(Math.round(bottom));
        const [tag, find] = [await box(tab.locator(".hosts-combobox__tag").first()), await box(tab.getByRole("textbox", { name: "Find a host" }))];
        expect(Math.abs(tag.y + tag.height / 2 - (find.y + find.height / 2)), `${label}: host tag and Find a host on one line`).toBeLessThanOrEqual(1);
        const scrolled = await p.evaluate(() => {
          const main = document.querySelector<HTMLElement>(".engagement-shell__main")!;
          const fields = document.querySelector(".log-entry-tab__fields")!.getBoundingClientRect();
          return {
            frame: document.documentElement.scrollHeight > window.innerHeight,
            others: [...document.querySelectorAll<HTMLElement>("#editor-panel *")]
              .filter((e) => e !== main && e.tagName !== "TEXTAREA" && getComputedStyle(e).overflowY !== "visible" && e.scrollHeight > e.clientHeight + 1).length,
            // How far past the fields' bottom the page scrolls: its 24px padding when it scrolls at all.
            pastFields: main.scrollHeight > main.clientHeight ? Math.round(main.getBoundingClientRect().top + main.scrollHeight - fields.bottom) : null,
          };
        });
        expect(scrolled.frame, `${label}: the frame never scrolls`).toBe(false);
        expect(scrolled.others, `${label}: only the page scrolls`).toBe(0);
        if (scrolled.pastFields !== null) expect(scrolled.pastFields, `${label}: bottom padding when scrolled`).toBe(24);
        return a;
      };
      const http = await check("HTTP", tab.getByLabel("Paste"));
      if (terminal) {
        expect([http.y, http.y + http.height]).toEqual([173, 473]);
        const obs = await box(tab.locator(".log-entry-tab__fields textarea"));
        expect([obs.y, obs.y + obs.height]).toEqual([383, 441]);
      }
      await tab.getByRole("radio", { name: /^Flag/ }).click();
      await check("Flag", tab.getByLabel("Paste"));
      await tab.getByRole("radio", { name: /^Screenshot/ }).click();
      await tab.getByLabel("Paste").focus();
      await pasteImage(p, AUDIT_PNGS.hd.base64);
      const preview = tab.locator(".paste-area__preview");
      await check("Screenshot", preview);
      // Scaled to the preview's content width, the screenshot is no taller than the preview, so it spans the width.
      const { width, height } = await preview.locator("img").evaluate((i: HTMLImageElement) => ({ width: i.clientWidth, height: i.clientHeight }));
      expect(width * (AUDIT_PNGS.hd.height / AUDIT_PNGS.hd.width), "screenshot fills the width").toBeLessThanOrEqual(height);
      await tab.getByRole("button", { name: "Discard" }).click();
    }
  });
});

// Terminal rows (design §2.4, RAV-124): 20px tall at 13px type, in the panel and the /__terminal dev page, in Chromium
// and in WebKit (the engine of the app's WKWebView), which measure the glyph themselves. Read whichever renderer drew
// it: xterm.js keeps its input textarea one cell tall, and the fit addon makes the screen as many whole rows as its
// parent holds, so the screen is floor(parent / 20) rows of 20px (26px rows would leave it a different height).
async function expectTwentyPixelRows(xterm: Locator) {
  await expect.poll(() => xterm.locator(".xterm-helper-textarea").evaluate((e) => getComputedStyle(e).height)).toBe("20px");
  const { screen, wholeRows } = await xterm.evaluate((e) => {
    const own = getComputedStyle(e);
    const available = parseFloat(getComputedStyle(e.parentElement!).height) - parseFloat(own.paddingTop) - parseFloat(own.paddingBottom);
    return { screen: e.querySelector(".xterm-screen")!.getBoundingClientRect().height, wholeRows: Math.floor(available / 20) * 20 };
  });
  expect(screen).toBe(wholeRows);
}

test("workspace terminal: a row is 20px tall, in WebKit too", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto("/e/e-lab/h/h-web?workspace");
    await p.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
    await p.locator("body").click({ position: { x: 1, y: 1 } });
    await p.keyboard.press("Control+Backquote");
    await expectTwentyPixelRows(p.locator(".terminal-view .xterm"));
  });
});

// A terminal tab's close button (RAV-131): shown on the selected tab and on hover only, as VS Code does; at rest the
// other tabs show just icon and label. Read with the real CSS: jsdom applies none. Hidden, the button keeps its column,
// so hovering a tab never moves the row; clicking a revealed one ends that session and its tab goes.
test("workspace terminal: a tab's close button shows on the selected tab and on hover only", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+Backquote");
  const panel = page.getByRole("region", { name: "Terminal" });
  await panel.locator(".terminal-view .xterm").waitFor();
  await panel.getByRole("button", { name: "New terminal" }).click();
  const tabs = panel.locator(".terminal-panel__tab");
  await expect(tabs).toHaveCount(2);
  const [first, second] = [tabs.nth(0), tabs.nth(1)];
  const close = (tab: Locator) => tab.getByRole("button", { name: /^Close / });
  // The new one is selected; move the pointer off the tabs so neither is hovered.
  await expect(second).toHaveAttribute("data-selected", "true");
  await page.mouse.move(1, 1);
  await expect(close(second)).toBeVisible();
  await expect(close(first)).toBeHidden();
  const rest = (await first.boundingBox())!;
  await first.getByRole("tab").hover();
  await expect(close(first)).toBeVisible();
  expect(await first.boundingBox(), "hovering doesn't move the row").toEqual(rest);
  await page.mouse.move(1, 1);
  await expect(close(first)).toBeHidden();
  // Hovered, the unselected tab's button closes it; the selected one stays.
  await first.hover();
  await close(first).click();
  await expect(tabs).toHaveCount(1);
  await expect(tabs.first()).toHaveAttribute("data-selected", "true");
  await expect(close(tabs.first())).toBeVisible();
});

// A shell that exits by itself ends its pane at once (RAV-129): the notice gives the exit code, under the output, and
// the tab stays. The audit's fake shell ends on `exit <n>` as a real one does.
test("workspace terminal: a shell's exit ends its pane at once, with the code", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+Backquote");
  const panel = page.getByRole("region", { name: "Terminal" });
  await panel.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.type("exit 1");
  await page.keyboard.press("Enter");
  await expect(panel.locator(".terminal-view__ended")).toHaveText("This session has ended (exit 1)");
  await expect(panel.locator(".terminal-panel__tab")).toHaveCount(1);
});

// The captured-line mark goes only beside the lines Capture filed a fact from (design §2.3, RAV-140): the audit's
// `nmap` prints its banner, the report line, the PORT header, a filtered port and two open ones, and the footer; only
// the two open ports become services, so two rows are marked, one under the other.
test("workspace terminal: a filed nmap marks only its open port lines", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
  await page.keyboard.press("Enter");
  await page.locator(".notice-toast").waitFor();
  const marks = page.locator(".terminal-view__mark");
  await expect(marks).toHaveCount(2);
  const [first, second] = [(await marks.nth(0).boundingBox())!, (await marks.nth(1).boundingBox())!].sort((a, b) => a.y - b.y);
  // A mark's element is its row (the bar is drawn inside it), so the next row's starts one row's height lower.
  expect(Math.round(second!.y - first!.y), "the two port lines are adjacent rows").toBe(Math.round(first!.height));
});

// The capture notice is a toast above the status bar's Bell (design §2.3, §1.5 cell 10; RAV-217): showing it and
// dismissing it leave the screen and the session's rows as they were. Read with the real CSS.
test("workspace terminal: the capture toast never resizes the session", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+Backquote");
  const view = page.locator(".terminal-view");
  await view.locator(".xterm").waitFor();
  const size = () => view.evaluate((e) => ({
    screen: e.querySelector(".terminal-view__screen")!.getBoundingClientRect().height,
    rows: e.querySelector(".xterm-screen")!.getBoundingClientRect().height,
  }));
  const before = await size();
  await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
  await page.keyboard.press("Enter");
  const toast = page.locator(".notice-toast");
  await toast.waitFor();
  await expect(view.locator("[role=status]")).toHaveCount(0);
  // Two frames: a resize observer refits on the next one.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await size(), "with the toast").toEqual(before);
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await expect(toast).toHaveCount(0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await size(), "dismissed").toEqual(before);
});

// The toast and the open popover share one place (§1.5, cell 10): in the frame, 8px over its bottom edge (so 8px over
// the status bar, which sits under it) and 8px in from its right, the popover 400 wide. Clicking the toast's Dismiss
// leaves focus in the terminal, which keeps its keys.
test("workspace status bar: the Bell's toast and popover sit 8px over the frame's bottom, 8px in from its right", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("Control+Backquote");
  await page.locator(".terminal-view .xterm").waitFor();
  await page.keyboard.type("nmap -sC -sV -p- 10.10.20.15");
  await page.keyboard.press("Enter");
  const toast = page.locator(".notice-toast");
  await toast.hover();
  // Inside the frame's border, as the mockup's right: 8px; bottom: 8px are.
  const frame = await page.locator(".workspace-shell__frame").evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { right: r.left + e.clientLeft + e.clientWidth, bottom: r.top + e.clientTop + e.clientHeight };
  });
  const bar = (await page.locator(".status-bar").boundingBox())!;
  expect(Math.round(bar.y - frame.bottom), "the status bar starts under the frame's border").toBe(1);
  const place = async (box: { x: number; y: number; width: number; height: number }) => ({
    right: Math.round(frame.right - (box.x + box.width)),
    over: Math.round(frame.bottom - (box.y + box.height)),
  });
  expect(await place((await toast.boundingBox())!), "toast").toEqual({ right: 8, over: 8 });
  await expect(page.getByRole("button", { name: "Notifications, 1 unread" })).toBeVisible();
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.locator(".terminal-view textarea")).toBeFocused();
  // Hovered, the Bell's glyph brightens to --fg as every icon button's does; at rest it is --muted.
  const bellButton = page.getByRole("button", { name: /^Notifications/ });
  const glyph = () => bellButton.evaluate((e) => getComputedStyle(e).color);
  await expect(bellButton).toHaveAccessibleName("Notifications");
  await expect.poll(glyph, { message: "at rest" }).toBe("rgb(168, 168, 168)");
  await bellButton.hover();
  await expect.poll(glyph, { message: "hovered" }).toBe("rgb(255, 255, 255)");
  await bellButton.click();
  const popover = page.getByRole("dialog", { name: "Notifications" });
  const box = (await popover.boundingBox())!;
  expect(await place(box), "popover").toEqual({ right: 8, over: 8 });
  expect(box.width).toBe(400);
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
});

test("/__terminal: a row is 20px tall, in WebKit too", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto("/__terminal");
    await p.getByRole("button", { name: "New session" }).click();
    await expectTwentyPixelRows(p.locator(".terminal-view .xterm"));
  });
});

test("the vault screens draw a masked password in the mono face, whose bullet is readable and centred (RAV-292)", async ({ page, playwright, baseURL }) => {
  await inBothEngines(page, playwright, baseURL, async (p) => {
    await p.setViewportSize({ width: 1440, height: 900 });
    for (const [vault, fields] of [["locked", 1], ["new", 2]] as const) {
      await p.goto(`/?vault=${vault}`);
      const masked = p.locator("input[type='password']");
      await expect(masked).toHaveCount(fields);
      // Jost's own bullet is a speck above the field's middle; the mono face's is the size and height of a lowercase o.
      for (const input of await masked.all()) {
        expect(await input.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^"?Ioskeley Mono Term"?,/);
      }
    }
  });
});

// The log (design §2.7, Page): the filters stay put and the entries are the one scroll pane, its 24px foot above the
// terminal, in the engagement log and a host's. The frame and the page around the entries never scroll (RAV-229).
test("workspace log: only the entries scroll, and the oldest clears the terminal", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const path of ["/e/e-lab/s/log?workspace", "/e/e-lab/log/h-web?workspace"]) {
    await page.goto(path);
    await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    await page.keyboard.press("Control+Backquote");
    await page.getByRole("region", { name: "Terminal" }).locator(".terminal-view .xterm").waitFor();
    const entries = page.getByRole("region", { name: "Entries" });
    const filters = page.getByRole("combobox", { name: "Kind" });
    const before = (await filters.boundingBox())!;
    const pane = await entries.evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight, overflow: getComputedStyle(el).overflowY }));
    expect(pane, `${path}: the entries overflow and scroll inside themselves`).toEqual({ scrolls: true, overflow: "auto" });
    await entries.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    expect(await filters.boundingBox(), `${path}: the filters stay put`).toEqual(before);
    // Nothing around the entries scrolls: every ancestor up to the document is as tall as it shows.
    const scrolled = await entries.evaluate((el) => {
      const out: string[] = [];
      for (let a = el.parentElement; a; a = a.parentElement) if (a.scrollHeight > a.clientHeight + 1 || a.scrollTop > 0) out.push(a.className || a.tagName);
      return out;
    });
    expect(scrolled, `${path}: no ancestor of the entries scrolls`).toEqual([]);
    // Scrolled to the end, the last row's bottom sits 24px above the pane's foot, which meets the terminal.
    const gap = await entries.evaluate((el) => {
      const rows = el.querySelectorAll("li");
      return el.getBoundingClientRect().bottom - rows[rows.length - 1]!.getBoundingClientRect().bottom;
    });
    expect(Math.round(gap), `${path}: the oldest entry ends 24px above the terminal`).toBe(24);
    const terminal = (await page.getByRole("region", { name: "Terminal" }).boundingBox())!;
    const paneBottom = await entries.evaluate((el) => el.getBoundingClientRect().bottom);
    expect(Math.round(paneBottom), `${path}: the pane runs to the terminal`).toBeLessThanOrEqual(Math.round(terminal.y));
  }
});

// The log's Entries pane is a .scroll-pane (RAV-229 review): a focused row's ring and an open entry's Delete keep clear
// of the pane's edges and the overlay scrollbar, in the engagement log and a host's.
test("workspace log: the entries pane never clips a focus ring or puts Delete under the scrollbar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, title] of [["/e/e-lab/s/log?workspace", /SMB share listing on dc01/], ["/e/e-lab/log/h-dc01?workspace", /SMB share listing on dc01/]] as const) {
    await page.goto(path);
    await page.locator(".chrome-bar").getByRole("button", { name: /^Engagement: / }).waitFor();
    const entries = page.getByRole("region", { name: "Entries" });
    await entries.getByRole("button", { name: title }).click();
    await entries.getByRole("button", { name: "Delete" }).waitFor();
    await entries.getByRole("button", { name: title }).focus();
    const bad = ((await page.evaluate(PANE_CHECK)) as string[]).filter((b) => b.endsWith(" in Entries") || b.includes("log-section"));
    expect(bad, `${path}: nothing in the Entries pane is clipped or under its scrollbar`).toEqual([]);
    const room = await entries.evaluate((el) => {
      const pane = el.getBoundingClientRect();
      const del = el.querySelector("[aria-label='Delete']")!.getBoundingClientRect();
      const row = el.querySelector("li button")!.getBoundingClientRect();
      return { right: Math.round(pane.left + el.clientLeft + el.clientWidth - del.right), left: Math.round(row.left - pane.left) };
    });
    expect(room.right, `${path}: Delete keeps the pane's 12 plus its own 12`).toBeGreaterThanOrEqual(24);
    expect(room.left, `${path}: a row's ring has 4 on the left`).toBeGreaterThanOrEqual(4);
  }
});

// The Target button (design §6.5, §2.6): a short name longer than 12rem stops there with an ellipsis, and the button's
// tooltip gives the host's full name. No audit host has a short name that long, so the test writes one into the value.
test("workspace Target button: a long short name truncates at 12rem, the full name in its tooltip (RAV-203)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/e/e-lab/h/h-web?workspace");
  const button = page.locator(".chrome-bar").getByRole("button", { name: /^Target: / });
  await button.waitFor();
  await expect(button, "the tooltip is the host's full name").toHaveAttribute("title", "web-portal-dmz-frontend-01.dmz.acme.corp");
  const value = button.locator(".picker-trigger__value");
  const got = await value.evaluate((el) => {
    el.textContent = "sql-reporting-prod-replica-02-secondary-warehouse";
    const s = getComputedStyle(el);
    return { width: el.getBoundingClientRect().width, scroll: el.scrollWidth, client: el.clientWidth, overflow: s.textOverflow, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) };
  });
  expect(got.width, "the value stops at 12rem").toBeLessThanOrEqual(12 * got.rem + 0.5);
  expect(got.width, "and fills it").toBeGreaterThan(12 * got.rem - 1);
  expect(got.scroll, "the rest is cut").toBeGreaterThan(got.client);
  expect(got.overflow).toBe("ellipsis");
  // Search keeps its room beside it.
  const search = (await page.locator(".chrome-bar__search").boundingBox())!;
  expect(search.width).toBeGreaterThan(200);
});
