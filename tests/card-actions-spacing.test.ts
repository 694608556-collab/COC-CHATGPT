import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..')
const styles = fs.readFileSync(path.join(root, 'src/renderer/src/styles.css'), 'utf8')

describe('character list and editor action spacing', () => {
  it('leaves bottom padding under the skills summary without an extra toolbar', () => {
    expect(styles).toMatch(/\.character-card \{[^}]*min-height: 172px;\s*padding-bottom: 14px;/)
    const skills = styles.match(/\.character-card > \.character-skills \{([^}]+)\}/)?.[1]
    expect(skills).toContain('margin-top: auto')
    expect(skills).toContain('min-width: 0')
    expect(skills).not.toContain('border-top')
    expect(styles).not.toContain('.character-card-actions')
  })

  it('gives the two editor actions matching width and height with room for the longer label', () => {
    expect(styles).toMatch(/\.character-edition-row > \.secondary \{[^}]*5em[^}]*white-space: nowrap;/)
    expect(styles).toMatch(/\.character-edition-row > \.secondary[^{]*\{[^}]*min-height:\s*40px/)
  })

  it('keeps the full card clickable and removes the old overlay buttons', () => {
    expect(styles).toMatch(/\.character-card-main::after \{[^}]*inset: 0;[^}]*z-index: 1;/)
    expect(styles).not.toContain('.character-card-heading .secondary')
    expect(styles).not.toContain('.character-card-actions .icon-button')
  })
})
