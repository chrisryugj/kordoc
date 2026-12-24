/**
 * 체크형 글머리표(정의 checkable="1")와 글이 없는 글머리표 문단. 값은 이 시험과 같은 합성 문서를 한컴 2024 로 인쇄한 PDF 에서 잰 것이다:
 * 문단 모양이 켜져(checked="1") 있으면 켜진 글자를 찍고, 빈 문단도 그 문단의 글자 모양과 정렬로 머리를 찍는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const def = (id: number, attrs: string, checkable: number): string => `<hh:bullet id="${id}" ${attrs} useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="${checkable}"/></hh:bullet>`
const BULLETS = def(1, 'char="☐" checkedChar="☑"', 1) + def(2, 'char="☐" checkedChar="☑"', 0) + def(3, 'char="☐"', 1) + def(4, 'char="■"', 0)

/** 폭 90pt 한 줄. 줄 왼쪽은 10pt 이고 문단의 글자 모양은 16pt 빨강이다. 나온 글 조각의 [글, x, <text> 속성] */
async function page(o: { bullet: number; checked?: number; text?: string; align?: string }): Promise<Array<{ text: string; x: number; attrs: string }>> {
  const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1600" textColor="#C00000"/></hh:charProperties><hh:bullets>${BULLETS}</hh:bullets>` +
    `<hh:paraProperties><hh:paraPr id="0" checked="${o.checked ?? 0}"><hh:align horizontal="${o.align ?? "LEFT"}" vertical="BASELINE"/><hh:heading type="BULLET" idRef="${o.bullet}" level="0"/></hh:paraPr></hh:paraProperties></hh:head>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="1"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="1"><hp:t>${o.text ?? ""}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1600" textheight="1600" baseline="1360" spacing="0" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
  return [...svg.matchAll(/<text (x="([\d.]+)"[^>]*)>([^<]*)<\/text>/g)].map(m => ({ text: m[3], x: Number(m[2]), attrs: m[1] }))
}
const marks = async (o: Parameters<typeof page>[0]): Promise<Array<[string, number]>> => (await page(o)).map(t => [t.text, t.x])

describe("render: 체크형 글머리표", () => {
  it("켜진 문단은 켜진 글자를, 꺼진 문단은 보통 글자를 같은 자리에 찍고 글도 같은 자리에서 시작한다", async () => {
    assert.deepEqual(await marks({ bullet: 1, checked: 0, text: "글" }), [["☐", 10], ["글", 34]])
    assert.deepEqual(await marks({ bullet: 1, checked: 1, text: "글" }), [["☑", 10], ["글", 34]])
  })
  it("체크형이 아닌 정의는 켜진 문단에도 보통 글자다", async () => {
    assert.deepEqual(await marks({ bullet: 2, checked: 1, text: "글" }), [["☐", 10], ["글", 34]])
    assert.deepEqual(await marks({ bullet: 4, checked: 1, text: "글" }), [["■", 10], ["글", 34]])
  })
  it("켜진 글자가 없는 체크형은 켜지면 머리를 찍지 않고 글 자리만 지킨다", async () => {
    assert.deepEqual(await marks({ bullet: 3, checked: 0, text: "글" }), [["☐", 10], ["글", 34]])
    assert.deepEqual(await marks({ bullet: 3, checked: 1, text: "글" }), [["글", 34]])
  })
})

describe("render: 글이 없는 글머리표 문단", () => {
  it("머리를 그 문단의 글자 모양(크기·색)으로 찍는다. 10pt 검정으로 나왔다", async () => {
    for (const [bullet, checked, ch] of [[1, 0, "☐"], [1, 1, "☑"], [4, 0, "■"]] as const) {
      const [t, ...rest] = await page({ bullet, checked })
      assert.equal(t.text, ch); assert.equal(rest.length, 0)
      assert.match(t.attrs, / font-size="16"/); assert.match(t.attrs, / fill="#C00000"/); assert.match(t.attrs, / y="23.6"/)
    }
  })
  it("가운데·오른쪽 정렬이면 머리 폭(글자와 간격)을 줄 폭에서 맞춘다. 왼쪽 끝에 찍혔다", async () => {
    // 줄 90pt, 머리 16 + 8pt
    for (const [align, x] of [["LEFT", 10], ["CENTER", 43], ["RIGHT", 76], ["JUSTIFY", 10], ["DISTRIBUTE", 10]] as const) assert.deepEqual(await marks({ bullet: 1, checked: 1, align }), [["☑", x]], align)
  })
})
