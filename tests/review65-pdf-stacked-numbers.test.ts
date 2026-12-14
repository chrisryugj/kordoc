/** 65차 pdf-cell-1: 한 칸에 줄마다 적은 두 금액이 한 수로 붙던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { wrapJoiner, WrapLexicon } from "../src/pdf/line-wrap.js"
import { cellTextToString, type TextItem } from "../src/pdf/line-detector.js"
import { grid, line, makePdf, text, width, type Cell } from "./review65-pdf-helpers.js"

const column = async (content: string, col: number): Promise<string[]> => {
  const r = await parse(makePdf([{ content }]), { ocr: false })
  assert.ok(r.success)
  return r.blocks.find(b => b.table)!.table!.cells.slice(1).map(row => row[col].text)
}
const l = (...t: string[]): Cell => ({ t }), c = (...t: string[]): Cell => ({ t, al: "c" }), rt = (...t: string[]): Cell => ({ t, al: "r" })

describe("한 칸에 쌓인 온전한 수 두 줄은 잇지 않는다", () => {
  it("폭 25pt 배점 칸의 \"10\" / \"5\"", async () => {
    const body = grid(60, 760, [130, 25, 200], [[l("평가 항목"), c("점"), l("평가 기준")],
      [l("사업 이해도"), c("10", "5"), l("○ 배경을 이해하였는가", "○ 목표가 구체적인가")],
      [l("수행 방법"), c("15", "10"), l("○ 일정이 적정한가", "○ 인력이 타당한가")]])[0]
    assert.deepEqual(await column(body, 1), ["10\n5", "15\n10"])
  })

  it("재원 이름표가 왼쪽에 있는 금액 줄 다음 금액 줄 (\"구 640\" / \"1,500\")", async () => {
    // 금액 칸 [280, 376] 안 줄마다 이름표는 왼끝, 금액은 오른끝
    const lines: Array<[string, string]> = [["", "4,600"], ["국", "200"], ["시", "400"], ["구", "400"], ["", "3,100"], ["국", "320"], ["시", "640"], ["구", "640"], ["", "1,500"]]
    let body = text(60, 770, "세출예산 사업명세서", 13) + grid(60, 750, [220, 96], [[l("산출 내역"), c("예산액")]])[0]
    lines.forEach(([a, b], i) => { body += (a ? text(284, 716 - i * 14, a, 8) : "") + text(372 - width(b, 8), 716 - i * 14, b, 8) })
    body += text(65, 716, "행사 운영비", 8) + line(60, 729, 60, 585) + line(280, 729, 280, 585) + line(376, 729, 376, 585) + line(60, 585, 376, 585)
    const r = await parse(makePdf([{ content: body }]), { ocr: false })
    assert.ok(r.success)
    const cell = r.blocks.find(b => b.table)!.table!.cells.flat().find(x => x.text.includes("4,600"))!.text
    assert.deepEqual(cell.replace(/ +/g, " ").split("\n"), ["4,600", "국 200", "시 400", "구 400", "3,100", "국 320", "시 640", "구 640", "1,500"])
  })

  it("음수 줄: 쪽에 전화번호가 있어도 앞 금액에 붙지 않는다", async () => {
    for (const phone of ["", "문의 예산과 02-120-7000, 02-120-7100"]) {
      const body = text(60, 790, "국외 출장 경비 산출 내역(천원)", 12) + grid(60, 770, [220, 60], [[l("산출 내역"), c("금액")],
        [l("항공료 1,350,000원*10명", "보험료 60,000원*10명", "단수조정"), rt("13,500", "600", "-140")],
        [l("당초 예산액", "조정액"), rt("15,000", "-1,196")]])[0] + (phone ? text(60, 640, phone) : "")
      assert.deepEqual(await column(body, 1), ["13,500\n600\n-140", "15,000\n-1,196"])
    }
  })

  it("글자마다 꺾인 좁은 칸의 한 수는 종전대로 붙인다 (\"25\" / \"0\" / \"만\" / \"원\")", async () => {
    const body = grid(60, 760, [150, 21], [[l("위반 행위"), c("액")], [l("신고하지 않은 경우"), c("25", "0", "만", "원")]], { size: 12 })[0]
    assert.deepEqual(await column(body, 1), ["250만원"])
    const lines = (t: string[], x: number, w: number): TextItem[] => t.map((s, i) => ({ text: s, x: x - s.length * 3, y: 700 - i * 13, w: s.length * 6, h: w, fontSize: 10, fontName: "f" }))
    assert.equal(cellTextToString(lines(["105", "0"], 356, 10), { box: { x1: 340, x2: 369 } }), "1050")
    assert.equal(cellTextToString(lines(["10", "5"], 222, 10), { box: { x1: 210, x2: 235 } }), "10\n5")
  })

  it("두 자리 값 아래 한 자리 값은 아주 좁은 칸에서도 두 값이다 (\"35\" / \"7\")", async () => {
    for (const [w, vals] of [[15, ["35", "7"]], [14, ["10", "5"]], [17, ["35", "7", "4"]]] as Array<[number, string[]]>) {
      const body = grid(60, 760, [150, w], [[l("평가 항목"), c("점")], [l(...vals.map((_, i) => `항목 ${"가나다"[i]}`)), c(...vals)]], { size: 9, pad: 3 })[0]
      assert.deepEqual(await column(body, 1), [vals.join("\n")])
    }
  })

  it("번호 조각은 종전대로 잇는다", () => {
    const lex = new WrapLexicon()
    lex.addLine("문의 02-120-7000")
    assert.equal(wrapJoiner("02-120", "-7000", lex, false), "")
    assert.equal(wrapJoiner("15,000", "-1,196", lex, false), " ")
  })
})
