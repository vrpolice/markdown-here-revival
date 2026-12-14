/*
 * Copyright JFX 2021
 * MIT License
 */

import { getHljsStyles, sha256Digest } from "../async_utils.mjs"
import { collectLegacyOptionChanges } from "./options-migration-helpers.mjs"
// Sha256 Checksums for old versions of default.css
const OLD_CSS_SUMS = [
  // Test checksum
  "0458194d90138a76c11aeba3eda0aa8aece27f467104c314cdb5e0376a9d7b8c",
  // 3.0.1
  "bb5a0fd030d27ce58011d9250524c83f2cf1242b07f874496b394a7ea02c49c2",
  // 3.1.0
  "72706d3e07c403c35688760180a753552af05c4ed2d5d1906dbf89b5c649342a",
  // 3.2.0
  "fae130ec03db946b335675757ba8db507a9e4b0b2303aae0f6953945b03f7069",
  // 3.3.1
  "67f46b9488904c869638c6f9fc2ea04d1046b5efa1115fec186a327c13a7ea96",
  // 3.5.0
  "807ddb7e46507d2a3b4e69614db057692a1dbc9e2af10d42848035020986c526",
  // 3.999.17
  "2dfd2ecbf89f60805829a9ebbc7506324242dba94c21dced5419395cba646918",
  // 3.999.20
  "9a35df2a345ea9a92cdbe0b6660d47a0dc5a88b096890a34d1e4388ea813e59c",
  // 4.0.3 (pre-business-style)
  "4ce7f019d49a86b7ec733997a70529dae901f069d011543debbdbb1f0e0a5798",
]

// Checksum of the current version of default.css
// 4.0.15 (professional business style)
const DEFAULT_CSS_SUM =
  "da24c3d2c7f476579cd47c48fad152b1b3a5407b17906af4c0bfacc09e5eb55c"

export function testCssSum(checksum) {
  // Checks the default.css checksum to ensure the above are correct
  // First verify it's not in OLD_CSS_SUMS
  if (OLD_CSS_SUMS.includes(checksum)) {
    throw new Error(
      `default.css checksum ${checksum} is in OLD_CSS_SUMS when it should not be!`,
    )
  }
  if (checksum !== DEFAULT_CSS_SUM) {
    throw new Error(
      `default.css checksum ${checksum} does not match DEFAULT_CSS_SUM ${DEFAULT_CSS_SUM}!`,
    )
  }
  return true
}

function getExtStorage() {
  return window.messenger?.storage?.sync || null
}

export async function migrate_oldHotKey(options, defaults) {
  const extStorage = getExtStorage()
  if (!extStorage) {
    return null
  }
  let platformInfo = await messenger.runtime.getPlatformInfo()
  let old_hotkey = await extStorage.get("hotkey")
  old_hotkey = old_hotkey["hotkey"]
  let isMac = Boolean(platformInfo["os"] === "mac")
  if (
    options["hotkey-input"] !== defaults["hotkey-input"] &&
    options["hotkey-input"]
  ) {
    return null
  }
  if (old_hotkey !== undefined && old_hotkey !== "") {
    // Might not be JSON encoded?
    try {
      old_hotkey = JSON.parse(old_hotkey)
      // eslint-disable-next-line no-unused-vars
    } catch (ex) {
      // do nothing, leave the value as-is
    }
    if (
      !old_hotkey ||
      typeof old_hotkey !== "object" ||
      typeof old_hotkey.key !== "string" ||
      old_hotkey.key === ""
    ) {
      return null
    }
    let key_combo = []
    if (old_hotkey.shiftKey) {
      key_combo.push("Shift")
    }
    if (old_hotkey.ctrlKey) {
      if (isMac) {
        key_combo.push("MacCtrl")
      } else {
        key_combo.push("Ctrl")
      }
    }
    if (old_hotkey.altKey) {
      key_combo.push("Alt")
    }
    key_combo.push(old_hotkey.key)

    const hotkey_str = key_combo.join("+")
    if (hotkey_str !== defaults["hotkey-input"]) {
      return { "hotkey-input": hotkey_str }
    }
  }
  return null
}

export async function migrate_oldOptions(options, defaults) {
  const oldOptionKeys = [
    "math-enabled",
    "gfm-line-breaks-enabled",
    "main-css",
    "math-value",
  ]
  const extStorage = getExtStorage()
  if (!extStorage) {
    return null
  }
  const oldOptions = await extStorage.get(oldOptionKeys)
  return collectLegacyOptionChanges(options, defaults, oldOptions)
}

