import { Capacitor } from '@capacitor/core'
import { Zlib } from 'fflate'
import type { CharacterData, ModuleRecord } from '../../src/shared/types'
import {
  cardContent,
  textContent,
  reportContent,
  type ExcerptLine, type ReportImage,
  type ImageContent
} from '../../src/shared/image-layout'
import { imageName, makePng, reportImageTitle } from '../../src/shared/image-png'
import { Native, type SavedDocument } from './data/native'
import { saveArchivedImage } from './data/image-album'
import { saveGeneratedExport } from './data/export-archive'

export type SavedImage = SavedDocument & { imageMessage: string }

async function save(content: ImageContent, title: string) {
  const bytes = await makePng(content, (emit) => new Zlib({ level: 4 }, emit))
  const name = imageName(title)
  const mime = 'image/png'
  if (Capacitor.isNativePlatform()) {
    const file = await saveGeneratedExport(Native, { bytes, name, mime })
    const imageMessage = await saveArchivedImage(Native, file.uri)
    window.dispatchEvent(new CustomEvent<SavedImage>('logbook:image-saved', { detail: { ...file, imageMessage } }))
    return { message: imageMessage + ' · ' + file.name, uri: file.uri }
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }))
  const link = document.createElement('a')
  link.download = name
  link.href = url
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
  return { message: '已请求下载 ' + name, uri: undefined }
}

export async function saveCharacterImage(card: CharacterData, modules: ModuleRecord[]) {
  const content = cardContent(card, modules)
  return save(content, content.title + '-角色卡')
}

export async function saveTextImage(title: string, lines: string[] | ExcerptLine[], report?: ReportImage): Promise<string> {
  return (
    report
      ? await save(reportContent(report), reportImageTitle(report))
      : await save(textContent(title, lines), title)
  ).message
}
