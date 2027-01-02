/**
 * 행 수·행 번호·병합 값이 깨진 표. 쪽 경계 계산·채우기·편집 좌표가 그 수만큼 배열을 만들어, 표 하나의 값이 1,000만이면 메모리를 다 쓰고
 * 프로세스가 끝났다. 값이 65,535 인 작은 표 400개는 죽지 않아도 읽는 데 HWPX 25.7초, HWP 23.8초가 걸렸다(고친 뒤 0.3초대).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import CFB from "cfb"
import JSZip from "jszip"
import { extractFormSchema, fillHwpx, hwpxToHwp, markdownToHwpx, openHwpxDocument, parse, patchHwpx } from "../src/index.js"
import { scanSectionXml } from "../src/roundtrip/source-map.js"
import { budget, stopwatch } from "./time-budget.js"

const SECTION = "Contents/section0.xml"
const table = (i: number) => `표 앞 문단 ${i}번이다.\n\n| 구분 | 수량 |\n| --- | --- |\n| 노면 ${i} | 1.2km |\n| 조명 ${i} | 20기 |\n\n`
const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

async function make(tables: number, edit: (xml: string) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("# 표가 든 문서\n\n" + Array.from({ length: tables }, (_, i) => table(i)).join("")))
  zip.file(SECTION, edit(await zip.file(SECTION)!.async("string")))
  return zip.generateAsync({ type: "uint8array" })
}
/** HWP 표 레코드의 행 수와 마지막 행 칸의 세로 병합 값을 65,535 로 */
function spoilHwp(hwp: Uint8Array): Uint8Array {
  const cfb = CFB.read(hwp, { type: "buffer" }), entry = CFB.find(cfb, "/BodyText/Section0")!
  const raw = inflateRawSync(Buffer.from(entry.content as Uint8Array))
  let tables = 0
  for (let p = 0; p + 4 <= raw.length;) {
    const head = raw.readUInt32LE(p), tag = head & 0x3ff, level = (head >>> 10) & 0x3ff
    let size = head >>> 20, at = p + 4
    if (size === 0xfff) { size = raw.readUInt32LE(at); at += 4 }
    if (tag === 0x4d && size >= 8) { raw.writeUInt16LE(65535, at + 4); tables++ }
    if (tag === 0x48 && size >= 32 && level >= 2 && raw.readUInt16LE(at + 10) === 2) raw.writeUInt16LE(65535, at + 14)
    p = at + size
  }
  assert.ok(tables > 0)
  entry.content = deflateRawSync(raw)
  entry.size = entry.content.length
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

describe("행 수·병합 값이 깨진 표", () => {
  for (const format of ["hwpx", "hwp"] as const) it(`${format}: 행 수와 마지막 행의 병합 값이 65,535 인 표 400개를 제시간에, 성한 문서와 같은 글로 읽는다`, async () => {
    const clean = await make(400, x => x)
    const broken = format === "hwpx" ? await make(400, x => x.replace(/ rowCnt="\d+"/g, ' rowCnt="65535"').replace(/(rowAddr="2"\/><hp:cellSpan [^>]*rowSpan=)"1"/g, '$1"65535"')) : spoilHwp(new Uint8Array(await hwpxToHwp(clean)))
    if (format === "hwpx") assert.equal((await (await JSZip.loadAsync(broken)).file(SECTION)!.async("string")).match(/rowSpan="65535"/g)?.length, 800)
    const want = (await parse(Buffer.from(clean))).markdown, time = stopwatch()
    const got = await parse(Buffer.from(broken)), ms = time()
    assert.equal(got.markdown, want)
    assert.ok(ms < budget(4_000), `${ms.toFixed(0)}ms`)
  })

  it("한 표의 값만 1,000만·10억이어도 읽기·쪽 번호·채우기·칸 찾기·편집이 끝난다", async () => {
    for (const attr of ["rowCnt", "rowAddr", "rowSpan", "colSpan"]) for (const value of ["10000000", "1000000000"]) {
      let n = 0
      const u = await make(3, x => x.replace(new RegExp(` ${attr}="\\d+"`, "g"), m => n++ === (attr === "rowCnt" ? 1 : 8) ? ` ${attr}="${value}"` : m)), name = `${attr}=${value}`
      const time = stopwatch()
      const { markdown: md, blocks } = await parse(Buffer.from(u), { layoutTables: "keep" })
      assert.ok(md.includes("20기") && md.includes("표 앞 문단 2번이다."), name)
      assert.ok((await parse(Buffer.from(u), { pageMode: "layout" })).markdown.includes("표 앞 문단 2번이다."), name)
      assert.ok(extractFormSchema(blocks), name)
      await fillHwpx(ab(u), { 구분: "가나" })
      const r = await patchHwpx(u, md.replace("표 앞 문단 2번이다.", "표 앞 문단을 고쳤다."))
      assert.ok((await parse(Buffer.from(r.data!))).markdown.includes("표 앞 문단을 고쳤다."), name)
      assert.ok((await openHwpxDocument(u)).blocks.length > 3, name)
      assert.ok(time() < budget(3_000), `${name}: ${time().toFixed(0)}ms`)
    }
  })

  it("편집 좌표의 병합 값은 파서와 같은 상한을 쓰고, 칸 수에 맞지 않는 행 번호는 적지 않은 것으로 본다", () => {
    const cell = (addr: string, span: string) => `<hp:tc><hp:subList><hp:p><hp:run><hp:t>글</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" ${addr}/><hp:cellSpan ${span}/></hp:tc>`
    const xml = `<hs:sec xmlns:hs="s" xmlns:hp="p"><hp:p><hp:run><hp:tbl rowCnt="2" colCnt="1"><hp:tr>${cell('rowAddr="0"', 'colSpan="10000000" rowSpan="10000000"')}</hp:tr><hp:tr>${cell('rowAddr="1000000000"', 'colSpan="1" rowSpan="1"')}</hp:tr></hp:tbl></hp:run></hp:p></hs:sec>`
    const cells = scanSectionXml(xml, 0).tables[0].rows.flat()
    assert.deepEqual([cells[0].colSpan, cells[0].rowSpan, cells[0].rowAddr, cells[1].rowAddr], [200, 10_000, 0, undefined])
  })
})
