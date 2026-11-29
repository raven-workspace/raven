// The shell prompt rules against the fixture their Rust port runs too (src-tauri/src/terminal/prompts.rs), so the
// log entry tab's splitter and Capture's caught-shell splitter (docs/specs/terminal.md §7, RAV-85) can't drift apart.
import { describe, expect, it } from 'vitest'
import rules from '../../fixtures/prompt-rules.json'
import { detectPrompt, kaliPromptHeader, splitPaste } from '../../../engines/parse/logPaste'

describe('the shared prompt rules', () => {
  it.each(rules.prompts)('detectPrompt($line)', ({ line, prompt }) => {
    expect(detectPrompt(line)).toEqual(prompt)
  })

  it.each(rules.headers)('kaliPromptHeader($line)', ({ line, shell }) => {
    expect(kaliPromptHeader(line)).toBe(shell)
  })

  it.each(rules.transcripts)('splitPaste splits $name', ({ text, blocks }) => {
    expect(splitPaste(text)).toEqual(blocks)
  })
})
