import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { it, expect } from 'vitest'
import { AppDatabase } from '../../src/main/database'
import { AppRepository } from '../../src/main/repository'

it.each(['first', 'secondary', 'legacy'] as const)(
  '删除关联模组或打开旧数据后仍可改绑并重开，保留其他关联与加点 %s',
  (kind) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-links-'))
    const file = path.join(dir, 'test.db')
    let db = new AppDatabase(file)
    try {
      db.initialize()
      const repo = new AppRepository(db, dir)
      const [a, b, c] = ['原团', '保留团', '新团'].map(
        (name) => repo.createModule({ name, playStatus: 'running' }).id
      ) as [string, string, string]
      const char = repo.createCharacter({
        name: '归属测试',
        edition: 7,
        moduleIds: kind === 'secondary' ? [b, a] : [a, b]
      })
      char.skills[0]!.growth = 14
      repo.updateCharacter(char.id, char)
      repo.deleteModule(a)
      if (kind === 'legacy') {
        const prev = { ...char, moduleId: null, moduleIds: [a, b] }
        db.connection
          .prepare('UPDATE characters SET module_id=NULL, data_json=? WHERE id=?')
          .run(JSON.stringify(prev), char.id)
      } else {
        const result = db.connection
          .prepare('SELECT module_id,data_json FROM characters WHERE id=?')
          .get(char.id)!
        expect(JSON.parse(String(result.data_json)).moduleIds).toEqual([b])
        expect(result.module_id).toBe(b)
      }
      const picked = repo.snapshot().characters[0]!
      const saved = repo.updateCharacter(char.id, { ...picked, moduleIds: [...picked.moduleIds, c] })
      expect(saved.moduleIds).toEqual([b, c])
      expect(saved.moduleId).toBe(b)
      expect(() => repo.updateCharacter(char.id, { ...saved, moduleIds: [b, c, a] })).toThrow(/模组/)
      db.close()
      db = new AppDatabase(file)
      db.initialize()
      const next = new AppRepository(db, dir)
      const back = next.snapshot().characters[0]!
      expect(back.skills[0]!.growth).toBe(14)
      expect(back.moduleIds).toEqual([b, c])
      expect(next.updateCharacter(back.id, { ...back, moduleIds: [] }).moduleId).toBeUndefined()
    } finally {
      db.close()
    }
  }
)
