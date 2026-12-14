/**
 * 65차 리뷰 gen-setext-1: 4.25.83 의 setext 제목 처리로 "---" 바로 위 줄이 엉뚱하게 장 제목이 됐다. 보고서는 "Ⅰ" 장 띠, 기안문은 "1." 항목이 되고
 * "<center>2026년 12월</center>" 은 꺾쇠까지 찍혔다. 문서 맨 앞 YAML 머리말도 제목과 장이 됐다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

const kinds = (md: string) => parseMarkdownToBlocks(md).map((b) => [b.type, b.text ?? ""])

for (const line of [
  "<center>2026년 12월</center>", "<right>○○구청장</right>", "※ 문의: 02-000-0000", "![로고](logo.png)", "□ 추진 배경", "ㅇ 세부 내용",
  "위와 같이 보고합니다.", "회신하여 주시기 바랍니다.  끝.",
]) {
  test(`「${line}」 바로 아래 --- 는 가로줄`, () => {
    assert.deepEqual(kinds(`# 안내문\n\n${line}\n---\n본문입니다.\n`), [["heading", "안내문"], ["paragraph", line], ["hr", ""], ["paragraph", "본문입니다."]])
  })
}

test("여러 줄 문단 아래 --- 는 끝줄만 제목으로 만들지 않는다", () => {
  assert.deepEqual(kinds("이 문서는 여러 줄로 쓴\n한 문단의 끝줄\n---\n본문\n"), [["paragraph", "이 문서는 여러 줄로 쓴"], ["paragraph", "한 문단의 끝줄"], ["hr", ""], ["paragraph", "본문"]])
})

test("한 줄 제목 아래 ---·===·-- 는 종전대로 제목", () => {
  assert.deepEqual(parseMarkdownToBlocks("문서 제목\n===\n\n추진 배경\n---\n\n1.5 개요\n--\n").map((b) => [b.type, b.level, b.text]),
    [["heading", 1, "문서 제목"], ["heading", 2, "추진 배경"], ["heading", 2, "1.5 개요"]])
})

test("맨 앞 YAML 머리말은 본문이 아니다", async () => {
  const md = "---\ntitle: 계획서\ndate: 2026-12-14\ntags:\n  - 보고\n---\n\n# 안내문\n\n본문입니다.\n"
  assert.deepEqual(kinds(md), [["heading", "안내문"], ["paragraph", "본문입니다."]])
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: { preset: "report" } }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  assert.ok(!/계획서|2026-12-14|Ⅰ/.test(sec.replace(/<[^>]+>/g, "")))
})

test("맨 앞 가로줄 사이 글은 머리말이 아니면 남긴다", () => {
  assert.ok(kinds("---\n공고문\n\n모집 기간: 2026. 12. 1.\n---\n본문\n").some(([, t]) => t === "공고문"))
  assert.ok(kinds("---\n일시: 12. 1.\n장소: 대강당\n---\n").some(([, t]) => t === "장소: 대강당"))
})

test("맨 앞 가로줄 사이가 제목·목록·들여 쓴 글뿐이면 머리말이 아니라 본문이다", () => {
  for (const body of ["# 2026년 업무계획", "- 첫째 사항\n- 둘째 사항", "  안내 말씀", "Date: 2026\n# 제목"]) {
    const got = kinds(`---\n${body}\n---\n\n본문\n`).map(([, t]) => t).join(" ")
    for (const w of body.replace(/^(?:[-#]| )+/gm, "").split("\n")) assert.ok(got.includes(w.trim()), `${body}: ${got}`)
  }
})

test("날짜 줄 아래 --- 는 가로줄", () => {
  for (const d of ["2026. 12. 14.", "2026. 12. 14.(월)"]) assert.deepEqual(kinds(`# 보고서\n\n${d}\n---\n본문\n`), [["heading", "보고서"], ["paragraph", d], ["hr", ""], ["paragraph", "본문"]])
})
