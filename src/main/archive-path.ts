import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AppError } from '../shared/errors'
import { isPathInside, nextAvailableName, sanitizeWindowsName } from '../shared/safe-path'

/** 独占创建空探针。遇到短暂的占用时，确认仍是同一空文件再重试一次。 */
function probeDirectory(directory: string): void {
  const probe = path.join(directory, `.coc-write-test-${randomUUID()}`)
  const fd = fs.openSync(probe, 'wx')
  let created
  try {
    created = fs.fstatSync(fd, { bigint: true })
  } finally {
    fs.closeSync(fd)
  }
  try {
    fs.unlinkSync(probe)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') throw error
    const current = fs.lstatSync(probe, { bigint: true })
    if (!current.isFile() || current.size !== 0n || current.dev !== created.dev || current.ino !== created.ino) {
      throw error
    }
    fs.unlinkSync(probe)
  }
}

/**
 * 确保归档目录真的可写。
 *
 * 0.6.3 之前这里直接 mkdirSync，一旦设置里的路径指向不存在的用户目录
 * （例如换过 Windows 账户后残留的 C:\Users\Administrator），只会抛出裸 EPERM。
 * 而 serializeError 对非 AppError 一律显示“操作未完成，请稍后重试或查看日志”，
 * 用户完全看不出是归档目录的问题。所以这里统一抛 AppError，把真实路径和原因带出去。
 */
export function ensureWritableDirectory(directory: string): void {
  try {
    fs.mkdirSync(directory, { recursive: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new AppError(
      'ARCHIVE_DIRECTORY_UNAVAILABLE',
      'FILE',
      `归档目录无法创建：${directory}${code ? `（${code}）` : ''}。请到“数据与设置”里重新选择归档位置。`,
      false,
      error
    )
  }
  // 目录已存在时 mkdirSync 不会报错，但仍可能不可写，所以要实际探测一次
  try {
    probeDirectory(directory)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new AppError(
      'ARCHIVE_DIRECTORY_UNWRITABLE',
      'FILE',
      `归档目录不可写：${directory}${code ? `（${code}）` : ''}。请到“数据与设置”里重新选择归档位置。`,
      false,
      error
    )
  }
}

/** 供设置页显示目录状态，探测时沿用实际归档的写入检查。 */
export function inspectArchiveDirectory(directory: string): { ok: boolean; reason?: string } {
  try {
    fs.mkdirSync(directory, { recursive: true })
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' }
  }
  try {
    probeDirectory(directory)
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' }
  }
}

export function combinedDirectory(archive: string): string {
  return path.join(path.resolve(archive), '批量合成')
}

export class ArchivePathService {
  constructor(private readonly rootProvider: () => string) {}

  moduleDirectory(moduleName: string): string {
    const root = path.resolve(this.rootProvider())
    const directory = path.join(root, sanitizeWindowsName(moduleName, '未命名模组'))
    if (!isPathInside(root, directory)) throw new Error('归档目录不安全')
    return directory
  }

  availableFile(moduleName: string, requestedName: string): string {
    const directory = this.moduleDirectory(moduleName)
    ensureWritableDirectory(directory)
    const existing = fs.readdirSync(directory)
    const extension = path.extname(requestedName)
    const safeName = sanitizeWindowsName(requestedName.slice(0, -extension.length)) + extension
    const destination = path.join(directory, nextAvailableName(existing, safeName))
    if (!isPathInside(directory, destination)) throw new Error('归档文件路径不安全')
    return destination
  }

  batchFile(moduleName: string, requestedName: string): string {
    const root = path.resolve(this.rootProvider())
    const batchRoot = combinedDirectory(root)
    const directory = path.join(batchRoot, sanitizeWindowsName(moduleName, '未命名模组'))
    if (!isPathInside(root, directory)) {
      throw new Error('归档目录不安全')
    }
    ensureWritableDirectory(directory)
    const extension = path.extname(requestedName)
    const safeName = sanitizeWindowsName(requestedName.slice(0, -extension.length)) + extension
    const destination = path.join(directory, nextAvailableName(fs.readdirSync(directory), safeName))
    if (!isPathInside(directory, destination)) {
      throw new Error('归档文件路径不安全')
    }
    return destination
  }
  /**
   * 为根目录归档选取不覆盖磁盘文件或已有登记的名称。
   * @param requestedName 建议文件名。
   * @param registeredPaths 已登记的完整路径，文件被移走后仍需避让。
   * @returns 未使用的完整路径。
   */
  availableRootFile(requestedName: string, registeredPaths: readonly string[] = []): string {
    const root = path.resolve(this.rootProvider())
    ensureWritableDirectory(root)
    const extension = path.extname(requestedName)
    const safeName = sanitizeWindowsName(requestedName.slice(0, -extension.length)) + extension
    const registeredNames = registeredPaths
      .filter((value) => path.dirname(path.resolve(value)).toLowerCase() === root.toLowerCase())
      .map((value) => path.basename(value))
    const destination = path.join(
      root,
      nextAvailableName([...fs.readdirSync(root), ...registeredNames], safeName)
    )
    if (!isPathInside(root, destination)) throw new Error('归档文件路径不安全')
    return destination
  }
}
