/**
 * prepack 버전 확인(scripts/check-dist-version.mjs)이 표준출력을 비워 두는지 시험한다.
 * npm 은 lifecycle 스크립트 출력을 `npm pack --json` 의 표준출력에 섞으므로, 한 줄이라도 쓰면
 * 그 JSON 을 읽는 scripts/pack-offline.mjs(폐쇄망 반입 번들)가 JSON.parse 에서 멈춘다.
 * 실제 dist 대신 임시 디렉터리에 스크립트와 가짜 package.json·dist 를 두고 돌린다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("../scripts/check-dist-version.mjs", import.meta.url))

function runInFakeRoot(pkgVersion: string, distVersion: string, omittedAsset?: string) {
  const root = mkdtempSync(join(tmpdir(), "kordoc-check-dist-"))
  try {
    mkdirSync(join(root, "scripts"))
    mkdirSync(join(root, "dist", "untack"), { recursive: true })
    for (const asset of ["untack-worker.mjs", "untack/untack.mjs", "untack/spreadsheet.mjs", "untack/untack_binary.wasm.br"]) {
      if (asset !== omittedAsset) writeFileSync(join(root, "dist", asset), "")
    }
    copyFileSync(new URL("../scripts/cell-assets.mjs", import.meta.url), join(root, "scripts", "cell-assets.mjs"))
    copyFileSync(script, join(root, "scripts", "check-dist-version.mjs"))
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fake", version: pkgVersion, type: "module" }))
    writeFileSync(join(root, "dist", "cli.js"), `console.log(${JSON.stringify(distVersion)})\n`)
    writeFileSync(join(root, "dist", "index.js"), `export const VERSION = ${JSON.stringify(distVersion)}\n`)
    return spawnSync(process.execPath, [join(root, "scripts", "check-dist-version.mjs")], { encoding: "utf8" })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("check-dist-version: npm pack --json 을 깨지 않는다", () => {
  it("버전이 같으면 통과하고 표준출력은 비운다(확인 줄은 표준오류로)", () => {
    const res = runInFakeRoot("1.2.3", "1.2.3")
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout, "")
    assert.match(res.stderr, /dist version 1\.2\.3/)
  })

  it("Cell8 런타임이 빠지면 실패하고 표준출력은 비운다", () => {
    const res = runInFakeRoot("1.2.3", "1.2.3", "untack/untack_binary.wasm.br")
    assert.equal(res.status, 1)
    assert.equal(res.stdout, "")
    assert.match(res.stderr, /untack_binary\.wasm\.br/)
  })

  it("버전이 다르면 실패하고 표준출력은 비운다", () => {
    const res = runInFakeRoot("1.2.3", "1.2.2")
    assert.equal(res.status, 1)
    assert.equal(res.stdout, "")
    assert.match(res.stderr, /1\.2\.2/)
  })
})
