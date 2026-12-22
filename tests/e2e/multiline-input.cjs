'use strict'
// Isolated Chromium DOM control. This is NOT the Electron/SQLite acceptance run.
// From desktop: node tests/e2e/multiline-input.cjs
/* global document, InputEvent, performance, __dirname, window, console, process */
async function run() {
  const { chromium } = await import('@playwright/test')
  const { default: assert } = await import('node:assert/strict')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const crypto = await import('node:crypto')
  const { default: ts } = await import('typescript')
  const source = fs.readFileSync(path.join(__dirname, '../../src/renderer/src/multiline-input.ts'), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.CommonJS } }).outputText
  const block = '压力调查员 2026-03-03 19:00:00\n' + '仅供离线压力正文。甲乙丙丁，换行、空格 与 emoji🙂。'.repeat(20) + '\n'
  const original = block.repeat(Math.ceil(1048576 / block.length)).slice(0, 1048576) + '\n终点唯一标记长文120e'
  const changed = original + '\n保存尾部🙂\t 空格  \nEND-120e'
  const hash = text => crypto.createHash('sha256').update(text).digest('hex')
  const check = async (field, expected) => {
    const actual = await field.inputValue()
    assert.equal(actual.length, expected.length)
    assert.equal(hash(actual), hash(expected))
  }
  const log = obj => process.stdout.write(JSON.stringify(obj) + '\n')

  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true })
  try {
    log({ control:'isolated textarea, no app or database', browser: browser.version(), sourceSHA256:hash(source) })
    const page = await browser.newPage()
    await page.context().setOffline(true)
    await page.setContent('<textarea rows="8" style="width:640px;font-size:13px"></textarea>')
    await page.addScriptTag({content: 'const exports = {};\n' + compiled + '\nwindow.hook = exports.handleMultilineInput;'})
    const field = page.locator('textarea')
    const reset = async (text, hook = true) => field.evaluate((old, { text, hook }) => {
      const t = old.cloneNode(false)
      old.replaceWith(t)
      t.value = text
      t.focus()
      window.inputs = 0
      if (hook) t.addEventListener('beforeinput', window.hook)
      t.addEventListener('input', () => ++window.inputs)
    }, { text, hook })
    for (const hook of [false,true]) {
      const old = original.slice(0,65536), next = old + '\n尾🙂'
      await reset(old, hook)
      await field.fill(next)
      await check(field, next)
      const inputs = await page.evaluate(() => window.inputs)
      if (hook) assert.equal(inputs, 1)
      log({ test:'64Ki multiline', hook, inputs, exact:true })
    }
    await reset(original)
    const start = performance.now()
    await field.fill(changed)
    const elapsed = performance.now()-start
    await check(field, changed)
    const inputs = await page.evaluate(() => window.inputs)
    assert.equal(inputs, 1)
    await field.press('Control+z')
    await check(field, original)
    await field.press('Control+y')
    await check(field, changed)
    log({ test:'1Mi fill', inputs, elapsed, length:changed.length, sha256:hash(changed), exact:true, undo:true, redo:true })
    const base = '开🙂旧文尾巴', paste = '\n<&amp;> </textarea> <b>原样保留</b> \u00a0 \r\n' + '甲\t乙  🙂\r\n'.repeat(3000)
    const expected = '开🙂' + paste.replace(/\r\n/g, '\n') + '尾巴'
    await reset(base)
    const result = await field.evaluate((t, paste) => {
      t.setSelectionRange(3, 5)
      const event = new InputEvent('beforeinput', { inputType:'insertFromPaste', data:paste, bubbles:true, cancelable:true })
      t.dispatchEvent(event)
      return {handled:event.defaultPrevented, caret:t.selectionStart, end:t.selectionEnd, inputs:window.inputs,
        elements:document.querySelectorAll('b').length}
    },paste)
    assert.deepEqual(result,{handled:true, caret:expected.length-2, end:expected.length-2, inputs:1, elements:0})
    await check(field, expected)
    await field.press('Control+z')
    await check(field, base)
    await field.press('Control+y')
    await check(field, expected)
    log({ test:'synthetic beforeinput paste, middle selection', ...result, exact:true, undo:true, redo:true })
    const sample = '一行🙂\t  末尾空格   \n'.repeat(1400)
    for (const [scenario, old, next] of [
      ['append after LF', sample, sample+'附加文本'],
      ['prepend before LF', sample, '前言'+sample],
      ['replace, keep LF', sample, '新段🙂\n'.repeat(4000)],
      ['replace middle emoji', '前言\n🙂原文\n'+sample, '前言\n🙃新文\n'+sample],
      ['whole replacement', sample+'尾', '更换全部文字💡\t   \n'.repeat(1600)+'完']
    ]) {
      await reset(old)
      await field.fill(next)
      await check(field, next)
      const result = await field.evaluate(t=>({ count:window.inputs, start:t.selectionStart, end:t.selectionEnd }))
      assert.deepEqual(result,{ count:1, start:next.length, end:next.length })
      await field.press('Control+z')
      await check(field, old)
      await field.press('Control+y')
      await check(field, next)
      log({test:scenario,...result,exact:true,undo:true,redo:true})
    }
    await reset('起始'+sample+'结尾')
    const restore = await field.evaluate((t, sample) => {
      const old = t.value
      const original = document.execCommand
      const cases = []
      try {
        for (const throws of [false,true]) {
          const start = 2, end = start + sample.length
          t.setSelectionRange(start, end, 'backward')
          let attempted = false
          document.execCommand = () => {
            attempted = t.selectionStart === end && t.selectionEnd === end
            if (throws) throw Error('unsupported')
            return false
          }
          const e = new InputEvent('beforeinput',{inputType:'insertText',data:sample+'新文',bubbles:true,cancelable:true})
          t.dispatchEvent(e)
          cases.push(attempted && !e.defaultPrevented && t.value === old && t.selectionStart === start &&
            t.selectionEnd === end && t.selectionDirection === 'backward')
        }
      } finally {document.execCommand = original}
      return cases
    },sample)
    assert.deepEqual(restore,[true,true])
    log({test:'command refusal / throw', selectionRestored:restore, exact:true})
    const fallback = await field.evaluate((t, paste) => {
      t.value = '行尾换行\n'
      t.select()
      const e = new InputEvent('beforeinput',{inputType:'insertText',data:paste+'末行',bubbles:true,cancelable:true})
      t.dispatchEvent(e)
      return !e.defaultPrevented && t.value === '行尾换行\n'
    }, paste)
    assert.equal(fallback,true)
    log({test:'old trailing LF selection left to native route', fallback, ok:true})
  } finally { await browser.close() }
}
run().catch(error => {console.error(error);process.exitCode = 1})
