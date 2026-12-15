/**
 * 여러 행에 걸친 이름표 + 배열 값: 「유효기간」(2행) 옆 「년 월 일부터」 / 「년 월 일까지」 처럼 이름표가 걸친 다음 행의
 * 값 칸에도 남은 값을 차례로 넣는다. 종전엔 첫 행만 채우고 둘째 값은 경고 없이 버렸다(자연공원법 토지출입증)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillHwpx } from "../src/form/filler-hwpx.js"
import { parse } from "../src/index.js"
import { extractFormFields } from "../src/form/recognize.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`

function tc(row: number, col: number, text: string, rowSpan = 1, colSpan = 1): string {
  const run = text ? `<hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run>` : `<hp:run charPrIDRef="0"/>`
  return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="0">
    <hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">
      <hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${run}</hp:p>
    </hp:subList>
    <hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>
    <hp:cellSz width="2000" height="500"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/>
  </hp:tc>`
}

/** 토지출입증 아래쪽: 성명 · 주소 · 유효기간(2행, 부터/까지) · ( )일간(2행) */
function passTable(): string {
  const rows = [
    [tc(0, 0, "성명"), tc(0, 1, "", 1, 2)],
    [tc(1, 0, "주소"), tc(1, 1, "", 1, 2)],
    [tc(2, 0, "유효기간", 2), tc(2, 1, "년 월 일부터"), tc(2, 2, "( )일간", 2)],
    [tc(3, 1, "년 월 일까지")],
  ]
  const trs = rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")
  return `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl>${trs}</hp:tbl></hp:run></hp:p>`
}

async function makeHwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}

async function sectionOf(buffer: ArrayBuffer): Promise<string> {
  return await (await JSZip.loadAsync(buffer)).file("Contents/section0.xml")!.async("text")
}

describe("fillHwpx — 여러 행에 걸친 이름표 + 배열 값", () => {
  it("유효기간 2행: 값 둘이 부터 · 까지 칸에 차례로 들어간다", async () => {
    const result = await fillHwpx(await makeHwpx(passTable()), {
      성명: "김하늘",
      유효기간: ["2026년 12월 16일부터", "2026년 12월 31일까지"],
    })
    const section = await sectionOf(result.buffer)
    assert.ok(section.includes("2026년 12월 16일부터"))
    assert.ok(section.includes("2026년 12월 31일까지"), "둘째 값이 까지 칸에 들어가야 한다")
    assert.ok(!section.includes("년 월 일까지"), "까지 칸의 자리표시는 값으로 바뀐다")
    assert.equal(result.filled.filter(f => f.key === "유효기간").length, 2)
    assert.equal(result.warnings?.some(w => w.includes("유효기간")) ?? false, false)
  })

  it("스칼라 값은 첫 행만 채우고 다음 행 자리표시는 그대로 둔다", async () => {
    const result = await fillHwpx(await makeHwpx(passTable()), { 유효기간: "2026년 12월 16일부터" })
    const section = await sectionOf(result.buffer)
    assert.ok(section.includes("년 월 일까지"))
    assert.equal(result.filled.length, 1)
  })

  it("배열 값이 칸보다 많으면 넣지 못한 개수를 경고로 알린다(값은 싣지 않음)", async () => {
    const result = await fillHwpx(await makeHwpx(passTable()), { 성명: ["김하늘", "이바다"] })
    const w = result.warnings?.find(x => x.includes("성명"))
    assert.ok(w, "남은 값 경고가 있어야 한다")
    assert.match(w!, /2개 가운데 1개/)
    assert.ok(!w!.includes("이바다"), "경고에 값(개인정보)을 싣지 않는다")
  })
})

describe("extractFormFields(parse_form) — 토지출입증 꼴", () => {
  /** parse_form 과 같은 옵션으로 읽는다 */
  const fieldsOf = async (body: string) => {
    const r = await parse(await makeHwpx(body), { keepTrailingEmptyCols: true, layoutTables: "keep" })
    assert.ok(r.success)
    return extractFormFields(r.blocks).fields.map(f => `${f.label}=${f.value}`)
  }

  it("여러 행 이름표의 다음 행 값 칸도 같은 이름으로 내고, 날짜 자리표시는 이름표로 보지 않는다", async () => {
    const got = await fieldsOf(passTable())
    assert.deepEqual(got.filter(x => x.startsWith("유효기간")), ["유효기간=년 월 일부터", "유효기간=년 월 일까지"])
    assert.ok(!got.some(x => x.startsWith("년 월 일")), `날짜 자리표시가 이름표로 나왔다: ${got.join(" | ")}`)
  })

  it("(사진) 자리 표시는 칸이 아니다", async () => {
    const trs = [[tc(0, 0, "(사진)"), tc(0, 1, "30mm")], [tc(1, 0, "성명"), tc(1, 1, "")]].map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")
    const got = await fieldsOf(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl>${trs}</hp:tbl></hp:run></hp:p>`)
    assert.deepEqual(got, ["성명="])
  })
})

describe("fillHwpx — 「제   호」 번호 자리", () => {
  /** 토지출입증 머리: 「증 제      호」 옆 칸은 사진 자리 위 빈 칸이다 */
  const head = (): string => {
    const trs = [[tc(0, 0, "증 제      호", 1, 3), tc(0, 3, "", 1, 3)], [tc(1, 0, "성명", 1, 3), tc(1, 3, "", 1, 3)]].map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")
    return `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl>${trs}</hp:tbl></hp:run></hp:p>`
  }

  for (const value of ["2026-01", "제 2026-01 호"]) {
    it(`번호는 제와 호 사이에 쓰고 옆 칸은 그대로 둔다 (값 "${value}")`, async () => {
      const result = await fillHwpx(await makeHwpx(head()), { "증 제 호": value, 성명: "김하늘" })
      const section = await sectionOf(result.buffer)
      assert.ok(section.includes("증 제 2026-01 호"), section.match(/<hp:t>[^<]*<\/hp:t>/g)?.join(" "))
      assert.equal((section.match(/2026-01/g) ?? []).length, 1, "번호는 한 곳에만")
      assert.ok(section.includes("김하늘"))
    })
  }
})
