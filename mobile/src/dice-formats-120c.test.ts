import { describe, it, expect } from 'vitest'
import { createRollContext, parsedRolls, simplifyRoll, rollsIn } from '../../src/shared/dice-results'
import { applyLogFilters, createLogTextProjector, filterManualText } from '../../src/shared/log-filter'
import { DEFAULT_FILTER_PRESET } from '../../src/shared/types'

const preset = { ...DEFAULT_FILTER_PRESET, simplifyRolls: true }
function analyze(text: string) {
  const info = createRollContext()(text)
  return { shown: simplifyRoll(text, info), rolls: parsedRolls(text, info) }
}

describe('按结构识别不同骰子的回执', () => {
  it.each([
    ['["播报"]\nD100=18/50【困难成功】\n掷骰者：舟', '舟'],
    ['<公告栏> D100=18/50\n投骰人：<舟>', '舟'],
    ['掷骰者：舟\nD100=18/50', '舟'],
    ['【掷骰者：舟】侦查检定：D100=18/50', '舟'],
    ['Roller: Mira Chen\nD100=18/50', 'Mira Chen'],
    ['【旁白】D100=18/50\nRolled by: Mira Chen', 'Mira Chen'],
    ['<小雨>为<舟>进行侦查检定 D100=18/50\n掷骰者：小雨', '舟'],
    ['<舟> D100=18/50（成功）\n记录者：小雨', '舟']
  ])('文案标题、前置或后置署名不替换代骰目标 %s', (text, actor) => {
    const { shown, rolls } = analyze(text)
    expect(rolls).toMatchObject([{ actor, value: 18 }])
    expect(shown.split(/\n| · /)[0]).toBe(actor)
  })
  it.each([
    ['天空泛白，<舟>进行＜侦查＞检定 1D100=20/60（困难成功）', '舟', '侦查'],
    ['【舟】进行了一次<侦查>检定 D100=20/60', '舟', '侦查'],
    ['<舟>的《侦查》检定结果为 D100=20/60', '舟', '侦查'],
    ['舟的〈侦查〉检定 D100=20/60', '舟', '侦查'],
    ['<雨>为<舟>进行<侦查>检定 D100=20/60', '舟', '侦查'],
    ['<舟>的<侦查:60>检定 D100=20/60', '舟', '侦查']
  ])('用户名和技能使用相同标记也分别识别 %s', (text, actor, skill) => {
    const { shown, rolls } = analyze(text)
    expect(rolls).toMatchObject([{ actor, value: 20, grade: '困难成功' }])
    expect(shown).toBe(actor + ' · ' + skill + '检定\nD100=20/60（困难成功）')
  })
  it.each([
    ['[舟]的侦查检定结果为 1D100=（73）/80 成功', 73, '成功'],
    ['<舟> D100 = ( 4 ) / 25 【成功】', 4, '大成功'],
    ['〈舟〉Ｄ１００＝【９９】／１００（成功）', 99, '大失败'],
    ['<舟>进行了一次侦查检定，结果为 03/60。【成功】', 3, '大成功'],
    ['<舟> D100=[15]/60 → 困难成功', 15, '困难成功']
  ] as const)('带装饰符号的明确最终点数 %s', (text, value, grade) => {
    expect(analyze(text).rolls).toMatchObject([{ actor: '舟', value, grade, d100: true }])
  })
  it('英文过去式的投掷提示和指定代骰对象都可辨认', () => {
    expect(analyze('Mira Lane rolled 1d20=16 (Success)').rolls).toMatchObject([
      { actor: 'Mira Lane', value: 16, d100: false, grade: '成功' }
    ])
    expect(analyze('<云>为<舟>检定，结果为 D100=10/25').rolls).toMatchObject([{ actor: '舟', value: 10 }])
  })
  it.each([
    '<舟> 奖励骰 D100=[1,90]',
    '<舟> D100=(03,11)/60',
    '<舟>检定 D100=（72]/80',
    '<舟> D100=[20+1]',
    '<舟> D100=[35]/60，D100=[37]/60 候选'
  ])('未说明最终选择、不配对或无结果的括号不猜测 %s', (text) => {
    expect(analyze(text)).toEqual({ shown: text, rolls: [] })
  })
  it.each([
    ['钟楼', '正在核对A14观测记录....按旧星图给出的公式M=(1/2)(t/T)，结果为'],
    ['回声 · 试用版', '『回声』\n在第 17 页中，X=12，Y=48。\n'],
    ['Night Watch', 'Archive #23 · Round 4 | '],
    ['🌙', '']
  ])('变换模板、昵称、装饰性算式、展开明细及单位不干扰最终结果 · %s', (bot, prefix) => {
    const first = prefix + '<沈知年>3d6*5=10[3d6=2+4+4]*5=50年'
    const second = prefix + '<乔伊斯Northvale.>1d2=1年'
    const project = createLogTextProjector(preset, 2)
    const result = (s: string) => project(undefined, bot, undefined, s, false, false, false)?.text
    expect(result(first)).toBe('沈知年\n3D6*5=(2+4+4)*5=50')
    expect(result(second)).toBe('乔伊斯Northvale.\n1D2=1')
    expect(analyze(first).rolls).toMatchObject([
      { actor: '沈知年', expression: '3D6*5', value: 50, d100: false }
    ])
    expect(analyze(second).rolls).toMatchObject([{ actor: '乔伊斯Northvale.', value: 1, d100: false }])
    const log = {
      parserVersion: 2,
      messages: [
        {
          id: 'm',
          order: 0,
          displayName: bot,
          text: second,
          type: 'text',
          isDiceCommand: false,
          isOffTopic: false,
          images: []
        }
      ]
    }
    expect(applyLogFilters(log, preset)[0]?.text).toBe('乔伊斯Northvale.\n1D2=1')
    expect(applyLogFilters(log, { ...preset, simplifyRolls: false })[0]?.text).toBe(second)
    expect(filterManualText(second, { ...preset, simplifyRolls: false })).toBe(second)
    expect(filterManualText(second.replace(/\n/g, ' '), preset)).toBe('乔伊斯Northvale.\n1D2=1')
    // 纯文本没有发言边界。独立的上一行不能推断为骰子的文案，整理为同一条发言后才可合并。
    const separate = prefix.includes('\n') ? '『回声』\n在第 17 页中，X=12，Y=48。\n' : ''
    expect(filterManualText(second, preset)).toBe(separate + '乔伊斯Northvale.\n1D2=1')
    expect(filterManualText('保留这段对白。\r\n' + second, preset)).toBe(
      '保留这段对白。\r\n' + separate + '乔伊斯Northvale.\n1D2=1'
    )
  })
  it.each([
    ['潮涨了。<T. Raven> 伤害 1d6+2=4+2=6！', 'T. Raven', '1D6+2', 6, '4+2='],
    ['〈小雪〉２ｄ４＋１ｄ６＝５[２ｄ４＝３＋２]＋６＝１１。', '小雪', '2D4+1D6', 11, '3+2+6='],
    ['《桂枝》投出了 d20:19，雾散了。', '桂枝', 'D20', 19, ''],
    ['<Alex / A>1d8-5=4-5=-1', 'Alex / A', '1D8-5', -1, '4-5='],
    ['<V>2d10=[3+7]=10', 'V', '2D10', 10, '3+7='],
    ['露露 掷出了 1d12=3', '露露', '1D12', 3, ''],
    ['<朱>3D6×5=15×5=75', '朱', '3D6×5', 75, '15×5=']
  ] as const)('识别骰面和计算步骤 %s', (source, actor, expression, value, steps) => {
    const { shown, rolls } = analyze(source)
    expect(rolls).toMatchObject([{ actor, expression, value, d100: false }])
    expect(shown).toBe(actor + '\n' + expression + '=' + steps + value)
    expect(shown).not.toMatch(/大成功|大失败/)
  })
  it.each([
    ['风穿过荒野。<南 星>的“侦查”检定结果为：D100=45/60【成功】', '南 星', 45, '成功'],
    ['<肖恩>的侦察判定：Ｄ１００＝９９／１００，成功', '肖恩', 99, '大失败'],
    ['<L. Miltiades> D100=03/65 Extreme success', 'L. Miltiades', 3, '大成功'],
    ['西风的「急救」检定 D100=22/55', '西风', 22, '困难成功'],
    ['<南> 1d100=22 【困難成功】', '南', 22, '困难成功'],
    ['<北> D100=39 [Hard success]', '北', 39, '困难成功'],
    ['<东> D100=77 【失敗】', '东', 77, '失败'],
    ['<西> D100=10 （極難成功）', '西', 10, '极难成功'],
    ['<西> 的侦查检定结果为 35/50（成功）', '西', 35, '成功'],
    ['【调查员甲】侦查检定 D100=75/55【成功】', '调查员甲', 75, '失败']
  ] as const)('识别不同风格的百分骰 %s', (source, actor, value, grade) => {
    const { shown, rolls } = analyze(source)
    expect(rolls).toMatchObject([{ actor, value, d100: true, grade }])
    expect(shown).toContain(actor)
    expect(shown).toContain('（' + grade + '）')
  })
  it('仅计明确最终结果，不将奖惩骰候选冒充多条结果', () => {
    for (const source of [
      '<叶子>奖励骰 D100=32、12 最终结果为 12/60',
      '<叶子>惩罚骰 D100=2、12，最终 D100=12/60',
      '<叶子>的检定结果：B1=12[奖励骰:1]/60',
      '<叶子>的检定结果：P1=12[惩罚骰:1]/60'
    ]) {
      expect(analyze(source).rolls).toMatchObject([
        { actor: '叶子', value: 12, d100: true, grade: '极难成功' }
      ])
      expect(analyze(source).shown).toContain('D100=12/60（极难成功）')
    }
  })
  it('保留一次回执内的多个检定与数值变化', () => {
    const src =
      '天要黑了。\n<甲>的理智检定 D100=7/65\n理智变化: 65=>63 (扣除1D6=2点)\n<乙>的体质检定 D100=98/80\nHP: 12→9，MP-1，幸运值增加2点\n力量 50→55。'
    const { shown, rolls } = analyze(src)
    expect(rolls).toMatchObject([
      { actor: '甲', value: 7 },
      { actor: '乙', value: 98 }
    ])
    expect(shown).toContain('甲 · 理智检定\nD100=7/65（极难成功）')
    expect(shown).toContain('乙 · 体质检定\nD100=98/80（大失败）')
    expect(shown).toContain('理智 65 → 63 (扣除1D6=2点)')
    for (const change of ['HP: 12 → 9', 'MP-1', '幸运值增加2点', '力量 50 → 55'])
      expect(shown).toContain(change)
    expect(shown).not.toContain('天要黑')
  })
  it('前置指令仅协助辨认下一条回执，显式名称优先，骰子昵称不会代替玩家', () => {
    const inspect = createRollContext()
    const next = (s: string, p: string) => parsedRolls(s, inspect(s, false, p))
    expect(next('.r1d2', '查理')).toEqual([])
    expect(next('出目为 1d2=1', '骰子乙')).toMatchObject([{ actor: '查理', value: 1 }])
    expect(next('1d6=4', '骰子乙')).toMatchObject([{ actor: '', value: 4 }])
    next('.ra 聆听', '代骰人')
    expect(next('灯火将熄。<张三>D100=52/70', '骰子甲')).toMatchObject([{ actor: '张三', value: 52 }])
    next('.r 1D6', '小明')
    next('你好啊', '路人')
    expect(next('D100=51', '骰子甲')[0]?.actor).toBe('')
  })
  it('暗骰只留结果，不泄露来源，不计入统计，不影响下一条明骰', () => {
    const inspect = createRollContext()
    for (const line of ['.rh 3d6*5', '来自群 雨夜（123456789）', '<张>3d6*5=10[3d6=2+4+4]*5=50年']) {
      const info = inspect(line, false, '玩家')
      expect(parsedRolls(line, info)).toEqual([])
      if (line.startsWith('<')) expect(simplifyRoll(line, info)).toBe('3D6*5=50')
    }
    const line = '<张>D100=5/60'
    expect(parsedRolls(line, inspect(line))).toMatchObject([{ value: 5, grade: '大成功' }])
  })
  it.each([
    '他们正在讨论 D100=30/55 的含义。',
    '举例来说，D100=5/60 也很正常。',
    '举例：<小雨> D100=2/60 成功',
    '“<小雨> D100=5/60”',
    '.r 1d6=2',
    'D100=1+5=6',
    'D100=4.5',
    'D100=101',
    '2d6=15',
    'D100=0/50',
    'd20=0',
    'D6=3+2',
    '<有人>1D6+2=3+2=？',
    'HP: 11→8（扣除1d6=3点）',
    '普通对话中引用「D100=3/55」，无需掷骰。',
    'https://example.invalid/?d100=25',
    '<甲>没有投掷。',
    '资料 <img src="d100=1"/> 在此。',
    '... 1d6+alert(1)=6',
    '昨日所得 42/60',
    '<小雨>奖励骰 D100=2/65 选 3'
  ])('不动普通发言、引用、未决和非法结果 %s', (source) => {
    expect(analyze(source)).toEqual({ shown: source, rolls: [] })
  })
  it('阅读和导出共用投影，不改原始消息', () => {
    const raw = '来一杯？<A./B> D6=1 点，一切照旧。'
    const log = {
      parserVersion: 2,
      messages: [
        {
          id: 'm',
          order: 0,
          displayName: '测试骰',
          text: raw,
          type: 'text',
          isDiceCommand: false,
          isOffTopic: false,
          images: []
        }
      ]
    }
    const before = JSON.stringify(log)
    expect(applyLogFilters(log, preset)[0]?.text).toBe('A./B\nD6=1')
    expect(applyLogFilters(log, { ...preset, simplifyRolls: false })[0]?.text).toBe(raw)
    expect(JSON.stringify(log)).toBe(before)
  })
})

