/*
 * Copyright JFX 2021-2023
 * MIT License
 * https://gitlab.com/jfx2006
 */

import DOMPurify from "../vendor/purify.es.mjs"
import {
  debounce,
  fetchExtFile,
  getMainCSS,
  getSyntaxCSS,
  toInt,
} from "../async_utils.mjs"
import { normalizeBoolean } from "../background-helpers.mjs"
import OptionsStore from "../options/options-storage.js"
import { CSSInliner } from "./css-inliner.js"
import { MdhrMangle } from "../mdhr-mangle.js"
import { strToBase64 } from "../base64.js"
import { markdownRender, resetMarked } from "../markdown-render.js"
import { deduplicateRawMarkdownImages } from "../raw-markdown-images.mjs"
import { findExternalContentRoots } from "../external-content.mjs"

const STYLE_ELEM_IDS = ["MDHR_syntax_css", "MDHR_main_css"]
const REMOVE_ELEM_IDS = ["MDHR_CSP", "MDHR_tb_style", "MDHR_preview_style"]

const MDHR_RAW_PREFIX = "MDH:"
const MDHR_RAW_CSS =
  "height:0;width:0;max-height:0;max-width:0;overflow:hidden;font-size:0;padding:0;margin:0;"

let cssInliner
const PREVIEW_IMAGE_ID_ATTRIBUTE = "data-mdhr-preview-image-id"
const imageSessionId = crypto.randomUUID()
const previewImageCache = new Map()

function showPreviewError(error) {
  let status = document.getElementById("mdhr-preview-error")
  if (!status) {
    status = document.createElement("pre")
    status.id = "mdhr-preview-error"
    status.setAttribute("role", "alert")
    status.style.cssText =
      "position:absolute;inset:0 auto auto 0;max-width:100%;box-sizing:border-box;padding:12px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;background:Canvas;color:CanvasText;z-index:1"
    document.body.prepend(status)
  }
  status.textContent = `Markdown Here Revival: ${error?.message || String(error)}`
  console.error("Markdown Here preview:", error)
}

function escapeHTML(strings, html) {
  return `${DOMPurify.sanitize(html)}`
}

function cloneRenderedMessage() {
  const sourceDocument = p_iframe.contentDocument
  const clonedDocument = sourceDocument.cloneNode(true)
  makeStylesExplicit(sourceDocument, clonedDocument)

  for (const sourceWrapper of sourceDocument.querySelectorAll(
    "div.external-content",
  )) {
    const clonedWrapper = clonedDocument.getElementById(sourceWrapper.id)
    if (!clonedWrapper || !sourceWrapper.shadowRoot) {
      continue
    }
    clonedWrapper.parentElement.replaceChildren(
      ...[...sourceWrapper.shadowRoot.childNodes].map((node) =>
        node.cloneNode(true),
      ),
    )
  }
  for (const styleId of REMOVE_ELEM_IDS) {
    clonedDocument.getElementById(styleId)?.remove()
  }
  for (const styleId of STYLE_ELEM_IDS) {
    clonedDocument.getElementById(styleId)?.remove()
  }
  return clonedDocument
}

function makeStylesExplicit(sourceDoc, targetDoc = sourceDoc) {
  function filterExcluded(elem) {
    if (elem.classList.contains("markdown-here-exclude")) {
      return NodeFilter.FILTER_REJECT
    }
    return NodeFilter.FILTER_ACCEPT
  }
  const sourceWalker = sourceDoc.createTreeWalker(
    sourceDoc.body,
    NodeFilter.SHOW_ELEMENT,
    filterExcluded,
  )
  const targetWalker =
    targetDoc === sourceDoc
      ? sourceWalker
      : targetDoc.createTreeWalker(
          targetDoc.body,
          NodeFilter.SHOW_ELEMENT,
          filterExcluded,
        )
  if (!cssInliner) {
    cssInliner = new CSSInliner()
  }
  // Email styles must keep light-scheme values even when the preview pane
  // follows a dark Thunderbird theme: force the light scheme on the source
  // document while computed styles are read for inlining, then restore it.
  const rootElement = sourceDoc.documentElement
  const previousColorScheme = rootElement.style.colorScheme
  rootElement.style.colorScheme = "light"
  try {
    while (sourceWalker.nextNode()) {
      const targetNode =
        targetWalker === sourceWalker
          ? sourceWalker.currentNode
          : targetWalker.nextNode()
      if (!targetNode) {
        break
      }
      cssInliner.inlineStylesForSingleElement(
        sourceWalker.currentNode,
        targetNode,
      )
    }
  } finally {
    rootElement.style.colorScheme = previousColorScheme
  }
}

