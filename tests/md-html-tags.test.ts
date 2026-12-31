/**
 * 원고에 섞인 HTML 서식 태그와 GitHub 알림 상자(src/shared/md-html-tags.ts). 종전엔 HWPX·HTML·PDF 에 "<b>합계</b>" 가 글자로 찍혔다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, renderHtml } from "../src/index.js"
import { foldHtmlTags } from "../src/shared/md-html-tags.js"
import { budget } from "./time-budget.js"

const section = async (md: string): Promise<string> => (await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: { preset: "official" } }))).file("Contents/section0.xml")!.async("string")
const body = (md: string): string => renderHtml(md).replace(/[\s\S]*<body[^>]*>/, "").replace(/<\/body>[\s\S]*/, "").trim()

test("글 안의 서식 태그는 마크다운 표지로, 꾸밈만 있는 태그는 글만 남긴다", () => {
  assert.equal(foldHtmlTags("<b>가</b>는 <strong>나</strong> <i>다</i> <em>라</em> <del>마</del> <ins>바</ins> <code>npm i</code>"), "**가**는 **나** *다* *라* ~~마~~ <u>바</u> `npm i`")
  assert.equal(foldHtmlTags('<mark>표시</mark> <kbd>Ctrl</kbd> <span style="color:red">빨강</span> <b><i>둘</i></b>'), "표시 Ctrl 빨강 ***둘***")
  // 표지로 쓰면 짝을 못 찾는 꼴은 글만
  assert.equal(foldHtmlTags("<b> 빈칸 </b> <b>**가**</b> <b>나</b><b>다</b>"), " 빈칸  **가** 나다")
  assert.equal(foldHtmlTags('<a href="https://a.kr" target="_blank">링크</a> <a href="javascript:x">나쁨</a> <a name="t"></a>끝'), "[링크](https://a.kr) 나쁨 끝")
  assert.equal(foldHtmlTags('<picture><source srcset="b.webp"><img src="a.png"></picture>'), "![](a.png)")
  assert.equal(foldHtmlTags('<img src="a.png" width="10" alt="그림"> <img alt="주소 없음">'), '![그림](a.png) <img alt="주소 없음">')
})

test("코드 안, 이스케이프한 태그, 짝 없는 태그, 모르는 이름은 글자다", () => {
  for (const md of ["`<b>가</b>`", "\\<b>가\\</b>", "<b>안 닫힘", "닫기만</b>", "<기관명> <홍길동>", "제5조<개정 2020. 1. 1.>", "a < b, c > d", "```html\n<b>가</b>\n```", "<b>문단이\n\n다르다</b>", "| <b>가 | 나</b> |", "x<sup>2</sup> <u>밑줄</u> 가<br>나"]) assert.equal(foldHtmlTags(md), md)
})

test("블록 태그: 줄을 차지하면 빼고, 글 사이면 줄바꿈으로", () => {
  assert.equal(foldHtmlTags('<div>\n\n글\n\n</div>'), "\n\n글\n\n")
  assert.equal(foldHtmlTags("<details>\n<summary>접기</summary>\n\n    - 하위\n</details>"), "\n접기\n\n    - 하위\n")
  assert.equal(foldHtmlTags("<p>앞</p><p>뒤</p>"), "앞<br>뒤")
  assert.equal(foldHtmlTags('<h2 id="a">제목</h2>\n본문\n<hr>'), "## 제목\n본문\n***")
  assert.equal(foldHtmlTags("<ul>\n  <li>가\n  </li>\n  <li>나</li>\n</ul>\n<ol>\n<li>하나</li>\n<li>둘</li>\n</ol>"), "\n- 가\n\n- 나\n\n\n1. 하나\n2. 둘\n")
  assert.equal(foldHtmlTags("| 가 | <ul><li>하나</li><li><b>둘</b></li></ul> | <ol><li>일</li><li>이</li></ol> |"), "| 가 | • 하나<br>• **둘** | 1. 일<br>2. 이 |")
  // 네 칸 들여 쓴 HTML 줄이 코드 상자가 되지 않는다
  assert.equal(body("<div>\n    <p>가</p>\n</div>"), "<p>가</p>")
})

test("GitHub 알림 상자의 이름을 우리말로", () => {
  assert.equal(foldHtmlTags("> [!NOTE]\n> 글\n\n> [!warning] 직접 쓴 제목\n\n`[!NOTE]`"), "> **참고**\\\n> 글\n\n> **직접 쓴 제목**\n\n`[!NOTE]`")
})

