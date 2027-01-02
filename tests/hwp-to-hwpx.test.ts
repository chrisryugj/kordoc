/**
 * hwpToHwpx (HWP 5.x → HWPX 서식 그대로 변환) — 합성 CFB 문서로 구조를, 코퍼스가 있으면 한글 저장 짝으로 글을 확인한다.
 * 속성 단위 일치율은 bench/hwp2hwpx.mjs 가 잰다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "module"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { hwpToHwpx, convertToHwpx, parse, patchHwp, fillForm } from "../src/index.js"
import { registerConvertTools } from "../src/mcp/tools-convert.js"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { needsRewrite, rewriteEdited } from "../src/roundtrip/rewrite-fallback.js"
import { _decryptDistributePayload, _extractAesKey } from "../src/hwp5/crypto.js"
import { createCipheriv } from "node:crypto"

const require = createRequire(import.meta.url)
const CFB = require("cfb")

const rec = (tagId: number, level: number, data: Buffer): Buffer => {
  const h = Buffer.alloc(4)
  h.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
  return Buffer.concat([h, data])
}
const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")

/** 문단 — runs: [글자 위치, 글자 모양 id] */
function paragraph(text: string, runs: Array<[number, number]> = [[0, 0]], level = 0, instanceId = 0, paraShape = 0): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length + 1, 0)
  header.writeUInt16LE(paraShape, 8)
  header.writeUInt16LE(runs.length, 12)
  header.writeUInt16LE(1, 16)
  header.writeUInt32LE(instanceId, 18)
  const cs = Buffer.alloc(8 * runs.length)
  runs.forEach(([p, id], i) => { cs.writeUInt32LE(p, i * 8); cs.writeUInt32LE(id, i * 8 + 4) })
  const seg = Buffer.alloc(36)
  seg.writeInt32LE(1000, 8)
  return Buffer.concat([rec(0x42, level, header), rec(0x43, level + 1, Buffer.concat([utf16(text), Buffer.from([0x0d, 0])])),
    rec(0x44, level + 1, cs), rec(0x45, level + 1, seg)])
}

/** 2×2 표 앵커 문단 — extra 는 글자 모양 다음에 둘 문단 레코드(영역 태그 등) */
function table2x2(cells: string[][], extra: Buffer = Buffer.alloc(0)): Buffer {
  const anchor = Buffer.alloc(16)
  anchor.writeUInt16LE(0x0b, 0)
  anchor.write(" lbt", 2, "ascii")
  anchor.writeUInt16LE(0x0b, 14)
  const text = Buffer.concat([anchor, Buffer.from([0x0d, 0])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length / 2, 0)
  header.writeUInt32LE(1 << 11, 4)
  header.writeUInt16LE(1, 12)
  const ctrl = Buffer.alloc(46)
  ctrl.write(" lbt", 0, "ascii")
  ctrl.writeUInt32LE((1 << 0) | (2 << 26), 4) // 글자처럼 취급 · 표 번호
  ctrl.writeUInt32LE(20000, 16)
  ctrl.writeUInt32LE(2000, 20)
  ctrl.writeUInt32LE(777, 36) // 인스턴스 id
  const table = Buffer.alloc(26)
  table.writeUInt32LE(0b0110, 0) // 셀 단위 나눔 · 제목 줄 반복
  table.writeUInt16LE(2, 4)
  table.writeUInt16LE(2, 6)
  table.writeUInt16LE(2, 18)
  table.writeUInt16LE(2, 20)
  table.writeUInt16LE(1, 22) // 테두리
  const parts = [rec(0x42, 0, header), rec(0x43, 1, text), rec(0x44, 1, Buffer.alloc(8)), extra, rec(0x47, 1, ctrl), rec(0x4d, 2, table)]
  for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
    const lh = Buffer.alloc(34)
    lh.writeUInt16LE(1, 0)
    lh.writeUInt16LE(c, 8)
    lh.writeUInt16LE(r, 10)
    lh.writeUInt16LE(1, 12)
    lh.writeUInt16LE(1, 14)
    lh.writeUInt32LE(10000, 16)
    lh.writeUInt32LE(1000, 20)
    parts.push(rec(0x48, 2, lh), paragraph(cells[r][c], [[0, 0]], 2, 0x80000000))
  }
  return Buffer.concat(parts)
}

/** 글자처럼 취급한 사각형 앵커 문단 — 바깥 여백(왼·오·위·아래)·그림자(종류·x·y) */
function rectGso(margin: number[], shadow: [number, number, number], instanceId = 555): Buffer {
  const anchor = Buffer.alloc(16)
  anchor.writeUInt16LE(0x0b, 0)
  anchor.write(" osg", 2, "ascii")
  anchor.writeUInt16LE(0x0b, 14)
  const text = Buffer.concat([anchor, Buffer.from([0x0d, 0])])
  const header = Buffer.alloc(24)
  header.writeUInt32LE(text.length / 2, 0)
  header.writeUInt32LE(1 << 11, 4)
  header.writeUInt16LE(1, 12)
  const ctrl = Buffer.alloc(46)
  ctrl.write(" osg", 0, "ascii")
  ctrl.writeUInt32LE(1, 4) // 글자처럼 취급
  ctrl.writeUInt32LE(10000, 16)
  ctrl.writeUInt32LE(3000, 20)
  margin.forEach((v, i) => ctrl.writeInt16LE(v, 28 + 2 * i))
  ctrl.writeUInt32LE(instanceId, 36)
  const comp = Buffer.alloc(8 + 44 + 48 + 13 + 8 + 16 + 6)
  comp.write("cer$cer$", 0, "latin1")
  comp.writeUInt32LE(10000, 20)
  comp.writeUInt32LE(3000, 24)
  comp.writeUInt32LE(10000, 28)
  comp.writeUInt32LE(3000, 32)
  comp.writeDoubleLE(1, 52) // 변환 행렬
  comp.writeDoubleLE(1, 52 + 32)
  const s = 52 + 48 + 13 + 8 // 선(13) · 채우기 없음(종류 0·추가 길이 0) 뒤 그림자
  comp.writeUInt32LE(shadow[0], s)
  comp.writeUInt32LE(0xb2b2b2, s + 4)
  comp.writeInt32LE(shadow[1], s + 8)
  comp.writeInt32LE(shadow[2], s + 12)
  return Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, text), rec(0x44, 1, Buffer.alloc(8)), rec(0x47, 1, ctrl),
    rec(0x4c, 2, comp), rec(0x4f, 3, Buffer.alloc(33))])
}

/** 문단 모양 기록(58바이트) — 왼쪽 여백·속성2 */
function paraShapeRec(left: number, attr2 = 0): Buffer {
  const d = Buffer.alloc(58)
  d.writeInt32LE(left, 4)
  d.writeInt32LE(160, 24)
  d.writeUInt32LE(attr2, 42)
  d.writeUInt32LE(160, 50)
  return rec(0x19, 0, d)
}

