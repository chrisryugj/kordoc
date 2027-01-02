// 63차: 첨자 잔결함. (1) HWPX 첫 문단 첫 run 이 구역 정의(secPr)·단 정의(ctrl > colPr)와 첨자 글을 함께 나르면 파서가 그 run 을
// "글만 든 run" 이 아니라고 보아 다시 읽은 마크다운에 <sup> 가 빠졌다("<sup>주</sup> 주석" → "주 주석").
// (2) 서식 채우기가 □ 와 낱말 사이 빈칸 꼴("□ 신규"·"□<sup>주2)</sup> 신규")의 체크 칸을 못 채웠다(unmatched)
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillForm, markdownToHwpx, parse } from "../src/index.js"
import { makeSupHwpx, keepMd } from "./review62-sup-hwpx.js"

const out = (o: unknown): Uint8Array => (o instanceof ArrayBuffer ? new Uint8Array(o) : (o as Uint8Array))

test("HWPX 첫 run 의 구역 정의와 첨자 글: 다시 읽으면 <sup>", async () => {
  const buf = new Uint8Array(await markdownToHwpx("<sup>주</sup> 주석으로 시작하는 문단\n\n본문 H<sub>2</sub>O\n"))
  const sec = await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
  assert.match(sec, /<hp:run charPrIDRef="\d+"><hp:secPr[\s\S]*?<hp:ctrl><hp:colPr[^>]*\/><\/hp:ctrl><hp:t>주<\/hp:t><\/hp:run>/)
  assert.ok((await keepMd(buf)).startsWith("<sup>주</sup> 주석으로 시작하는 문단"))
  const p = await parse(Buffer.from(buf))
  assert.ok(p.success && p.markdown.startsWith("<sup>주</sup> 주석으로 시작하는 문단"), p.success ? p.markdown : "")
})

test("HWPX 첫 run 에 쪽 번호 위치 ctrl 도 함께 있으면 같다", async () => {
  const z = await JSZip.loadAsync(await markdownToHwpx("<sup>1)</sup> 주석\n\n본문\n"))
  let sec = await z.file("Contents/section0.xml")!.async("string")
  // 한글 저장본처럼 첫 run 이 단 정의 뒤에 쪽 번호 위치 ctrl 도 나른다
  sec = sec.replace(/(<hp:ctrl><hp:colPr[^>]*\/><\/hp:ctrl>)(<hp:t>1\)<\/hp:t>)/, `$1<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>$2`)
  assert.ok(sec.includes("<hp:pageNum"), "첫 run 고치기")
  z.file("Contents/section0.xml", sec)
  const md = await keepMd(new Uint8Array(await z.generateAsync({ type: "uint8array" })))
  assert.ok(md.startsWith("<sup>1)</sup> 주석"), md)
})

test("fillForm: □ 뒤 빈칸 꼴 체크 칸(첨자 주석 뒤 빈칸·평문)을 채운다", async () => {
  const sup = await makeSupHwpx("| 구분 | □⟦주2)⟧ 신규 □ 변경 |\n|---|---|\n| 주소 | |\n")
  const plain = new Uint8Array(await markdownToHwpx("| 구분 | □ 신규 □ 변경 |\n|---|---|\n| 주소 | |\n"))
  for (const [form, want] of [[sup, "☑<sup>주2)</sup> 신규 □ 변경"], [plain, "☑ 신규 □ 변경"]] as const) {
    for (const fmt of ["markdown", "hwpx", "hwpx-preserve"] as const) {
      const r = await fillForm(form, { "신규": true, "주소": "서울" }, fmt)
      assert.deepEqual(r.fill.unmatched, [], `${fmt} ${want}`)
      assert.deepEqual(r.fill.filled.map(f => f.label), ["□신규", "주소"], `${fmt} ${want}`)
      const md = fmt === "markdown" ? String(r.output) : await keepMd(out(r.output))
      assert.ok(md.includes(`| 구분 | ${want} |`), `${fmt}: ${md}`)
    }
  }
})

test("fillForm: 빈칸 꼴이어도 값이 체크 의사가 아니면 그대로, 줄바꿈 건너 낱말은 잇지 않는다", async () => {
  const plain = new Uint8Array(await markdownToHwpx("| 구분 | □ 신규 □ 변경 |\n|---|---|\n| 주소 | |\n"))
  const r = await fillForm(plain, { "신규": "" }, "markdown")
  assert.ok(String(r.output).includes("| 구분 | □ 신규 □ 변경 |"), String(r.output))
  const { ValueCursor } = await import("../src/form/match.js"), { fillInCellPatterns } = await import("../src/form/cell-patterns.js")
  assert.equal(fillInCellPatterns("□\n신규", new ValueCursor(new Map([["신규", "☑"]])), new Set()), null)
  assert.equal(fillInCellPatterns("□ 신규", new ValueCursor(new Map([["신규", "☑"]])), new Set())?.text, "☑ 신규")
})
