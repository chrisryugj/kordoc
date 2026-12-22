/**
 * escapeGfm 이 남기던 두 가지: 줄 끝·글 끝 역슬래시와 HTML 문자 참조 모양 글("&lt;"·"&copy;").
 * 줄 끝 "\" 는 CommonMark 강제 줄바꿈이고 표 칸에서는 뒤에 붙는 <br> 을 이스케이프했다. "&lt;" 는 렌더러가 "<" 로 풀었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx, renderHtml, type IRBlock } from "../src/index.js"
import { escapeGfm } from "../src/table/builder.js"
import { CELL_BR, GFM_ESCAPED, escapeBlockStart, escapeItemHead, escapeLiteralDollar, gfmCellMarkdown } from "../src/table/md-escape.js"
import { escapeLiteralTags } from "../src/script-tags.js"
import { htmlCellInnerToLines, literalMarks, splitGfmRow, unescapeGfm, unescapeGfmCell } from "../src/roundtrip/markdown-units.js"
import { styledInline } from "../src/roundtrip/inline-edit.js"
import { fallbackText, tableUnitCells } from "../src/roundtrip/patcher.js"
import { parseInlineMarkdown } from "../src/hwpx/md-runs.js"
import { plainLine } from "../src/hwpx/writing-profile.js"
import { budget } from "./time-budget.js"

const body = (html: string) => html.match(/<body>([\s\S]*)<\/body>/)![1].trim()
const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`

/** 표 한 칸에 문단 여럿을 담은 DOCX */
async function docxCell(...paragraphs: string[]): Promise<ArrayBuffer> {
  const p = (t: string) => `<w:p><w:r><w:t>${t.replace(/&/g, "&amp;")}</w:t></w:r></w:p>`
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8"?><w:document ${W_NS}><w:body><w:tbl><w:tr><w:tc>${p("경로")}</w:tc><w:tc>${p("비고")}</w:tc></w:tr><w:tr><w:tc>${paragraphs.map(p).join("")}</w:tc><w:tc>${p("가")}</w:tc></w:tr></w:tbl></w:body></w:document>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("escapeGfm: 줄 끝 역슬래시", () => {
  it("줄 끝·글 끝 역슬래시는 \\\\ 로, 글자 앞 역슬래시는 그대로", () => {
    assert.equal(escapeGfm("C:\\"), "C:\\\\")
    assert.equal(escapeGfm("C:\\\nD:\\"), "C:\\\\\nD:\\\\")
    assert.equal(escapeGfm("C:\\Users"), "C:\\Users")
  })

  it("DOCX 표 칸의 역슬래시로 끝나는 줄 뒤 <br> 이 줄바꿈으로 남는다", async () => {
    const r = await parse(await docxCell("C:\\", "D:\\"))
    assert.ok(r.success)
    assert.ok(r.markdown.includes("C:\\\\<br>D:\\\\"), JSON.stringify(r.markdown))
  })
})

describe("escapeGfm: HTML 문자 참조 모양 글", () => {
  it("문자 참조로 읽히는 & 만 이스케이프한다", () => {
    assert.equal(escapeGfm("&lt;태그&gt; &copy; &#65; &#x41;"), "\\&lt;태그\\&gt; \\&copy; \\&#65; \\&#x41;")
    assert.equal(escapeGfm("R&D A & B &; &가; Q&A"), "R&D A & B &; &가; Q&A")
    assert.equal(escapeGfm("https://a.kr/?a=1&b=2"), "https://a.kr/?a=1&b=2")
  })

  it("렌더하면 원문 글자 그대로 보인다", () => {
    assert.equal(body(renderHtml(escapeGfm("&lt;태그&gt; &copy;"))), "<p>&amp;lt;태그&amp;gt; &amp;copy;</p>")
  })
})

describe("왕복: 새 이스케이프를 되돌린다", () => {
  for (const text of ["C:\\", "&lt;태그&gt;", "가 &copy; 나\\"]) {
    it(JSON.stringify(text), async () => {
      assert.equal(unescapeGfm(escapeGfm(text)), text)
      assert.equal(unescapeGfmCell(escapeGfm(text, true)), text)
      const r = await parse(await markdownToHwpx(escapeGfm(text)))
      assert.ok(r.success)
      assert.equal(r.markdown.trim(), escapeGfm(text))
    })
  }
})

