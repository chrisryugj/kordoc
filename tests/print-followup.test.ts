/** PDF 만들기: 그림·수식·제목이 표 칸과 큰 문서에서도 제대로 나오는지 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, renderHtml, type IRBlock } from "../src/index.js"
import { findChromiumPath, launchLockedPage, setPageHtml } from "../src/print/renderer.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const images = { "image_001.png": PNG }
const body = (md: string, options = {}): string => renderHtml(md, options).split("<body>")[1]
const cell = (inner: string): string => `<table>\n<tr><td colspan="2">${inner}</td></tr>\n</table>`

describe("병합 표(HTML) 칸의 그림", () => {
  it("DOCX·PDF 가 칸 글에 적는 ![image](이름) 도 넘겨받은 그림으로 싣는다", () => {
    const html = body(cell("앞<br>![image](image_001.png)<br>![image](images/문서/image_001.png)"), { images })
    assert.equal(html.split('<img src="data:image/png;base64,').length - 1, 2)
    assert.ok(!html.includes("![image]"))
  })

  it("그림을 주지 않으면 적힌 글 그대로다", () => {
    assert.ok(body(cell("![image](image_001.png)")).includes("![image](image_001.png)"))
  })

  it("WMF 처럼 화면 형식이 아닌 이름의 그림 태그도 글자로 찍지 않는다", () => {
    assert.ok(body(cell('<img src="image_005.wmf" alt="image">')).includes('<img src="image_005.wmf" alt="image">'))
  })

  it("링크 주소 안의 그림 표기로 태그를 만들 수 없다", () => {
    const html = body(cell('<a href="https://a.kr/![image](image_001.png)">x</a><img src="image_1.png" alt="image" onerror="x">'), { images })
    assert.ok(!/<a |<img[^>]*onerror/.test(html))
  })
})

describe("마크다운의 병합 표", () => {
  it("칸 글에 적힌 그림(DOCX)도 HWPX 와 같은 <img> 로 낸다. 파이프 표는 마크다운 표기 그대로다", () => {
    const at = (text: string, colSpan = 1) => ({ text, colSpan, rowSpan: 1 }), pic = "서명 ![image](image_002.png)"
    const table = (wide: number): IRBlock[] => [{ type: "table", table: { rows: 2, cols: 2, hasHeader: true, cells: [[at("가", wide), at("")], [at(pic), at("![사진](a.png) <b>")]] } }]
    const merged = blocksToMarkdown(table(2))
    assert.ok(merged.includes('<td>서명 <img src="image_002.png" alt="image"></td>'), merged)
    assert.ok(merged.includes("<td>![사진](a.png) &lt;b&gt;</td>"))
    assert.ok(blocksToMarkdown(table(1)).includes(pic))
  })
})

describe("병합 표 칸의 $", () => {
  it("파서가 막아 적은 \\$ 는 역슬래시 없이 찍고, 수식은 그린다", () => {
    const at = (text: string, colSpan = 1) => ({ text, colSpan, rowSpan: 1 })
    const blocks: IRBlock[] = [{ type: "table", table: { rows: 2, cols: 2, hasHeader: true, cells: [[at("\\$5 ~ \\$10", 2), at("")], [at("$x^2$"), at("\\$3")]] } }]
    const html = body(blocksToMarkdown(blocks), { inlineMath: true })
    assert.match(html, /<th colspan="2">\$5 ~ \$10<\/th>/)
    assert.match(html, /<td>\$3<\/td>/)
    assert.equal(html.split("<svg ").length - 1, 1)
  })
})

describe("네 칸 넘게 들여쓴 문단", () => {
  const md = "앞\n\n      - 관련근거 : <u>재무과</u> **굵게**\n\n```\n코드\n```"

  it("문서에서 읽은 글(breaks)이면 코드 상자가 아니라 문단이다", () => {
    const html = body(md, { breaks: true })
    assert.ok(html.includes("<p>- 관련근거 : <u>재무과</u> <strong>굵게</strong></p>"), html)
    assert.equal(html.split("<pre>").length - 1, 1)
  })

  it("사람이 쓴 마크다운(기본)이면 종전대로 코드다", () => {
    body(md, { breaks: true })
    assert.equal(body(md).split("<pre>").length - 1, 2)
  })
})

describe("문서 제목", () => {
  it("글이 없는 제목 줄(그림뿐)은 건너뛰고 다음 제목을 쓴다", () => {
    assert.match(renderHtml("# ![image](image_001.png)\n\n# 진짜 제목"), /<title>진짜 제목<\/title>/)
  })
})

describe("큰 문서", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, () => {
  it("나눠 보내도 한 번에 보낸 것과 같고, 문서의 스크립트와 바깥 요청은 막힌다", async () => {
    const { browser, page } = await launchLockedPage(await import("puppeteer-core"), process.env.PUPPETEER_EXECUTABLE_PATH ?? findChromiumPath()!)
    try {
      const asked: string[] = []
      page.on("request", r => { if (!/^(?:data|about):/.test(r.url())) asked.push(r.url()) })
      const seen = async (part?: number): Promise<string> => {
        await setPageHtml(page, renderHtml("# 제목 😀😀😀\n\n![image](image_001.png)\n\n끝", { images }).replace("</body>", '<script>document.title="실행됨"</script><img src="x" onerror="document.title=1"></body>'), part)
        return page.evaluate(() => [document.title, document.compatMode, document.readyState, document.images[0].naturalWidth, document.body.innerText].join("|"))
      }
      const whole = await seen()
      assert.match(whole, /^제목 😀😀😀\|CSS1Compat\|complete\|1\|/)
      for (const part of [7, 64]) assert.equal(await seen(part), whole)
      assert.deepEqual(asked.filter(u => !u.endsWith("/x")), [])
    } finally {
      await browser.close()
    }
  })
})
