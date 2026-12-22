/**
 * 49차 리뷰 문서 생성 결함 재현: 견본은 kordoc 이 직접 만든 합성 문서다(실제 기관 문서는 저장소에 두지 않는다).
 * 기안문 견본은 기안문 프리셋 결과의 두문표 문단에 본문 첫 줄 글을 옮겨 붙여, 두문표와 본문 글이 한 문단에 든 결재문서 꼴을 만든다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { parseFormatProfileJson } from "../src/hwpx/profile-io.js"
import { validateHwpx } from "../src/validate.js"
import { scanTemplate } from "../src/hwpx/gen-from-template.js"
import { elementAt, paraPlain, parsePara } from "../src/hwpx/template-scan.js"
import { topLevelParagraphs } from "../src/roundtrip/structure-edit.js"
import { registerGenerateTools } from "../src/mcp/tools-generate.js"
import { gfmUrlEnd, isGfmUrl } from "../src/utils.js"
import { budget } from "./time-budget.js"

const entry = async (buf: ArrayBuffer | Uint8Array, name: string) => (await JSZip.loadAsync(buf)).file(name)!.async("text")
const section = (buf: ArrayBuffer | Uint8Array) => entry(buf, "Contents/section0.xml")
const ms = async (f: () => Promise<unknown>) => { const t = performance.now(); await f(); return performance.now() - t }

/** XML 1.0 에 쓸 수 없는 글자: C0 제어문자(탭·개행·CR 제외), U+FFFE·U+FFFF, 짝 없는 대리 쌍 */
function illegalXmlChars(s: string): string[] {
  const found = new Set<string>()
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x20 && c !== 9 && c !== 10 && c !== 13) found.add(c.toString(16))
    else if (c === 0xfffe || c === 0xffff) found.add(c.toString(16))
    else if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) i++
      else found.add("짝 없는 앞 대리")
    } else if (c >= 0xdc00 && c <= 0xdfff) found.add("짝 없는 뒤 대리")
  }
  return [...found]
}

async function xmlIllegal(buf: ArrayBuffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buf)
  const out: string[] = []
  for (const name of Object.keys(zip.files)) {
    if (!/\.(xml|hpf)$/i.test(name)) continue
    const bad = illegalXmlChars(await zip.file(name)!.async("text"))
    if (bad.length) out.push(`${name}: ${bad.join(",")}`)
  }
  return out
}

/** 기안문 결재문서 꼴 합성 견본: 두문표 문단이 본문 첫 줄 "1. 관련: 견본과-1234호" 를 함께 갖는다 */
async function gianTemplate(): Promise<Uint8Array> {
  const base = await markdownToHwpx("# 견본 제목\n\n1. 관련: 견본과-1234호\n\n2. 견본 본문을 제출합니다.", {
    gongmun: { preset: "official", docHead: { org: "견본시청", to: "견본과장", title: "견본 기안 제목" } },
  })
  const zip = await JSZip.loadAsync(base)
  const sec = await zip.file("Contents/section0.xml")!.async("text")
  const [p0, p1] = topLevelParagraphs(sec)
  const p1xml = sec.slice(p1.start, p1.end)
  const runs = p1xml.slice(p1xml.indexOf(">") + 1, p1xml.lastIndexOf("</hp:p>"))
  zip.file("Contents/section0.xml", sec.slice(0, p0.end - "</hp:p>".length) + runs + "</hp:p>" + sec.slice(p1.end))
  return zip.generateAsync({ type: "uint8array" })
}