describe("escapeGfm: 링크·그림 표기 바로 앞 역슬래시", () => {
  it("라벨이 역슬래시로 끝나는 링크가 글자로 풀리지 않는다", () => {
    assert.equal(escapeGfm("[C:\\](https://a.kr/)"), "[C:\\\\](https://a.kr/)")
    assert.equal(escapeGfm("C:\\![image](image_001.png)"), "C:\\\\![image](image_001.png)")
    assert.match(body(renderHtml(escapeGfm("[C:\\](https://a.kr/)"))), /<a [^>]*href="https:\/\/a\.kr\/"[^>]*>C:\\<\/a>/)
  })
})

describe("칸 안 줄바꿈 <br> 앞의 역슬래시", () => {
  it("짝수 개면 줄바꿈, 홀수 개면 글자 <br>", () => {
    assert.deepEqual("C:\\\\<br>D:\\\\".split(CELL_BR), ["C:\\\\", "D:\\\\"])
    assert.deepEqual("가\\<br>나".split(CELL_BR), ["가\\<br>나"])
    assert.deepEqual("가\\\\\\<br>나<BR />다".split(CELL_BR), ["가\\\\\\<br>나", "다"])
    assert.equal(unescapeGfmCell("C:\\\\<br>D:\\\\"), "C:\\\nD:\\")
  })

  it("역슬래시 20만 개 칸도 한 번 훑는다", () => {
    const t = performance.now()
    unescapeGfmCell("\\".repeat(200_000) + "<br>".repeat(2_000))
    literalMarks("<td>" + "\\~*`".repeat(50_000) + "</td>")
    assert.ok(performance.now() - t < budget(1_000))
  })

  it("htmlTables 는 역슬래시로 끝난 줄 뒤 <br> 을 태그로, 문자 참조 모양 글을 글자로 낸다", async () => {
    const r = await parse(await docxCell("C:\\", "&copy;"), { htmlTables: true })
    assert.ok(r.success)
    assert.match(r.markdown, /C:\\<br>&amp;copy;/)
  })
})

describe("이스케이프와 되돌리기", () => {
  // 규칙을 더하고 되돌리는 쪽 한 곳을 빠뜨리면 \ 가 문서 글에 남는다. 구두점이 많은 글로 모든 되돌리기와 렌더를 함께 본다
  it("구두점이 섞인 글 3천 개가 모든 되돌리기와 렌더에서 원문 그대로다", () => {
    const bits = ["\\", "\\", "*", "**", "_", "`", "~~", "|", "#", "<", ">", "$", "=", "---", "&", "&lt;", "&copy;", "&#65;", "&#x41;", "[", "]", "(", ")", "!", "+", "1.", "가", "a", "B2", " ", " ", ":", "/", "\"", "<b>", "<br>", "<sub>", "</sub>", "<u>"]
    let seed = 1, n = 0
    const rnd = (k: number): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % k }
    const shown = (html: string): string => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").trim().replace(/\s+/g, " ")
    while (n < 3_000) {
      const text = Array.from({ length: 1 + rnd(9) }, () => bits[rnd(bits.length)]).join("").replace(/ +/g, " ").trim()
      // 글자 "\|" 는 IR 표기와 같은 꼴이고, 그림·# 링크는 이스케이프하지 않는 스팬이다
      if (!text || /\\\||\]\(#|!\[/.test(text)) continue
      n++
      const ir = escapeLiteralDollar(escapeLiteralTags(text)), md = escapeBlockStart(escapeItemHead(escapeGfm(ir))), cell = gfmCellMarkdown(escapeGfm(ir, true))
      assert.equal(unescapeGfm(md), text)
      assert.equal(styledInline(md).plain, text)
      assert.equal(parseInlineMarkdown(md).map(s => s.text).join(""), text)
      assert.equal(unescapeGfmCell(cell), text)
      assert.equal(unescapeGfmCell(splitGfmRow(`| ${cell} | 끝 |`)[0]), text)
      assert.equal(shown(body(renderHtml(md))), text)
    }
  })

  it("GFM_ESCAPED 는 escapeGfm·escapeBlockStart 가 이스케이프하는 글자 전부다", () => {
    const seen = new Set<string>()
    for (const t of ["\\*a*_b_`c`~d|", "# 가", "<b>", "&lt;", "[a](javascript:x)", "[가]: 나", "---", "가\n===", "> 가"])
      for (const m of escapeBlockStart(escapeGfm(t)).matchAll(/\\([\s\S])/g)) seen.add(m[1])
    assert.deepEqual([...seen].filter(c => !GFM_ESCAPED.includes(c)), [])
    assert.equal(plainLine("가 \\&lt;태그\\&gt; \\<b> 나"), "가 &lt;태그&gt; <b> 나")
  })
})

