import { describe, it, expect } from 'vitest'
import type { SessionRecord, LogMessage } from '../../../src/shared/types'
import { DEFAULT_FILTER_PRESET as preset } from '../../../src/shared/types'
import {
  accountOf,
  applyLogAction,
  deletedMessages,
  hasLogEdits,
  isOrganized,
  memberKey,
  moduleAliasSources,
  moveLog,
  parseManual,
  prepareManual,
  reconcileLog,
  roster,
  type LogAction
} from '../../../src/shared/logbook'
import { applyLogFilters, groupMessages } from '../../../src/shared/log-filter'
import { renderLogText } from '../../../src/shared/document-renderer'
import { validateBackupRecord } from './backup'
import { normalizeSeaResponse } from './sea-parser'
import { recordMessages } from './search'
import { projectSearchTuples } from './search-projection-messages'

const manual = (manualContent: string, id = 'local'): SessionRecord => ({
  id,
  moduleId: 'demo',
  name: '示例',
  order: 0,
  sequenceNo: 1,
  dateSource: 'none',
  sourceType: 'manual',
  status: 'manual',
  createdAt: '',
  updatedAt: '',
  manualContent
})
const online = (id = 'online'): SessionRecord => ({
  ...manual('', id),
  sourceType: 'online',
  status: 'valid',
  manualContent: undefined,
  link: 'https://log.weizaima.com/?key=sample',
  rawContent: normalizeSeaResponse({
    items: [
      {
        id: 's1',
        rawMsgId: 'one',
        nickname: '',
        IMUserId: '10001',
        uniformId: 'QQ:10001',
        message: '原文',
        time: 1700000100
      },
      { id: 's2', rawMsgId: 'two', nickname: '', IMUserId: '10001', message: '第二条', time: 1700000105 },
      {
        id: 's3',
        rawMsgId: 'three',
        nickname: '',
        IMUserId: '10002',
        message: '同名另一人',
        time: 1700000106
      },
      {
        id: 's4',
        rawMsgId: 'four',
        nickname: '机器人',
        uniformId: 'QQ:10003',
        message: '1D100=30',
        time: 1700000107,
        isDice: true
      }
    ]
  })
})
const change = (r: SessionRecord, a: LogAction) => applyLogAction([r], r.id, a)[0]!
const first = (r: SessionRecord) => r.rawContent!.messages[0]!
const visible = (r: SessionRecord) => recordMessages(r, { ...preset, hideTime: true, hideEmpty: true })
const source =
  '(10001) 2026/09/23 16:30:15\r\n第一段。\r\n\r\n  第二段！\r\n\r\n☆(玩家)(10002) 2026/09/23 16:30:25\n。[图片]保留！\r\n'
