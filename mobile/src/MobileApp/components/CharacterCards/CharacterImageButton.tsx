import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { saveCharacterImage } from '../../../long-image'
import type { CharacterData, ModuleRecord } from '../../../../../src/shared/types'
import { SystemMessage } from '../SystemMessage'
import './card-actions.css'

/** Anchor to the real dock height, including keyboard offsets and concurrent feedback. */
export function ImageNotice({ docked = true, children }: { docked?: boolean; children: ReactNode }) {
  const dock = docked && document.querySelector('.navigation-dock')
  return dock ? createPortal(children, dock) : <>{children}</>
}

/** Both list selection and the detail shortcut export the exact saved card by ID. */
export function useCharacterImage(modules: ModuleRecord[]) {
  const locked = useRef(false)
  const [drawing, setDrawing] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>()
  async function draw(card: CharacterData) {
    if (locked.current) return
    locked.current = true
    setDrawing(true)
    setFeedback(undefined)
    try {
      const file = await saveCharacterImage(card, modules)
      if (!file.uri) setFeedback({ message: file.message })
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : '生成长图失败，请重试。', error: true })
    } finally {
      locked.current = false
      setDrawing(false)
    }
  }
  const notice = feedback && (
    <ImageNotice>
      <div className="operation-feedback card-download-feedback">
        <SystemMessage
          message={feedback.message}
          ariaLabel="长图导出提示"
          kind={feedback.error ? 'error' : 'notice'}
          onDismiss={() => setFeedback(undefined)}
        />
      </div>
    </ImageNotice>
  )
  return { drawing, draw, notice }
}

export function CharacterImageButton(props: {
  card: CharacterData
  modules: ModuleRecord[]
  disabled: boolean
}) {
  const { drawing, draw, notice } = useCharacterImage(props.modules)
  return (
    <>
      <button
        className="card-image-button"
        type="button"
        disabled={props.disabled || drawing}
        onClick={() => void draw(props.card)}
      >
        {drawing ? '正在生成…' : '生成长图'}
      </button>
      {notice}
    </>
  )
}
