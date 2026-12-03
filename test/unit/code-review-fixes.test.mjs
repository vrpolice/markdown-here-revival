import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import vm from "node:vm"

import { CSSInliner } from "../../extension/compose_preview/css-inliner.js"
import { markedMath } from "../../extension/marked-math.js"

const read = (path) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8")

test("CSSInliner matches CSS custom properties and writes onto target without mutating source", () => {
  const computed = {
    0: "--accent-color",
    1: "color",
    2: "cursor",
    length: 3,
    "--accent-color": "#123456",
    color: "rgb(10, 20, 30)",
    cursor: "pointer",
  }
  const defaults = {
    "--accent-color": "",
    color: "rgb(0, 0, 0)",
    cursor: "auto",
  }
  const view = {
    getComputedStyle: () => computed,
    getDefaultComputedStyle: () => defaults,
  }
  const makeStyle = () => {
    const props = {}
    return new Proxy(props, {
      get(target, prop) {
        if (prop === "length") {
          return Object.keys(target).length
        }
        return target[prop]
      },
      set(target, prop, value) {
        target[prop] = value
        return true
      },
    })
  }
  const source = {
    tagName: "DIV",
    ownerDocument: { defaultView: view },
    style: makeStyle(),
    removeAttribute() {},
  }
  const target = {
    tagName: "DIV",
    ownerDocument: { defaultView: view },
    style: makeStyle(),
    removeAttribute() {},
  }

  const inliner = new CSSInliner()
  inliner.inlineStylesForSingleElement(source, target)

  assert.equal(source.style.length, 0)
  assert.equal(target.style["--accent-color"], "#123456")
  assert.equal(target.style.color, "rgb(10, 20, 30)")
  assert.equal(target.style.cursor, undefined)
})

