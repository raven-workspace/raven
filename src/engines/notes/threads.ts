/** Open threads: lines of field notes that start (after indentation) with `? `. Lines are 0-based. */
export interface Thread {
  line: number;
  text: string;
}

const PREFIX = "? ";
const FENCE = /^\s*(```|~~~)/;

/** Indices of lines inside fenced code blocks (fence lines included). */
function fencedLines(lines: string[]): Set<number> {
  const out = new Set<number>();
  let fence: string | null = null;
  lines.forEach((l, i) => {
    const m = FENCE.exec(l);
    if (fence) {
      out.add(i);
      if (m && m[1] === fence) fence = null;
    } else if (m) {
      fence = m[1]!;
      out.add(i);
    }
  });
  return out;
}

export function openThreads(body: string): Thread[] {
  const lines = body.split("\n");
  const fenced = fencedLines(lines);
  const out: Thread[] = [];
  lines.forEach((l, line) => {
    if (fenced.has(line)) return;
    const t = l.trimStart();
    if (t.startsWith(PREFIX)) out.push({ line, text: t.slice(PREFIX.length).replace(/\r$/, "").trim() });
  });
  return out;
}

function mapLine(body: string, line: number, f: (indent: string, rest: string) => string): string {
  const lines = body.split("\n");
  const l = lines[line];
  if (l === undefined) return body;
  const rest = l.trimStart();
  lines[line] = f(l.slice(0, l.length - rest.length), rest);
  return lines.join("\n");
}

/** Adds `? ` to the line, or removes it when already there. */
export function toggleThreadPrefix(body: string, line: number): string {
  return mapLine(body, line, (indent, rest) => (rest.startsWith(PREFIX) ? indent + rest.slice(PREFIX.length) : indent + PREFIX + rest));
}

/** Marks an open thread `✓` (panned out) or `✗` (dead end). Other lines are untouched. */
export function closeThread(body: string, line: number, outcome: "panned" | "dead"): string {
  return mapLine(body, line, (indent, rest) =>
    rest.startsWith(PREFIX) ? `${indent}${outcome === "panned" ? "✓" : "✗"} ${rest.slice(PREFIX.length)}` : indent + rest,
  );
}

/** What typing `+` or `x` right after the `?` of an open thread line asks for (design §2.8). */
export interface TypedClose {
  line: number;
  text: string;
  /** `+` closes as panned out on the spot; `x` opens the closing popover on Dead end. */
  outcome: "panned" | "dead";
  /** Offset of the line's `?` in the body. */
  mark: number;
}

/**
 * Whether `next` is `prev` with one `+` or `x` inserted right after the `?` of an open thread line (`? …` becoming
 * `?+ …` or `?x …`). Anything else (several characters, a deletion, the key elsewhere on the line, a fenced line) is
 * null. It sees only text: the caller checks the change was a typed key, not a paste or an undo.
 */
export function typedClose(prev: string, next: string): TypedClose | null {
  if (next.length !== prev.length + 1) return null;
  let at = 0;
  while (at < prev.length && prev[at] === next[at]) at++;
  const key = next[at];
  if ((key !== "+" && key !== "x") || next.slice(at + 1) !== prev.slice(at)) return null;
  // The key went in right after a "?": `at - 1` is the "?", which starts an open thread line.
  if (prev[at - 1] !== "?") return null;
  const line = prev.slice(0, at).split("\n").length - 1;
  const thread = openThreads(prev).find((t) => t.line === line);
  if (!thread) return null;
  const lineStart = prev.lastIndexOf("\n", at - 1) + 1;
  const indent = prev.slice(lineStart).length - prev.slice(lineStart).trimStart().length;
  if (lineStart + indent !== at - 1) return null;
  return { line, text: thread.text, outcome: key === "+" ? "panned" : "dead", mark: at - 1 };
}

/** The body as shown while `?x` holds the popover open: the `x` back after that line's `?`. */
export function withTypedMark(body: string, line: number): string {
  return mapLine(body, line, (indent, rest) => (rest.startsWith(PREFIX) ? `${indent}?x${rest.slice(1)}` : indent + rest));
}
