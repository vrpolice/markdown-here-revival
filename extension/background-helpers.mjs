export function normalizeBoolean(value) {
  if (value === "true") {
    return true
  }
  if (value === "false") {
    return false
  }
  return Boolean(value)
}

export async function getRenderedContentWhenReady({
  requestRender,
  getRenderedContent,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 5,
  retryDelay = 250,
}) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      // The preview iframe is injected asynchronously for newly opened compose
      // windows. Request a fresh render before reading it so a quick Send does
      // not capture the initial, empty preview document.
      await requestRender()
      const body = await getRenderedContent()
      if (body) {
        return body
      }
      lastError = new Error("Rendered Markdown content was empty")
    } catch (error) {
      lastError = error
    }
    if (attempt + 1 < attempts) {
      await wait(retryDelay)
    }
  }
  throw lastError || new Error("Unable to retrieve rendered Markdown content")
}

export async function prepareBeforeSend({
  details,
  loadOptions,
  markdownEnabled,
  forgotToRenderCheckEnabled,
  checkForMarkdown,
  confirmUnrenderedSend,
  getRenderedContent,
  disableMutationListener,
  applyRenderedContent,
  reportRenderFailure,
}) {
  if (details.isPlainText) {
    return {}
  }

  try {
    const options = loadOptions ? await loadOptions() : {}
    const isMarkdownEnabled = normalizeBoolean(
      options.markdownEnabled ?? markdownEnabled,
    )
    const shouldCheckForMarkdown = normalizeBoolean(
      options.forgotToRenderCheckEnabled ?? forgotToRenderCheckEnabled,
    )
    if (!isMarkdownEnabled) {
      if (!shouldCheckForMarkdown) {
        return {}
      }
      const looksLikeMarkdown = await checkForMarkdown()
      if (!looksLikeMarkdown) {
        return {}
      }
      const shouldSend = await confirmUnrenderedSend()
      return shouldSend ? {} : { cancel: true }
    }

    const body = await getRenderedContent()
    if (!body) {
      throw new Error("Rendered Markdown content was empty")
    }
    if (disableMutationListener) {
      try {
        await disableMutationListener()
      } catch {
        // The message body is already captured, so observer cleanup is non-critical.
      }
    }
    if (applyRenderedContent) {
      await applyRenderedContent(body)
      return { cancel: false }
    }
    return {
      cancel: false,
      details: { body },
    }
  } catch (error) {
    if (reportRenderFailure) {
      try {
        await reportRenderFailure(error)
      } catch {
        // Failure reporting must never turn a cancelled send into an uncaught error.
      }
    }
    return { cancel: true }
  }
}

export async function sendModeToComposeWindows(windows, action, sendMessage) {
  for (const win of windows) {
    await sendMessage({
      action,
      windowId: win.id,
    })
  }
}

export function getComposeTabId(win) {
  const tabs = win?.tabs
  const compose = tabs?.find((tab) => tab.type === "messageCompose")
  const tab = compose ?? (tabs?.length === 1 && !tabs[0].type ? tabs[0] : null)
  return Number.isInteger(tab?.id) ? tab.id : undefined
}

export function withTimeout(promise, ms, label) {
  let timerId
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timerId = setTimeout(
        () => reject(new Error(`Timeout: ${label} (${ms}ms)`)),
        ms,
      )
    }),
  ]).finally(() => clearTimeout(timerId))
}

export async function showNotification(
  bar,
  properties,
  { createMs = 5000, responseMs = 120000 } = {},
) {
  let creation
  try {
    creation = Promise.resolve(bar.create(properties))
    const notificationId = await withTimeout(creation, createMs, "notification")
    if (!Number.isInteger(notificationId) || notificationId < 1) {
      throw new Error("Invalid notification ID")
    }
    return await waitForNotificationResponse({
      windowId: properties.windowId,
      notificationId,
      onButtonClicked: bar.onButtonClicked,
      onClosed: bar.onClosed,
      onDismissed: bar.onDismissed,
      responseMs,
    })
  } catch (error) {
    console.error("Markdown Here Revival: notification cancelled", error)
    // Creation may finish after the deadline. Never wait for UI cleanup to send.
    creation
      ?.then(
        (id) => {
          if (Number.isInteger(id) && id > 0) return bar.clear(id)
        },
        () => undefined,
      )
      .catch((error) => console.error("Notification cleanup failed", error))
    return "cancel"
  }
}

export function waitForNotificationResponse({
  windowId,
  notificationId,
  onButtonClicked,
  onClosed,
  onDismissed,
  responseMs = 120000,
}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer

    const cleanup = () => {
      clearTimeout(timer)
      onButtonClicked?.removeListener(onButtonClickedListener)
      onClosed?.removeListener(onClosedListener)
      onDismissed?.removeListener(onDismissedListener)
    }

    const finish = (response) => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(response)
    }

    const matches = (eventWindowId, eventNotificationId) =>
      eventWindowId === windowId && eventNotificationId === notificationId

    const onButtonClickedListener = (
      eventWindowId,
      eventNotificationId,
      buttonId,
    ) => {
      if (matches(eventWindowId, eventNotificationId)) {
        finish(buttonId === "btn-ok" ? "ok" : "cancel")
      }
    }
    const onClosedListener = (eventWindowId, eventNotificationId) => {
      if (matches(eventWindowId, eventNotificationId)) {
        finish("cancel")
      }
    }
    const onDismissedListener = (eventWindowId, eventNotificationId) => {
      if (matches(eventWindowId, eventNotificationId)) {
        finish("cancel")
      }
    }

    try {
      onButtonClicked.addListener(onButtonClickedListener)
      onClosed.addListener(onClosedListener)
      onDismissed.addListener(onDismissedListener)
      timer = setTimeout(() => {
        cleanup()
        reject(new Error("Notification response timed out"))
      }, responseMs)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}
