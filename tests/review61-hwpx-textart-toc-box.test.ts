/**
 * 61차 리뷰: HWPX 글상자 목차·글맵시·수식 캡션.
 * - 글상자 안 목차: 글상자 문단(extractDrawTextStory)은 목차 항목 표시(TOC_ENTRY_BLOCKS·tocTexts)를 하지 않아 글자 크기 휴리스틱
 *   (detectHwpxHeadings)이 목차 줄을 제목으로 올려 "## Ⅰ. 휴머노이드 생태계 육성 재정투자 1" 이 됐다
 *   (korea-kr-pairs2/156775776 "순 서" 쪽: rect > drawText 안 채움 탭 + 쪽 번호 줄)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { parse } from "../src/index.js"

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const TOC_DOC = new URL("../bench/corpus/korea-kr-pairs2/156775776_(★안건) 제2회 재정운용전략협의회 안건(배포).hwpx", import.meta.url)

test("글상자 안 목차 줄(채움 탭 + 쪽 번호)은 제목이 아니다", { skip: !existsSync(TOC_DOC) && "코퍼스 없음" }, async () => {
  const r = await parse(ab(readFileSync(TOC_DOC)))
  assert.ok(r.success)
  const lines = r.markdown.split("\n")
  const tocHeadings = lines.filter(l => /^#{1,6} [ⅠⅡⅢⅣⅤ]\. .*\s\d{1,3}$/.test(l))
  assert.deepEqual(tocHeadings, [])
  assert.ok(lines.some(l => /^Ⅰ\. 휴머노이드 생태계 육성 재정투자\s+1$/.test(l)), "목차 줄은 문단 글로 남는다")
})
