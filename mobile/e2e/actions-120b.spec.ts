import { test, expect, type Locator } from '@playwright/test'
import { expandModules } from './helpers'

async function compactAction(control: Locator) {
  await expect(control).toBeVisible()
  // Fixed navigation is inside the viewport. Bring the target above it before hit-testing.
  await control.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await expect.poll(() => control.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })).toBe(true)
  const result = await control.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const p = getComputedStyle(el, '::before')
    const range = document.createRange()
    range.selectNodeContents(el)
    const t = range.getBoundingClientRect()
    const h = r.height - parseFloat(p.top) - parseFloat(p.bottom)
    return {
      hit: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
      width: r.width,
      target: r.height,
      height: h,
      free: Math.min(t.left - r.left, r.right - t.right, (h - t.height) / 2),
      overflow: el.scrollWidth - el.clientWidth
    }
  })
  expect(result.hit).toBe(true)
  expect(result.width).toBeGreaterThanOrEqual(44)
  expect(result.target).toBeGreaterThanOrEqual(44)
  expect(result.height).toBeGreaterThanOrEqual(32)
  expect(result.height).toBeLessThanOrEqual(36)
  expect(result.free).toBeGreaterThanOrEqual(1)
  expect(result.overflow).toBeLessThanOrEqual(1)
  await control.click()
}
test.beforeEach(async ({page})=>{
  page.on('dialog', dialog => dialog.accept())
  await page.goto('/')
  await page.getByRole('button', { name: '选择并确认保存位置' }).click()
  await page.getByRole('button', { name: '载入公开测试数据' }).click()
  await page.getByRole('button', { name: '确认覆盖并导入' }).click()
  await expect(page.getByRole('status')).toContainText('导入完成')
  await page.reload()
})

test('生涯、档案和年报的次级操作保持紧凑，编辑和确认按钮可逐一点击', async ({page}, info)=>{
  test.setTimeout(85000)
  const btn = (name: string) => page.getByRole('button',{name,exact:true})
  await page.setViewportSize({width: 375, height: 812})
  await btn('角色卡').click()
  await btn('新建七版角色').click()
  await page.getByLabel('姓名',{exact:true}).fill('档案按钮测试')
  await page.getByRole('checkbox',{name:/雾港调查/}).check()
  await btn('保存修改').click()
  await page.locator('button.record-card').filter({hasText:'档案按钮测试'}).click()
  await compactAction(btn('返回角色列表'))
  await expect(btn('调查员生涯')).toHaveCount(0)
  await page.locator('button.record-card').filter({hasText:'档案按钮测试'}).click()
  await compactAction(btn('调查员生涯'))
  const panel = page.locator('.jr-panel')
  const action = async(name: string) => compactAction(panel.getByRole('button',{name,exact:true}))
  await action('记录成长')
  await expect(panel.getByLabel('经历标题')).toHaveValue('角色卡快照')
  await action('取消')
  await action('新增经历')
  await panel.getByLabel('经历标题').fill('海岸旧站')
  await panel.getByLabel('经历详情').fill('回到灯塔')
  await panel.getByRole('combobox',{name:'关联场次'}).click()
  await page.getByRole('option',{name:/灯塔线索/}).first().click()
  await action('保存经历')
  await expect(panel.locator('article').filter({hasText:'海岸旧站'})).toContainText('回到灯塔')
  await action('编辑')
  await panel.getByLabel('经历详情').fill('回到旧灯塔')
  await action('保存经历')
  await expect(panel.getByText('回到旧灯塔',{exact:true})).toBeVisible()
  await page.screenshot({path:info.outputPath('life-actions-375.png')})
  await action('查看原文')
  await expect(page.locator('.messages article').first()).toBeVisible()
  await btn('返回场次').click()
  await action('移除')
  await action('确认移除')
  await expect(panel.getByText('回到旧灯塔',{exact:true})).toHaveCount(0)
  await panel.getByRole('combobox',{name:'档案栏目'}).click()
  await page.getByRole('option',{name:'年度报告',exact:true}).click()
  await panel.locator('.annual-scope summary').click()
  await action('清空选择')
  await expect(panel.locator('.annual-modules input:checked')).toHaveCount(0)
  await action('全部选择')
  await expect(panel.locator('.annual-modules input:checked')).toHaveCount(2)
  await panel.locator('.annual-scope summary').click()
  await action('生成报告')
  await expect(panel.locator('article')).toContainText('大成功')
})

