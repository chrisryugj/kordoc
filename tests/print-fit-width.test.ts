/** PDF: 긴 코드 줄·주소·넓은 표가 종이 오른쪽에서 잘리지 않고, 넘치는 내용 하나 때문에 문서 전체가 작아지지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToPdf, renderHtml, type PrintOptions } from "../src/index.js"
import { findChromiumPath } from "../src/print/renderer.js"

const LONG = `https://example.kr/${"abcdefgh".repeat(30)}END`
const table = (cols: number, cell: string): string => `|${" 이름 |".repeat(cols)}\n|${"---|".repeat(cols)}\n|${` ${cell} |`.repeat(cols - 1)} END |`

describe("renderHtml 의 폭 맞춤 CSS", () => {
  it("프리셋과 상관없이 코드 줄을 접고 그림을 본문 폭 안에 둔다", () => {
    for (const preset of ["default", "gov-formal", "compact"] as const) {
      const html = renderHtml("글", { preset })
      assert.ok(html.includes("white-space: pre-wrap"), preset)
      assert.ok(html.includes("img { max-width: 100%; }"), preset)
    }
  })
})

describe("markdownToPdf 의 종이 폭", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, () => {
  /**
   * 쪽의 글 조각: 글, 왼쪽·오른쪽 자리(pt), 글자 크기(pt). 종이 밖으로 나가 잘린 글은 PDF 에 들어가지 않는다.
   * 쉼표와 숫자의 글꼴이 다른 컴퓨터에서는 "123,456,789" 가 조각 다섯으로 온다(#542). 같은 줄에 빈틈 없이 이어진 같은 크기의 조각은 한 조각으로 본다
   */
  async function items(md: string, options?: PrintOptions): Promise<{ str: string; left: number; right: number; size: number }[]> {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const doc = await getDocument({ data: new Uint8Array(await markdownToPdf(md, options)), useSystemFonts: true }).promise
    try {
      const list = (await (await doc.getPage(1)).getTextContent()).items as { str: string; transform: number[]; width: number }[]
      const out: { str: string; left: number; right: number; size: number; y: number }[] = []
      for (const { str, transform: [size, , , , left, y], width } of list.filter(i => i.str?.trim())) {
        const last = out.at(-1)
        if (last && last.y === y && last.size === size && Math.abs(left - last.right) < size * 0.1) { last.str += str; last.right = left + width }
        else out.push({ str, left, right: left + width, size, y })
      }
      return out
    } finally {
      await doc.destroy()
    }
  }
  const text = (list: { str: string }[]): string => list.map(i => i.str).join("").replace(/\s+/g, "")
  /** A4 폭 595pt, 기본 여백 20mm */
  const RIGHT = 596 - 56

  it("긴 코드 줄과 주소의 끝까지 찍히고, 앞 글의 크기는 그대로다", async () => {
    const plain = (await items("Hello"))[0].size
    for (const md of [`Hello\n\n\`\`\`\n${"abcdefgh ".repeat(30)}END\n\`\`\``, `Hello\n\n${LONG}`]) {
      const list = await items(md)
      assert.ok(text(list).endsWith("END"), text(list).slice(-20))
      assert.ok(Math.max(...list.map(i => i.right)) <= RIGHT)
      assert.equal(list[0].size, plain, "넘치는 줄 때문에 문서 전체가 작아지지 않는다")
    }
  })

  it("넓은 표는 그 표의 글자만 줄여 마지막 열까지 찍는다", async () => {
    const list = await items(`Hello\n\n${table(10, "123,456,789")}\n\nafter`)
    assert.ok(text(list).includes("ENDafter"))
    assert.ok(Math.max(...list.map(i => i.right)) <= RIGHT)
    const size = (s: string): number => list.find(i => i.str === s)!.size
    assert.ok(size("123,456,789") < size("Hello"), "숫자를 끊지 않고 글자를 줄인다")
    assert.equal(size("after"), size("Hello"))
  })

  it("글자를 줄여도 넘치는 표는 칸 안에서 줄을 바꾸고, 여백 옵션·목록 안에서도 넘지 않는다", async () => {
    const many = await items(table(24, "123,456,789"))
    assert.ok(text(many).includes("END"))
    assert.ok(Math.max(...many.map(i => i.right)) <= RIGHT)
    const nested = await items(`- Hello\n\n${table(9, "123,456,789").replace(/^/gm, "  ")}`)
    assert.ok(text(nested).includes("END"))
    assert.ok(nested.some(i => i.str === "123,456,789"), "숫자를 끊지 않는다")
    // extraCss 로 여백을 좁히거나 넓혀도 쪽 규칙을 읽어 그 폭에 맞춘다
    const thin = await items(table(12, "123,456,789"), { extraCss: "@page { margin: 40mm; }" })
    assert.ok(Math.max(...thin.map(i => i.right)) <= 596 - 113)
  })

  it("긴 주소가 든 칸은 그 칸만 줄을 바꾸고, 들어가는 표는 건드리지 않는다", async () => {
    const list = await items(`Hello\n\n| 구분 | 값 |\n|---|---|\n| ${LONG} | 1,234,567 |`)
    assert.ok(text(list).includes("END"))
    assert.ok(list.some(i => i.str === "1,234,567" && i.size === list[0].size))
    const fits = await items(table(4, "1,234"))
    assert.ok(fits.every(i => i.size === fits[0].size))
  })
})