describe('多段回执、模糊边界与隐私', () => {
  it('前一次等级不能成为下一次的掷骰者或等级，支持同一个人连续判定', () => {
    const { shown, rolls } = analyze('<甲>D100=35/40【成功】\nD100=22\nD100=63/55【失败】')
    expect(rolls.map((r) => [r.actor, r.value, r.grade])).toEqual([
      ['甲', 35, '成功'],
      ['甲', 22, undefined],
      ['甲', 63, '失败']
    ])
    expect(shown).not.toContain('\n成功\n')
  })
  it('不同形式的属性升降及公式明细完整保留', () => {
    const src =
      '<甲> 1D100=88/60【失败】\nSAN值由75下降至72（扣除3点），HP损失1D6=3点，幸运提升5点，失去了2点魔法值'
    const { shown, rolls } = analyze(src)
    expect(rolls).toHaveLength(1)
    for (const value of ['SAN值由75下降至72（扣除3点）', 'HP损失1D6=3点', '幸运提升5点', '失去了2点魔法值'])
      expect(shown).toContain(value)
  })
  it.each([
    '<甲>D100=53[奖励骰: 1] => 13/50',
    '<甲>P1=1D100=10[惩罚骰:1]=13/50',
    '<甲>的侦查检定：奖励骰 D100=53,13 取最小值 13/50',
    '<甲>的侦查检定：D100=53、13 最终结果为 13/50',
    '<甲>的侦查检定：D100=53、13 最终 D100=13/50'
  ])('明细中只计最终结果 %s', (src) => {
    expect(analyze(src).rolls).toMatchObject([{ actor: '甲', value: 13, grade: '困难成功' }])
  })
  it.each([
    '<A>在群聊中说“D100=60/70 等于成功”。',
    '<A>的说法：D100=55 是什么意思？',
    '你说<小李>上次D100=80/50 失败',
    '你们进行一次 D100=6 怎么样',
    'B1=3',
    'P1=10',
    '<甲>掷骰 D100=10、20',
    'D100=12/55 这种情况算成功吗？',
    '听说<甲>昨天掷出了 D100=5/60。'
  ])('不把剧情举例、候选和表格字段统计进来 %s', (src) =>
    expect(analyze(src)).toEqual({ shown: src, rolls: [] })
  )
  it('跨消息的暗骰提示均不暴露群聊，后续新指令恢复明骰', () => {
    const inspect = createRollContext()
    for (const text of ['.rh 1d6', '（暗骰提示）', '来自群大厅 12345678', '<甲>1d6=3']) {
      const info = inspect(text)
      expect(parsedRolls(text, info)).toEqual([])
      if (text.includes('群')) expect(simplifyRoll(text, info)).toBe('')
    }
    const info = inspect('D6=2')
    expect(parsedRolls('D6=2', info)).toMatchObject([{ value: 2 }])
  })
  it('缺失骰面时，前置明确的指令可恢复出目，无法判断骰面时不凭空补全', () => {
    const p = createRollContext()
    const src = '按前述约定，<甲>的出目为 4'
    expect(parsedRolls(src, p(src))).toEqual([])
    p('.r 1d6', false, '乙')
    expect(parsedRolls(src, p(src))).toMatchObject([
      { actor: '甲', expression: '1D6', value: 4, d100: false }
    ])
  })
})

