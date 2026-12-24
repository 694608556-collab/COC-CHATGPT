import fs from 'node:fs'
import { crc32 } from 'node:zlib'
import { createHash, randomUUID } from 'node:crypto'
import type { AppRepository } from './repository'
import { ArchivePathService } from './archive-path'
import { AppError } from '../shared/errors'
import { imageWidth } from '../shared/image-layout'
import { imageName, pngWidth, starCredit } from '../shared/image-png'

const allowedCredit = Buffer.from(starCredit, 'latin1')

/** Opaque, non-interlaced RGB. Accept only one fixed credit, directly following IHDR. */
export function checkImage(bytes: Uint8Array): boolean {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (file.length < 57 || file.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return false
  let at = 8,
    data = false
  while (at + 12 <= file.length) {
    const count = file.readUInt32BE(at),
      end = at + 8 + count
    if (end + 4 > file.length || crc32(file.subarray(at + 4, end)) !== file.readUInt32BE(end)) return false
    const tag = file.toString('latin1', at + 4, at + 8)
    if (at === 8) {
      const width = file.readUInt32BE(16)
      if (
        tag !== 'IHDR' ||
        count !== 13 ||
        (width !== imageWidth && width !== pngWidth) ||
        !file.readUInt32BE(20) ||
        file.subarray(24, 29).toString('hex') !== '0802000000'
      )
        return false
    } else if (tag === 'tEXt' && at === 33) {
      if (!file.subarray(at + 8, end).equals(allowedCredit)) return false
    } else if (tag === 'IDAT' && count > 0) data = true
    else if (tag === 'IEND') return data && count === 0 && end + 4 === file.length
    else return false
    at = end + 4
  }
  return false
}

/** The caller supplies no path. Do not replace an existing file or publish incomplete bytes. */
export function archiveImage(
  repository: AppRepository,
  title: string,
  bytes: Uint8Array,
  characterId?: string
) {
  if (!checkImage(bytes)) throw new AppError('PNG_INVALID', 'VALIDATION', '图片编码不完整，未保存文件。')
  if (characterId) repository.findCharacter(characterId)
  const file = new ArchivePathService(() => repository.getSettings().archiveDirectory).availableRootFile(
    imageName(title),
    repository.archiveEntriesFor().map((item) => item.path)
  )
  const temporary = file + '.' + randomUUID() + '.tmp'
  const expected = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let published = false,
    staged = false
  try {
    const fd = fs.openSync(temporary, 'wx')
    staged = true
    try {
      fs.writeFileSync(fd, bytes)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    if (!fs.readFileSync(temporary).equals(expected)) throw new Error('长图写入不完整')
    fs.copyFileSync(temporary, file, fs.constants.COPYFILE_EXCL)
    published = true
    if (!fs.readFileSync(file).equals(expected)) throw new Error('长图回读不一致')
    fs.unlinkSync(temporary)
    staged = false
    return repository.addArchiveEntry({
      ownerType: characterId ? 'character' : 'backup',
      ownerId: characterId ?? 'long-image',
      path: file,
      format: 'png',
      size: bytes.length,
      hash: createHash('sha256').update(bytes).digest('hex'),
      exists: true
    })
  } catch (error) {
    if (published) fs.rmSync(file, { force: true })
    throw new AppError('IMAGE_EXPORT_FAILED', 'FILE', '长图未保存，请检查归档位置及可用空间。', true, error)
  } finally {
    if (staged) fs.rmSync(temporary, { force: true })
  }
}
