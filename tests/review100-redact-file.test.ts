/**
 * 100차: 본문 글에서는 가렸는데 가린 파일(본문 칸·미리보기 글)에는 남고 잔존도 0 이던 값. 파일을 다시 읽은 글이 본문을 바로 가린 글과 같아야 한다.
 * 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createRequire } from "node:module"
import { markdownToHwpx, hwpxToHwp, parse, redactMarkdown } from "../src/index.js"
import { redactDocument, type RedactDocumentOptions } from "../src/redact-doc.js"
import { findPii, literalsFromMarkdown, previewPii } from "../src/redact-scrub.js"

const CFB = createRequire(import.meta.url)("cfb")
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const read = async (b: Uint8Array): Promise<string> => { const r = await parse(ab(b)); assert.ok(r.success); return r.markdown }

/** 마크다운으로 만든 HWPX(구역 XML 을 edit 로 고치고, 주면 미리보기 글을 prv 로 바꾼 것)와 그것을 바꾼 HWP */
async function files(md: string, edit = (xml: string): string => xml, prv?: string): Promise<Array<[string, Uint8Array]>> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", edit(xml))
  if (prv) zip.file("Preview/PrvText.txt", prv)
  const hwpx = new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
  return [["HWPX", hwpx], ["HWP", new Uint8Array(await hwpxToHwp(ab(hwpx)))]]
}

const previewOf = async (b: Uint8Array): Promise<string> =>
  b[0] === 0x50 ? (await JSZip.loadAsync(b)).file("Preview/PrvText.txt")!.async("string") : Buffer.from(CFB.find(CFB.parse(Buffer.from(b)), "/PrvText").content).toString("utf16le")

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
  it("이름표에 붙여 적은 주소", async () => {
    for (const [name, bytes] of await files("소재지자양로 117, 101동 1004호", (xml) => xml.replaceAll("117, 101동", "117,  101동"))) await same(name, bytes, ["자양로", "1004호"], ["소재지"])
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
    const ctx = { rules: ["address" as const], maskChar: "●", literals: literalsFromMarkdown(md, redactMarkdown(md, { rules: ["address"] }).hits) }
    assert.deepEqual(previewPii("<가나다><서울 광진구  자양로\r\n117>\r\n<합계><117>", ctx).map((h) => h.masked), ["서울 광진구  ●●●\r\n●●●"])
    assert.deepEqual(previewPii("<서울 광진구 자양로\r\n1170><서울 중구 자양로\r\n117>", ctx), [])
  })
})

