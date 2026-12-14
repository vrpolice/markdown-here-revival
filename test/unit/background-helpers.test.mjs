import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"
import vm from "node:vm"

import {
  normalizeBoolean,
  prepareBeforeSend,
  getRenderedContentWhenReady,
  getComposeTabId,
  sendModeToComposeWindows,
  showNotification,
  waitForNotificationResponse,
} from "../../extension/background-helpers.mjs"

test("compose lookup skips missing and unrelated tabs", () => {
  assert.equal(getComposeTabId({}), undefined)
  assert.equal(getComposeTabId({ tabs: [{ id: 1, type: "mail" }] }), undefined)
  assert.equal(
    getComposeTabId({
      tabs: [
        { id: 1, type: "mail" },
        { id: 2, type: "messageCompose" },
      ],
    }),
    2,
  )
})

test("normalizeBoolean accepts stored booleans and legacy string booleans", () => {
  assert.equal(normalizeBoolean(true), true)
  assert.equal(normalizeBoolean(false), false)
  assert.equal(normalizeBoolean("true"), true)
  assert.equal(normalizeBoolean("false"), false)
})

test("sending through the editor applies HTML after stopping preview updates without rebuilding the document", async () => {
  const calls = []
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => "<p>Rendered</p>",
    disableMutationListener: async () => calls.push("stop"),
    applyRenderedContent: async (body) => calls.push(body),
  })
  assert.deepEqual(calls, ["stop", "<p>Rendered</p>"])
  assert.deepEqual(result, { cancel: false })
})

test("sending is cancelled if inserting rendered content into the editor fails", async () => {
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => "<p>Rendered</p>",
    applyRenderedContent: async () => {
      throw new Error("Editor unavailable")
    },
  })
  assert.deepEqual(result, { cancel: true })
})

test("getRenderedContentWhenReady refreshes and retries an initializing preview", async () => {
  let renderRequests = 0
  let reads = 0
  const body = await getRenderedContentWhenReady({
    requestRender: async () => {
      renderRequests += 1
    },
    getRenderedContent: async () => {
      reads += 1
      return reads === 1 ? "" : "<p>Rendered</p>"
    },
    wait: async () => {},
  })

  assert.equal(body, "<p>Rendered</p>")
  assert.equal(renderRequests, 2)
})

test("getRenderedContentWhenReady reports the last initialization error", async () => {
  await assert.rejects(
    getRenderedContentWhenReady({
      requestRender: async () => {
        throw new Error("preview frame unavailable")
      },
      getRenderedContent: async () => "<p>unused</p>",
      wait: async () => {},
      attempts: 2,
    }),
    /preview frame unavailable/,
  )
})

test("prepareBeforeSend leaves plain text messages unchanged", async () => {
  const result = await prepareBeforeSend({
    details: { isPlainText: true },
  })

  assert.deepEqual(result, {})
})

test("prepareBeforeSend cancels when loading options fails", async () => {
  let reportedError
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    loadOptions: async () => {
      throw new Error("storage unavailable")
    },
    reportRenderFailure: async (error) => {
      reportedError = error
    },
  })

  assert.deepEqual(result, { cancel: true })
  assert.match(reportedError.message, /storage unavailable/)
})

test("prepareBeforeSend leaves disabled markdown unchanged when warning is disabled", async () => {
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: false,
    forgotToRenderCheckEnabled: false,
  })

  assert.deepEqual(result, {})
})

test("prepareBeforeSend cancels when the unrendered-markdown check fails", async () => {
  let reportedError
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: false,
    forgotToRenderCheckEnabled: true,
    checkForMarkdown: async () => {
      throw new Error("compose script unavailable")
    },
    reportRenderFailure: async (error) => {
      reportedError = error
    },
  })

  assert.deepEqual(result, { cancel: true })
  assert.match(reportedError.message, /unavailable/)
})

test("prepareBeforeSend prompts for detected unrendered Markdown", async () => {
  let prompted = false
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: false,
    forgotToRenderCheckEnabled: true,
    checkForMarkdown: async () => true,
    confirmUnrenderedSend: async () => {
      prompted = true
      return false
    },
  })

  assert.equal(prompted, true)
  assert.deepEqual(result, { cancel: true })
})

test("prepareBeforeSend cancels when rendered content is empty", async () => {
  let reportedError
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => "",
    reportRenderFailure: async (error) => {
      reportedError = error
    },
  })

  assert.deepEqual(result, { cancel: true })
  assert.match(reportedError.message, /empty/i)
})

test("prepareBeforeSend cancels when rendering throws", async () => {
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => {
      throw new Error("preview timed out")
    },
    reportRenderFailure: async () => {},
  })

  assert.deepEqual(result, { cancel: true })
})

test("prepareBeforeSend still cancels when reporting the render failure throws", async () => {
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => {
      throw new Error("preview timed out")
    },
    reportRenderFailure: async () => {
      throw new Error("notification unavailable")
    },
  })

  assert.deepEqual(result, { cancel: true })
})

test("prepareBeforeSend returns rendered body and disables mutations", async () => {
  let disabled = false
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: true,
    getRenderedContent: async () => "<p>Rendered</p>",
    disableMutationListener: async () => {
      disabled = true
    },
  })

  assert.equal(disabled, true)
  assert.deepEqual(result, {
    cancel: false,
    details: { body: "<p>Rendered</p>" },
  })
})

