/**
 * xlsxPercent 옵션을 XLS 에도: 백분율 서식 칸(내장 서식 9 "0%"·10 "0.00%", % 든 사용자 서식)을 XLSX 처럼 엑셀 화면 값 "25%"·"12.34%" 로.
 * [MS-XLS] 2.4.126 Format 의 내장 서식 번호는 XLSX numFmtId 와 같다. 종전엔 XLSX 만 옵션을 읽어 .xls 는 늘 0.25 였다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { label, makeXls, number, rec } from "./review51-xls.js"
import { DIGIT_CASES } from "./helpers/percent-digit-cases.js"

/** FORMAT(0x041E): ifmt · cch · fHighByte · UTF-16 글 */
function format(ifmt: number, code: string): Buffer {
  const d = Buffer.alloc(5)
  d.writeUInt16LE(ifmt, 0)
  d.writeUInt16LE(code.length, 2)
  d[4] = 1
  return rec(0x041e, Buffer.concat([d, Buffer.from(code, "utf16le")]))
}
/** XF(0x00E0): ifnt 0 · ifmt */
const xf = (ifmt: number): Buffer => { const d = Buffer.alloc(20); d.writeUInt16LE(ifmt, 2); return rec(0x00e0, d) }

/** XF 0 일반 · 1 사용자 "0.0%" · 2 "yyyy-mm-dd" · 3 내장 9 "0%" · 4 내장 10 "0.00%" · 5 0 채움 "000-0000" */
const GLOBALS = [format(164, "0.0%"), format(165, "yyyy-mm-dd"), format(166, "000-0000"), xf(0), xf(164), xf(165), xf(9), xf(10), xf(166)]
const SHEET = [
  label(0, 0, "구분"), label(0, 1, "값"),
  label(1, 0, "가"), number(1, 1, 0.25, 3),
  label(2, 0, "나"), number(2, 1, 0.1234, 4),
  label(3, 0, "다"), number(3, 1, 0.056, 1),
  label(4, 0, "라"), number(4, 1, 0.285, 4),
  label(5, 0, "마"), number(5, 1, -0.5, 3),
  label(6, 0, "바"), number(6, 1, 45292, 2),
  label(7, 0, "사"), number(7, 1, 123456, 5),
  label(8, 0, "아"), number(8, 1, 0.25, 0),
]

async function values(percent?: boolean): Promise<string[]> {
  const r = await parse(makeXls([{ name: "S", records: SHEET }], GLOBALS), percent ? { xlsxPercent: true } : undefined)
  assert.ok(r.success)
  const t = r.blocks.find(b => b.type === "table")?.table
  assert.ok(t)
  return t.cells.slice(1).map(row => row[1].text)
}

