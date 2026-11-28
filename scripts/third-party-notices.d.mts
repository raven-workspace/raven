// Types for the parts of third-party-notices.mjs that src/test/thirdPartyNotices.test.ts checks.
export type SpdxTree = { id: string } | { and: SpdxTree[] } | { or: SpdxTree[] };
export function parseSpdx(expr: string): SpdxTree;
export function chooseLicences(tree: SpdxTree, list: string[]): string[] | null;
export type Run = {
  problems: string[];
  texts: Map<string, { licence: string; text: string }>;
  acceptedLicences(who: string, expr: unknown): string[] | null;
  registerText(licence: string, text: string): string;
};
export function createRun(accepted: string[]): Run;