test("HTML 표: 칸 글의 꾸밈 태그와 표 태그의 꾸밈 속성", async () => {
  const md = '<table border="1"><tr><td align="center" colspan="2"><p>가</p><p><b>나</b></p></td></tr><tr><td style="x">다</td><td>`<i>라</i>`</td></tr></table>'
  assert.equal(body(md), '<table><tr><td colspan="2">가<br><b>나</b></td></tr><tr><td>다</td><td>`<i>라</i>`</td></tr></table>')
  assert.match(body('<table onclick="x"><tr><td onmouseover="x" rowspan=2>가</td></tr></table>'), /^<table><tr><td rowspan="2">가<\/td><\/tr><\/table>$/)
  const cell = '<table><tr><td><a href="https://a.kr/x(1)">가</a></td></tr></table>'
  assert.equal(foldHtmlTags(cell), cell)
  assert.equal(foldHtmlTags('<table><tr><td><a target="_blank" href="https://a.kr">가</a> <a name="x">나</a></td></tr></table>'), '<table><tr><td><a href="https://a.kr">가</a> 나</td></tr></table>')
  const r = await parse(Buffer.from(await markdownToHwpx(md)))
  assert.ok(r.success)
  assert.doesNotMatch(r.markdown, /&lt;|\\</)
})

test("HTML 표 칸의 굵게·기울임은 HWPX 에서도 그 글자 모양이다", async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx("<table><tr><td>가</td><td>나</td></tr><tr><td><strong>합계</strong> <b><i>둘</i></b></td><td><b>안 닫힘</td></tr></table>"))
  const xml = await zip.file("Contents/section0.xml")!.async("string"), header = await zip.file("Contents/header.xml")!.async("string")
  const shape = (text: string): string => {
    const id = new RegExp(`<hp:run charPrIDRef="(\\d+)"><hp:t>${text}<`).exec(xml)?.[1]
    return new RegExp(`<hh:charPr id="${id}"[\\s\\S]*?</hh:charPr>`).exec(header)![0]
  }
  assert.match(shape("합계"), /<hh:bold/)
  assert.match(shape("둘"), /<hh:bold[\s\S]*<hh:italic|<hh:italic[\s\S]*<hh:bold/)
  assert.ok(xml.includes("&lt;b&gt;안 닫힘"))
  // 짝 없는 태그가 문단에서 뒤 글까지 굵게 만들지 않는다
  assert.equal(body("<b>안 닫힘\n\n뒤"), "<p>&lt;b&gt;안 닫힘</p>\n<p>뒤</p>")
})

test("여러 줄에 걸친 태그", () => {
  assert.equal(foldHtmlTags('<a\n  href="https://a.kr"\n  target="_blank">링크</a> 뒤\n<img\n src="a.png"\n>\n끝'), "[링크](https://a.kr) 뒤\n![](a.png)\n끝")
  for (const md of ["a <b\n\n> 인용", "가 <나\n다> 라", "<p\n```\n>\n```"]) assert.equal(foldHtmlTags(md + "\n</q>"), md + "\n</q>")
})

test("정렬은 줄마다 <center>·<right> 한 꼴로: 제목·글·그림 줄만", () => {
  const same = ["<center>가</center>", "# <center>제목</center>"]
  for (const md of same) assert.equal(foldHtmlTags(md), md)
  assert.equal(foldHtmlTags('<p align="center">광진구</p>\n<div style="text-align: right">\n\n끝\n\n- 목록\n1. 번호\n2027. 1. 1.\n![](a.png)\n</div>'),
    "<center>광진구</center>\n\n\n<right>끝</right>\n\n- 목록\n1. 번호\n<right>2027. 1. 1.</right>\n<right>![](a.png)</right>\n")
  assert.equal(foldHtmlTags('<h1 align="center">제목</h1>'), "# <center>제목</center>")
  assert.equal(foldHtmlTags('<div align="center">\n<h1>제목</h1>\n\n## 둘째 ##\n</div>'), "\n# <center>제목</center>\n\n## <center>둘째</center> ##\n")
  assert.equal(foldHtmlTags("<center>\n가\n나\n</center>"), "\n<center>가</center>\n<center>나</center>\n")
  assert.equal(foldHtmlTags("<center><b>가</b></center>\n<center><p>나</p></center>"), "<center>**가**</center>\n<center>나</center>")
  assert.equal(foldHtmlTags('<div align="center">\n\t<b>\n\t\t<a href="https://a.kr">글</a>\n\t</b>\n\t<sub>\n\t\t작은 글\n\t</sub>\n</div>'), "\n\n<center>[글](https://a.kr)</center>\n\n\n<center>작은 글</center>\n\n")
  // 줄을 통째로 감싸지 않은 정렬은 글만
  assert.equal(foldHtmlTags("> <center>인용</center>\n\n- <center>항목</center>\n\n| <center>칸</center> |"), "> 인용\n\n- 항목\n\n| 칸 |")
})

