/**
 * 마크다운의 문자 참조("&amp;"·"&nbsp;"·"&#8364;")를 생성기(markdownToHwpx)가 글자로 푸는가 (#481). 종전엔 참조가 글자 그대로 찍혔다.
 * 푸는 범위는 renderHtml 과 같고, 역슬래시로 가린 글자와 코드 안은 그대로다. 푼 글자는 강조·줄바꿈·링크·표 표지로 읽지 않는다
 */
import { describe, it, test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, renderHtml } from "../src/index.js"
import { budget } from "./time-budget.js"

const NBSP = "\u00a0"
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
const xmlPlain = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")

async function section(md: string, options?: Parameters<typeof markdownToHwpx>[1]): Promise<string> {
  const xml = await (await JSZip.loadAsync(await markdownToHwpx(md, options))).file("Contents/section0.xml")!.async("string")
  assert.ok(!xml.includes("\uFDD5"), "내부 표시가 문서에 남았다")
  return xml
}
/** 하이퍼링크 필드의 주소. Path 와 Command 가 같은 주소인지도 본다 */
const linksOf = (xml: string): string[] => [...xml.matchAll(/name="Command">([^<]*);1;0;0<[\s\S]*?name="Path">([^<]*)</g)].map(m => {
  assert.equal(m[1], m[2].replace(/:/g, "\\:"))
  return xmlPlain(m[2])
})
/** 글이 든 문단마다 찍히는 글 (줄바꿈 개체는 \n, 묶음 빈칸은 U+00A0) */
const textsOf = (xml: string): string[] => xml.split("</hp:p>")
  .map(p => xmlPlain([...p.matchAll(/<hp:t(?: [^>]*)?>([\s\S]*?)<\/hp:t>/g)].map(m => m[1]).join("").replace(/<hp:lineBreak\/>/g, "\n").replace(/<hp:nbSpace\/>/g, NBSP).replace(/<[^>]+>/g, "")))
  .filter(Boolean)
const shown = async (md: string, options?: Parameters<typeof markdownToHwpx>[1]): Promise<string[]> => textsOf(await section(md, options))
const htmlTable = (cell: string): string => `<table><tr><td>${cell}</td><td>값</td></tr></table>`

describe("문자 참조를 글자로 푼다", () => {
  const SRC = "R&amp;D 예산 &lt;별표&nbsp;1&gt; &copy; &#8364; &#x20AC;", WANT = `R&D 예산 <별표${NBSP}1> © € €`
  for (const [where, md] of Object.entries({
    제목: `# ${SRC}`, "밑줄 제목": `${SRC}\n===`, 문단: SRC, 굵게: `**${SRC}**`, 목록: `- ${SRC}`, 인용: `> ${SRC}`, "링크 글": `[${SRC}](https://a.kr/)`,
    "마크다운 표": `| ${SRC} | 값 |\n|---|---|\n| 1 | 2 |`, "HTML 표": htmlTable(SRC), "HTML 표 제목": `<table><caption>${SRC}</caption><tr><td>1</td></tr></table>`,
  })) it(where, async () => { assert.equal((await shown(md))[0].replace(/^- /, ""), WANT) })

  it("공문서 모드의 제목·항목과 미리보기 글", async () => {
    const md = `# ${SRC}\n\n## ${SRC}\n\n- ${SRC}\n\n${htmlTable(SRC)}`
    assert.equal((await shown(md, { gongmun: { preset: "report" } })).filter(t => t.includes(WANT)).length, 4)
    const prv = await (await JSZip.loadAsync(await markdownToHwpx(md))).file("Preview/PrvText.txt")!.async("string")
    assert.deepEqual(prv.split("\n"), [WANT, WANT, WANT, WANT + " 값"])
  })

  it("각주와 링크 주소", async () => {
    const xml = await section("본문[^1] [글](https://a.kr/?a=1&amp;b=2) [위험](javascript&#58;x)\n\n[^1]: 각주 R&amp;D")
    assert.ok(textsOf(xml).some(t => t.includes("각주 R&D")))
    assert.deepEqual(linksOf(xml), ["https://a.kr/?a=1&b=2"])
    assert.deepEqual(linksOf(await section("[가](https&#58;//a.kr/) [나](mailto&#58;a@b.kr) [다](jav&#97;script:x) [라](data&#58;x)")), ["https://a.kr/", "mailto:a@b.kr"])
  })
})

