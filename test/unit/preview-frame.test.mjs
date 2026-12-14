import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import {
  cloneForSending,
  updatePreviewTheme,
} from "../../extension/compose_preview/preview-theme.js"

const previewFrame = await readFile(
  new URL(
    "../../extension/compose_preview/preview_iframe.html",
    import.meta.url,
  ),
  "utf8",
)

test("preview iframe keeps the original light message canvas under the optional dark layer", () => {
  assert.match(previewFrame, /background-color:\s*#fff/i)
  assert.match(previewFrame, /color:\s*#24292f/i)
  assert.match(previewFrame, /color-scheme:\s*light/i)
  assert.match(previewFrame, /id="MDHR_dark_preview" media="not all"/)
})

function frame() {
  const style = { sheet: { disabled: false }, media: "not all" }
  return {
    style,
    head: { querySelector: () => style },
    cloneNode() {
      const copy = frame()
      copy.style.remove = () => {
        copy.style = null
      }
      return copy
    },
  }
}

test("dark mode only applies to the built-in stylesheet", () => {
  const doc = frame()
  updatePreviewTheme(doc, true, "default", "default")
  assert.equal(doc.style.media, "all")
  updatePreviewTheme(doc, true, "custom", "default")
  assert.equal(doc.style.media, "not all")
  updatePreviewTheme(doc, true, "", "")
  assert.equal(doc.style.media, "not all")
  updatePreviewTheme(doc, false, "default", "default")
  assert.equal(doc.style.media, "not all")
})

test("outgoing styles exclude the preview layer, even across failed and repeated sends", () => {
  const doc = frame()
  updatePreviewTheme(doc, true, "default", "default")
  assert.throws(
    () =>
      cloneForSending(doc, () => {
        assert.equal(doc.style.sheet.disabled, true)
        throw new Error("style read failed")
      }),
    /style read failed/,
  )
  assert.equal(doc.style.sheet.disabled, false)
  for (const disabled of [false, true]) {
    doc.style.sheet.disabled = disabled
    const result = cloneForSending(doc, (source, target) => {
      assert.equal(source.style.sheet.disabled, true)
      assert.equal(target.style, null)
      target.color = "original"
    })
    assert.equal(result.color, "original")
    assert.equal(doc.style.sheet.disabled, disabled)
    assert.equal(doc.style.media, "all")
  }
})
