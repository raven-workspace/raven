import type { SectionKind } from "../../types/report";
import { HOUSE_CLEANING, INTRODUCTION, RECOMMENDATIONS, SCOPE } from "./frontMatter";
import { blockSource } from "./page/block";
import type { BlockSource } from "./page/source";
import type { PageMeta, ReportNode } from "./types";

/**
 * Guide notes (spec §10.5, design spec §5.7): fixed text written into Raven, opened from a marker beside a part of the
 * report in the editor and never in the PDF. Each says what the part is for, where Raven filled it from, and one tip, in the spirit of the mock
 * report's "From your notes" callouts. They never offer wording for the report and are never generated (§3).
 */
export type GuideId =
  | "introduction"
  | "scope"
  | "summary"
  | "findings-table"
  | "recommendations"
  | "considerations"
  | "methodology"
  | "house-cleaning"
  | "ports"
  | "result"
  | "vuln"
  | "steps"
  | "exploit"
  | "post"
  | "additional"
  | "tested"
  | "attack-path"
  | "appendix"
  | "page";

/** The id stored in Settings (`reportGuidesHidden`) that hides every guide note. */
export const ALL_GUIDES = "*";

export const GUIDES: Record<GuideId, { title: string; body: string }> = {
  introduction: {
    title: "Introduction",
    body: "What the report covers and what it must include. Raven copied it from Settings, Report details. Write it there once and every new report starts with it.",
  },
  scope: {
    title: "Scope",
    body: "Every host in scope, with the IP it had while you tested it. Raven builds the table from your hosts. After a lab revert, check the IPs are the ones you tested against.",
  },
  summary: {
    title: "High-level summary",
    body: "The short version for a reader who reads nothing else: what you got, and the root causes that repeat. Look for the same cause on more than one host.",
  },
  "findings-table": {
    title: "Findings table",
    body: "Your findings from every host, sorted by severity. Raven fills it from Findings. A credential that let you move is a finding too.",
  },
  recommendations: {
    title: "Recommendations",
    body: "One fix per root cause, not one per finding. The Remediation lines on your findings are the place to start.",
  },
  considerations: {
    title: "Testing considerations",
    body: "Anything that affected testing, good or bad: VPN drops, machine reverts, time lost. A line or two is enough.",
  },
  methodology: {
    title: "Methodologies",
    body: "How you worked, written once for every host. Raven starts it from your default methodology in Settings. Commands you ran the same way on each host belong here.",
  },
  "house-cleaning": {
    title: "House cleaning",
    body: "Every file or change you left on a target, so it can be removed. Raven lists your cleanup items. Log each upload as you make it: notes usually miss this part.",
  },
  ports: {
    title: "Service enumeration",
    body: "Keep the ports that mattered and say why in Notes. The scan itself is in the log column if you want to show it.",
  },
  result: {
    title: "Result",
    body: "What you got on this machine, with its flags, in one line. Raven fills it from your access and flags. A grader checks it against your proof screenshots.",
  },
  vuln: {
    title: "Vulnerability explanation",
    body: "Explain why the flaw works in neutral, third-person voice: what the software does wrong and what that lets anyone do.",
  },
  steps: {
    title: "Steps to reproduce",
    body: "One step per command, in order, with its output, so a reader can replay it. Raven drafted the steps from your log. A step with nothing under it is a gap a grader can't follow.",
  },
  exploit: {
    title: "Exploit code",
    body: "List every change you made to a public exploit and why. The diff marks the lines; you explain them.",
  },
  post: {
    title: "Post-exploitation",
    body: "What you did after full control: loot, credentials, the next network. Name only the credentials you went on to use.",
  },
  additional: {
    title: "Additional findings",
    body: "Flaws you found that didn't move you forward. Each still needs a severity and a remediation.",
  },
  tested: {
    title: "Also tested",
    body: "What you tried that didn't work. It shows a reader the coverage. Operator mistakes stay private.",
  },
  "attack-path": {
    title: "Attack path",
    body: "The chain through the domain, one row per hop. Raven builds it from your hops and access. The set is graded as a chain, so check no hop is missing.",
  },
  appendix: {
    title: "Appendix",
    body: "Long output moved out of the pages, numbered and linked back to where it was. Move a block here when it's too long to read inline.",
  },
  page: {
    title: "Your page",
    body: "A page for anything the report needs that has no other place. Raven puts nothing here.",
  },
};

