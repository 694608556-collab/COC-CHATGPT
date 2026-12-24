/** The native writer resolves only after the archived PNG has reached the photo library. */
export interface ImageAlbumPort {
  saveImageToAlbum(options: { uri: string }): Promise<{ status: 'saved' | 'denied' | 'failed' }>
}

// Device preference only. Backups and imported logs cannot enable photo-library access.
const key = 'coc-image-album-v1'
let paused = false

export function albumPreference(): 'on' | 'off' | 'unavailable' | 'paused' {
  if (paused) return 'paused'
  try {
    const value = localStorage.getItem(key)
    if (value === null || value === 'on') return 'on'
    if (value === 'off') return 'off'
  } catch {
    // If the user's choice cannot be recovered, never assume permission to share a copy.
  }
  return 'unavailable'
}

export function setAlbumPreference(enabled: boolean) {
  const value = enabled ? 'on' : 'off'
  try {
    localStorage.setItem(key, value)
    if (localStorage.getItem(key) !== value) throw new Error('相簿设置校验失败')
    paused = false
    return true
  } catch {
    // A failed attempt to turn this off must still take effect for the current session.
    paused = true
    return false
  }
}

export async function saveArchivedImage(port: ImageAlbumPort, uri: string): Promise<string> {
  const archived = '长图已保存至归档目录'
  const preference = albumPreference()
  if (preference === 'off') return archived
  if (preference !== 'on') return archived + '，相簿设置不可用'
  try {
    const { status } = await port.saveImageToAlbum({ uri })
    if (status === 'saved') return '长图已保存至相簿和归档目录'
    if (status === 'denied') return archived + '，未获得相簿写入权限'
  } catch {
    // Do not retry an uncertain native write or turn an album error into an archive failure.
  }
  return archived + '，未能存入相簿'
}
