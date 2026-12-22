import { Capacitor } from '@capacitor/core'
import type { LogbookPort, SavedDocument } from './data/native'

/** 只由「分享合并文件」按钮调用，使用已归档文件的原生登记标识。
 * 目标由用户在系统面板中选择。打开面板不代表文件已发送。
 */
export async function shareJournal(port: LogbookPort, file: SavedDocument): Promise<string> {
  if (
    !file.uri?.trim() ||
    !/^COC-Journal-[^/\\]+\.json$/i.test(file.name) ||
    (file.purpose !== undefined && file.purpose !== 'backup')
  ) {
    throw new Error('请选择本次已保存的合并文件。')
  }
  if (!Capacitor.isNativePlatform()) {
    return '浏览器预览仅保存在本机测试归档，未发送文件 · ' + file.name
  }
  await port.shareDocument({ uri: file.uri })
  return '已打开系统分享面板，请自行选择接收设备。合并文件仍保存在本机归档。'
}
