const DARK_STYLE = "MDHR_dark_preview"

export function updatePreviewTheme(doc, dark, mainCSS, defaultCSS) {
  const style = doc.head.querySelector(`#${DARK_STYLE}`)
  // Custom styles may already supply their own canvas and text colors.
  style.media = dark && defaultCSS && mainCSS === defaultCSS ? "all" : "not all"
}

// Keep cloning and computed-style reads synchronous, before the next paint.
export function cloneForSending(doc, inlineStyles) {
  const style = doc.head.querySelector(`#${DARK_STYLE}`)
  const sheet = style.sheet
  const disabled = sheet.disabled
  try {
    sheet.disabled = true
    const clone = doc.cloneNode(true)
    clone.head.querySelector(`#${DARK_STYLE}`).remove()
    inlineStyles(doc, clone)
    return clone
  } finally {
    sheet.disabled = disabled
  }
}
