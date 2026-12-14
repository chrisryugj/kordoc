/**
 * 65차 리뷰: 양식 선택 상자(hp:checkBtn)·라디오 단추로 고르는 칸. 글이 개체에만 있어 서식 보존 채우기가 빈칸으로 보고 값을 상자 옆에 덧붙여
 * "☐ 공개☐ 비공개공개" 가 됐고 채웠다고 알렸다. 마크다운 채우기는 같은 칸을 고르기 칸으로 보고 덮지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillHwpx, markdownToHwpx, parse } from "../src/index.js"

const btn = (tag: string, cap: string): string => `<hp:${tag} caption="${cap}" value="UNCHECKED"><hp:sz width="8000" height="1000"/></hp:${tag}>`

async function doc(md: string, inner: string): Promise<ArrayBuffer> {
  const z = await JSZip.loadAsync(await markdownToHwpx(md))
  const sec = await z.file("Contents/section0.xml")!.async("text")
  assert.ok(sec.includes("<hp:t>자리</hp:t>"))
  z.file("Contents/section0.xml", sec.replace("<hp:t>자리</hp:t>", () => inner))
  return z.generateAsync({ type: "arraybuffer" })
}
const keepMd = async (b: ArrayBuffer): Promise<string> => {
  const r = await parse(b, { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

for (const tag of ["checkBtn", "radioBtn"]) for (const [where, md] of [
  ["옆", "| 공개여부 | 자리 |\n| --- | --- |\n| 성명 |  |\n"],
  ["아래", "| 번호 | 공개여부 | 비고 |\n| --- | --- | --- |\n|  | 자리 |  |\n"],
]) test(`${tag} 칸(${where})은 값을 덧붙이지 않고 unmatched 와 경고로 알린다`, async () => {
  const buf = await doc(md, btn(tag, "공개") + btn(tag, "비공개"))
  const before = await keepMd(buf)
  const r = await fillHwpx(buf, { 공개여부: "공개" })
  assert.equal(await keepMd(r.buffer), before)
  assert.deepEqual(r.filled, [])
  assert.deepEqual(r.unmatched, ["공개여부"])
  assert.match(r.warnings?.join() ?? "", /"공개여부" 의 값은 넣지 않았습니다.*공개 비공개.*선택 상자/)
})

test("같은 표의 빈칸은 전처럼 채운다", async () => {
  const r = await fillHwpx(await doc("| 공개여부 | 자리 |\n| --- | --- |\n| 성명 |  |\n", btn("checkBtn", "공개")), { 성명: "홍길동" })
  assert.equal(r.filled.length, 1)
  assert.match(await keepMd(r.buffer), /\| 성명 \| 홍길동 \|/)
})
