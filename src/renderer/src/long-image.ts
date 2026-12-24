import type { CharacterData, ModuleRecord } from '../../shared/types'
import { cardContent, textContent, reportContent, type ExcerptLine, type ReportImage } from '../../shared/image-layout'
import { makePng, reportImageTitle, type Deflater } from '../../shared/image-png'

const deflate: Deflater = (emit) => {
  const stream = new CompressionStream('deflate')
  const writer = stream.writable.getWriter()
  const output = stream.readable.pipeTo(new WritableStream({ write: (part) => emit(part) }))
  return {
    async push(data, final) {
      await writer.write(data)
      if (final) {
        await writer.close()
        await output
      }
    }
  }
}

export async function saveCharacterImage(card: CharacterData, modules: ModuleRecord[], unsaved = false) {
  const content = cardContent(card, modules)
  const bytes = await makePng(content, deflate)
  return window.coc.files.saveImage(content.title + '-角色卡', bytes, unsaved ? undefined : card.id)
}

export async function saveReportImage(report: ReportImage) {
  const bytes = await makePng(reportContent(report), deflate)
  return window.coc.files.saveImage(reportImageTitle(report), bytes)
}

export async function saveTextImage(title: string, lines: string[] | ExcerptLine[]): Promise<string> {
  const bytes = await makePng(textContent(title, lines), deflate)
  const entry = await window.coc.files.saveImage(title, bytes)
  return '长图已保存至 ' + entry.path
}