function buildHwp(section: Buffer, docInfo = Buffer.alloc(0), extra: Record<string, Buffer> = {}): Uint8Array {
  const fileHeader = Buffer.alloc(256)
  fileHeader.write("HWP Document File", 0, "ascii")
  fileHeader.writeUInt32LE(0x05010100, 32)
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/FileHeader", fileHeader)
  CFB.utils.cfb_add(cfb, "/DocInfo", docInfo)
  CFB.utils.cfb_add(cfb, "/BodyText/Section0", section)
  CFB.utils.cfb_add(cfb, "/PrvText", utf16("미리보기"))
  for (const [path, data] of Object.entries(extra)) CFB.utils.cfb_add(cfb, path, data)
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

/**
 * 배포용 문서 — 본문을 ViewText/Section0 에 DISTRIBUTE_DOC_DATA(256바이트 payload) + AES-128 ECB 로 넣고 BodyText 에는 안내 문구만,
 * FileHeader 속성 비트 2 를 세운다. AES 키는 payload 를 복호한 값에서 꺼낸다(공개 HWP 5.0 배포용 문서 구조)
 */
function distributionHwp(section: Buffer): Uint8Array {
  const payload = Buffer.alloc(256)
  for (let i = 0; i < 256; i++) payload[i] = (i * 37 + 11) & 0xff
  const key = _extractAesKey(_decryptDistributePayload(payload))
  const body = Buffer.concat([section, Buffer.alloc((16 - (section.length % 16)) % 16)])
  const aes = createCipheriv("aes-128-ecb", key, null).setAutoPadding(false)
  const viewText = Buffer.concat([rec(0x1c, 0, payload), aes.update(body), aes.final()])
  const cfb = CFB.read(Buffer.from(buildHwp(paragraph("이 문서는 상위 버전의 배포용 문서입니다."), Buffer.alloc(0), { "/ViewText/Section0": viewText })), { type: "buffer" })
  const fh = CFB.find(cfb, "/FileHeader")
  const hdr = Buffer.from(fh.content)
  hdr.writeUInt32LE(hdr.readUInt32LE(36) | 4, 36)
  fh.content = hdr
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

async function sectionOf(hwpx: Uint8Array): Promise<string> {
  return (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
}

describe("hwpToHwpx — 합성 문서", () => {
  it("문단 글을 글자 모양 구간마다 run 으로 나누고 문단 id·줄 캐시를 옮긴다", async () => {
    const hwp = buildHwp(Buffer.concat([paragraph("굵은앞 보통뒤", [[0, 1], [3, 0]], 0, 1234), paragraph("둘째 문단")]))
    const xml = await sectionOf(await hwpToHwpx(hwp))
    assert.match(xml, /<hp:p id="1234" paraPrIDRef="0"/)
    assert.match(xml, /<hp:run charPrIDRef="1"><hp:t>굵은앞<\/hp:t><\/hp:run><hp:run charPrIDRef="0"><hp:t> 보통뒤<\/hp:t><\/hp:run>/)
    assert.match(xml, /<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000"/)
  })

  it("표를 칸·주소·병합째 옮기고 개체 뒤 빈 글 자리를 둔다", async () => {
    const hwp = buildHwp(Buffer.concat([paragraph("표 앞"), table2x2([["가", "나"], ["다", "라"]])]))
    const out = await hwpToHwpx(hwp)
    const xml = await sectionOf(out)
    assert.match(xml, /<hp:tbl id="777"[^>]* numberingType="TABLE"[^>]* pageBreak="CELL" repeatHeader="1" rowCnt="2" colCnt="2"/)
    assert.match(xml, /<hp:pos treatAsChar="1"/)
    assert.equal((xml.match(/<hp:tc /g) ?? []).length, 4)
    assert.match(xml, /<\/hp:tbl><hp:t\/><\/hp:run>/)
    const md = (await parse(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer)).markdown
    for (const s of ["표 앞", "가", "나", "다", "라"]) assert.ok(md.includes(s), md)
  })

  it("기록이 같은 문단 모양은 하나로 합쳐 참조를 다시 매기고, 홀수 여백은 HwpUnitChar 갈래에 CHAR, 글 방향은 속성2 비트 3", async () => {
    const docInfo = Buffer.concat([paraShapeRec(0), paraShapeRec(1, 1 << 3), paraShapeRec(0)])
    const hwp = buildHwp(Buffer.concat([paragraph("첫", [[0, 0]], 0, 0, 2), paragraph("둘", [[0, 0]], 0, 0, 1)]), docInfo)
    const zip = await JSZip.loadAsync(await hwpToHwpx(hwp))
    const header = await zip.file("Contents/header.xml")!.async("string")
    assert.match(header, /<hh:paraProperties itemCnt="2">/)
    assert.match(header, /<hh:paraPr id="0"[^>]* textDir="AUTO">/)
    assert.match(header, /<hh:paraPr id="1"[^>]* textDir="LTR">[\s\S]*?HwpUnitChar"><hh:margin><hc:intent value="0" unit="HWPUNIT"\/><hc:left value="0" unit="CHAR"\/>/)
    assert.match(header, /<hp:default><hh:margin><hc:intent value="0" unit="HWPUNIT"\/><hc:left value="1" unit="HWPUNIT"\/>/)
    assert.deepEqual([...(await sectionOf(await zip.generateAsync({ type: "uint8array" }))).matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"/g)].map(m => m[1]), ["0", "1"])
  })

  it("체크형 글머리표의 켜짐은 속성2 비트 7 이다. 모두 꺼진 것으로 옮겨 ☑ 가 ☐ 로 나왔다", async () => {
    const docInfo = Buffer.concat([paraShapeRec(0, 1 << 7), paraShapeRec(0, 0x7f), paraShapeRec(1)])
    const header = await (await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("글"), docInfo)))).file("Contents/header.xml")!.async("string")
    assert.deepEqual([...header.matchAll(/<hh:paraPr id="\d+"[^>]* checked="(\d)"/g)].map(m => m[1]), ["1", "0", "0"])
  })

  it("글자 단위 여백은 (저장값 − 1) / 2 개다. 음수도 같다", async () => {
    // 한컴이 HWP 와 HWPX 로 저장한 짝(rhwp para-unit-01 내어쓰기 −1579 → −790, rowbreak-problem-pages −519 → −260)
    const saved = [-1579, -1580, 2001], docInfo = Buffer.concat(saved.map(v => paraShapeRec(v)))
    const hwp = buildHwp(Buffer.concat(saved.map((_, i) => paragraph("글", [[0, 0]], 0, 0, i))), docInfo)
    const header = await (await JSZip.loadAsync(await hwpToHwpx(hwp))).file("Contents/header.xml")!.async("string")
    assert.deepEqual([...header.matchAll(/HwpUnitChar"><hh:margin><hc:intent [^>]*><hc:left value="(-?\d+)" unit="(\w+)"/g)].map(m => [m[1], m[2]]),
      [["-790", "CHAR"], ["-790", "HWPUNIT"], ["1000", "CHAR"]])
  })

  it("없는 테두리 0번 참조(옛 판의 '테두리 없음')는 한글처럼 빈 테두리를 1번에 끼우고 번호를 민다", async () => {
    const zip = await JSZip.loadAsync(await hwpToHwpx(buildHwp(table2x2([["가", "나"], ["다", "라"]]))))
    const header = await zip.file("Contents/header.xml")!.async("string")
    assert.match(header, /<hh:borderFills itemCnt="1"><hh:borderFill id="1" [^>]*><hh:slash type="NONE"[^>]*\/><hh:backSlash type="NONE"[^>]*\/><hh:leftBorder type="NONE" width="0.1 mm"/)
    const xml = await sectionOf(await zip.generateAsync({ type: "uint8array" }))
    assert.doesNotMatch(xml, /borderFillIDRef="0"/)
    assert.equal((xml.match(/<hp:tc [^>]*borderFillIDRef="1"/g) ?? []).length, 4)
  })

  it("MemoExtended 스트림(메모 id·부모 id 쌍)을 Contents/memoExtended.xml 로 옮긴다", async () => {
    const data = Buffer.alloc(20)
    data.writeUInt32LE(2, 0)
    ;[11, 21, 12, 22].forEach((v, i) => data.writeUInt32LE(v, 4 + i * 4))
    const zip = await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), Buffer.alloc(0), { "/MemoExtended": rec(0x65, 0, data) })))
    assert.match(await zip.file("Contents/memoExtended.xml")!.async("string"),
      /<he:memosEx xmlns:he="http:\/\/www\.hancom\.co\.kr\/hwpml\/2021\/extended"><he:memo id="11" parentId="21"\/><he:memo id="12" parentId="22"\/><\/he:memosEx>$/)
    assert.match(await zip.file("Contents/content.hpf")!.async("string"), /<opf:item id="memoextended" href="Contents\/memoExtended\.xml" media-type="application\/xml"\/>/)
  })

  it("배포용 문서는 복호한 ViewText 본문으로 보통 HWPX 를 쓴다", async () => {
    const section = Buffer.concat([paragraph("배포용 본문", [[0, 0]], 0, 41), table2x2([["가", "나"], ["다", "라"]])])
    const dist = distributionHwp(section)
    const out = await hwpToHwpx(dist)
    const xml = await sectionOf(out)
    assert.match(xml, /<hp:p id="41"[^>]*><hp:run charPrIDRef="0"><hp:t>배포용 본문<\/hp:t>/)
    assert.match(xml, /<hp:tbl id="777"/)
    assert.doesNotMatch(xml, /상위 버전의 배포용/)
    // 같은 본문을 보통 문서로 둔 것과 섹션이 같다
    assert.equal(await sectionOf(await hwpToHwpx(buildHwp(section))), xml)
    const md = (await parse(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer)).markdown
    for (const t of ["배포용 본문", "가", "나", "다", "라"]) assert.ok(md.includes(t), md)
  })

  it("평행 그림자가 개체 밖으로 나간 만큼을 바깥 여백에서 뺀다 (HWP 여백은 그림자를 품는다)", async () => {
    const xml = await sectionOf(await hwpToHwpx(buildHwp(Buffer.concat([
      rectGso([0, 883, 0, 883], [4, 283, 283], 1), // 오른쪽 아래 283 → 오른쪽·아래 883
      rectGso([101, 202, 303, 404], [1, 300, 700], 2), // 왼쪽 위 (300 − 600, 700 − 600) → 왼쪽 300 · 아래 100
      rectGso([101, 202, 303, 404], [0, 300, 700], 3), // 그림자 없음
      rectGso([101, 202, 303, 404], [5, 250, 250], 4), // 기울인 그림자는 그대로
    ]))))
    const margins = [...xml.matchAll(/<hp:outMargin ([^>]*)\/>/g)].map(m => m[1])
    assert.deepEqual(margins, ['left="0" right="0" top="0" bottom="0"', 'left="4294967097" right="202" top="303" bottom="304"',
      'left="101" right="202" top="303" bottom="404"', 'left="101" right="202" top="303" bottom="404"'])
    assert.match(xml, /<hp:rect id="1"[\s\S]*?<hp:shadow type="PARELLEL_RIGHTBOTTOM" color="#B2B2B2" offsetX="283" offsetY="283"/)
  })

  it("투명도 바이트가 있는 색은 한글처럼 그 바이트를 앞자리 0 없이 붙인다", async () => {
    const bf = Buffer.alloc(2 + 6 * 5 + 8)
    ;[0x0aa0fc10, 0xff000000, 0x10000000, 0x00563412].forEach((c, i) => { bf[2 + 6 * i] = 1; bf.writeUInt32LE(c, 2 + 6 * i + 2) })
    const zip = await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), rec(0x14, 0, bf))))
    const header = await zip.file("Contents/header.xml")!.async("string")
    assert.deepEqual([...header.matchAll(/<hh:(left|right|top|bottom)Border [^>]*color="([^"]+)"/g)].map(m => m[2]),
      ["#A10FCA0", "#FF000000", "#10000000", "#123456"])
  })

  it("변경 추적 설정 기록이 없으면 한글 기본값 56, 있으면 기록 값", async () => {
    const config = async (docInfo: Buffer): Promise<string | undefined> => (await (await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), docInfo))))
      .file("Contents/header.xml")!.async("string")).match(/<hh:trackchageConfig flags="(\d+)"\/>/)?.[1]
    const track = Buffer.alloc(1032)
    track.writeUInt32LE(60, 0)
    assert.equal(await config(Buffer.alloc(0)), "56")
    assert.equal(await config(rec(0x20, 0, track)), "60")
  })

  it("같은 문단에 똑같은 쪽 번호 위치가 둘이면 한글처럼 둘 다 쓴다", async () => {
    /** 쪽 번호 위치 컨트롤(아래 가운데, 줄표) n 개 뒤 글 */
    const pageNumPara = (n: number, tail: string): Buffer => {
      const ch = Buffer.alloc(16)
      ch.writeUInt16LE(0x15, 0)
      ch.write("pngp", 2, "latin1")
      ch.writeUInt16LE(0x15, 14)
      const text = Buffer.concat([...Array(n).fill(ch), utf16(tail), Buffer.from([0x0d, 0])])
      const header = Buffer.alloc(24)
      header.writeUInt32LE(text.length / 2, 0)
      header.writeUInt16LE(1, 12)
      const ctrl = Buffer.alloc(16)
      ctrl.write("pngp", 0, "latin1")
      ctrl.writeUInt32LE(5 << 8, 4)
      ctrl.writeUInt16LE(0x2d, 14)
      return Buffer.concat([rec(0x42, 0, header), rec(0x43, 1, text), rec(0x44, 1, Buffer.alloc(8)), ...Array(n).fill(rec(0x47, 1, ctrl))])
    }
    const xml = await sectionOf(await hwpToHwpx(buildHwp(Buffer.concat([pageNumPara(2, "첫 문단"), pageNumPara(1, "둘째 문단")]))))
    const pageNum = '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>'
    assert.equal(xml.split(pageNum).length - 1, 3)
    assert.ok(xml.includes(`<hp:run charPrIDRef="0">${pageNum}${pageNum}<hp:t>첫 문단</hp:t></hp:run>`), xml)
    assert.ok(xml.includes(`<hp:run charPrIDRef="0">${pageNum}<hp:t>둘째 문단</hp:t></hp:run>`), xml)
  })

  it("글자가 없는 빈 문단에서 열린 지움 구간도 deleteEnd 를 같은 문단에 남긴다 (짝 없는 deleteBegin 이면 다시 읽을 때 뒤 본문이 모두 지운 글이 됐다)", async () => {
    const range = (s: number, e: number): Buffer => { const d = Buffer.alloc(12); d.writeUInt32LE(s, 0); d.writeUInt32LE(e, 4); d.writeUInt32LE(((0x11 << 24) | 1) >>> 0, 8); return rec(0x46, 1, d) }
    // 글 레코드 없이 문단 끝만 있는 문단. 지움 구간이 문단 끝을 넘는다(0~1)
    const header = Buffer.alloc(24); header.writeUInt32LE(1, 0); header.writeUInt16LE(1, 12); header.writeUInt16LE(1, 16)
    const seg = Buffer.alloc(36); seg.writeInt32LE(1000, 8)
    const empty = Buffer.concat([rec(0x42, 0, header), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, seg), range(0, 1)])
    const body = Buffer.concat([paragraph("앞 글"), paragraph("뒤 글")])
    const view = Buffer.concat([paragraph("앞 글"), empty, paragraph("뒤 글")])
    const cfb = CFB.read(Buffer.from(buildHwp(body, Buffer.alloc(0), { "/ViewText/Section0": view })), { type: "buffer" })
    const fh = CFB.find(cfb, "/FileHeader")
    const hdr = Buffer.from(fh.content)
    hdr.writeUInt32LE(hdr.readUInt32LE(36) | (1 << 14), 36)
    fh.content = hdr
    const hwpx = await hwpToHwpx(new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer))
    const xml = await (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
    assert.match(xml, /<hp:deleteBegin Id="1" TcId="1"\/><hp:deleteEnd Id="1" TcId="1" paraend="1"\/>/)
    const md = (await parse(hwpx)).markdown
    assert.ok(md.includes("뒤 글"), md)
  })

  it("변경 추적 문서는 ViewText 를 옮겨 지운 글·표를 deleteBegin·deleteEnd 로 남기고 변경 목록·작성자를 header 에 쓴다", async () => {
    const range = (...tags: Array<[number, number, number, number]>): Buffer => {
      const d = Buffer.alloc(12 * tags.length)
      tags.forEach(([s, e, kind, v], i) => { d.writeUInt32LE(s, i * 12); d.writeUInt32LE(e, i * 12 + 4); d.writeUInt32LE(((kind << 24) | v) >>> 0, i * 12 + 8) })
      return rec(0x46, 1, d)
    }
    // 지금 내용(BodyText)에는 지운 글·표가 없다. ViewText: "지운 글"(0~4, 지움 1·글자 모양 바꿈 3) + "남은 글", 지운 표 문단
    const body = paragraph("남은 글", [[0, 1]], 0, 61)
    const view = Buffer.concat([paragraph("지운 글남은 글", [[0, 0], [4, 1]], 0, 61), range([0, 4, 0x11, 1], [0, 4, 0x12, 3], [0, 8, 0x13, 2]),
      table2x2([["가", "나"], ["다", "라"]]), range([0, 8, 0x11, 1])])
    const change = (type: number, minute: number, extra: number[], hide: number): Buffer => {
      const d = Buffer.alloc(14 + 8 + 4 * extra.length + 4)
      d.writeUInt32LE(type, 0)
      ;[2026, 6, 5, 18, minute].forEach((v, i) => d.writeUInt16LE(v, 4 + 2 * i))
      d.writeUInt32LE(1, 14)
      d.writeUInt32LE(4 * extra.length, 18)
      extra.forEach((v, i) => d.writeUInt32LE(v, 22 + 4 * i))
      d.writeUInt32LE(hide, 22 + 4 * extra.length)
      return rec(0x60, 0, d)
    }
    const author = Buffer.concat([Buffer.from([4, 0, 0, 0]), utf16("user"), Buffer.from([1, 0, 0, 0, 0x1b, 0xc3, 0x70, 0x5b])])
    const docInfo = Buffer.concat([rec(0x61, 0, author), change(0x11, 32, [], 1), change(0x13, 36, [0], 0), change(0x12, 36, [0], 0)])
    const cfb = CFB.read(Buffer.from(buildHwp(body, docInfo, { "/ViewText/Section0": view })), { type: "buffer" })
    const fh = CFB.find(cfb, "/FileHeader")
    const hdr = Buffer.from(fh.content)
    hdr.writeUInt32LE(hdr.readUInt32LE(36) | (1 << 14), 36)
    fh.content = hdr
    const zip = await JSZip.loadAsync(await hwpToHwpx(new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)))
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    assert.match(xml, /<hp:p id="61" [^>]* merged="0" paraTcId="2"><hp:run charPrIDRef="0" charTcId="3"><hp:t><hp:deleteBegin Id="1" TcId="1"\/>지운 글<hp:deleteEnd Id="1" TcId="1" paraend="0"\/><\/hp:t><\/hp:run><hp:run charPrIDRef="1"><hp:t>남은 글<\/hp:t><\/hp:run>/)
    assert.match(xml, /<hp:t><hp:deleteBegin Id="2" TcId="1"\/><\/hp:t><hp:tbl [\s\S]*<\/hp:tbl><hp:t><hp:deleteEnd Id="2" TcId="1" paraend="0"\/><\/hp:t><hp:t\/><\/hp:run>/)
    const header = await zip.file("Contents/header.xml")!.async("string")
    // 한글처럼 지역 시각을 이 컴퓨터 시간대로 UTC 로
    const utc = (m: number): string => new Date(2026, 5, 5, 18, m).toISOString().replace(/\.\d+Z$/, "Z")
    assert.ok(header.includes('<hh:trackChanges itemCnt="3">'
      + `<hh:trackChange type="Delete" date="${utc(32)}" authorID="1" hide="1" id="1"/>`
      + `<hh:trackChange type="ParaShape" date="${utc(36)}" authorID="1" hide="0" id="2" parashapeID="0"/>`
      + `<hh:trackChange type="CharShape" date="${utc(36)}" authorID="1" hide="0" id="3" charshapeID="0"/></hh:trackChanges>`
      + '<hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor name="user" mark="1" id="1"/></hh:trackChangeAuthors></hh:refList>'), header)
  })

  it("본문(BodyText)에 지움 구간이 남은 변경 추적 문서 — HWP 로 읽어도 HWPX 로 옮겨 읽은 것처럼 지운 글을 빼고 경고를 낸다", async () => {
    const range = (s: number, e: number): Buffer => { const d = Buffer.alloc(12); d.writeUInt32LE(s, 0); d.writeUInt32LE(e, 4); d.writeUInt32LE(((0x11 << 24) | 1) >>> 0, 8); return rec(0x46, 1, d) }
    const body = Buffer.concat([paragraph("옛 제목새 제목"), range(0, 4), paragraph("본문 글")])
    const withFlags = (flags: number): Uint8Array => {
      const cfb = CFB.read(Buffer.from(buildHwp(body)), { type: "buffer" })
      const fh = CFB.find(cfb, "/FileHeader")
      const hdr = Buffer.from(fh.content)
      hdr.writeUInt32LE(hdr.readUInt32LE(36) | flags, 36)
      fh.content = hdr
      return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
    }
    const tracked = withFlags(1 << 14)
    const fromHwp = await parse(tracked)
    const fromHwpx = await parse(await hwpToHwpx(tracked))
    assert.equal(fromHwp.markdown.trim(), "새 제목\n\n본문 글")
    assert.equal(fromHwp.markdown, fromHwpx.markdown)
    assert.ok(fromHwp.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"), JSON.stringify(fromHwp.warnings))
    // 변경 추적 문서가 아니면 영역 태그를 지움으로 읽지 않는다 — 종전대로 글을 모두 낸다
    assert.equal((await parse(withFlags(0))).markdown.trim(), "옛 제목새 제목\n\n본문 글")
  })

  it("변경 추적으로 지운 표 — HWP 로 읽어도 HWPX 로 옮겨 읽은 것처럼 표를 내지 않는다", async () => {
    const range = (s: number, e: number): Buffer => { const d = Buffer.alloc(12); d.writeUInt32LE(s, 0); d.writeUInt32LE(e, 4); d.writeUInt32LE(((0x11 << 24) | 1) >>> 0, 8); return rec(0x46, 1, d) }
    const tracked = (body: Buffer): Uint8Array => {
      const cfb = CFB.read(Buffer.from(buildHwp(body)), { type: "buffer" })
      const fh = CFB.find(cfb, "/FileHeader")
      const hdr = Buffer.from(fh.content)
      hdr.writeUInt32LE(hdr.readUInt32LE(36) | (1 << 14), 36)
      fh.content = hdr
      return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
    }
    // 표 컨트롤 문자(위치 0~7)가 지움 구간 안 — 표째 지운 문서
    const deleted = tracked(Buffer.concat([paragraph("남는 글"), table2x2([["가", "나"], ["다", "라"]], range(0, 8))]))
    const fromHwp = await parse(deleted)
    const fromHwpx = await parse(await hwpToHwpx(deleted))
    assert.equal(fromHwp.markdown.trim(), "남는 글")
    assert.equal(fromHwp.markdown, fromHwpx.markdown)
    assert.ok(fromHwp.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"), JSON.stringify(fromHwp.warnings))
    // 지움 구간이 표 앞 글자에서 끝나면 표는 남는다
    const kept = await parse(tracked(Buffer.concat([paragraph("남는 글"), table2x2([["가", "나"], ["다", "라"]], range(8, 9))])))
    assert.match(kept.markdown, /가/)
  })

  it("형광펜 끝은 끝 앞 글자의 run 에서 닫고, 문단 끝 run 에서 닫힌 것이면 그 run 에 빈 글 마디를 둔다", async () => {
    const pen = (s: number, e: number): Buffer => {
      const d = Buffer.alloc(12)
      d.writeUInt32LE(s, 0); d.writeUInt32LE(e, 4); d.writeUInt32LE(((2 << 24) | 0xffff00) >>> 0, 8)
      return rec(0x46, 1, d)
    }
    const runs: Array<[number, number]> = [[0, 0], [2, 1], [5, 2]]
    const xml = await sectionOf(await hwpToHwpx(buildHwp(Buffer.concat([paragraph("가나다라마", runs), pen(0, 2), paragraph("가나다라마", runs), pen(2, 5)]))))
    const begin = '<hp:markpenBegin color="#00FFFF"/>'
    assert.ok(xml.includes(`<hp:run charPrIDRef="0"><hp:t>${begin}가나<hp:markpenEnd/></hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>다라마</hp:t></hp:run><hp:run charPrIDRef="2"/>`), xml)
    assert.ok(xml.includes(`<hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>${begin}다라마<hp:markpenEnd/></hp:t></hp:run><hp:run charPrIDRef="2"><hp:t/></hp:run>`), xml)
  })

  it("메모 모양은 선 종류가 굵기보다 앞이다", async () => {
    const memo = Buffer.alloc(22)
    memo.writeUInt32LE(15591, 0)
    memo[4] = 1 // 선 종류(실선)
    memo[5] = 3 // 선 굵기
    const zip = await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), rec(0x5c, 0, memo))))
    assert.match(await zip.file("Contents/header.xml")!.async("string"), /<hh:memoPr id="1" width="15591" lineWidth="3" lineType="SOLID"/)
  })

  it("DOC_DATA 의 인쇄 묶음을 settings.xml PrintInfo 로 옮기고, 레코드가 없으면 쓰지 않는다 (가로 쪽이 세로로 열리던 #238)", async () => {
    // 한글 저장본 꼴: 묶음 0x021c ⊃ 인쇄 묶음 0x0207(항목 8개). 인쇄 방식 4·확대 100
    const items: Array<[number, number, number]> = [[0x4006, 6, 4], [0x400e, 6, 0], [0x400a, 6, 0], [0x401f, 7, 100], [0x401d, 6, 0], [0x401a, 6, 0], [0x4010, 7, 0], [0x4020, 7, 100]]
    const set = (id: number, n: number) => { const b = Buffer.alloc(6); b.writeUInt16LE(id, 0); b.writeInt16LE(n, 2); return b }
    const item = ([id, t, v]: [number, number, number]) => { const b = Buffer.alloc(8); b.writeUInt16LE(id, 0); b.writeUInt16LE(t, 2); b.writeUInt32LE(v, 4); return b }
    const head = Buffer.alloc(4); head.writeUInt16LE(0x0207, 0); head.writeUInt16LE(0x8000, 2)
    const docData = rec(0x1b, 0, Buffer.concat([set(0x021c, 1), head, set(0x0207, items.length), ...items.map(item)]))
    const settings = async (docInfo?: Buffer) => (await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), docInfo)))).file("settings.xml")!.async("string")
    const xml = await settings(docData)
    assert.ok(xml.includes('<config:config-item-set name="PrintInfo"><config:config-item name="PrintAutoFootNote" type="boolean">false</config:config-item>'
      + '<config:config-item name="PrintAutoHeadNote" type="boolean">false</config:config-item><config:config-item name="PrintMethod" type="short">4</config:config-item>'
      + '<config:config-item name="OverlapSize" type="short">0</config:config-item><config:config-item name="PrintCropMark" type="short">0</config:config-item>'
      + '<config:config-item name="BinderHoleType" type="short">0</config:config-item><config:config-item name="ZoomX" type="short">100</config:config-item>'
      + '<config:config-item name="ZoomY" type="short">100</config:config-item></config:config-item-set></ha:HWPApplicationSetting>'), xml)
    assert.ok(!(await settings()).includes("PrintInfo"))
  })

  it("패키지에 한글이 읽는 항목을 갖춘다", async () => {
    const zip = await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"))))
    for (const n of ["mimetype", "version.xml", "Contents/header.xml", "Contents/section0.xml", "Contents/content.hpf",
      "META-INF/container.xml", "META-INF/manifest.xml", "META-INF/container.rdf", "settings.xml", "Preview/PrvText.txt"]) {
      assert.ok(zip.file(n), n)
    }
    assert.equal(await zip.file("mimetype")!.async("string"), "application/hwp+zip")
    assert.equal(await zip.file("Preview/PrvText.txt")!.async("string"), "미리보기")
  })
})

