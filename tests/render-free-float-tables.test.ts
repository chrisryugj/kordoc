/**
 * 렌더: 한 문단에 매인 쪽 영역 제한을 끈(flowWithText="0") 위아래 배치 표들은 서로 쌓지 않고 저마다 세로 오프셋 자리에 놓인다(위로 올린 오프셋은
 * 문단 위로도 간다). 앵커 줄은 그 줄 자리를 덮는 표들의 가장 아래 바닥 아래, 오프셋으로 아래에 놓인 표는 뒤 문단이 피해 가는 띠다.
 *
 * rhwp issue1510 coanchored_float_tables(한컴 2020 PDF 1쪽): 제목 문단에 표 A(오프셋 16996)·B(−2000, 가로 3000)·C(0)를 매었다. 한컴은 B·C 를
 * 위에서 겹치고(C11 이 B11·B21 사이), 제목 줄은 B 바닥(−2000 + 6566 = 4566) 아래, 채움 문단 01~07 뒤에 A, 08 부터 A 아래다. 렌더는 셋을 차례로
 * 쌓고 제목 줄을 B·C 높이 합 아래에 두어 본문과 겹치고 2쪽이었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 왼쪽·오른쪽 8504, 위 5668 + 머리말 4252, 아래 4252 + 꼬리말 4252: 본문 42520 × 65762
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const cellP = (t: string, h: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${h}" textheight="${h}" baseline="${Math.round(h * 0.85)}" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`
/** 행·열 n×n 표, 행 높이 rowH, 세로 오프셋 vo(음수는 부호 없는 32비트), 가로 오프셋 ho */
function tbl(name: string, n: number, w: number, rowH: number, vo: number, ho: number): string {
  const cells = Array.from({ length: n }, (_, r) => `<hp:tr>${Array.from({ length: n }, (_, c) => `<hp:tc><hp:subList vertAlign="CENTER">${cellP(`${name}${r + 1}${c + 1}`, rowH - 282)}</hp:subList>` +
    `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w / n}" height="${rowH}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`).join("")}</hp:tr>`).join("")
  return `<hp:tbl id="${name}" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="${n}" colCnt="${n}"><hp:sz width="${w}" height="${n * rowH}"/>` +
    `<hp:pos treatAsChar="0" flowWithText="0" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo < 0 ? 2 ** 32 + vo : vo}" horzOffset="${ho}"/>` +
    `<hp:outMargin left="283" right="283" top="283" bottom="283"/>${cells}</hp:tbl>`
}

describe("render: 쪽 영역 제한을 끈 한 문단의 위아래 배치 표 셋", () => {
  it("B·C 는 위에서 겹치고 제목 줄은 B 바닥 아래, A 는 채움 07 뒤 띠, 한 쪽", async () => {
    const p0 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}<hp:t>TITLE</hp:t>${tbl("A", 2, 24000, 2800, 16996, 0)}${tbl("B", 2, 22000, 3000, -2000, 3000)}${tbl("C", 1, 7200, 2600, 0, 0)}</hp:run></hp:p>`
    const fill = Array.from({ length: 12 }, (_, k) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>F${String(k + 1).padStart(2, "0")}</hp:t></hp:run></hp:p>`).join("")
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${p0}${fill}</hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    assert.equal(r.pageSvgs.size, 1)
    const s = [...r.pageSvgs.values()][0]
    const y = (t: string) => Number(new RegExp(`<text x="[^"]+" y="([^"]+)"[^>]*>${t}<`).exec(s)?.[1] ?? NaN)
    // C 는 B 위아래 행 사이(겹침), 제목은 B 아래(B 바닥 = 문단 위 99.2pt − 20 + 65.66 = 144.86pt)
    assert.ok(y("B11") < y("C11") && y("C11") < y("B21"), `B11 ${y("B11")} C11 ${y("C11")} B21 ${y("B21")}`)
    assert.ok(y("TITLE") > y("B21") && y("TITLE") < 160, `TITLE ${y("TITLE")}`)
    // A(문단 위 + 169.96pt) 는 F07 아래, F08 은 A 아래
    assert.ok(y("A11") > y("F07") && y("F08") > y("A21"), `F07 ${y("F07")} A11 ${y("A11")} A21 ${y("A21")} F08 ${y("F08")}`)
  })
})
