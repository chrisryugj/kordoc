import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`

const shadow = (radius: number, direction: number, distance: number, style = "OUTSIDE"): string =>
  `<hp:effects><hp:shadow style="${style}" alpha="0.5" radius="${radius}" direction="${direction}" distance="${distance}"/></hp:effects>`
const pen = (style: string): string => `<hp:lineShape color="#BFBFBF" width="113" style="${style}"/>`
/** 저장된 줄(높이, 기준선). null 이면 줄 기록이 없어 다시 짠다 */
type Line = [height: number, baseline: number] | null
const segs = (vertpos: number, line: Line): string => line
  ? `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${vertpos}" vertsize="${line[0]}" textheight="${line[0]}" baseline="${line[1]}" spacing="600" horzpos="0" horzsize="49000"/></hp:linesegarray>` : ""

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
/** 글자처럼 취급한 사진 하나뿐인 줄과 글 한 줄. 사진 위와 다음 문단 기준선을 줄 맨 위(5pt)부터 잰 pt 로 돌려준다 */
async function draw(width: number, height: number, fx: string, line: Line): Promise<{ top: number; next: number }> {
  const pic = `<hp:pic textWrap="TOP_AND_BOTTOM">${fx}<hp:sz width="${width}" height="${height}"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/></hp:pic>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="50000" height="80000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>${pic}<hp:t/></hp:run>${segs(0, line)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>NEXT</hp:t></hp:run>${segs((line?.[0] ?? 0) + 600, line && [1000, 850])}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec); z.file("BinData/p.png", png)
  const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: !line })).pageSvgs.get(1) ?? "")
  const y = (re: RegExp): number => Math.round(Number(svg.match(re)?.[1]) * 100 - 500) / 100
  return { top: y(new RegExp(`<use href="#[^"]*" x="[-\\d.]+" y="([-\\d.]+)" width="${width / 100}" height="${height / 100}"`)), next: y(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>NEXT/) }
}

describe("render: 그림자 있는 인라인 사진", () => {
  it("줄은 그림자가 번진 데까지 담고 사진은 그만큼 아래다(한컴 PDF: rhwp Worldcup_FIFA2010_32 의 그림 32개는 줄 위에서 3.9pt)", async () => {
    assert.equal((await draw(7800, 4800, shadow(600, 45, 300), [5999, 5099])).top, 3.87)
    // 그림자가 사진 아래로만 나오면 줄 맨 위
    assert.equal((await draw(10000, 10000, shadow(300, 90, 300), [10600, 9010])).top, 0)
    assert.equal((await draw(10000, 10000, shadow(300, 90, 1000), [11300, 9605])).top, 0)
    // 위로 나온 그림자. 번짐보다 멀면 반대쪽 몫은 0 이다
    assert.equal((await draw(10000, 10000, shadow(300, 270, 300), [10600, 9010])).top, 6)
    assert.equal((await draw(10000, 10000, shadow(300, 270, 1000), [11300, 9605])).top, 13)
  })
  it("테두리가 있으면 위아래로 굵기의 1.7배씩 더 든다(보도자료 156782470 3쪽: 줄 35962, 사진 위는 줄 위에서 1.9pt)", async () => {
    assert.equal((await draw(36158, 34978, shadow(300, 90, 300) + pen("SOLID"), [35962, 30568])).top, 1.92)
    assert.equal((await draw(36158, 34978, shadow(300, 90, 300) + pen("NONE"), [35578, 30241])).top, 0)
  })
  it("줄에 더 큰 것이 있으면 그림자까지 든 상자의 85% 가 기준선 위다", async () => {
    assert.equal((await draw(7800, 4800, shadow(600, 45, 300), [20000, 17000])).top, 122.88)
    assert.equal((await draw(10000, 10000, shadow(300, 90, 1000), [20000, 17000])).top, 73.95)
    assert.equal((await draw(10000, 10000, shadow(300, 90, 300) + pen("NONE"), [20000, 17000])).top, 79.9)
  })
  it("그림자가 없거나 바깥 그림자가 아니면 기준선 위에 사진 높이 85% 를 얹는다", async () => {
    for (const fx of ["", shadow(300, 90, 300, "INSIDE"), shadow(20000, 90, 300), shadow(300, 90, 20000), shadow(NaN, 90, 300), pen("SOLID")]) assert.equal((await draw(10000, 10000, fx, [11000, 9350])).top, 8.5, fx)
  })
  it("줄 기록이 없으면 같은 높이로 다시 짠다", async () => {
    const plain = await draw(7800, 4800, "", null), cup = await draw(7800, 4800, shadow(600, 45, 300), null)
    assert.deepEqual([plain.top, cup.top, Math.round((cup.next - plain.next) * 100)], [0, 3.87, 1199])
    const bare = await draw(36158, 34978, pen("SOLID"), null), press = await draw(36158, 34978, shadow(300, 90, 300) + pen("SOLID"), null)
    assert.deepEqual([bare.top, press.top, Math.round((press.next - bare.next) * 100)], [0, 1.92, 984])
  })
})