const rename: LogAction = { kind: 'rename', scope: 'module', key: 'qq:10001', name: '主持', role: 'KP' }
const edit: LogAction = { kind: 'edit', scope: 'one', id: 's1', name: '临时', text: '改过\r\n正文' }
const tuple = (m: LogMessage) => [
  m.timestamp ?? null,
  m.displayName,
  m.platformAccount ?? null,
  m.text,
  m.isDiceCommand,
  m.isOffTopic,
  !!m.images.length
]
describe('手动正文解析', () => {
  it('识别混合换行、纯账号、特殊昵称和发言内部段落，并精确还原输入', () => {
    const raw = '\ufeff' + source
    const parsed = parseManual(raw)
    expect(parsed).toMatchObject({ format: 'qq', empty: 0, multiline: 1, warnings: [] })
    const messages = parsed.log!.messages
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({
      displayName: '未署名',
      platformAccount: '10001',
      text: '第一段。\r\n\r\n  第二段！'
    })
    expect(messages[1]).toMatchObject({
      displayName: '☆(玩家)',
      platformAccount: '10002',
      text: '。[图片]保留！'
    })
    expect(
      messages
        .map((m) => {
          const meta = m.raw as { before: string; separator: string }
          return meta.before + m.text + meta.separator
        })
        .join('')
    ).toBe(raw)
    const record = prepareManual(manual(raw))
    expect(isOrganized(record)).toBe(true)
    expect(record.manualContent).toBe(raw)
    expect(recordMessages(record, preset)[0]!.header).toBe('16:30:15 未署名')
    expect(
      recordMessages(record, { ...preset, hideYearMonthDay: false, hidePlatformAccount: false })[1]!.header
    ).toBe('2026/09/23 16:30:25 ☆(玩家) (10002)')
    expect(visible(record)[1]!.header).toBe('☆(玩家)')
  })
  it.each([
    ['(◇)✧: 04-25 19:26:55\n问好', '(◇)✧', '04-25 19:26:55'],
    ['团员: 2026-03-09 19:00:15\n问好', '团员', '2026-03-09 19:00:15'],
    ['2026-03-09 19:00:15 【KP】🌵(10007)\n问好', '【KP】🌵', '2026-03-09 19:00:15'],
    ['【KP】🌵(10007) 2026/03/09 19:00:15\n问好', '【KP】🌵', '2026/03/09 19:00:15'],
    ['团员 19:00:15：问好', '团员', '19:00:15'],
    ['(10007) 19:00:15\n问好', '未署名', '19:00:15']
  ])('兼容 QQ 格式 %s', (text, name, time) => {
    const parsed = parseManual(text, 'qq')
    expect(parsed.log!.messages[0]).toMatchObject({ displayName: name, text: '问好', timestamp: time })
    if (time.startsWith('04-'))
      expect(applyLogFilters(parsed.log!, { ...preset, hideYearMonthDay: false })[0]!.header).toBe(
        time + ' ' + name
      )
  })
  it('普通文本与模糊发言标记不能误认，明确选择后保留前言', () => {
    const raw = '开场\n甲：\n前半段\n后半段\n乙：\n这是一句对话。'
    expect(parseManual(raw).log).toBeUndefined()
    expect(parseManual('在此等候 07:25\n明天出发 08:00').log).toBeUndefined()
    expect(parseManual('说明\n' + source).log).toBeUndefined()
    expect(parseManual(source, 'plain').log).toBeUndefined()
    expect(parseManual(raw, 'organized').log!.messages.map((m) => [m.displayName, m.text])).toEqual([
      ['未署名', '开场'],
      ['甲', '前半段\n后半段'],
      ['乙', '这是一句对话。']
    ])
    expect(() => prepareManual(manual('简短内容'), 'qq')).toThrow('识别')
  })
  it('将每次发言分组，完整保留长段落、空白条目、句内不可见字符和末尾文字', () => {
    const large = '正文！'.repeat(75000) + '尾段'
    const raw = Array.from(
      { length: 221 },
      (_, i) =>
        '(10001) 2026/09/23 16:30:15\n' +
        (i < 10 ? '' : i < 51 ? '甲\u200b\n乙' : i === 220 ? large : '文字') +
        '\n\n'
    ).join('')
    const parsed = parseManual(raw)
    expect(parsed.empty).toBe(10)
    expect(parsed.multiline).toBe(41)
    expect(parsed.log!.messages).toHaveLength(221)
    const view = applyLogFilters(parsed.log!, preset)
    expect(view).toHaveLength(211)
    expect(view[0]!.text).toBe('甲\u200b\n乙')
    expect(view.at(-1)!.text).toBe(large)
    expect(applyLogFilters(parsed.log!, { ...preset, hideEmpty: false })).toHaveLength(221)
  })
})
describe('团员名册与本地整理', () => {
  it('兼容原始账号和新格式，跨来源使用同一身份，区分同名与跨平台冲突，统计骰子', () => {
    const old = online()
    old.rawContent!.messages.forEach((m) => {
      m.platformAccount = undefined
    })
    const local = prepareManual(manual(source))
    const members = roster([old, local])
    expect(members).toHaveLength(3)
    expect(members[0]).toMatchObject({
      name: '未署名',
      key: 'qq:10001',
      account: '10001',
      count: 3,
      sessions: 2
    })
    expect(members[2]).toMatchObject({ name: '机器人', role: '骰子' })
    expect(accountOf({ ...first(old), platformAccount: '10004' })).toBe('')
    expect(accountOf({ ...first(old), raw: { uniformId: 'Other:10001', IMUserId: '10001' } })).toBe('')
    expect(memberKey({ ...first(old), raw: undefined, displayName: '未署名' })).toBe('')
    expect(memberKey({ ...first(old), raw: undefined, displayName: '手动昵称' })).toBe('name:手动昵称')
  })
  it('单条覆盖优先，跨场批量修改不跨账号，保留正文，备份可回读', () => {
    const initial = online()
    const one = change(initial, edit)
    const local = prepareManual(manual(source))
    const batch = applyLogAction([one, local], '', rename)
    const session = applyLogAction(batch, initial.id, { ...rename, scope: 'session', name: '本场' })
    const second = applyLogAction(session, '', { ...rename, name: '全团' })
    expect(visible(second[0]!).map((m) => m.header)).toEqual(['临时', '本场', '未署名', '机器人'])
    expect(visible(second[0]!)[0]!.text).toBe('改过\r\n正文')
    expect(visible(second[1]!)[0]!.header).toBe('全团')
    expect(second[1]!.manualContent).toBe(source)
    const round = second.map((r) => validateBackupRecord(JSON.parse(JSON.stringify(r))))
    expect(visible(round[0]!)).toEqual(visible(second[0]!))
    expect(roster(round)[0]).toMatchObject({ name: '全团', role: 'KP' })
    expect(visible(initial)[0]!.text).toBe('原文')
    expect(change(round[0]!, { kind: 'restore' }).rawContent!.messages).toEqual(initial.rawContent!.messages)
    expect(change(round[1]!, { kind: 'restore' })).toEqual(manual(source))
  })
  it('以同一账号自动应用称呼到新导入，不覆盖其他模组、个别发言或本场别名', () => {
    const mapped = change(online(), rename)
    const sources = moduleAliasSources([mapped])
    expect(sources[0]!.rawContent!.messages).toHaveLength(1)
    expect(visible(reconcileLog(prepareManual(manual(source)), undefined, sources))[0]!.header).toBe('主持')
    expect(
      visible(reconcileLog({ ...online('new'), moduleId: 'other' }, undefined, sources))[0]!.header
    ).toBe('未署名')
    const later = applyLogAction([mapped, manual(source)], '', {
      kind: 'parse',
      format: 'auto',
      ids: ['local']
    })
    expect(visible(later[1]!)[0]!.header).toBe('主持')
    expect(later[0]).toBe(mapped)
    expect(() => applyLogAction([mapped, { ...manual(source), moduleId: 'other' }], '', rename)).toThrow()
  })
  it('删除、撤销与恢复不会破坏手动正文标识、换行和已有编辑', () => {
    const unparsed = manual('一\r\n\r\n二\n三\r')
    const removed = change(unparsed, { kind: 'delete', id: 'manual-2' })
    expect(visible(removed).map((m) => m.text)).toEqual(['一', '三'])
    expect(deletedMessages(removed)[0]!.text).toBe('二')
    const restored = change(removed, { kind: 'undelete', id: 'manual-2' })
    expect(restored.manualContent).toBe(unparsed.manualContent)
    const revised = change(restored, {
      kind: 'edit',
      id: 'manual-2',
      name: '成员',
      text: '修改\n换行',
      scope: 'one'
    })
    expect(revised.manualContent).toBe('一\r\n\r\n成员：修改\n换行\n三\r')
    expect(change(revised, { kind: 'restore' }).manualContent).toBe(unparsed.manualContent)
    expect(() => change(revised, { kind: 'parse', format: 'auto', ids: ['local'] })).toThrow()
  })
  it('删除单条后排除阅读、搜索、导出和团员发言，重复操作失败，撤销保留编辑', () => {
    const previous = change(online(), edit)
    const r = change(previous, { kind: 'delete', id: 's1' })
    expect(deletedMessages(r)).toHaveLength(1)
    expect(renderLogText(r.rawContent!, preset)).not.toContain('改过')
    expect(roster([r])[0]!.count).toBe(1)
    expect(visible(r)).toHaveLength(3)
    expect(projectSearchTuples(r.rawContent!.messages.map(tuple), preset)).toHaveLength(3)
    expect(() => change(r, { kind: 'delete', id: 's1' })).toThrow()
    expect(visible(change(r, { kind: 'undelete', id: 's1' }))).toEqual(visible(previous))
    const dup = online()
    dup.rawContent!.messages.push(first(dup))
    expect(() => change(dup, edit)).toThrow()
  })
  it('刷新保留本地文本、删除状态与账号映射，变更、缺失和重复来源一律拒绝', () => {
    const current = change(change(change(online(), edit), rename), { kind: 'delete', id: 's3' })
    const incoming = online()
    incoming.rawContent!.messages.reverse()
    const next = reconcileLog(incoming, current, [current])
    expect(visible(next).map((m) => m.header)).toEqual(['机器人', '主持', '临时'])
    expect(visible(next).at(-1)!.text).toBe('改过\r\n正文')
    expect(deletedMessages(next)[0]!.id).toBe('s3')
    const changed = online()
    first(changed).text = '来源已经修改'
    first(changed).raw = { ...(first(changed).raw as object), message: '来源已经修改' }
    expect(() => reconcileLog(changed, current, [current])).toThrow('已保留本地')
    const missing = online()
    missing.rawContent!.messages.shift()
    expect(() => reconcileLog(missing, current, [])).toThrow()
    const dup = online()
    dup.rawContent!.messages.push({ ...first(dup), id: 'changed-id' })
    expect(() => reconcileLog(dup, current, [])).toThrow()
    expect(first(current).text).toBe('改过\r\n正文')
  })
  it('刷新 1.0.x 已修改缓存时保留旧正文差异', () => {
    const legacy = online()
    first(legacy).text = '旧版已有编辑'
    first(legacy).displayName = '旧版称呼'
    expect(hasLogEdits(legacy)).toBe(true)
    expect(first(reconcileLog(online(), legacy, []))).toMatchObject({
      displayName: '旧版称呼',
      text: '旧版已有编辑'
    })
  })
})
describe('阅读选项', () => {
  it('保留正文用词、表情符号和附件，过滤指定标记、纯空白和系统消息', () => {
    const texts = [
      '',
      '\n\t \u200b',
      '？',
      '[图片]',
      '[动画表情]',
      '甲[表情]乙[图片]丙',
      '[照片]🌙[录音]',
      '[群通知]示例',
      '甲[CQ:image,file=sample]乙',
      '[CQ:reply,id=9]',
      '',
      '文字和附件'
    ]
    const log = {
      parserVersion: 2,
      messages: texts.map((text, i) => ({
        ...first(online()),
        id: String(i),
        text,
        images: i > 9 ? [{ url: 'https://example.invalid/image' }] : []
      }))
    }
    const list = applyLogFilters(log, { ...preset, hideStickers: true, hideSystem: true, hideImages: true })
    expect(list.map((m) => m.text)).toEqual([
      '？',
      '甲乙丙',
      '[照片]🌙[录音]',
      '甲乙',
      '文字和附件'
    ])
    expect(list.at(-1)!.images).toEqual([])
    expect(list.some(m => m.id === '9')).toBe(false)
    expect(applyLogFilters(log,{...preset,hideSystem:false}).find(m=>m.id==='9')?.text).toBe('[CQ:reply,id=9]')
    expect(log.messages[9]!.text).toBe('[CQ:reply,id=9]')
    expect(applyLogFilters(log, preset).at(-2)!.images).toHaveLength(1)
    expect(log.messages.at(-1)!.images).toHaveLength(1)
  })
  it('仅按相邻发言与时间分组，不合并身份不同或长间隔的消息，保留独立定位', () => {
    const p = { ...preset, mergeConsecutive: true, hideTime: true }
    const test = online()
    expect(groupMessages(recordMessages(test, p), p).map((g) => g.map((m) => m.id))).toEqual([
      ['s1', 's2'],
      ['s3'],
      ['s4']
    ])
    expect(groupMessages(recordMessages(test, p), preset)).toHaveLength(4)
    const rows = prepareManual(manual('甲: 09-02 23:55:00\na\n甲: 09-02 23:56:02\nb\n甲: 09-02 23:56:09\nc'))
    expect(groupMessages(recordMessages(rows, p), p).map((g) => g.length)).toEqual([1, 2])
  })
})

