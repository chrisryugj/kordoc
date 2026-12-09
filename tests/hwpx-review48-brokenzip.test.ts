/**
 * 48차 리뷰 손상 ZIP 복구(zip-sections.ts extractFromBrokenZip) 결함 재현: 잘린 파일의 뒤 구역, 깨진 구역, 해제 상한 초과가
 * 알림 없이 빠지고 성공을 돌려줬다. 중앙 디렉터리 없는 ZIP 은 시험 안에서 지역 헤더만으로 합성한다.
 * 해제 상한은 모듈 적재 때 정해지므로 env 를 먼저 두고 동적 import 한다 (테스트 파일마다 별도 프로세스).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import JSZip from "jszip"

process.env.KORDOC_MAX_UNZIP_MB = "1"
const { parseHwpxDocument } = await import("../src/hwpx/parser.js")

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const sec = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`
const p = (text: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`

/** 중앙 디렉터리 없는 ZIP(지역 헤더만). JSZip.loadAsync 가 실패해 복구 경로로 간다. raw 를 주면 압축 바이트를 그대로 쓴다 */
function brokenZip(entries: Array<{ name: string; data: Buffer; raw?: Buffer }>): Buffer {
  const parts: Buffer[] = []
  for (const e of entries) {
    const comp = e.raw ?? deflateRawSync(e.data, { level: 9 })
    const name = Buffer.from(e.name, "utf8")
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0, 6); h.writeUInt16LE(8, 8)
    h.writeUInt32LE(0, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(e.data.length >>> 0, 22)
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28)
    parts.push(h, name, comp)
  }
  return Buffer.concat(parts)
}
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

describe("손상 ZIP 복구에서 빠진 구역 알림", () => {
  it("잘린 파일에서 뒤 구역이 빠지면 경고한다", async () => {
    let body = ""
    for (let i = 0; i < 2000; i++) body += p(`둘째 구역 ${i}번 문단 ${(i * 7919).toString(36)}`)
    const full = brokenZip([
      { name: "Contents/section0.xml", data: Buffer.from(sec(p("첫 구역 글"))) },
      { name: "Contents/section1.xml", data: Buffer.from(sec(body)) },
    ])
    const r = await parseHwpxDocument(ab(full.subarray(0, Math.floor(full.length * 0.7)))) // 내려받다 끊긴 파일
    assert.equal(r.markdown, "첫 구역 글")
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("section1.xml")),
      `경고 ${JSON.stringify(r.warnings)}`)
  })

  it("깨진 deflate 구역은 경고하고 나머지 구역은 읽는다", async () => {
    const r = await parseHwpxDocument(ab(brokenZip([
      { name: "Contents/section0.xml", data: Buffer.from(sec(p("첫 구역 글"))) },
      { name: "Contents/section1.xml", data: Buffer.alloc(100), raw: Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) },
      { name: "Contents/section2.xml", data: Buffer.from(sec(p("셋째 구역 글"))) },
    ])))
    assert.ok(r.markdown.includes("첫 구역 글") && r.markdown.includes("셋째 구역 글"), r.markdown)
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.message.includes("section1.xml")),
      `경고 ${JSON.stringify(r.warnings)}`)
  })

  it("해제 상한을 넘으면 정상 경로처럼 문서 전체 실패한다(구역을 말없이 버리고 성공하지 않는다)", async () => {
    const big = (tag: string) => sec(p(`${tag} 시작`) + `<!-- ${"x".repeat(300 * 1024)} -->` + p(`${tag} 끝`))
    const secs = ["가", "나", "다", "라"].map(big)
    const zip = new JSZip()
    secs.forEach((s, i) => zip.file(`Contents/section${i}.xml`, s))
    await assert.rejects(parseHwpxDocument(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })), /ZIP bomb|크기 초과/)
    await assert.rejects(parseHwpxDocument(ab(brokenZip(secs.map((s, i) => ({ name: `Contents/section${i}.xml`, data: Buffer.from(s) }))))), /ZIP bomb|크기 초과/)
  })
})
