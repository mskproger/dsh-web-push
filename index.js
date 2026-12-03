import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadOrCreateVapidKeys, sendWebPush } from './webpush.js'

/** Стабильное имя плагина. */
export const name = 'web-push'

/** Нужен веб-сервер: регистрируем маршруты и вставляем загрузчик в страницу. */
export const inject = ['webServer']

const SW_SOURCE = readFileSync(new URL('./assets/sw.js', import.meta.url), 'utf8')
const BOOT_SOURCE = readFileSync(new URL('./assets/push-boot.js', import.meta.url), 'utf8')
const MAX_SUBSCRIPTIONS = 10
const MAX_BODY_BYTES = 64 * 1024

function text(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv !== '') return fromEnv
  return join(homedir(), '.dsh')
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function sendJson(res, status, value) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify(value))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

/**
 * Принимает Web Push подписки от страницы и шлёт уведомления на подтверждения.
 * @param ctx — контекст Host-плагина.
 * @param rawConfig — конфигурация строки плагина.
 */
export function apply(ctx, rawConfig) {
  const config = rawConfig ?? {}
  const home = dshHome()
  const stateDirectory = text(config.stateDirectory, join(home, 'push'))
  const keysFile = join(stateDirectory, 'vapid.json')
  const subscriptionsFile = join(stateDirectory, 'subscriptions.json')
  const clickUrl = text(config.clickUrl, '/')
  const subject = text(config.subject, 'mailto:admin@example.com')
  const welcome = config.welcomePush !== false

  const keys = loadOrCreateVapidKeys(keysFile)
  let subscriptions = readJson(subscriptionsFile, [])
  if (!Array.isArray(subscriptions)) subscriptions = []

  const save = () => {
    try {
      mkdirSync(stateDirectory, { recursive: true })
      writeFileSync(subscriptionsFile, `${JSON.stringify(subscriptions, null, 2)}\n`, 'utf8')
    } catch (error) {
      console.error('[web-push] не удалось сохранить подписки:', String(error?.message ?? error))
    }
  }

  const notifyAll = async (payload) => {
    if (subscriptions.length === 0) return
    const alive = []
    for (const subscription of subscriptions) {
      try {
        const result = await sendWebPush(subscription, payload, keys, { subject })
        if (result.gone) {
          console.log('[web-push] подписка устарела, удаляю')
          continue
        }
        if (!result.ok) console.error(`[web-push] push-service ответил ${result.status}`)
      } catch (error) {
        console.error('[web-push] отправка не удалась:', String(error?.message ?? error))
      }
      alive.push(subscription)
    }
    if (alive.length !== subscriptions.length) {
      subscriptions = alive
      save()
    }
  }

  const reject = (req) => {
    const connection = ctx.get('connection')
    if (connection === undefined || typeof connection.requestRejection !== 'function') return undefined
    return connection.requestRejection(req)
  }

  const routes = [
    {
      path: '/sw.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'cache-control': 'no-cache',
          'content-type': 'application/javascript; charset=utf-8',
          'service-worker-allowed': '/',
        })
        res.end(SW_SOURCE)
      },
    },
    {
      path: '/push-boot.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'cache-control': 'no-cache',
          'content-type': 'application/javascript; charset=utf-8',
        })
        res.end(BOOT_SOURCE)
      },
    },
    {
      path: '/push/vapid',
      handler: (req, res) => {
        sendJson(res, 200, { key: keys.publicKey })
      },
    },
    {
      path: '/push/subscribe',
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method' })
          return
        }
        const rejection = reject(req)
        if (rejection !== undefined) {
          sendJson(res, rejection, { ok: false, error: 'auth' })
          return
        }
        let body
        try {
          body = await readBody(req)
        } catch {
          sendJson(res, 400, { ok: false, error: 'body' })
          return
        }
        const subscription = body?.subscription
        if (
          typeof subscription?.endpoint !== 'string' ||
          typeof subscription?.keys?.p256dh !== 'string' ||
          typeof subscription?.keys?.auth !== 'string'
        ) {
          sendJson(res, 400, { ok: false, error: 'subscription' })
          return
        }
        const existing = subscriptions.find((item) => item.endpoint === subscription.endpoint)
        const isNew = existing === undefined
        if (isNew) {
          if (subscriptions.length >= MAX_SUBSCRIPTIONS) subscriptions.shift()
          subscriptions.push({ endpoint: subscription.endpoint, keys: subscription.keys, addedAt: new Date().toISOString() })
          save()
          console.log('[web-push] новая подписка сохранена')
        }
        sendJson(res, 200, { ok: true })
        if (isNew && welcome) {
          void notifyAll({
            title: 'DSH: уведомления включены',
            body: 'Приложение будет присылать пуш, когда агенту нужно подтверждение.',
            url: clickUrl,
            tag: 'dsh-welcome',
          })
        }
      },
    },
  ]

  for (const route of routes) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: route.path, handler: route.handler }), `web-push: ${route.path}`)
  }

  // Загрузчик регистрирует service worker и показывает кнопку включения уведомлений.
  ctx.effect(
    () =>
      ctx.webServer.tapIndex((html) => {
        if (html.includes('/push-boot.js')) return html
        return html.replace('</head>', '<script src="/push-boot.js" defer></script></head>')
      }),
    'web-push: boot injection',
  )

  ctx.on(
    'approval/request',
    async (req, next) => {
      try {
        const tool = typeof req?.toolName === 'string' && req.toolName !== '' ? req.toolName : 'инструмент'
        const reason = typeof req?.reason === 'string' && req.reason !== '' ? req.reason : 'нужно подтверждение'
        void notifyAll({
          title: 'DSH: нужно подтверждение',
          body: `${tool}: ${reason}`,
          url: clickUrl,
          tag: 'dsh-approval',
        })
      } catch (error) {
        console.error('[web-push] не удалось отправить уведомление:', String(error?.message ?? error))
      }
      return next()
    },
    'web-push: approval push',
  )
}
