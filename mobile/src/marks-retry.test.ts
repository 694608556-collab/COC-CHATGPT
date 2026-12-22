import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import {
  addExtras,
  clearJournal,
  listHistory,
  listLife,
  listMarks,
  pendingExtras,
  saveMark,
  type Extras
} from '../../src/shared/journal'
import { mergeWithExtras, readTravel, resumeExtras } from '../../src/shared/transfer'
import { exampleBackup } from './data/fixtures'

const data = readTravel({ ...exampleBackup(), format: 'coc-journal-1', characters: [], marks: [], life: [] })
const row = data.records[0]!
const values: Extras = {
  marks: [
    {
      id: 'one',
      moduleId: row.moduleId,
      recordId: row.id,
      messageId: '',
      kind: '书签',
      text: '保留本机批注',
      quote: '',
      createdAt: 'start',
      updatedAt: 'now'
    }
  ],
  life: []
}
afterEach(async () => {
  vi.restoreAllMocks()
  await clearJournal()
})
it('重复执行保留同编号的本机备注，并导入仍缺失的标记', async () => {
  await saveMark(values.marks[0]!)
  await addExtras({
    marks: [
      { ...values.marks[0]!, text: '传入文字' },
      { ...values.marks[0]!, id: 'two' }
    ],
    life: []
  })
  expect(await listMarks()).toEqual([values.marks[0], { ...values.marks[0], id: 'two' }])
})
it('主库提交失败不导入标记、不留下可误用的重试', async () => {
  const fail = async () => {
    throw new Error('主库未通过检查')
  }
  await expect(mergeWithExtras(data, ['records:' + row.id], values, fail)).rejects.toThrow(/主库未通过/)
  expect(await listMarks()).toEqual([])
  expect(await pendingExtras()).toEqual([])
})
it('主库已提交但写入标记中断，重启后按内容核对并只补写一次', async () => {
  const commit = vi.fn(async () => {
    expect(await pendingExtras()).toHaveLength(1)
    expect(await listHistory()).toEqual([])
    expect(await listMarks()).toEqual([])
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (this: IDBObjectStore) {
      this.transaction.abort()
      throw new Error('模拟标记写入失败')
    })
  })
  await expect(mergeWithExtras(data, ['records:' + row.id], values, commit)).rejects.toThrow(/重试/)
  vi.restoreAllMocks()
  expect(commit).toHaveBeenCalledOnce()
  const [receipt] = await pendingExtras()
  expect(receipt).toBeDefined()
  await expect(
    resumeExtras(receipt!, { ...data, records: [{ ...row, name: '本地产生后续修改' }] })
  ).rejects.toThrow(/变化/)
  expect(await listMarks()).toEqual([])
  expect(await listLife()).toEqual([])
  await resumeExtras(receipt!, { ...data, records: [{ ...row, updatedAt: 'new stamp' }] })
  await resumeExtras(receipt!, data)
  expect(await pendingExtras()).toEqual([])
  expect(await listMarks()).toEqual(values.marks)
  expect(commit).toHaveBeenCalledOnce()
})
