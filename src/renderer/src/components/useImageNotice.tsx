import { useEffect, useState } from 'react'

import { fileSaved, Notice, type Feedback } from './FileNotice'

/** The selected file is always the actual path returned by the archive, including any collision suffix. */
export function useImageNotice() {
  const [image, setImage] = useState<Feedback>()
  useEffect(() => {
    if (!image) return
    const timer = window.setTimeout(() => setImage(undefined), 5500)
    return () => window.clearTimeout(timer)
  }, [image])

  async function saveWithNotice(save: () => Promise<{ path: string }>) {
    setImage(undefined)
    try {
      const { path } = await save()
      setImage(fileSaved('长图已保存至归档目录', path))
    } catch (error) {
      setImage({ message: error instanceof Error ? error.message : '生成长图失败，请重试。' })
    }
    // The journal consumes a status string. Do not display the same feedback both inline and in a toast.
    return ''
  }

  const imageNotice = image && <Notice value={image} setMessage={setImage} />
  return { imageNotice, saveWithNotice }
}
