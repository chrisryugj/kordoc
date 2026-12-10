/**
 * 52차 리뷰 시간 시험의 자식 프로세스: 사례 하나를 만들어 돌리고 걸린 시간·결과 길이를 JSON 한 줄로. argv: 사례 이름.
 * 옛 코드의 제곱 시간이 시험 프로세스를 붙잡지 않게 부르는 쪽이 시간 상한으로 끊는다
 */
import JSZip from "jszip"
import { hmlToLatex } from "../src/hwpx/equation.js"
import { hwpEquationToLatex } from "../src/hwp5/equation.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { toPlainMarkdown } from "../src/plain-markdown.js"
import { parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const para = (text: string, extra: Partial<IRBlock> = {}): IRBlock[] => [{ type: "paragraph", text, ...extra }]

async function hwpxWithText(text: string): Promise<Uint8Array> {
  const ns = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${ns}><hp:p id="0" paraPrIDRef="0" styleIDRef="0">` +
    `<hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p></hs:sec>`)
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } })
}

const cases: Record<string, () => unknown | Promise<unknown>> = {
  // 수식 변환
  "sqrt-chain": () => hmlToLatex("sqrt ".repeat(13_000) + "x"),
  "sqrt-chain-hwp5": () => hwpEquationToLatex("sqrt ".repeat(13_000) + "x"),
  "bar-chain": () => hmlToLatex("bar ".repeat(24_000) + "x"),
  "root-chain": () => hmlToLatex("root ".repeat(24_000) + "x"),
  "cases-130k": () => hmlToLatex("cases{a#b} ".repeat(12_000)),
  "cases-260k": () => hmlToLatex("cases{a#b} ".repeat(24_000)),
  "bar-130k": () => hmlToLatex("bar{a} ".repeat(19_000)),
  "matrix-130k": () => hmlToLatex("matrix{a#b} ".repeat(11_000)),
  "root-130k": () => hmlToLatex("root {x} ".repeat(15_000)),
  "rootof-130k": () => hmlToLatex("root {2} of {x} ".repeat(8_200)),
  "nested-cases": () => hmlToLatex("cases{".repeat(12_000) + "x" + "}".repeat(12_000)),
  "nested-over": () => hmlToLatex("{ ".repeat(24_000) + "x" + " } over y".repeat(24_000)),
  // 마크다운 출력
  "md-image-open": () => blocksToMarkdown(para("![".repeat(80_000))),
  "md-underscore": () => blocksToMarkdown(para("가_ ".repeat(80_000))),
  "md-bold-spaces": () => blocksToMarkdown(para("x", { spans: [{ text: "가" + " ".repeat(80_000) + "나", bold: true }] })),
  "plain-bracket": () => toPlainMarkdown("[".repeat(80_000)),
  "plain-image-open": () => toPlainMarkdown("![".repeat(80_000)),
  "plain-img-tag": () => toPlainMarkdown("<img".repeat(80_000)),
  "plain-bold": () => toPlainMarkdown("**y ".repeat(40_000)),
  "hwpx-image-open": async () => { // 압축하면 659바이트
    const r = await parse(await hwpxWithText("![".repeat(60_000)))
    return r.success ? r.markdown : ""
  },
}

const name = process.argv[2]
const t0 = performance.now()
const out = await cases[name]()
console.log(JSON.stringify({ ms: Math.round(performance.now() - t0), len: typeof out === "string" ? out.length : -1, head: typeof out === "string" ? out.slice(0, 40) : "" }))