export async function migrate_syntaxCSS(options, defaults) {
  const syntax_css_available = await getHljsStyles()
  const syntax_values = Object.values(syntax_css_available)
  const syntax_css = options["syntax-css"]
  if (syntax_values.indexOf(syntax_css) === -1) {
    console.log(
      `Invalid Highlightjs CSS detected. Resetting to ${defaults["syntax-css"]}`,
    )
    return { "syntax-css": defaults["syntax-css"] }
  }
  return null
}

export async function migrate_badMathValue(options, defaults) {
  // The math formula img code gets escaped too many times
  let math_value = options["math-value"]
  if (typeof math_value === "string" && math_value[0] === '"') {
    console.log("Unescaping math-value to fix math rendering")
    try {
      while (typeof math_value === "string" && math_value[0] === '"') {
        math_value = JSON.parse(math_value)
      }
      if (typeof math_value !== "string") {
        return { "math-value": defaults["math-value"] }
      }
      return { "math-value": math_value }
    } catch {
      return { "math-value": defaults["math-value"] }
    }
  }
  return null
}

export async function migrate_MainCSS(options, defaults) {
  // Fix empty CSS caused by race condition (v4.0.15 regression)
  if (
    typeof options["main-css"] !== "string" ||
    options["main-css"].trim() === ""
  ) {
    if (!defaults["main-css"]) {
      // The default stylesheet failed to load; keep whatever is stored
      // instead of persisting an empty value over a good one.
      return null
    }
    console.log("main-css is empty, resetting to default.")
    return { "main-css": defaults["main-css"] }
  }
  let sha256 = await sha256Digest(options["main-css"])
  if (sha256 !== DEFAULT_CSS_SUM) {
    if (OLD_CSS_SUMS.includes(sha256)) {
      if (!defaults["main-css"]) {
        return null
      }
      console.log("Updating main-css to current default.")
      return { "main-css": defaults["main-css"] }
    }
  }
  return null
}

export async function migrate_setLastVersion(options) {
  const thisVersion = messenger.runtime.getManifest().version
  if (options["last-version"] !== thisVersion) {
    console.log(`Setting last-version: ${thisVersion}`)
    return { "last-version": thisVersion }
  }
  return null
}

export async function migrate_removeUnused(options, defaults) {
  // Only retire known legacy keys, not settings introduced by newer builds.
  const legacy = ["hotkey", "math-enabled", "smart-quotes-enabled"]
  const storage = getExtStorage()
  if (storage) {
    const stored = await storage.get(legacy)
    const obsolete = legacy.filter((key) => key in stored && !(key in defaults))
    if (obsolete.length) await storage.remove(obsolete)
  }
  return null
}

export async function migrate_smartReplacements(options, defaults) {
  if (options["smart-quotes-enabled"] !== undefined) {
    return { "smart-replacements-enabled": options["smart-quotes-enabled"] }
  }
  return null
}

export async function migrate_mathRenderer(options, defaults) {
  if (options["math-enabled"] === true) {
    return { "math-renderer": "texzilla" }
  }
  return null
}
export async function migrate_mathRenderer2(options, defaults) {
  if (options["math-renderer"] === "disabled") {
    return {
      "math-renderer-enabled": false,
      "math-renderer": defaults["math-renderer"],
    }
  } else if (options["math-renderer"] === "enabled") {
    return {
      "math-renderer-enabled": true,
      "math-renderer": defaults["math-renderer"],
    }
  }
  return null
}

export async function migrate_macHotkeys(options, defaults) {
  if (navigator.platform === "MacIntel") {
    if (options["hotkey-input"] === "Ctrl+Alt+M") {
      return { "hotkey-input": defaults["hotkey-input"] }
    }
  }
  return null
}

export async function migrate_mathCodecogs(options, defaults) {
  const rv = {}
  if (
    options["math-value"]?.indexOf("chart.googleapis.com") >= 0 ||
    options["math-value"]?.indexOf("www.example.com") >= 0
  ) {
    rv["math-value"] = defaults["math-value"]
  }
  if (options["math-renderer"] === "gchart") {
    rv["math-renderer"] = "codecogs"
  }
  if (Object.values(rv).length > 0) {
    return rv
  }
  return null
}
