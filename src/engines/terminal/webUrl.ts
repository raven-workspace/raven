/**
 * Whether a link the terminal found may be copied on a click (RAV-125): an `http://` or `https://` URL. Anything
 * else in the output (`file:`, `javascript:`, `obsidian:`…) stays inert.
 */
export function isWebUrl(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}

/**
 * The userinfo of an http(s) URL as written, with where it starts, or null when it has none. The authority runs from
 * after `//` to the first `/`, `\`, `?` or `#`, and its userinfo is everything before the last `@` in it, as the WHATWG
 * URL parser reads it. An empty userinfo (`http://@host/`) counts as none: it names no one.
 */
function userinfoOf(uri: string): { start: number; text: string } | null {
  const start = uri.indexOf("//") + 2;
  const end = uri.slice(start).search(/[/\\?#]/);
  const authority = end === -1 ? uri.slice(start) : uri.slice(start, start + end);
  const at = authority.lastIndexOf("@");
  return at > 0 ? { start, text: authority.slice(0, at) } : null;
}

/**
 * Whether an http(s) URL carries credentials (RAV-128): a username, with or without a password, as in
 * `http://user:pass@192.0.2.5/` or `http://user@192.0.2.5/`. A clicked link that does is copied as a secret.
 */
export function hasUserinfo(uri: string): boolean {
  return isWebUrl(uri) && userinfoOf(uri) !== null;
}

/**
 * The URL as written with its password, if any, replaced by `mask` (RAV-128): `http://user:••••••••@192.0.2.5/`
 * with Raven's `MASK`. As pip prints a URL that carries a password, only the password goes; the username and the rest
 * stay as written. The mask is passed in so the notice uses the one mask Raven shows every secret with.
 */
export function maskPassword(uri: string, mask: string): string {
  const userinfo = isWebUrl(uri) ? userinfoOf(uri) : null;
  const colon = userinfo?.text.indexOf(":") ?? -1;
  if (!userinfo || colon === -1) return uri;
  const passwordStart = userinfo.start + colon + 1;
  return `${uri.slice(0, passwordStart)}${mask}${uri.slice(userinfo.start + userinfo.text.length)}`;
}

/**
 * The pattern the terminal finds links with (RAV-205): `@xterm/addon-web-links`' own `strictUrlRegex`, with two
 * changes so a link never ends inside a URL's credentials.
 *
 * - Its userinfo, the part before `@`, may hold `!`, `*`, `'`, `(` and `)`, which the addon's pattern stops at. The
 *   WHATWG URL parser keeps them as written there, so `http://admin:Winter2026!@192.0.2.10/` links whole, is copied as
 *   a secret and has its password masked (RAV-128), where the addon linked `http://admin:1234` out of
 *   `http://admin:1234!@192.0.2.10/` and read the start of the password as a port.
 * - A match cut short by a character neither pattern takes (`{`, `}`, `|`, `^`, a backtick…) is no link when an `@`
 *   follows in the same word: the text there isn't a URL as written, and the part before the cut can be the start of
 *   a password. Every shorter match ends before the same `@`, so none of them links either.
 *
 * Everything else is the addon's pattern, so a URL with no userinfo links exactly as it would without this one. The
 * addon still keeps only a match the URL parser reads back unchanged.
 */
export const TERMINAL_URL_REGEX =
  /(?=((https?|HTTPS?):[/]{2}(?:[^\s"{}|\\^<>`/?#@]+@)?[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]))\1(?!\S*@)/;
