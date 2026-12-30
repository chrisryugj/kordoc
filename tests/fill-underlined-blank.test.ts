/** 서식 채우기: 밑줄 글자 모양으로 그린 빈칸("성명: ______ (인)")과 넓은 빈칸 뒤에 인쇄된 단위("금액:      원") */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillForm, markdownToHwpx } from "../src/index.js"

/** 본문 글을 run 마다: 밑줄 run 은 [_글_] */
async function runs(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const z = await JSZip.loadAsync(buf)
  const s = await z.file("Contents/section0.xml")!.async("string"), h = await z.file("Contents/header.xml")!.async("string")
  const lined = new Set([...h.matchAll(/<hh:charPr id="(\d+)"(?:(?!<\/hh:charPr>)[\s\S])*?<hh:underline type="(?!NONE)/g)].map(m => m[1]))
  return [...s.matchAll(/<hp:run charPrIDRef="(\d+)">((?:(?!<\/hp:run>)[\s\S])*)<\/hp:run>/g)].map(r => {
    const t = [...r[2].matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map(m => m[1]).join("")
    return t && lined.has(r[1]) ? `[_${t}_]` : t
  }).join("")
}
async function fill(md: string, values: Record<string, string>): Promise<string> {
  const r = await fillForm(Buffer.from(await markdownToHwpx(md)), values, "hwpx-preserve")
  assert.deepEqual(r.fill.unmatched, [], md)
  return runs(r.output as ArrayBuffer)
}
const sp = (n: number): string => " ".repeat(n)

describe("밑줄 그은 빈칸 채우기", () => {
  it("값을 밑줄 위에 적고 남는 폭은 빈칸으로 둔다", async () => {
    assert.equal(await fill(`신청인 : <u>${sp(12)}</u> (인)`, { 신청인: "홍길동" }), `신청인 : [_ 홍길동${sp(5)}_] (인)`)
    assert.equal(await fill(`**신청인 :** <u>${sp(10)}</u> (서명 또는 인)`, { 신청인: "홍길동" }), `신청인 : [_ 홍길동${sp(3)}_] (서명 또는 인)`)
    assert.equal(await fill(`소속: <u>${sp(3)}</u>`, { 소속: "총무과" }), "소속: [_ 총무과 _]")
  })

  it("한 줄에 이름표가 여럿이어도 제 밑줄에 적는다", async () => {
    assert.equal(await fill(`성명: <u>${sp(10)}</u> 연락처: <u>${sp(16)}</u>`, { 성명: "홍길동", 연락처: "010-0000-0000" }),
      `성명: [_ 홍길동${sp(3)}_] 연락처: [_ 010-0000-0000${sp(2)}_]`)
  })

  it("다시 채우면 그 값만 바뀐다", async () => {
    assert.equal(await fill(`신청인 : <u> 홍길동${sp(5)}</u> (인)`, { 신청인: "김철수" }), `신청인 : [_ 김철수${sp(5)}_] (인)`)
  })

  it("이름표까지 밑줄이거나 밑줄이 없으면 종전 자리에 적는다", async () => {
    assert.equal(await fill(`<u>신청인 :${sp(12)}</u> (인)`, { 신청인: "홍길동" }), `[_신청인 :${sp(12)}_] 홍길동 (인)`)
    assert.equal(await fill(`신청인 :${sp(12)}(인)`, { 신청인: "홍길동" }), `신청인 :${sp(12)}홍길동 (인)`)
  })
})

describe("값 자리 뒤에 인쇄된 단위", () => {
  const both = async (md: string, value: string): Promise<string[]> => {
    const buf = Buffer.from(await markdownToHwpx(md)), out: string[] = []
    for (const mode of ["hwpx-preserve", "markdown"] as const) {
      const r = await fillForm(buf, { 금액: value, 구분: value }, mode)
      out.push((mode === "markdown" ? r.output as string : await runs(r.output as ArrayBuffer)).replace(/ +/g, " ").trim())
    }
    return out
  }

  it("숫자 값은 단위를 덮지 않고 그 앞에 붙여 적는다", async () => {
    for (const v of ["5,000", "5,000원"]) assert.deepEqual(await both(`금액:${sp(6)}원`, v), ["금액: 5,000원", "금액: 5,000원"])
    assert.deepEqual(await both("금액: 3,000원 (예정)", "5,000"), ["금액: 5,000", "금액: 5,000"], "단위 뒤에 글이 더 있으면 값 전체를 바꾼다")
    assert.deepEqual(await both("금액: 3,000원", "5,000"), ["금액: 5,000원", "금액: 5,000원"])
    assert.equal(await fill(`금액: <u>${sp(8)}</u>원`, { 금액: "5,000" }), `금액: [_ 5,000${sp(2)}_]원`)
    assert.equal(await fill(`금액: <u>${sp(8)}</u>원`, { 금액: "5,000원" }), `금액: [_ 5,000${sp(2)}_]원`)
  })

  it("글이나 날짜로 된 값은 종전처럼 통째로 바꾼다", async () => {
    assert.deepEqual(await both("금액: 3개월", "2026-12-30"), ["금액: 2026-12-30", "금액: 2026-12-30"])
    assert.deepEqual(await both(`구분:${sp(3)}대`, "중"), ["구분: 중", "구분: 중"])
    assert.deepEqual(await both("금액: 원", "별도 협의"), ["금액: 별도 협의", "금액: 별도 협의"])
  })
})
