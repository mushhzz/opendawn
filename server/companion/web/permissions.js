const $ = (id) => document.getElementById(id)
const text = (id, value) => {
  $(id).textContent = value
}
const alertNames = {
  briefs: 'Briefs and check-ins',
  tasks: 'Task updates',
  reviews: 'Authorized email reviews',
}
const workerURL = new URL('/notify.js', location.origin).href

function supported() {
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    typeof Notification.requestPermission === 'function'
  )
}
function ours(registration) {
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing
  return worker?.scriptURL === workerURL
}

async function clearSubscription() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/')
    if (!ours(registration)) return
    const existing = await registration.pushManager.getSubscription()
    if (existing) await existing.unsubscribe()
    if (registration.getNotifications)
      for (const alert of await registration.getNotifications({ tag: 'opendawn-update' })) alert.close()
    await registration.unregister()
  } catch {
    // The server-side permission is authoritative even with OS access blocked.
  }
}

function decode(value) {
  const raw = atob(
    value
      .replaceAll('-', '+')
      .replaceAll('_', '/')
      .padEnd(Math.ceil(value.length / 4) * 4, '='),
  )
  return Uint8Array.from(raw, (char) => char.charCodeAt(0))
}

async function register() {
  const previous = await navigator.serviceWorker.getRegistration('/')
  if (previous && !ours(previous)) throw new Error('Use a dedicated phone address.')
  await navigator.serviceWorker.register('/notify.js', { scope: '/', updateViaCache: 'none' })
  let timer
  try {
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Service worker unavailable.')), 15000)
      }),
    ])
    if (!ours(registration)) throw new Error('Check the phone address.')
    return registration
  } finally {
    clearTimeout(timer)
  }
}

