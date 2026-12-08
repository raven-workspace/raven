import {
  portChoices,
  HOST_GOALS,
  ENGAGEMENT_SETUP,
  AD_PLAYBOOKS,
  LATERAL_MOVEMENT_GOALS,
  type ChecklistGoal,
  type FillInput,
} from "../../engines/checklist";
import { canonicalToken, findPlaceholders } from "../../engines/checklist/template";
import { examList, examScope } from "../../engines/exam";
import type { LibraryCommand } from "../../engines/library/types";
import type { Engagement } from "../../types/engagement";
import { fillLibraryCommand, type FilledCommand } from "../commands/filledCommand";
import { filePickFor, pickOverrides } from "./filePick";
import { portPickKey, usePortPickStore } from "./portPick";

const GOAL_BY_ID = new Map<string, ChecklistGoal>(
  [...HOST_GOALS, ...ENGAGEMENT_SETUP, ...LATERAL_MOVEMENT_GOALS, ...AD_PLAYBOOKS.flatMap((p) => p.goals)].map((g) => [g.id, g]),
);

/**
 * `input` as a step fills it on the host's checklist: the step's {FILE} pick (per host) under what was typed, and its
 * {PORT} choices (the host's open ports matching the step's `applies`), the picked one (default the lowest) first.
 * `port` is the step's port chip, when it has a choice to make.
 */
export function goalFillInput(goalId: string, input: FillInput): { input: FillInput; port?: { key: string; choices: number[]; picked: number } } {
  const pick = pickOverrides(filePickFor(input.host.id));
  if (Object.keys(pick).length > 0) input = { ...input, overrides: { ...pick, ...input.overrides } };
  const choices = portChoices(input, GOAL_BY_ID.get(goalId));
  if (choices.length === 0) return { input };
  const key = portPickKey(input.host.id, goalId);
  const pickedPort = usePortPickStore.getState().picks[key];
  const picked = pickedPort !== undefined && choices.includes(pickedPort) ? pickedPort : choices[0]!;
  return { input: { ...input, portHint: [picked, ...choices.filter((p) => p !== picked)] }, port: { key, choices, picked } };
}

/** The `library` commands for a goal, filled for this host and filtered by the engagement's exam rules. */
export function goalCommands(goalId: string, base: FillInput, eng: Engagement, library: LibraryCommand[]): { commands: FilledCommand[]; hadAny: boolean } {
  const all = library.filter((c) => c.goals.includes(goalId));
  const { input, port } = goalFillInput(goalId, base);
  const { shown, msfMarker } = examList(all, examScope(eng, input.host.id));
  const commands = shown.map((c) => {
    const f = fillLibraryCommand(c, input, msfMarker.has(c.id));
    if (port && port.choices.length > 1 && findPlaceholders(c.template).some((p) => canonicalToken(p.raw) === "PORT")) f.portToken = port;
    return f;
  });
  return { commands, hadAny: all.length > 0 };
}
