/** PDF: 수식 "$$…$$"·"$…$" 를 글자가 아니라 수식으로 그린다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToPdf, parse, markdownToHwpx, renderHtml } from "../src/index.js"
import { equationFigure } from "../src/render/equation-svg.js"
import { mathDrawer } from "../src/print/math.js"
import { findChromiumPath } from "../src/print/renderer.js"
import { budget } from "./time-budget.js"

const body = (md: string, inlineMath?: boolean): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md, { inlineMath }))![1].trim()
/** 그린 수식을 ⟦LaTeX⟧ 로 바꿔 본다 */
const shown = (md: string, inlineMath?: boolean): string => body(md, inlineMath).replace(/<svg role="img" aria-label="([^"]*)".*?<\/svg>/gs, "⟦$1⟧")
const CENTER = '<p style="text-align:center;text-indent:0">'

describe("renderHtml 의 블록 수식", () => {
  it("줄 끝의 \\ 하나는 닫는 표지가 아니다: 여러 줄 수식은 끝까지 읽고, 닫지 않은 $$ 는 글 그대로 둔다", () => {
    const html = renderHtml("$$\na + b \\\nc + d\n$$\n\n끝")
    assert.equal(html.split("<svg ").length - 1, 1)
    assert.match(html, /aria-label="a \+ b \\\s+c \+ d"/)
    assert.ok(!html.includes("$$"))
    const open = renderHtml("$$a \\\n\n본문")
    assert.ok(!open.includes("<svg ") && open.includes("$$a"))
  })

  it("한 줄·여러 줄 $$ 를 옵션 없이 그린다", () => {
    assert.equal(shown("$$a^2 + b^2$$"), `${CENTER}⟦a^2 + b^2⟧</p>`)
    assert.equal(shown("앞\n$$\nx_1\n= y\n- z\n$$\n뒤"), `<p>앞</p>\n${CENTER}⟦x_1\n= y\n- z⟧</p>\n<p>뒤</p>`)
    assert.equal(shown("- 항목\n\n  $$x$$ 이어서"), `<ul>\n<li>\n<p>항목</p>\n${CENTER}⟦x⟧</p>\n<p>이어서</p>\n</li>\n</ul>`)
  })

  it("닫히지 않은 $$, 막은 \\$$, 코드 안은 수식이 아니다", () => {
    assert.equal(shown("$$ 비싸다"), "<p>$$ 비싸다</p>")
    assert.equal(shown("$$\nx\n\n$$ 끝"), "<p>$$\nx</p>\n<p>$$ 끝</p>")
    assert.equal(shown("\\$$x$$"), "<p>$$x$$</p>")
    assert.equal(shown("```\n$$x$$\n```"), "<pre><code>$$x$$\n</code></pre>")
    assert.equal(shown("| 가격 |\n|---|\n| $$ |").includes("<td>$$</td>"), true)
  })
})

