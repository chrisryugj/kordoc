import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { splitFloatTableRemainder } from "../src/render/reflow-tables.js"
import { collectCells } from "../src/render/para-model.js"
import { cellLineBoxes } from "../src/render/table-pages.js"

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="8000"/>`
const para = (body: string, vs: number[]) => `<hp:p><hp:run>${body}</hp:run><hp:linesegarray>${vs.map(seg).join("")}</hp:linesegarray></hp:p>`
/** 칸 줄 하나짜리 행 n개(행 1000)의 칸 안 나눔 위아래 배치 표 */
const inner = (n: number) => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="${n}" colCnt="1"><hp:sz width="8000" height="${n * 1000}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  Array.from({ length: n }, (_, r) => `<hp:tr><hp:tc><hp:subList>${para("<hp:t>행</hp:t>", [0])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`
/** 칸 하나짜리 칸 안 나눔 표를 앵커한 본문 문단 — 칸 문단들(sub) */
const host = (sub: string) => createXmlParser().parseFromString(`<hp:p ${NS}><hp:run><hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="10000" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList>${sub}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl><hp:t/></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
/** 바깥 칸 최상위 문단 첫 줄 vertpos */
const firsts = (p: Element) => Array.from(p.getElementsByTagName("hp:subList")[0].childNodes as unknown as Element[]).filter(e => e.nodeName === "hp:p").map(q => Number(Array.from(q.childNodes as unknown as Element[]).find(e => e.nodeName === "hp:linesegarray")!.getElementsByTagName("hp:lineseg")[0].getAttribute("vertpos")))

describe("칸 안 나눔에서 갈리는 칸 안 표 언저리의 쪽 나눔", () => {
  it("표 아래로 밀린 공백 호스트 줄에서 자르면 표는 다음 쪽 맨 위부터 갈리고, 줄은 표가 끝나는 쪽의 표 나머지 아래", () => {
    // 첫 쪽: 글 여섯 줄(0~8000, 끝 9600) 뒤 25행 표(25000)는 첫 줄도 안 들어 다음 쪽 맨 위부터 9·9·7행(안쪽 표는 쪽 바닥 위 202 까지) → 줄은 7000,
    // 다음 문단 8600.
    // 종전엔 표를 앞 부분에 다 든 것으로 쳐 줄을 새 쪽 0 에 두고 표 세 쪽을 잃었다(한컴 저장본: 칸이 갈린 뒤 첫 줄 30744 = 네 쪽 표 끝 쪽 아래)
    const p = host(para("<hp:t>가</hp:t>", [0, 1600, 3200, 4800, 6400, 8000]) + para(`${inner(25)}<hp:t> </hp:t>`, [34600]) + para("<hp:t>나</hp:t>", [36200]))
    splitFloatTableRemainder(p, 0, 10000, 10000)
    assert.deepEqual(firsts(p), [0, 7000, 8600])
  })
  it("갈린 칸 안 표 나머지 아래에 다음 줄이 안 들면 그 줄은 그다음 쪽 맨 위(0)", () => {
    // 18행 표가 첫 쪽 9행·다음 쪽 9행(바닥 9000) — 줄 1000 이 이어진 쪽 바닥 여유 100 안에 안 들어 0(종전 9000)
    const p = host(para(`${inner(18)}<hp:t>앵커</hp:t>`, [0]) + para("<hp:t>나</hp:t>", [18000]))
    splitFloatTableRemainder(p, 0, 10000, 10000)
    assert.deepEqual(firsts(p), [0, 0])
  })
})

describe("render: 칸 안 나눔 표에 앵커한 쪽을 넘는 칸 안 나눔 표", () => {
  it("첫 행이 쪽에 안 드는 1행 표도 칸 줄에서 갈리니, 표 바닥보다 위에 저장된 다음 문단 첫 줄은 표 끝 쪽(쪽 나눔)", () => {
    const one = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="8000" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr><hp:tc><hp:subList>${para("<hp:t>가</hp:t>", Array.from({ length: 25 }, (_, i) => i * 1600))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="8000" height="9000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const p = host(para(`${one}<hp:t>앵커</hp:t>`, [500]) + para("<hp:t>나</hp:t>", [4000]))
    const c = collectCells(p.getElementsByTagName("hp:tbl")[0] as unknown as Element)[0]
    // 안쪽 표 39400(25줄) > sz 9000 + 1000 — 다음 문단 4000 은 그 표가 끝나는 쪽의 줄(종전엔 첫 행이 안 든다고 같은 쪽으로 봤다)
    assert.deepEqual(cellLineBoxes(c, 10000).map(b => b.part), [0, 1])
  })
})
