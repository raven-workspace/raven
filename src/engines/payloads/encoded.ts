/** A base64 run long enough to wrap past 4 lines, raw or URL-encoded (`+ / =` as `%2B %2F %3D`, SQL's run commands). */
const ENCODED = /(?:[A-Za-z0-9+/=]|%2B|%2F|%3D){200,}/i;

/**
 * Whether a payload carries an encoded blob (a PowerShell `-e` argument, the Encode generator's output), which the
 * Payloads tab shortens (design spec §5.5, Long payloads). A readable command never matches.
 */
export const isEncoded = (text: string): boolean => ENCODED.test(text);