test('沉浸目录中的排版、名称颜色、撤回设置和书签均可命中', async ({page}, info)=>{
  test.setTimeout(65000)
  await expandModules(page)
  await page.locator('[data-record-id="demo-long"]').click()
  const btn=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.locator('[data-message-index="0"]').click({button:'right'})
  await compactAction(btn('添加书签'))
  await expect(btn('本场标记 1')).toBeVisible()
  await page.evaluate(()=>{document.documentElement.dataset.platform='ios'})
  await page.setViewportSize({width:1180,height:820})
  await btn('沉浸').click()
  const toc=page.getByRole('complementary',{name:'本场目录'})
  await toc.getByRole('button',{name:'本场标记 1'}).click()
  await expect(page.locator('.rc-item').first()).toBeVisible()
  await btn('关闭面板').click()
  await toc.getByRole('button',{name:'排版与阅读'}).click()
  const sheet=page.getByRole('dialog',{name:'排版与阅读'})
  await sheet.locator('details summary').first().click()
  await compactAction(sheet.getByRole('button',{name:'茶色'}))
  await expect(sheet.getByRole('button',{name:'茶色'})).toHaveAttribute('aria-pressed','true')
  await sheet.getByRole('button',{name:'恢复默认排版'}).click()
  await expect(sheet.getByRole('button',{name:'主题色'})).toHaveAttribute('aria-pressed','true')
  await compactAction(btn('完成'))
  await page.setViewportSize({width: 360,height:800})
  await btn('目录').click()
  await page.getByRole('dialog',{name:'目录'}).getByRole('button',{name:'排版与阅读'}).click()
  await compactAction(btn('完成'))
  await btn('目录').click()
  await page.getByRole('dialog',{name:'目录'}).getByRole('button',{name:/第 101 条/}).click()
  await expect(page.locator('[data-message-id="demo-message-100"]')).toBeInViewport()
  await btn('退出沉浸').click()
  await btn('排版与阅读').click()
  await page.evaluate(()=>{
    const save=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if (k.includes('reader-style')) throw new Error('Storage test')
      return save.call(this,k,v)
    }
  })
  await sheet.getByRole('button',{name:'夜读'}).click()
  await compactAction(btn('完成'))
  const alert=page.locator('.rc-warning')
  await expect(alert).toContainText('无法保存排版')
  await alert.click()
  await expect(alert).toHaveCount(0)
  await page.screenshot({path:info.outputPath('reader-after-alert.png')})
})


test('书签编辑器移除需二次确认，取消后保留，重新打开不误删正文', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const openRecord = async () => {
    await expandModules(page)
    await page.locator('[data-record-id="demo-long"]').click()
  }
  await openRecord()
  const first = page.locator('[data-message-index="0"]')
  const original = await first.innerText()
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  await first.click({ button: 'right' })
  await compactAction(btn('添加书签'))
  await expect(first).toHaveAttribute('data-marker', '书签')
  const edit = async () => {
    await first.click({ button: 'right' })
    await compactAction(btn('编辑书签'))
    await expect(page.getByLabel('私人备注')).toBeVisible()
    await expect(btn('移除标记')).toBeVisible()
    await expect(btn('确认移除')).toHaveCount(0)
  }
  await edit()
  await compactAction(btn('移除标记'))
  await expect(btn('确认移除')).toBeVisible()
  await page.screenshot({ path: info.outputPath('remove-bookmark-confirm.png') })
  await compactAction(page.locator('.rc-sheet').getByRole('button', { name: '取消', exact: true }))
  await expect(page.getByLabel('私人备注')).toHaveCount(0)
  await expect(first).toHaveAttribute('data-marker', '书签')
  await edit()
  await compactAction(btn('移除标记'))
  await compactAction(btn('确认移除'))
  await expect(page.getByLabel('私人备注')).toHaveCount(0)
  await expect(first).not.toHaveAttribute('data-marker', '书签')
  await expect(first).toHaveText(original, { useInnerText: true })
  await page.reload()
  await openRecord()
  await expect(first).toHaveText(original, { useInnerText: true })
  await expect(first).not.toHaveAttribute('data-marker', '书签')
  await first.click({ button: 'right' })
  await expect(btn('添加书签')).toBeVisible()
  await expect(btn('编辑书签')).toHaveCount(0)
})


async function checkNine(control: Locator) {
  await expect(control).toBeVisible()
  await control.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
  await expect.poll(() => control.evaluate(el => {
    const b = el.getBoundingClientRect()
    const offsets = [-11.98, 0, 11.98]
    return offsets.every(dx => offsets.every(dy =>
      el.contains(document.elementFromPoint(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy))))
  })).toBe(true)
  await control.click()
}

