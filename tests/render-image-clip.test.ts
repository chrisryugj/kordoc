/**
 * 기준 크기(imgDim)가 없는 래스터 그림의 자르기 상자(imgClip). 상자는 화소 하나를 75 HWPUNIT(96 dpi)로 본 그림 전체에서 잰 값인데,
 * 종전엔 개체의 원래 크기(orgSz)에서 재서 그림 전체를 가리키는 상자가 왼쪽 위 일부만 확대하거나 그림 밖을 가리켜 빈 자리가 됐다
 * (rhwp issue8842 hpv 178쪽 336×290 화소 그림과 183쪽 화면 갈무리 둘, 한컴 2020 PDF 와 대조). 수치는 그 문서의 값이다
 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { zipHwpxParts } from "../src/hwp5/to-hwpx/zip-out.js"
import { renderDocumentToScene } from "../src/render/index.js"
import { HEAD, bigPng, section } from "./review50-render.js"

type Box = [left: number, top: number, right: number, bottom: number]
/** 그림 한 장을 100 × 50pt 자리에 놓은 문서의 그림 태그(자르면 바깥 svg 까지) */
async function drawn(name: string, data: Uint8Array, org: [number, number], clip: Box, dim?: [number, number]): Promise<string> {
  const pic = `<hp:pic id="p" textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:orgSz width="${org[0]}" height="${org[1]}"/><hc:img binaryItemIDRef="i1"/>` +
    `<hp:imgClip left="${clip[0]}" top="${clip[1]}" right="${clip[2]}" bottom="${clip[3]}"/>${dim ? `<hp:imgDim dimwidth="${dim[0]}" dimheight="${dim[1]}"/>` : ""}</hp:pic>`
  const doc = await zipHwpxParts(new Map<string, { data: Uint8Array | string; store?: boolean }>([
    ["mimetype", { data: "application/hwp+zip", store: true }], ["Contents/header.xml", { data: HEAD }],
    ["Contents/content.hpf", { data: `<opf:package><opf:manifest><opf:item id="i1" href="BinData/${name}"/></opf:manifest></opf:package>` }],
    ["Contents/section0.xml", { data: section(pic) }], [`BinData/${name}`, { data }],
  ]))
  const svg = (await renderDocumentToScene(doc)).pageSvgs.get(1)!
  return /(?:<svg [^>]*viewBox="([^"]*)"[^>]*>)?<use href="#bin0"[^>]*\/>/.exec(svg)![0].replace(/ (x|y)="[^"]*"/g, "")
}
/** 크기만 적은 JPEG 머리. app 은 그 앞 부가 정보(EXIF·색 프로필) 구간의 바이트 */
const jpeg = (w: number, h: number, app = 16): Uint8Array => {
  const parts: Buffer[] = [Buffer.of(0xff, 0xd8)]
  for (let left = app; left > 0; left -= 60_000) {
    const n = Math.min(left, 60_000), b = Buffer.alloc(n + 4)
    // 잘 눌리지 않는 값으로 채운다(색 프로필처럼)
    for (let i = 4, x = left; i < b.length; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = (x >>> 16) & 0x7f }
    b[0] = 0xff; b[1] = 0xe2; b.writeUInt16BE(n + 2, 2)
    parts.push(b)
  }
  const sof = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0])
  sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7)
  return Buffer.concat([...parts, sof, Buffer.alloc(64)])
}
const WHOLE = `<use href="#bin0" width="100" height="50"/>`

it("상자가 화소 크기와 같으면 그림 전체다(개체 원래 크기가 더 커도)", async () => {
  assert.equal(await drawn("a.png", bigPng(336, 290), [39150, 38850], [0, 0, 25200, 21780]), WHOLE)
  assert.equal(await drawn("b.png", bigPng(643, 873), [96450, 130950], [0, 0, 48240, 65460]), WHOLE)
  assert.equal(await drawn("c.jpg", jpeg(826, 1168), [93000, 131460], [0, 0, 61980, 87600]), WHOLE)
})

