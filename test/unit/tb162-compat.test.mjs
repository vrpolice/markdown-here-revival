import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

const read = (path) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8")

test("background startup cannot be aborted by menu creation", async () => {
  const src = await read("extension/backgroundscript.js")
  assert.doesNotMatch(
    src,
    /const menu_reset_id = await messenger\.menus\.create/,
  )
  assert.doesNotMatch(
    src,
    /const menu_edit_markdown_id = await messenger\.menus\.create/,
  )
  assert.match(src, /safeCreateMenu/)
  assert.doesNotMatch(src, /win\.tabs\[0\]\.id/)
  assert.match(src, /getComposeTabId/)
})

test("preview listener registration does not depend on getContext success", async () => {
  const src = await read("extension/compose_preview/compose_preview.js")
  assert.doesNotMatch(
    src,
    /const previewContext = await messenger\.ex_customui\.getContext\(\)/,
  )
  assert.match(
    src,
    /previewContext = await messenger\.ex_customui\.getContext\(\)/,
  )
  assert.match(src, /if \(!context &&/)
})

test("customui parent guards load-time platform surfaces", async () => {
  const src = await read("extension/experiments/customui/parent.js")
  assert.match(src, /typeof ExtensionCommon !== "undefined"/)
  assert.match(src, /Ci\.nsIDOMWindow &&/)
  assert.match(
    src,
    /result\.messageManager\?\.addMessageListener|if \(result\.messageManager\)/,
  )
  assert.match(src, /^var ExtensionCommonFallback/m)
  assert.doesNotMatch(src, /^(?:const|let) ExtensionCommonFallback/m)
  const childSrc = await read("extension/experiments/customui/child.js")
  assert.match(childSrc, /^var ExtensionCommonFallback/m)
  assert.doesNotMatch(childSrc, /^(?:const|let) ExtensionCommonFallback/m)
})

test("customui schema uses real booleans", async () => {
  const schema = JSON.parse(
    await read("extension/experiments/customui/api.json"),
  )
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "optional" || key === "async") {
          assert.equal(
            typeof value,
            "boolean",
            `${key} must be boolean, got ${typeof value}`,
          )
        }
        walk(value)
      }
    }
  }
  walk(schema)
})

test("notificationbar fails soft when platform globals or boxes are missing", async () => {
  const src = await read(
    "extension/experiments/notificationbar/implementation.js",
  )
  assert.doesNotMatch(
    src,
    /var \{ EventEmitter, EventManager, ExtensionAPI \} = ExtensionCommon;/,
  )
  assert.doesNotMatch(src, /this\.getNotificationBox\(\)\.appendNotification/)
  assert.match(src, /if \(!notificationBox\)/)
  assert.match(src, /^var EventEmitter/m)
  assert.doesNotMatch(src, /^let EventEmitter/m)
})

test("preferences experiment guards generateQI", async () => {
  const src = await read("extension/experiments/preferences.js")
  assert.match(src, /try \{[^}]*generateQI/)
  assert.match(src, /^var ExtensionCommonFallback/m)
  assert.match(src, /^var ExtensionError/m)
})

test("migrations never persist the invalid math renderer or empty CSS", async () => {
  const src = await read("extension/options/options_migration.js")
  assert.doesNotMatch(
    src,
    /const EXT_STORAGE = window\.messenger\?\.storage\.sync \|\| \{\}/,
  )
  assert.match(src, /function getExtStorage/)
  const math2 = src.slice(
    src.indexOf("migrate_mathRenderer2"),
    src.indexOf("migrate_macHotkeys"),
  )
  assert.doesNotMatch(math2, /"math-renderer": options\["math-renderer"\]/)
  const mainCss = src.slice(
    src.indexOf("migrate_MainCSS"),
    src.indexOf("migrate_setLastVersion"),
  )
  assert.match(mainCss, /defaults\["main-css"\]/)
  assert.match(mainCss, /return null/)
})

test("manifest mac shortcut and version range are valid for Thunderbird 162", async () => {
  const manifest = JSON.parse(await read("extension/manifest.json"))
  const pkg = JSON.parse(await read("package.json"))
  assert.equal(manifest.version, pkg.version)
  const mac = manifest.commands["toggle-markdown"].suggested_key.mac
  assert.match(mac, /^MacCtrl\+(?!Ctrl\+)/)
  const gecko = manifest.browser_specific_settings.gecko
  const minMajor = Number.parseInt(gecko.strict_min_version, 10)
  const maxMajor = Number.parseInt(gecko.strict_max_version, 10)
  assert.ok(
    minMajor <= 162 && 162 <= maxMajor,
    "162 must be inside strict_min/strict_max",
  )
})

test("preview pane follows the Thunderbird color scheme without leaking into email styles", async () => {
  const iframeHtml = await read("extension/compose_preview/preview_iframe.html")
  assert.match(iframeHtml, /color-scheme:\s*light dark/)
  assert.match(iframeHtml, /background-color:\s*Canvas/)
  assert.doesNotMatch(iframeHtml, /background-color:\s*#fff/)
  assert.match(iframeHtml, /prefers-color-scheme:\s*dark/)
  assert.match(iframeHtml, /CanvasText\s*!important/)
  assert.match(iframeHtml, /\.markdown-here-wrapper pre code/)
  assert.match(iframeHtml, /LinkText\s*!important/)
  const previewJs = await read("extension/compose_preview/compose_preview.js")
  assert.match(previewJs, /colorScheme\s*=\s*"light"/)
})
