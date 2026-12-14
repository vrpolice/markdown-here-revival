import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import vm from "node:vm"

// Isolate the migrations from the extension storage singleton.
const source = await readFile(
  new URL("../../extension/options/options_migration.js", import.meta.url),
  "utf8",
)
const removed = []
const messenger = {
  runtime: { getPlatformInfo: async () => ({ os: "mac" }) },
  storage: {
    sync: {
      get: async () => ({ hotkey: { key: "M" }, future: 1 }),
      remove: async (keys) => removed.push(...keys),
    },
  },
}
const migrations = vm.createContext({ window: { messenger }, messenger })
vm.runInContext(
  source.replace(/^import .*$/gm, "").replace(/^export /gm, ""),
  migrations,
)

test("an unavailable default stylesheet cannot overwrite existing settings", async () => {
  assert.equal(
    await migrations.migrate_MainCSS({ "main-css": null }, { "main-css": "" }),
    null,
  )
})

test("a legacy enabled math renderer resolves to the configured renderer", async () => {
  const changes = await migrations.migrate_mathRenderer2(
    { "math-renderer": "enabled" },
    { "math-renderer": "texzilla" },
  )
  assert.equal(changes["math-renderer"], "texzilla")
  assert.equal(changes["math-renderer-enabled"], true)
})

test("migration protects custom shortcuts and unknown keys from newer versions", async () => {
  const defaults = { "hotkey-input": "MacCtrl+Command+M" }
  assert.equal(
    await migrations.migrate_oldHotKey({ "hotkey-input": "Alt+M" }, defaults),
    null,
  )
  await migrations.migrate_removeUnused({}, defaults)
  assert.deepEqual(removed, ["hotkey"])
})
