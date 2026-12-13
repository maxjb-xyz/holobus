import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const generate = () => randomBytes(32).toString('base64url')
function importKey(secret) {
  if (!/^[\w-]{43}$/.test(secret || ''))
    throw new Error('Set HOLOBUS_KEY to a 32-byte base64url key from holobus keygen')
  return Buffer.from(secret, 'base64url')
}
export function seal(secret, kid, plaintext) {
  if (!/^[\w.-]{1,128}$/.test(kid) || !plaintext.length || Buffer.byteLength(plaintext) > 16384)
    throw new Error('Use a short key ID and 1–16384 bytes of input')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', importKey(secret), iv)
  cipher.setAAD(Buffer.from('holobus:v1:' + kid))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
  return {
    alg: 'A256GCM',
    kid,
    iv: iv.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  }
}
export function open(secret, { alg, kid, iv, ciphertext }) {
  if (alg !== 'A256GCM' || !/^[\w-]{16}$/.test(iv)) throw new Error('Invalid envelope')
  const bytes = Buffer.from(ciphertext, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', importKey(secret), Buffer.from(iv, 'base64url'))
  decipher.setAAD(Buffer.from('holobus:v1:' + kid))
  decipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString()
}
