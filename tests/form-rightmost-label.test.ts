/**
 * 행 머리 옆 오른쪽 끝 칸에 이름만 있는 서식(과태료 부과 사전통지서): 「인적사항」(여러 행) 옆 「성명(법인명 또는 사업자명)」·「주소(연락처)」 칸은
 * 이름 뒤가 값 자리다. 키는 괄호 설명을 뗀 「성명」·「주소」로도 맞는다. 제목 칸 끝 줄 「사건번호 :」도 값 자리다.
 * 종전엔 못 채우고, 주소 값이 맨 아래 기관 주소 자리 「(주소: )」에 들어갔다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillHwpx } from "../src/form/filler-hwpx.js"
import { labelBase } from "../src/form/match.js"
import { extractFormFields } from "../src/form/recognize.js"
import { parse } from "../src/index.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const P = (t: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`

function tc(row: number, col: number, paras: string[], rowSpan = 1, colSpan = 1): string {
  return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="0">
    <hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras.map(P).join("")}</hp:subList>
    <hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>
    <hp:cellSz width="2000" height="500"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/>
  </hp:tc>`
}

async function notice(extra = ""): Promise<ArrayBuffer> {
  const rows = [
    [tc(0, 0, ["과태료 부과 사전통지서", "사건번호 : "], 1, 2)],
    [tc(1, 0, ["인적사항"], 2), tc(1, 1, ["성명(법인명 또는 사업자명)"])],
    [tc(2, 1, ["주소(연락처)"])],
    [tc(3, 0, ["과태료 금액"]), tc(3, 1, [""])],
  ]
  const trs = rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")
  // 실제 서식처럼 기관 주소 줄 「(주소: )」는 표 칸 안(서식 틀)
  const agency = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl><hp:tr>${tc(0, 0, ["○○청장"])}${tc(0, 1, ["(주소: )"])}</hp:tr></hp:tbl></hp:run></hp:p>`
  const body = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl>${trs}</hp:tbl></hp:run></hp:p>${extra}${agency}`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}

const sectionOf = async (b: ArrayBuffer) => (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("text")

describe("오른쪽 끝 이름표 칸 · 괄호 설명 · 칸 안 「이름 :」", () => {
  it("labelBase: 끝 괄호 설명만 뗀다", () => {
    assert.equal(labelBase("성명(법인명 또는 사업자명)"), "성명")
    assert.equal(labelBase("주소(연락처):"), "주소")
    assert.equal(labelBase("성명"), undefined)
    assert.equal(labelBase("(사진)"), undefined)
  })

  it("성명 · 주소 · 사건번호 · 과태료 금액을 제 자리에, 기관 주소 「(주소: )」는 비운다", async () => {
    const r = await fillHwpx(await notice(), { 사건번호: "2026-과-0123", 성명: "김하늘", 주소: "서울특별시 광진구 자양로 117", "과태료 금액": "100,000원" })
    assert.deepEqual(r.unmatched, [])
    const s = await sectionOf(r.buffer)
    assert.match(s, /사건번호 : 2026-과-0123/)
    assert.match(s, /성명\(법인명 또는 사업자명\) 김하늘/)
    assert.match(s, /주소\(연락처\) 서울특별시 광진구 자양로 117/)
    assert.match(s, /<hp:t>\(주소: \)<\/hp:t>/, "기관 주소 자리는 그대로")
    assert.match(s, /100,000원/)
  })

  it("칸 목록: 묶음 이름 「인적사항」 대신 성명 · 주소 칸, 제목 칸의 사건번호", async () => {
    const p = await parse(await notice(), { keepTrailingEmptyCols: true, layoutTables: "keep" })
    assert.ok(p.success)
    const labels = extractFormFields(p.success ? p.blocks : []).fields.map(f => f.label)
    for (const l of ["사건번호", "성명(법인명 또는 사업자명)", "주소(연락처)", "과태료 금액"]) assert.ok(labels.includes(l), `${l} 없음: ${labels.join(", ")}`)
    assert.ok(!labels.includes("인적사항"))
  })

  it("한 값(배열 아님)은 앞에 들어갔으면 칸 안 「이름 :」 줄에 다시 쓰지 않는다", async () => {
    const r = await fillHwpx(await notice(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl><hp:tr>${tc(0, 0, ["구성원"])}${tc(0, 1, ["사건번호 : "])}</hp:tr></hp:tbl></hp:run></hp:p>`), { 사건번호: "2026-과-0123" })
    const s = await sectionOf(r.buffer)
    assert.equal(s.split("2026-과-0123").length - 1, 1)
  })
})
