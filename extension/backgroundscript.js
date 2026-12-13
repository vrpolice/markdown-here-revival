/*
 * Copyright JFX 2021-2023
 * Copyright Adam Pritchard 2013-2016
 * MIT License
 */

/*
 * Mail Extension background script.
 */
import { getMessage, toInt } from "./async_utils.mjs"
import {
  normalizeBoolean,
  prepareBeforeSend,
  getRenderedContentWhenReady,
  sendModeToComposeWindows,
  waitForNotificationResponse,
} from "./background-helpers.mjs"
import {
  restoreRawMarkdownImages,
  restoreUnmarkedInlineImages,
} from "./raw-markdown-images.mjs"
import { createInlineImageResolver } from "./message-inline-images.mjs"
import OptionsStore from "./options/options-storage.js"
import { getShortcutStruct } from "./options/shortcuts.js"

const ICON_INACTIVE = "images/md_bw.svg"
const ICON_RENDERED = "images/md_fucsia.svg"

messenger.runtime.onInstalled.addListener(async (details) => {
  console.log(`onInstalled running... ${details.reason}`)
  const APP_NAME = getMessage("app_name")
  function updateCallback(winId, url) {
    const message = getMessage("upgrade_notification_text", APP_NAME)
    openNotification(
      winId,
      message,
      messenger.notificationbar.PRIORITY_INFO_MEDIUM,
      [getMessage("update_notes_button"), getMessage("cancel_button")],
    ).then((rv) => {
      if (rv === "ok") {
        messenger.tabs.create({
          url: url.href,
          windowId: winId,
        })
      }
    })
  }

  function installCallback(winId, url) {
    messenger.tabs.create({
      url: url.href,
      windowId: winId,
    })
  }

  const allWindows = await messenger.windows.getAll({ windowTypes: ["normal"] })
  let win
  if (allWindows.length >= 1) {
    win = allWindows[0]
  } else {
    win = await messenger.windows.getCurrent()
  }
  const winId = win.id
  let onboardUrl = new URL(messenger.runtime.getURL("/options/options.html"))

  switch (details.reason) {
    case "install":
      onboardUrl.hash = "#docs"
      installCallback(winId, onboardUrl)
      break
    case "update":
      onboardUrl.searchParams.set("previousVersion", details.previousVersion)
      onboardUrl.hash = "#about"
      updateCallback(winId, onboardUrl)
      break
  }
  await doStartup()
})

// Handle rendering requests from the content script.
// See the comment in markdown-render.js for why we do this.
messenger.runtime.onMessage.addListener(
  function (request, sender, responseCallback) {
    if (!request || typeof request.action !== "string") {
      return false
    }
    const targetTabId = Number.isInteger(request.tabId)
      ? request.tabId
      : sender.tab?.id
    // The content script can load in a not-real tab (like the search box), which
    // has an invalid `sender.tab` value. We should just ignore these pages,
    // unless a CustomUI frame explicitly passes a valid `request.tabId`.
    if (typeof targetTabId === "undefined" || targetTabId < 0) {
      return false
    }
    // Ignore messages for compose-preview pane
    if (request.action.startsWith("cp.")) {
      return false
    } else if (request.action === "get-options") {
      OptionsStore.getAll().then((prefs) => {
        responseCallback(prefs)
      })
      return true
    } else if (request.action === "get-option") {
      return getOptionValue(request.key)
    } else if (request.action === "fetch-emojis") {
      return fetchEmojis()
    } else if (request.action === "set-composeaction-purple") {
      return messenger.composeAction.setIcon({
        path: {
          16: "images/md_fucsia.svg",
          19: "images/md_fucsia.svg",
          32: "images/md_fucsia.svg",
          38: "images/md_fucsia.svg",
          64: "images/md_fucsia.svg",
        },
        tabId: targetTabId,
      })
    } else if (request.action === "set-composeaction-bw") {
      return messenger.composeAction.setIcon({
        path: {
          16: "images/md_bw.svg",
          19: "images/md_bw.svg",
          32: "images/md_bw.svg",
          38: "images/md_bw.svg",
          64: "images/md_bw.svg",
        },
        tabId: targetTabId,
      })
    } else if (request.action === "open-tab") {
      messenger.tabs.create({
        url: request.url,
      })
      return false
    } else if (request.action === "test-request") {
      responseCallback("test-request-good")
      return false
    } else if (request.action === "test-bg-request") {
      if (request.argument) {
        return Promise.resolve([
          "test-bg-request",
          "test-bg-request-ok",
          request.argument,
        ])
      }
      return Promise.resolve(["test-bg-request", "test-bg-request-ok"])
    } else if (request.action === "update-hotkey") {
      return updateHotKey(null, request.hotkey_value)
    } else if (request.action === "compose-window") {
      return messenger.tabs.get(sender.tab.id).then((tab) => ({
        windowId: tab.windowId,
      }))
    } else if (request.action === "compose-data") {
      return getComposeData(sender.tab)
    } else if (request.action === "mdhr-mode-set") {
      if (request.mode && request.mode === "classic") {
        return setClassicMode(request.hidden)
      } else if (request.mode && request.mode === "modern") {
        return setModernMode(request.hidden)
      }
    } else if (request.action === "mdhr-preview-default-set") {
      return setModernPreviewDefault(request.enabled)
    } else {
      console.log("unmatched request action", request.action)
      throw "unmatched request action: " + request.action
    }
  },
)

