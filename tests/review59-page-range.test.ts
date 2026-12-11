/**
 * 59차 리뷰: parsePageRange 가 "a-b" 꼴이 아닌 조각을 parseInt 로 읽어 "1~3"·"1–3"(반각 대시)·"1-3쪽" 이 모두 경고 없이 1쪽만이었다
 * (parse pages·MCP parse_pages·render_document·crop_regions·CLI -p 공통). 물결표·반각 대시를 범위로 받고, 숫자 뒤 "쪽"·"페이지" 는 허용,
 * 그 밖의 글자가 남는 조각은 거절한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import * as pageRange from "../src/page-range.js"
import { renderDocument } from "../src/render/index.js"
import { call, withRoot } from "./review46-mcp.js"

const { parsePageRange, firstPages, hasRequestedPagesAfter, pageRangeError } = pageRange
const TIF =fileURLToPath(new URL("./fixtures/image-3page-g4.tif", import.meta.url))
const HWPX = fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url))

test("쪽 범위: 물결표·반각 대시·전각 물결표와 쪽 접미를 범위로 읽는다", () => {
  for (const spec of ["1~3", "1–3", "1～3", "1-3쪽", "1쪽-3쪽", "1 ~ 3 페이지", "1-2, 3쪽"]) {
    // 고치기 전: [1]
    assert.deepEqual([...parsePageRange(spec, 10)], [1, 2, 3], spec)
    assert.deepEqual(firstPages(spec, 8), [1, 2, 3], spec)
    assert.equal(hasRequestedPagesAfter(spec, 2, 10), true, spec)
    assert.equal(pageRangeError(spec), null, spec)
  }
  assert.deepEqual([...parsePageRange("5쪽", 10)], [5])
})

test("쪽 범위: 숫자 뒤 남는 글자가 있는 조각은 할 일을 적어 거절한다", () => {
  for (const spec of ["1-3abc", "첫쪽", "1.5", "3-", "1-3, x", "p3"]) {
    // 고치기 전: "1-3abc" 는 [1], "첫쪽"·"x" 는 말없이 버림
    assert.throws(() => parsePageRange(spec, 10), /쪽 범위 .*읽지 못했습니다\. "1-3, 5" 처럼/, spec)
    assert.match(pageRangeError(spec) ?? "", /읽지 못했습니다/, spec)
  }
  assert.match(pageRangeError("1, 3abc")!, /쪽 범위 "1, 3abc" 의 "3abc" 를 읽지 못했습니다/)
  // 숫자·배열·빈 글은 그대로
  assert.equal(pageRangeError(2), null)
  assert.equal(pageRangeError([1, 2]), null)
  assert.equal(pageRangeError(""), null)
})

test("parse: \"1~2\" 는 1·2쪽, \"1-2abc\" 는 success false", async () => {
  const buf = readFileSync(TIF)
  for (const pages of ["1~2", "1–2", "1-2쪽"]) {
    const r = await parse(buf, { ocr: false, pages })
    assert.ok(r.success, pages)
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 2], pages)
  }
  const bad = await parse(buf, { ocr: false, pages: "1-2abc" })
  assert.equal(bad.success, false)
  assert.match(bad.success ? "" : bad.error, /쪽 범위 "1-2abc" 를 읽지 못했습니다/)
})

test("renderDocument: 읽지 못한 쪽 범위는 렌더 전에 거절", async () => {
  await assert.rejects(renderDocument(readFileSync(HWPX), { format: "svg", pages: "1-3abc" }), /쪽 범위 "1-3abc" 를 읽지 못했습니다/)
})

test("MCP parse_pages·render_document·crop_regions 도 같은 규칙", async () => {
  await withRoot(async root => {
    const tif = join(root, "a.tif"), hwpx = join(root, "a.hwpx")
    copyFileSync(TIF, tif)
    copyFileSync(HWPX, hwpx)
    const ok = await call("parse_pages", { file_path: tif, pages: "1~2", ocr: false })
    assert.ok(!ok.isError, ok.text)
    assert.match(ok.text, /범위: 1~2/)
    const bad = await call("parse_pages", { file_path: tif, pages: "1-2쪽쪽", ocr: false })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /읽지 못했습니다/)
    for (const format of ["svg", "png"]) {
      const r = await call("render_document", { file_path: hwpx, format, pages: "1abc", output_path: join(root, `o.${format}`) })
      assert.equal(r.isError, true, r.text)
      assert.match(r.text, /쪽 범위 "1abc" 를 읽지 못했습니다/, format)
    }
    const crop = await call("crop_regions", { file_path: hwpx, output_dir: join(root, "crops"), pages: "1abc" })
    assert.equal(crop.isError, true, crop.text)
    assert.match(crop.text, /쪽 범위 "1abc" 를 읽지 못했습니다/)
  })
})

test("CLI -p \"1~2\" 는 범위로, \"1-2abc\" 는 실패", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-"))
  try {
    const file = join(dir, "a.tif")
    copyFileSync(TIF, file)
    const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf8", timeout: 60_000 })
    const ok = run([file, "-p", "1~2", "--format", "json", "--no-ocr"])
    assert.equal(ok.status, 0, ok.stderr)
    assert.deepEqual(JSON.parse(ok.stdout).blocks.map((b: { pageNumber: number }) => b.pageNumber), [1, 2])
    const bad = run([file, "-p", "1-2abc", "--no-ocr"])
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr + bad.stdout, /쪽 범위 "1-2abc" 를 읽지 못했습니다/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