test("여러 줄을 감싼 첨자 태그와 스스로 닫는 태그는 뺀다", () => {
  assert.equal(foldHtmlTags('<sub>\n작은 글\n</sub>\n<a name="x"/>앵커 x<sub>2</sub>'), "\n작은 글\n\n앵커 x<sub>2</sub>")
})

test("정렬한 제목·글·그림이 HWPX 기본 서식과 공문서, HTML 에서 가운데로 간다", async () => {
  const md = "# <center>제목</center>\n\n<center>가운데</center>\n<right>오른쪽</right>\n본문"
  for (const opts of [{}, { gongmun: { preset: "official" as const } }, { gongmun: { preset: "gaejosik" as const } }]) {
    const zip = await JSZip.loadAsync(await markdownToHwpx(md, opts))
    const [head, sec] = await Promise.all(["Contents/header.xml", "Contents/section0.xml"].map(f => zip.file(f)!.async("string")))
    const aligns = new Map([...head.matchAll(/<hh:paraPr id="(\d+)"[\s\S]*?<hh:align horizontal="(\w+)"/g)].map(m => [m[1], m[2]]))
    const lines = [...sec.matchAll(/<hp:p [^>]*paraPrIDRef="(\d+)"[^>]*>([\s\S]*?)<\/hp:p>/g)].map(m => `${aligns.get(m[1])} ${m[2].replace(/<[^>]+>/g, "")}`)
    for (const want of ["CENTER 제목", "CENTER 가운데", "RIGHT 오른쪽"]) assert.ok(lines.includes(want), `${JSON.stringify(opts)} ${want}: ${lines.join(" | ")}`)
    assert.ok(!sec.includes("&lt;"))
    assert.equal(await zip.file("Preview/PrvText.txt")!.async("string"), "제목\n가운데\n오른쪽\n본문")
  }
  const style = (a: string): string => ` style="text-align:${a};text-indent:0"`
  assert.equal(body(md), `<h1${style("center")}>제목</h1>\n<p${style("center")}>가운데</p>\n<p${style("right")}>오른쪽</p>\n<p>본문</p>`)
  assert.match(renderHtml(md), /<title>제목<\/title>/)
  // 정렬을 쓰지 않은 문서의 문단 모양은 그대로다
  const plain = await (await JSZip.loadAsync(await markdownToHwpx("# 제목\n\n본문"))).file("Contents/header.xml")!.async("string")
  assert.match(plain, /<hh:paraProperties itemCnt="8">/)
})

test("HWPX 글에 태그가 남지 않고, 원문 글자 <b> 는 읽어서 다시 만들어도 남는다", async () => {
  const shown = async (md: string): Promise<string> => (await (await JSZip.loadAsync(await markdownToHwpx(md))).file("Contents/section0.xml")!.async("string")).replace(/<[^>]+>|\n */g, "")
  assert.equal(await shown("<b>합계</b>: <mark>10</mark>\n\n<details>\n<summary>더</summary>\n</details>"), "합계: 10더")
  const md = (await parse(Buffer.from(await markdownToHwpx("\\<b>글자\\</b>")))).markdown!
  assert.equal(foldHtmlTags(md), md)
  assert.equal(await shown(md), "&lt;b&gt;글자&lt;/b&gt;")
})

test("태그가 많아도 선형 시간", () => {
  const n = 100_000, t = performance.now()
  for (const s of ["<b>x</b>".repeat(n), "<p>x</p>".repeat(n), "<b>".repeat(n) + "</p>", "<a" + " a".repeat(n) + "</b>", "| <b>x</b> ".repeat(n), "`".repeat(n) + "</b>", "<ul>" + "<li>x</li>".repeat(n / 5) + "</ul>", "<a\nx>y".repeat(n / 5) + "</b>"]) foldHtmlTags(s)
  for (const s of ['<div align="center">\n'.repeat(5_000) + "글\n".repeat(5_000) + "</div>\n".repeat(5_000)]) foldHtmlTags(s)
  for (const s of ["<b>" + "가</b><b>".repeat(20_000)]) foldHtmlTags(s)
  assert.ok(performance.now() - t < budget(3_000), `${performance.now() - t}ms`)
})
