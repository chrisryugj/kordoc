/**
 * 구역이 여럿인 HWP 의 메모. HWP 5.0 은 문서의 메모 글을 모두 마지막 구역 끝에 모아 둔다(공개 명세 3.3 본문). 제 구역 끝에서만 찾아
 * 앞 구역 메모의 글이 비었다: HWP 읽기와 HWP→HWPX 변환, 그래서 hwpxToHwp 로 옮긴 문서도
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync } from "node:zlib"
import JSZip from "jszip"
import { addMemoHwpx, hwpToHwpx, hwpxToHwp, markdownToHwpx, parse, patchHwp, type MemoOp, type ParseOptions } from "../src/index.js"
import { pack, para, rec, secd, sectionXmls, u16, u32, wstr, type Piece } from "./review65-hwp5.js"

const ab = (b: Uint8Array | ArrayBuffer): ArrayBuffer => new Uint8Array(b).slice().buffer as ArrayBuffer
const read = async (b: Uint8Array | ArrayBuffer, options?: ParseOptions) => {
  const r = await parse(ab(b), options)
  assert.ok(r.success)
  return r
}
const memosOf = async (b: Uint8Array | ArrayBuffer) => (await read(b)).memos ?? []
const texts = async (b: Uint8Array | ArrayBuffer) => (await memosOf(b)).map(m => m.text)

/** 마크다운마다 한 구역인 HWPX 에 메모를 단 것 */
async function sectionsHwpx(mds: string[], ops: MemoOp[]): Promise<ArrayBuffer> {
  const zips = await Promise.all(mds.map(async md => JSZip.loadAsync(await markdownToHwpx(md))))
  const zip = zips[0], text = (name: string) => zip.file(name)!.async("string")
  for (let i = 1; i < zips.length; i++) zip.file(`Contents/section${i}.xml`, await zips[i].file("Contents/section0.xml")!.async("string"))
  const each = (m: string) => mds.map((_, i) => m.replaceAll("section0", `section${i}`)).join("")
  const header = await text("Contents/header.xml"), hpf = await text("Contents/content.hpf")
  zip.file("Contents/header.xml", header.replace(/secCnt="\d+"/, `secCnt="${mds.length}"`))
  zip.file("Contents/content.hpf", hpf.replace(/<opf:item id="section0"[^>]*\/>/, each).replace(/<opf:itemref idref="section0"[^>]*\/>/, each))
  return (await addMemoHwpx(await zip.generateAsync({ type: "arraybuffer" }), ops, new Date("2026-12-28T01:02:03Z"))).buffer
}

const memo = (n: number): Piece => {
  const cmd = `MEMO/65535/${n}/1/31200000/홍길동/`
  return { ch: 3, id: "%unk", data: Buffer.concat([u32(0), Buffer.from([0]), u16(cmd.length), wstr(cmd), u32(n)]) }
}
const end: Piece = { ch: 4, id: "%unk" }
/** 구역 끝 메모 목록: 번호 → 메모 글 조각 */
const memoLists = (...memos: Array<[n: number, ...pieces: Piece[]]>): Buffer =>
  Buffer.concat(memos.map(([n, ...pieces]) => Buffer.concat([rec(0x5d, 1, u32(n)), rec(0x48, 1, Buffer.alloc(16)), para(pieces, { level: 1 })])))
const section = (pieces: Piece[], tail?: Buffer): Buffer => para([secd(), ...pieces], { tail })

