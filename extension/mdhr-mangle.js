/*
 * Copyright JFX 2021-2023
 * MIT License
 * https://gitlab.com/jfx2006
 */

import TurndownService from "./vendor/turndown.esm.js"
import { degausser } from "./vendor/degausser.esm.js"
import {
  EXTERNAL_CONTENT_SELECTOR,
  findExternalContentRoots,
} from "./external-content.mjs"

async function convertToText(elem) {
  if (messenger.messengerUtilities?.convertToPlainText === undefined) {
    return degausser(elem)
  }
  return await messenger.messengerUtilities.convertToPlainText(elem.outerHTML, {
    flowed: false,
  })
}

export class MdhrMangle {
  #excludedContent = new Map()
  #placeholderPrefix = `MDHR-${crypto.randomUUID()}-`
  #placeholderIndex = 0
  #result_html
  constructor(msgDocument) {
    this.doc = msgDocument
  }

  async preprocess() {
    await this.excludeContent()
    this.insertLinebreaks()
    this.convertHTML()
    const text = await convertToText(this.doc.body)
    return text.replaceAll(" ", " ")
  }

  async excludeContent() {
    const emojiDrop = this.doc.querySelector("ul.dropdown-menu")
    if (emojiDrop) {
      emojiDrop.remove()
    }

    const externalRoots = findExternalContentRoots(
      this.doc,
      EXTERNAL_CONTENT_SELECTOR + ", table",
    )
    const excluded = [
      ...externalRoots,
      ...[...this.doc.querySelectorAll("img, div.mdhr-raw")].filter(
        (element) => !externalRoots.some((root) => root.contains(element)),
      ),
    ]
    for (const e of excluded) {
      const excludeContent =
        e.localName === "table"
          ? `<div class="mdhr-html-table markdown-here-exclude">${e.outerHTML}</div>`
          : e.outerHTML
      const placeholder = `${this.#placeholderPrefix}${this.#placeholderIndex++}`
      this.#excludedContent.set(placeholder, excludeContent)
      const placeholderElem = this.doc.createElement("span")
      placeholderElem.innerText = placeholder
      e.replaceWith(placeholderElem)
    }
  }

  insertLinebreaks() {
    const div_elems = this.doc.body.querySelectorAll("div")
    for (const div_elem of div_elems) {
      const previousSibling = div_elem.previousSibling
      if (
        previousSibling &&
        previousSibling.nodeType === Node.TEXT_NODE &&
        !previousSibling.textContent.endsWith("\n")
      ) {
        div_elem.insertAdjacentText("beforebegin", "\n")
      }
    }
    const br_elems = this.doc.body.querySelectorAll("br")
    for (const br_elem of br_elems) {
      const previousSibling = br_elem.previousSibling
      const nextSibling = br_elem.nextSibling

      if (
        previousSibling &&
        previousSibling.nodeType === Node.TEXT_NODE &&
        !previousSibling.textContent.endsWith("\n") &&
        nextSibling &&
        nextSibling.nodeType === Node.TEXT_NODE &&
        !nextSibling.textContent.startsWith("\n")
      ) {
        br_elem.insertAdjacentText("afterend", "\n")
      }
    }
  }

  convertHTML() {
    const convertElems = this.doc.body.querySelectorAll("a, b, strong, i, em")
    const td = new TurndownService()
    for (const e of convertElems) {
      if (!e.isConnected) {
        continue
      }
      const md = this.doc.createElement("span")
      const wrapper = this.doc.createElement("x-turndown-root")
      wrapper.id = "turndown-root"
      e.insertAdjacentElement("beforebegin", wrapper)
      wrapper.appendChild(e)
      md.innerText = td.turndown(wrapper)
      wrapper.replaceWith(md)
    }
  }

  postprocess(result_html) {
    this.#excludedContent.forEach(function (value, key, map) {
      result_html = result_html.replace(key, () => value)
    })
    this.#result_html = result_html
    return this.#result_html
  }
}
