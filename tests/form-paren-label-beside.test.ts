/**
 * 괄호 설명이 있는 칸 이름("성명(법인명)")으로 채울 때 옆 칸이 값 자리가 아닌 서식 — 마크다운·HWPX 재생성 경로(fillFormFields)와 원본 보존 경로(fillHwpx)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, parseHwpx, fillFormFields, fillHwpx, blocksToMarkdown } from "../src/index.js"

async function both(rows: string[], values: Record<string, string>) {
  const buffer = await markdownToHwpx(["<table>", ...rows, "</table>"].join("\n"))
  const parsed = await parse(buffer.slice(0), { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
  assert.ok(parsed.success)
  const ir = fillFormFields(parsed.blocks, values), px = await fillHwpx(buffer, values), again = await parseHwpx(px.buffer)
  assert.ok(again.success)
  return [{ name: "재생성", r: ir, md: blocksToMarkdown(ir.blocks) }, { name: "원본 보존", r: px, md: again.markdown }]
}

describe("괄호 설명이 있는 칸 이름의 옆 칸", () => {
  it("옆 칸이 괄호 설명이 있는 다음 항목 이름이면 덮지 않는다", async () => {
    for (const { name, md } of await both([
      "<tr><td>성명(법인명)</td><td>생년월일(사업자 또는 법인등록번호)</td></tr>",
      "<tr><td>주소(영업소)</td><td>서울특별시 종로구 1</td></tr>",
    ], { 성명: "가온상사", 주소: "부산광역시 중구 2" })) {
      assert.match(md, /생년월일\(사업자 또는 법인등록번호\)/, name)
      assert.match(md, /부산광역시 중구 2/, name)
      assert.doesNotMatch(md, /종로구 1/, name)
    }
  })

  it("괄호 안 빈칸에 값을 쓴 칸의 옆 칸은 채우지 않는다", async () => {
    for (const { name, r, md } of await both([
      "<tr><td>전화번호(    )</td><td>팩스번호(    )</td><td>/</td><td>공개 구분</td></tr>",
      "<tr><td>성명</td><td></td><td>비고</td><td></td></tr>",
    ], { 팩스번호: "02-000-0001", 전화번호: "02-000-0002" })) {
      assert.match(md, /팩스번호\(02-000-0001\)/, name)
      assert.equal(md.split("02-000-0001").length - 1, 1, name)
      assert.equal(md.split("02-000-0002").length - 1, 1, name)
      assert.equal(r.filled.length, 2, name)
    }
  })

  it("단위 괄호로 끝나는 열 머리가 나란하면 옆 머리를 덮지 않고 알린다", async () => {
    for (const { name, r, md } of await both([
      "<tr><td>공동구매 총 가구수</td><td>소화기(개)</td><td>경보형 감지기(개)</td><td></td></tr>",
      "<tr><td>12</td><td>3</td><td>4</td><td>5</td></tr>",
    ], { 소화기: "7" })) {
      assert.match(md, /경보형 감지기\(개\)/, name)
      assert.ok(r.warnings?.some(w => w.includes("소화기")), name)
    }
  })

  it("괄호로 끝나는 원래 값은 이름이 아니므로 새 값으로 바꾼다", async () => {
    for (const { name, md } of await both([
      "<tr><td>제목</td><td>상장번호 알림(창의행정상 제안부문)</td></tr>",
      "<tr><td>대표자(성명)</td><td>김하늘(金하늘)</td></tr>",
    ], { 제목: "회의 결과 알림", 대표자: "이서연" })) {
      assert.match(md, /회의 결과 알림/, name)
      assert.match(md, /이서연/, name)
      assert.doesNotMatch(md, /상장번호|김하늘/, name)
    }
  })
})