test('档案查看全部标记，关联场次省略时可展开读全名，模拟分享可取消', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const b = (name: string) => page.getByRole('button', { name, exact: true })
  await b('跑团档案').click()
  const journal = page.locator('.jr-panel')
  await checkNine(journal.getByRole('button', { name: /查看全部标记/ }))
  await b('＋ 新增标记').click()
  const picker = journal.getByRole('combobox', { name: '关联场次' })
  await checkNine(picker)
  const choice = page.getByRole('option', { name: /灯塔线索/ }).first()
  const fullName = await choice.locator('span').first().innerText()
  expect(fullName).toContain('灯塔线索')
  await checkNine(choice)
  await expect(picker.locator('span').first()).toHaveText(fullName)
  const compact = await picker.evaluate(el => {
    const label = el.querySelector('span')!
    const s = getComputedStyle(label)
    return {
      contained: el.scrollWidth <= el.clientWidth + 1,
      valueOverflow: label.scrollWidth > label.clientWidth + 1,
      ellipsis: s.whiteSpace === 'nowrap' && s.overflow === 'hidden' && s.textOverflow === 'ellipsis'
    }
  })
  expect(compact.contained).toBe(true)
  if (compact.valueOverflow) expect(compact.ellipsis).toBe(true)
  await checkNine(picker)
  await expect(choice).toContainText(fullName)
  await expect(choice).toBeInViewport()
  expect(await choice.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath('archive-full-label.png') })
  await choice.click()
  await journal.getByRole('button', { name: '取消', exact: true }).click()
  await b('关闭跑团档案').click()
  await b('跑团档案').click()
  await b('跨端合并').click()
  await b('导出合并文件').click()
  await expect(journal.locator('.jr-feedback')).toContainText('合并文件已保存在归档目录')
  await checkNine(b('分享合并文件'))
  await expect(journal.locator('.jr-feedback')).toContainText('未发送')
})

test('导出前恢复沿用设置不会回写正文，窄屏底部的恢复按钮可点', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await expandModules(page)
  await page.locator('[data-record-id="demo-long"]').click()
  const first = page.locator('[data-message-index="0"]')
  const text = await first.innerText()
  await page.getByRole('button', { name: '更多导出格式' }).click()
  const dialog = page.getByRole('dialog', { name: '导出正文' })
  const btn = (name: string) => dialog.getByRole('button', { name, exact: true })
  await btn('简化描述').click()
  await dialog.getByText('其他正文过滤选项', { exact: true }).click()
  const option = dialog.getByLabel('隐藏掷骰指令')
  const initial = await option.isChecked()
  await option.setChecked(!initial)
  await checkNine(btn('恢复沿用设置'))
  expect(await option.isChecked()).toBe(initial)
  await expect(btn('沿用设置')).toHaveAttribute('aria-pressed', 'true')
  await btn('取消').click()
  await expect(first).toHaveText(text, { useInnerText: true })
})



for (const width of [320, 393, 820]) {
  test('本场标记的编辑键外框紧凑，触区上下沿可用并与相邻书签分开 · ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width >= 820 ? 1180 : 690 })
    await expandModules(page)
    await page.locator('[data-record-id="demo-long"]').click()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    for (const index of [0, 1]) {
      const row = page.locator('[data-message-index="' + index + '"]')
      await row.click({ button: 'right' })
      await button('添加书签').click()
      await expect(row).toHaveAttribute('data-marker', '书签')
    }
    for (const index of [0, 1]) {
      await button('本场标记 2').click()
      const items = page.locator('.rc-item')
      await expect(items).toHaveCount(2)
      const edit = items.nth(index).getByRole('button', { name: '编辑', exact: true })
      await expect(edit).toBeVisible()
      const geometry = await edit.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const frame = getComputedStyle(el, '::before')
        const box = el.parentElement!.querySelector('button')!.getBoundingClientRect()
        return {
          width: rect.width,
          height: rect.height,
          frame: rect.height - parseFloat(frame.top) - parseFloat(frame.bottom),
          gap: rect.left - box.right,
          clear: [2, rect.height / 2, rect.height - 2].every(dy =>
            el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + dy))
          )
        }
      })
      expect(geometry.width).toBeGreaterThanOrEqual(44)
      expect(geometry.height).toBeGreaterThanOrEqual(44)
      expect(geometry.frame).toBeGreaterThanOrEqual(32)
      expect(geometry.frame).toBeLessThanOrEqual(36)
      expect(geometry.gap).toBeGreaterThanOrEqual(6)
      expect(geometry.clear).toBe(true)
      if (index === 0) await page.screenshot({ path: info.outputPath('bookmark-buttons-' + width + '.png') })
      await edit.click({ position: { x: geometry.width / 2, y: index ? 2 : geometry.height - 2 } })
      await expect(page.getByLabel('私人备注')).toBeVisible()
      await expect(page.getByLabel('私人备注')).toHaveValue('')
      if (index === 0) {
        await page.getByLabel('私人备注').fill('只修改第一枚书签')
        await button('保存标记').click()
      } else {
        await page.locator('.rc-sheet').getByRole('button', { name: '取消', exact: true }).click()
      }
      await expect(page.getByLabel('私人备注')).toHaveCount(0)
    }
    await button('本场标记 2').click()
    await expect(page.locator('.rc-item').first()).toContainText('只修改第一枚书签')
    await expect(page.locator('.rc-item').last()).not.toContainText('只修改第一枚书签')
  })
}
