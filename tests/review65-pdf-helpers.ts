/**
 * 65차 PDF 시험의 PDF 짓기 도구: 글자마다 CID = 유니코드 값인 Type0 글꼴(한글 1em, 라틴·숫자 0.6em, ToUnicode 포함)로 글·선 격자 표를 그린다.
 * 외부 글꼴 없음
 */
export interface PageSpec { w?: number; h?: number; rotate?: number; content: string; annots?: string[]; box?: number[] }
const hex = (s: string) => [...s].map(c => c.codePointAt(0)!.toString(16).padStart(4, "0")).join("")
export const width = (s: string, size: number) => [...s].reduce((n, c) => n + (c.codePointAt(0)! < 0x2000 ? 0.6 : 1), 0) * size
/** q: true 면 q … Q 로 감싼다(대부분 편집기), false 면 BT … ET 만(ReportLab·fpdf 꼴) */
export const text = (x: number, y: number, s: string, size = 10, q = true) =>
  `${q ? "q " : ""}BT /F1 ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td <${hex(s)}> Tj ET${q ? " Q" : ""}\n`
export const line = (x1: number, y1: number, x2: number, y2: number) => `${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S\n`
export interface Cell { t: string[]; al?: "l" | "c" | "r" }
/** 한 줄 칸들 */
export const cells = (row: string[], al: Cell["al"] = "c"): Cell[] => row.map(s => ({ t: [s], al }))

/** 선 격자 표. 행마다 칸 글줄, 돌려주는 값은 [내용, 아랫변 y] */
export function grid(x0: number, top: number, cws: number[], rows: Cell[][], o: { size?: number; lead?: number; pad?: number; q?: boolean } = {}): [string, number] {
  const size = o.size ?? 10, lead = o.lead ?? size * 1.5, pad = o.pad ?? 5, xs = [x0]
  for (const w of cws) xs.push(xs[xs.length - 1]! + w)
  let y = top, lines = "", texts = ""
  for (const r of rows) {
    const h = Math.max(1, ...r.map(c => c.t.length)) * lead + 6
    lines += line(xs[0]!, y, xs[xs.length - 1]!, y)
    r.forEach((c, k) => c.t.forEach((s, i) => {
      const w = width(s, size), x = c.al === "r" ? xs[k + 1]! - pad - w : c.al === "c" ? (xs[k]! + xs[k + 1]! - w) / 2 : xs[k]! + pad
      if (s) texts += text(x, y - 3 - lead * (i + 1) + (lead - size) / 2 + size * 0.2, s, size, o.q ?? true)
    }))
    for (const x of xs) lines += line(x, y, x, y - h)
    y -= h
  }
  return [lines + line(xs[0]!, y, xs[xs.length - 1]!, y) + texts, y]
}

export function makePdf(pages: PageSpec[], acroForm = false): ArrayBuffer {
  const used = new Set<number>()
  for (const p of pages) for (const m of p.content.matchAll(/<([0-9a-f]+)> Tj/g)) for (let i = 0; i < m[1]!.length; i += 4) used.add(parseInt(m[1]!.slice(i, i + 4), 16))
  const codes = [...used].sort((a, b) => a - b), h4 = (n: number) => n.toString(16).padStart(4, "0")
  let maps = ""
  for (let i = 0; i < codes.length; i += 100) {
    const part = codes.slice(i, i + 100)
    maps += `${part.length} beginbfchar\n${part.map(c => `<${h4(c)}> <${h4(c)}>`).join("\n")}\nendbfchar\n`
  }
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange\n${maps}endcmap end end`
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s, "latin1")} >>\nstream\n${s}\nendstream`
  const objs: string[] = [], add = (s: string) => objs.push(s)
  const fixed = 6, annotCount = pages.reduce((n, p) => n + (p.annots?.length ?? 0), 0)
  const pageNo = (i: number) => fixed + 1 + i * 2, annotBase = fixed + pages.length * 2 + 1
  const fields = Array.from({ length: annotCount }, (_, k) => `${annotBase + k} 0 R`).join(" ")
  add(`<< /Type /Catalog /Pages 2 0 R${acroForm ? ` /AcroForm << /Fields [${fields}] /NeedAppearances true /DA (/F1 10 Tf 0 g) >>` : ""} >>`)
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageNo(i)} 0 R`).join(" ")}] >>`)
  add(`<< /Type /Font /Subtype /Type0 /BaseFont /Repro /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 6 0 R >>`)
  add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Repro /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 5 0 R /DW 1000 /W [0 [${Array(0x2000).fill(600).join(" ")}]] >>`)
  add(`<< /Type /FontDescriptor /FontName /Repro /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>`)
  add(stream(cmap))
  let a = annotBase
  for (const [i, p] of pages.entries()) {
    const an = (p.annots ?? []).map(() => `${a++} 0 R`).join(" ")
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [${(p.box ?? [0, 0, p.w ?? 595, p.h ?? 842]).join(" ")}]${p.rotate ? ` /Rotate ${p.rotate}` : ""} /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNo(i) + 1} 0 R${an ? ` /Annots [${an}]` : ""} >>`)
    add(stream(`0.5 w\n${p.content}`))
  }
  for (const p of pages) for (const s of p.annots ?? []) add(s)
  let out = "%PDF-1.7\n"
  const off: number[] = []
  objs.forEach((o, k) => { off.push(Buffer.byteLength(out, "latin1")); out += `${k + 1} 0 obj\n${o}\nendobj\n` })
  const x = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`
  const b = Buffer.from(out, "latin1")
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
