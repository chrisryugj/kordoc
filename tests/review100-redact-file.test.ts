/**
 * 100차: 본문 글에서는 가렸는데 가린 파일에는 남고 잔존도 0 이던 주소. 파일을 다시 읽은 글이 본문을 바로 가린 글과 같아야 한다.
 * 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, hwpxToHwp, parse, redactMarkdown } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import { findPii, literalsFromMarkdown, previewPii, type Literal } from "../src/redact-scrub.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const read = async (b: Uint8Array): Promise<string> => { const r = await parse(ab(b)); assert.ok(r.success); return r.markdown }

/** 마크다운으로 만든 HWPX(구역 XML 을 edit 로 고친 것)와 그것을 바꾼 HWP */
async function files(md: string, edit = (xml: string): string => xml): Promise<Array<[string, Uint8Array]>> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", edit(xml))
  const hwpx = new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
  return [["HWPX", hwpx], ["HWP", new Uint8Array(await hwpxToHwp(ab(hwpx)))]]
}

async function same(name: string, bytes: Uint8Array, gone: string[], kept: string[]): Promise<void> {
  const before = await read(bytes)
  for (const v of [...gone, ...kept]) assert.ok(before.includes(v), `${name} 원본에 ${v}: ${before}`)
  const r = await redactDocument(bytes, { rules: ["address"] })
  assert.ok(r.data)
  assert.deepEqual(r.residual, [], name)
  assert.ok(r.fileHits.every((h) => !h.masked.includes("\n")), "걸림 목록은 한 줄씩")
  const after = await read(r.data)
  assert.equal(after, r.markdown, name)
  for (const v of gone) assert.ok(!after.includes(v), `${name} 에 ${v}: ${after}`)
  for (const v of kept) assert.ok(after.includes(v), `${name} 에 ${v} 없음: ${after}`)
}

describe("두 칸 띄운 상세주소", () => {
  const full = "서울특별시 광진구 자양로 117, 101동 1004호(자양동, 가온아파트)"
  it("파일: 규칙이 앞부분만 찾은 값도 본문에서 찾은 만큼 가린다", async () => {
    const md = `주소는 ${full} 이다.\n\n| 성명 | 주소 |\n| --- | --- |\n| 가나다 | ${full} |`
    for (const [name, bytes] of await files(md, (xml) => { assert.ok(xml.includes("117, 101동")); return xml.replaceAll("117, 101동", "117,  101동") })) {
      await same(name, bytes, ["자양로", "101동 1004호", "가온아파트"], ["서울특별시 광진구"])
    }
  })
  it("글 단위: 리터럴이 규칙의 걸림을 품고 더 길 때만 대신한다", () => {
    const md = `${full}\n우 04999 서울특별시 중구 가온로 110 (태평로1가) / 누리집`
    const ctx = { rules: ["address" as const], maskChar: "●", literals: literalsFromMarkdown(md, redactMarkdown(md, { rules: ["address"] }).hits) }
    const at = (s: string): string[] => findPii(s, ctx).map((h) => h.masked)
    assert.deepEqual(at(full.replace(", ", ",  ")), ["서울특별시 광진구 ●●● ●●●,  ●●●● ●●●●●(●●●, ●●●●●)"])
    assert.deepEqual(at("우 04999 서울특별시 중구 가온로 110  (태평로1가) / 누리집"), ["서울특별시 중구 ●●● ●●●  (●●●●●)"])
    assert.deepEqual(at(full), ["서울특별시 광진구 ●●● ●●●, ●●●● ●●●●●(●●●, ●●●●●)"])
    assert.deepEqual(at("서울특별시 광진구 자양로 117,  202동"), ["서울특별시 광진구 ●●● ●●●"])
  })
})

describe("도로명과 건물번호의 줄이 갈린 주소", () => {
  it("파일: 도로명과 숫자뿐인 다음 줄을 그 칸에서 가리고, 같은 도로명·같은 수는 다른 자리에서 그대로 둔다", async () => {
    const md = "서울 광진구 자양로 보도 정비 117 건\n\n| 성명 | 주소 | 비고 |\n| --- | --- | --- |\n| 가나다 | 서울 광진구 자양로<br>117 | 117 |\n| 라마바 | 서울 광진구 능동로<br>30(능동) | 서울 광진구 자양로<br>30명 |"
    for (const [name, bytes] of await files(md)) {
      await same(name, bytes, ["자양로<br>117", "능동로", "30(능동)"], ["서울 광진구 자양로 보도 정비 117 건", "| 117 |", "서울 광진구 자양로<br>30명"])
    }
  })
  it("미리보기 글", () => {
    const md = "| 서울 광진구 자양로<br>117 |"
    const roads = new Map<string, Map<string, Literal>>()
    const ctx = { rules: ["address" as const], maskChar: "●", literals: literalsFromMarkdown(md, redactMarkdown(md, { rules: ["address"] }).hits, roads), roads }
    assert.deepEqual(previewPii("<가나다><서울 광진구  자양로\r\n117>\r\n<합계><117>", ctx).map((h) => h.masked), ["서울 광진구  ●●●\r\n●●●"])
    assert.deepEqual(previewPii("<서울 광진구 자양로\r\n1170><서울 중구 자양로\r\n117>", ctx), [])
  })
})