describe('复杂回复中的名称、变动和暗骰隔离', () => {
  it.each([
    ['<甲><img src="file:///A/D100=1.jpg" />[CQ:face,id=9] D100=11/20', '甲'],
    ['<span class="reply"><昵称 中文.></span> D100=11/20', '昵称 中文.'],
    ['<img src="a"> 引用：[CQ:reply,id=12] 〈甲〉的侦查检定 D100=11/20', '甲'],
    ['飞鸟从天上滑过。〔甲〕 D100=11/20', '甲'],
    ['「甲」的急救检定 D100=11/20', '甲'],
    ['【甲】的“急救”检定 D100=11/20', '甲'],
    ['顾秦的「聆听」检定 D100=11/20', '顾秦'],
    ['D100=11/20【成功】 掷骰者：Alma Raven.', 'Alma Raven.'],
    ['D100=11/20【成功】 —— 徐朵', '徐朵'],
    ['D100=11/20 <甲>', '甲'],
    ['&lt;甲&gt;Ｄ１００＝１１／２０', '甲']
  ])('掷骰者不能被模板、图片及角色格式干扰 %s', (text, actor) => {
    expect(analyze(text).rolls).toMatchObject([{ actor, value: 11 }])
  })
  it('多名角色和等级不串用，保留未内置的属性变动', () => {
    const src = '<顾南> 侦查检定 D100=15/35【成功】\n<乙> 说服检定 D100=43\n钟摆值：7→9；异变计量增加2点'
    const result = analyze(src)
    expect(result.rolls.map((r) => [r.actor, r.grade])).toEqual([
      ['顾南', '成功'],
      ['乙', undefined]
    ])
    expect(result.shown).toContain('钟摆值：7→9'.replace('：', ':'))
    expect(result.shown).toContain('异变计量增加2点')
  })
  it('即使错误标注为命令，暗骰也不会暴露来源或计数', () => {
    const text = '[CQ:reply,id=500]来自群 仅测试（123456789） <小甲> 暗骰 D100=99/50'
    const info = createRollContext()(text, true, '骰子')
    expect(parsedRolls(text, info)).toEqual([])
    expect(simplifyRoll(text, info)).toBe('D100=99')
    for (const hideDiceCommands of [true, false]) {
      const project = createLogTextProjector({ ...preset, hideDiceCommands }, 2)
      expect(project(undefined, '骰子', undefined, text, true, false, false)?.text).toBe('D100=99')
    }
  })
  it('以句点开头的骰子回复有时会被输入端误标为指令', () => {
    const text = '...<甲> D100=3/50'
    const info = createRollContext()(text, true, '永夜')
    expect(parsedRolls(text, info)).toMatchObject([{ actor: '甲', value: 3 }])
  })
})
describe('异常输入和机器回执兼容性', () => {
  it('检定搜索也只读最终值，避免把奖励骰的候选点或中间算式算入', () => {
    expect(rollsIn('<甲> 奖励骰 D100=82、2，最终结果为 2/75')).toEqual([2])
    expect(rollsIn('<乙> 1D6+3=1+3=4 D100=3+5=8')).toEqual([])
  })
  it('超长空白和未闭合表达式不会破坏后续结果或截断姓名', () => {
    const name = '长'.repeat(400)
    const s = '1d6 + '.repeat(1200) + '?\n<' + name + '>D100=47/65\nHP' + ' '.repeat(12000) + '无变化'
    expect(analyze(s).rolls).toMatchObject([{ actor: name, value: 47, grade: '成功' }])
  })
  it('不从叙述句或后一个人名中提取检定等级', () => {
    expect(analyze('<阿德>D100=50\n这次还不知道能否成功。').rolls[0]?.grade).toBeUndefined()
    expect(analyze('<甲>D100=52 <乙>【失败】D100=66').rolls.map((r) => r.grade)).toEqual([undefined, '失败'])
    expect(analyze('<甲>D100=47【成功】 <乙>D100=57').rolls.map((r) => r.grade)).toEqual(['成功', undefined])
  })
  it('多枚骰子合成一次与多个独立结果分开处理', () => {
    expect(analyze('<甲>1d6=4，1d4=3').rolls.map((r) => r.value)).toEqual([4, 3])
    expect(analyze('<甲> 1d6+1d4=4+3=7').rolls.map((r) => r.value)).toEqual([7])
  })
  it('职业和昵称中含有可能出现的等级文字也不改变人物或结果', () => {
    expect(analyze('<成功先生> D100=35').rolls[0]).toMatchObject({ actor: '成功先生', value: 35 })
    expect(analyze('<成功先生> D100=35').rolls[0]?.grade).toBeUndefined()
  })
  it('同一条回执最终结果文字复述一次不重复计数', () => {
    expect(analyze('<甲> D100=30/60 最终结果为 30').rolls.map((r) => r.value)).toEqual([30])
  })
})
describe('跨模板的嵌套说明', () => {
  it.each([
    ['<北星>的体质检定结果为:D100=4/55=([1d100=4]) 大成功！', '北星', 4, '大成功'],
    ['<芳菲>的医学检定结果为:D100=35/44=([医学=44]) 成功', '芳菲', 35, '成功'],
    ['[馆员]掷骰: b3={1D100=75 bonus:[[2],4,6]}(25)=25', '馆员', 25, undefined],
    ['[烟雨]由于[惩罚骰]掷骰: p4={1D100=98 punish:[3,7,7,[8]]}(98)=98', '烟雨', 98, '大失败'],
    ['[雪琪]掷骰: b={1D100=80 bonus:[9]}(80)=80', '雪琪', 80, undefined],
    ['[守塔人]掷骰: b2={1D100=89 bonus:[0,4]}(09)=9/60', '守塔人', 9, '极难成功']
  ] as const)('只计最外层的最终结果 %s', (source, actor, value, grade) => {
    const { rolls, shown } = analyze(source)
    expect(rolls.map((r) => [r.actor, r.value, r.grade])).toEqual([[actor, value, grade]])
    expect(shown).toContain('D100=' + value)
    expect(rollsIn(source)).toEqual([value])
  })
  it.each([
    '[小雪]掷骰: p3={1D100=42 punish:[1,2,5]}',
    '[小雪]掷骰: b={1D100=90 bonus:[8]}(90)=?',
    '[小雪]掷骰: b={1D100=90 bonus:[8]',
    '[小雪]掷骰: b={{1D100=15 bonus:[1]}}'
  ])('无明确结果时明细不计数 %s', (src) => expect(analyze(src)).toEqual({ shown: src, rolls: [] }))
})
describe('残缺回执与跨行保护', () => {
  it.each(['<甲> 3d6*5=10[3d6=4', '<甲> D100=46/70=([1D100=3)', '<乙> 1d8+2=5[1d8=5]+2'])(
    '展开步骤未闭合或缺终值时保留原文 %s',
    (text) => expect(analyze(text)).toEqual({ shown: text, rolls: [] })
  )
  it('未知属性变化位于结果前也不会吞掉同一行中的掷骰', () => {
    const { rolls, shown } = analyze('<南>亲和度+2 D100=46/70')
    expect(rolls).toMatchObject([{ actor: '南', value: 46 }])
    expect(shown).toContain('亲和度+2')
    expect(shown.match(/D100=/g)).toHaveLength(1)
  })
})

