/**
 * 60차 리뷰: 변경 추적 HWP 를 패치하면 추적으로 지운 글이 되살아나던 것.
 * 패치는 한글이 고친 본문을 그리게 FileHeader 의 추적 비트를 끄는데, 파서는 그 비트가 선 문서에서만 추적 지움 구간
 * (PARA_RANGE_TAG 종류 0x11)을 숨긴다. 다른 문단만 고쳐도 패치본을 다시 읽으면 지운 글("삭제된글")이 나왔고, 지운 구간이 든 문단을
 * 고치면 문단 글이 파서 글과 달라 짝을 못 지어 건너뛰었다. 비트를 끄기 전에 지운 구간 글을 실제로 지운다(지움 수락)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import JSZip from "jszip"
import { parse, patchHwp, markdownToHwpx, hwpxToHwp } from "../src/index.js"
import { readRecords, decompressStream, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE, TAG_PARA_RANGE_TAG } from "../src/hwp5/record.js"
import { replaceOleStream } from "../src/roundtrip/ole-surgeon.js"
import { compressWithTail } from "../src/roundtrip/hwp5-patch.js"

const CFB = createRequire(import.meta.url)("cfb")
const ab = (b: Uint8Array | Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

/** "표를 담은 문단 글입니다." 문단 끝에 표 run 을 옮겨 담은 HWPX */
async function tableHostHwpx(): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx("첫 문단입니다.\n\n표를 담은 문단 글입니다.\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n끝 문단은 그대로입니다."))
  let sec = await z.file("Contents/section0.xml")!.async("text")
  const ti = sec.indexOf("<hp:tbl ")
  const pStart = sec.lastIndexOf("<hp:p ", ti), pEnd = sec.indexOf("</hp:p>", ti) + "</hp:p>".length
  const para = sec.slice(pStart, pEnd)
  const run = para.slice(para.lastIndexOf("<hp:run ", para.indexOf("<hp:tbl ")), para.indexOf("</hp:run>", para.indexOf("</hp:tbl>")) + "</hp:run>".length)
  sec = sec.slice(0, pStart) + sec.slice(pEnd)
  const hostEnd = sec.indexOf("</hp:run>", sec.indexOf("표를 담은 문단 글입니다.")) + "</hp:run>".length
  z.file("Contents/section0.xml", (sec.slice(0, hostEnd) + run + sec.slice(hostEnd)).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ""))
  return z.generateAsync({ type: "uint8array" })
}

/**
 * 추적 지움 구간 하나를 두고 FileHeader 추적 비트를 켠 HWP. 기본: 첫 문단의 "삭제된글 ". span 은 문단 글(PARA_TEXT, 제어 문자 포함 WCHAR)에서
 * 지움 구간 [시작, 끝) 을 고른다
 */
async function trackedHwp(hwpx?: Uint8Array, span: (s: string) => [number, number] | null = s => { const at = s.indexOf("삭제된글"); return at < 0 ? null : [at, at + "삭제된글 ".length] }): Promise<Buffer> {
  const md = "첫 문단 앞글 삭제된글 뒷글입니다.\n\n둘째 문단은 그대로입니다.\n\n셋째 문단도 있습니다."
  let hwp = Buffer.from(await hwpxToHwp(hwpx ?? await markdownToHwpx(md)))
  const cfb = CFB.read(hwp, { type: "buffer" })
  const fh = Buffer.from(CFB.find(cfb, "/FileHeader").content)
  const flags = fh.readUInt32LE(36)
  const compressed = (flags & 1) !== 0
  const sec = Buffer.from(CFB.find(cfb, "/BodyText/Section0").content)
  const recs = readRecords(compressed ? decompressStream(sec) : sec)
  const out: Array<{ tagId: number; level: number; data: Buffer }> = []
  let done = false
  for (let i = 0; i < recs.length; i++) {
    const r = { tagId: recs[i].tagId, level: recs[i].level, data: Buffer.from(recs[i].data) }
    out.push(r)
    if (done || r.tagId !== TAG_PARA_TEXT) continue
    const range = span(r.data.toString("utf16le"))
    if (!range) continue
    for (let k = out.length - 1; k >= 0; k--) if (out[k].tagId === TAG_PARA_HEADER) { out[k].data.writeUInt16LE(1, 14); break }
    let j = i + 1
    while (recs[j].tagId !== TAG_CHAR_SHAPE) { out.push({ tagId: recs[j].tagId, level: recs[j].level, data: Buffer.from(recs[j].data) }); j++ }
    out.push({ tagId: recs[j].tagId, level: recs[j].level, data: Buffer.from(recs[j].data) })
    const tag = Buffer.alloc(12)
    tag.writeUInt32LE(range[0], 0); tag.writeUInt32LE(range[1], 4); tag.writeUInt32LE((0x11 << 24) >>> 0, 8)
    out.push({ tagId: TAG_PARA_RANGE_TAG, level: r.level, data: tag })
    i = j
    done = true
  }
  assert.ok(done)
  const parts: Buffer[] = []
  for (const r of out) {
    const big = r.data.length >= 0xfff
    const h = Buffer.alloc(big ? 8 : 4)
    h.writeUInt32LE(((r.tagId & 0x3ff) | ((r.level & 0x3ff) << 10) | ((big ? 0xfff : r.data.length) << 20)) >>> 0, 0)
    if (big) h.writeUInt32LE(r.data.length, 4)
    parts.push(h, r.data)
  }
  const ns = Buffer.concat(parts)
  hwp = replaceOleStream(hwp, "/BodyText/Section0", compressed ? compressWithTail(ns) : ns)
  fh.writeUInt32LE((flags | (1 << 14)) >>> 0, 36)
  return replaceOleStream(hwp, "/FileHeader", fh)
}

