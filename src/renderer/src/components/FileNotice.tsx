import type { Dispatch, SetStateAction } from 'react'

type Location = { path: string } | { folder: 'module'; moduleId: string } | { folder: 'archive' | 'combined' }
type FileFeedback = { message: string; target?: Location }
export type Feedback = string | FileFeedback

/** The archive may add a collision suffix, so always use the path returned by the save. */
export function fileSaved(message: string, path: string): FileFeedback {
  return { message, target: { path } }
}

export function filesSaved(
  message: string,
  saved: { path: string; moduleId: string }[],
  scope: 'archive' | 'combined'
): Feedback {
  const first = saved[0]
  if (!first) return message
  if (saved.length === 1) return fileSaved(message, first.path)
  if (scope === 'combined') return { message, target: { folder: 'combined' } }
  const sameModule = saved.every((item) => item.moduleId === first.moduleId)
  return {
    message,
    target: sameModule ? { folder: 'module', moduleId: first.moduleId } : { folder: 'archive' }
  }
}

export function Notice({
  value,
  setMessage,
  closing = false
}: {
  value: Feedback
  setMessage: Dispatch<SetStateAction<Feedback | undefined>>
  closing?: boolean
}) {
  const file = typeof value === 'string' ? undefined : value
  const target = file?.target
  const classes = ['notice', file && 'card-share-notice', closing && 'toast-closing']
    .filter(Boolean)
    .join(' ')
  const reveal = async () => {
    if (!target) return
    try {
      if ('path' in target) await window.coc.files.showItem(target.path)
      else if (target.folder === 'module') await window.coc.files.openDirectory('module', target.moduleId)
      else await window.coc.files.openDirectory(target.folder)
    } catch {
      const message = 'path' in target ? '无法定位文件，请查看归档目录。' : '无法打开文件夹，请检查归档目录。'
      // A delayed failure must not replace the result of a newer export.
      setMessage((current) => (current === value ? { message } : current))
    }
  }
  return (
    <div className={classes} role="status">
      <span title={target && 'path' in target ? target.path : undefined}>
        {typeof value === 'string' ? value : value.message}
      </span>
      {target && (
        <button className="secondary" type="button" onClick={() => void reveal()}>
          {'path' in target ? '查看文件' : '查看文件夹'}
        </button>
      )}
      <button type="button" aria-label="关闭提示" onClick={() => setMessage(undefined)}>
        ×
      </button>
    </div>
  )
}
