import { execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

test("CFB 읽기 모듈은 node_modules 없이 번들에서 불러올 수 있다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-cfb-bundle-"))
  try {
    const outfile = join(dir, "cfb-read.mjs")
    await build({
      entryPoints: [fileURLToPath(new URL("../src/hwp5/cfb-read.ts", import.meta.url))],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
    })
    execFileSync(process.execPath, [outfile], {
      cwd: dir,
      env: { ...process.env, NODE_PATH: "" },
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
