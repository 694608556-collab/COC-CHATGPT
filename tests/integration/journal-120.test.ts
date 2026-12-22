import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'
import { compare, readTravel, undoPack, revisions, type Travel } from '../../src/shared/transfer'
import { randomUUID } from 'node:crypto'
import { isDeleted } from '../../src/shared/logbook'

describe('1.2.0 合并事务和历史', () => {
  it('批量撤销读取同一场次旧版本，重新打开后仍保留换行和手动原件', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-undo-'))
    const file = path.join(root, 'test.db')
    const db = new AppDatabase(file)
    db.initialize()
    const repo = new AppRepository(db, path.join(root, 'archive'))
    const mod = repo.createModule({ name: '回忆测试', playStatus: 'running' })
    const input =
      '甲(55555000) 2026/01/19 20:15:01\r\n原话\r\n第二行\r\n\r\n乙(55555001) 2026/01/19 20:15:50\r\n下一句'
    const a = repo.createRecord({ moduleId: mod.id, manualContent: input })
    const id = a.rawContent!.messages[0]!.id
    const changed = repo.organize(mod.id, a.id, { kind: 'delete', id }, [a])
    expect(isDeleted(changed[0]!.rawContent!.messages[0]!)).toBe(true)
    const now = repo.snapshot()
    const plan = undoPack(now, [a], changed)
    repo.mergeArchive(plan, ['records:' + a.id], revisions(now))
    expect(() => repo.mergeArchive(plan, ['records:' + a.id], revisions(now))).toThrow()
    db.close()
    const db2 = new AppDatabase(file)
    db2.initialize()
    try {
      const back = new AppRepository(db2, path.join(root, 'archive')).findRecord(a.id)
      expect(back.manualContent).toEqual(input)
      expect(back.rawContent).toEqual(a.rawContent)
      expect(back.updatedAt).not.toEqual(a.updatedAt)
    } finally {
      db2.close()
    }
  })
  it('增量合并只新增所选项，拒绝过期版本、损坏关联及重复正文', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-merge-'))
    const db = new AppDatabase(path.join(root, 'test.db'))
    db.initialize()
    try {
      const repo = new AppRepository(db, path.join(root, 'archive'))
      const mod = repo.createModule({ name: '甲', playStatus: 'running' })
      const old = repo.createRecord({ moduleId: mod.id, manualContent: '原始记录' })
      const next = {
        ...old,
        id: randomUUID(),
        name: '下一场',
        sequenceNo: 2,
        manualContent: '新正文',
        order: 2
      }
      const pkg: Travel = {
        format: 'coc-journal-1',
        exportedAt: new Date().toISOString(),
        modules: [mod],
        records: [old, next],
        characters: [],
        marks: [],
        life: []
      }
      const initial = repo.snapshot()
      const keys = compare(initial, readTravel(pkg)).map((c) => c.key)
      expect(keys).toEqual(['records:' + next.id])
      const invalid = { ...next, moduleId: randomUUID() }
      expect(() => repo.mergeArchive({ ...pkg, records: [invalid] }, keys, revisions(initial))).toThrow()
      expect(repo.snapshot().records).toEqual(initial.records)
      repo.mergeArchive(pkg, keys, revisions(initial))
      expect(repo.findRecord(old.id)).toEqual(old)
      expect(repo.findRecord(next.id).manualContent).toBe('新正文')
      expect(() => repo.mergeArchive(pkg, keys, revisions(initial))).toThrow()
      expect(compare(repo.snapshot(), readTravel(pkg))).toEqual([])
      expect(repo.createRecord({ moduleId: mod.id, manualContent: '第三场' }).sequenceNo).toBe(3)
    } finally {
      db.close()
    }
  })
})
