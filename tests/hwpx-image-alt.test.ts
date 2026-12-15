/**
 * imageAlt 를 HWPX 에도: 그림 개체 설명문(hp:shapeComment)을 PPTX·DOCX·PPT 와 같은 그림 블록 alt 와 다음 줄 *그림: 설명* 으로.
 * 한컴이 넣는 자동 설명("그림입니다. 원본 그림의 이름: …")·도형 이름 설명("사각형입니다.")은 종전처럼 빼고(userShapeComment),
 * 경로·그림 파일 이름·프로그램이 매긴 이름·숫자만은 다른 형식과 같은 cleanImageAlt 로 뺀다. 옵션을 끄면 출력 불변
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/index.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const PNG_STUB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const pic = (id: number, comment?: string) =>
  `<hp:pic id="${id}"><hp:img binaryItemIDRef="image1"/>${comment === undefined ? "" : `<hp:shapeComment>${comment}</hp:shapeComment>`}</hp:pic>`
const p = (inner: string) => `<hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const tc = (inner: string, col: number) =>
  `<hp:tc name="" header="0" borderFillIDRef="0"><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`

async function hwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`)
  zip.file("BinData/image1.png", PNG_STUB)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function run(body: string, options?: ParseOptions) {
  const r = await parse(await hwpx(body), options)
  assert.ok(r.success)
  return r
}

describe("HWPX 그림 설명(imageAlt)", () => {
  it("사람이 쓴 설명은 그림 다음 줄 *그림: 설명* 과 블록 alt 로", async () => {
    const r = await run(p(pic(1, "구청장 직인")), { imageAlt: true })
    assert.match(r.markdown, /!\[image\]\(image_001\.png\)\n\*그림: 구청장 직인\*/)
    assert.equal(r.blocks.find(b => b.type === "image")?.alt, "구청장 직인")
  })

  it("기본(끔)은 종전과 같다", async () => {
    const off = await run(p(pic(1, "구청장 직인")))
    assert.ok(!off.markdown.includes("그림:"))
    assert.equal(off.blocks.find(b => b.type === "image")?.alt, undefined)
  })

  it("한컴 자동 설명·경로·파일 이름·숫자만은 켜도 내지 않는다", async () => {
    const comments = ["그림입니다.\n원본 그림의 이름: x.jpg\n원본 그림의 크기: 가로 10px", "사각형입니다.", "C:\\Users\\kim\\Desktop\\a.png", "scan_0001.jpg", "EMB00001a2b", "12345"]
    const r = await run(p(comments.map((c, i) => pic(i + 1, c)).join("")), { imageAlt: true })
    assert.ok(!r.markdown.includes("그림:"), r.markdown)
    assert.ok(r.blocks.filter(b => b.type === "image").every(b => b.alt === undefined))
  })

  it("한글 영문판 자동 설명·원본 그림 이름과 크기가 든 설명은 켜도 내지 않는다", async () => {
    const comments = [
      "This&#160;is&#160;Picture.", "This&#160;is&#160;Rectangles.", "This is Rounded Rectangle",
      "현장 사진\n그림입니다.\n원본 그림의 이름: IMG_0001.jpg\n원본 그림의 크기: 가로 4032pixel, 세로 3024pixel",
      "냑펜 쑈콜놋 놘켠: sm.png 냑펜 쑈콜놋 먹쒸: 셨츤 511pixel, 흔츤 511pixel",
    ]
    const r = await run(p(comments.map((c, i) => pic(i + 1, c)).join("")), { imageAlt: true })
    assert.ok(!r.markdown.includes("그림:"), r.markdown)
    // 사람이 쓴 영어 설명·크기만 적은 설명은 그대로
    const kept = await run(p(pic(1, "This is my house.") + pic(2, "배치도 1200pixel 폭")), { imageAlt: true })
    assert.deepEqual(kept.blocks.filter(b => b.type === "image").map(b => b.alt), ["This is my house.", "배치도 1200pixel 폭"])
  })

  it("그림을 못 꺼낸 대체 문단 각주(기본 출력)도 설명 속 NUL·제어 문자를 뺀다", async () => {
    const missing = (id: number, comment: string) =>
      `<hp:pic id="${id}"><hp:img binaryItemIDRef="missing${id}"/><hp:shapeComment>${comment}</hp:shapeComment></hp:pic>`
    // 날 NUL 은 XML 파서가 글자로 넘기고, &#1; 은 U+0001 로 푼다(UTF-8 파일이라 짝 잃은 서러게이트는 U+FFFD 가 되어 들어온다)
    const r = await run(p(missing(1, "구청\u00000\u0000장&#1; 직인")))
    assert.ok(!r.markdown.includes("undefined"), JSON.stringify(r.markdown))
    assert.ok(!/[\u0000-\u0008\uD800-\uDFFF]/.test(r.markdown), JSON.stringify(r.markdown))
    assert.match(r.markdown, /\[이미지: missing1\] \(주: 구청0장 직인\)/)
  })

  it("여러 줄 설명은 한 줄로, 표 칸 안 그림은 칸 안 <br> 뒤에", async () => {
    const cell = `<hp:tbl rowCnt="1" colCnt="2"><hp:tr>${tc(p(pic(1, "1층\n배치도")), 0)}${tc(p("<hp:t>옆 칸</hp:t>"), 1)}</hp:tr></hp:tbl>`
    const r = await run(p(cell), { imageAlt: true })
    const t = r.blocks.find(b => b.type === "table")?.table
    assert.equal(t?.cells[0][0].blocks?.find(b => b.type === "image")?.alt, "1층 배치도")
    assert.ok(r.markdown.includes("<br>"), r.markdown)
    assert.ok(r.markdown.includes("그림: 1층 배치도"), r.markdown)
  })
})
