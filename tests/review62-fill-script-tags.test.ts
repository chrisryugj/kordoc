// 62차: 서식 채우기의 첨자. fillForm "hwpx"(IR → markdownToHwpx)는 첨자를 "성명^(1))" 글자로 썼고 채운 목록 이름표가
// "성명<sup>1)</sup>" 태그째였다. □ 바로 뒤 첨자(□<sup>주</sup>신규)·인라인 이름표 첨자(신청인<sup>1)</sup>:)는 못 채웠고,
// hwpx-preserve 는 값 자리가 첨자 run 이면 값이 위첨자로 들어갔다
import { test } from "node:test"
import assert from "node:assert/strict"
import { fillForm, markdownToHwpx } from "../src/index.js"
import { makeSupHwpx, keepMd } from "./review62-sup-hwpx.js"

const out = (o: unknown): Uint8Array => (o instanceof ArrayBuffer ? new Uint8Array(o) : (o as Uint8Array))

test("markdownToHwpx: 첨자 표지는 첨자 글자 모양 run 으로 (^ 글로 펴지 않는다)", async () => {
  const md = await keepMd(new Uint8Array(await markdownToHwpx("면적은 30m<sup>2</sup>, H<sub>2</sub>O\n\n| 성명<sup>1)</sup> | 값 |\n|---|---|\n| a | b |\n")))
  assert.ok(md.includes("면적은 30m<sup>2</sup>, H<sub>2</sub>O"), md)
  assert.ok(md.includes("| 성명<sup>1)</sup> | 값 |"), md)
  assert.ok(!md.includes("^"), md)
})

test("markdownToHwpx: 첫 문단이 첨자로 시작해도 구역 정의가 첫 run 에 들고 임시 표시가 남지 않는다", async () => {
  const JSZip = (await import("jszip")).default
  for (const opts of [{}, { gongmun: { preset: "report" as const } }]) {
    const buf = new Uint8Array(await markdownToHwpx("<sup>주</sup> 주석으로 시작하는 문단\n\n본문 H<sub>2</sub>O\n", opts))
    const z = await JSZip.loadAsync(buf)
    const sec = await z.file("Contents/section0.xml")!.async("string")
    const head = await z.file("Contents/header.xml")!.async("string")
    assert.ok(!sec.includes("kordocScript"), JSON.stringify(opts))
    // 첫 run 에 구역 정의와 첨자 글이 함께 든다: 그 run 글자 모양이 위첨자
    const run = /<hp:run charPrIDRef="(\d+)"><hp:secPr[\s\S]*?<hp:t>주<\/hp:t><\/hp:run>/.exec(sec)
    assert.ok(run, JSON.stringify(opts))
    assert.ok(new RegExp(`<hh:charPr id="${run[1]}"[^>]*>(?:(?!</hh:charPr>)[\\s\\S])*<hh:supscript/>`).test(head), JSON.stringify(opts))
    assert.ok((await keepMd(buf)).includes("H<sub>2</sub>O"))
  }
})

test("fillForm hwpx: 칸 이름표 첨자는 첨자로, 채운 목록 이름표는 태그 없는 글", async () => {
  const form = await makeSupHwpx("| 성명⟦1)⟧ | |\n|---|---|\n| 주소 | |\n")
  for (const fmt of ["hwpx", "hwpx-preserve"] as const) {
    const r = await fillForm(form, { "성명": "홍길동", "주소": "서울" }, fmt)
    assert.deepEqual(r.fill.filled.map(f => f.label), ["성명1)", "주소"], fmt)
    const md = await keepMd(out(r.output))
    assert.ok(md.startsWith("| 성명<sup>1)</sup> | 홍길동 |"), `${fmt}: ${md}`)
  }
  const m = await fillForm(form, { "성명": "홍길동" }, "markdown")
  assert.equal(m.fill.filled[0].label, "성명1)")
})

test("fillForm: □ 바로 뒤 첨자·인라인 이름표 첨자도 채운다, 첨자 run 값 자리에는 평문 값", async () => {
  const box = await makeSupHwpx("| 구분 | □⟦주⟧신규 □변경 |\n|---|---|\n| 주소 | |\n")
  const inline = await makeSupHwpx("머리\n\n신청인⟦1)⟧: \n\n본문\n")
  const slot = await makeSupHwpx("머리\n\n신청인: ⟦1)⟧\n\n본문\n")
  for (const fmt of ["hwpx", "hwpx-preserve"] as const) {
    const a = await fillForm(box, { "신규": true, "주소": "서울" }, fmt)
    assert.deepEqual(a.fill.unmatched, [], fmt)
    assert.ok((await keepMd(out(a.output))).includes("☑<sup>주</sup>신규 □변경"), fmt)
    const b = await fillForm(inline, { "신청인": "김철수" }, fmt)
    assert.deepEqual(b.fill.unmatched, [], fmt)
    assert.ok((await keepMd(out(b.output))).includes("신청인<sup>1)</sup>: 김철수"), fmt)
    const c = await fillForm(slot, { "신청인": "김철수" }, fmt)
    assert.ok((await keepMd(out(c.output))).includes("신청인: 김철수"), fmt)
  }
})
