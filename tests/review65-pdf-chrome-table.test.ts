/** 65차 pdf-chrome-1: 맥 크롬에서 인쇄한 웹 표의 이웃 칸 글이 한 낱말로 합쳐지던 것 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/**
 * 맥 크롬이 웹 화면을 인쇄한 꼴: 시스템 글꼴이 Type3 로 나오고 빈칸 글리프를 ToUnicode 에 U+0001 로 적는다. 글은 칸마다 한 묶음, 괘선은 가는 채움 사각형.
 * 한글은 F1(1em), 빈칸·숫자·기호는 F2(0.55em)
 */
function chromePdf(texts: Array<[number, number, string]>, rules: number[][]): Uint8Array {
  const SIZE = 12, chars = [...new Set(texts.flatMap(t => [...t[2]]))]
  const f1 = chars.filter(c => /[가-힣]/.test(c)).map((c, i) => ({ c, code: i + 2, w: 1000 }))
  const f2 = [{ c: "\u0001", code: 1, w: 250 }, ...chars.filter(c => !/[가-힣 ]/.test(c)).map((c, i) => ({ c, code: i + 2, w: 550 }))]
  const hex = (n: number, k = 2) => n.toString(16).padStart(k, "0")
  const objs: string[] = [], add = (s: string) => { objs.push(s); return objs.length }
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s, "latin1")} >>\nstream\n${s}\nendstream`
  const font = (glyphs: typeof f1) => {
    const procs = glyphs.map(g => add(stream(g.c === "\u0001" ? `${g.w} 0 d0` : `${g.w} 0 0 0 ${g.w - 100} 800 d1 0 0 ${g.w - 100} 800 re f`)))
    const cmap = add(stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${glyphs.length} beginbfchar\n${glyphs.map(g => `<${hex(g.code)}> <${hex(g.c.codePointAt(0)!, 4)}>`).join("\n")}\nendbfchar endcmap end end`))
    const first = glyphs[0]!.code, last = glyphs[glyphs.length - 1]!.code
    return add(`<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << ${glyphs.map((g, i) => `/g${g.code} ${procs[i]} 0 R`).join(" ")} >> /Encoding << /Type /Encoding /Differences [${glyphs.map(g => `${g.code} /g${g.code}`).join(" ")}] >> /FirstChar ${first} /LastChar ${last} /Widths [${glyphs.map(g => g.w).join(" ")}] /ToUnicode ${cmap} 0 R /Resources << >> >>`)
  }
  const F1 = font(f1), F2 = font(f2)
  let body = rules.map(r => `${r.join(" ")} re f\n`).join("") + "BT\n"
  for (const [x0, y, s] of texts) {
    let x = x0
    for (const run of s.match(/[가-힣]+|[^가-힣]+/g) ?? []) {
      const han = /[가-힣]/.test(run), codes = [...run].map(c => (han ? f1 : f2).find(g => g.c === (c === " " ? "\u0001" : c))!)
      body += `/${han ? "F1" : "F2"} ${SIZE} Tf 1 0 0 1 ${x.toFixed(2)} ${y} Tm <${codes.map(g => hex(g.code)).join("")}> Tj\n`
      x += codes.reduce((n, g) => n + g.w, 0) / 1000 * SIZE
    }
  }
  const contents = add(stream(body + "ET")), page = objs.length + 1
  add(`<< /Type /Page /Parent ${page + 1} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${F1} 0 R /F2 ${F2} 0 R >> >> /Contents ${contents} 0 R >>`)
  add(`<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`)
  add(`<< /Type /Catalog /Pages ${page + 1} 0 R >>`)
  let pdf = "%PDF-1.4\n"
  const off = objs.map((o, i) => { const at = Buffer.byteLength(pdf, "latin1"); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at })
  const x = Buffer.byteLength(pdf, "latin1")
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root ${page + 2} 0 R >>\nstartxref\n${x}\n%%EOF\n`
  return new Uint8Array(Buffer.from(pdf, "latin1"))
}

for (const pad of [2, 5]) it(`웹 표의 칸 여백 ${pad}pt: 칸마다 제 값`, async () => {
  const rows = [["부서", "예산액", "집행액", "비고"], ["건설과", "12,345,678", "11,900,000", "3"], ["합계", "111,111,110", "110,000,250", "5"]]
  const width = (s: string) => [...s].reduce((n, c) => n + (/[가-힣]/.test(c) ? 12 : 6.6), 0)
  const cols = rows[0].map((_, k) => Math.max(...rows.map(r => width(r[k]))) + 2 * pad), xs = cols.reduce((a, w) => [...a, a[a.length - 1] + w], [72])
  const top = 700, rh = 22, rules: number[][] = [], texts: Array<[number, number, string]> = [[72, 730, "부서별 집행 현황"]]
  for (let i = 0; i <= rows.length; i++) rules.push([72, top - i * rh, xs[4] - 72, 0.75])
  for (const x of xs) rules.push([x, top - rows.length * rh, 0.75, rows.length * rh])
  rows.forEach((r, i) => r.forEach((s, k) => texts.push([xs[k + 1] - pad - width(s), top - i * rh - 15, s])))
  const r = await parse(chromePdf(texts, rules), { ocr: false } as never)
  assert.ok(r.success)
  assert.deepEqual(r.blocks.find(b => b.table)?.table!.cells.map(x => x.map(c => c.text)), rows)
})

it("표 밖에서 0.8em 띄워 놓은 세 값은 붙이지 않는다", async () => {
  const r = await parse(chromePdf([[72, 700, "접수번호"], [72 + 48 + 10, 700, "1234"], [72 + 48 + 10 + 26.4 + 10, 700, "56건"]], []), { ocr: false } as never)
  assert.ok(r.success)
  assert.equal(r.markdown.replace(/\s+/g, " "), "접수번호 1234 56건")
})