describe('旧版缓存、隐私与来源保护', () => {
  it('旧快照能识别缺名原始账号、精确隐藏空消息并保护全部用户编辑', () => {
    const old = online()
    const sourceLog = old.rawContent!
    sourceLog.parserVersion = 1
    for (const m of sourceLog.messages) {
      m.platformAccount = undefined
      if (m.displayName === '未署名') m.displayName = '未知发言者'
    }
    const template = sourceLog.messages[1]!
    const blank = {
      ...template,
      id: 'local-empty',
      text: '',
      raw: { nickname: '', message: '', IMUserId: 10001 }
    }
    sourceLog.messages.splice(1, 0, blank)
    expect(hasLogEdits(old)).toBe(false)
    expect(roster([old])[0]!.count).toBe(3)
    expect(visible(old).map((m) => m.id)).toEqual(['s1', 's2', 's3', 's4'])
    expect(visible(old)[0]!.header).toBe('未署名')
    const before = JSON.stringify(old)
    const organized = change(old, rename)
    expect(visible(organized).map((m) => m.header)).toEqual(['主持', '主持', '未署名', '机器人'])
    expect(organized.rawContent!.messages[0]!.platformAccount).toBe('10001')
    expect(JSON.stringify(old)).toBe(before)
    const inputs = moduleAliasSources([organized])
    expect(JSON.stringify(inputs)).not.toContain('原文')
    expect(JSON.stringify(inputs)).not.toContain('weizaima')
  })
  it('各版本独立验证旧过滤协议与新阅读预设，搜索投影与阅读卡片相同', () => {
    const mixed = online()
    const log = mixed.rawContent!
    log.messages[0]!.text = '一[CQ:image,file=x]二'
    log.messages[1]!.text = '甲[表情]乙'
    log.messages[2]!.images = [{ url: 'https://example.invalid/img' }]
    const legacy = { ...preset, hideImages: true }
    const modern = { ...legacy, hideEmpty: true, hideStickers: false }
    for (const parserVersion of [1, 2]) {
      const input = { ...log, parserVersion }
      const mixedVisible = ['一二', '甲[表情]乙', '同名另一人', '1D100=30']
      expect(applyLogFilters(input, legacy).map((m) => m.text)).toEqual(
        parserVersion === 1 ? ['甲[表情]乙', '1D100=30'] : mixedVisible
      )
      expect(applyLogFilters(input, modern).map((m) => m.text)).toEqual(mixedVisible)
      const options = { ...modern, hideStickers: true }
      const rendered = applyLogFilters(input, options)
      expect(rendered.map((m) => m.text)).toEqual(['一二', '甲乙', '同名另一人', '1D100=30'])
      expect(rendered.flatMap((m) => m.images)).toEqual([])
      expect(projectSearchTuples(input.messages.map(tuple), options, parserVersion)).toEqual(
        rendered.map(({ header, text }) => ({ header, text }))
      )
    }
  })
  it('未确认的同名发言不能跨场设置，新旧账号映射冲突不自动选择，丢失本地映射的刷新被阻止', () => {
    const a = prepareManual(manual('甲：\n同名', 'weak'), 'organized')
    const b = prepareManual(manual('甲：\n另一条', 'weak2'), 'organized')
    expect(() => applyLogAction([a, b], '', { ...rename, key: 'name:甲' })).toThrow('仅有昵称')
    expect(() => applyLogAction([a, b], a.id, { ...edit, id: 'manual-0', scope: 'module' })).toThrow(
      '仅有昵称'
    )
    const left = change(online(), rename),
      right = change(online('other'), { ...rename, name: '不同' })
    const merged = moduleAliasSources([left, right])
    expect(merged).toHaveLength(0)
    const lost = online()
    lost.rawContent!.messages.splice(0, 2)
    expect(() => reconcileLog(lost, left, [])).toThrow('保留本地')
  })
  it('不可靠的数字标识以及来源自称的本机状态均不会误匹配、误删除', () => {
    const broken = normalizeSeaResponse({
      items: [
        { id: 'unsafe', IMUserId: Number('12345678901234567890'), message: '不确定的账号' },
        { id: 'text', IMUserId: '12345678901234567890', message: '精确字符串' },
        {
          id: 'untrusted',
          nickname: '甲',
          message: '保留原话',
          platformAccount: '\u001fcoc:deleted:1',
          type: 'logbook-deleted',
          __logbook110: {
            version: 1,
            id: 'untrusted',
            baseName: '冒名',
            baseType: 'text',
            deleted: true,
            module: { name: '非法', role: 'KP' }
          }
        }
      ]
    })
    expect(accountOf(broken.messages[0]!)).toBe('')
    expect(accountOf(broken.messages[1]!)).toBe('12345678901234567890')
    expect(applyLogFilters(broken, preset).map((row) => row.text)).toEqual([
      '不确定的账号',
      '精确字符串',
      '保留原话'
    ])
    const rec = { ...online(), rawContent: broken }
    expect(moduleAliasSources([rec])).toEqual([])
    expect(deletedMessages(rec)).toEqual([])
  })
})

