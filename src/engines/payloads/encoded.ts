/**
 * A base64 run, raw or URL-encoded (`+ / =` as `%2B %2F %3D`, SQL's run commands). 64 characters rules out a word or a
 * path; whether the payload is long enough to shorten is measured where it is shown.
 */
const ENCODED = /(?:[A-Za-z0-9+/=]|%2B|%2F|%3D){64,}/i;

/**
 * Whether a payload carries an encoded blob (a PowerShell `-e` argument, the Encode generator's output), which the
 * Payloads tab shortens when it runs past 4 lines (design spec §5.5, Long payloads). A readable command never matches.
 */
export const isEncoded = (text: string): boolean => ENCODED.test(text);