describe("그대로 두는 글", () => {
  for (const [md, want] of [
    ["\\&amp; \\&nbsp; \\&#42;", "&amp; &nbsp; &#42;"],
    ["`&amp; &lt;br&gt;` 표기", "&amp; &lt;br&gt; 표기"],
    ["`[x](https://a.kr/) &amp;` 표기", "[x](https://a.kr/) &amp; 표기"],
    ["R&D; &copyfoo; &; &가; AT&T", "R&D; &copyfoo; &; &가; AT&T"],
    ["&amp;lt; &amp;amp; &amp;nbsp;", "&lt; &amp; &nbsp;"],
    ["가&#10;나", "가 나"],
  ]) it(md, async () => {
    assert.deepEqual(await shown(md), [want])
    assert.equal((await shown(`| ${md} | 값 |\n|---|---|\n| 1 | 2 |`))[0], want)
  })

  it("코드 속 각주 표시와 링크 글 속 코드", async () => {
    const xml = await section("`앞 &amp; [^1]` [`&amp;` &amp;](https://a.kr/)\n\n[^1]: 각주")
    assert.deepEqual([textsOf(xml), linksOf(xml)], [["앞 &amp; [^1] &amp; &"], ["https://a.kr/"]])
  })

  it("코드 블록", async () => { assert.deepEqual(await shown("```\n&amp;\n```"), ["&amp;"]) })

  it("HTML 표 칸은 한 번만 푼다: 링크·첨자가 든 칸도 같다", async () => {
    assert.equal((await shown(htmlTable("&amp;lt; &amp;nbsp; R&D; \\&amp;")))[0], "&lt; &nbsp; R&D; \\&")
    assert.equal((await shown(htmlTable("m<sup>2</sup> &amp;lt; &nbsp;끝")))[0], `m2 &lt; ${NBSP}끝`)
    assert.equal((await shown("<table><caption>&lt;표 1&gt; &amp;lt; &lt;br&gt;</caption><tr><td>1</td></tr></table>"))[0], "<표 1> &lt; <br>")
  })
})