describe("49차 리뷰: 문서 생성", () => {
  it("G1 원고·옵션 글의 U+FFFE·U+FFFF·짝 없는 대리 쌍을 XML 에 넣지 않는다 (범용·보고서·개조식·기안문 두문)", async () => {
    const md = "본문 \uFFFF 글 \uD800 끝\n\n- 항목 \uFFFE \uDC00\n\n| a\uFFFF | b |\n| --- | --- |\n| c | d |"
    for (const gongmun of [undefined, { preset: "report" }, { preset: "gaejosik" }] as const) {
      const buf = await markdownToHwpx(md, gongmun ? { gongmun: gongmun as never } : {})
      assert.deepEqual(await xmlIllegal(buf), [], `preset=${gongmun?.preset ?? "범용"}`)
    }
    const buf = await markdownToHwpx("# 제목\n\n본문", { gongmun: { preset: "official", docHead: { org: "기관\uFFFE", to: "수신\uD801" } } })
    assert.deepEqual(await xmlIllegal(buf), [])
    // 짝 맞는 대리 쌍(한자 확장·그림 글자)은 남는다
    assert.match(await section(await markdownToHwpx("𠀀 글")), /𠀀 글/)
  })

  it("G2 링크 대상 안 백슬래시 이스케이프는 글자로 되살린다 (범용·보고서)", async () => {
    const path = async (md: string, opts = {}) => /name="Path">([^<]*)</.exec(await section(await markdownToHwpx(md, opts)))?.[1]
    assert.equal(await path(String.raw`[위키](https://ko.wikipedia.org/wiki/A_\(B\))`), "https://ko.wikipedia.org/wiki/A_%28B%29")
    for (const opts of [{}, { gongmun: { preset: "report" } as never }]) {
      assert.equal(await path(String.raw`- [링크](https://a.kr/a\_b)`, opts), "https://a.kr/a_b")
    }
    // 괄호 한 겹은 이스케이프 없이도 대상 안에 든다
    assert.equal(await path("[위키](https://ko.wikipedia.org/wiki/A_(B))"), "https://ko.wikipedia.org/wiki/A_%28B%29")
  })

  describe("G3 기안문 견본(두문표 + 본문 글이 한 문단)", () => {
    it("제목은 두문표 제목 칸에, 기관명은 그대로, 표 밖 견본 글과 견본 제목·수신은 남지 않는다", async () => {
      const tpl = await gianTemplate()
      const warnings: string[] = []
      const buf = await markdownToHwpx("# 새 기안 제목\n\n□ 새 항목", { template: tpl, warnings })
      const md = ((await parse(Buffer.from(buf))) as { markdown: string }).markdown
      assert.doesNotMatch(md, /견본과-1234/, "견본 본문 첫 줄이 남음")
      assert.match(md, /견\s*본\s*시\s*청/, "기관명 칸이 새 제목으로 바뀜")
      assert.doesNotMatch(md, /견본 기안 제목/, "견본 제목 칸 글이 남음")
      assert.doesNotMatch(md, /견본과장/, "견본 수신 칸 글이 남음")
      assert.match(md, /제목\s*\|?\s*새 기안 제목/)
      assert.ok(warnings.some((w) => /수신 칸을 비웠습니다/.test(w)), JSON.stringify(warnings))
      const v = await validateHwpx(buf)
      assert.ok(v.ok, JSON.stringify(v.issues))
      assert.deepEqual(await xmlIllegal(buf), [])

      // 견본 훑기: 두문표로 알아보고, 제목 원형에서 표 밖 글을 비운다
      const scan = scanTemplate(await section(tpl), await entry(tpl, "Contents/header.xml"))
      assert.equal(scan.docHead, true)
      const title = scan.protos.get("title")!
      assert.doesNotMatch(paraPlain(parsePara(title, elementAt(title, 0)!)), /견본과-1234/, "제목 원형의 표 밖 글")
    })

    it("원고 머리의 '수신:'·'(경유):' 줄은 두문표 칸으로 간다", async () => {
      const warnings: string[] = []
      const buf = await markdownToHwpx("# 새 기안 제목\n\n수신: 행정지원과장\n\n(경유): 없음\n\n□ 새 항목", { template: await gianTemplate(), warnings })
      const md = ((await parse(Buffer.from(buf))) as { markdown: string }).markdown
      assert.match(md, /수신\s*\|?\s*행정지원과장/)
      assert.match(md, /\(경유\)\s*\|?\s*없음/)
      assert.ok(!warnings.some((w) => /수신 칸을 비웠습니다/.test(w)))
      assert.equal(md.match(/행정지원과장/g)?.length, 1, "수신 줄이 본문에도 남음")
    })
  })

  describe("G4 한 줄 입력의 제곱 시간", () => {
    it("닫히지 않은 <table> 줄 2만 개가 2초 안에 끝나고 글로 남는다", async () => {
      const md = Array.from({ length: 20000 }, () => "<table>").join("\n")
      assert.ok((await ms(() => markdownToHwpx(md))) < budget(2000))
      // 닫히는 표는 그대로 표: 앞의 닫히지 않은 줄은 글
      const sec = await section(await markdownToHwpx("<table>\n\n<table><tr><td>칸</td></tr></table>"))
      assert.equal(sec.match(/<hp:tbl /g)?.length, 1)
      assert.match(sec, /&lt;table&gt;/)
    })

    it("한 줄에 맨 URL 2만 개가 2초 안에 끝난다", async () => {
      assert.ok((await ms(() => markdownToHwpx("https://a.kr/x ".repeat(20000)))) < budget(2000))
    })

    it("닫히지 않은 '[a](' 4만 번·'[^' 4만 번·'![a](' 4만 번이 2초씩 안에 끝난다", async () => {
      for (const unit of ["[a](", "[^", "![a]("]) {
        const t = await ms(() => markdownToHwpx(unit.repeat(40000)))
        assert.ok(t < budget(2000), `${unit} ${t.toFixed(0)}ms`)
      }
    })

    it("isGfmUrl·gfmUrlEnd 판정은 종전 정의와 같다", () => {
      const oldEnd = (url: string) => {
        let n = url.length
        for (let c = url[n - 1]; `?!.,:*_~'")`.includes(c); c = url[n - 1]) {
          const head = url.slice(0, n)
          if (c === ")" && head.split("(").length >= head.split(")").length) break
          n--
        }
        return n
      }
      const oldIs = (url: string, text: string, end: number) => {
        const start = end - url.length
        const line = text.slice(text.lastIndexOf("\n", start - 1) + 1, start)
        if (/["']$/.test(line) || line.lastIndexOf("<") > line.lastIndexOf(">")) return false
        const rest = /[^[\]\n]*\]\(/y
        rest.lastIndex = end
        return !rest.test(text) && /^(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/|www\.)[A-Za-z0-9.\-\u0080-\uFFFF]+(?:[/?#:]|$)/.test(url.slice(0, oldEnd(url)))
      }
      const texts = [
        "https://a.kr/x 와 <출처: https://b.kr/y> 그리고 \"https://c.kr\" 끝",
        "[보기 https://a.kr/x](https://a.kr/x) 와 https://a.kr/(z)) 와 www.a.kr.",
        "줄 <a\nhttps://a.kr/1 > https://a.kr/2 <b https://a.kr/3\n'https://a.kr/4 https://a_b.kr/5 WWW.a.kr",
        "https://a.kr/))) https://a.kr/(x)?! [x https://a.kr/6] ( https://a.kr/7 ](",
      ]
      const url = /(?:(?<![A-Za-z])https?:\/\/|(?<![^\s(])www\.)[^\s<>\\[\]\x00]+/gi
      for (const text of texts) {
        const got: boolean[] = [], want: boolean[] = []
        for (const m of text.matchAll(url)) {
          got.push(isGfmUrl(m[0], text, m.index! + m[0].length))
          want.push(oldIs(m[0], text, m.index! + m[0].length))
          assert.equal(gfmUrlEnd(m[0]), oldEnd(m[0]), m[0])
        }
        assert.deepEqual(got, want, text)
      }
      // 같은 글을 뒤에서 앞으로 불러도 같다
      const text = texts[2]
      const ms2 = [...text.matchAll(url)].reverse()
      for (const m of ms2) assert.equal(isGfmUrl(m[0], text, m.index! + m[0].length), oldIs(m[0], text, m.index! + m[0].length))
    })

    it("MCP generate_document 는 1,000,000자를 넘는 원고를 받지 않는다", () => {
      let schema: Record<string, { safeParse(v: unknown): { success: boolean } }> | undefined
      registerGenerateTools({ tool(name: string, ...args: unknown[]) { if (name === "generate_document") schema = args[1] as never } } as never)
      assert.equal(schema!.markdown.safeParse("가".repeat(1_000_000)).success, true)
      assert.equal(schema!.markdown.safeParse("가".repeat(1_000_001)).success, false)
    })
  })

  it("G5 HTML 표 1,500겹 중첩이 스택을 넘기지 않고, 깊은 칸 글은 글로 남는다 (얕은 중첩은 그대로 표)", async () => {
    const deep = (n: number, inner: string) => "<table><tr><td>".repeat(n) + inner + "</td></tr></table>".repeat(n)
    const sec = await section(await markdownToHwpx(deep(1500, "가장안쪽")))
    assert.match(sec, /가장안쪽/)
    assert.equal(sec.match(/<hp:tbl /g)?.length, 16)
    assert.equal((await section(await markdownToHwpx(deep(3, "x")))).match(/<hp:tbl /g)?.length, 3)
  })

  it("G6 범용 모드 header 의 tabPrIDRef 는 모두 정의된 탭을 가리킨다", async () => {
    const header = await entry(await markdownToHwpx("본문\n\n- 목록"), "Contents/header.xml")
    const ids = new Set([...header.matchAll(/<hh:tabPr id="(\d+)"/g)].map((m) => m[1]))
    const refs = new Set([...header.matchAll(/tabPrIDRef="(\d+)"/g)].map((m) => m[1]))
    assert.ok(refs.size > 0)
    for (const r of refs) assert.ok(ids.has(r), `tabPrIDRef ${r}`)
    assert.match(header, /<hh:tabProperties itemCnt="1">/)
  })

  it("G7 공문 v5 경로는 인라인 코드·링크 안과 소수 앞 공백을 지우지 않는다 (밖 쉼표 앞 공백은 지운다)", async () => {
    const sec = await section(await markdownToHwpx("# 제목\n\n- 명령 `cp a .` 실행, 소수 .5 사용 , 끝 [a , b](https://a.kr/x)", { gongmun: { preset: "report" } }))
    assert.match(sec, /cp a \./)
    assert.match(sec, /소수 \.5/)
    assert.match(sec, /사용, 끝/)
    assert.match(sec, /a , b/)
  })

  it("G8 머리말·꼬리말의 [^1] 은 글자로 두고, 본문 각주만 개체가 된다", async () => {
    const sec = await section(await markdownToHwpx("본문[^1]\n\n[^1]: 각주 본문", { page: { header: "머리말 [^1]", footer: "꼬리말 [^1]" } }))
    for (const tag of ["header", "footer"]) {
      const part = new RegExp(`<hp:${tag}\\b[\\s\\S]*?</hp:${tag}>`).exec(sec)?.[0] ?? ""
      assert.doesNotMatch(part, /<hp:footNote/, tag)
      assert.match(part, /\[\^1\]/, tag)
    }
    assert.equal(sec.match(/<hp:footNote /g)?.length, 1)
    assert.match(sec, /<hp:footNote number="1"/)
  })

  it("G9a HTML 표 <caption> 글은 표 앞 문단으로 남는다 (칸 안 중첩 표 캡션 포함)", async () => {
    const sec = await section(await markdownToHwpx("<table><caption>표 1. 예산 &amp; 현황</caption><tr><td>a<table><caption>안쪽 제목</caption><tr><td>b</td></tr></table></td></tr></table>"))
    const at = sec.indexOf("표 1. 예산 &amp; 현황")
    assert.ok(at >= 0 && at < sec.indexOf("<hp:tbl "), "캡션이 표 앞에 없음")
    assert.match(sec, /안쪽 제목/)
    assert.equal(sec.match(/<hp:tbl /g)?.length, 2)
  })

  it("G9b 견본 모드는 링크 주소를 버리면 알린다", async () => {
    const warnings: string[] = []
    await markdownToHwpx("# 제목\n\n□ [안내](https://a.kr/notice) 참고", { template: await gianTemplate(), warnings })
    assert.ok(warnings.some((w) => /링크 1곳/.test(w)), JSON.stringify(warnings))
  })

  it("G10 코드 블록 안 '[^1]: …' 줄은 코드 글로 남고, 블록 밖 각주 정의는 그대로 걷는다", async () => {
    const sec = await section(await markdownToHwpx("본문[^2]\n\n```\n본문[^1]\n[^1]: 각주 정의 줄\n```\n\n[^2]: 진짜 각주"))
    assert.match(sec, /각주 정의 줄/)
    assert.equal(sec.match(/<hp:footNote /g)?.length, 1)
    assert.match(sec, /진짜 각주/)
  })

  it("G11 서식 프로필의 음수·거대 폭·높이는 칸 크기로 쓰지 않는다 (정상 값은 그대로)", async () => {
    const table = (w: string[], h: string) => JSON.stringify({ tables: [{ table_index: 0, rows: 2, cols: 2, col_widths_hwpunit: w, cells: [{ row: 0, col: 0, height_hwpunit: h }], used_border_fills: {} }] })
    const sizes = async (prof: string) => [...(await section(await markdownToHwpx("| a | b |\n| --- | --- |\n| 1 | 2 |", { profile: parseFormatProfileJson(prof) })))
      .matchAll(/<hp:cellSz width="(-?\d+)" height="(-?\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])])
    for (const [w, h] of await sizes(table(["-100000", "99999999999"], "-300"))) assert.ok(w > 0 && w < 1_000_000 && h > 0 && h < 1_000_000, `${w}×${h}`)
    const ok = await sizes(table(["12000", "30000"], "5000"))
    assert.deepEqual(ok.map(([w]) => w), [12000, 30000, 12000, 30000])
    assert.equal(ok[0][1], 5000)
  })

  it("G12 견본 모드 결과 content.hpf 에 견본 작성자·저장자·날짜·제목 메타가 남지 않는다", async () => {
    const zip = await JSZip.loadAsync(await gianTemplate())
    const hpf = await zip.file("Contents/content.hpf")!.async("text")
    const meta = `<opf:title>견본 문서 제목</opf:title><opf:meta name="creator" content="text">견본작성자</opf:meta>` +
      `<opf:meta name="lastsaveby" content="text">견본저장자</opf:meta><opf:meta name="CreatedDate" content="text">2013-03-08T02:03:05Z</opf:meta>`
    assert.match(hpf, /<opf:metadata>/)
    zip.file("Contents/content.hpf", hpf.replace(/<opf:title>[^<]*<\/opf:title>|<opf:title\/>/, "").replace("<opf:metadata>", `<opf:metadata>${meta}`))
    const tpl = await zip.generateAsync({ type: "uint8array" })
    for (const md of ["# 새 제목\n\n□ 새 항목", "□ 제목 없는 원고"]) {
      const out = await entry(await markdownToHwpx(md, { template: tpl }), "Contents/content.hpf")
      assert.doesNotMatch(out, /견본작성자|견본저장자|2013-03-08|견본 문서 제목/, md)
    }
  })
})