function wrapExternal(doc) {
  const elements = findExternalContentRoots(doc)
  let i = 0
  for (const element of elements) {
    // Remove any "mdhr-raw" elements in replies to keep the size of the message reasonable.
    const rawElems = element.querySelectorAll("div.mdhr-raw")
    for (const rawElem of rawElems) {
      rawElem.remove()
    }
    const wrapper = doc.createElement("div")
    wrapper.classList.add("external-content")
    wrapper.id = `extcontent-${i}`
    i++
    const shadow = wrapper.attachShadow({ mode: "open" })
    shadow.replaceChildren(...element.childNodes)
    element.insertAdjacentElement("afterbegin", wrapper)
  }
  return doc
}

function restorePreviewImages(doc, imageIds, imageSources) {
  const activeImageIds = new Set(imageIds || [])
  for (const [imageId, source] of Object.entries(imageSources || {})) {
    if (activeImageIds.has(imageId) && typeof source === "string") {
      previewImageCache.set(imageId, source)
    }
  }
  for (const imageId of previewImageCache.keys()) {
    if (!activeImageIds.has(imageId)) {
      previewImageCache.delete(imageId)
    }
  }

  const missingImageIds = []
  for (const image of doc.querySelectorAll(
    `img[${PREVIEW_IMAGE_ID_ATTRIBUTE}]`,
  )) {
    const imageId = image.getAttribute(PREVIEW_IMAGE_ID_ATTRIBUTE)
    const source = previewImageCache.get(imageId)
    if (source) {
      image.setAttribute("src", source)
      image.removeAttribute(PREVIEW_IMAGE_ID_ATTRIBUTE)
    } else {
      missingImageIds.push(imageId)
    }
  }
  return missingImageIds
}

async function renderMDEmail(msg_html, imageIds, imageSources) {
  /* cp.render-preview */
  await previewReady
  const msgDocument = parseHTMLFromString(msg_html)
  const mdHtmlToText = new MdhrMangle(msgDocument)
  const mdText = await mdHtmlToText.preprocess()
  const result_html = await markdownRender(mdText)
  const unsanitized_html = mdHtmlToText.postprocess(result_html)

  let doc = addDoctype(unsanitized_html)
  doc = parseHTMLFromString(escapeHTML`${doc}`)
  const missingImageIds = restorePreviewImages(doc, imageIds, imageSources)
  doc = wrapExternal(doc)
  if (!contentDiv) {
    contentDiv = p_iframe.contentDocument.body.querySelector(
      "body > div.markdown-here-wrapper",
    )
  }
  contentDiv.replaceChildren(...doc.body.childNodes)
  return { imageSessionId, missingImageIds }
}

async function sendPreviewStateToCompose(tabId, value) {
  if (tabId) {
    try {
      return await messenger.tabs.sendMessage(tabId, {
        action: "md-preview-toggle",
        value: value,
      })
    } catch {
      // Compose script may not have finished initializing yet.
      return null
    }
  }
}

async function disableForPlainText(winId) {
  const tabId = await getTabIdFromWinId(winId)
  const hidden = true
  await messenger.ex_customui.setLocalOptions({ hidden: hidden })
  await sendPreviewStateToCompose(tabId, hidden)
  return "inactive"
}

async function togglePreview(winId) {
  const context = await messenger.ex_customui.getContext()
  const tabId = await getTabIdFromWinId(winId)
  const changedHidden = !context.hidden
  await messenger.ex_customui.setLocalOptions({ hidden: changedHidden })
  await sendPreviewStateToCompose(tabId, changedHidden)
  if (changedHidden) {
    return "inactive"
  }
  return "rendered"
}

async function setClassicMode() {
  const context = await messenger.ex_customui.getContext()
  const tabId = await getTabIdFromWinId(context.windowId)
  await messenger.ex_customui.setLocalOptions({ mode: "classic", hidden: true })
  await sendPreviewStateToCompose(tabId, true)
  if (tabId) {
    await messenger.runtime.sendMessage({
      action: "set-composeaction-bw",
      tabId,
    })
  }
}