async function md(data: Uint8Array | Buffer | undefined): Promise<string> {
  assert.ok(data)
  const r = await parse(ab(data!), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

test("HWP 패치: 변경 추적 문서의 다른 문단을 고쳐도 추적으로 지운 글이 되살아나지 않는다", async () => {
  const src = await trackedHwp()
  const before = await md(src)
  assert.ok(!before.includes("삭제된글"), "시험 전제: 원본 parse 는 추적 지움 글을 숨긴다")
  const r = await patchHwp(new Uint8Array(src), before.replace("그대로입니다", "고쳤습니다"))
  assert.ok(r.success && r.data)
  assert.equal(r.applied, 1)
  const after = await md(r.data)
  assert.ok(after.includes("고쳤습니다"))
  assert.ok(!after.includes("삭제된글"), `패치본에 추적 지움 글이 되살아났다: ${JSON.stringify(after.slice(0, 40))}`)
  assert.ok(after.includes("첫 문단 앞글 뒷글입니다."), after)
  assert.ok(r.warnings?.some(w => w.includes("지움 수락")))
})

test("HWP 패치: 추적 지움 구간이 든 문단도 고칠 수 있고 지운 글은 남지 않는다", async () => {
  const src = await trackedHwp()
  const before = await md(src)
  const r = await patchHwp(new Uint8Array(src), before.replace("앞글", "앞말"))
  assert.ok(r.success && r.data)
  assert.equal(r.applied, 1, JSON.stringify(r.skipped))
  const after = await md(r.data)
  assert.ok(after.includes("첫 문단 앞말 뒷글입니다."), after)
  assert.ok(!after.includes("삭제된글"))
})

test("HWP 패치: 추적으로 지운 글과 표(컨트롤 묶음째)를 함께 지우고 다른 문단 편집을 넣는다", async () => {
  // "글입니다." 부터 문단 끝 앞 표 컨트롤(0x0b + "tbl " 확장 7 WCHAR)까지를 지운 구간으로
  const src = await trackedHwp(await tableHostHwpx(), s => {
    const at = s.indexOf("글입니다."), tbl = s.indexOf("\u000b氠瑢")
    return at < 0 || tbl < 0 ? null : [at, tbl + 8]
  })
  const before = await md(src)
  assert.ok(!before.includes("글입니다.") && !before.includes("| 1 | 2 |"), `시험 전제: 원본 parse 는 지운 글·표를 숨긴다 ${JSON.stringify(before)}`)
  const r = await patchHwp(new Uint8Array(src), before.replace("그대로입니다", "고쳤습니다"))
  assert.ok(r.success && r.data)
  assert.equal(r.applied, 1)
  const after = await md(r.data)
  assert.ok(after.includes("끝 문단은 고쳤습니다."), after)
  assert.ok(!after.includes("글입니다.") && !after.includes("| 1 | 2 |"), `지운 글·표가 되살아났다: ${JSON.stringify(after)}`)
  assert.ok(after.includes("표를 담은 문단"), after)
  // 다른 구현(rhwp)도 패치본을 연다 (hwpxToHwp 가 이미 쓰는 의존이라 wasm 은 불러 둔 상태)
  const rh = await import("@rhwp/core") as unknown as { HwpDocument: new (d: Uint8Array) => { getSectionCount(): number; free(): void } }
  const doc = new rh.HwpDocument(new Uint8Array(r.data!))
  assert.equal(doc.getSectionCount(), 1)
  doc.free()
})

test("HWP 패치: 고친 것이 없으면 변경 추적 문서를 그대로 돌려준다(지움을 수락하지 않는다)", async () => {
  const src = await trackedHwp()
  const r = await patchHwp(new Uint8Array(src), await md(src))
  assert.ok(r.success && r.data)
  assert.equal(r.applied, 0)
  assert.ok(Buffer.from(r.data!).equals(src))
})
