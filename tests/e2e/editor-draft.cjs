'use strict'
// Isolated React component control. Run from desktop with Node, esbuild and
// @playwright/test. Parent state is in memory. No Electron, IPC or user DB.
/* global __filename, __dirname, window, console, process */
async function run() {
  const { chromium } = await import('@playwright/test')
  const { default: assert } = await import('node:assert/strict')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const crypto = await import('node:crypto')
  // Use the esbuild dependency installed with the desktop bundler in pnpm's isolated tree.
  const { createRequire } = await import('node:module')
  const bundler = createRequire(createRequire(__filename).resolve('electron-vite'))
  const { build } = bundler('esbuild')
  const dir=path.resolve(__dirname,'../../src/renderer/src')
  const source=fs.readFileSync(path.join(dir,'App.tsx'),'utf8')
  const hash=x=>crypto.createHash('sha256').update(x).digest('hex')
  const component=(name,next)=>{
    const start=source.indexOf('function '+name+'(')
    const end=source.indexOf('function '+next+'(',start)
    assert(start>=0 && end>start)
    return source.slice(start,end)
  }
  const harness=[
    "import { createRoot } from 'react-dom/client'",
    "import { useLayoutEffect, useRef, useState } from 'react'",
    "import { ManualPreview } from '../../shared/LogbookTools'",
    "import { SelectField } from '../../shared/SelectField'",
    "import { handleMultilineInput } from './multiline-input'",
    component('Modal','ModuleEditor'),component('RecordEditor','SequencePickerDialog'),
    "window.saved={id:'test', expectedUpdatedAt:'guard', moduleId:'1', name:'原名称', playDate:'2026-03-01', link:'', manualContent:'原始正文'}",
    "function Parent(){const [draft,setDraft]=useState(window.saved);return draft?",
    "<RecordEditor draft={draft} modules={[{id:'1',name:'虚构模组'}]} onChange={setDraft} onCancel={()=>setDraft(null)}",
    "onSave={d=>{window.saved=d;setDraft(null)}}/>:<button onClick={()=>setDraft(window.saved)}>重新打开</button>}",
    "createRoot(document.getElementById('root')).render(<Parent/>)"
  ].join('\n')
    const content=(await build({stdin:{contents:harness,resolveDir:dir,loader:'tsx'},
      write:false,bundle:true,platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}})).outputFiles[0].text
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  try{
    const page=await browser.newPage()
    await page.context().setOffline(true)
    const errors=[]
    page.on('pageerror',e=>errors.push(String(e)))
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({content})
    page.setDefaultTimeout(8000)
    const body=page.locator('textarea').first(), name=page.getByLabel('场次名称'), date=page.getByLabel('跑团日期')
    const get=()=>page.evaluate(()=>window.saved)
    const press=label=>page.getByRole('button',{name:label,exact:true}).click()
    const original=await get()
    const text='跑团🙂\t  两个空格\n'.repeat(3000)+'最后一段'
    await body.fill(text)
    await name.fill('取消测试')
    await date.fill('2026-05-03')
    assert.equal(await body.inputValue(),text)
    await press('取消')
    await press('重新打开')
    assert.deepEqual(await get(),original)
    assert.equal(await body.inputValue(),original.manualContent)
    await body.fill(text)
    await name.fill('新名称')
    await date.fill('2026-05-04')
    await press('保存场次')
    await press('重新打开')
    assert.deepEqual(await get(),{...original,manualContent:text,name:'新名称',playDate:'2026-05-04'})
    assert.equal(await body.inputValue(),text)
    assert.equal(await name.inputValue(),'新名称')
    assert.equal(await date.inputValue(),'2026-05-04')
    await name.fill('更改后立刻保存')
    await body.fill(text+'\n又一行')
    await press('保存场次')
    await press('重新打开')
    assert.equal(await body.inputValue(),text+'\n又一行')
    assert.equal(await name.inputValue(),'更改后立刻保存')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({control:'RecordEditor and Modal from source, in-memory parent only',
      appSource:hash(source),browser:browser.version(),chars:text.length,bodySHA256:hash(text),
      cancelReopenPreserved:true,bodyNameDateSaveReopen:true,versionGuardPreserved:true,immediateSave:true,errors}))
  } finally{await browser.close()}
}
run().catch(error=>{console.error(String(error).slice(0,500));process.exitCode=1})
