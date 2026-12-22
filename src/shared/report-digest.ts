import { StreamSha256 } from '../../mobile/src/data/stream-sha256'
import { encodeUtf8 } from '../../mobile/src/data/bytes'

/** Use the same digest as Electron, including on custom WebView origins without SubtleCrypto. */
export function preferenceDigest(input: string) {
  const hash = new StreamSha256()
  hash.update(encodeUtf8(input))
  return hash.digest()
}
