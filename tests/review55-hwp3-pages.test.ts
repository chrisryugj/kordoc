/**
 * 55차 리뷰: HWP 3.x 는 pages 옵션을 조용히 무시했다(파서에 쪽 처리가 없고 쪽 수·블록 쪽 번호도 없어 "범위가 문서 쪽과 겹치지 않음"
 * 경고도 나오지 않는다). pages:"2" 가 문서 전체를 경고 없이 돌려주고 MCP parse_pages 는 "범위: 2" 를 달아 전체를 냈다.
 * DOCX 쪽 정보 없음과 같이 PAGE_BOUNDARY_APPROXIMATE 로 알린다(출력 글은 그대로).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "../src/index.js"
import { buildHwp3, PREAMBLE, list, para } from "./review51-hwp3.js"
import { call, withRoot } from "./review46-mcp.js"

/** ASCII 글 조각(조합형 문자 스트림은 ASCII 만 그대로 쓴다) */
const text = (s: string) => {
  const bytes = Buffer.alloc(s.length * 2)
  ;[...s].forEach((c, i) => bytes.writeUInt16LE(c.charCodeAt(0), i * 2))
  return { bytes, hchars: s.length }
}
const doc = () => buildHwp3(Buffer.concat([PREAMBLE, list(para(text("first paragraph")), para(text("second paragraph")))]))

test("parse(HWP3, pages): 쪽 범위를 적용하지 못했다고 알리고 글은 그대로", async () => {
  const all = await parse(doc())
  const p2 = await parse(doc(), { pages: "2" })
  assert.ok(all.success && p2.success && p2.fileType === "hwp3")
  assert.equal(p2.markdown, all.markdown)
  assert.ok(p2.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE" && /HWP 3/.test(w.message)), JSON.stringify(p2.warnings))
  assert.ok(!all.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"))
})

test("MCP parse_pages(HWP3): 쪽 정보 없음과 이어 읽는 길을 알린다", async () => {
  await withRoot(async root => {
    const p = join(root, "옛문서.hwp")
    await writeFile(p, Buffer.from(doc()))
    const r = await call("parse_pages", { file_path: p, pages: "2" })
    assert.ok(!r.isError, r.text)
    assert.match(r.text, /쪽 정보 없음/)
    assert.match(r.text, /second paragraph/)
  })
})
