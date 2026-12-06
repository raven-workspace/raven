import type { CommandBlock } from '../../types/log'
import type { SourceLines } from './types'

/** Both sets of source lines, in order, each once; undefined when neither has any. */
export function joinLines(a: SourceLines | undefined, b: SourceLines | undefined): SourceLines | undefined {
  if (!a?.length) return b?.length ? [...b] : undefined
  if (!b?.length) return [...a]
  return [...new Set([...a, ...b])].sort((x, y) => x - y)
}

/** Each line number moved down by `offset`: a block's lines, numbered in the entry's whole output. */
export function shiftLines(lines: SourceLines | undefined, offset: number): SourceLines | undefined {
  return lines && offset ? lines.map((l) => l + offset) : lines
}

/** Where each block's output starts, as a line number in the blocks' outputs joined by newlines. */
export function blockStarts(blocks: readonly Pick<CommandBlock, 'output'>[]): number[] {
  const starts: number[] = []
  let at = 0
  for (const b of blocks) {
    starts.push(at)
    at += (b.output ?? '').split('\n').length
  }
  return starts
}