/** Sub-section headings that carry a guide, by the page they're drafted on (named in frontMatter.ts), by their text:
 *  how a report saved before headings carried a `heading:` source finds them. */
const HEADING_GUIDES: Partial<Record<SectionKind, Record<string, GuideId>>> = {
  introduction: { [INTRODUCTION.toLowerCase()]: "introduction", [SCOPE.toLowerCase()]: "scope" },
  summary: { [RECOMMENDATIONS.toLowerCase()]: "recommendations" },
  methodology: { [HOUSE_CLEANING.toLowerCase()]: "house-cleaning" },
};

const PHASE_GUIDES: Record<string, GuideId> = { post: "post", additional: "additional", tested: "tested" };

const textOf = (node: ReportNode): string => node.text ?? (node.content ?? []).map(textOf).join("");

/** The guide shown at the top of a whole page, or null. */
export function sectionGuide(kind: SectionKind, placement?: PageMeta["placement"]): GuideId | null {
  switch (kind) {
    case "summary":
    case "considerations":
    case "methodology":
      return kind;
    case "page":
      return placement === "appendix" ? "appendix" : "page";
    default:
      return null;
  }
}

/** The guide a block's `source` carries, or null. */
function sourceGuide(source: BlockSource, kind: SectionKind): GuideId | null {
  switch (source.kind) {
    case "ports":
    case "result":
      return source.kind;
    case "phase-steps":
      return "steps";
    case "finding":
      return source.part === "explanation" ? "vuln" : null;
    case "file":
      return "exploit";
    case "attack-path":
      return "attack-path";
    case "heading":
      return source.name;
    case "phase":
      return source.findingId === null && Object.hasOwn(PHASE_GUIDES, source.phase) ? PHASE_GUIDES[source.phase]! : null;
    case "table":
      switch (source.table) {
        case "findings":
          return "findings-table";
        case "scope-table":
          return "scope";
        case "tested":
          return kind === "engagement-tested" ? "tested" : null;
        case "cleanup":
          return "house-cleaning";
        default:
          return null;
      }
    default:
      return null;
  }
}

/** The guide one block carries: from its source, or for a heading with no source (saved before headings carried one),
 *  from its text. */
function blockGuide(node: ReportNode, kind: SectionKind): GuideId | null {
  const source = blockSource(node);
  if (source) return sourceGuide(source, kind);
  return node.type === "heading" ? (HEADING_GUIDES[kind]?.[textOf(node).trim().toLowerCase()] ?? null) : null;
}

/** A guide and where its marker sits (design spec §5.7, Guide notes): the index path of the block it is level with
 *  (as `posAtPath` reads it), or null for the page's own guide, which sits level with the page's title. */
export interface GuidePlace {
  id: GuideId;
  path: number[] | null;
}

/**
 * The guides a plain page shows, in page order without repeats: the page's own first, then one for the first block
 * that carries each. A guide whose block is a top-level table or text under a sub-heading of its own (a heading below
 * the machine's, carrying no guide) sits level with that heading, as the Report artboard draws Service enumeration
 * and the vulnerability explanation; the Result line under the machine's heading keeps its own line.
 */
export function guidePlaces(doc: ReportNode, kind: SectionKind, placement?: PageMeta["placement"]): GuidePlace[] {
  const out: GuidePlace[] = [];
  const add = (id: GuideId | null, path: number[] | null) => {
    if (id && !out.some((p) => p.id === id)) out.push({ id, path });
  };
  add(sectionGuide(kind, placement), null);
  const walk = (node: ReportNode, path: number[], before: ReportNode | undefined) => {
    const id = blockGuide(node, kind);
    if (id) {
      const lift = path.length === 1 && node.type !== "heading" && before?.type === "heading" && Number(before.attrs?.level ?? 1) >= 2 && blockGuide(before, kind) === null;
      add(id, lift ? [path[0] - 1] : path);
    }
    node.content?.forEach((child, i) => walk(child, [...path, i], node.content![i - 1]));
  };
  doc.content?.forEach((node, i) => walk(node, [i], doc.content![i - 1]));
  return out;
}

/** The guides a plain page shows, in page order without repeats (`guidePlaces`, without the places). */
export function guidesOf(doc: ReportNode, kind: SectionKind, placement?: PageMeta["placement"]): GuideId[] {
  return guidePlaces(doc, kind, placement).map((p) => p.id);
}

/** Whether Settings hides this guide. */
export const guideHidden = (hidden: readonly string[], id: GuideId) => hidden.includes(ALL_GUIDES) || hidden.includes(id);
