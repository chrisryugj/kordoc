/**
 * 그림 글머리표. 자리와 크기는 한컴 PDF 값이다(hwpspec 15·21쪽, 한글문서파일형식 5.0 10쪽, NewYear_s_Day 2쪽)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { bullet } from "../src/hwp5/to-hwpx/header.js"
import { existsSync, readFileSync } from "node:fs"
import { hwpToHwpx } from "../src/hwp5/to-hwpx/index.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:opf="http://www.idpf.org/2007/opf/"'
function bmp(w: number, h: number): Uint8Array {
  const row = Math.ceil(w * 3 / 4) * 4, b = Buffer.alloc(54 + row * h, 0x80)
  b.fill(0, 0, 54); b.write("BM", 0, "latin1"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14)
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28)
  return new Uint8Array(b)
}
const HEAD = '<hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/>'
const pic = (ref: string): string => `<hc:img binaryItemIDRef="${ref}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>`

/** 9pt 글 한 줄. 본문 왼쪽 위는 (10, 10)pt 이고 기준선은 10 + 7.65 */
async function page(inner: string, images: Record<string, Uint8Array> = {}): Promise<string> {
  const z = new JSZip(), ids = Object.keys(images)
  for (const id of ids) z.file(`BinData/${id}.bmp`, images[id])
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest>${ids.map(id => `<opf:item id="${id}" href="BinData/${id}.bmp" media-type="image/bmp" isEmbeded="1"/>`).join("")}</opf:manifest></opf:package>`)
  z.file("Contents/header.xml", `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="900"/></hh:charProperties><hh:bullets><hh:bullet id="1" char="●" useImage="1">${inner}</hh:bullet></hh:bullets>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/></hh:paraPr></hh:paraProperties></hh:head>`)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="765" spacing="452" horzpos="0" horzsize="38000"/></hp:linesegarray></hp:p></hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1)!
}
const use = (svg: string): number[] | undefined => /<use href="#bin\d+" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg)?.slice(1).map(Number)
const textX = (svg: string, ch: string): number => Number(new RegExp(`<text x="([\\d.]+)"[^>]*>${ch}<`).exec(svg)![1])

describe("render: 그림 글머리표", () => {
  it("글자 크기의 정사각형 안에 비율을 지켜 가운데 놓고, 글은 1em 과 간격 뒤에서 시작한다", async () => {
    const square = await page(pic("p") + HEAD, { p: bmp(60, 60) })
    assert.deepEqual(use(square), [10, 10, 9, 9])
    assert.equal(textX(square, "글"), 10 + 9 + 4.5)
    assert.ok(!square.includes("●"))
    // 61×75 그림: 16% 로 줄어 7.32 × 9
    const tall = await page(pic("p") + HEAD, { p: bmp(61, 75) })
    assert.deepEqual(use(tall), [10.84, 10, 7.32, 9])
    assert.equal(textX(tall, "글"), 23.5)
  })
  it("그림 정보가 없거나 그림을 찾지 못하면 글머리표 글자를 찍고 글 자리는 같다", async () => {
    for (const inner of [HEAD, pic("") + HEAD, pic("없는그림") + HEAD]) {
      const svg = await page(inner)
      assert.equal(use(svg), undefined)
      assert.equal(textX(svg, "●"), 10); assert.equal(textX(svg, "글"), 23.5)
    }
  })
})

describe("HWP → HWPX: 그림 글머리표", () => {
  const conv = (hex: string): string => bullet({ data: Buffer.from(hex, "hex") } as never, 1, id => `image${id}`)
  const head = "0800000000003200ffffffffcf25"
  it("23·25바이트 기록은 그림 번호가 두 바이트, 24바이트 기록은 한 바이트다", () => {
    assert.match(conv(head + "01000000" + "0000000d00"), /useImage="1"><hc:img binaryItemIDRef="image13" bright="0" contrast="0" effect="REAL_PIC" alpha="0"\/><hh:paraHead /)
    assert.match(conv(head + "01000000" + "f60a010401" + "0000"), /binaryItemIDRef="image260" bright="10" contrast="-10" effect="GRAY_SCALE"/)
    assert.match(conv(head + "01000000" + "00000004" + "1127"), /checkedChar="✑" useImage="1"><hc:img binaryItemIDRef="image4"/)
  })
  it("그림 번호가 없으면 참조를 비우고, 글자 글머리표에는 그림을 적지 않는다", () => {
    assert.match(conv(head + "01000000" + "0000000000"), /<hc:img binaryItemIDRef="" /)
    assert.match(conv(head + "00000000" + "0000000000"), /char="●" useImage="0"><hh:paraHead /)
  })
  const f = "bench/corpus/rhwp/hwpspec.hwp"
  it("hwpspec: 글머리표가 가리키는 그림이 파일에 들어간다", { skip: !existsSync(f) }, async () => {
    const z = await JSZip.loadAsync(await hwpToHwpx(readFileSync(f)))
    const ref = /<hh:bullet id="5"[^>]*><hc:img binaryItemIDRef="(image\d+)"/.exec(await z.file("Contents/header.xml")!.async("string"))![1]
    assert.ok(Object.keys(z.files).some(n => n.startsWith(`BinData/${ref}.`)))
  })
})
