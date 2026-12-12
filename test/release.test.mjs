import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"

test("GitHub update manifest matches the release XPI", async () => {
  const root = "https://github.com/vrpolice/markdown-here-revival/releases"
  const file = "markdown-here-revival.xpi"
  const [source, metadata, bytes] = await Promise.all([
    readFile("extension/manifest.json", "utf8"),
    readFile("web-ext-artifacts/updates.json", "utf8"),
    readFile(`web-ext-artifacts/${file}`),
  ])
  const {
    version,
    browser_specific_settings: { gecko },
  } = JSON.parse(source)
  assert.equal(gecko.id, "markdown-here-revival@vrpolice.github.io")
  assert.equal(gecko.update_url, `${root}/latest/download/updates.json`)
  assert.deepEqual(JSON.parse(metadata).addons[gecko.id].updates, [
    {
      version,
      update_link: `${root}/download/v${version}/${file}`,
      update_hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      applications: {
        gecko: {
          strict_min_version: gecko.strict_min_version,
          strict_max_version: gecko.strict_max_version,
        },
      },
    },
  ])
})
