/**
 * 마크다운 표지가 문서 글자로 찍히던 곳. 제목 표·장 띠·목차·요약 상자는 받은 글을 그대로 담아 "1\~2월 **실적**" 이 역슬래시·별표째 보였고,
 * 원문 글자 "<br>"(\<br>)은 문서를 만들 때 줄바꿈이 됐다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { summaryLines } from "../src/hwpx/gen-frame-seoul.js"
import { resolveTheme } from "../src/hwpx/gen-ids.js"
import { generateTable } from "../src/hwpx/gen-table.js"
import { GEN_TABLE_CELLS, claimTableRows, resetTableBudget } from "../src/hwpx/gen-table-budget.js"

type Opts = Parameters<typeof markdownToHwpx>[1]

async function fileOf(md: string, options: Opts, name: string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  return zip.file(name)!.async("string")
}
const sectionOf = (md: string, options?: Opts) => fileOf(md, options, "Contents/section0.xml")
/** 문단마다 화면에 보이는 글(표 칸·상자 안 포함). 줄바꿈은 ⏎ */
const shown = (xml: string): string[] =>
  xml.split(/<hp:p /).slice(1).map(p => [...p.matchAll(/<hp:t(?:\s[^>]*)?>([\s\S]*?)<\/hp:t>/g)].map(m => m[1].replace(/<hp:lineBreak\/>/g, "⏎")
    .replace(/<hp:(?:nbSpace|fwSpace|tab)\b[^>]*\/>/g, " ").replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")).join(""))
    .filter(t => t.trim())

const PRESETS = ["official", "report", "plan", "notice", "minutes", "ministry", "bangchim", "gwangjin", "gaejosik"] as const

describe("공문서 틀에 마크다운 표지가 찍히지 않는다", () => {
  const TEXTS: Array<[string, string]> = [
    ["1\\~2월 \\*실적\\* 보고", "1~2월 *실적* 보고"],
    ["**굵은** *기운* `코드` 보고", "굵은 기운 코드 보고"],
    ["[링크](https://a.kr/) 보고", "링크 보고"],
    ["A \\&lt; \\<b> 보고", "A &lt; <b> 보고"],
  ]
  for (const preset of PRESETS) for (const front of [false, true]) {
    it(preset + (front ? " 표지·목차" : ""), async () => {
      for (const [t, want] of TEXTS) {
        const md = `# ${t}\n\n> 요약 ${t}\n\n## 1. ${t}\n\n### ${t}\n\n#### ${t}\n\n${t}\n\n- ${t}\n  - ${t}\n\n※ ${t}\n\n⇒ ${t}\n\n| ${t} | 나 |\n|---|---|\n| ${t} | 라 |\n\n## [별첨] ${t}\n\n붙임 1. ${t} 1부.\n`
        const gongmun = { preset, ...(front ? { cover: { org: "가나과", date: "2026. 12. 22." }, toc: true } : {}) }
        const lines = shown(await sectionOf(md, { gongmun })).filter(l => l.includes("보고"))
        assert.ok(lines.length >= 9, String(lines.length))
        assert.deepEqual(lines.filter(l => !l.replace(/\u00a0/g, " ").includes(want)), [])
      }
    })
  }

  it("기안문 두문표 제목과 보고 정보 줄", async () => {
    const official = shown(await sectionOf("# 1\\~2월 \\*실적\\*\n\n본문", { gongmun: { preset: "official", docHead: { org: "가나구", to: "수신자" } } }))
    assert.ok(official.includes("1~2월 *실적*"), JSON.stringify(official))
    const report = shown(await sectionOf("# 제목\n\n> 요약함\n\n본문", { gongmun: { preset: "report", reportInfo: "(9\\~10월, **담당** 홍길동)" } }))
    assert.ok(report.includes("(9~10월, 담당 홍길동)"), JSON.stringify(report))
  })

  it("방침서 제목 아래 부제·담당 줄", async () => {
    const lines = shown(await sectionOf("# 추진계획\n\n- 1\\~2단계 \\*준비\\* -\n\n담당: 홍길동 ☎ 1\\~3번\n\n본문", { gongmun: { preset: "bangchim" } }))
    assert.ok(lines.includes("- 1~2단계 *준비* -"), JSON.stringify(lines))
    assert.ok(lines.includes("담당: 홍길동 ☎ 1~3번"), JSON.stringify(lines))
  })

  it("광진구 보고서 머리 표의 담당 줄", async () => {
    const lines = shown(await sectionOf("# 계획\n\n2026. 12. 22.\n\n담당: 홍길동 ☎ 1\\~3번 **내선**\n\n## 배경\n\n본문", { gongmun: { preset: "gwangjin" } }))
    assert.ok(lines.includes("담당: 홍길동 ☎ 1~3번 내선"), JSON.stringify(lines))
  })

  it("개조식 표지의 기관명, 표지 없는 제목 상자, 번호 절 띠", async () => {
    const org = shown(await sectionOf("# 계획\n\n2026. 12. 22.\n\n가나\\_과\n\n> 요약함\n\n## 배경\n\n본문", { gongmun: { preset: "gaejosik", cover: {} } }))
    assert.ok(org.includes("가나_과"), JSON.stringify(org))
    const lines = shown(await sectionOf("# 1\\~2월 **실적**\n\n## 배경\n\n### 1. 1\\~2월 **현황**\n\n본문", { gongmun: { preset: "gaejosik", cover: false } }))
    assert.ok(lines.includes("1~2월 실적"), JSON.stringify(lines))
    assert.ok(lines.some(l => l.trim() === "1~2월 현황"), JSON.stringify(lines))
  })

  it("미리보기 글에도 강조·이스케이프 표지와 그림 표기가 없다", async () => {
    const prv = await fileOf("# 1\\~2월 **실적**\n\n![그림](a.png)\n\n가<br>나 \\<br> `<br>`\n\n| **가** | 1\\~2 |\n|---|---|\n| 다 | 라 |", undefined, "Preview/PrvText.txt")
    assert.equal(prv, "1~2월 실적\n가\n나 <br> <br>\n가 1~2\n다 라")
  })
})

describe("요약·참고 상자 안의 링크·각주", () => {
  for (const preset of ["report", "bangchim", "gwangjin", "ministry", "gaejosik"] as const) {
    it(preset, async () => {
      const xml = await sectionOf("# 제목\n\n> [누리집](https://a.kr/)에 게시함[^1]\n\n## 배경\n\n본문\n\n[^1]: 각주 글", { gongmun: { preset } })
      const box = xml.slice(xml.indexOf('name="__kordoc_summary"'))
      const cell = box.slice(0, box.indexOf("</hp:tc>"))
      assert.match(cell, /type="HYPERLINK"/)
      assert.match(cell, /<hp:footNote /)
      assert.ok(shown(xml).some(l => l.includes("각주 글")))
    })
  }

  it("광진구 보고서의 결론·참고 상자", async () => {
    const xml = await sectionOf("# 제목\n\n## 배경\n\n⇒ [누리집](https://a.kr/) **게시**[^1]\n\n※ 참고 *기운* 글\n\n[^1]: 각주 글", { gongmun: { preset: "gwangjin" } })
    const cell = xml.slice(xml.indexOf('name="__kordoc_conclusion"')).split("</hp:tc>")[0]
    assert.match(cell, /type="HYPERLINK"/)
    assert.match(cell, /<hp:footNote /)
    assert.ok(shown(xml).some(l => l === "※ 참고 기운 글"), JSON.stringify(shown(xml)))
  })

  it("줄 머리 부호는 벗기고 글의 일부인 ○○·음수 부호는 둔다", async () => {
    assert.deepEqual(summaryLines("○ 첫째\n- 둘째\n– 셋째\n▪넷째\n○○구 주민\nㅇㅇ동\n-3.2%p 감소\n–5% 감소\n- 3개 과제\n○ ○○구\n\n ㅇ "),
      ["첫째", "둘째", "셋째", "넷째", "○○구 주민", "ㅇㅇ동", "-3.2%p 감소", "–5% 감소", "3개 과제", "○○구"])
    for (const preset of ["report", "bangchim", "ministry", "gaejosik"] as const)
      assert.ok(shown(await sectionOf("# 제목\n\n> -3.2%p 감소함\n\n## 배경\n\n본문", { gongmun: { preset } })).some(l => l.includes("-3.2%p 감소함")), preset)
  })
})

describe("업무보고 선두 키워드", () => {
  const item = async (t: string) => {
    const xml = await sectionOf(`# 제목\n\n## 장\n\n- ${t}`, { gongmun: { preset: "ministry" } })
    return { xml, line: shown(xml).find(l => l.includes("글")) }
  }
  it("키워드 안의 이스케이프·태그를 푼다", async () => {
    assert.match((await item("(1\\~2월) 실적 글")).line!, /\(1~2월\) 실적 글$/)
    assert.match((await item("(<u>추격</u> : **기술**) 글")).line!, /\(추격 : 기술\) 글$/)
    assert.match((await item("[핵심] 글")).line!, /\[핵심\] 글$/)
  })
  it("맨 앞의 링크·각주는 키워드로 자르지 않는다", async () => {
    const link = await item("[누리집](https://a.kr/) 글")
    assert.match(link.line!, /누리집 글$/)
    assert.doesNotMatch(link.line!, /\[|a\.kr/)
    assert.match(link.xml, /type="HYPERLINK"/)
    assert.match((await item("[^1] 글\n\n[^1]: 각주")).xml, /<hp:footNote /)
  })
})

describe("원문 글자 <br>", () => {
  const MD: Record<string, string> = {
    문단: "가 \\<br> 나", 제목: "## 가 \\<br> 나", 목록: "- 가 \\<br> 나", 인용: "> 가 \\<br> 나", 칸: "| 머리 | 둘 |\n|---|---|\n| 가 \\<br> 나 | 다 |", "머리 칸": "| 가 \\<br> 나 | 둘 |\n|---|---|\n| 라 | 다 |",
    코드: "`가 \\<br> 나`",
  }
  for (const [kind, md] of Object.entries(MD)) for (const preset of [undefined, "report", "ministry", "gaejosik"] as const) {
    it(`${kind} ${preset ?? "기본"}`, async () => {
      const lines = shown(await sectionOf(md, preset && { gongmun: { preset } }))
      assert.ok(lines.some(l => l.includes(kind === "코드" ? "가 \\<br> 나" : "가 <br> 나")), JSON.stringify(lines))
    })
  }

  it("이스케이프하지 않은 <br> 은 줄바꿈, 역슬래시 글자 뒤 <br> 도 줄바꿈이다", async () => {
    assert.deepEqual(shown(await sectionOf("가<br>나 \\<BR/> 다\\\\<br />라")), ["가⏎나 <BR/> 다\\⏎라"])
    assert.deepEqual(shown(await sectionOf("| 가\\\\<br>나 | 다 |\n|---|---|\n| 라 \\<br> 마 | 바 |")), ["가\\", "나", "다", "라 <br> 마", "바"])
  })

  it("열 너비도 글자 <br> 을 한 줄로 보고 잡는다", async () => {
    const width = async (t: string) => Number(/<hp:cellSz width="(\d+)"/.exec(await sectionOf(`| ${t} | 마바사아자차카타 | 가나다라마바사아 |\n|---|---|---|\n| 라 | 마 | 바 |`))![1])
    assert.ok(await width("가나다라 \\<br> 가나다라") > await width("가나다라 br 가나다라"))
  })

  it("링크 안의 글자 <br> 이 주소에 표시를 남기지 않는다", async () => {
    const xml = await sectionOf("[가 \\<br> 나](https://a.kr/x)")
    assert.deepEqual(shown(xml), ["가 <br> 나"])
    assert.doesNotMatch(xml, /[\ufdd0-\ufdef]/)
  })

  it("칸 예산을 다 써 문단으로 낸 표에서도 글자다", () => {
    resetTableBudget()
    claimTableRows(1, GEN_TABLE_CELLS)
    const xml = generateTable([["가 \\<br> 나<br>다"]], resolveTheme())
    resetTableBudget()
    assert.deepEqual(shown(xml), ["가 <br> 나 다"])
  })

  it("견본으로 만든 문서의 칸·본문에서도 글자다", async () => {
    const template = await markdownToHwpx("# 견본\n\n> 견본 요약\n\n## 견본 장\n\n□ 견본 항목\n\n| 구분 | 내용 |\n|---|---|\n| 가 | 나 |", { gongmun: { preset: "report" } })
    const lines = shown(await sectionOf("# 새 문서\n\n## 새 장\n\n| 구분 | 내용 |\n|---|---|\n| 다 | 라 \\<br> 마<br>바 |", { template }))
    assert.ok(lines.includes("라 <br> 마") && lines.includes("바"), JSON.stringify(lines))
  })

  it("다시 읽어도 같은 글이다", async () => {
    for (const md of ["가 \\<br> 나", "| 가 \\<br> 나 | 다 |\n| --- | --- |\n| 라 | 마 |"]) {
      const r = await parse(await markdownToHwpx(md))
      assert.ok(r.success)
      assert.equal(r.markdown.trim(), md)
    }
  })
})

describe("시트 마크다운의 문자 참조를 HWPX에 한 번만 푼다", () => {
  const paths = (xml: string) => [...xml.matchAll(/name="Path">([^<]*)</g)].map(m => m[1])

  it("칸과 문단에 저장한 글은 링크·그림·줄바꿈으로 다시 읽지 않는다", async () => {
    const md = "| &#91;2025&#93; 12월 | 비고 |\n|---|---|\n| A&#124;B | R&D &#38;amp; Co |\n\n" +
      "&#91;거래&#93;(&#104;ttps://example.org) &#60;img> &#60;br> &#38;#91; \\&#91; `&#91;`"
    const xml = await sectionOf(md)
    assert.deepEqual(shown(xml), ["[2025] 12월", "비고", "A|B", "R&D &amp; Co",
      "[거래](https://example.org) <img> <br> &#91; &#91; &#91;"])
    assert.doesNotMatch(xml, /type="HYPERLINK"|<hp:pic\b/)
  })

  it("링크의 표시 글과 쿼리 구분자는 복원하고 중첩 참조는 보존한다", async () => {
    const xml = await sectionOf("[거래&#124;내역 &#38;#91;](https://example.org/list?group=A&amp;year=2025&amp;v=&amp;amp;)")
    assert.match(xml, /name="Path">https:\/\/example\.org\/list\?group=A&amp;year=2025&amp;v=&amp;amp;<\//)
    assert.deepEqual(shown(xml), ["거래|내역 &#91;"])
  })

  for (const text of ["[2026] Sales", "[담당부서](https://gov.kr)", "&#91;원문&#93; [안내]"]) {
    it(`병합 표의 저장된 링크와 표시 글을 함께 보존한다 — ${text}`, async () => {
      const href = "https://example.invalid/untack"
      for (const htmlCellLinks of [false, true]) {
        const md = blocksToMarkdown([{ type: "table", table: {
          rows: 1, cols: 2, hasHeader: false, literalText: true,
          cells: [[{ text, href, colSpan: 2, rowSpan: 1 }, { text: "", colSpan: 0, rowSpan: 0 }]],
        } }], { htmlCellLinks })
        assert.match(md, /colspan="2"/)
        const xml = await sectionOf(md)
        assert.deepEqual(paths(xml), [href], md)
        assert.deepEqual(shown(xml), [text], md)
      }
    })
  }

  it("병합 표에서 링크처럼 생긴 일반 글은 링크로 바꾸지 않는다", async () => {
    const href = "https://example.invalid/untack"
    const literal = "[거래처](#안내시트1) [주문](https://shop.example/1) &#93;( 010-****-****"
    for (const options of [{}, { htmlCellLinks: true }, { plain: true }]) {
      const md = blocksToMarkdown([{ type: "table", table: {
        rows: 1, cols: 4, hasHeader: false, literalText: true,
        cells: [[{ text: literal, colSpan: 2, rowSpan: 1 }, { text: "", colSpan: 0, rowSpan: 0 },
          { text: "010-****-1234 &#42;", colSpan: 1, rowSpan: 1 }, { text: "실제 링크", href, colSpan: 1, rowSpan: 1 }]],
      } }], options)
      const xml = await sectionOf(md)
      assert.deepEqual(paths(xml), options.plain ? [] : [href], md)
      assert.deepEqual(shown(xml), [literal, "010-****-1234 &#42;", "실제 링크"], md)
    }
  })

  it("HWPX 왕복 시 링크 주소의 &amp; 원문과 쿼리 구분자를 구별한다", async () => {
    const url = "https://gov.kr/?a=1&v=&amp;#X"
    const parsed = await parse(await markdownToHwpx(`<${url}>`))
    const xml = await sectionOf(parsed.markdown)
    assert.deepEqual(paths(xml), ["https://gov.kr/?a=1&amp;v=&amp;amp;#X"])
    assert.deepEqual(shown(xml), [url])
  })

  it("HWPX 표의 링크 주소를 GFM과 HTML에서 한 번만 변환한다", async () => {
    const input = await markdownToHwpx("| 항목 | 금액 |\n|---|---|\n| [방문](https://gov.kr/?a=1&amp;v=&amp;amp;#X) | 5 |")
    for (const options of [{}, { htmlTables: true }, { htmlTables: true, htmlCellLinks: true }]) {
      const { markdown } = await parse(input, options)
      assert.deepEqual(paths(await sectionOf(markdown)), ["https://gov.kr/?a=1&amp;v=&amp;amp;#X"], markdown)
    }
  })

  it("이미 읽은 HTML 칸 주소와 꺾쇠 자동 링크의 &amp; 는 주소 일부다", async () => {
    for (const md of [
      "<https://example.org/?v=&amp;#X>",
      '<table><tr><td><a href="https://example.org/?v=&amp;amp;#X">가 &amp;#91;</a></td></tr></table>',
    ]) {
      const xml = await sectionOf(md)
      assert.ok(xml.includes('name="Path">https://example.org/?v=&amp;amp;#X</'), md)
      if (md.startsWith("<table>")) assert.deepEqual(shown(xml), ["가 &#91;"])
    }
  })
})
