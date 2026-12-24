/**
 * 줄 정보 없는 문단이 섞인 칸에서 다른 도구가 0 에 적은 합성 줄(줄 표지 bit 31)은 쪽 나눔 표지가 아니다: 다시 짠 문단 끝에 잇는다.
 * rhwp issue9983 deleted-row.hwp 한컴 2024 PDF 82쪽: 안쪽 표를 앵커한 문단은 줄 정보가 없고 그 뒤 빈 문단만 합성 줄 0 이 있다. 되돌아간 줄로 읽어
 * 칸마다 빈 줄에서 쪽이 갈려 84쪽이었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { reflowSection } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD } from "./helpers/reflow-hancom.js"

const TOOL = 0x80060000, HANCOM = 0x00060000

const tbl = (h: number, cell: string) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="20000" height="${h}"/><hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" vertAlign="TOP" vertOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList>${cell}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
const p = (inner: string, line = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t/></hp:run>${line}</hp:p>`
const seg = (v: number, flags: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000" flags="${flags}"/></hp:linesegarray>`

/** 줄 정보 없는 문단이 높이 5000 안쪽 표를 앵커하고 그 뒤에 저장 줄이 든 빈 문단들이 오는 칸: 빈 문단마다 줄 자리 */
function tailLines(flags: number, tails: number): number[] {
  const cell = p(tbl(5000, p(""))) + Array.from({ length: tails }, () => p("", seg(0, flags))).join("")
  const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${p(tbl(9000, cell))}</hs:sec>`, "text/xml")
  const root = doc.documentElement as unknown as Element
  reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 70000 })
  const sub = root.getElementsByTagName("hp:subList")[0] as unknown as Element
  return (Array.from(sub.childNodes) as unknown as Element[]).filter(e => e.nodeName === "hp:p").slice(1)
    .map(q => Number((q.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")))
}

describe("reflow: 칸 안 합성 줄", () => {
  it("다시 짠 문단 뒤 0 에 적힌 합성 줄은 안쪽 표 바닥 아래에 차례로 잇는다", () => {
    assert.deepEqual(tailLines(TOOL, 1), [5000])
    assert.deepEqual(tailLines(TOOL, 2), [5000, 6600])
  })
  it("한컴이 저장한 줄의 0 은 쪽 나눔 표지일 수 있어 그대로 둔다", () => {
    assert.deepEqual(tailLines(HANCOM, 1), [0])
  })
})
