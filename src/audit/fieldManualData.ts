import * as builtIn from "../engines/library/data/fieldManual";
import { SYNTHETIC_CARDS, SYNTHETIC_COMMANDS } from "./arsenalFixtures";

/**
 * The audit's stand-in for `src/engines/library/data/fieldManual.ts` (swapped in by src/audit/vitePlugin.ts): the
 * Field Manual's built-in cards and commands, or the synthetic ones under `?library=synthetic`, so the audit's Arsenal
 * screens show made-up cards rather than the Field Manual's. Read once, from the URL the page loads with.
 */
const synthetic = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("library") === "synthetic";

export const FIELD_MANUAL_COMMANDS = synthetic ? SYNTHETIC_COMMANDS : builtIn.FIELD_MANUAL_COMMANDS;
export const FIELD_MANUAL_CARDS = synthetic ? SYNTHETIC_CARDS : builtIn.FIELD_MANUAL_CARDS;
