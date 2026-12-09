/**
 * 52차 리뷰: CLI to-hwpx 가 구역 글이 빠진 변환본을 말없이 성공(exit 0)으로 내던 것. 경고를 보이고 부분 실패 종료 코드 2
 * (patch·redact 와 같은 규칙: 실패 1 이 우선)
 */
import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, existsSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { brokenSecondSectionDoc, packHwp5, para, utf16 } from "./review52-h2x.js"

const dir = mkdtempSync(join(tmpdir(), "kordoc-r52-h2x-"))
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, ...args], { encoding: "utf8", timeout: 60000 })
after(() => rmSync(dir, { recursive: true, force: true }))

describe("52차 CLI to-hwpx: 빠진 내용", () => {
  it("구역 하나를 읽지 못한 변환본은 경고를 보이고 종료 코드 2, --json 에 partial", () => {
    const src = join(dir, "깨진구역.hwp")
    writeFileSync(src, brokenSecondSectionDoc())
    const a = run(["to-hwpx", src, "-o", join(dir, "a.hwpx")])
    assert.equal(a.status, 2, a.stderr)
    assert.match(a.stderr, /⚠️ 섹션 2 파싱 실패/)
    assert.ok(existsSync(join(dir, "a.hwpx")), "읽은 구역까지는 쓴다")
    const b = run(["to-hwpx", src, "-o", join(dir, "b.hwpx"), "--json"])
    assert.equal(b.status, 2)
    const j = JSON.parse(b.stdout)
    assert.equal(j.partial, true)
    assert.ok(j.warnings.some((w: string) => w.startsWith("섹션 2 파싱 실패")), b.stdout)
  })

  it("온전한 문서는 종전대로 0, 일괄 변환에서 실패가 있으면 1 이 우선", () => {
    const ok = join(dir, "온전.hwp")
    writeFileSync(ok, packHwp5([para(utf16("본문"))]))
    assert.equal(run(["to-hwpx", ok, "-o", join(dir, "ok.hwpx")]).status, 0)
    const root = join(dir, "일괄")
    mkdirSync(root)
    writeFileSync(join(root, "가.hwp"), brokenSecondSectionDoc())
    writeFileSync(join(root, "나.hwp"), packHwp5([para(utf16("본문"))]))
    const partial = run(["to-hwpx", root, "--json"])
    assert.equal(partial.status, 2, partial.stderr)
    assert.deepEqual((({ converted, failed, partial: p }) => [converted, failed, p])(JSON.parse(partial.stdout)), [2, 0, 1])
    const mixed = join(dir, "섞임")
    mkdirSync(mixed)
    writeFileSync(join(mixed, "가.hwp"), brokenSecondSectionDoc())
    writeFileSync(join(mixed, "다.hwp"), "HWP 아님")
    const failed = run(["to-hwpx", mixed, "--json"])
    assert.equal(failed.status, 1, failed.stderr)
    assert.deepEqual((({ failed: f, partial: p }) => [f, p])(JSON.parse(failed.stdout)), [1, 1])
  })
})