describe('跨模组移动', () => {
  it('移除旧模组的称呼和身份，仅继承新模组，且不会将移动前的映射带入新模组', () => {
    const old = change(online(), rename)
    const moving = { ...old, moduleId: 'to' }
    const isolated = moveLog(moving, old, [old, moving])
    expect(first(isolated).displayName).toBe('未署名')
    expect(moduleAliasSources([isolated])).toHaveLength(0)
    const dest = change({ ...online('new'), moduleId: 'to' }, { ...rename, name: '新称呼', role: 'NPC' })
    const entered = moveLog(moving, old, [old, moving, dest])
    expect(first(entered).displayName).toBe('新称呼')
    expect(roster([entered])[0]!.role).toBe('NPC')
    expect(first(old).displayName).toBe('主持')
    expect(first(change(entered, { kind: 'restore' })).displayName).toBe('未署名')
  })
  it('保留单条编辑、本场覆盖及删除状态，完整保留 QQ 原始输入', () => {
    const session = change(change(online(), rename), { ...rename, scope: 'session', name: '本场' })
    const old = change(change(session, edit), { kind: 'delete', id: 's3' })
    const moved = moveLog({ ...old, moduleId: 'to' }, old, [])
    expect(visible(moved).map((m) => m.header)).toEqual(['临时', '本场', '机器人'])
    expect(first(moved).text).toBe('改过\r\n正文')
    expect(deletedMessages(moved).map((m) => m.id)).toEqual(['s3'])
    expect(moduleAliasSources([moved])).toHaveLength(0)
    const qq = change(prepareManual(manual(source)), rename)
    const plain = moveLog({ ...qq, moduleId: 'to' }, qq, [])
    expect(plain.manualContent).toBe(source)
    expect(first(plain).displayName).toBe('未署名')
    expect(() => moveLog({ ...old, moduleId: 'to', link: 'changed' }, old, [])).toThrow()
  })
})