async function getOptionValue(key) {
  const valueObj = await OptionsStore.get(key)
  return valueObj[key]
}

async function fetchEmojis() {
  const url = messenger.runtime.getURL("./data/emoji_codes.json")
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Error fetching Emojis: ${response.status}`)
  }
  const emojis = Object.entries(await response.json())
  return emojis
}

// Add the composeAction (the button in the format toolbar) listener.
messenger.composeAction.onClicked.addListener((tab) => {
  return composeAction(tab.windowId)
})

// Menu creation must never abort background startup: composeScripts and
// onBeforeSend registration below are load-bearing, menus are not.
async function safeCreateMenu(properties, fallbackId) {
  try {
    return await messenger.menus.create(properties)
  } catch (error) {
    console.error(
      "Markdown Here Revival: could not create menu",
      properties.id,
      error,
    )
    return fallbackId
  }
}

async function safeMenusUpdate(menuId, properties) {
  try {
    await messenger.menus.update(menuId, properties)
  } catch (error) {
    console.error("Markdown Here Revival: could not update menu", menuId, error)
  }
}

// Add a context menu to the composeAction button
const menu_reset_id = await safeCreateMenu(
  {
    id: "mdhr-reset-preview",
    title: getMessage("reset_preview"),
    contexts: ["compose_action"],
  },
  "mdhr-reset-preview",
)
messenger.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === menu_reset_id) {
    await resetModernMode()
  }
})

// Add context menu to message list allowing editing of markdown of a previously sent message
const menu_edit_markdown_id = await safeCreateMenu(
  {
    id: "mdhr-message-edit-as-new",
    title: getMessage("edit_as_new_markdown_message"),
    contexts: ["message_list"],
  },
  "mdhr-message-edit-as-new",
)

function base64ToStr(base64) {
  const binString = atob(base64)
  const arr = Uint8Array.from(binString, (m) => m.codePointAt(0))
  return new TextDecoder().decode(arr)
}

function fileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener("load", () => resolve(reader.result), {
      once: true,
    })
    reader.addEventListener("error", () => reject(reader.error), { once: true })
    reader.readAsDataURL(file)
  })
}

async function loadOldMarkdown(bodyHTML, resolveImageSource) {
  async function resolveImage(source, context) {
    try {
      return await resolveImageSource(source, context)
    } catch (error) {
      console.error("Could not restore an inline Markdown image", error)
      return source
    }
  }
  const mailDocument = new DOMParser().parseFromString(bodyHTML, "text/html")
  const rawMDHR = [
    ...mailDocument.body.querySelectorAll('.mdhr-raw[title^="MDH:"]'),
  ].filter(
    (holder) =>
      !holder.closest("blockquote, .moz-forward-container, .moz-signature"),
  )
  if (rawMDHR.length === 1) {
    const data = rawMDHR[0].title.substring(4)
    const rawHTML = base64ToStr(data)
    const rawDocument = new DOMParser().parseFromString(rawHTML, "text/html")
    await restoreRawMarkdownImages(rawDocument, mailDocument, resolveImage)
    await restoreUnmarkedInlineImages(rawDocument, resolveImage, mailDocument)
    return rawDocument.body.innerHTML
  }
  if (
    rawMDHR.length === 0 &&
    (await restoreUnmarkedInlineImages(mailDocument, resolveImage))
  ) {
    return mailDocument.body.innerHTML
  }
}

messenger.menus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === menu_edit_markdown_id) {
    for (const msgHeader of info.selectedMessages?.messages || []) {
      const messageId = msgHeader.id
      if (await messenger.ex_customui.editDraft(messageId)) {
        continue
      }
      let details = {}
      const attachments = await messenger.messages.listAttachments(messageId)
      const resolveImageSource = createInlineImageResolver({
        attachments,
        getAttachmentFile: (partName) =>
          messenger.messages.getAttachmentFile(messageId, partName),
        fileToDataURL,
      })
      const textParts = await messenger.messages.listInlineTextParts(messageId)
      for (const part of textParts) {
        if (part.contentType === "text/html") {
          const body = await loadOldMarkdown(part.content, resolveImageSource)
          if (body !== undefined) {
            details.body = body
            break
          }
        }
      }
      await messenger.compose.beginNew(messageId, details)
    }
  }
})

async function resetModernMode() {
  await OptionsStore.set({
    "mdhr-mode": "modern",
    "enable-markdown-mode": true,
    "preview-width": 0,
  })
  await injectMDPreview()
}

// Mail Extensions are not able to add composeScripts via manifest.json,
// they must be added via the API.
messenger.composeScripts.register({
  js: [
    { file: "vendor/textcomplete.js" },
    { file: "auto-emoji.js" },
    { file: "compose-preview-helpers.js" },
    { file: "composescript.js" },
  ],
  css: [{ file: "composestyles.css" }, { file: "textcomplete.css" }],
})

async function getOpenComposeWindows() {
  return await messenger.windows.getAll({
    populate: true,
    windowTypes: ["messageCompose"],
  })
}

function getComposeTabId(win) {
  return (
    win?.tabs?.find((tab) => tab.type === "messageCompose")?.id ??
    win?.tabs?.[0]?.id
  )
}

messenger.commands.onCommand.addListener(async function (command) {
  if (command === "toggle-markdown") {
    let wins = await getOpenComposeWindows()
    for (const win of wins) {
      if (win.focused) {
        return composeAction(win.id)
      }
    }
  }
})

function withTimeout(promise, ms, label) {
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

messenger.compose.onBeforeSend.addListener(async function (tab, details) {
  const reportRenderFailure = async (error) => {
    console.error("Markdown Here Revival: onBeforeSend error:", error)
    const message =
      getMessage("render_failed_prompt") ||
      "Markdown rendering failed. The message was not sent. Return to the composer and try again."
    await openNotification(
      tab.windowId,
      message,
      messenger.notificationbar.PRIORITY_CRITICAL_HIGH,
      [
        getMessage("forgot_to_render_back_button") || "Return to composer",
        getMessage("cancel_button") || "Dismiss",
      ],
    )
  }
  return prepareBeforeSend({
    details,
    loadOptions: async () => {
      const savedState = await OptionsStore.get([
        "forgot-to-render-check-enabled",
        "enable-markdown-mode",
        "mdhr-mode",
      ])
      return {
        markdownEnabled:
          savedState["mdhr-mode"] === "modern" &&
          normalizeBoolean(savedState["enable-markdown-mode"]),
        forgotToRenderCheckEnabled:
          savedState["forgot-to-render-check-enabled"],
      }
    },
    checkForMarkdown: () =>
      withTimeout(
        messenger.tabs.sendMessage(tab.id, { action: "check-forgot-render" }),
        5000,
        "check-forgot-render",
      ),
    confirmUnrenderedSend: async () => {
      const message = `${getMessage("forgot_to_render_prompt_info")}
        ${getMessage("forgot_to_render_prompt_question")}`
      const response = await openNotification(
        tab.windowId,
        message,
        messenger.notificationbar.PRIORITY_CRITICAL_HIGH,
        [
          getMessage("forgot_to_render_send_button"),
          getMessage("forgot_to_render_back_button"),
        ],
      )
      return response === "ok"
    },
    getRenderedContent: () =>
      getRenderedContentWhenReady({
        requestRender: async () => {
          const renderResponse = await withTimeout(
            messenger.tabs.sendMessage(tab.id, { action: "request-preview" }),
            5000,
            "request-preview",
          )
          if (!renderResponse?.imageSessionId) {
            throw new Error("Preview did not confirm rendering")
          }
          return renderResponse
        },
        getRenderedContent: () =>
          withTimeout(
            messenger.runtime.sendMessage({
              action: "cp.get-content",
              windowId: tab.windowId,
            }),
            5000,
            "cp.get-content",
          ),
      }),
    disableMutationListener: () =>
      withTimeout(
        messenger.tabs.sendMessage(tab.id, {
          action: "disable-mutation-listener",
        }),
        2000,
        "disable-mutation-listener",
      ),
    applyRenderedContent: async (html) => {
      // Updating details.body makes Thunderbird rebuild the editor document.
      // Keep the live editor intact, as classic rendering does, so its command
      // controller and send/save lifecycle retain their existing document.
      const renderedDocument = new DOMParser().parseFromString(
        html,
        "text/html",
      )
      const response = await messenger.tabs.sendMessage(tab.id, {
        action: "classic-render",
        html: renderedDocument.body.innerHTML,
      })
      if (response !== "rendered") {
        throw new Error("Compose editor did not confirm rendered content")
      }
    },
    reportRenderFailure,
  })
})

messenger.tabs.onCreated.addListener(async function (tab) {
  try {
    if (tab.type !== "messageCompose") {
      return
    }
    const composeDetails = await messenger.compose.getComposeDetails(tab.id)
    if (composeDetails.isPlainText) {
      await messenger.runtime.sendMessage({
        action: "cp.disableForPlainText",
        windowId: tab.windowId,
      })
    }
  } catch (error) {
    console.error(
      "Markdown Here Revival: could not check plain-text compose window",
      error,
    )
  }
})

messenger.reply_prefs.onFormatChanged.addListener(
  async (name, useParagraphPref) => {
    await updateBodyTextOptionFromSettings(useParagraphPref)
  },
)

async function updateBodyTextOptionFromSettings(useParagraphPref) {
  const useBodyTextOpt = (await OptionsStore.get("use-bodytext-enabled"))[
    "use-bodytext-enabled"
  ]
  if (
    typeof useParagraphPref === "boolean" &&
    typeof useBodyTextOpt === "boolean"
  ) {
    if (useParagraphPref === useBodyTextOpt) {
      return await OptionsStore.set({
        "use-bodytext-enabled": !useParagraphPref,
      })
    }
  } else {
    throw new Error(
      `Type mismatch: useParagraphPref: ${typeof useParagraphPref}, useBodyTextOpt: ${typeof useBodyTextOpt}`,
    )
  }
}

async function composeAction(windowId) {
  const mdhr_mode = (await OptionsStore.get("mdhr-mode"))["mdhr-mode"]
  if (mdhr_mode === "classic") {
    return doClassicRender(windowId)
  }
  return toggleMDPreview(windowId)
}

async function doClassicRender(windowId) {
  const win = await messenger.windows.get(windowId, {
    populate: true,
    windowTypes: ["messageCompose"],
  })
  const tabId = getComposeTabId(win)
  if (tabId === undefined) {
    return
  }
  const classicState = await messenger.tabs.sendMessage(tabId, {
    action: "classic-state",
  })
  if (classicState === "rendered") {
    await messenger.tabs.sendMessage(tabId, { action: "classic-restore" })
    await messenger.composeAction.setIcon({
      path: {
        16: ICON_INACTIVE,
        19: ICON_INACTIVE,
        32: ICON_INACTIVE,
        38: ICON_INACTIVE,
        64: ICON_INACTIVE,
      },
      tabId: tabId,
    })
    await updateHotKey(false)
    return
  }

  const composeDetails = await messenger.compose.getComposeDetails(tabId)
  if (composeDetails.isPlainText) {
    return
  }
  const renderedHTML = await getRenderedContentWhenReady({
    requestRender: async () => {
      const renderResponse = await withTimeout(
        messenger.tabs.sendMessage(tabId, { action: "request-preview" }),
        5000,
        "request-preview",
      )
      if (!renderResponse?.imageSessionId) {
        throw new Error("Preview did not confirm rendering")
      }
      return renderResponse
    },
    getRenderedContent: () =>
      withTimeout(
        messenger.runtime.sendMessage({
          action: "cp.get-content",
          windowId,
        }),
        5000,
        "cp.get-content",
      ),
  })
  const renderedDocument = new DOMParser().parseFromString(
    renderedHTML,
    "text/html",
  )
  if (!renderedDocument.body.innerHTML) {
    throw new Error("Classic Markdown rendering returned empty content")
  }
  await messenger.tabs.sendMessage(tabId, {
    action: "classic-render",
    html: renderedDocument.body.innerHTML,
  })
  await messenger.composeAction.setIcon({
    path: {
      16: ICON_RENDERED,
      19: ICON_RENDERED,
      32: ICON_RENDERED,
      38: ICON_RENDERED,
      64: ICON_RENDERED,
    },
    tabId: tabId,
  })
  await updateHotKey(true)
}

async function toggleMDPreview(windowId) {
  // Send a message to the compose window to toggle markdown rendering
  const win = await messenger.windows.get(windowId, {
    populate: true,
    windowTypes: ["messageCompose"],
  })
  const tabId = getComposeTabId(win)
  if (tabId === undefined) {
    return
  }
  let composeDetails = await messenger.compose.getComposeDetails(tabId)
  // Do not try to render plain text emails
  if (composeDetails.isPlainText) {
    return
  }
  const icon_type = await messenger.runtime.sendMessage({
    action: "cp.toggle-preview",
    windowId: windowId,
  })
  if (icon_type === "rendered") {
    await messenger.composeAction.setIcon({
      path: {
        16: ICON_RENDERED,
        19: ICON_RENDERED,
        32: ICON_RENDERED,
        38: ICON_RENDERED,
        64: ICON_RENDERED,
      },
      tabId: tabId,
    })
    await updateHotKey(false)
  } else {
    await messenger.composeAction.setIcon({
      path: {
        16: ICON_INACTIVE,
        19: ICON_INACTIVE,
        32: ICON_INACTIVE,
        38: ICON_INACTIVE,
        64: ICON_INACTIVE,
      },
      tabId: tabId,
    })
    await updateHotKey(true)
  }
}

async function openNotification(windowId, message, priority, button_labels) {
  let notificationId
  try {
    notificationId = await messenger.notificationbar.create({
      windowId: windowId,
      priority: priority,
      label: message,
      buttons: [
        {
          id: "btn-ok",
          label: button_labels[0],
        },
        {
          id: "btn-cancel",
          label: button_labels[1],
        },
      ],
      placement: "bottom",
    })
  } catch (error) {
    console.error("Markdown Here Revival: could not show notification", error)
    return null
  }
  return waitForNotificationResponse({
    windowId,
    notificationId,
    onButtonClicked: messenger.notificationbar.onButtonClicked,
    onClosed: messenger.notificationbar.onClosed,
    onDismissed: messenger.notificationbar.onDismissed,
  })
}

async function updateHotKey(rendered = null, hotkeyOverride = null) {
  const {
    "hotkey-input": savedHotkey,
    "mdhr-mode": mdhr_mode,
    "enable-markdown-mode": savedEnablePreview,
  } = await OptionsStore.get([
    "hotkey-input",
    "mdhr-mode",
    "enable-markdown-mode",
  ])
  const hotkey_value = hotkeyOverride || savedHotkey
  const shortkeyStruct = getShortcutStruct(hotkey_value)
  const tooltip =
    typeof shortkeyStruct === "string"
      ? shortkeyStruct
      : shortkeyStruct?.macShortcut || shortkeyStruct?.shortcut || hotkey_value
  let enable_preview = savedEnablePreview
  try {
    await messenger.commands.update({
      name: "toggle-markdown",
      shortcut: hotkey_value,
    })
  } catch (error) {
    // commands.update is unavailable in some Thunderbird builds; the
    // tooltip below must still update.
    console.error(
      "Markdown Here Revival: could not update hotkey shortcut",
      error,
    )
  }
  try {
    if (rendered !== null) {
      enable_preview = rendered
    }
    let tooltip_msg
    if (mdhr_mode === "classic") {
      tooltip_msg = !enable_preview ? "enable" : "disable"
    } else if (mdhr_mode === "modern") {
      tooltip_msg = enable_preview ? "enable" : "disable"
    } else {
      tooltip_msg = "disable"
    }
    const msg = getMessage(`toggle_button_tooltip_${tooltip_msg}`)
    await messenger.composeAction.setTitle({ title: `${msg}\n${tooltip}` })
  } catch (error) {
    return error
  }
  return "ok"
}

async function setClassicMode(hidden = true) {
  const previewWidth = (await OptionsStore.get("preview-width"))[
    "preview-width"
  ]
  await OptionsStore.set({ "saved-preview-width": previewWidth })
  await updatePreviewRegistration({ mode: "classic", hidden: true })
  const wins = await getOpenComposeWindows()
  for (const win of wins) {
    await sendModeToComposeWindows([win], "cp.set-classic-mode", (message) =>
      messenger.runtime.sendMessage(message),
    )
    const tabId = getComposeTabId(win)
    if (tabId !== undefined) {
      await messenger.composeAction.setIcon({
        path: {
          16: ICON_INACTIVE,
          19: ICON_INACTIVE,
          32: ICON_INACTIVE,
          38: ICON_INACTIVE,
          64: ICON_INACTIVE,
        },
        tabId,
      })
    }
  }
  await updateHotKey(!hidden)
  await safeMenusUpdate("mdhr-reset-preview", { enabled: false })
}

async function setModernMode(hidden) {
  const savedState = await OptionsStore.get([
    "saved-preview-width",
    "enable-markdown-mode",
  ])
  const savedPreviewWidth = savedState["saved-preview-width"]
  const modernHidden =
    typeof hidden === "boolean"
      ? hidden
      : !normalizeBoolean(savedState["enable-markdown-mode"])
  await OptionsStore.set({ "preview-width": savedPreviewWidth })
  await updatePreviewRegistration({
    mode: "modern",
    width: toInt(savedPreviewWidth),
    hidden: modernHidden,
  })
  const wins = await getOpenComposeWindows()
  for (const win of wins) {
    const tabId = getComposeTabId(win)
    if (tabId === undefined) {
      continue
    }
    const classicState = await messenger.tabs.sendMessage(tabId, {
      action: "classic-state",
    })
    if (classicState === "rendered") {
      await messenger.tabs.sendMessage(tabId, { action: "classic-restore" })
    }
    await sendModeToComposeWindows([win], "cp.set-modern-mode", (message) =>
      messenger.runtime.sendMessage(message),
    )
    await messenger.composeAction.setIcon({
      path: modernHidden ? ICON_INACTIVE : ICON_RENDERED,
      tabId,
    })
  }
  await updateHotKey(modernHidden)
  await safeMenusUpdate("mdhr-reset-preview", { enabled: true })
}

async function getComposeData(tab) {
  const composeTab = await messenger.tabs.get(tab.id)
  const composeDetails = await messenger.compose.getComposeDetails(tab.id)
  const rv = {
    windowId: composeTab.windowId,
    message_type: composeDetails.type,
    reply_position: null,
    use_paragraph: null,
  }
  if (["reply", "forward"].includes(composeDetails.type)) {
    const identityId = composeDetails.identityId
    rv.reply_position = await messenger.reply_prefs.getReplyPosition(identityId)
    rv.use_paragraph = await messenger.reply_prefs.getUseParagraph()
  }
  return rv
}

async function injectMDPreview() {
  // Register custom UI compose editor
  const savedState = await OptionsStore.get([
    "mdhr-mode",
    "preview-width",
    "enable-markdown-mode",
    "saved-preview-width",
  ])
  const options = { mode: savedState["mdhr-mode"] }
  if (savedState["mdhr-mode"] === "modern") {
    try {
      options["width"] = toInt(savedState["preview-width"])
      // eslint-disable-next-line no-unused-vars
    } catch (e) {
      options["width"] = toInt(savedState["saved-preview-width"])
    }
    options["hidden"] = !normalizeBoolean(savedState["enable-markdown-mode"])
  } else {
    options["hidden"] = true
  }
  const closedDrafts = []
  try {
    for (const win of await getOpenComposeWindows()) {
      const tabId = getComposeTabId(win)
      if (tabId === undefined) {
        continue
      }
      const { messages } = await messenger.compose.saveMessage(tabId, {
        mode: "draft",
      })
      if (messages?.length !== 1 || !Number.isInteger(messages[0].id)) {
        throw new Error("Could not identify the saved draft")
      }
      await messenger.windows.remove(win.id)
      closedDrafts.push(messages[0].id)
    }
    try {
      await messenger.ex_customui.add(
        messenger.ex_customui.LOCATION_COMPOSE_EDITOR,
        getPreviewURL(),
        options,
      )
    } catch (error) {
      console.error(
        "Markdown Here Revival: could not register compose preview",
        error,
      )
    }
  } finally {
    for (const id of closedDrafts) {
      try {
        if (!(await messenger.ex_customui.editDraft(id))) {
          throw new Error("Saved message is outside a drafts folder")
        }
      } catch (error) {
        console.error("Markdown Here could not reopen saved draft", id, error)
      }
    }
  }
}

function getPreviewURL() {
  return messenger.runtime.getURL("compose_preview/compose_preview.html")
}

async function updatePreviewRegistration(options) {
  try {
    await messenger.ex_customui.update(
      messenger.ex_customui.LOCATION_COMPOSE_EDITOR,
      getPreviewURL(),
      options,
    )
  } catch (error) {
    console.error(
      "Markdown Here Revival: could not update compose preview registration",
      error,
    )
  }
}

async function setModernPreviewDefault(enabled) {
  const savedState = await OptionsStore.get(["mdhr-mode", "preview-width"])
  if (savedState["mdhr-mode"] !== "modern") {
    return
  }
  await updatePreviewRegistration({
    width: toInt(savedState["preview-width"]),
    hidden: !normalizeBoolean(enabled),
  })
}

async function doStartup() {
  const savedState = await OptionsStore.get(["mdhr-mode", "preview-width"])
  if (savedState["mdhr-mode"] === "modern") {
    await OptionsStore.set({
      "saved-preview-width": savedState["preview-width"],
    })
  }
  await updateHotKey()
  await injectMDPreview()
  const useParagraphPref = await messenger.reply_prefs.getUseParagraph()
  await updateBodyTextOptionFromSettings(useParagraphPref)
}
messenger.runtime.onStartup.addListener(async function () {
  await doStartup()
})