async function setModernMode() {
  const context = await messenger.ex_customui.getContext()
  const tabId = await getTabIdFromWinId(context.windowId)
  const savedState = await OptionsStore.get([
    "preview-width",
    "enable-markdown-mode",
  ])
  const preview_width = toInt(savedState["preview-width"])
  const hidden = !normalizeBoolean(savedState["enable-markdown-mode"])
  await messenger.ex_customui.setLocalOptions({
    mode: "modern",
    width: preview_width,
    hidden: hidden,
  })
  if (tabId) {
    await messenger.runtime.sendMessage({
      action: !hidden ? "set-composeaction-purple" : "set-composeaction-bw",
      tabId,
    })
  }
}

function getMdhrRaw(msg_doc, renderedDocument) {
  deduplicateRawMarkdownImages(msg_doc, renderedDocument)
  const content = `${msg_doc.body.innerHTML}`
  const rawHolder = msg_doc.createElement("div")
  rawHolder.classList.add("mdhr-raw")
  rawHolder.setAttribute("style", MDHR_RAW_CSS)
  rawHolder.setAttribute("aria-hidden", "true")
  rawHolder.innerText = "\u200B"
  const encoded = strToBase64(content)
  rawHolder.title = `${MDHR_RAW_PREFIX}${encoded}`
  return rawHolder
}

async function getMsgContent() {
  const html_msg = cloneRenderedMessage()

  // Load message source from compose window
  const tabId = await getTabId()
  const msg_html = await messenger.tabs.sendMessage(tabId, {
    action: "get-raw-html",
  })
  const msg_doc = parseHTMLFromString(msg_html)
  const msg_raw = getMdhrRaw(msg_doc, html_msg)

  // Inject the message source into the HTML message about to send
  const wrapper = html_msg.body.querySelector(
    ":scope > div.markdown-here-wrapper",
  )
  const rawContainer = wrapper || html_msg.body
  rawContainer.insertAdjacentElement("beforeend", msg_raw)
  const serializer = new XMLSerializer()
  return serializer.serializeToString(html_msg)
}

const onContextChange = async function (context) {
  const mdhr_mode = (await OptionsStore.get("mdhr-mode"))["mdhr-mode"]
  if (mdhr_mode !== "modern" || typeof context.width !== "number") {
    return
  }
  let preview_width = context.width
  if (context.width > 0 && context.width < 30) {
    preview_width = 300
  }
  try {
    await OptionsStore.set({ "preview-width": preview_width })
  } catch (e) {
    console.log(e)
  }
}

messenger.ex_customui.onEvent.addListener(async (type, details) => {
  switch (type) {
    case "context":
      await onContextChange(details)
      return
  }
})

async function getTabIdFromWinId(winId) {
  const win = await messenger.windows.get(winId, {
    populate: true,
    windowTypes: ["messageCompose"],
  })
  return win.tabs[0]?.id
}

async function getTabId() {
  const context = await messenger.ex_customui.getContext()
  return await getTabIdFromWinId(context.windowId)
}

async function previewFrameLoaded(e) {
  // await addMDPreviewStyles()
  p_iframe.contentWindow.onclick = function (e) {
    e.preventDefault()
  }
  contentDiv = p_iframe.contentDocument.body.querySelector(
    "body > div.markdown-here-wrapper",
  )
  const context = await messenger.ex_customui.getContext()
  const mdhr_mode = (await OptionsStore.get("mdhr-mode"))["mdhr-mode"]
  if (mdhr_mode === "modern") {
    await setModernMode()
    const tabId = await getTabIdFromWinId(context.windowId)
    if (tabId) {
      const enabled = (await OptionsStore.get("enable-markdown-mode"))[
        "enable-markdown-mode"
      ]
      await sendPreviewStateToCompose(tabId, !normalizeBoolean(enabled))
    }
  } else {
    await setClassicMode()
  }

  window.addEventListener(
    "resize",
    debounce(async function () {
      const mdhr_mode = (await OptionsStore.get("mdhr-mode"))["mdhr-mode"]
      if (mdhr_mode !== "modern") {
        return
      }
      const preview_width = p_iframe.parentElement.clientWidth
      if (preview_width > 0) {
        OptionsStore.set({ "preview-width": preview_width })
      }
    }, 500),
  )
}

async function scrollTo(payload) {
  const target = p_iframe.contentDocument?.scrollingElement
  if (!target || !Number.isFinite(payload?.percentage)) {
    return
  }
  const targetAvbSpace = target.scrollHeight - target.clientHeight
  if (targetAvbSpace <= 0) {
    return
  }
  const scrollTop = payload.percentage * targetAvbSpace

  return target.scrollTo({ top: scrollTop, behavior: "smooth" })
}