test("markedMath preserves replacement-like dollar sequences in CodeCogs formulas", async () => {
  const ext = markedMath({
    math_renderer: "codecogs",
    math_url:
      '<img src="https://example.test/?{urlmathcode}" alt="{mathcode}">',
  })
  const token = { type: "mathInline", math_code: "a $& b $' c" }
  await ext.walkTokens(token)
  assert.match(token.html, /alt="a \$& b \$' c"/)
  assert.match(token.html, /\?a%20%24%26%20b%20%24'%20c"/)
})

test("updateHotKey returns ok and applies the override shortcut", async () => {
  const source = await read("extension/backgroundscript.js")
  const start = source.indexOf("async function updateHotKey(")
  const end = source.indexOf("async function setClassicMode(", start)
  let updatedCommand
  let updatedTitle
  const context = vm.createContext({
    OptionsStore: {
      get: async () => ({
        "hotkey-input": "Ctrl+Alt+M",
        "mdhr-mode": "modern",
        "enable-markdown-mode": true,
      }),
    },
    getShortcutStruct: (value) => ({ shortcut: value, macShortcut: null }),
    getMessage: (id) => id,
    messenger: {
      commands: {
        update: async (cmd) => {
          updatedCommand = cmd
        },
      },
      composeAction: {
        setTitle: async (title) => {
          updatedTitle = title
        },
      },
    },
  })
  vm.runInContext(source.slice(start, end), context)
  const result = await context.updateHotKey(null, "Ctrl+Shift+K")
  assert.equal(result, "ok")
  assert.deepEqual(
    { ...updatedCommand },
    {
      name: "toggle-markdown",
      shortcut: "Ctrl+Shift+K",
    },
  )
  assert.equal(updatedTitle.title, "toggle_button_tooltip_enable\nCtrl+Shift+K")
})

test("composescript returns false for unknown actions and avoids NaN scroll percentage", async () => {
  const source = await read("extension/composescript.js")
  const handlerStart = source.indexOf("function requestHandler(")
  const handlerEnd = source.indexOf(
    "messenger.runtime.onMessage.addListener(requestHandler)",
    handlerStart,
  )
  const scrollStart = source.indexOf("function calculateScrollPercentage(")
  const scrollEnd = source.indexOf(
    "const clearCurrentlyScrolling =",
    scrollStart,
  )
  const context = vm.createContext({})
  vm.runInContext(
    `${source.slice(handlerStart, handlerEnd)}\n${source.slice(scrollStart, scrollEnd)}`,
    context,
  )
  assert.equal(context.requestHandler({ action: "unrelated-action" }), false)
  assert.equal(context.calculateScrollPercentage(null), 0)
  assert.equal(
    context.calculateScrollPercentage({
      scrollHeight: 500,
      clientHeight: 500,
      scrollTop: 0,
    }),
    0,
  )
  assert.equal(
    context.calculateScrollPercentage({
      scrollHeight: 1000,
      clientHeight: 500,
      scrollTop: 250,
    }),
    0.5,
  )
})

test("autoEmoji destroy resets instance so re-init creates a new Textcomplete", async () => {
  const source = await read("extension/auto-emoji.js")
  let created = 0
  let destroyed = 0
  const context = vm.createContext({
    document: {
      body: { appendChild() {} },
      querySelector: () => ({}),
    },
    Textcomplete: {
      ContenteditableEditor: class {},
      Textcomplete: class {
        constructor() {
          created += 1
          this.dropdown = { el: { setAttribute() {} } }
          this.el = {}
        }
        destroy() {
          destroyed += 1
        }
      },
    },
  })
  vm.runInContext(`${source}\nglobalThis.__autoEmoji = autoEmoji`, context)

  const destroyFirst = context.__autoEmoji.init()
  destroyFirst()
  const destroySecond = context.__autoEmoji.init()
  destroySecond()

  assert.equal(created, 2)
  assert.equal(destroyed, 2)
})

test("getLanguage normalizes BCP-47 hyphen tags and falls back to primary subtag", async () => {
  const source = await read("extension/async_utils.mjs")
  const langsStart = source.indexOf("const LANGS = [")
  const fnEnd = source.indexOf("export function getMessage(", langsStart)
  const snippet = source
    .slice(langsStart, fnEnd)
    .replace("export async function getLanguage", "async function getLanguage")

  const runWith = async (accepted) => {
    const context = vm.createContext({
      messenger: { i18n: { getAcceptLanguages: async () => accepted } },
    })
    vm.runInContext(snippet, context)
    return await context.getLanguage()
  }

  assert.equal(await runWith(["zh-CN", "en-US"]), "zh_CN")
  assert.equal(await runWith(["pt-BR"]), "pt_BR")
  assert.equal(await runWith(["de-DE"]), "de")
  assert.equal(await runWith(["sv-SE"]), "en")
})

test("renderer, options, and experiments include reviewed reliability fixes", async () => {
  const [
    markdownRenderSource,
    optionsStorageSource,
    optionsSource,
    parentSource,
    notificationSource,
    preferencesSource,
  ] = await Promise.all([
    read("extension/markdown-render.js"),
    read("extension/options/options-storage.js"),
    read("extension/options/options.js"),
    read("extension/experiments/customui/parent.js"),
    read("extension/experiments/notificationbar/implementation.js"),
    read("extension/experiments/preferences.js"),
  ])

  assert.match(markdownRenderSource, /const nextMarked = new Marked\(\)/)
  assert.doesNotMatch(optionsStorageSource, /^const defaultMainCSS = await /m)
  assert.match(optionsStorageSource, /async function ensureDefaultMainCSS/)
  assert.match(optionsSource, /await resetMarked\(\)\s+await handleInput\(\)/)
  assert.match(parentSource, /attributeFilter: \["src"\]/)
  assert.match(parentSource, /clearTimeout\(resizeContextTimer\)/)
  assert.match(notificationSource, /if \(!this\.context\)/)
  assert.match(
    preferencesSource,
    /getLegacyPref\(\s*`\$\{BASE_PREF_NAME\}\$\{identityStr\}\$\{PREF_REPLY_POS\}`\s*,\s*null\s*,\s*false/,
  )
})

test("background onMessage accepts set-composeaction messages from CustomUI with explicit tabId", async () => {
  const source = await read("extension/backgroundscript.js")
  const start = source.indexOf("messenger.runtime.onMessage.addListener(")
  const end = source.indexOf("async function getOptionValue(", start)
  let listener
  const iconCalls = []
  const context = vm.createContext({
    messenger: {
      runtime: {
        onMessage: {
          addListener(fn) {
            listener = fn
          },
        },
      },
      composeAction: {
        setIcon: async (options) => {
          iconCalls.push(options)
          return "ok"
        },
      },
    },
  })
  vm.runInContext(source.slice(start, end), context)

  const response = await listener(
    { action: "set-composeaction-purple", tabId: 42 },
    {},
  )
  assert.equal(response, "ok")
  assert.equal(iconCalls.length, 1)
  assert.equal(iconCalls[0].tabId, 42)
  assert.equal(listener({ action: "set-composeaction-purple" }, {}), false)
})
