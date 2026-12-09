import headless from "@xterm/headless";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { ILink, Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { TERMINAL_URL_REGEX, hasUserinfo, maskPassword } from "../../../engines/terminal/webUrl";

/**
 * The links the real web-links addon finds on the first row once `text` is written, with `urlRegex` as its pattern
 * (the addon's own when none). A headless terminal holds the buffer; the addon only needs it and a place to register.
 */
async function links(text: string, urlRegex?: RegExp, cols = 200): Promise<string[]> {
  const term = new headless.Terminal({ cols, rows: 4, allowProposedApi: true });
  await new Promise<void>((resolve) => term.write(text, resolve));
  let provider: { provideLinks(y: number, cb: (links: ILink[] | undefined) => void): void } | undefined;
  const host = {
    buffer: term.buffer,
    registerLinkProvider(p: typeof provider) {
      provider = p;
      return { dispose() {} };
    },
  };
  new WebLinksAddon(() => {}, urlRegex ? { urlRegex } : {}).activate(host as unknown as Terminal);
  const found = await new Promise<ILink[] | undefined>((resolve) => provider!.provideLinks(1, resolve));
  return (found ?? []).map((link) => link.text);
}

const ravenLinks = (text: string, cols?: number) => links(text, TERMINAL_URL_REGEX, cols);

describe("TERMINAL_URL_REGEX", () => {
  it("shows the problem it fixes: the addon's own pattern links the start of a password as host and port", async () => {
    expect(await links("http://admin:1234!@192.0.2.10/")).toEqual(["http://admin:1234"]);
  });

  it("links a URL whose password holds ! * ' ( or ) whole, so it is copied as a secret with its password masked", async () => {
    for (const url of [
      "http://admin:1234!@192.0.2.10/",
      "http://admin:Winter2026!@192.0.2.10/",
      "http://admin:p*ss@192.0.2.10:8080/manager/html",
      "http://admin:it's@192.0.2.10/",
      "http://admin:(pass)@192.0.2.10/",
    ]) {
      const found = await ravenLinks(`see ${url} now`);
      expect(found, url).toEqual([url]);
      expect(hasUserinfo(found[0]), url).toBe(true);
      expect(maskPassword(found[0], "****"), url).toBe(url.replace(/:[^:@]*@/, ":****@"));
    }
  });

  it("links nothing in a URL cut short before an @ in the same word, so no part of a password is shown", async () => {
    for (const text of [
      "http://admin:pa{ss@192.0.2.10/",
      "http://admin:12{3@192.0.2.10/",
      "http://admin:12}3@192.0.2.10/",
      "http://admin:12|3@192.0.2.10/",
      "http://admin:12^3@192.0.2.10/",
      "http://admin:12`3@192.0.2.10/",
      'http://admin:12"3@192.0.2.10/',
      "http://admin:12!{3@192.0.2.10/",
      "http://admin:12.{3@192.0.2.10/",
      "http://admin:1@192.0.2.10:8{0@x",
    ]) {
      expect(await ravenLinks(text), text).toEqual([]);
    }
  });

  it("links ordinary URLs exactly as the addon's own pattern does", async () => {
    for (const text of [
      "http://10.10.11.5:8080/path?a=1",
      "https://forge.htb/",
      "(http://forge.htb/)",
      "http://forge.htb/.",
      "visit https://forge.htb/login, then http://10.10.11.5/x?y=1#z.",
      "[http://[2001:db8::1]:8080/]",
      "'http://forge.htb/a' \"http://forge.htb/b\" <http://forge.htb/c>",
      "http://10.10.11.5/~user@host and http://10.10.11.5/login?next=a@b",
      "http://user@192.0.2.10/ and http://user:pass@192.0.2.10:8080/a",
      "HTTPS://FORGE.HTB/ and http://forge.htb/a!b",
      "x@y http://forge.htb/ a@b",
    ]) {
      expect(await ravenLinks(text), text).toEqual(await links(text));
    }
  });

  it("follows a URL across a soft wrap as the addon does", async () => {
    const url = "http://admin:Winter2026!@192.0.2.10/manager/html";
    expect(await ravenLinks(url, 20)).toEqual([url]);
  });

  it("takes a match whole or not at all, so a hostile line of cut URLs costs one pass per URL", async () => {
    // Letting the engine back off a cut match one character at a time takes seconds on this line.
    const text = "http://".repeat(1000) + "{@x";
    const start = performance.now();
    expect(await ravenLinks(text, 7100)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