describe("패치: 고치지 않은 글자는 문서에 그대로 남는다", () => {
  const MERGED = `<table><tr><th colspan="2">머리글</th></tr><tr><td>가나</td><td>자리글</td></tr><tr><td>다라</td><td>마바</td></tr></table>`
  const BASE = { 문단: "앞 문단\n\n자리글\n\n뒤 문단", 칸: "| 항목 | 값 |\n|---|---|\n| 가나 | 자리글 |\n| 다라 | 마바 |", "병합 칸": MERGED }
  const xmlText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  /** 자리글을 raw 로 바꾼 HWPX (마크다운 해석을 거치지 않은 원문) */
  async function docOf(md: string, raw: string): Promise<ArrayBuffer> {
    const zip = await JSZip.loadAsync(await markdownToHwpx(md))
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    assert.ok(xml.includes("자리글"))
    zip.file("Contents/section0.xml", xml.replace("자리글", () => xmlText(raw)))
    return zip.generateAsync({ type: "arraybuffer" })
  }
  /** IR 표기(\$·\<sub>)를 걷은 문단·칸 글 */
  async function textsOf(data: Uint8Array | ArrayBuffer): Promise<string[]> {
    const r = await parse(data as ArrayBuffer, { layoutTables: "keep" })
    assert.ok(r.success)
    const plain = (t: string | undefined): string => (t ?? "").replace(/\\\$/g, "$").replace(/\\(?=<\/?(?:u|sup|sub)>)/g, "")
    return r.blocks.flatMap((b: IRBlock) => b.table ? b.table.cells.flat().map(c => plain(c?.text)) : [plain(b.text)])
  }
  const RAWS = ["[이름]: 주소 옛글", "[클릭](javascript:x) 옛글", "&copy; 표시 옛글", "경로 C:\\ 옛글 D:\\", "C:\\[a] \\&lt; \\* 옛글", "담당 홍**,김** 옛글", "900101-1******/900202-2****** 옛글",
    "`25년 100, `26년 200 옛글", "~~취소~~ $5 옛글", "a <sub>b</sub> <br> 옛글"]
  for (const [kind, md] of Object.entries(BASE)) for (const raw of RAWS) {
    it(`${kind} ${raw}`, async () => {
      const src = await docOf(md, raw), want = raw.replace("옛글", "새글")
      const before = await parse(src, { layoutTables: "keep" })
      assert.ok(before.success)
      const hwpx = await patchHwpx(src, before.markdown.replace("옛글", "새글"))
      assert.equal(hwpx.applied, 1, JSON.stringify(hwpx.skipped))
      assert.ok((await textsOf(hwpx.data!)).includes(want), JSON.stringify(await textsOf(hwpx.data!)))
      const hwp = await hwpxToHwp(src)
      const hwpMd = await parse(hwp, { layoutTables: "keep" })
      assert.ok(hwpMd.success)
      const patched = await patchHwp(hwp, hwpMd.markdown.replace("옛글", "새글"))
      assert.equal(patched.applied, 1, JSON.stringify(patched.skipped))
      assert.ok((await textsOf(patched.data!)).includes(want), JSON.stringify(await textsOf(patched.data!)))
    })
  }

  it("역슬래시로 끝난 줄이 여럿인 칸의 한 줄을 고치고 줄을 더한다", async () => {
    const src = await docOf("| 항목 | 값 |\n|---|---|\n| 가나 | 자리글<br>둘째 |", "C:\\")
    const before = await parse(src, { layoutTables: "keep" })
    assert.ok(before.success)
    assert.ok(before.markdown.includes("C:\\\\<br>둘째"), before.markdown)
    const r = await patchHwpx(src, before.markdown.replace("C:", "E:").replace("둘째", "둘째<br>F:\\\\"))
    assert.deepEqual(r.skipped, [])
    assert.ok((await textsOf(r.data!)).includes("E:\\\n둘째\nF:\\"), JSON.stringify(await textsOf(r.data!)))
    const bold = await parse((await patchHwpx(src, before.markdown.replace("둘째", "둘째 **굵게**"))).data! as unknown as ArrayBuffer, { layoutTables: "keep" })
    assert.ok(bold.success && bold.markdown.includes("C:\\\\<br>둘째 **굵게** |"), bold.success ? bold.markdown : "")
  })

  it("이스케이프 없이 쓴 문자 참조·줄 끝 역슬래시(4.26.4 까지의 출력)는 고친 것으로 보지 않는다", async () => {
    const src = await docOf("\\&copy; 표시\n\n값 \\&lt; 셋\n\n| 항목 | 값 |\n|---|---|\n| 가나 | 자리글<br>둘째 |\n\n경로 D:\\\\", "C:\\")
    const old = (md: string): string => md.replace(/\\&/g, "&").replace(/\\\\/g, "\\")
    const x = await parse(src, { layoutTables: "keep" }), hwp = await hwpxToHwp(src), h = await parse(hwp, { layoutTables: "keep" })
    assert.ok(x.success && h.success)
    for (const part of ["\\&copy; 표시", "C:\\\\<br>둘째", "경로 D:\\\\"]) assert.ok(x.markdown.includes(part), x.markdown)
    for (const r of [await patchHwpx(src, old(x.markdown)), await patchHwp(hwp, old(h.markdown))]) {
      assert.equal(r.applied, 0)
      assert.deepEqual(r.skipped, [])
    }
    // 옛 표기 문단 사이에 문단을 더하면 그 문단만 새로 들어간다
    for (const r of [await patchHwpx(src, old(x.markdown).replace("표시", "표시\n\n새 문단")), await patchHwp(hwp, old(h.markdown).replace("표시", "표시\n\n새 문단"))]) {
      assert.equal(r.applied, 1)
      assert.deepEqual(r.skipped, [])
      assert.deepEqual((await textsOf(r.data!)).slice(0, 3), ["&copy; 표시", "새 문단", "값 &lt; 셋"])
    }
    // 같은 표의 다른 칸·행을 고쳐도 옛 표기 칸의 줄바꿈이 글자 <br> 이 되지 않는다
    for (const edit of [(md: string) => md.replace("가나", "다라"), (md: string) => md.replace("둘째 |", "둘째 |\n| 새 행 | 새 값 |")]) {
      for (const r of [await patchHwpx(src, edit(old(x.markdown))), await patchHwp(hwp, edit(old(h.markdown)))]) {
        assert.equal(r.applied, 1, JSON.stringify(r.skipped))
        assert.ok((await textsOf(r.data!)).includes("C:\\\n둘째"), JSON.stringify(await textsOf(r.data!)))
      }
    }
  })

  it("병합 칸의 역슬래시는 글자라 ~·& 앞에서 지우면 문서에서도 지워진다", async () => {
    for (const [raw, from, to] of [["경로 C:\\~임시", "C:\\~", "C:~"], ["가나 \\& 다라", "\\&amp;", "&amp;"]]) {
      const src = await docOf(MERGED, raw), hwp = await hwpxToHwp(src)
      for (const [file, patch] of [[src, patchHwpx], [hwp, patchHwp]] as const) {
        const before = await parse(file, { layoutTables: "keep" })
        assert.ok(before.success && before.markdown.includes(from))
        const r = await patch(file, before.markdown.replace(from, () => to))
        assert.equal(r.applied, 1, JSON.stringify(r.skipped))
        assert.ok((await textsOf(r.data!)).includes(raw.replace("\\", "")), JSON.stringify(await textsOf(r.data!)))
      }
    }
  })

  it("옛 표기로 쓴 제목이 자리만 옮겨도 다른 문단과 짝짓지 않는다", async () => {
    const src = await markdownToHwpx("첫 문단\n\n## 제목 \\&copy;\n\n끝 문단\n\n| 항목 | 값 |\n|---|---|\n| 가나 | 다라 |"), hwp = await hwpxToHwp(src)
    for (const [file, patch] of [[src, patchHwpx], [hwp, patchHwp]] as const) {
      const before = await parse(file, { layoutTables: "keep" })
      assert.ok(before.success)
      const r = await patch(file, before.markdown.replace("끝 문단\n\n", "").replace("## 제목 \\&copy;", "새 본문\n\n## 제목 &copy;"))
      assert.deepEqual(r.skipped, [])
      const after = await parse(r.data! as unknown as ArrayBuffer, { layoutTables: "keep" })
      assert.ok(after.success)
      assert.deepEqual(after.markdown.split("\n").filter(Boolean).slice(0, 3), ["첫 문단", "새 본문", "## 제목 \\&copy;"])
    }
  })

  it("새 행·새 표·새 굵게에 쓴 글자 <br> 은 글자, <br> 은 줄바꿈이다", async () => {
    const src = await docOf(BASE.칸, "하나 <br> 둘째")
    const hwp = await hwpxToHwp(src), h = await parse(hwp, { layoutTables: "keep" }), x = await parse(src, { layoutTables: "keep" })
    assert.ok(x.success && h.success)
    const row = (md: string): string => md.replace("| 다라 | 마바 |", "| 다라 | 마바 |\n| 새 행 | 셋째 \\<br> 넷째<br>다섯째 |")
    // HWPX 새 행은 본뜬 행의 문단 수만큼만 줄을 나눈다
    assert.ok((await textsOf((await patchHwpx(src, row(x.markdown))).data!)).includes("셋째 <br> 넷째 다섯째"))
    assert.ok((await textsOf((await patchHwp(hwp, row(h.markdown))).data!)).includes("셋째 <br> 넷째\n다섯째"))
    const table = await patchHwpx(src, x.markdown + "\n\n| 새 | 표 |\n| --- | --- |\n| 셋째 \\<br> 넷째 | 바 |")
    assert.ok((await textsOf(table.data!)).includes("셋째 <br> 넷째"))
    const bold = await parse((await patchHwpx(src, x.markdown.replace("둘째", "둘째 **굵게**"))).data! as unknown as ArrayBuffer, { layoutTables: "keep" })
    assert.ok(bold.success && bold.markdown.includes("하나 \\<br> 둘째 **굵게** |"), bold.success ? bold.markdown : "")
  })

  it("글로 찾아 고치는 경로의 평문도 글자 <br> 과 줄바꿈을 가린다", () => {
    assert.equal(fallbackText("하나 \\<br> 둘째<br>셋째", undefined).plain, "하나 <br> 둘째\n셋째")
    const unit = { kind: "gfm-table" as const, raw: "| 하나 \\<br> 둘째 | C:\\\\<br>D |\n| --- | --- |\n| 다 | 라 |", lines: [] }
    assert.deepEqual(tableUnitCells(unit, literalMarks(""))!.map(r => r.map(c => c.plain)), [["하나 <br> 둘째", "C:\\\nD"], ["다", "라"]])
  })

  it("병합 칸에 새로 쓴 강조는 서식이 되고, 원본에 별표가 있던 칸·표에서는 글자다", async () => {
    const lines = (inner: string, orig: string) => htmlCellInnerToLines(inner, literalMarks(orig)).lines.map(l => styledInline(l))
    assert.deepEqual(lines("합계 **100**", "합계 100")[0].segs, ["합계 ", "100"])
    assert.equal(lines("홍** 200", "홍** 100")[0].plain, "홍** 200")
    assert.equal(lines("10\\~20", "10~20")[0].plain, "10~20") // 원본에 \ 가 없는 칸에 GFM 처럼 쓴 이스케이프는 푼다
    const src = await docOf(MERGED, "홍**")
    const before = await parse(src, { layoutTables: "keep" })
    assert.ok(before.success)
    const r = await patchHwpx(src, before.markdown.replace("</table>", "<tr><td>사아</td><td>이**,박**</td></tr></table>"))
    assert.ok((await textsOf(r.data!)).includes("이**,박**"), JSON.stringify(r.skipped))
  })
})
