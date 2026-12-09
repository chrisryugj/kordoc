import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/**
 * Word 가 수학 글꼴(Cambria Math)의 보조 평면 글자(𝜇 U+1D707)를 PDF 로 내보낸 꼴: 글리프 하나의 ToUnicode 가 같은 글자 두 번("𝜇𝜇").
 * dup 글자의 ToUnicode 를 두 번 적는다. 글리프는 네모(윤곽 글꼴 없음)
 */
function wordMathPdf(text: string, dup: string): Uint8Array {
  const SIZE = 11
  const chars = [...new Set([...text])]
  const glyphs = chars.map((c, i) => ({ c, code: i + 1, w: c === " " ? 250 : 500 }))
  const all = glyphs
  const hex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase()
  const utf16 = (c: string) => [...Buffer.from(c, "utf16le")].reduce<string[]>((a, b, i) => { if (i % 2) a[a.length - 1] = hex(b) + a[a.length - 1]; else a.push(hex(b)); return a }, []).join("")
  const objs: string[] = []
  const add = (s: string) => { objs.push(s); return objs.length }
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s, "latin1")} >>\nstream\n${s}\nendstream`
  const procs = all.map(g => add(stream(g.w ? `${g.w} 0 0 0 ${g.w - 100} 700 d1 0 0 ${g.w - 100} 700 re f` : "0 0 d0")))
  const uni = all.map(g => `<${hex(g.code)}> <${utf16(g.c === dup ? g.c + g.c : g.c)}>`).join("\n")
  const cmap = add(stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${all.length} beginbfchar\n${uni}\nendbfchar endcmap CMapName currentdict /CMap defineresource pop end end`))
  const font = add(`<< /Type /Font /Subtype /Type3 /Name /AAAAAA+CambriaMath /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${all.map((g, i) => `/g${g.code} ${procs[i]} 0 R`).join(" ")} >> /Encoding << /Type /Encoding /Differences [${all.map(g => `${g.code} /g${g.code}`).join(" ")}] >> /FirstChar 1 /LastChar ${all.length} /Widths [${all.map(g => g.w).join(" ")}] /ToUnicode ${cmap} 0 R /Resources << >> >>`)
  const codes = [...text].map(c => hex(glyphs.find(g => g.c === c)!.code)).join("")
  const contents = add(stream(`BT /F1 ${SIZE} Tf 1 0 0 1 72 700 Tm <${codes}> Tj ET`))
  const page = add(`<< /Type /Page /Parent PAGES /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R >>`)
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

it("Word 수학 글자(보조 평면) 글리프 하나를 ToUnicode 가 두 번 적었으면 한 번만 (\"10 𝜇𝜇L\" → \"10 𝜇L\")", async () => {
  const r = await parse(wordMathPdf("loading dye, 10 \u{1D707}L", "\u{1D707}"), { ocr: false } as never)
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /10 \u{1D707}L/u)
  assert.doesNotMatch(r.markdown, /\u{1D707}\u{1D707}/u)
})

it("글리프 둘로 찍은 같은 보조 평면 글자는 그대로 (\"𝜇𝜇\" 를 실제로 두 번 쓴 글)", async () => {
  const r = await parse(wordMathPdf("a \u{1D707}\u{1D707} b", "x"), { ocr: false } as never)
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /\u{1D707}\u{1D707}/u)
})