describe("hwpxToHwp: 구역마다 단 메모", () => {
  for (const names of [["첫째", "둘째"], ["첫째", "둘째", "셋째"]]) {
    it(`구역 ${names.length}개: 글·작성자·시각·붙은 글·블록이 모두 남는다`, async () => {
      const src = await sectionsHwpx(names.map(n => `${n} 구역 본문`), names.map(n => ({ anchor: n, text: `${n} 메모`, author: `작성자 ${n}` })))
      const before = await memosOf(src), hwp = await hwpxToHwp(src)
      assert.deepEqual(before.map(m => m.text), names.map(n => `${n} 메모`))
      assert.deepEqual(await memosOf(hwp), before)
      assert.deepEqual(await memosOf(await hwpToHwpx(hwp)), before)
    })
  }

  it("표 칸 메모, 한 문단의 메모 여럿, 메모 없는 구역, 여러 문단 메모", async () => {
    const src = await sectionsHwpx(["| 항목 | 금액 |\n| --- | --- |\n| 인건비 | 삼억 |", "앞말 가운데말 뒷말", "메모 없는 구역", "끝 구역 본문", "메모 없는 끝 구역"], [
      { anchor: "삼억", text: "칸 메모" }, { anchor: "앞말", text: "앞 메모" }, { anchor: "뒷말", text: "뒤 메모 첫 줄\n둘째 줄" }, { anchor: "끝 구역", text: "끝 메모" },
    ])
    const before = await memosOf(src), hwp = await hwpxToHwp(src)
    assert.deepEqual(before.map(m => m.text), ["칸 메모", "앞 메모", "뒤 메모 첫 줄\n둘째 줄", "끝 메모"])
    assert.deepEqual(await memosOf(hwp), before)
    assert.deepEqual(await memosOf(await hwpToHwpx(hwp)), before)
  })

  it("앞 구역 글을 고쳐도(patchHwp) 메모가 남는다", async () => {
    const src = await sectionsHwpx(["첫째 구역 본문\n\n고칠 문단", "둘째 구역 본문"], [{ anchor: "첫째", text: "첫째 메모" }, { anchor: "둘째", text: "둘째 메모" }])
    const hwp = await hwpxToHwp(src), md = (await read(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("고칠 문단", "고친 문단"))
    assert.ok(r.success && r.data)
    assert.match((await read(r.data)).markdown, /고친 문단/)
    assert.deepEqual(await texts(r.data), ["첫째 메모", "둘째 메모"])
  })
})

describe("HWP: 마지막 구역 끝에 모인 메모 목록", () => {
  const doc = pack([section(["앞 ", memo(4), "붙은 글", end]), section(["메모 없는 구역"]), section(["끝 ", memo(5), "마지막", end], memoLists([4, "앞 구역 메모"], [5, "끝 구역 메모"]))])

  it("읽기와 HWPX 변환이 앞 구역 메모의 글을 찾는다", async () => {
    assert.deepEqual((await memosOf(doc)).map(m => [m.number, m.text, m.anchor]), [[4, "앞 구역 메모", "붙은 글"], [5, "끝 구역 메모", "마지막"]])
    assert.deepEqual(await texts(await hwpToHwpx(doc)), ["앞 구역 메모", "끝 구역 메모"])
  })

  it("마지막 구역을 읽지 않는 쪽 범위에서도 찾는다", async () => {
    assert.deepEqual((await read(doc, { pages: "1", reflowPages: false })).memos?.map(m => m.text), ["앞 구역 메모"])
  })

  it("제 구역 끝에 목록이 있으면 그것이 먼저다", async () => {
    const own = pack([section([memo(1), "가", end], memoLists([1, "제 구역 글"])), section([memo(1), "나", end], memoLists([1, "끝 구역 글"]))])
    assert.deepEqual(await texts(own), ["제 구역 글", "끝 구역 글"])
    assert.deepEqual(await texts(await hwpToHwpx(own)), ["제 구역 글", "끝 구역 글"])
    // 제 구역 목록에 있는 빈 메모는 빈 메모다: 끝 구역의 같은 번호 글을 가져오지 않는다
    const empty = pack([section([memo(1), "가", end], memoLists([1, ""])), section([memo(1), "나", end], memoLists([1, "끝 구역 글"]))])
    assert.deepEqual(await texts(empty), ["", "끝 구역 글"])
    assert.deepEqual(await texts(await hwpToHwpx(empty)), ["", "끝 구역 글"])
  })

  it("본문 글에 마지막 구역의 메모 글이 섞이지 않는다", async () => {
    assert.equal((await read(doc)).markdown.trim(), "앞 붙은 글\n\n메모 없는 구역\n\n끝 마지막")
  })

  it("마지막 구역을 읽지 못하면 글만 비고 경고가 남는다", async () => {
    const first = deflateRawSync(section(["앞 ", memo(1), "붙은 글", end]))
    const broken = await read(pack([], { compressed: true, rawSections: [first, Buffer.from([0xff, 0xff, 0xff])] }))
    assert.deepEqual(broken.memos?.map(m => [m.text, m.anchor]), [["", "붙은 글"]])
    assert.ok(broken.warnings?.some(w => w.code === "PARTIAL_PARSE"))
  })

  it("앞 구역 메모가 제 번호를 다시 가리켜도 메모 글은 한 번만 펼친다", async () => {
    const loop = pack([section([memo(1), "가", end]), section([memo(1), "나", end]), section(["끝"], memoLists([1, "도는 메모 ", memo(1), "안", end]))])
    const xml = await sectionXmls(await hwpToHwpx(loop))
    assert.equal(xml.split("도는 메모").length - 1, 1)
  })
})
