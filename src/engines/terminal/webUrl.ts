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