test("sendModeToComposeWindows sends numeric window IDs", async () => {
  const messages = []
  await sendModeToComposeWindows(
    [{ id: 41, tabs: [{ id: 101 }] }],
    "cp.set-modern-mode",
    async (message) => messages.push(message),
  )

  assert.deepEqual(messages, [{ action: "cp.set-modern-mode", windowId: 41 }])
})

function createEvent() {
  const listeners = new Set()
  return {
    addListener(listener) {
      listeners.add(listener)
    },
    removeListener(listener) {
      listeners.delete(listener)
    },
    emit(...args) {
      for (const listener of [...listeners]) {
        listener(...args)
      }
    },
    listenerCount() {
      return listeners.size
    },
  }
}

test("waitForNotificationResponse ignores events for other notifications and cleans up", async () => {
  const onButtonClicked = createEvent()
  const onClosed = createEvent()
  const onDismissed = createEvent()
  const responsePromise = waitForNotificationResponse({
    windowId: 7,
    notificationId: 12,
    onButtonClicked,
    onClosed,
    onDismissed,
  })

  onButtonClicked.emit(7, 11, "btn-ok")
  onButtonClicked.emit(8, 12, "btn-ok")
  onButtonClicked.emit(7, 12, "btn-ok")

  assert.equal(await responsePromise, "ok")
  assert.equal(onButtonClicked.listenerCount(), 0)
  assert.equal(onClosed.listenerCount(), 0)
  assert.equal(onDismissed.listenerCount(), 0)
})

function notificationBar() {
  const cleared = []
  return {
    cleared,
    create: async () => 12,
    clear: (id) => cleared.push(id),
    onButtonClicked: createEvent(),
    onClosed: createEvent(),
    onDismissed: createEvent(),
  }
}

test("missing notification element cancels the send and releases the experiment entry", async () => {
  const source = await readFile(
    new URL(
      "../../extension/experiments/notificationbar/implementation.js",
      import.meta.url,
    ),
    "utf8",
  )
  const Bar = vm.runInNewContext(source + "\nnotificationbar", {
    ExtensionCommon: {
      ExtensionAPI: class {},
      EventEmitter: class {},
      EventManager: class {
        api() {
          return createEvent()
        }
      },
    },
    ExtensionUtils: { ExtensionError: Error },
    Services: { obs: { addObserver() {} } },
  })
  const experiment = new Bar()
  const box = { appendNotification: async () => null }
  const { notificationbar } = experiment.getAPI({})
  // Exercise the real append path with a compose window.
  experiment.extension = {
    windowManager: {
      get: () => ({ window: { gNotification: { notificationbox: box } } }),
    },
  }
  const properties = { windowId: 7, buttons: [], placement: "bottom" }
  await assert.rejects(notificationbar.create(properties), /not displayed/)
  const result = await prepareBeforeSend({
    details: { isPlainText: false },
    markdownEnabled: false,
    forgotToRenderCheckEnabled: true,
    checkForMarkdown: async () => true,
    confirmUnrenderedSend: async () =>
      (await showNotification(notificationbar, properties)) === "ok",
  })
  assert.deepEqual(result, { cancel: true })
  assert.equal(experiment.notificationsMap.size, 0)
})

test("only explicit confirmation allows sending; dismissal cancels", async () => {
  const bar = notificationBar()
  for (const [event, expected] of [
    [bar.onButtonClicked, "ok"],
    [bar.onDismissed, "cancel"],
  ]) {
    const result = showNotification(bar, { windowId: 7 }, { responseMs: 1000 })
    await new Promise((resolve) => setImmediate(resolve))
    event.emit(7, 12, "btn-ok")
    assert.equal(await result, expected)
    assert.equal(event.listenerCount(), 0)
  }
  assert.deepEqual(bar.cleared, [])
})

test("late notification creation is cleared without waiting for it", async () => {
  const bar = notificationBar()
  let complete
  bar.create = () =>
    new Promise((resolve) => {
      complete = resolve
    })
  assert.equal(
    await showNotification(bar, { windowId: 7 }, { createMs: 1 }),
    "cancel",
  )
  complete(12)
  await Promise.resolve()
  assert.deepEqual(bar.cleared, [12])
  assert.equal(bar.onButtonClicked.listenerCount(), 0)
})

test("expired prompt cannot confirm a later send", async () => {
  const bar = notificationBar()
  assert.equal(
    await showNotification(bar, { windowId: 7 }, { responseMs: 1 }),
    "cancel",
  )
  assert.deepEqual(bar.cleared, [12])
  for (const event of [bar.onButtonClicked, bar.onClosed, bar.onDismissed]) {
    assert.equal(event.listenerCount(), 0)
  }
  bar.create = async () => 13
  const next = showNotification(bar, { windowId: 7 })
  await new Promise((resolve) => setImmediate(resolve))
  bar.onButtonClicked.emit(7, 12, "btn-ok")
  bar.onClosed.emit(7, 13)
  assert.equal(await next, "cancel")
  assert.deepEqual(bar.cleared, [12])
})
