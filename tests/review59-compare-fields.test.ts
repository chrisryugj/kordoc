/**
 * 59차 리뷰: diffBlocks 의 같은 글 판정(key)이 블록 text·표 칸 글만 봤다. 마크다운에 보이는 각주(footnoteText)·헤딩 단계(level)·
 * 링크 주소(href)·목록 종류(listType)·부호 없는 목록의 하위 항목(children)이 바뀌어도 unchanged(유사도 1)로 냈다.
 * 실문서: rhwp/hwpx/143E433F503322BD33.hwpx 의 본문 각주 글만 바꾸면 마크다운은 다른데 modified 0
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import JSZip from "jszip"
import { compare, diffBlocks, blocksToMarkdown } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const cases: Array<[string, IRBlock, IRBlock]> = [
  ["각주", { type: "paragraph", text: "본문 문장이다1)", footnoteText: "1) 보건복지부 자료" }, { type: "paragraph", text: "본문 문장이다1)", footnoteText: "1) 기획재정부 자료" }],
  ["헤딩 단계", { type: "heading", level: 1, text: "총칙" }, { type: "heading", level: 3, text: "총칙" }],
  ["링크 주소", { type: "paragraph", text: "누리집", href: "https://a.example" }, { type: "paragraph", text: "누리집", href: "https://b.example" }],
  ["목록 종류", { type: "list", listType: "ordered", text: "항목" }, { type: "list", listType: "unordered", text: "항목" }],
  ["부호 없는 목록 하위 항목", { type: "list", listType: "unordered", text: "항목", children: [{ type: "list", listType: "unordered", text: "하위 가" }] },
    { type: "list", listType: "unordered", text: "항목", children: [{ type: "list", listType: "unordered", text: "하위 나" }] }],
]

for (const [name, a, b] of cases) {
  test(`문서 비교: ${name}만 바뀌면 modified 로 낸다`, () => {
    // 마크다운이 다르면 바뀐 것이다 (시험 전제)
    assert.notEqual(blocksToMarkdown([a]), blocksToMarkdown([b]))
    const r = diffBlocks([a], [b])
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 0 }, name)
    assert.ok(r.diffs[0]!.similarity! < 1)
  })
}

test("문서 비교: 같은 각주·단계·링크·하위 항목이면 그대로 unchanged", () => {
  const blocks = cases.map(([, a]) => a)
  const r = diffBlocks(blocks, structuredClone(blocks))
  assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 0, unchanged: blocks.length })
})

test("문서 비교: 각주 글이 많이 다르면 유사도도 그만큼 낮다", () => {
  const r = diffBlocks(
    [{ type: "paragraph", text: "가", footnoteText: "짧은 주석" }],
    [{ type: "paragraph", text: "가", footnoteText: "전혀 다른 아주 긴 주석 글로 바꾸었다" }],
  )
  assert.equal(r.stats.unchanged, 0)
  assert.ok(r.diffs.every(d => d.type !== "modified" || d.similarity! < 0.9), JSON.stringify(r.diffs.map(d => d.similarity)))
})

const real = "bench/corpus/rhwp/hwpx/143E433F503322BD33.hwpx"
test("문서 비교: 실문서 본문 각주 글만 바꾼 사본은 modified", { skip: !existsSync(real) && "코퍼스 없음" }, async () => {
  const orig = readFileSync(real)
  const zip = await JSZip.loadAsync(orig)
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  // 본문 각주 하나에만 있는 낱말("보건복지부")을 바꾼다
  const fs = xml.search(/<hp:footNote[\s>]/), fe = xml.indexOf("</hp:footNote>", fs)
  assert.ok(fs >= 0 && fe > fs)
  assert.equal(xml.split("보건복지부").length, 2)
  const seg = xml.slice(fs, fe)
  assert.ok(seg.includes("보건복지부"))
  zip.file("Contents/section0.xml", xml.slice(0, fs) + seg.replace("보건복지부", "기획재정부") + xml.slice(fe))
  const buf = await zip.generateAsync({ type: "nodebuffer" })
  const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  const r = await compare(ab(orig), ab(buf))
  // 고치기 전: modified 0·unchanged 14
  assert.equal(r.stats.modified, 1, JSON.stringify(r.stats))
  assert.equal(r.stats.added + r.stats.removed, 0)
})
