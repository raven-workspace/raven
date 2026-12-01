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
 * `http://user:pass@10.0.0.5/` or `http://user@10.0.0.5/`. A clicked link that does is copied as a secret.
 */
export function hasUserinfo(uri: string): boolean {
  return isWebUrl(uri) && userinfoOf(uri) !== null;
}

/**
 * The URL as written with its password, if any, shown as `****` (RAV-128), the way pip prints an index URL that
 * carries one: `http://user:****@10.0.0.5/`. The username and the rest stay as written.
 */
export function maskPassword(uri: string): string {
  const userinfo = isWebUrl(uri) ? userinfoOf(uri) : null;
  const colon = userinfo?.text.indexOf(":") ?? -1;
  if (!userinfo || colon === -1) return uri;
  const passwordStart = userinfo.start + colon + 1;
  return `${uri.slice(0, passwordStart)}****${uri.slice(userinfo.start + userinfo.text.length)}`;
}