describe("한컴이 적은 미리보기 글", () => {
  /** ⏎ 는 강제 줄바꿈: 구역에서는 줄바꿈 요소, 한컴 미리보기 글에서는 없어진다. <br> 는 문단 사이: 미리보기 글에서는 빈칸 한 칸 */
  const run = async (md: string, options: RedactDocumentOptions): Promise<Array<{ md: string; file: string; prv: string; rules: string[] }>> => {
    const rows = md.split("\n").filter((l) => l && !/^\|(?: --- \|)+$/.test(l))
    const prv = rows.map((l) => (l[0] === "|" ? l.slice(1, -1).split("|").map((c) => `<${c.trim().replaceAll("<br>", " ")}>`).join("") : l).replaceAll("⏎", "")).join("\r\n") + "\r\n"
    const out = []
    for (const [name, bytes] of await files(md, (xml) => xml.replaceAll("⏎", "<hp:lineBreak/>"), prv)) {
      assert.equal(await previewOf(bytes), prv, name)
      const r = await redactDocument(bytes, options)
      assert.deepEqual([r.residual, r.unscanned], [[], []], name)
      out.push({ md: r.markdown, file: await read(r.data!), prv: await previewOf(r.data!), rules: r.fileHits.filter((h) => h.where === "preview").map((h) => h.rule) })
    }
    return out
  }
  const table = (cell: string, tail = ""): string => `| 성명 | 주소 | 비고 |\n| --- | --- | --- |\n| 가나다 | ${cell} | 없음 |${tail}`
  const ADDR: RedactDocumentOptions = { rules: ["address"] }

  for (const [cell, prv] of [
    ["서울특별시 광진구 자양로<br>117", "서울특별시 광진구 ●●● ●●●"],
    ["서울특별시 광진구 자양로⏎117, 101동 1004호(자양동)", "서울특별시 광진구 ●●●●●●, ●●●● ●●●●●(●●●)"],
    ["서울특별시 광진구<br>자양로 117,  101동 1004호", "서울특별시 광진구 ●●● ●●●,  ●●●● ●●●●●"],
    // 앞줄의 구 이름과 붙은 도로명
    ["서울특별시 광진구⏎자양로 117,  101동 1004호", "서울특별시 ●●●●●● ●●●,  ●●●● ●●●●●"],
    ["서울특별시 광진구⏎자양로 117  (자양동, 가온아파트)", "서울특별시 ●●●●●● ●●●  (●●●, ●●●●●)"],
  ]) it(`주소: ${cell}`, async () => {
    for (const r of await run(table(cell), ADDR)) {
      assert.equal(r.file, r.md)
      assert.equal(r.prv, `<성명><주소><비고>\r\n<가나다><${prv}><없음>\r\n`)
      assert.ok(!/자양|117|1004/.test(r.md), r.md)
    }
  })
  it("같은 주소를 짧게 적은 칸이 따로 있어도 긴 칸의 동·호까지", async () => {
    for (const r of await run(`${table("서울특별시 광진구 자양로 117")}\n| 라마바 | 서울특별시 광진구<br>자양로 117,  101동 1004호 | 없음 |`, ADDR)) {
      assert.equal(r.file, r.md)
      assert.ok(!/자양로|117|101동|1004호/.test(r.md + r.prv), r.md + r.prv)
    }
  })
  it("문단 안에서 줄이 갈린 주소: 파일과 미리보기", async () => {
    for (const s of ["자양로⏎117, 101동 1004호", "자양로 117,⏎101동 1004호"]) for (const r of await run(`주소: 서울특별시 광진구 ${s}`, ADDR)) assert.ok(!/자양로|117|1004호/.test(r.file + r.prv), r.file + r.prv)
  })
  it("줄바꿈으로 맞닿은 두 번호·직함과 이름", async () => {
    for (const r of await run(table("02-2345-6789⏎010-2345-6780"), {})) {
      assert.equal(r.prv, "<성명><주소><비고>\r\n<가나다><02-●●●●-6789010-●●●●-6780><없음>\r\n")
      assert.deepEqual(r.rules, ["phone", "phone"])
    }
    for (const r of await run(table("조사료과장⏎김가온 연구관"), { rules: ["name"] })) assert.ok(r.prv.includes("<조사료과장김●● 연구관>"), r.prv)
  })
  it("균등배분 이름 칸", async () => {
    for (const r of await run("| 성명 | 비고 |\n| --- | --- |\n| 김 가 온 | 없음 |", { rules: ["name"] })) assert.equal(r.prv, "<성명><비고>\r\n<김 ● ●><없음>\r\n")
  })
  it("같은 도로명·같은 수가 든 다른 글과 남길 글은 그대로", async () => {
    const other = "지하 2층 기계실과 서울특별시 중구 가온대로 보도 정비 공사"
    for (const r of await run(table("서울특별시 중구 가온대로<br>지하 2", `\n\n${other}`), ADDR)) assert.equal(r.prv, `<성명><주소><비고>\r\n<가나다><서울특별시 중구 ●●●● ●● ●><없음>\r\n${other}\r\n`)
    const doc = "제117-12호 문서와 규격 A-117-12 번"
    for (const r of await run(table("서울특별시 광진구 자양로<br>117-12", `\n\n${doc}`), ADDR)) assert.ok(r.prv.endsWith(`\r\n${doc}\r\n`) && r.md.endsWith(doc), r.prv)
    const kept = "서울특별시 광진구 자양로 117, 101동 1004호"
    for (const r of await run(table("서울특별시 광진구 자양로<br>117, 101동 1004호"), { ...ADDR, keep: [kept] })) assert.ok(r.prv.includes(`<${kept}>`) && !r.md.includes("●") && r.file === r.md, r.prv)
  })
  it("남길 글 안에 가린 주소의 동·호와 같은 글이 있어도 잔존으로 알리지 않는다", async () => {
    const kept = "서울특별시 중구 가온로 12, 202동 303호"
    for (const r of await run(`기관 주소: ${kept}\n\n${table("서울특별시 광진구 자양로 117<br>202동 303호")}`, { ...ADDR, keep: [kept] })) {
      assert.equal(r.file, r.md)
      assert.ok(r.md.startsWith(`기관 주소: ${kept}\n`) && !/자양로|117/.test(r.md) && r.md.split("303호").length === 2, r.md)
    }
  })
  it("한컴이 자른 글 끝: 두 칸 띄우거나 줄이 갈린 주소의 앞부분", () => {
    const md = "| 성명 | 주소 |\n| --- | --- |\n| 가나다 | 서울특별시 광진구 자양로 117, 101동 1004호 |\n| 라마바 | 서울특별시 중구<br>가온로 110 |"
    const ctx = { rules: ["address" as const], maskChar: "●", literals: literalsFromMarkdown(md, redactMarkdown(md, { rules: ["address"] }).hits) }
    const long = "<가>".repeat(330) + "\r\n"
    const cut = (s: string): string[] => previewPii(long + s, ctx).map((h) => h.masked)
    assert.deepEqual(cut("<라마바><서울특별시  광진구 자양"), ["서울특별시  광진구 ●●"])
    assert.deepEqual(cut("<라마바><서울특별시 광진구  자양로 117,  101동 10"), ["서울특별시 광진구  ●●● ●●●,  ●●●● ●●"])
    assert.deepEqual(cut("<라마바><서울특별시 중구가온로"), ["●●●"]) // 본문에서 앞 줄 끝이던 낱말과는 붙어 있어도
    assert.deepEqual(cut("<라마바><중앙가온로"), [])
    assert.deepEqual(cut("<라마바><서울특별시  광진"), []) // 가릴 글자가 아직 안 나온 조각
    assert.deepEqual(cut("<라마바><새서울특별시 광진구 자양"), []) // 다른 낱말의 일부
  })
  it("띄어 적은 두 글자 이름은 붙여 쓴 낱말에 퍼뜨리지 않는다", () => {
    const md = "| 성명 | 비고 |\n| --- | --- |\n| 이 산 | 이산 가족 |"
    const ctx = { rules: ["name" as const], maskChar: "●", literals: literalsFromMarkdown(md, redactMarkdown(md, { rules: ["name"] }).hits) }
    assert.deepEqual(previewPii("<이 산><이산 가족>", ctx).map((h) => [h.index, h.masked]), [[1, "이 ●"]])
  })
})