describe("푼 글자는 표지가 아니라 글자다", () => {
  for (const [md, want] of [
    ["&#42;글&#42; &#42;&#42;글&#42;&#42; &#95;글&#95; &#96;글&#96; &#126;&#126;글&#126;&#126;", "*글* **글** _글_ `글` ~~글~~"],
    ["가&lt;br&gt;나 &lt;br>다 <br&gt;라 <&#98;r>마", "가<br>나 <br>다 <br>라 <br>마"],
    ["가<br>나 \\<br>다", "가\n나 <br>다"],
    ["&lt;u&gt;글&lt;/u&gt; &#60;sup>2&#60;/sup>", "<u>글</u> <sup>2</sup>"],
    ["&#91;글](주소) [글&#93;(주소) &#33;&#91;글&#93;(a.png)", "[글](주소) [글](주소) ![글](a.png)"],
    ["&#92;*글\\*", "\\*글*"],
    ["&#35; 제목", "# 제목"], ["&#45; 목록", "- 목록"], ["1&#46; 목록", "1. 목록"], ["&gt; 인용", "> 인용"], ["&#124; 가 &#124; 나 &#124;", "| 가 | 나 |"], ["&#45;--", "---"], ["가<br\\>나", "가<br>나"],
  ]) it(md, async () => {
    const xml = await section(md)
    assert.deepEqual(textsOf(xml), [want])
    assert.doesNotMatch(xml, /charPrIDRef="[1-9]|HYPERLINK|<hp:tbl/)
  })

  it("HTML 표 제목", async () => {
    const xml = await section("<table><caption>&lt;표 1&gt; &#42;글&#42; &lt;BR&gt;<br&gt; &lt;sup&gt;2&lt;/sup&gt; &lt;https://a.kr&gt;<br>끝</caption><tr><td>1</td></tr></table>")
    assert.equal(textsOf(xml)[0], "<표 1> *글* <BR><br> <sup>2</sup> <https://a.kr> 끝")
    assert.doesNotMatch(xml, /charPrIDRef="2"|HYPERLINK/)
  })

  it("개조식 차례와 장 제목: 참조로 쓴 번호·말머리는 남고 원고의 번호는 벗긴다", async () => {
    const got = await shown("## &#45; 안건\n\n## 1&#46; 계획\n\n## **2. 제목** &amp; \\&lt;\n\n본문", { gongmun: { preset: "gaejosik" } })
    for (const want of ["- 안건", "1. 계획", "제목 & &lt;"]) assert.deepEqual(got.filter(t => t.endsWith(want)).map(t => t.replace(/^[Ⅰ-Ⅻ]\. /, "").trim()), [want, want])
  })

  it("표 칸", async () => {
    assert.deepEqual(await shown("| 가&#124;나 | 다&lt;br&gt;라<br>마 |\n|---|---|\n| &#42;1&#42; | &#45;-- |"), ["가|나", "다<br>라", "마", "*1*", "---"])
    assert.deepEqual(await shown(htmlTable("&#42;글&#42; 다&lt;br&gt;라<br>마&#60;/td>")), ["*글* 다<br>라", "마</td>", "값"])
  })
})

describe("HTML 표 칸의 링크와 그림은 참조를 풀기 전에 가른다", () => {
  const nested = (cell: string): string => htmlTable(htmlTable(cell).replace("값", "안"))
  for (const [cell, text, links] of [
    ["&#91;글](https://a.kr)", "[글](https://a.kr)", []], ["[글&#93;(https://a.kr)", "[글](https://a.kr)", []], ["[글]&#40;https://a.kr)", "[글](https://a.kr)", []],
    ["!&#91;그림](a.png)", "![그림](a.png)", []], ["![그림]&#40;a.png)", "![그림](a.png)", []],
    ["[a&#x5d;b &amp;lt;](https://a.kr/)", "a]b &lt;", ["https://a.kr/"]], ["[&#91;붙임&#93;](https://a.kr/) &amp;#91;", "[붙임] &#91;", ["https://a.kr/"]], ["[&amp;#91;붙임&amp;#93;](https://a.kr/)", "[붙임]", ["https://a.kr/"]],
    ["[글](https://a.kr/a&#41;b) &nbsp;끝", `글 ${NBSP}끝`, ["https://a.kr/a%29b"]], ["[글](https://a.kr/a&#93;b?x&amp;y&amp;amp;z)", "글", ["https://a.kr/a]b?x&y&amp;z"]],
    ["[글](https://a.kr/x_(1)?a=1&amp;b=2)", "[글](https://a.kr/x_(1)?a=1&b=2)", []], ["\\&amp;lt; m<sup>2</sup>", "\\&lt; m2", []],
  ] as Array<[string, string, string[]]>) it(cell, async () => {
    for (const md of [htmlTable(cell), nested(cell)]) {
      const xml = await section(md, { images: { "a.png": PNG } })
      assert.ok(textsOf(xml).includes(text), JSON.stringify(textsOf(xml)))
      assert.deepEqual(linksOf(xml), links)
      assert.doesNotMatch(xml, /<hp:pic/)
    }
  })
  it("진짜 그림은 그림이다", async () => { assert.match(await section(htmlTable("![그림](a.png) &#40;"), { images: { "a.png": PNG } }), /<hp:pic/) })
})

describe("맨 주소와 자동 링크의 문자 참조", () => {
  // renderHtml 처럼 주소 안의 참조는 주소 글자 그대로다. kordoc 이 원문 주소를 이스케이프 없이 내므로 왕복에서도 바뀌지 않는다
  for (const md of ["&lt;https://a.kr&gt;에서", "https://a.kr&nbsp;참고", "https://a.kr&nbsp;", "(https://a.kr/a_b_c)&nbsp;참고", "https://a.kr/?a=1&amp;b_c_d=2 끝", "https://a.kr/x&nbsp;", "https://a.kr/?a=&copy;", "**https://a.kr/x&amp;**", "<https://a.kr/?x=1&amp;y=2>"])
    it(md, async () => {
      const html = renderHtml(md), xml = await section(md)
      assert.deepEqual(textsOf(xml), [xmlPlain(html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>")).replace(/<[^>]+>/g, "")).replace(/^\n+|\n+$/g, "")])
      if (md[0] === "<") assert.deepEqual(linksOf(xml), [md.slice(1, -1)])
    })
  it("www. 주소는 renderHtml 과 달리 끝까지 그대로 둔다: 파서가 이스케이프 없이 내는 원문을 지킨다", async () => {
    for (const md of ["www.a.kr/?a=1&amp;b=2", "www.a.kr/x&nbsp;뒤", "www.a.kr/x&hl;"]) assert.deepEqual(await shown(md), [md])
  })
})

describe("견본으로 새로 쓰기", () => {
  it("문단·마크다운 칸·HTML 칸", async () => {
    const template = new Uint8Array(await markdownToHwpx("# 견본 제목\n\n본문 문단입니다.\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |"))
    const label = "<table><tr><td>[a&amp;#91;0&amp;#93;](https://a.kr/) &amp;#91; &amp;lt; &nbsp;끝 &#42;글&#42; C:\\&amp;lt; https://a.kr/?a=1&amp;b=2</td><td>&#91;글](https://a.kr/)</td></tr></table>"
    const got = await shown(`# 제목 R&amp;D\n\n문단 &copy; \\&copy;\n\n| 칸 &lt;br&gt; | \\&lt; |\n|---|---|\n| 1 | 2 |\n\n${label}`, { template })
    for (const want of ["제목 R&D", "문단 © &copy;", "칸 <br>", "&lt;", `a[0] &#91; &lt; ${NBSP}끝 *글* C:\\&lt; https://a.kr/?a=1&b=2`, "[글](https://a.kr/)"]) assert.ok(got.includes(want), `${want}: ${JSON.stringify(got)}`)
  })
  it("견본에 데이터 표가 없을 때의 칸", async () => {
    const template = new Uint8Array(await markdownToHwpx("본문"))
    assert.deepEqual(await shown("| &#42;글&#42; | &lt;br&gt; 끝 |\n|---|---|\n| \\*글\\* | \\&amp; |", { template }), ["*글*", "<br> 끝", "*글*", "&amp;"])
    assert.deepEqual(await shown(htmlTable("`R&amp;D` `&amp;lt; C:\\&amp;` \\`&amp;\\` `코드`"), { template }), ["R&D &lt; C:\\& `&` 코드", "값"])
  })
  it("참조도 표지도 없는 글은 어디에 넣어도 그대로다", async () => {
    const plain = ["1.5 (안)", "2026. 12. 27.", "-3.2% +5 1,234원", "02-1234-5678", "a.b_c+d@korea.kr", "https://a.kr/a_b.html?c=1&d=(2)#e-f", "C++ {가} a=b !가! A&B; 1:2/3 ^ x"]
    const same = async (md: string, options?: { template: Uint8Array }) => // 견본 모드는 날짜의 빈칸을 묶음 빈칸으로 다듬는다
      assert.deepEqual((await shown(md, options)).map(t => t.replaceAll(NBSP, " ")), plain)
    const [bare, table] = await Promise.all(["본문", "본문\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |"].map(async md => new Uint8Array(await markdownToHwpx(md))))
    for (const options of [undefined, { template: bare }, { template: table }]) {
      await same(plain.join("\n\n"), options)
      await same(`| ${plain.join(" | ")} |\n|${"---|".repeat(plain.length)}`, options)
      await same(`<table><tr>${plain.map(t => `<td>${t.replace(/&/g, "&amp;")}</td>`).join("")}</tr></table>`, options)
    }
  })
})

describe("왕복: kordoc 이 쓴 마크다운의 원문 글자는 바뀌지 않는다", () => {
  const RAW = "&amp; &lt;br&gt; &nbsp; &#42;글&#42; &#91;글&#93; https://a.kr/?a=1&amp;b=2 R&D; <br>"
  const LINK = "[a&#91;0&#93; \\&lt;](https://a.kr/)"
  const back = async (md: string) => {
    const r = await parse(Buffer.from(await markdownToHwpx(md)), { layoutTables: "keep" })
    assert.ok(r.success)
    return r.markdown
  }
  // 역슬래시는 주소를 끊으므로 주소 안은 그대로 둔다
  const md = RAW.replace(/https:\S+|&(?=#?\w+;)(?!D;)|<(?=br)/g, m => m.length > 1 ? m : "\\" + m)
  it("문단·마크다운 표·링크 글", async () => {
    const first = await back(`${md}\n\n${LINK}\n\n| ${md} | ${LINK} |\n| --- | --- |\n| 1 | 2 |`)
    for (const part of [md, LINK]) assert.equal(first.split(part).length, 3, first)
    assert.equal(await back(first), first)
  })
  it("병합 표의 칸과 링크 글의 대괄호(&amp;#91;)", async () => {
    const cell = RAW.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), link = "[a&amp;#91;0&amp;#93; &amp;lt;](https://a.kr/?a=1&amp;b=2)"
    const first = await back(`<table>\n<tr><td colspan="2">${cell}</td></tr>\n<tr><td>${link}</td><td>${link} ${cell}</td></tr>\n</table>`)
    assert.equal(first.split(cell).length, 3, first)
    assert.equal(first.split(link).length, 3, first)
    assert.equal(await back(first), first)
  })
})

test("문자 참조 10만 개도 한 번 훑는다", async () => {
  const t = performance.now()
  const refs = "&amp;".repeat(50_000) + "&#91;".repeat(50_000)
  assert.equal((await shown(refs))[0].length, 100_000)
  await shown(htmlTable(refs + "&amp;#91;".repeat(50_000)))
  assert.ok(performance.now() - t < budget(8_000), `${performance.now() - t}ms`)
})

test("인라인 코드 안의 그림·취소선·밑줄·첨자 표지는 글자 그대로 둔다", async () => {
  const md = "예시 `![alt](pic.png)` `~~삭제~~` `<u>밑줄</u>` `x<sup>2</sup>` ~~본문~~"
  assert.deepEqual(await shown(md), ["예시 ![alt](pic.png) ~~삭제~~ <u>밑줄</u> x<sup>2</sup> 본문"])
  assert.deepEqual(await shown("예시 `` `~~글~~` `` 및 `\\* &amp;`"), ["예시 `~~글~~` 및 \\* &amp;"])
})

test("표 칸·인용 상자·미리보기 글도 코드 안의 그림 참조를 지우지 않는다", async () => {
  const code = "`![그림](a.png)`", text = "앞 ![그림](a.png) 뒤"
  const table = `| 가 | 나 |\n| --- | --- |\n| 앞 ${code} 뒤 | \\![다](b.png) |`
  assert.deepEqual(await shown(table), ["가", "나", text, "!다"])
  assert.ok((await shown(`# 제목\n\n> 앞 ${code} 뒤`, { gongmun: { preset: "report" } })).includes(text))
  const zip = await JSZip.loadAsync(await markdownToHwpx(`앞 ${code} 뒤\n\n${table}`))
  assert.equal((await zip.file("Preview/PrvText.txt")!.async("string")).split(text).length, 3)
  // 코드 밖의 그림은 종전처럼 칸에 들어간다
  const xml = await section(`| 가 | 나 |\n| --- | --- |\n| ${code} ![그림](a.png) | 다 |`, { images: { "a.png": PNG } })
  assert.equal(xml.match(/<hp:pic /g)?.length, 1)
  assert.ok(textsOf(xml).some(t => t.trim() === "![그림](a.png)"))
})

test("한 줄에 여닫은 세 백틱은 코드 블록을 열지 않는다", async () => {
  // 종전엔 그 줄이 사라지고 문서 끝까지 코드 블록이 됐다
  assert.deepEqual(await shown("```npm i``` 를 실행\n\n# 제목\n\n본문 **굵게**"), ["npm i 를 실행", "제목", "본문 굵게"])
  assert.deepEqual(await shown("앞 ```a `b` c``` 뒤[^1]\n\n```x```\n\n[^1]: 각주 ```y```"), ["앞 a `b` c 뒤 각주 y", "x"])
  assert.deepEqual(await shown("```js\n**a**\n```\n\n본문 **굵게**"), ["**a**", "본문 굵게"])
  const zip = await JSZip.loadAsync(await markdownToHwpx("```npm i``` 를 실행"))
  assert.equal(await zip.file("Preview/PrvText.txt")!.async("string"), "npm i 를 실행")
  const t = performance.now()
  await shown("`".repeat(50_000) + "a`")
  assert.ok(performance.now() - t < budget(3_000), `${performance.now() - t}ms`)
})

test("제목을 닫는 # 묶음과 줄 끝 역슬래시(강제 줄바꿈)는 표지다", async () => {
  assert.deepEqual(await shown("## 제목 ##\n\n# C# #\n\n## C#\n\n### 가 \\#\n\n본문 #"), ["제목", "C#", "C#", "가 #", "본문 #"])
  assert.deepEqual(await shown("가\\\n나\\\\\n다\\"), ["가", "나\\", "다\\"])
  assert.deepEqual(await shown("- 가\\\n  나\n\n> 다\\\n> 라"), ["- 가", "나", "다", "라"])
  // 이어지는 글이 아니면 글자다. 코드 속은 그대로
  assert.deepEqual(await shown("C:\\temp\\\n- 항목"), ["C:\\temp\\", "- 항목"])
  assert.deepEqual(await shown("```sh\nnpm run \\\n  a\n```"), ["npm run \\", "  a"])
  const t = performance.now()
  await shown("# 가" + " ".repeat(50_000) + "나\n\n" + "\\".repeat(50_001) + "\n끝")
  assert.ok(performance.now() - t < budget(3_000), `${performance.now() - t}ms`)
})

test("글이 # 으로 끝나는 제목은 읽어서 다시 만들어도 남는다", async () => {
  const md = (await parse(Buffer.from(await markdownToHwpx("## 번호 \\#\n\n본문")))).markdown!
  assert.match(md, /^## 번호 \\#$/m)
  assert.deepEqual(await shown(md), ["번호 #", "본문"])
})
