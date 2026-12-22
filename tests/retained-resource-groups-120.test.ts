import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { AppDatabase } from '../src/main/database'
import { AppRepository } from '../src/main/repository'
import { ResourcesPage } from '../src/renderer/src/components/ResourcesPage'
import { UNASSIGNED_GROUP } from '../src/shared/types'

const open: AppDatabase[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const db of open.splice(0)) db.close()
})

function fixture() {
  const db = new AppDatabase(':memory:')
  open.push(db)
  db.initialize()
  const repo = new AppRepository(db, 'archive')
  const a = repo.createModule({ name: '甲团', playStatus: 'running' })
  const b = repo.createModule({ name: '乙团', playStatus: 'running' })
  repo.createModule({ name: '从未添加资料', playStatus: 'running' })
  const create = (moduleId: string) =>
    repo.createResource({ moduleId, kind: 'link', title: '公开参考', url: 'https://example.com' })
  return { repo, db, a, b, create }
}

// 用实际组件校验最终分组，避免查询未隐藏标记通过、页面却仍然过滤掉空分组。
function displayed(repo: AppRepository) {
  const { modules, resources, settings } = repo.snapshot()
  const html = renderToStaticMarkup(
    createElement(ResourcesPage, {
      modules,
      resources,
      hiddenGroups: settings.hiddenResourceGroups ?? [],
      retainedGroups: settings.retainedResourceGroups ?? [],
      onCreatingHandled: () => {},
      onChanged: async () => {},
      onNotice: () => {}
    })
  )
  return Array.from(html.matchAll(/class="resource-group-name">([^<]+)<\/span>/g), (m) => m[1])
}

it.each(['另一模组', '未归属'])('移向%s时只保留使用过的空分组，重读和备份恢复后可拖回', (destination) => {
  const { repo, db, a, b, create } = fixture()
  expect(displayed(repo)).toEqual(['未归属模组'])
  const one = create(a.id)
  const two = create(a.id)
  create(b.id)
  const target = destination === '未归属' ? undefined : b.id
  repo.setResourceModule(one.id, target)
  expect(repo.getSettings().retainedResourceGroups ?? []).not.toContain(a.id)
  repo.setResourceModule(two.id, target)
  expect(repo.listResources(a.id)).toHaveLength(0)
  expect(repo.getSettings().retainedResourceGroups).toEqual([a.id])
  const reopened = new AppRepository(db, 'archive')
  expect(displayed(reopened)).toEqual(['甲团', '乙团', '未归属模组'])
  const { repo: restored } = fixture()
  restored.replaceFromBackup(JSON.parse(JSON.stringify(reopened.snapshot())), {
    restoreSettings: true,
    archiveDirectory: 'archive'
  })
  expect(displayed(restored)).toEqual(['甲团', '乙团', '未归属模组'])
  restored.setResourceModule(one.id, a.id)
  expect(restored.listResources(a.id).map((r) => r.id)).toEqual([one.id])
  expect(restored.getSettings().retainedResourceGroups).not.toContain(a.id)
  expect(displayed(restored)).toEqual(['甲团', '乙团', '未归属模组'])
})

it('只清空资料、连分组移除、重新添加和删除模组有各自的结果', () => {
  const { repo, a, create } = fixture()
  repo.deleteResource(create(a.id).id)
  expect(displayed(repo)).toEqual(['甲团', '未归属模组'])
  repo.hideResourceGroup(a.id)
  expect(displayed(repo)).toEqual(['未归属模组'])
  expect(repo.getSettings().retainedResourceGroups).not.toContain(a.id)
  const item = create(a.id)
  expect(displayed(repo)).toEqual(['甲团', '未归属模组'])
  repo.setResourceModule(item.id, undefined)
  expect(displayed(repo)).toEqual(['甲团', '未归属模组'])
  repo.deleteModule(a.id)
  expect(repo.getSettings().retainedResourceGroups).not.toContain(a.id)
  expect(displayed(repo)).toEqual(['未归属模组'])
  expect(repo.findResource(item.id).title).toBe('公开参考')
})

it('旧备份缺少字段时保持原样，重叠或失效标记不会复活已移除分组', () => {
  const { repo, a, b, create } = fixture()
  create(b.id)
  const old = repo.snapshot()
  delete old.settings.retainedResourceGroups
  const restore = () => repo.replaceFromBackup(old, { restoreSettings: true, archiveDirectory: 'archive' })
  restore()
  expect(displayed(repo)).toEqual(['乙团', '未归属模组'])
  old.settings.hiddenResourceModules = [a.id, b.id, UNASSIGNED_GROUP]
  old.settings.retainedResourceGroups = [a.id, b.id, '不存在', a.id, UNASSIGNED_GROUP]
  restore()
  expect(displayed(repo)).toEqual(['乙团'])
  expect(repo.getSettings().retainedResourceGroups).toEqual([])
  expect(repo.getSettings().hiddenResourceGroups).toEqual([a.id, UNASSIGNED_GROUP])
  repo.clearBusinessData({ resetSettings: false, clearMappings: false })
  expect(repo.getSettings().hiddenResourceGroups).toEqual([UNASSIGNED_GROUP])
})

it('保存分组失败时回滚整次移动或清空，不留下半次修改', () => {
  const { repo, a, b, create } = fixture()
  const item = create(a.id)
  const fail = () => {
    throw new Error('模拟写入失败')
  }
  const settings = vi.spyOn(repo, 'updateSettings')
  settings.mockImplementationOnce(fail)
  expect(() => repo.setResourceModule(item.id, b.id)).toThrow('模拟写入失败')
  expect(repo.findResource(item.id)).toEqual(item)
  settings.mockImplementationOnce(fail)
  expect(() => repo.deleteResource(item.id)).toThrow('模拟写入失败')
  expect(repo.findResource(item.id)).toEqual(item)
  expect(displayed(repo)).toEqual(['甲团', '未归属模组'])
})