describe("renderHtml 의 inlineMath", () => {
  it("켜면 글·표 칸·HTML 표 칸의 $…$ 를 그리고, 첨자의 _ 가 기울임이 되지 않는다", () => {
    assert.equal(shown("식 ${a}_{1} + {b}_{2}$ 과 $b_1$ 이다", true), "<p>식 ⟦{a}_{1} + {b}_{2}⟧ 과 ⟦b_1⟧ 이다</p>")
    assert.match(shown("| 식 |\n|---|\n| $x^2$ |", true), /<td>⟦x\^2⟧<\/td>/)
    assert.equal(shown('<table><tr><td colspan="2">$a &lt; b$</td></tr></table>', true), '<table><tr><td colspan="2">⟦a &lt; b⟧</td></tr></table>')
    assert.equal(shown("앞 $$x$$ 뒤", true), "<p>앞 ⟦x⟧ 뒤</p>")
  })

  it("가격과 막은 \\$, 코드의 $ 는 그대로다", () => {
    for (const md of ["$5 ~ $10 이고 $3,$4", "\\$x\\$", "값이 $x 이다"]) assert.ok(!body(md, true).includes("<svg"), md)
    assert.equal(shown("`$x$`", true), "<p><code>$x$</code></p>")
  })

  it("기본은 꺼짐이고 종전 글자 그대로다", () => {
    assert.equal(shown("식 $x$ 이다"), "<p>식 $x$ 이다</p>")
  })

  it("그리지 못하는 식은 적힌 글로 남고, 식의 글이 태그가 되지 않는다", () => {
    const deep = "\\sqrt{".repeat(300) + "x" + "}".repeat(300)
    assert.equal(body(`$${deep}$`, true), `<p>$${deep}$</p>`)
    const html = body('$"><script>alert(1)</script>$', true)
    assert.ok(!html.includes("<script>"), html)
  })

  it("식의 따옴표가 속성을 닫지 않고, HTML 표 칸의 식에 낀 태그도 거른다", () => {
    const cell = (tex: string): string => `<table><tr><td colspan="2">${tex}</td></tr></table>`
    for (const md of ['$x" onload="alert(1)$', '$$x" onload="alert(1)$$', cell('$x" onload="alert(1)$'), cell("$x&quot; onload=&quot;alert(1)$")]) {
      const html = body(md, true)
      assert.ok(html.includes('aria-label="x&quot; onload=&quot;alert(1)"'), html)
    }
    const deep = "\\sqrt{".repeat(300)
    for (const tex of [`$${deep}<script>alert(1)</script>x$`, "$a<img src=x onerror=alert(1)>b$", "$$a<img src=x onerror=alert(1)>b$$", "$a\\<img src=x onerror=alert(1)>b$"]) {
      const html = body(cell(tex), true)
      assert.ok(!/<script|<img/.test(html), html)
    }
  })

  it("식의 $& 와 $\` 가 바꿔 넣기 표지로 풀리지 않는다", () => {
    const html = body("$$a \\$& b \\$' c$$")
    assert.equal(html.split("<svg").length - 1, 1)
    assert.ok(html.includes(`aria-label="a \\$&amp; b \\$' c"`), html)
  })
})

describe("수식 그림", () => {
  it("분수는 기준선 아래로 내려오고, 크기는 글자 크기의 배수다", () => {
    const frac = equationFigure("{a} over {b}", 1e6)!, x = equationFigure("x", 1e6)!
    assert.ok(frac.dn > x.dn && frac.h > x.h && x.w > 0.2 && x.w < 1)
    assert.equal(equationFigure("a+b+c+d", 10), null, "그림 글자 상한")
    assert.equal(equationFigure("", 1e6), null)
  })

  it("문서의 상한은 되풀이한 식과 그리지 못한 식도 센다", () => {
    const one = mathDrawer()("x")!.length, draw = mathDrawer(one * 2 + 1)
    assert.deepEqual(["x", "x", "x", "y"].map(f => draw(f) !== undefined), [true, true, false, false])
    const failing = mathDrawer(20_000)
    for (let i = 0; i < 3; i++) assert.equal(failing(`${"\\sqrt{".repeat(60)}${i}${"}".repeat(60)}`), undefined)
    assert.equal(failing("x"), undefined)
  })

  it("닫히지 않은 표지가 많아도 시간이 제곱으로 늘지 않는다", () => {
    const start = performance.now()
    for (const md of ["$$\\$\na\n".repeat(50_000), "> $$\n".repeat(20_000), "$$\\$a\n" + "\\$$\n".repeat(50_000), "$$\\$$ a\n".repeat(20_000), "$$\\$".repeat(50_000), "$a ".repeat(100_000), "$$" + "a".repeat(500_000), `<table><tr><td>${"$$\\$".repeat(50_000)}</td></tr></table>`]) renderHtml(md, { inlineMath: true })
    const ms = performance.now() - start
    assert.ok(ms < budget(5000), `${Math.round(ms)}ms`)
  })
})

describe("blocksToPdf 의 수식", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, () => {
  it("문서에서 읽은 수식을 옵션 없이 그린다", async () => {
    const parsed = await parse(await markdownToHwpx("값은 $x^2+1$ 이다", { inlineMath: true }))
    assert.ok(parsed.success && /\$[^$]+\$/.test(parsed.markdown))
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const doc = await getDocument({ data: new Uint8Array(await blocksToPdf(parsed.blocks)), useSystemFonts: true }).promise
    try {
      const text = (await (await doc.getPage(1)).getTextContent()).items.map(i => "str" in i ? i.str : "").join("").replace(/\s+/g, "")
      assert.ok(!text.includes("$") && !text.includes("^"), text)
      assert.ok(text.includes("x"), text)
    } finally {
      await doc.destroy()
    }
  })
})