async function refreshPreviewStyles() {
  const doc = p_iframe.contentDocument
  if (!doc) {
    return
  }
  const [main_css, syntax_css] = await Promise.all([
    getMainCSS(),
    getSyntaxCSS(),
  ])
  const mainStyle = doc.getElementById("MDHR_main_css")
  if (mainStyle) {
    mainStyle.textContent = main_css
  }
  const syntaxStyle = doc.getElementById("MDHR_syntax_css")
  if (syntaxStyle) {
    syntaxStyle.textContent = syntax_css
  }
}

function addDoctype(html_string) {
  // Eliminate quirks mode warnings
  return `<!doctype html>\n${html_string}\n`
}

function parseHTMLFromString(string) {
  const parser = new DOMParser()
  const doc = parser.parseFromString(string, "text/html")
  return doc
}

let contentDiv
const p_iframe = document.getElementById("preview_frame")

async function loadIFrame() {
  const main_css = await getMainCSS()
  const syntax_css = await getSyntaxCSS()
  const html = await fetchExtFile("/compose_preview/preview_iframe.html")
  const srcdoc = html
    .replace(
      "<!-- @SYNTAX_CSS@ -->",
      `<style id="MDHR_syntax_css">${syntax_css}</style>`,
    )
    .replace(
      "<!-- @MAIN_CSS@ -->",
      `<style id="MDHR_main_css">${main_css}</style>`,
    )
  const doc = parseHTMLFromString(srcdoc)
  const loaded = new Promise((resolve) => {
    p_iframe.addEventListener("load", resolve, { once: true })
  })
  p_iframe.srcdoc = `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`
  await loaded
}

const previewReady = (async () => {
  await loadIFrame()
  await resetMarked()
  await previewFrameLoaded()
  cssInliner = new CSSInliner()
})()
previewReady.catch(showPreviewError)

let previewContext = null
try {
  previewContext = await messenger.ex_customui.getContext()
} catch (error) {
  console.error(
    "Markdown Here Revival: custom UI context unavailable, preview disabled",
    error,
  )
}

messenger.runtime.onMessage.addListener(
  function (request, sender, responseCallback) {
    if (
      (typeof sender.tab === "undefined" ||
        typeof sender.tab.id === "undefined" ||
        sender.tab.id < 0) &&
      request.windowId === undefined
    ) {
      return false
    }
    if (!request.action) {
      return false
    }
    if (!request.action.startsWith("cp.")) {
      return false
    }
    const context = previewContext
    if (!context && request.action !== "cp.renderer-reset") {
      return false
    }
    const targetWindowId = request.windowId ?? sender.tab?.windowId
    if (
      request.action !== "cp.renderer-reset" &&
      targetWindowId !== context.windowId
    ) {
      return false
    }
    if (context && context.windowType !== "messageCompose") {
      return false
    }
    switch (request.action) {
      case "cp.render-preview":
        if (request.windowId !== context.windowId) {
          return false
        }
        return renderMDEmail(
          request.doc_html,
          request.image_ids,
          request.image_sources,
        )
          .then((response) => {
            document.getElementById("mdhr-preview-error")?.remove()
            return response
          })
          .catch((error) => {
            showPreviewError(error)
            throw error
          })
      case "cp.renderer-reset":
        return Promise.all([resetMarked(), refreshPreviewStyles()])
      case "cp.toggle-preview":
        if (request.windowId !== context.windowId) {
          return false
        }
        return togglePreview(request.windowId)
      case "cp.disableForPlainText":
        if (request.windowId !== context.windowId) {
          return false
        }
        return disableForPlainText(request.windowId)
      case "cp.get-content":
        if (request.windowId !== context.windowId) {
          return false
        }
        return getMsgContent()
      case "cp.scroll-to":
        if (sender.tab.windowId !== context.windowId) {
          return false
        }
        return scrollTo(request.payload)
      case "cp.set-classic-mode":
        if (request.windowId !== context.windowId) {
          return false
        }
        return setClassicMode()
      case "cp.set-modern-mode":
        if (request.windowId !== context.windowId) {
          return false
        }
        return setModernMode()
      default:
        console.log(`Compose Preview: invalid action: ${request.action}`)
    }
  },
)
