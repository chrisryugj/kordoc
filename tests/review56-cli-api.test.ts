/**
 * 56차 리뷰: CLI·API 입력
 *  - CLI 루트 변환(kordoc 파일)은 마크다운 출력에서 result.warnings 를 어디에도 보이지 않았다(쪽 범위 불일치·PARTIAL_PARSE·TRUNCATED_TABLE).
 *    to-hwpx 는 stderr 로 보인다
 *  - patchHwpx 에 ArrayBuffer 를 주면 TypeError(original.subarray). parse·openHwpxDocument 는 ArrayBuffer 를 받는다.
 *    편집본 undefined·세션 patchBlocks(null)·newText 숫자도 TypeError 로 던졌다
 *  - parse·형식별 함수가 tableFormat "bogus" 를 받고 기본 표로 냈다(CLI 는 거절)
 *  - parse 의 pages 에 숫자(1)를 주면 "요청한 쪽 범위(1)가 문서 쪽과 겹치지 않습니다" 로 있는 쪽을 빈 결과로 냈다(배열·문자열만 봤다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse, parsePptx, patchHwpx, patchHwp, openHwpxDocument } from "../src/index.js"
import { parsePageRange, firstPages, hasRequestedPagesAfter } from "../src/page-range.js"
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

test("parse pages 에 숫자를 주면 그 쪽 하나", async () => {
  const file = await pptx({ spTree: pptxSp("<a:p><a:r><a:t>본문</a:t></a:r></a:p>") })
  const r = await parse(file, { pages: 1 })
  assert.ok(r.success && r.markdown.includes("본문"), r.success ? JSON.stringify(r.warnings) : r.error)
  assert.ok(!(r.warnings ?? []).some(w => w.message.includes("겹치지 않")), JSON.stringify(r.warnings))
  const hml = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0"><P><TEXT><CHAR>첫 구역</CHAR></TEXT></P></SECTION><SECTION Id="1"><P><TEXT><CHAR>둘째 구역</CHAR></TEXT></P></SECTION></BODY></HWPML>').buffer
  const second = await parse(hml, { pages: 2 })
  assert.ok(second.success && second.markdown.includes("둘째 구역") && !second.markdown.includes("첫 구역"), second.success ? second.markdown : second.error)
  assert.deepEqual([...parsePageRange(3, 5)], [3])
  assert.deepEqual([...parsePageRange(9, 5)], [])
  assert.deepEqual(firstPages(4, 2), [4])
  assert.equal(hasRequestedPagesAfter(7, 5, 10), true)
  assert.equal(hasRequestedPagesAfter(3, 5, 10), false)
})

test("patchHwpx·patchHwp 는 ArrayBuffer 를 받고, 틀린 입력은 던지지 않고 PatchResult 로 거절", async () => {
  const buf = readFileSync(fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url)))
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  const md = await parse(ab, { layoutTables: "keep" })
  assert.ok(md.success)
  if (!md.success) return
  const edited = md.markdown.replace(/[가-힣]{2}/, "바뀐")
  assert.notEqual(edited, md.markdown)
  const fromAb = await patchHwpx(ab, edited)
  const fromU8 = await patchHwpx(new Uint8Array(buf), edited)
  assert.ok(fromAb.success && fromU8.success, fromAb.error)
  assert.equal(fromAb.applied, fromU8.applied)
  assert.ok(fromAb.applied > 0)
  assert.deepEqual(fromAb.data, fromU8.data)
  const viaHwp = await patchHwp(ab, edited)
  assert.ok(viaHwp.success && viaHwp.applied === fromU8.applied, viaHwp.error)
  const noMd = await patchHwpx(ab, undefined as unknown as string)
  assert.equal(noMd.success, false)
  assert.match(noMd.error ?? "", /문자열/)
  const bad = await patchHwpx("x.hwpx" as unknown as Uint8Array, edited)
  assert.equal(bad.success, false)
  assert.match(bad.error ?? "", /Uint8Array/)
})

test("세션 patchBlocks: null·숫자 newText 는 던지지 않고 거절·건너뜀", async () => {
  const buf = readFileSync(fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url)))
  const s = await openHwpxDocument(new Uint8Array(buf))
  const nul = await s.patchBlocks(null as never)
  assert.equal(nul.success, false)
  assert.match(nul.error ?? "", /배열/)
  const at = s.blocks.findIndex(b => b.type === "paragraph")
  assert.ok(at >= 0)
  const num = await s.patchBlocks([{ blockIndex: at, newText: 5 as unknown as string }, { blockIndex: at, newText: "바뀐 글" }])
  assert.ok(num.success, num.error)
  assert.equal(num.applied, 1)
  assert.ok(num.skipped.some(k => k.reason.includes("편집 형식 오류")), JSON.stringify(num.skipped))
  const cells = await s.patchBlocks([{ blockIndex: at, cells: [{ row: 0, col: 0, text: 7 as unknown as string }] }])
  assert.ok(cells.skipped.some(k => k.reason.includes("편집 형식 오류")), JSON.stringify(cells.skipped))
})

test("parse·형식별 함수는 모르는 tableFormat 을 거절한다(gfm·지정 안 함은 그대로)", async () => {
  const file = await pptx({ spTree: pptxSp("<a:p><a:r><a:t>본문</a:t></a:r></a:p>") })
  for (const r of [await parse(file, { tableFormat: "bogus" as never }), await parsePptx(file, { tableFormat: "bogus" as never })]) {
    assert.equal(r.success, false)
    assert.match(r.success ? "" : r.error, /지원하지 않는 표 형식: bogus/)
  }
  assert.ok((await parse(file, { tableFormat: "gfm" })).success)
  assert.ok((await parse(file, { tableFormat: undefined })).success)
})
