import { CharacterImageButton, useCharacterImage } from './CharacterImageButton'
import type { CharacterData, Edition, ModuleRecord } from '../../../../../src/shared/types'
import { skillFinal } from '../../../../../src/shared/coc-rules'
import { GestureRow } from '../GestureRow'
import { BACKGROUND_LABELS } from '../../characterLabels'
import { useItemLayout } from '../../useItemLayout'

/**
 * 角色字段浏览与基础编辑入口；不恢复已删除的 Excel/PDF 导出。
 * @param props - 已导入并校验的角色卡集合。
 * @returns 角色列表、属性、技能及背景信息。
 */
export function CharacterCards(props: {
  characters: CharacterData[]
  modules: ModuleRecord[]
  onEdit(value: CharacterData): void
  onNew(edition: Edition): void
  onImport(): void
  selected: string
  pickingImage: boolean
  onPickImage(active: boolean): void
  largeType: boolean
  onSelect(id: string): void
  onShowLife?(id: string): void
  onDelete(id: string): void
  busy: boolean
}) {
  const itemLayout = useItemLayout()
  const { drawing, draw, notice } = useCharacterImage(props.modules)
  const choosing = props.pickingImage && props.characters.length > 0
  const locked = props.busy || drawing
  async function chooseCard(card: CharacterData) {
    if (!choosing || locked) return
    await draw(card)
    props.onPickImage(false)
  }
  function moduleNames(c: CharacterData) {
    const ids = new Set([...c.moduleIds, ...(c.moduleId ? [c.moduleId] : [])])
    return (
      props.modules
        .filter((module) => ids.has(module.id))
        .map((module) => module.name)
        .join('、') || '未关联模组'
    )
  }
  const selected = props.selected
  const setSelected = props.onSelect
  const character = props.characters.find((c) => c.id === selected)
  if (!character)
    return (
      <>
        <div className="edit-actions card-new-actions" data-large-type={props.largeType || undefined}>
          <button
            type="button"
            aria-label="新建六版角色"
            disabled={locked || choosing}
            onClick={() => props.onNew(6)}
          >
            新建六版<span>角色</span>
          </button>
          <button
            type="button"
            aria-label="新建七版角色"
            disabled={locked || choosing}
            onClick={() => props.onNew(7)}
          >
            新建七版<span>角色</span>
          </button>
          <button
            type="button"
            aria-label="导入七版角色卡"
            disabled={locked || choosing}
            onClick={props.onImport}
          >
            导入七版<span>角色卡</span>
          </button>
          <button
            type="button"
            className="card-image-button"
            aria-pressed={choosing}
            disabled={locked || !props.characters.length}
            onClick={() => props.onPickImage(!choosing)}
          >
            {drawing ? '正在生成' : choosing ? '取消选择' : '生成长图'}
          </button>
        </div>
        {notice}
        {choosing && (
          <p className="card-selection-hint" role="status">
            {drawing ? '正在生成角色卡长图…' : '点选一张角色卡生成长图'}
          </p>
        )}
        {props.characters.map((c) => {
          const contents = (
            <>
              <strong className="character-title">
                {c.basic.name || '未命名角色'}
                <span className="character-modules" aria-label="关联模组">
                  {' '}
                  · {moduleNames(c)}
                </span>
              </strong>
              <span>
                {c.edition} 版 · {c.basic.occupation || '职业未填写'} ·{' '}
                {c.basic.age ? c.basic.age + ' 岁' : '年龄未填写'}
              </span>
            </>
          )
          // Selection is read-only. Avoid even mounting the row's swipe-to-delete control.
          if (choosing)
            return (
              <button
                key={c.id}
                type="button"
                className="record-card card-image-choice"
                disabled={locked}
                onClick={() => void chooseCard(c)}
              >
                {contents}
              </button>
            )
          return (
            <GestureRow
              key={c.id}
              id={c.id}
              label={'角色卡 ' + (c.basic.name || '未命名角色')}
              disabled={props.busy}
              onDelete={() => props.onDelete(c.id)}
            >
              <button className="record-card" onClick={() => setSelected(c.id)}>
                {contents}
              </button>
            </GestureRow>
          )
        })}
        {!props.characters.length && (
          <section className="panel empty">
            <h2>暂无角色卡</h2>
            <p>可以在数据与设置中导入电脑备份。</p>
          </section>
        )}
      </>
    )
  return (
    <>
      <div className="card-commands">
        <div className="card-pair">
          <button onClick={() => setSelected('')}>返回角色列表</button>
          <button disabled={props.busy} onClick={() => props.onEdit(character)}>
            编辑角色卡
          </button>
        </div>
        <div className="card-pair">
          <CharacterImageButton card={character} modules={props.modules} disabled={props.busy} />
          <span className="card-edition">{character.edition === 7 ? '第七版' : '第六版'}</span>
        </div>
      </div>
      <section className="panel">
        <div className="character-detail-heading">
          <h2 className="character-title">
            {character.basic.name || '未命名角色'}
            <span className="character-modules" aria-label="关联模组">
              {' '}
              · {moduleNames(character)}
            </span>
          </h2>
          {props.onShowLife && (
            <button type="button" disabled={locked} onClick={() => props.onShowLife?.(character.id)}>
              调查员生涯
            </button>
          )}
        </div>
        <p>
          {character.basic.occupation || '职业未填写'} ·{' '}
          {character.basic.age ? character.basic.age + ' 岁' : '年龄未填写'}
        </p>
        <dl className="details character-basic">
          {(['name', 'age', 'occupation', 'gender', 'residence', 'birthplace'] as const).map((key) => (
            <div key={key}>
              <dt>
                {{
                  name: '姓名',
                  occupation: '职业',
                  age: '年龄',
                  gender: '性别',
                  birthplace: '故乡',
                  residence: '居住地'
                }[key] || key}
              </dt>
              <dd>{character.basic[key] || '未填写'}</dd>
            </div>
          ))}
        </dl>
        <div className="attribute-grid">
          {Object.entries(character.attrs).map(([key, value]) => (
            <div key={key}>
              <span>{key}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p>
          HP {character.derived.hpCurrent} · MP {character.derived.mpCurrent} · SAN{' '}
          {character.derived.sanCurrent}
        </p>
        <p>
          伤害加值 {character.derived.db} · 幸运{' '}
          {character.edition === 6 ? character.derived.luck6 : character.derived.luck7}
        </p>
      </section>
      <section className="panel">
        <h2>技能</h2>
        <div className="skills-display-grid">
          {character.skills
            .filter((s) => !s.hidden)
            .map((s) => (
              <div className="skill-row" key={s.id}>
                <span>{s.name}</span>
                <strong>{skillFinal(s)}</strong>
              </div>
            ))}
        </div>
      </section>
      <section className="panel">
        <h2>武器</h2>
        {character.weapons.map((w, i) => (
          <p className="weapon-display" key={i}>
            {String(w.name ?? '').trim() || '名称未填写'}
          </p>
        ))}
        {!character.weapons.length && <p className="muted">尚未填写武器。</p>}
      </section>
      <section className="panel">
        <h2>财产与装备</h2>
        {!!character.items.length && (
          <ul
            className="items-display-grid"
            aria-label="物品"
            ref={itemLayout.ref}
            style={itemLayout.gridStyle}
          >
            {character.items.map((item, i) => (
              <li key={i} style={itemLayout.itemStyle(item)}>
                {item || '未填写'}
              </li>
            ))}
          </ul>
        )}
        {!character.items.length && <p className="muted">尚未填写财产与装备。</p>}
      </section>
      <section className="panel">
        <h2>背景</h2>
        {Object.entries({
          ...Object.fromEntries(Object.keys(BACKGROUND_LABELS).map((key) => [key, ''])),
          ...character.background
        }).map(([key, value]) => (
          <div key={key}>
            <h3>{BACKGROUND_LABELS[key] ?? key}</h3>
            <p className="preserve-text">{value || '未填写'}</p>
          </div>
        ))}
      </section>
      <section className="panel">
        <h2>调查员经历</h2>
        <p className="preserve-text">{character.story || '未填写'}</p>
      </section>
    </>
  )
}
