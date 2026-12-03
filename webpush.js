import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const b64u = (value) => Buffer.from(value).toString('base64url')
const fromB64u = (value) => Buffer.from(value, 'base64url')

function readFileText(file) {
  return readFileSync(file, 'utf8')
}

function writeFileText(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

/**
 * Читает или создаёт пару VAPID-ключей (P-256) для подписи пушей.
 * @param file — путь к JSON-файлу с ключами.
 */
export function loadOrCreateVapidKeys(file) {
  try {
    const saved = JSON.parse(readFileText(file))
    if (saved?.privateKeyJwk?.d && saved?.publicKey) return saved
  } catch {
    // файла ещё нет — создаём ниже
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = privateKey.export({ format: 'jwk' })
  const raw = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])
  const created = {
    privateKeyJwk: jwk,
    publicKey: b64u(raw),
    createdAt: new Date().toISOString(),
  }
  writeFileText(file, `${JSON.stringify(created, null, 2)}\n`)
  return created
}

/**
 * Собирает заголовок Authorization с подписанным VAPID-JWT для endpoint подписки.
 * @param keys — пара ключей из {@link loadOrCreateVapidKeys}.
 * @param endpoint — push endpoint подписки.
 * @param subject — контакт издателя (`mailto:` или URL).
 */
function vapidAuthorization(keys, endpoint, subject) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))
  const payload = b64u(
    JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: subject,
    }),
  )
  const unsigned = `${header}.${payload}`
  const privateKey = createPrivateKey({ key: keys.privateKeyJwk, format: 'jwk' })
  const signature = sign('sha256', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${b64u(signature)}, k=${keys.publicKey}`
}

/**
 * Шифрует полезную нагрузку по RFC 8291 (aes128gcm) для одной подписки.
 * @param subscription — объект PushSubscription (`endpoint`, `keys.p256dh`, `keys.auth`).
 * @param payload — сериализуемый объект уведомления.
 * @returns тело запроса: заголовок RFC 8188 + шифротекст.
 */
export function encryptPayload(subscription, payload) {
  const userAgentPublic = fromB64u(subscription.keys.p256dh)
  const authSecret = fromB64u(subscription.keys.auth)

  const ephemeral = createECDH('prime256v1')
  ephemeral.generateKeys()
  const ephemeralPublic = ephemeral.getPublicKey()
  const sharedSecret = ephemeral.computeSecret(userAgentPublic)

  const prk = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      authSecret,
      Buffer.concat([Buffer.from('WebPush: info\0'), userAgentPublic, ephemeralPublic]),
      32,
    ),
  )
  const salt = randomBytes(16)
  const contentKey = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16))
  const nonce = Buffer.from(hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12))

  const plaintext = Buffer.concat([Buffer.from(JSON.stringify(payload), 'utf8'), Buffer.from([2])])
  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce)
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])

  const recordSize = Buffer.alloc(4)
  recordSize.writeUInt32BE(4096, 0)
  const header = Buffer.concat([salt, recordSize, Buffer.from([userAgentPublic.length]), ephemeralPublic])
  return Buffer.concat([header, ciphertext])
}

/**
 * Отправляет одно Web Push уведомление.
 * @returns статус доставки; `gone` означает, что подписка больше не действительна.
 */
export async function sendWebPush(subscription, payload, keys, options = {}) {
  const body = encryptPayload(subscription, payload)
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      authorization: vapidAuthorization(keys, subscription.endpoint, options.subject ?? 'mailto:admin@example.com'),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(options.ttl ?? 3600),
      urgency: options.urgency ?? 'high',
    },
    body,
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 404 || response.status === 410) return { ok: false, gone: true, status: response.status }
  return { ok: response.ok, gone: false, status: response.status }
}
