/** The Electron renderer has Web Crypto, no Node access or native IPC is needed. */
export async function preferenceDigest(input: string): Promise<string> {
  const id = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(id), (n) => n.toString(16).padStart(2, '0')).join('')
}
