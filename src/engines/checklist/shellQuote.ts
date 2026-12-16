export type QuoteContext = 'bare' | 'single' | 'double';

interface Frame {
  q: QuoteContext;
  /** What closes this frame: a `$(…)` body's `)` at depth 0, a backtick body's next backtick, or nothing (the line). */
  close: ')' | '`' | null;
  depth: number;
}

/**
 * Walks `text` up to `end` as bash and zsh read it: `'` and `"` toggle, a backslash escapes outside single quotes
 * (unless `escapes` is false), and `$(…)` (nesting and `$((…))` included) and backticks open a fresh (bare) context
 * their closer ends. `atTop` is called at each character outside every quote and substitution; returning true stops
 * the walk there.
 */
function scan(
  text: string,
  end: number,
  atTop?: (i: number) => boolean,
  escapes = true,
): { ctx: QuoteContext; unmodelled: boolean; stop: number | null } {
  const stack: Frame[] = [{ q: 'bare', close: null, depth: 0 }];
  let unmodelled = false;
  for (let i = 0; i < end; i++) {
    const top = stack[stack.length - 1];
    const ch = text[i];
    if (top.q === 'single') {
      if (ch === "'") top.q = 'bare';
    } else if (top.close === '`' && ch === '`') {
      stack.pop();
    } else if (ch === '\\' && escapes) {
      i++;
    } else if (ch === '`') {
      unmodelled = true;
      stack.push({ q: 'bare', close: '`', depth: 0 });
    } else if (ch === '$' && text[i + 1] === '(') {
      stack.push({ q: 'bare', close: ')', depth: 0 });
      i++;
    } else if (top.q === 'double') {
      if (ch === '"') top.q = 'bare';
    } else if (ch === '$' && text[i + 1] === "'") {
      unmodelled = true;
    } else if (ch === "'") top.q = 'single';
    else if (ch === '"') top.q = 'double';
    else if (ch === '(') top.depth++;
    else if (ch === ')' && top.close === ')' && top.depth === 0) stack.pop();
    else if (ch === ')' && top.depth > 0) top.depth--;
    else if (stack.length === 1 && atTop?.(i)) return { ctx: 'bare', unmodelled, stop: i };
  }
  return { ctx: stack[stack.length - 1].q, unmodelled, stop: null };
}

/**
 * The shell quoting state at `pos` in `template`: `'` and `"` toggle, a backslash escapes outside single quotes, and
 * `$(…)` or a backtick opens a fresh (bare) context that its `)` or backtick closes. Not modelled: `$'…'` (ANSI-C)
 * quoting, and the backslash rules inside backticks; see `hasUnmodelledQuoting`.
 */
export function quoteContextAt(template: string, pos: number): QuoteContext {
  return scan(template, pos).ctx;
}

/** True when the template uses a shape `quoteContextAt` does not model (`$'…'` outside single quotes, backticks). */
export function hasUnmodelledQuoting(template: string): boolean {
  return scan(template, template.length).unmodelled;
}

/**
 * The index of the first character of `line` outside every quote, `$(…)` and backtick body for which `test` is true,
 * or null. An unclosed quote or substitution runs to the end of the line, as the shell would keep reading. A backslash
 * escapes nothing here: a caught Windows shell's `cd C:\Users\bob\; type x` must still split after the path.
 */
export function firstTopLevel(line: string, test: (i: number) => boolean): number | null {
  return scan(line, line.length, test, false).stop;
}

const SAFE_BARE = /^[A-Za-z0-9@%+=:,./_-]+$/;
/** POSIX single-quoting: wraps `v` in '…', and an embedded ' becomes '\'' . */
export const singleQuoted = (v: string): string => `'${v.replace(/'/g, `'\\''`)}'`;

/** Escape `value` for a Bourne shell at the given quoting context so it stays one literal word. */
export function shellEscape(value: string, ctx: QuoteContext): string {
  if (ctx === 'single') return value.replace(/'/g, `'\\''`);
  // `!` is history expansion in interactive bash and zsh, even inside double quotes: leave the quotes for it.
  if (ctx === 'double') return value.replace(/["$`\\]/g, '\\$&').replace(/!/g, `"'!'"`);
  // A leading `=` is zsh `=cmd` expansion even though `=` is otherwise safe.
  return SAFE_BARE.test(value) && !value.startsWith('=') ? value : singleQuoted(value);
}