describe("patch 대체본 — HWP 원본", () => {
  it("HWP 제자리 수정이 못 하는 문단 추가를 서식 그대로 바꾼 HWPX 에 그 자리에서 반영한다", async () => {
    const hwp = buildHwp(Buffer.concat([paragraph("첫 문단", [[0, 0]], 0, 11), paragraph("둘째 문단", [[0, 1]], 0, 12), paragraph("셋째 문단", [[0, 0]], 0, 13)]))
    // HWP 제자리는 본뜰 제목이 없는 새 제목을 더하지 않는다
    const edited = "첫 문단 고침\n\n둘째 문단\n\n## 늘린 제목\n\n셋째 문단"
    assert.ok(needsRewrite(await patchHwp(hwp, edited)))
    const r = await rewriteEdited(hwp, false, edited, true)
    assert.ok(r)
    assert.equal(r.how, "patch")
    const md = (await parse(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength) as ArrayBuffer, { layoutTables: "keep" })).markdown
    assert.equal(md.trim(), edited.replace("## ", ""))
    assert.ok(r.warnings.some(w => w.includes("본뜰 제목 문단이 없어")), "모양을 만들지 못한 것은 알린다")
    const xml = await sectionOf(r.data)
    for (const id of [11, 12, 13]) assert.match(xml, new RegExp(`<hp:p id="${id}"`))
    assert.match(xml, /<hp:run charPrIDRef="1"><hp:t>둘째 문단<\/hp:t>/)
  })
})

