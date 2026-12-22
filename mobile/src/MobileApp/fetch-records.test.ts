import { applyEdit } from '../data/edit'
import { expect, it } from 'vitest'
import { fetchRecords } from './fetch-records'
import { exampleBackup } from '../data/fixtures'
import { previewBackup } from '../data/backup'
import type { FetchProgress } from './fetch-records'

it.each([6, 8, 12] as const)(
  'Android %i 个流水线槽位有界，下载与两份后台暂存交叠且保留完整顺序',
  async (concurrency) => {
    const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
      .records[0]!
    const records = Array.from({ length: 14 }, (_, index) => ({ ...base, id: 'public-pipeline-' + index }))
    const waiting: Array<() => void> = []
    let entered = 0,
      active = 0,
      peak = 0
    const pending = fetchRecords(
      {
        fetchLog: async () => {
          throw Error('Dedicated pipeline required')
        }
      },
      records,
      {
        concurrency,
        releaseBodies: true,
        fetchAndStage: async (record) => {
          entered++
          active++
          peak = Math.max(peak, active)
          await new Promise<void>((resolve) => waiting.push(resolve))
          active--
          return { ...record, rawContent: undefined, status: 'valid' }
        }
      }
    )
    // Attach immediately so the deliberate unsupported-concurrency red case is observed cleanly.
    const outcome = pending.then(
      (value) => ({ value }),
      (error) => ({ error })
    )
    for (let i = 0; i < 12; i++) await Promise.resolve()
    const firstWave = entered
    while (entered < records.length && waiting.length) {
      waiting.splice(0).forEach((release) => release())
      for (let i = 0; i < 12; i++) await Promise.resolve()
    }
    waiting.splice(0).forEach((release) => release())
    const result = await outcome
    expect(result).not.toHaveProperty('error')
    expect(firstWave).toBe(concurrency)
    expect(peak).toBe(concurrency)
    expect('value' in result && result.value.map((record) => record.id)).toEqual(
      records.map((record) => record.id)
    )
  }
)

it('五场公开样本对照 2／3／4 路：有界、顺序稳定、完整正文、进度真实且输入不变', async () => {
  const snapshot = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
  const base=snapshot.records[0]!
  // This fixture used to change the key directly while retaining unrelated old
  // words in the new record. Exercise the actual source switch, then the same
  // 2/3/4-slot runs, with the original sequence and complete-text assertions.
  const records = await Promise.all(Array.from({length:5}, async(_,i)=>{
    const link='https://log.weizaima.com/?key=public-'+i
    const changed=await applyEdit(snapshot,{kind:'record',value:{...base,link}})
    const fresh=changed.records[0]!
    expect(fresh.rawContent).toBeUndefined()
    expect(fresh.status).toBe('pending')
    return {...fresh,id:'public-'+i}
  }))
  const retained=await fetchRecords({async fetchLog({url}){
    return {status:200,url,text:JSON.stringify({messages:[{nickname:'公开主持人',content:'完整正文 '+new URL(url).searchParams.get('key')}]})}
  }},records.map(row=>({...row,rawContent:base.rawContent})))
  expect(retained.every(r=>r.status==='fetch_failed' && r.rawContent===base.rawContent)).toBe(true)
  const before = JSON.stringify(records)
  for (const concurrency of [2, 3, 4] as const) {
    const timings: number[] = []
    for (let repeat = 0; repeat < 3; repeat++) {
      let active = 0
      let peak = 0
      const progress: FetchProgress[] = []
      const start = performance.now()
      const result = await fetchRecords(
        {
          async fetchLog({ url }) {
            active++
            peak = Math.max(peak, active)
            await new Promise((resolve) => setTimeout(resolve, 200))
            active--
            const key = new URL(url).searchParams.get('key')
            return {
              status: 200,
              url,
              text: JSON.stringify({ messages: [{ nickname: '公开主持人', content: '完整正文 ' + key }] })
            }
          }
        },
        records,
        { concurrency, onProgress: (value) => progress.push(value) }
      )
      timings.push(Math.round(performance.now() - start))
      expect(peak).toBe(concurrency)
      expect(result.map((item) => item.id)).toEqual([
        'public-0',
        'public-1',
        'public-2',
        'public-3',
        'public-4'
      ])
      expect(result.map((item) => item.rawContent?.messages[0]?.text)).toEqual([
        '完整正文 public-0',
        '完整正文 public-1',
        '完整正文 public-2',
        '完整正文 public-3',
        '完整正文 public-4'
      ])
      expect(progress.map((value) => value.completed)).toEqual([0, 1, 2, 3, 4, 5])
      expect(progress.at(-1)).toEqual({ completed: 5, total: 5, succeeded: 5, failed: 0 })
      expect(JSON.stringify(records)).toBe(before)
    }
    console.log(
      JSON.stringify({
        environment: 'Node public fixture, 200ms simulated HTTP, not S9 or real server',
        concurrency,
        records: 5,
        timings
      })
    )
  }
}, 10000)

it('50 模组 1000 场结果逐场暂存，释放正文且进度仅在暂存成功后增长', async () => {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
    .records[0]!
  const records = Array.from({ length: 1000 }, (_, i) => ({
    ...base,
    id: 'scale-' + i,
    moduleId: 'module-' + Math.floor(i / 20),
    rawContent: undefined,
    link: 'https://log.weizaima.com/?key=scale-' + i
  }))
  let staged = 0,
    active = 0,
    peak = 0
  const result = await fetchRecords(
    {
      async fetchLog({ url }) {
        active++
        peak = Math.max(peak, active)
        await Promise.resolve()
        active--
        return {
          url,
          status: 200,
          text: JSON.stringify({
            messages: [{ nickname: '公开主持人', content: '公开压力正文😀'.repeat(200) }]
          })
        }
      }
    },
    records,
    {
      releaseBodies: true,
      async stageResult(record) {
        expect(record.rawContent?.messages[0]?.text).toContain('公开压力正文😀')
        staged++
      },
      onProgress(progress) {
        expect(progress.completed).toBe(staged)
      }
    }
  )
  expect(staged).toBe(1000)
  expect(peak).toBeLessThanOrEqual(3)
  expect(result.every((r) => r.rawContent === undefined && r.manualContent === undefined)).toBe(true)
  expect(result.map((r) => r.id)).toEqual(records.map((r) => r.id))
})

it('磁盘暂存失败使整批拒绝；等待在途任务后不发布成功', async () => {
  const base = (await previewBackup(new TextEncoder().encode(JSON.stringify(exampleBackup())))).snapshot
    .records[0]!
  const records = Array.from({ length: 20 }, (_, i) => ({ ...base, id: 'failure-' + i }))
  let staged = 0
  await expect(
    fetchRecords(
      {
        async fetchLog({ url }) {
          return {
            url,
            status: 200,
            text: JSON.stringify({ messages: [{ nickname: 'public', content: 'public' }] })
          }
        }
      },
      records,
      {
        releaseBodies: true,
        async stageResult() {
          staged++
          throw new Error('public disk failure')
        }
      }
    )
  ).rejects.toThrow('public disk failure')
  expect(staged).toBeLessThanOrEqual(3)
})
