import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { preferenceDigest } from '../../src/shared/report-digest'

it('设备未提供 Web Crypto 时仍记住按模组分开的角色标识', async () => {
  vi.stubGlobal('crypto', undefined)
  try {
    const name = JSON.stringify(['module-id', '夜航 ✦ 📝'])
    expect(await preferenceDigest(name)).toEqual(createHash('sha256').update(name).digest('hex'))
  } finally {
    vi.unstubAllGlobals()
  }
})