export function phonePermissions({ call, refresh, getFeed, getDevice, b64, clock }) {
  let enrolling = false
  let lastDevice
  let lastPermission
  let lastState
  let activeReview
  let reviewing
  let expires
  let decision
  let committing = false

  function updateNotifications(feed, transient) {
    const grant = feed.device.notifications
    const waiting = grant?.state === 'waiting'
    const blocked = supported() && Notification.permission === 'denied'
    if (feed.device.id !== lastDevice || grant?.id !== lastPermission || grant?.state !== lastState) {
      text('alerts-error', '')
      // The desktop may have revoked delivery while this app was closed.
      // Only remove our own worker on the dedicated companion origin.
      if (!transient && !enrolling && (!grant || grant.state === 'expired')) void clearSubscription()
      lastDevice = feed.device.id
      lastPermission = grant?.id
      lastState = grant?.state
    }
    $('alerts-on').hidden = !waiting || !supported() || transient || blocked || !feed.applicationServerKey
    $('alerts-off').hidden = !grant
    if (!grant) {
      text('alerts-state', 'Off. Allow notifications for this device in Computers on your computer.')
      text('alerts-scope', '')
      text('alerts-note', '')
      return
    }
    const channels = feed.channels.filter((c) => grant.channels.includes(c.id)).map((c) => c.title)
    text(
      'alerts-scope',
      grant.alerts.map((a) => alertNames[a]).join(' · ') + ' — ' + (channels.join(', ') || 'No active channels'),
    )
    text(
      'alerts-state',
      {
        waiting: 'Waiting for your permission.',
        active: 'On. Quiet hours apply.',
        retrying: 'Delivery interrupted. Your computer will retry recent updates.',
        expired: 'Subscription unavailable. Turn it off and set it up again on your computer.',
      }[grant.state],
    )
    text(
      'alerts-note',
      transient
        ? 'Pair in a browser that can save this device.'
        : !supported()
          ? 'Use a browser with Web Push. On iPhone, add OpenDawn to your Home Screen and open it there.'
          : blocked
            ? 'Notifications are blocked in your browser or device settings.'
            : 'Your browser’s push service sees subscription and delivery details, including timing. Alerts show a generic update, even on the lock screen. No workspace text is sent.',
    )
    if (
      !waiting &&
      grant.state !== 'expired' &&
      supported() &&
      Notification.permission !== 'granted' &&
      !enrolling
    )
      void unsubscribe(grant)
  }

  async function unsubscribe(grant) {
    if (!grant || enrolling) return
    const owner = getDevice()
    enrolling = true
    $('alerts-off').disabled = true
    try {
      await call({ type: 'unsubscribe', permission: grant.id })
      if (getDevice() !== owner) return
      await clearSubscription()
      await refresh()
    } catch {
      if (getDevice() === owner)
        text('alerts-error', 'Could not confirm removal. Turn off notifications on your computer.')
    } finally {
      enrolling = false
      $('alerts-off').disabled = false
    }
  }

  $('alerts-off').addEventListener('click', () => unsubscribe(getFeed()?.device.notifications))
  $('alerts-on').addEventListener('click', async () => {
    const owner = getDevice()
    const grant = getFeed()?.device.notifications
    const serverKey = getFeed()?.applicationServerKey
    if (!owner || !serverKey || !grant || grant.state !== 'waiting' || enrolling || !supported()) return
    const current = () => getDevice() === owner && getFeed()?.device.notifications?.id === grant.id
    enrolling = true
    $('alerts-on').disabled = $('alerts-off').disabled = true
    text('alerts-error', '')
    try {
      // Only this explicit tap can request permission, install the worker
      // or create a subscription with the browser's external push service.
      const permission = await Notification.requestPermission()
      if (!current()) return
      if (permission !== 'granted') {
        text('alerts-error', 'Permission was not granted. Check notification settings on this phone.')
        return
      }
      const registration = await register()
      if (!current()) return
      let subscription = await registration.pushManager.getSubscription()
      if (subscription && b64(subscription.options?.applicationServerKey) !== serverKey) {
        await subscription.unsubscribe()
        subscription = undefined
      }
      if (!current()) return
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decode(serverKey),
      })
      if (!current()) {
        await subscription.unsubscribe()
        return
      }
      const keys = { p256dh: b64(subscription.getKey('p256dh')), auth: b64(subscription.getKey('auth')) }
      await call({
        type: 'subscribe',
        permission: grant.id,
        confirm: true,
        subscription: { endpoint: subscription.endpoint, keys },
      })
      await refresh()
    } catch (error) {
      if (current()) {
        text(
          'alerts-error',
          error.status
            ? error.message
            : 'Could not enable notifications. Check your connection and browser settings.',
        )
        await refresh()
        // Another tab may already have completed enrollment with the same
        // browser subscription. Never tear down an active grant on a 409.
        if (
          error.status &&
          getDevice() === owner &&
          getFeed() &&
          (!getFeed().device.notifications || (current() && getFeed().device.notifications.state === 'waiting'))
        )
          await clearSubscription()
      }
    } finally {
      enrolling = false
      $('alerts-on').disabled = $('alerts-off').disabled = false
    }
  })

  function clearMail() {
    clearTimeout(expires)
    activeReview = reviewing = decision = undefined
    $('mail-draft').hidden = true
    $('mail-options').hidden = false
    $('mail-confirm').hidden = true
    for (const id of [
      'mail-status',
      'mail-from',
      'mail-to',
      'mail-cc',
      'mail-subject',
      'mail-body',
      'mail-question',
      'mail-commit',
    ])
      text(id, '')
  }

  function closeMail() {
    clearMail()
    $('mail').close()
  }
  $('mail').addEventListener('close', () => {
    if (!$('mail').open) clearMail()
  })
  $('review-mail').addEventListener('click', async () => {
    const grant = getFeed()?.mail
    if (!grant || committing) return
    clearMail()
    const operation = { key: grant.key }
    reviewing = operation
    text('mail-status', 'Checking this draft with your computer…')
    $('mail').showModal()
    try {
      const result = await call({ type: 'reviewMail', key: grant.key })
      if (reviewing !== operation || !$('mail').open || document.hidden || getFeed()?.mail?.key !== grant.key)
        return
      const { mail, ticket } = result
      activeReview = { key: grant.key, ticket }
      text('mail-status', 'Decide by ' + clock(result.expires) + ' · ' + getFeed().timezone)
      text('mail-from', mail.from)
      text('mail-to', mail.to.join(', '))
      text('mail-cc', mail.cc.join(', ') || 'None')
      text('mail-subject', mail.subject)
      text('mail-body', mail.body)
      $('mail-draft').hidden = false
      $('mail').scrollTop = 0
      expires = setTimeout(
        () => {
          clearMail()
          text('mail-status', 'This review expired. Close and reopen the draft to check it again.')
        },
        Math.max(0, result.expires - Date.now()),
      )
    } catch {
      if (reviewing !== operation) return
      clearMail()
      text('mail-status', 'This draft is unavailable. Check on your computer.')
      void refresh()
    }
  })

  function confirm(action) {
    if (!activeReview) return
    decision = action
    $('mail-options').hidden = Boolean(action)
    $('mail-confirm').hidden = !action
    if (!action) return $('mail-send').focus()
    text(
      'mail-question',
      action === 'approve'
        ? 'Send this exact email to everyone listed above now? Sending cannot be undone.'
        : 'Decline this draft on your computer? No email will be sent.',
    )
    text('mail-commit', action === 'approve' ? 'Confirm and send' : 'Confirm decline')
    $('mail-back').focus()
  }
  $('mail-send').addEventListener('click', () => confirm('approve'))
  $('mail-decline').addEventListener('click', () => confirm('decline'))
  $('mail-back').addEventListener('click', () => confirm(undefined))
  $('mail-commit').addEventListener('click', async () => {
    if (committing || !decision || !activeReview || getFeed()?.mail?.key !== activeReview.key) return
    const request = { type: 'decideMail', ...activeReview, decision, confirm: true }
    const owner = getDevice()
    committing = true
    closeMail()
    $('review-mail').hidden = true
    text('action-status', 'Confirming with your computer…')
    text('problem', '')
    let outcome
    try {
      const result = await call(request)
      outcome = result.state
    } catch {
      /* A missing receipt never authorizes a retry. */
    } finally {
      committing = false
    }
    if (owner !== getDevice() || !getFeed()) return
    text(
      'action-status',
      outcome === 'approved'
        ? 'Gmail accepted the email for sending.'
        : outcome === 'declined'
          ? 'Draft declined.'
          : '',
    )
    if (!['approved', 'declined'].includes(outcome))
      text('problem', 'Decision unconfirmed. Check on your computer before trying again.')
    await refresh()
  })

  return {
    update(feed, transient) {
      updateNotifications(feed, transient)
      if (reviewing && reviewing.key !== feed.mail?.key) closeMail()
      $('review-mail').hidden = !feed.mail || committing
      const channel = feed.channels.find((c) => c.id === feed.mail?.channel)
      text('review-mail', feed.mail ? 'Review email · ' + (channel?.title ?? 'Gmail') : '')
    },
    conceal() {
      closeMail()
      $('review-mail').hidden = true
      for (const id of ['review-mail', 'alerts-state', 'alerts-scope', 'alerts-note', 'alerts-error']) text(id, '')
    },
    forget: clearSubscription,
  }
}
