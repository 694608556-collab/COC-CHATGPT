import { describe, expect, it } from 'vitest'
import { bulkText, commonEdges } from '../src/renderer/src/multiline-input'

const sample = '甲🙂\r\n乙\t  '.repeat(4096)
const event = (overrides: Partial<InputEvent> = {}): InputEvent =>
  ({ inputType: 'insertText', cancelable: true, data: sample, ...overrides } as InputEvent)

describe('desktop multi-line input', () => {
  it('matches textarea line endings without changing tabs, spaces or emoji', () => {
    expect(bulkText(event())).toBe(sample.replaceAll('\r\n', '\n'))
    expect(bulkText(event({ inputType: 'insertFromPaste', data: sample + '\r尾' }))).toBe(
      sample.replaceAll('\r\n', '\n') + '\n尾'
    )
  })

  it('uses only the plain text paste channel', () => {
    const dataTransfer = { getData: (type: string) => type === 'text/plain' ? sample : '<b>wrong</b>' }
    expect(bulkText(event({ inputType: 'insertFromPaste', data: null, dataTransfer: dataTransfer as DataTransfer })))
      .toBe(sample.replaceAll('\r\n', '\n'))
  })

  it('leaves short edits, single lines and unsupported content to the native field', () => {
    for (const data of [null, '', 'a\nb', 'a'.repeat(16384), sample + '\0']) {
      expect(bulkText(event({ data }))).toBeUndefined()
    }
    expect(bulkText(event({ data: 'a'.repeat(16383) + '\n' }))).toHaveLength(16384)
  })

  it('does not consume IME, undo, redo, dropped, already handled or noncancelable input', () => {
    for (const overrides of [
      { isComposing: true }, { inputType: 'insertCompositionText' }, { inputType: 'historyUndo' },
      { inputType: 'historyRedo' }, { inputType: 'insertFromDrop' }, { defaultPrevented: true },
      { cancelable: false }
    ]) expect(bulkText(event(overrides))).toBeUndefined()
  })
})

describe('preserve unchanged whole lines in a bulk edit', () => {
  it('accepts append, prepend and middle changes including a final LF', () => {
    expect(commonEdges('旧文\n', '旧文\n加字')).toEqual({prefix: 3, suffix: 0})
    expect(commonEdges('旧文\n', '前缀旧文\n')).toEqual({prefix: 0, suffix: 3})
    expect(commonEdges('旧文\n', '新文\n')).toEqual({prefix: 0, suffix: 1})
    expect(commonEdges('头\n🙂旧\n尾', '头\n🙃新\n尾')).toEqual({prefix: 2, suffix: 2})
  })
  it('does not cut a surrogate pair, merge a pure deletion or split a combining mark', () => {
    expect(commonEdges('🙂\ne\u0301', '🙃\ne\u0300')).toEqual({prefix: 0, suffix: 0})
    expect(commonEdges('\ud83d', '🙂')).toEqual({prefix: 0, suffix: 0})
    expect(commonEdges('\ude42', '🙂')).toEqual({prefix: 0, suffix: 0})
    expect(commonEdges('旧文\n尾', '旧文')).toEqual({prefix: 0, suffix: 0})
  })
  it('reconstructs exact input with no overlapping untouched text', () => {
    const cases = ['', '\n', '\n\n', '🙂哈', '🙂哈\n', '🙂哈\n尾', '🙂\n\n末行', '🙃哈\n尾', '空格  \t\n']
    for (const old of cases) for (const next of cases) {
      const {prefix, suffix} = commonEdges(old, next)
      expect(prefix + suffix).toBeLessThanOrEqual(Math.min(old.length, next.length))
      expect(old.slice(0, prefix) + next.slice(prefix, next.length - suffix) +
        old.slice(old.length - suffix)).toBe(next)
    }
  })
})
