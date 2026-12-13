/*
 * Copyright JFX 2021-2025
 * MIT License
 * https://gitlab.com/jfx2006
 */

const ALLOW_CSS_PROP_PATTERN = new RegExp(
  "^(?:" +
    [
      "--.*",
      "align.*",
      "background.*",
      "border.*",
      "color.*",
      "column.*",
      "contain",
      "content.*",
      "display",
      "empty-cells",
      "flex.*",
      "float",
      "font-.*",
      "gap",
      "grid.*",
      "hyphen.*",
      "inset.*",
      "isolation",
      "letter-spacing",
      "line-.*",
      "list-style.*",
      "margin-(?:bottom|right|left|top)",
      "object-.*",
      "opacity",
      "order",
      "outline.*",
      "overflow.*",
      "padding.*",
      "position",
      "quotes",
      "tab-size",
      "table-layout",
      "text-.*",
      "unicode-bidi",
      "vertical-align",
      "visibility",
      "white-space.*",
      "word-.*",
    ].join("|") +
    ")$",
  "i",
)

export class CSSInliner {
  #defaultStyles
  #allowedPropCache
  constructor() {
    this.#defaultStyles = {}
    this.#allowedPropCache = new Map()
  }

  #isAllowedProp(styleName) {
    let allowed = this.#allowedPropCache.get(styleName)
    if (allowed === undefined) {
      allowed = ALLOW_CSS_PROP_PATTERN.test(styleName)
      this.#allowedPropCache.set(styleName, allowed)
    }
    return allowed
  }

  // inlineStylesForSingleElement(element, target): inlines the styles for a
  // single element (onto target, defaulting to element), but not its children
  //
  // Params:
  // element: The element whose computed styles are read
  // target: The element that receives inline styles (defaults to element)
  inlineStylesForSingleElement(element, target = element) {
    try {
      const view = element.ownerDocument?.defaultView || document.defaultView
      const computedStyle = view.getComputedStyle(element)
      if (this.#defaultStyles[element.tagName] == null) {
        let defaultStyle = null
        try {
          defaultStyle =
            typeof view.getDefaultComputedStyle === "function"
              ? view.getDefaultComputedStyle(element)
              : null
        } catch {
          defaultStyle = null
        }
        this.#defaultStyles[element.tagName] = defaultStyle
      }
      const defaultStyle = this.#defaultStyles[element.tagName]
      for (let i = 0; i < computedStyle.length; i++) {
        const styleName = computedStyle[i]
        if (this.#isAllowedProp(styleName)) {
          // exclude default styles
          if (defaultStyle?.[styleName] !== computedStyle[styleName]) {
            target.style[styleName] = computedStyle[styleName]
          }
        }
      }
      if (target.style.length === 0) {
        target.removeAttribute("style")
      }
    } catch (error) {
      console.error(
        "Markdown Here Revival: could not inline styles for element",
        element.tagName,
        error,
      )
    }
  }
}
