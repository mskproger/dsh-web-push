/* Загрузчик Web Push: регистрирует service worker и показывает кнопку включения уведомлений. */
;(() => {
  if (typeof window === 'undefined') return
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return

  const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true

  const toBytes = (base64url) => {
    const normalized = String(base64url).replace(/-/g, '+').replace(/_/g, '/')
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  }

  const sync = (subscription) =>
    fetch('/push/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    }).catch(() => undefined)

  const start = async () => {
    let registration
    try {
      registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    } catch (error) {
      console.warn('[push] service worker не зарегистрирован', error)
      return
    }

    const existing = await registration.pushManager.getSubscription().catch(() => null)
    if (existing) {
      await sync(existing)
      return
    }

    // Кнопку показываем только в веб-приложении с домашнего экрана: в Safari-вкладке
    // iOS не даёт разрешение на push.
    if (!standalone || Notification.permission === 'denied') return

    const config = await fetch('/push/vapid').then((response) => response.json()).catch(() => null)
    if (!config || typeof config.key !== 'string' || config.key === '') return

    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = '🔔 Включить уведомления'
    Object.assign(button.style, {
      position: 'fixed',
      right: '16px',
      bottom: '84px',
      zIndex: '2147483000',
      padding: '10px 14px',
      borderRadius: '999px',
      border: '1px solid rgba(255,255,255,.18)',
      background: '#0f172a',
      color: '#e2e8f0',
      fontSize: '14px',
      fontFamily: 'inherit',
      cursor: 'pointer',
      boxShadow: '0 8px 24px rgba(0,0,0,.35)',
    })

    button.addEventListener('click', async () => {
      button.disabled = true
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') {
        button.disabled = false
        return
      }
      try {
        const subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: toBytes(config.key),
        })
        await sync(subscription)
        button.remove()
      } catch (error) {
        button.disabled = false
        console.warn('[push] подписка не удалась', error)
      }
    })

    document.body.appendChild(button)
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else void start()
})()