describe('角色标记与技能标记独立识别，省略骰面的检定必须有确切依据', () => {
  it.each([
    ['[小宁]的[聆听]检定 D100=23/60 成功', '小宁', '聆听'],
    ['【小宁】进行【急救】判定 D100=23/60', '小宁', '急救'],
    ['[星野] 进行了 [急救] 检定 D100=23/60', '星野', '急救'],
    ['[Maya C.] [Listen] check: 23/60 [Hard success]', 'Maya C.', 'Listen'],
    ['[A. Stone]的「图书馆使用」检定 23/60 困难成功', 'A. Stone', '图书馆使用'],
    ['[A. Stone]的【图书馆使用】检定结果为：23/60 困难成功', 'A. Stone', '图书馆使用'],
    ['<小宁>进行了[急救]检定：23/60 困难成功', '小宁', '急救'],
    ['＜小宁＞的［急救］检定结果为：２３／６０ 困难成功', '小宁', '急救'],
    ['[CQ:at,qq=156789012]【黎明】进行【急救】判定 D100=23/60', '黎明', '急救']
  ] as const)('双括号 %s', (text, actor, skill) => {
    const { rolls, shown } = analyze(text)
    expect(rolls).toMatchObject([{ actor, value: 23, d100: true }])
    expect(shown).toContain(actor + ' · ' + skill + '检定')
    expect(shown).not.toContain('156789012')
  })
  it.each([
    ['<小宁> 23/60 困难成功', '小宁', '困难成功'],
    ['[小宁] 技能 23/60【成功】', '小宁', '成功'],
    ['[Maya C.] 23/60 [Hard Success]', 'Maya C.', '困难成功'],
    ['[小宁] 23／60（成功）', '小宁', '成功'],
    ['<瑞秋> 聆听检定 23/60', '瑞秋', '困难成功'],
    ['[CQ:at,qq=123456] <小宁> 23/60 【成功】', '小宁', '成功']
  ] as const)('可归属的无骰面检定 %s', (text, actor, grade) => {
    const { rolls, shown } = analyze(text)
    expect(rolls).toMatchObject([{ actor, value: 23, d100: true, grade }])
    expect(shown).toContain('D100=23/60（' + grade + '）')
    expect(rollsIn(text)).toEqual([23])
  })
  it.each([
    '<小宁> 23/60',
    '23/60 成功',
    '普通成绩 23/60【成功】',
    '我的考试分数 23/60 已经成功了',
    '<小宁> 在考试中成绩 23/60【成功】',
    '<小宁> 剩余生命 23/60 成功',
    '<小宁> HP: 23/60【成功】',
    '【小宁】 SAN 23/60【失败】',
    '[小宁] MP 3/15【成功】',
    '<夏洛> 本日 2026/12/01【成功】',
    '<夏洛> 12/01/2026【成功】',
    '<夏洛> 12/01 17:35 成功',
    '<夏洛> 日期 12/01【成功】',
    '<夏洛> 2026-12-01',
    '<甲> 攻击伤害 D20=7/12【成功】',
    '<甲> 伤害 1d8=3/6 成功',
    '<乙> 10/0 成功',
    '<丙> 101/120 成功',
    '<丁> “如果23/60也算成功，那就去看看”',
    '<丁> 今天23/60的几率成功吗',
    '暗骰的例子是 23/60'
  ])('不从日期、属性比例或聊天中猜测D100 %s', (text) => {
    expect(analyze(text).rolls).toEqual([])
    expect(rollsIn(text)).toEqual([])
  })
  it.each(['.ra 聆听', '.rc Listen', '[CQ:at,qq=34567] .ra 聆听'])(
    '命令 %s 后的无标签结果和代骰身份',
    (cmd) => {
      const inspect = createRollContext()
      const next = (s: string, flag = false, name = '骰子') => parsedRolls(s, inspect(s, flag, name))
      expect(next(cmd, true, '发起者')).toEqual([])
      expect(next('23/60')).toMatchObject([{ actor: '发起者', value: 23, grade: '困难成功' }])
      expect(next('23/60')).toEqual([])
      next(cmd, true, '发起者')
      expect(next('[CQ:at,qq=123456] [受托人]的[说服]检定：23/60', true)).toMatchObject([
        { actor: '受托人', value: 23 }
      ])
      next(cmd, true, '发起者')
      expect(next('HP:23/60')).toEqual([])
      next(cmd, true, '发起者')
      expect(next('我考了23/60')).toEqual([])
    }
  )
  it.each(['.rah 聆听', '.rch 聆听', '.rh', '[CQ:at,qq=987654] .rah 聆听', '&#91;CQ:at,qq=765432&#93; .rh'])(
    '暗骰 %s 旁的省略骰面结果继续保护',
    (cmd) => {
      const inspect = createRollContext()
      const before = inspect(cmd, false, '甲')
      expect(before.command).toBe(true)
      const text = '[乙] 23/60【成功】'
      const info = inspect(text, true, '骰子')
      expect(parsedRolls(text, info)).toEqual([])
      expect(simplifyRoll(text, info)).toBe('D100=23')
      expect(parsedRolls('D100=7/60', inspect('D100=7/60'))).toMatchObject([{ value: 7 }])
    }
  )
  it('前一条指令只提供缺失的身份，显式代骰优先，错误命令标注也可识别', () => {
    const inspect = createRollContext()
    inspect('.ra 力量', true, 'A')
    const text = '[CQ:at,qq=234567] [B. Raven]的[力量]检定：D100=23/60 成功'
    const info = inspect(text, true, '数字骰')
    expect(info.command).toBe(false)
    expect(parsedRolls(text, info)).toMatchObject([{ actor: 'B. Raven', value: 23 }])
    expect(simplifyRoll(text, info)).toBe('B. Raven · 力量检定\nD100=23/60（成功）')
  })
})
describe('回执转义、连续检定和普通数字的区别', () => {
  it.each([
    ['[小宁] [聆听] 23/60 【成功】', '小宁'],
    ['【小宁】进行【聆听】 23/60【成功】', '小宁'],
    ['[小宁]检定23/60 成功', '小宁'],
    ['【小宁】判定：23/60', '小宁'],
    ['[CQ:at,qq=123456] &lt;特派人A&gt; 23/60 困难成功', '特派人A'],
    ['&#91;CQ:at,qq=123456&#93; &lt;特派人A&gt; 23/60 困难成功', '特派人A'],
    ['D100=23/60', '原始指令'],
    ['小宁的聆听检定：23/60 成功', '小宁']
  ] as const)('命令标记不应屏蔽原本可靠的回执 %s', (source, actor) => {
    const inspect = createRollContext()
    inspect('.ra 聆听', true, '原始指令')
    const info = inspect(source, true, '骰子')
    expect(parsedRolls(source, info)).toMatchObject([{ actor, value: 23 }])
  })
  it.each([
    '[小宁] [HP] 23/60【成功】',
    '[小宁]的[HP] 23/60【成功】',
    '<甲> 我考了 23/60 成功！',
    '<甲> 1/2 成功?',
    '<甲> 1/2 成功吗？',
    '[小宁] 理智 23/60【成功】',
    '[小宁] HP剩余 23/60',
    '[小宁] 2026/12/01【成功】',
    '[小宁] 12/01/2026【成功】',
    '[小宁] 伤害 2D6=7/12【成功】'
  ])('即便上一条是检定指令，也不按百分骰处理 %s', (source) => {
    const inspect = createRollContext()
    inspect('.ra 聆听', true, '原始指令')
    expect(parsedRolls(source, inspect(source))).toEqual([])
    expect(rollsIn(source)).toEqual([])
  })
  it.each([
    '[甲]发起的[急救]检定结果：23/60  [乙]的[急救]检定结果：14/60',
    '[甲]的[急救]检定结果：D100=23/60  [乙]的[急救]检定结果：14/60',
    '[甲]的[急救]检定结果：23/60  [乙]的[急救]检定结果：D100=14/60'
  ])('同一行多个检定各取各的结果 %s', (source) => {
    expect(analyze(source).rolls).toMatchObject([
      { actor: '甲', value: 23 },
      { actor: '乙', value: 14 }
    ])
    expect(rollsIn(source)).toEqual([23, 14])
  })
})
describe('等级后的叙述内容不再屏蔽真实回执', () => {
  it.each([
    ['<席拉> 侦查检定 D100=9/50【极难成功】你是不是看见了什么？', 9, '极难成功'],
    ['[席拉] D100=64/60【失败】\n还能不能再坚持一会？', 64, '失败'],
    ['【席拉】进行【急救】判定：D100=21/75 （困难成功） 怎么样，还敢再来一次吗？', 21, '困难成功'],
    ['<席拉> D100=97/60 //: =失败= 你是不是困了？', 97, '大失败'],
    ['[席拉]的[回避]检定结果为：D100=41/70=[成功] 看能不能躲过下一次攻击。', 41, '成功'],
    ['[席拉] D100=49/70 [success] 天晓得这是什么意思。', 49, '成功'],
    ['<席拉> 侦查检定 9/50【极难成功】你是不是看见了什么？', 9, '极难成功']
  ] as const)('完整等级后的修饰句 %s', (source, value, grade) => {
    const inspect = createRollContext()
    inspect('.ra 侦查', true, '另一人')
    const info = inspect(source, false, '骰子')
    expect(parsedRolls(source, info)).toMatchObject([{ actor: '席拉', value, grade }])
    expect(simplifyRoll(source, info)).not.toMatch(/是不是|能不能|怎么样|什么意思/)
  })
  it.each([
    '<席拉> 你看这个 D100=9/50 算成功吗？',
    '<席拉> 你看“D100=9/50【极难成功】”是什么意思？',
    '如果<席拉> D100=9/50【极难成功】能不能成功？',
    '例如<席拉> D100=9/50【极难成功】能不能成功？',
    'D100=9/50【极难成功】是什么格式，什么意思？',
    '<席拉> D100=9/50 成功吗？',
    '<席拉> D100=9/50 是不是极难成功？'
  ])('保留询问、引用和举例 %s', (source) => expect(analyze(source)).toEqual({ rolls: [], shown: source }))
})
describe('群来源、参数化技能和算式展开', () => {
  it.each([
    '在<午夜码头>(QQ-Group:123456)中，传来回声:\n<海燕>，D100=13',
    '<午夜码头>(QQ-Group:123456)：\n云间传来，<海燕>，一声轻响。\nD100=13/60【成功】',
    '[CQ:at,qq=987654]【午夜码头】（qq-group：123456） <海燕>D100=13/60',
    'rh: 来自群 午夜码头(123456)，<海燕>D100=13'
  ])('无须“暗骰”字样也保护来源 %s', (source) => {
    for (const flag of [true, false]) {
      const inspect = createRollContext()
      const info = inspect(source, flag, '骰子')
      expect(info.hidden).toBe(true)
      expect(parsedRolls(source, info)).toEqual([])
      expect(simplifyRoll(source, info)).toBe('D100=13')
      expect(parsedRolls('D100=23', inspect('D100=23'))).toMatchObject([{ value: 23 }])
    }
  })
  it('单独一行的群来源也保护下一条回执', () => {
    const inspect = createRollContext()
    const group = '在<午夜码头>(QQ-Group:123456)中，传来回声：'
    const intro = inspect(group)
    expect(simplifyRoll(group, intro)).toBe('')
    const text = '<海燕>，D100=13'
    const info = inspect(text)
    expect(parsedRolls(text, info)).toEqual([])
    expect(simplifyRoll(text, info)).toBe('D100=13')
  })
  it.each([
    ['风声传来【甲】使用技能【侦查2：50】进行检定结果 D100=12/50，困难成功。', '甲', '侦查2'],
    ['欢迎【甲】对【力量：50】技能进行5次检定，结果：\nD100=12/50', '甲', '力量'],
    [
      '[Ryan W.] 使用 [First Aid: 50] 进行检定 D100=12/50，困难成功，你是不是松了口气？',
      'Ryan W.',
      'First Aid'
    ]
  ] as const)('技能目标值不参与掷骰者识别 %s', (source, actor, skill) => {
    const inspect = createRollContext()
    inspect('.ra 检定', true, '代骰')
    const info = inspect(source, false, '骰子')
    expect(parsedRolls(source, info)).toMatchObject([{ actor, grade: '困难成功', value: 12 }])
    expect(simplifyRoll(source, info)).toBe(actor + ' · ' + skill + '检定\nD100=12/50（困难成功）')
  })
  it('数次检定的共用技能和人名只读一次', () => {
    const source =
      '欢迎【甲】对【力量：50】技能进行5次检定，结果：\nD100=12/50\nD100=32/50\nD100=44/50\nD100=15/50\nD100=98/50'
    expect(analyze(source).rolls.map((r) => [r.actor, r.value])).toEqual(
      [12, 32, 44, 15, 98].map((v) => ['甲', v])
    )
  })
  it.each([
    ['欢迎，【甲】的结果：1d6+2d4+2 = 10。', '1D6+2D4+2', 10, false],
    ['欢迎，【甲】的结果：1d6+2d4+2　=　10。', '1D6+2D4+2', 10, false],
    ['欢迎，【甲】的结果：1d6+2d4+2\u00A0=\u00A010。', '1D6+2D4+2', 10, false],
    ['<甲> d=[1d100=77]=77', 'D100', 77, true],
    ['<甲> 1d=[1d100=77]=77/90', 'D100', 77, true],
    ['<甲> 1d6+1d=4[1d6=4]+99[1d100=99]=103', '1D6+1D100', 103, false],
    ['<甲> 1d6+1d = 4[1d6=4] + 99[1d100=99]=103', '1D6+1D100', 103, false]
  ] as const)('只从完整展开恢复省略骰面并读取外层终值 %s', (source, expression, value, d100) => {
    const { rolls, shown } = analyze(source)
    expect(rolls).toMatchObject([{ actor: '甲', expression, value, d100 }])
    expect(shown).toContain(expression + '=' + (expression === '1D6+1D100' ? '4+99=' : '') + value)
    expect(rollsIn(source)).toEqual(d100 ? [value] : [])
  })
  it.each([
    '<甲> d=77',
    '<甲> d=[1d100=3]',
    '<甲> 1d6+1d=4[1d6=4]+99=103',
    '<甲> 1d6+1d=4[1d4=4]+99[1d100=99]=103'
  ])('没有完整或一致的展开时不擅自恢复 %s', (source) =>
    expect(analyze(source)).toEqual({ rolls: [], shown: source })
  )
})
describe('叙事开头依赖明确命令和署名，提取主语时剔除动词', () => {
  it.each([
    ['.r 1d6+2d4+2', '你说，万物是否还会苏醒？夜里没有人听见。欢迎【云】的结果：1d6+2d4+2 = 10。', 10],
    ['.ra 侦查', '如果明天还能再见，就让星星照亮道路吧。<云> 侦查检定 D100=19/60【困难成功】', 19],
    ['.ra 侦查', '假设你有一盏灯，要不要试试？【云】的侦查检定 D100=19/60【困难成功】', 19]
  ] as const)('前面的装饰话不遮挡有确切命令和身份的结果 %s', (cmd, source, value) => {
    const inspect = createRollContext()
    inspect(cmd, true, '云')
    expect(parsedRolls(source, inspect(source))).toMatchObject([{ actor: '云', value }])
    expect(analyze(source).rolls).toEqual([])
  })
  it.each(['开始', '正在', '即将', '尝试', '準備', '准备', '嘗試', '開始', '即將'])(
    '普通名字和助动词分离 %s',
    (verb) => {
      const source = '云' + verb + '进行聆听检定：\nD100=19/60'
      expect(analyze(source).rolls).toMatchObject([{ actor: '云', value: 19 }])
      const named = '<云' + verb + '>进行聆听检定：\nD100=19/60'
      expect(analyze(named).rolls).toMatchObject([{ actor: '云' + verb, value: 19 }])
    }
  )
  it('多个结果中第二段修饰词不替换已提取身份，但明确姓名仍优先', () => {
    const source =
      '<云> 结果如下：\n1d6=4\n接下来：准备好了吗，你将进行一次投掷，轮到下一枚1d6=6。\n<虹>骰出 1d6=3'
    expect(analyze(source).rolls.map((r) => r.actor)).toEqual(['云', '云', '虹'])
  })
})
describe('跨行等级、无标签日期和暗骰的歧义', () => {
  it.each([
    '[甲]D100=26 [乙]【失败】D100=55',
    '<甲>D100=26 【乙】侦查检定【失败】D100=55',
    '〈甲〉D100=26 「乙」【失败】D100=55'
  ])('后一个署名之前的结果不借用其等级 %s', (source) => {
    expect(analyze(source).rolls.map((r) => [r.actor, r.grade])).toEqual([
      ['甲', undefined],
      ['乙', '失败']
    ])
  })
  it.each([
    ['.r1D6', '<甲> 1/6 成功'],
    ['.ra 急救', '12/01'],
    ['.rc 急救', '<甲> 01/12']
  ])('前置指令 %s 也不猜测模糊日期或其他骰面的结果 %s', (cmd, source) => {
    const inspect = createRollContext()
    inspect(cmd, true, '甲')
    expect(parsedRolls(source, inspect(source))).toEqual([])
  })
  it('多个暗骰出目分别提取，不带群信息', () => {
    const source = '来自群 仅供测试（123456）\n[甲] 13/60【成功】\n[乙] 87/60【失败】'
    expect(analyze(source)).toEqual({ shown: 'D100=13、D100=87', rolls: [] })
  })
})
describe('有明确检定命令的回复与多段装饰话', () => {
  it.each([
    '云开始进行急救检定：\nD100=26/60 真的能成功吗，先看看你的伤口吧。',
    '云开始进行急救检定：\nD100=26/60 成功吗，你觉得呢？',
    '<> 灯火亮起来了：\nD100=26/60 【失败】\n你是不是害怕了？',
    '萤火亮起：\nD100=26/60 【失败】\n你是不是害怕了？'
  ])('有前置检定命令和明确结果 %s', (source) => {
    const inspect = createRollContext()
    inspect('.ra 急救', true, '云')
    expect(parsedRolls(source, inspect(source))).toMatchObject([{ actor: '云', value: 26 }])
    expect(analyze(source).rolls).toEqual([])
  })
  it('已有角色时不把中间叙述句当新姓名，明确的新检定仍换人', () => {
    const source =
      '<云> 结果如下：\n1d6=4\n接下来：引路的灯火进行最后的闪烁，等第二枚 1d6=6。\n虹的侦查检定：D100=39/50。\n星开始进行急救检定：D100=7/80'
    expect(analyze(source).rolls.map((r) => r.actor)).toEqual(['云', '云', '虹', '星'])
  })
})
it('只有简单投骰指令但回执有明确的 D100 和等级时也有效', () => {
  const inspect = createRollContext()
  inspect('.r', true, '甲')
  const source = '<> 回声：\nD100=65/60 【失败】\n你是不是还想试一次？'
  expect(parsedRolls(source, inspect(source))).toMatchObject([{ actor: '甲', value: 65 }])
})
describe('署名缺失和多个显示标记', () => {
  it('空署名标签下的独立结果与同一次的后续出目只计入全桌', () => {
    const source =
      '林中晚风，天色渐暗，月光破碎，影子摇曳。\n<>投掷-伤害:\n1D10=2\n余音：再来一枚，你将进行测试，第二枚1d10=2点。'
    const { rolls, shown } = analyze(source)
    expect(rolls.map((r) => [r.actor, r.expression, r.value])).toEqual([
      ['', '1D10', 2],
      ['', '1D10', 2]
    ])
    expect(shown).toBe('1D10=2\n1D10=2')
  })
  it.each([
    '（这次算 1d10=2）',
    '示例：\n<>备注:\n1D10=2',
    '你好，<>说的是 1D10=2。',
    '谁知道？\n<>备注:\n1D10=2 是什么意思？',
    '询问：\n<>备注:\n1D10=2 是什么意思？'
  ])('空标签不放宽引用或闲聊判定 %s', (source) =>
    expect(analyze(source)).toEqual({ rolls: [], shown: source })
  )
  it.each([
    ['飘来了【云】的脚步声，【雾中传来回响】1d6+2d4+2=10。', '云'],
    ['这是【云】的声音，【余音】缓缓消失，掷出 1d6+2d4+2=10。', '云'],
    ['【云】为【虹】掷骰：1d6+2d4+2=10。', '虹'],
    ['【云】代替【虹】掷骰：1d6+2d4+2=10。', '虹'],
    ['[云] on behalf of [Raven W.] rolls 1d6+2d4+2=10。', 'Raven W.'],
    ['【云】代掷，<虹>掷出1d6+2d4+2=10。', '虹']
  ])('多组括号优先匹配指令人，明确代骰优先 %s', (source, actor) => {
    const inspect = createRollContext()
    inspect('.r 1d6+2d4+2', true, '云')
    const info = inspect(source, false, '骰子')
    expect(parsedRolls(source, info)).toMatchObject([{ actor, value: 10 }])
    expect(simplifyRoll(source, info)).toBe(actor + '\n1D6+2D4+2=10')
  })
})
it.each([
  ['为了命运掷出一枚吧。风声传来【云】的脚步声，【余音】掷出 1d6+2d4+2=10。', '云'],
  ['你的骰子开始进行接下来的故事，风声传来【云】的结果：1d6+2d4+2=10。', '云'],
  ['为了命运掷出一枚吧。【云】替【虹】掷骰：1d6+2d4+2=10。', '虹'],
  ['为了命运掷出一枚吧。【云】为<虹>掷出：1d6+2d4+2=10。', '虹']
])('相符的前置指令姓名和明确代骰都优先于修饰句中的动词 %s', (source, actor) => {
  const inspect = createRollContext()
  inspect('.r 1d6+2d4+2', true, '云')
  expect(parsedRolls(source, inspect(source))).toMatchObject([{ actor, value: 10 }])
})