describe("convertToHwpx·CLI·MCP — 저장 경로", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-to-hwpx-"))
  const src = join(dir, "보고.hwp")
  writeFileSync(src, buildHwp(paragraph("본문")))
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, ...args], { encoding: "utf8", timeout: 60000 })
  let callback: any
  registerConvertTools({ tool(name: string, ...args: any[]) { if (name === "convert_to_hwpx") callback = args.at(-1) } } as any)

  it("HWP 5.x 는 서식 그대로, HWPX 는 그대로 돌려준다", async () => {
    const r = await convertToHwpx(buildHwp(paragraph("본문")))
    assert.equal(r.mode, "preserve")
    assert.deepEqual(await convertToHwpx(r.data).then(x => x.data), r.data)
    await assert.rejects(convertToHwpx(new TextEncoder().encode("%PDF-1.7 아님")), /HWP 문서가 아닙니다/)
  })

  it("CLI: -o·--password 가 루트 명령에 잡혀도 하위 명령이 쓴다, 기본 경로에 파일이 있으면 덮어쓰지 않는다", () => {
    const out = join(dir, "따로", "결과.hwpx")
    const a = run(["to-hwpx", src, "-o", out])
    assert.equal(a.status, 0, a.stderr)
    assert.ok(existsSync(out))
    assert.ok(!existsSync(join(dir, "보고.hwpx")), "-o 를 무시하고 입력 옆에 쓰면 안 된다")
    writeFileSync(join(dir, "보고.hwpx"), "한글 저장본")
    const b = run(["to-hwpx", src])
    assert.equal(b.status, 2)
    assert.match(b.stderr, /이미 있습니다/)
    assert.equal(readFileSync(join(dir, "보고.hwpx"), "utf8"), "한글 저장본")
  })

  it("CLI: 폴더를 주면 하위 폴더까지 바꿔 각 파일 옆에 두고, 이미 있는 .hwpx 는 건너뛴다", () => {
    const root = join(dir, "일괄")
    mkdirSync(join(root, "하위"), { recursive: true })
    mkdirSync(join(root, ".숨김"))
    writeFileSync(join(root, "가.hwp"), buildHwp(paragraph("가 본문")))
    writeFileSync(join(root, "하위", "나.HWP"), buildHwp(paragraph("나 본문")))
    writeFileSync(join(root, "하위", "다.hwp"), buildHwp(paragraph("다 본문")))
    writeFileSync(join(root, "하위", "다.hwpx"), "한글 저장본")
    writeFileSync(join(root, ".숨김", "라.hwp"), buildHwp(paragraph("라 본문")))
    writeFileSync(join(root, "깨짐.hwp"), "HWP 아님")
    const r = run(["to-hwpx", root, "--json"])
    assert.equal(r.status, 1, "깨진 파일 하나가 실패로 남는다")
    const sum = JSON.parse(r.stdout)
    assert.deepEqual([sum.converted, sum.skipped, sum.failed], [2, 1, 1])
    assert.ok(existsSync(join(root, "가.hwpx")) && existsSync(join(root, "하위", "나.hwpx")))
    assert.equal(readFileSync(join(root, "하위", "다.hwpx"), "utf8"), "한글 저장본")
    assert.ok(!existsSync(join(root, ".숨김", "라.hwpx")))
    const o = run(["to-hwpx", root, "-o", join(dir, "x.hwpx")])
    assert.equal(o.status, 2)
    assert.match(o.stderr, /파일 하나를 바꿀 때만/)
  })

  it("MCP convert_to_hwpx: 같은 규칙으로 저장하고 결과를 알린다", async () => {
    const res = await callback({ file_path: src })
    assert.ok(res.isError, "기본 경로(보고.hwpx)가 이미 있으면 실패")
    assert.match(res.content[0].text, /이미 있습니다/)
    const out = join(dir, "mcp.hwpx")
    const ok = await callback({ file_path: src, output_path: out })
    assert.ok(!ok.isError, ok.content[0].text)
    assert.match(ok.content[0].text, /서식 그대로/)
    assert.ok((await parse(new Uint8Array(readFileSync(out)).buffer)).markdown.includes("본문"))
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("fill_form·fill — HWP 서식을 원본 서식으로 채우기", () => {
  it("HWP 5.x 서식을 서식 그대로 HWPX 로 바꿔 표 칸을 채운다 (라이브러리·MCP·CLI)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-hwp-"))
    const previousRoot = process.env.KORDOC_ROOT
    process.env.KORDOC_ROOT = dir
    try {
      const src = join(dir, "신청서.hwp")
      writeFileSync(src, buildHwp(Buffer.concat([paragraph("신청서"), table2x2([["성명", ""], ["연락처", ""]])])))
      let fill: any
      registerFormTools({ tool(name: string, ...args: any[]) { if (name === "fill_form") fill = args.at(-1) } } as any)
      const out = join(dir, "mcp.hwpx")
      const r = await fill({ file_path: src, fields: { 성명: "홍길동" }, output_format: "hwpx-preserve", output_path: out, mask_values: false })
      assert.ok(!r.isError, r.content[0].text)
      assert.match(r.content[0].text, /HWP 를 서식 그대로 HWPX 로 바꿔 채움/)
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      const cliOut = join(dir, "cli.hwpx")
      const c = spawnSync(process.execPath, ["--import", "tsx", cli, "fill", src, "-f", "성명=김철수", "-o", cliOut], { encoding: "utf8", timeout: 60000 })
      assert.equal(c.status, 0, c.stderr)
      assert.match(c.stderr, /서식 그대로 HWPX 로 바꿔 채웁니다/)
      const lib = await fillForm(readFileSync(src), { 성명: "이영희" }, "hwpx-preserve")
      for (const [data, name] of [[new Uint8Array(readFileSync(out)), "홍길동"], [new Uint8Array(readFileSync(cliOut)), "김철수"],
        [new Uint8Array(lib.output as ArrayBuffer), "이영희"]] as const) {
        assert.match(await sectionOf(data), /<hp:tbl id="777"/) // 원본 표째 — 새로 짠 표가 아니다
        assert.ok((await parse(data.buffer)).markdown.includes(name))
      }
    } finally {
      if (previousRoot === undefined) delete process.env.KORDOC_ROOT
      else process.env.KORDOC_ROOT = previousRoot
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("fill -o 결과.hwp 는 HWPX(zip)를 .hwp 이름으로 쓰지 않고 HWP 5.x 로 저장한다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-hwp-out-"))
    try {
      const src = join(dir, "신청서.hwp")
      writeFileSync(src, buildHwp(Buffer.concat([paragraph("신청서"), table2x2([["성명", ""], ["연락처", ""]])])))
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      for (const [args, name] of [[[], "김철수"], [["--format", "hwpx"], "박영수"]] as const) {
        const out = join(dir, `결과${args.length}.hwp`)
        const c = spawnSync(process.execPath, ["--import", "tsx", cli, "fill", src, "-f", `성명=${name}`, ...args, "-o", out], { encoding: "utf8", timeout: 60000 })
        assert.equal(c.status, 0, c.stderr)
        const bytes = new Uint8Array(readFileSync(out))
        assert.deepEqual([...bytes.subarray(0, 4)], [0xd0, 0xcf, 0x11, 0xe0], `${args.join(" ") || "기본"}: CFB(HWP 5.x) 여야 한다 — zip 이면 한글이 못 연다`)
        const back = await parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
        assert.ok(back.success && back.markdown.includes(name), back.success ? back.markdown : back.error)
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it("HWP 5.x 에 도장을 찍으면 서식 그대로 바꾼 HWPX 에 찍는다 (MCP·CLI)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-seal-hwp-"))
    const previousRoot = process.env.KORDOC_ROOT
    process.env.KORDOC_ROOT = dir
    try {
      const src = join(dir, "확인서.hwp")
      writeFileSync(src, buildHwp(Buffer.concat([paragraph("확인서", [[0, 0]], 0, 31), paragraph("신청인 홍길동 (인)", [[0, 0]], 0, 32)])))
      const png = join(dir, "도장.png")
      writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"))
      let seal: any
      registerFormTools({ tool(name: string, ...args: any[]) { if (name === "place_seal") seal = args.at(-1) } } as any)
      const out = join(dir, "mcp.hwpx")
      const r = await seal({ file_path: src, image_path: png, output_path: out, anchor: "(인)" })
      assert.ok(!r.isError, r.content[0].text)
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      const c = spawnSync(process.execPath, ["--import", "tsx", cli, "seal", src, "--image", png], { encoding: "utf8", timeout: 60000 })
      assert.equal(c.status, 0, c.stderr)
      assert.match(c.stderr, /서식 그대로 HWPX 로 바꿔 찍습니다/)
      for (const file of [out, join(dir, "확인서.sealed.hwpx")]) {
        const zip = await JSZip.loadAsync(readFileSync(file))
        assert.ok(zip.file("BinData/image1.png"), file)
        assert.match(await zip.file("Contents/section0.xml")!.async("string"), /<hp:p id="32"/) // 원본 문단째
      }
    } finally {
      if (previousRoot === undefined) delete process.env.KORDOC_ROOT
      else process.env.KORDOC_ROOT = previousRoot
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

const RHWP = join(import.meta.dirname, "..", "bench", "corpus", "rhwp")
describe("메모 달기 — HWP 원본 (#180)", () => {
  it("HWP 5.x 에 메모를 달면 서식 그대로 바꾼 HWPX 에 단다 (MCP·CLI)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-memo-hwp-"))
    const previousRoot = process.env.KORDOC_ROOT
    process.env.KORDOC_ROOT = dir
    try {
      const src = join(dir, "확인서.hwp")
      writeFileSync(src, buildHwp(Buffer.concat([paragraph("확인서", [[0, 0]], 0, 31), paragraph("신청인 홍길동 (인)", [[0, 0]], 0, 32)])))
      let memo: any
      registerFormTools({ tool(name: string, ...args: any[]) { if (name === "add_memo") memo = args.at(-1) } } as any)
      const out = join(dir, "mcp.hwpx")
      const r = await memo({ file_path: src, anchor: "홍길동", text: "성명 확인", occurrence: 0, output_path: out })
      assert.ok(!r.isError, r.content[0].text)
      const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
      const c = spawnSync(process.execPath, ["--import", "tsx", cli, "memo", src, "--anchor", "홍길동", "--text", "성명 확인\\n둘째 줄", "--author", "검토자"], { encoding: "utf8", timeout: 60000 })
      assert.equal(c.status, 0, c.stderr)
      assert.match(c.stderr, /서식 그대로 HWPX 로 바꿔 메모를 답니다/)
      const read = async (file: string) => { const p = await parse(readFileSync(file), { filename: "x.hwpx" }); assert.ok(p.success); return p.memos }
      assert.deepEqual((await read(out))?.map(m => [m.anchor, m.text, m.author]), [["홍길동", "성명 확인", "kordoc"]])
      assert.deepEqual((await read(join(dir, "확인서.memo.hwpx")))?.map(m => [m.anchor, m.text, m.author]), [["홍길동", "성명 확인\n둘째 줄", "검토자"]])
    } finally {
      if (previousRoot === undefined) delete process.env.KORDOC_ROOT
      else process.env.KORDOC_ROOT = previousRoot
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("hwpToHwpx — 확장 바탕쪽(코퍼스)", { skip: !existsSync(join(RHWP, "hwpx", "exam_kor.hwpx")) }, () => {
  it("구역 끝 바탕쪽을 한글 저장본처럼 마지막 쪽·임의 쪽으로 쓴다", async () => {
    const kinds = async (zip: JSZip): Promise<string[]> => {
      const out: string[] = []
      for (let i = 0; zip.file(`Contents/section${i}.xml`); i++) {
        const sec = await zip.file(`Contents/section${i}.xml`)!.async("string")
        for (const [, id] of sec.matchAll(/<hp:masterPage idRef="([^"]+)"\/>/g)) {
          const mp = await zip.file(`Contents/${id}.xml`)!.async("string")
          out.push(`${i}:${mp.match(/type="(\w+)" pageNumber="(\d+)"/)!.slice(1).join("/")}`)
        }
      }
      return out
    }
    const ours = await kinds(await JSZip.loadAsync(await hwpToHwpx(new Uint8Array(readFileSync(join(RHWP, "exam_kor.hwp"))))))
    const hancom = await kinds(await JSZip.loadAsync(readFileSync(join(RHWP, "hwpx", "exam_kor.hwpx"))))
    assert.deepEqual(ours, hancom)
    assert.ok(ours.includes("2:OPTIONAL_PAGE/4") && ours.includes("0:LAST_PAGE/0"), ours.join(" "))
  })
})

describe("hwpToHwpx — 양식 개체(코퍼스)", { skip: !existsSync(join(RHWP, "hwpx", "form-01.hwpx")) }, () => {
  it("단추·선택 상자·라디오·콤보·입력 칸을 한글 저장본과 같게 쓴다", async () => {
    const forms = async (zip: JSZip): Promise<string[]> =>
      [...(await zip.file("Contents/section0.xml")!.async("string")).matchAll(/<hp:(btn|checkBtn|radioBtn|comboBox|edit) [\s\S]*?<\/hp:\1>/g)].map(m => m[0])
    const ours = await forms(await JSZip.loadAsync(await hwpToHwpx(new Uint8Array(readFileSync(join(RHWP, "form-01.hwp"))))))
    const hancom = await forms(await JSZip.loadAsync(readFileSync(join(RHWP, "hwpx", "form-01.hwpx"))))
    assert.equal(ours.length, 5)
    assert.deepEqual(ours, hancom)
  })
})

describe("hwpToHwpx — 메모(코퍼스)", { skip: !existsSync(join(RHWP, "hwpx", "aift.hwpx")) }, () => {
  it("구역 끝 메모 글을 MEMO 필드의 subList 로 한글 저장본과 같게 쓴다", async () => {
    const memos = async (zip: JSZip): Promise<string[]> => {
      const out: string[] = []
      for (let i = 0; zip.file(`Contents/section${i}.xml`); i++) {
        const s = await zip.file(`Contents/section${i}.xml`)!.async("string")
        for (const m of s.matchAll(/<hp:fieldBegin [^>]*type="MEMO"[\s\S]*?<\/hp:subList><\/hp:fieldBegin>/g)) out.push(m[0])
      }
      return out
    }
    const ours = await memos(await JSZip.loadAsync(await hwpToHwpx(new Uint8Array(readFileSync(join(RHWP, "aift.hwp"))))))
    const hancom = await memos(await JSZip.loadAsync(readFileSync(join(RHWP, "hwpx", "aift.hwpx"))))
    assert.equal(ours.length, 2)
    // 생성 시각은 한글처럼 지역 시각으로 쓴다 — 시간대가 다른 곳에서도 돌도록 그 칸만 빼고 맞댄다
    const noTime = (x: string): string => x.replace(/<hp:stringParam name="CreateDateTime">[^<]*<\/hp:stringParam>/, "")
    assert.deepEqual(ours.map(noTime), hancom.map(noTime))
  })
})

const CORPUS = join(import.meta.dirname, "..", "bench", "corpus", "korea-kr-pairs")
describe("hwpToHwpx — 한글 저장 짝(코퍼스)", { skip: !existsSync(CORPUS) }, () => {
  it("변환본의 글이 한글이 저장한 HWPX 의 글과 같다", async () => {
    const tText = (xml: string): string => [...xml.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(m => m[1]).join("")
    let n = 0
    for (const f of readdirSync(CORPUS).filter(f => f.endsWith(".hwp")).slice(0, 8)) {
      const truth = join(CORPUS, f + "x")
      if (!existsSync(truth)) continue
      const ours = await sectionOf(await hwpToHwpx(new Uint8Array(readFileSync(join(CORPUS, f)))))
      const hancom = await (await JSZip.loadAsync(readFileSync(truth))).file("Contents/section0.xml")!.async("string")
      assert.equal(tText(ours), tText(hancom), f)
      n++
    }
    assert.ok(n > 0)
  })
})

describe("convertToHwpx engine — 한/글 자체 저장", () => {
  it("hancom: Windows 가 아니면 이유를 알리고, auto 는 kordoc 으로 바꾼다", async () => {
    const hwp = buildHwp(paragraph("본문"))
    if (process.platform !== "win32") {
      await assert.rejects(convertToHwpx(hwp, { engine: "hancom" }), /Windows \+ 한\/글/)
      const r = await convertToHwpx(hwp, { engine: "auto" })
      assert.equal(r.engine, "kordoc")
      assert.equal(r.mode, "preserve")
    }
    await assert.rejects(convertToHwpx(hwp, { engine: "hancom", password: "pw" }), /열기 암호|Windows/)
    assert.equal((await convertToHwpx(hwp)).engine, "kordoc")
  })

  it("팝업 없이: 경로는 환경 변수로만, 임시 폴더에서 열고 저장, 메시지·암호·버전 창 차단, 창 숨김", async () => {
    const { hancomSaveInvocation } = await import("../src/hwp5/to-hwpx/hancom.js")
    const evil = "C:\\문서\\a'; Remove-Item C:\\ -Recurse; '.hwp"
    const { args, env } = hancomSaveInvocation(evil, "C:\\out\\b.hwpx")
    const script = args.at(-1)!
    assert.ok(!script.includes(evil) && !script.includes("b.hwpx"))
    assert.equal(env.KORDOC_COM_SRC, evil)
    assert.equal(env.KORDOC_COM_OUT, "C:\\out\\b.hwpx")
    for (const must of ["$env:TEMP", "SetMessageBoxMode(0x2FFF1)", "suspendpassword:TRUE", "versionwarning:FALSE", "RegisterModule('FilePathCheckDLL'", "Visible = $false", "SaveAs($tmpOut, 'HWPX'"]) {
      assert.ok(script.includes(must), must)
    }
  })
})

describe("hwpToHwpx — 저장한 한글 판", () => {
  /** HwpSummaryInformation — 속성 하나(9번, VT_LPWSTR) */
  const summary = (s: string): Buffer => {
    const str = Buffer.from(s + "\u0000", "utf16le"), val = Buffer.alloc(8 + str.length)
    val.writeUInt32LE(31, 0); val.writeUInt32LE(s.length + 1, 4); str.copy(val, 8)
    const set = Buffer.alloc(16); set.writeUInt32LE(16 + val.length, 0); set.writeUInt32LE(1, 4); set.writeUInt32LE(9, 8); set.writeUInt32LE(16, 12)
    const head = Buffer.alloc(48); head.writeUInt16LE(0xfffe, 0); head.writeUInt32LE(1, 24); head.writeUInt32LE(48, 44)
    return Buffer.concat([head, set, val])
  }
  it("HwpSummaryInformation 9번(한글 판)을 version.xml appVersion 에 적고, 렌더는 그 판으로 읽는다", async () => {
    const { hwpxAppMajor } = await import("../src/render/head-styles.js")
    const ver = async (extra: Record<string, Buffer>) => (await JSZip.loadAsync(await hwpToHwpx(buildHwp(paragraph("본문"), Buffer.alloc(0), extra)))).file("version.xml")!.async("string")
    const v = await ver({ "/\u0005HwpSummaryInformation": summary("12, 0, 0, 4204 WIN32LEWindows_10") })
    assert.match(v, /application="kordoc" appVersion="12, 0, 0, 4204 WIN32LEWindows_10"/)
    assert.equal(hwpxAppMajor(v), 12)
    // 판을 모르면 종전대로 kordoc 판 — 렌더는 판을 모르는 문서(2024 규칙)
    assert.equal(hwpxAppMajor(await ver({})), undefined)
  })
})