describe("XLS 백분율 서식(xlsxPercent)", () => {
  it("옵션을 켜면 백분율 서식 칸만 화면 값으로", async () => {
    assert.deepEqual(await values(true), ["25%", "12.34%", "5.6%", "28.50%", "-50%", "2024-01-01", "012-3456", "0.25"])
  })

  it("색·로캘 대괄호가 앞에 든 백분율 서식도 백분율, 빈칸 채움(_%)은 백분율이 아니다", async () => {
    // [Red]·[Magenta]·[DBNum1] 안 d·M 을 날짜 글자로 봐 백분율에서 빠졌고, "_%" 는 % 너비 빈칸인데 백분율로 봤다
    const globals = [format(164, "[Red]0.0%"), format(165, "[Magenta]0%;[Blue]-0%"), format(166, "0_%"), format(167, "[DBNum1]0.00%"), xf(0), xf(164), xf(165), xf(166), xf(167)]
    const sheet = [label(0, 0, "구분"), label(0, 1, "값"), label(1, 0, "가"), number(1, 1, 0.056, 1), label(2, 0, "나"), number(2, 1, 0.25, 2), label(3, 0, "다"), number(3, 1, 0.25, 3), label(4, 0, "라"), number(4, 1, 0.1234, 4)]
    const r = await parse(makeXls([{ name: "S", records: sheet }], globals), { xlsxPercent: true })
    assert.ok(r.success)
    const t = r.blocks.find(b => b.type === "table")?.table
    assert.deepEqual(t?.cells.slice(1).map(row => row[1].text), ["5.6%", "25%", "0.25", "12.34%"])
  })

  it("음수·0 은 제 구역(둘째·셋째)의 소수 자리로, 그 구역에 % 가 없으면 백분율이 아니다", async () => {
    // 종전엔 첫 구역 자리 수만 써 "0%;-0.0%" 의 -0.1234 가 "-12%"(엑셀 화면 -12.3%)였다
    const globals = [format(164, "0%;-0.0%"), format(165, "0.0%;(0.00%)"), format(166, "0%;-0.0"), format(167, "0.0%;-0.0%;0%"), format(168, "0%;-0%;\"-\""), format(169, "0.0%"),
      xf(0), xf(164), xf(165), xf(166), xf(167), xf(168), xf(169)]
    const sheet = [label(0, 0, "구분"), label(0, 1, "값"),
      number(1, 1, -0.1234, 1), number(2, 1, 0.1234, 1), number(3, 1, -0.05, 2), number(4, 1, -0.25, 3), number(5, 1, 0.25, 3),
      number(6, 1, 0, 4), number(7, 1, -0.5, 4), number(8, 1, 0, 5), number(9, 1, -0.5, 6)]
    for (let r = 1; r <= 9; r++) sheet.push(label(r, 0, `r${r}`))
    const r = await parse(makeXls([{ name: "S", records: sheet }], globals), { xlsxPercent: true })
    assert.ok(r.success)
    const t = r.blocks.find(b => b.type === "table")?.table
    // % 없는 구역은 100 을 곱하지 않고 그 구역 자리 수로(0%;-0.0 의 -0.25 는 엑셀 화면 -0.3)
    assert.deepEqual(t?.cells.slice(1).map(row => row[1].text), ["-12.3%", "12%", "(5.00%)", "-0.3", "25%", "0%", "-50.0%", "-", "-50.0%"])
  })

  it("자리 규칙(천 단위·1000 나눔·자리 사이 글자·정수 0·끝 소수점)과 조건 구역", async () => {
    const codes = [...new Set(DIGIT_CASES.map(c => c[0]))]
    const globals = [...codes.map((c, i) => format(164 + i, c)), xf(0), ...codes.map((_, i) => xf(164 + i))]
    const sheet = [label(0, 0, "서식"), label(0, 1, "값")]
    DIGIT_CASES.forEach(([code, v], i) => sheet.push(label(i + 1, 0, `r${i + 1}`), number(i + 1, 1, v, codes.indexOf(code) + 1)))
    const r = await parse(makeXls([{ name: "S", records: sheet }], globals), { xlsxPercent: true })
    assert.ok(r.success)
    const got = r.blocks.find(b => b.type === "table")?.table?.cells.slice(1).map(row => row[1].text) ?? []
    assert.deepEqual(DIGIT_CASES.map((c, i) => `${c[0]} ${c[1]} → ${got[i]}`), DIGIT_CASES.map(c => `${c[0]} ${c[1]} → ${c[2]}`))
  })

  it("구역의 글자(△·▲·따옴표 글·\\x·[$-로캘])는 숫자 앞뒤에 그대로, 음수 구역이 있으면 부호는 그 구역 글자로", async () => {
    // 종전엔 음수 구역 글자를 버리고 "-" 를 붙여 0.0%;△0.0% 의 -0.056 이 "-5.6%"(엑셀 화면 △5.6%), 0 구역 "-" 는 원래 값 0,
    // (-)0.0% 는 괄호 꼴로 봐 "(5.6%)" 였다
    const codes = ["0.0%;△0.0%", "0%;[Red]\"▲\"0%", "\"증가 \"0.0%;\"감소 \"0.0%", "0.0%;(-)0.0%", "0.0%;\\▽0.0%", "[$-412]0.0%;[$-412]△0.0%",
      "_-* #,##0.0%_-;-* #,##0.0%_-;_-* \"-\"_-;_-@_-", "\"약 \"0%", "#,##0.0%_);(#,##0.0%)", "0%;\"감소\"",
      "_(* #,##0.0%_);_(* (#,##0.0%);_(* \"-\"??_);_(@_)", "0.0%;-0.0%;0.0"]
    const cells: Array<[number, number]> = [[1, -0.056], [1, 0.056], [2, -0.25], [2, 0.25], [3, 0.056], [3, -0.056], [4, -0.056], [5, -0.056],
      [6, -0.056], [7, -0.056], [7, 0.056], [7, 0], [8, -0.25], [8, 0.25], [9, -0.056], [9, 0.056], [10, -0.5], [11, 0], [11, -0.056], [12, 0]]
    const globals = [...codes.map((c, i) => format(164 + i, c)), xf(0), ...codes.map((_, i) => xf(164 + i))]
    const sheet = [label(0, 0, "구분"), label(0, 1, "값")]
    cells.forEach(([s, v], i) => sheet.push(label(i + 1, 0, `r${i + 1}`), number(i + 1, 1, v, s)))
    const r = await parse(makeXls([{ name: "S", records: sheet }], globals), { xlsxPercent: true })
    assert.ok(r.success)
    const t = r.blocks.find(b => b.type === "table")?.table
    assert.deepEqual(t?.cells.slice(1).map(row => row[1].text), ["△5.6%", "5.6%", "▲25%", "25%", "증가 5.6%", "감소 5.6%", "(-)5.6%", "▽5.6%",
      "△5.6%", "-5.6%", "5.6%", "-", "-약 25%", "약 25%", "(5.6%)", "5.6%", "감소", "-", "(5.6%)", "0.0"])
  })

  it("기본(끔)은 종전과 같은 원래 값", async () => {
    assert.deepEqual(await values(), ["0.25", "0.1234", "0.056", "0.285", "-0.5", "2024-01-01", "012-3456", "0.25"])
  })
})
