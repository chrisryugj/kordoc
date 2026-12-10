/**
 * 56차 리뷰: CLI·API 입력
 *  - CLI 루트 변환(kordoc 파일)은 마크다운 출력에서 result.warnings 를 어디에도 보이지 않았다(쪽 범위 불일치·PARTIAL_PARSE·TRUNCATED_TABLE).
 *    to-hwpx 는 stderr 로 보인다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { pptx, pptxSp } from "./review56-ooxml-xls.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf8", timeout: 60_000 })

test("CLI 마크다운 출력은 parse 경고를 stderr 에 한 줄씩 보인다(종료 코드 0 그대로)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r56-"))
  try {
    const file = join(dir, "a.pptx")
    writeFileSync(file, Buffer.from(await pptx({ spTree: pptxSp("<a:p><a:r><a:t>본문</a:t></a:r></a:p>") })))
    const md = run([file, "-p", "3"])
    assert.equal(md.status, 0, md.stderr)
    assert.match(md.stderr, /⚠️ a\.pptx: 요청한 쪽 범위\(3\)가 문서 쪽\(1~1\)과 겹치지 않습니다 \(PARTIAL_PARSE\)/, md.stderr)
    // --silent 는 조용히, JSON 은 warnings 로 실리고 stderr 에는 내지 않는다
    const silent = run([file, "-p", "3", "--silent"])
    assert.equal(silent.status, 0)
    assert.equal(silent.stderr, "")
    const json = run([file, "-p", "3", "--format", "json"])
    assert.equal(json.status, 0)
    assert.doesNotMatch(json.stderr, /⚠️/)
    assert.equal(JSON.parse(json.stdout).warnings[0].code, "PARTIAL_PARSE")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
