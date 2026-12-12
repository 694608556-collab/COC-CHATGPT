import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

// 原生菜单展开时由操作系统绘制。检查真正的 JSX 元素，忽略说明文字和注释。
it('所有界面统一使用应用内下拉菜单', () => {
  const native: string[] = []
  for (const dir of ['../src/renderer/src/', '../src/shared/']) {
    const root = fileURLToPath(new URL(dir, import.meta.url))
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) =>
      name.endsWith('.tsx')
    )
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8')
      if (!text.includes('<select')) continue
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
      function inspect(node: ts.Node) {
        if (
          (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          node.tagName.getText(source) === 'select'
        )
          native.push(file + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1))
        ts.forEachChild(node, inspect)
      }
      inspect(source)
    }
  }
  expect(native).toEqual([])
})
