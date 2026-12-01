/**
 * patchHwp 새 문단·새 줄·새 행 레코드 — 성공으로 보고하면서 손상된 HWP 를 쓰던 경우들
 * (탭 글자, 다른 구역 본뜨기, 행 더하기와 칸 줄 더하기가 같은 자리, HTML 새 행 강조 표지)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, hwpxToHwp, parse, patchHwp } from "../src/index.js"
import { openHwp5Container, readHwp5SectionStreams, readHwp5SectionRecords } from "../src/hwp5/parser.js"

const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

async function hwpOf(md: string): Promise<{ hwp: Uint8Array; markdown: string }> {
  const hwp = await hwpxToHwp(await markdownToHwpx(md))
  const base = await parse(ab(hwp), { layoutTables: "keep" })
  assert.ok(base.success)
  return { hwp, markdown: base.success ? base.markdown : "" }
}

async function reparse(data: Uint8Array | undefined): Promise<string> {
  assert.ok(data)
  const r = await parse(ab(data!), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

describe("patchHwp 새 레코드", () => {
  it("탭이 든 새 문단·새 행·새 칸 줄은 쓰지 않고 건너뛴다 (탭 뒤 글자가 컨트롤로 먹히지 않게)", async () => {
    const { hwp, markdown } = await hwpOf("# 보고서\n\n첫째 문단입니다.\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n끝 문단입니다.\n")
    for (const md of [
      markdown.replace("첫째 문단입니다.", "첫째 문단입니다.\n\n새\t문단 뒤 글자들입니다."),
      markdown.replace("| 3 | 4 |", "| 3 | 4 |\n| 5\t6 | 7 |"),
      markdown.replace("| 1 | 2 |", "| 1<br>x\ty | 2 |"),
    ]) {
      const r = await patchHwp(hwp, md)
      assert.equal(r.applied, 0)
      assert.ok(r.skipped.length > 0)
    }
  })

  it("구분선(---·***)은 글자 문단으로 넣지 않는다", async () => {
    const { hwp, markdown } = await hwpOf("# 보고서\n\n첫째 문단입니다.\n\n끝 문단입니다.\n")
    for (const hr of ["---", "***", "- - -"]) {
      const r = await patchHwp(hwp, markdown.replace("첫째 문단입니다.", `첫째 문단입니다.\n\n${hr}`))
      assert.equal(r.applied, 0, hr)
    }
  })

  it("다른 구역 문단을 본떠 새 문단 머리·글자 모양을 만들지 않는다", async () => {
    const a = await JSZip.loadAsync(await markdownToHwpx("# 첫째 구역 제목\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n"))
    const b = await JSZip.loadAsync(await markdownToHwpx("# 둘째 구역 제목\n\n**굵은 문단입니다**\n\n둘째 구역 다음 문단입니다.\n\n셋째 문단.\n"))
    a.file("Contents/section1.xml", await b.file("Contents/section0.xml")!.async("text"))
    a.file("Contents/content.hpf", (await a.file("Contents/content.hpf")!.async("text"))
      .replace('<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>', '$&<opf:item id="section1" href="Contents/section1.xml" media-type="application/xml"/>')
      .replace('<opf:itemref idref="section0" linear="yes"/>', '$&<opf:itemref idref="section1" linear="yes"/>'))
    a.file("Contents/header.xml", (await a.file("Contents/header.xml")!.async("text")).replace('secCnt="1"', 'secCnt="2"'))
    const hwp = await hwpxToHwp(await a.generateAsync({ type: "uint8array" }))
    const base = await parse(ab(hwp), { layoutTables: "keep" })
    assert.ok(base.success)
    if (!base.success) return
    const r = await patchHwp(hwp, base.markdown.replace("| 1 | 2 |", "| 1 | 2 |\n\n표 뒤에 새로 넣은 문단입니다."))
    assert.equal(r.applied, 1)
    const c = openHwp5Container(Buffer.from(r.data!))
    const sec0 = readHwp5SectionRecords(c, readHwp5SectionStreams(c), [])[0]!
    const heads = sec0.filter(x => x.tagId === 0x42)
    // 새 문단 머리는 같은 구역 문단 머리와 길이가 같다 (다른 구역 레코드 번호로 읽으면 표 CTRL_HEADER 46바이트를 복사했다)
    assert.ok(heads.every(h => h.data.length === heads[0].data.length), heads.map(h => h.data.length).join(","))
    assert.match(await reparse(r.data), /표 뒤에 새로 넣은 문단입니다\./)
  })

  it("행 더하기와 그 위 행 마지막 칸의 새 줄을 같이 해도 줄은 제 칸에 들어간다", async () => {
    const row = "| 첫째 행 긴 글입니다 | 둘째 칸 긴 글입니다<br>둘째 줄 |"
    const { hwp, markdown } = await hwpOf(`앞 문단입니다.\n\n| 가 | 나 |\n| --- | --- |\n${row}\n| 3 | 4 |\n\n끝 문단입니다.\n`)
    const r = await patchHwp(hwp, markdown.replace(row, "| 첫째 행 긴 글입니다 | 둘째 칸 긴 글입니다<br>둘째 줄<br>둘비 |\n| 5 | 6 |"))
    assert.deepEqual(r.skipped, [])
    const out = await reparse(r.data)
    assert.match(out, /\| 둘째 칸 긴 글입니다<br>둘째 줄<br>둘비 \|/)
    assert.match(out, /\| 5 \| 6 \|/)
  })

  it("HTML 표 새 행의 강조 표지는 걷고, 링크가 든 행은 건너뛴다", async () => {
    const { hwp, markdown } = await hwpOf("앞 문단입니다.\n\n<table><tr><th colspan=\"2\">머리</th></tr><tr><td>가</td><td>나</td></tr><tr><td>다</td><td>라</td></tr></table>\n\n끝 문단입니다.\n")
    assert.match(markdown, /<tr><td>다<\/td><td>라<\/td><\/tr>/)
    const add = (row: string) => markdown.replace(/(<tr><td>다<\/td><td>라<\/td><\/tr>)/, `$1${row}`)
    const bold = await patchHwp(hwp, add("<tr><td>**합계**</td><td>*비고*</td></tr>"))
    assert.equal(bold.applied, 1)
    const out = await reparse(bold.data)
    assert.match(out, /<tr><td>합계<\/td><td>비고<\/td><\/tr>/)
    assert.doesNotMatch(out, /\*\*/)
    const link = await patchHwp(hwp, add("<tr><td>합계</td><td>[링크](http://x.kr)</td></tr>"))
    assert.equal(link.applied, 0)
  })
})
