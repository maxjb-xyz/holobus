// Both ends of the optional, self-hosted relay use Web Crypto. The authenticated
// envelope contains only the destination identifier and an already signed wake.
const encoder = new TextEncoder()
function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
}
async function key(secret) {
  if (!/^[\w-]{43}$/.test(secret)) throw Error('Expected a base64url 256-bit relay key')
  return crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt'])
}
function params(iv, time) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('holobus-relay:v1:' + time) }
}
export async function wrapWake(secret, target, payload) {
  const time = Date.now()
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const raw = encoder.encode(JSON.stringify({ target, payload }))
  if (raw.length > 32768) throw Error('Oversize wake')
  const encrypted = await crypto.subtle.encrypt(params(iv, time), await key(secret), raw)
  return JSON.stringify({
    time,
    nonce: btoa(String.fromCharCode(...iv)),
    data: btoa(String.fromCharCode(...new Uint8Array(encrypted))),
  })
}
export async function unwrapWake(secret, raw) {
  const { time, nonce, data } = JSON.parse(raw)
  if (
    !Number.isSafeInteger(time) ||
    Math.abs(Date.now() - time) > 60000 ||
    !/^[-A-Za-z0-9+/]{16}$/.test(nonce)
  )
    throw Error('Invalid wake envelope')
  const decrypted = await crypto.subtle.decrypt(
    params(decode(nonce), time),
    await key(secret),
    decode(data),
  )
  const { target, payload } = JSON.parse(new TextDecoder().decode(decrypted))
  return { target, payload, nonce }
}
