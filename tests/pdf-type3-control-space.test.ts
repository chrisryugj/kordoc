import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/**
 * 크롬이 SVG 글을 Type3 글꼴로 인쇄한 꼴: 글자마다 Tm 으로 따로 찍고(글 너비 맞춤이 벌린 0.17em 글자 틈), 글꼴을 글자마다 바꾸며,
 * 빈칸 글리프를 ToUnicode 에 U+0001 로 적는다. 글리프는 네모(윤곽 글꼴 없음)
 */
function chromeType3Pdf(lines: Array<{ y: number; text: string }>): Uint8Array {
  const SIZE = 12, GAP = SIZE * 0.17
  const hangul = [...new Set(lines.flatMap(l => [...l.text]).filter(c => /[가-힣]/.test(c)))]
  const others = [...new Set(lines.flatMap(l => [...l.text]).filter(c => !/[가-힣 ]/.test(c)))]
  // F1: 한글(1em), F2: 빈칸(코드 1 → U+0001, 0.25em)·숫자·기호(0.55em)
  const f1 = hangul.map((c, i) => ({ c, code: i + 2, w: 1000 }))
  const f2 = [{ c: "\u0001", code: 1, w: 250 }, ...others.map((c, i) => ({ c, code: i + 2, w: 550 }))]
  const hex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase()
  const objs: string[] = []
  const add = (s: string) => { objs.push(s); return objs.length }
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s, "latin1")} >>\nstream\n${s}\nendstream`
  const font = (glyphs: Array<{ c: string; code: number; w: number }>) => {
    const procs = glyphs.map(g => add(stream(g.c === "\u0001" ? `${g.w} 0 d0` : `${g.w} 0 0 0 ${g.w - 100} 800 d1 0 0 ${g.w - 100} 800 re f`)))
    const uni = glyphs.map(g => `<${hex(g.code)}> <${g.c.codePointAt(0)!.toString(16).padStart(4, "0").toUpperCase()}>`).join("\n")
    const cmap = add(stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${glyphs.length} beginbfchar\n${uni}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end`))
    const first = Math.min(...glyphs.map(g => g.code)), last = Math.max(...glyphs.map(g => g.code))
    const widths = Array.from({ length: last - first + 1 }, (_, i) => glyphs.find(g => g.code === first + i)?.w ?? 0)
    return add(`<< /Type /Font /Subtype /Type3 /Name /AAAAAA+Gulim /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${glyphs.map((g, i) => `/g${g.code} ${procs[i]} 0 R`).join(" ")} >> /Encoding << /Type /Encoding /Differences [${glyphs.map(g => `${g.code} /g${g.code}`).join(" ")}] >> /FirstChar ${first} /LastChar ${last} /Widths [${widths.join(" ")}] /ToUnicode ${cmap} 0 R /Resources << >> >>`)
  }
  const F1 = font(f1), F2 = font(f2)
  let content = "BT\n"
  for (const line of lines) {
    let x = 72
    for (const ch of line.text) {
      const g = ch === " " ? f2[0] : f1.find(q => q.c === ch) ?? f2.find(q => q.c === ch)!
      const name = ch === " " || !/[가-힣]/.test(ch) ? "F2" : "F1"
      content += `/${name} ${SIZE} Tf 1 0 0 1 ${x.toFixed(2)} ${line.y} Tm <${hex(g.code)}> Tj\n`
      x += (g.w / 1000) * SIZE + GAP
    }
  }
  content += "ET"
  const contents = add(stream(content))
  const page = add(`<< /Type /Page /Parent PAGES /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${F1} 0 R /F2 ${F2} 0 R >> >> /Contents ${contents} 0 R >>`)
  const pages = add(`<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`)
  const catalog = add(`<< /Type /Catalog /Pages ${pages} 0 R >>`)
  objs[page - 1] = objs[page - 1].replace("PAGES", `${pages} 0 R`)
  let pdf = "%PDF-1.4\n"
  const offsets: number[] = []
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf, "latin1")); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = Buffer.byteLength(pdf, "latin1")
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(pdf, "latin1"))
}

it("크롬 Type3 인쇄: U+0001 빈칸 글리프는 낱말 사이, 글자 틈은 붙임 (\"2026 년\"·\"5 명\"·붙은 낱말)", async () => {
  const pdf = chromeType3Pdf([
    { y: 700, text: "2026년 하반기 직무교육 수요조사서" },
    { y: 660, text: "공간정보 시각화 기초 과정 5명" },
  ])
  const r = await parse(pdf, { ocr: false } as never)
  assert.ok(r.success, r.success ? "" : r.error)
  const text = r.markdown.replace(/^#+\s*/gm, "")
  assert.match(text, /2026년 하반기 직무교육 수요조사서/)
  assert.match(text, /공간정보 시각화 기초 과정 5명/)
})
