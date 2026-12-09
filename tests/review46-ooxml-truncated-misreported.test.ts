/**
 * 재현: 끝(중앙 디렉터리)만 잘린 DOCX·PPTX·XLSX 는 inspectZipFormat(detect.ts 167~190행)이 JSZip 실패 뒤 "unknown" 을 내고,
 * parse.ts 143행이 HWPX 로 보내 "손상된 HWPX에서 섹션 데이터를 복구할 수 없습니다"·fileType "hwpx" 로 실패한다.
 * 지역 헤더 이름(word/document.xml 등)은 그대로 남아 있다. 사용자에게는 잘못된 형식·원인이 보인다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, makePptx, makeXlsx, pSlide, pTextBox, inlineCell, p } from "./review46-ooxml.js"

const cases = [
  ["docx", () => makeDocx(Array.from({ length: 50 }, (_, i) => p(`문단${i} `.repeat(30))).join(""))],
  ["pptx", () => makePptx([{ xml: pSlide(pTextBox("슬라이드")) }])],
  ["xlsx", () => makeXlsx([{ name: "S", rows: `<row r="1">${inlineCell("A1", "칸")}</row>` }])],
] as const

for (const [kind, make] of cases) {
  test(`결함: 끝 2% 가 잘린 ${kind} 가 HWPX 로 보고된다`, async () => {
    const buf = await make()
    const r = await parse(buf.subarray(0, Math.floor(buf.length * 0.98)))
    assert.equal(r.success, false)
    assert.equal(r.fileType, kind, `잘린 ${kind} 를 ${r.fileType} 로 보고했다`)
  })
}
