/**
 * Whether a link the terminal found may be copied on a click (RAV-125): an `http://` or `https://` URL. Anything
 * else in the output (`file:`, `javascript:`, `obsidian:`…) stays inert.
 */
export function isWebUrl(uri: string): boolean {
  return /^https?:\/\//i.test(uri);
}
