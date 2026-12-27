/** 편집 마크다운의 문자 참조(&amp;·&nbsp;)를 글자로 넣는다 (patch, HWPX·HWP 같은 시험, #481). 생성 쪽은 generate-char-refs */
import { describe, it, before } from "node:test"
import assert from "node:assert/strict"
import { readCharRefs } from "../src/roundtrip/char-refs.js"
import { docOf, edit, FORMATS } from "./fixtures/patch-doc.js"
import { budget } from "./time-budget.js"

const NBSP = "\u00a0"
const DOC = "본문 문단의 글\n\n원문 글자 \\&copy; 문단\n\n| 칸 하나 | 칸 둘 |\n|---|---|\n| 셋 | 넷 |\n\n<table><tr><td colspan=\"2\">합친 칸</td></tr><tr><td>가</td><td>나</td></tr></table>\n\n끝 문단의 글"

for (const format of FORMATS) describe(`patch: 문자 참조 (${format})`, () => {
  let src: Uint8Array
  before(async () => { src = await docOf(format, DOC) })
  // [고칠 글, 넣은 글, 다시 읽은 글]
  for (const [name, from, to, back] of [
    ["문단", "본문 문단의 글", "R&amp;D 문단 &#8364;5 &quot;글&quot; &nbsp;끝", `R&D 문단 €5 "글" ${NBSP}끝`],
    ["꺾쇠", "본문 문단의 글", "&lt;개정&gt; &lt;br&gt; &gt; 끝", "<개정> \\<br> > 끝"],
    ["푼 글자는 표지가 아니다", "본문 문단의 글", "&#42;별&#42; &#96;글&#96; &#36;1", "\\*별\\* \\`글\\` \\$1"],
    ["가린 글자와 인라인 코드는 그대로", "본문 문단의 글", "\\&amp; 와 `&lt;` 와 R&D;", "\\&amp; 와 \\&lt; 와 R&D;"],
    ["한 번만 푼다", "본문 문단의 글", "&amp;lt; 와 &amp;amp;", "\\&lt; 와 \\&amp;"],
    ["맨 주소 안은 그대로, 주소 뒤는 푼다", "본문 문단의 글", "https://a.kr/?a=1&amp;b=2 와 https://a.kr&nbsp;참고", `https://a.kr/?a=1&amp;b=2 와 https://a.kr${NBSP}참고`],
    ["새 문단", "끝 문단의 글", "끝 문단의 글\n\n새 R&amp;D 문단", "끝 문단의 글\n\n새 R&D 문단"],
    ["GFM 표 칸", "칸 하나", "R&amp;D &#124; &lt;br&gt;", "R&D \\| \\<br>"],
    ["HTML 표 칸", "합친 칸", "R&amp;D &#38; &copy; &lt;br&#62; &quot;글&quot;", "R&amp;D &amp; © &lt;br&gt; \"글\""],
  ]) it(name, async () => {
    const r = await edit(format, src, md => md.replace(from, to))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want.replace(to, back)])
    if (!to.includes("`")) assert.equal(r.verification?.modified, 0)
  })

  it("HTML 표 칸에서 푼 별표는 서식이 아니라 글자다", async () => {
    const r = await edit(format, src, md => md.replace("합친 칸", "&#42;별&#42; 칸"))
    assert.ok(r.back.includes(">*별* 칸<"), r.back)
  })

  it("빈 줄로 쓴 &nbsp; 는 문단이 되지 않고, 칸에 쓴 것은 빈칸이다", async () => {
    const r = await edit(format, src, md => md.replace("끝 문단의 글", "&nbsp;\n\n끝 문단의 글").replace("칸 하나", "&nbsp;"))
    assert.deepEqual([r.notes, r.back], [[], r.want.replace("&nbsp;\n\n", "").replace("| &nbsp; |", "|  |")])
  })

  it("원문 글자를 역슬래시 없이 담은 옛 마크다운의 고치지 않은 줄은 그대로다", async () => {
    const r = await edit(format, src, md => md.replace("\\&copy;", "&copy;").replace("끝 문단의 글", "마지막 문단의 글"))
    assert.deepEqual([r.applied, r.back], [1, r.want.replace("&copy;", "\\&copy;")])
  })
})

describe("readCharRefs", () => {
  const read = (md: string) => readCharRefs(md, "")
  it("링크는 글과 주소를 따로 풀고, 글 안의 대괄호 표기는 둔다", () => {
    assert.equal(read("[가&amp;나 &#91;붙임&#93;](https://a.kr/?a=1&amp;b=2) &#91;글](https://a.kr/)"), "[가\\&나 &#91;붙임&#93;](https://a.kr/?a=1&b=2) \\[글](https://a.kr/)")
  })
  it("수식·그림 참조·태그 속성은 그대로다", () => {
    for (const md of ["$a &lt; b$ 와 $$x &amp; y$$", "![가&amp;나](image_001.png)", "<table><tr><td><a href=\"https://a.kr/?a=1&amp;b=2\">글</a></td></tr></table>"]) assert.equal(read(md), md)
  })
  it("푼 꺾쇠와 만나 태그가 되지 않는다", () => assert.equal(read("<br&gt; 가 &lt;u>나"), "\\<br> 가 \\<u>나"))
  it("줄머리에서 푼 꺾쇠는 인용문이 아니다", () => assert.equal(read("&gt; 50% 이상"), "\\> 50% 이상"))
  it("긴 글도 한 번 훑는다", () => {
    const t = performance.now(), refs = "&amp;&#91;&lt;".repeat(50_000)
    for (const md of [refs, `<table><tr><td>${refs}</td></tr></table>`, "[".repeat(50_000) + refs, "<a".repeat(50_000) + refs, "$ ".repeat(50_000) + refs, "`".repeat(50_001) + refs, "https://a.kr/&amp; ".repeat(10_000)]) read(md)
    assert.ok(performance.now() - t < budget(4_000), `${performance.now() - t}ms`)
  })
})