it("끝을 한 단위(60)나 그보다 적게 덜 적은 상자도 그만큼 자른다", async () => {
  // rhwp issue8483 report 22쪽: 한컴 2022 PDF 는 그림을 387.15pt 로 놓고 386.79pt 만 보이고, 2024 PDF 는 859×208 화소로 잘라 싣는다
  assert.equal(await drawn("a.png", bigPng(860, 209), [64500, 15660], [0, 0, 64440, 15600]),
    `<svg width="100" height="50" viewBox="0 0 644.4 156" preserveAspectRatio="none"><use href="#bin0" width="645" height="156.6"/>`)
  // 상자와 원래 크기가 같아도 같다(rhwp issue10217 5쪽: 한컴 2020 PDF 의 그림 ÷ 보이는 자리가 가로 1.00134·세로 1.00513)
  assert.equal(await drawn("b.png", bigPng(596, 157), [44640, 11700], [0, 0, 44640, 11700]),
    `<svg width="100" height="50" viewBox="0 0 446.4 117" preserveAspectRatio="none"><use href="#bin0" width="447" height="117.6"/>`)
  // 60 단위로 반올림하지 않고 화소 × 75 로 적은 상자(rhwp exam_math_no 5쪽: 107.34pt 그림에서 107.22pt 를 보인다)
  assert.equal(await drawn("c.png", bigPng(530, 990), [39750, 74250], [0, 0, 39750, 74250]),
    `<svg width="100" height="50" viewBox="0 0 397.5 742.5" preserveAspectRatio="none"><use href="#bin0" width="397.8" height="742.8"/>`)
})

it("일부만 보이는 그림: 화소 크기 공간에서 자른다", async () => {
  assert.equal(await drawn("a.png", bigPng(1399, 390), [44325, 28425], [57646, 5579, 94619, 29280]),
    `<svg width="100" height="50" viewBox="576.46 55.79 369.73 237.01" preserveAspectRatio="none"><use href="#bin0" width="1049.4" height="292.8"/>`)
  // 한글은 제 크기를 60 단위로 반올림한다: 세로 490화소는 36750 이 아니라 36780(보도자료 156782183 3쪽 사진)
  assert.equal(await drawn("c.png", bigPng(494, 490), [55590, 55170], [0, 3375, 37080, 30985]),
    `<svg width="100" height="50" viewBox="0 33.75 370.8 276.1" preserveAspectRatio="none"><use href="#bin0" width="370.8" height="367.8"/>`)
  // 아래쪽만 자른 JPEG. 종전엔 상자가 개체 원래 크기보다 커서 그림 전체를 눌러 그렸다
  assert.equal(await drawn("b.jpg", jpeg(1240, 2476), [11160, 22280], [0, 0, 93000, 108853]),
    `<svg width="100" height="50" viewBox="0 0 930 1088.53" preserveAspectRatio="none"><use href="#bin0" width="930" height="1857"/>`)
})

it("상자가 개체 원래 크기 밖까지 나가도 화소 크기 안이면 그 공간에서 자른다", async () => {
  // rhwp basic/interview.hwp 1쪽: 위아래만 조금 자른 640×480 사진. 원래 크기에서 재면 폭의 0.908(43605/48000)만 찼다
  assert.equal(await drawn("a.jpg", jpeg(640, 480), [43605, 32704], [0, 2950, 48000, 33676]),
    `<svg width="100" height="50" viewBox="0 29.5 480 307.26" preserveAspectRatio="none"><use href="#bin0" width="480" height="360"/>`)
})

it("JPEG 크기가 긴 부가 정보 뒤에 있어도 찾는다", async () => {
  assert.equal(await drawn("a.jpg", jpeg(826, 1168, 200_000), [93000, 131460], [0, 0, 61980, 87600]), WHOLE)
})

it("상자가 화소 크기 공간을 벗어나거나 크기를 모르는 그림은 개체 원래 크기로 잰다", async () => {
  // rhwp basic/interview.hwp: 상자와 원래 크기가 화소 크기의 세 배로 같다
  assert.equal(await drawn("a.png", bigPng(529, 749), [124080, 175440], [0, 0, 124080, 175440]), WHOLE)
  assert.equal(await drawn("b.jpg", Uint8Array.of(0xff, 0xd8, 0xff, 0xd9), [20000, 10000], [5000, 0, 20000, 10000]),
    `<svg width="100" height="50" viewBox="50 0 150 100" preserveAspectRatio="none"><use href="#bin0" width="200" height="100"/>`)
})

it("기준 크기가 있으면 그 공간이다", async () => {
  assert.equal(await drawn("a.png", bigPng(336, 290), [39150, 38850], [0, 0, 25200, 21780], [50400, 43560]),
    `<svg width="100" height="50" viewBox="0 0 252 217.8" preserveAspectRatio="none"><use href="#bin0" width="504" height="435.6"/>`)
})
