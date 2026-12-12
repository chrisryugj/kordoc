/**
 * 63차 PDF 엔진 시험의 PDF 짓기 도구: 상호 참조 표 PDF, 객체 스트림 + 상호 참조 스트림 PDF, LZW 부호화
 */
import { deflateSync } from "node:zlib"

export const HELLO = "BT /F1 12 Tf 72 720 Td (Hello world) Tj ET\n"
export const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
export const page = (extra = "", contents = "4 0 R") =>
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${extra} /Resources << /Font << /F1 5 0 R >> >> /Contents ${contents} >>`

/** 1부터 번호를 매긴 객체들 → 상호 참조 표 PDF. startxref 를 어긋나게 하면 엔진이 파일을 훑어 객체를 찾는다 */
export function build(objs: Array<string | Buffer>, opts: { brokenXref?: boolean } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")]
  const offs: number[] = []
  let len = parts[0]!.length
  objs.forEach((o, i) => {
    offs.push(len)
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o, "latin1"), Buffer.from("\nendobj\n")])
    parts.push(b)
    len += b.length
  })
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) x += `${String(o).padStart(10, "0")} 00000 n \n`
  x += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${opts.brokenXref ? 9 : len}\n%%EOF\n`
  parts.push(Buffer.from(x))
  return Buffer.concat(parts)
}

/** 스트림 객체 본문. filters 는 바깥(마지막에 건 것)부터가 아니라 /Filter 배열 순서(먼저 풀 것부터) */
export function stream(data: Buffer, filters: string[] = [], dict = ""): Buffer {
  const f = filters.length === 0 ? "" : filters.length === 1 ? `/Filter /${filters[0]} ` : `/Filter [${filters.map(x => "/" + x).join(" ")}] `
  return Buffer.concat([Buffer.from(`<< ${dict}${dict ? " " : ""}${f}/Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream")])
}

/**
 * 객체 스트림 PDF: plain 은 보통 객체(번호 → 본문), packed 는 객체 스트림 안에 넣을 객체(번호 → 본문, 사전·배열만).
 * 객체 스트림 데이터는 FlateDecode 로 압축하고 padding 바이트만큼 공백을 덧붙인다(풀린 크기를 키우는 시험용). 상호 참조는 스트림으로
 */
export function buildObjStm(plain: Map<number, string | Buffer>, packed: Map<number, string>, padding = 0): Buffer {
  const nums = [...plain.keys(), ...packed.keys()]
  const stmNum = Math.max(...nums) + 1, xrefNum = stmNum + 1
  let head = "", body = ""
  for (const [n, s] of packed) { head += `${n} ${body.length} `; body += s + "\n" }
  const raw = Buffer.concat([Buffer.from(head + body, "latin1"), Buffer.alloc(padding, 0x20)])
  const objStm = stream(deflateSync(raw), ["FlateDecode"], `/Type /ObjStm /N ${packed.size} /First ${head.length}`)
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")]
  let len = parts[0]!.length
  const offs = new Map<number, number>()
  const put = (n: number, b: string | Buffer) => {
    offs.set(n, len)
    const o = Buffer.concat([Buffer.from(`${n} 0 obj\n`), Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"), Buffer.from("\nendobj\n")])
    parts.push(o)
    len += o.length
  }
  for (const [n, b] of plain) put(n, b)
  put(stmNum, objStm)
  // 상호 참조 스트림: W [1 4 2]. 0 빈 자리, 1 보통 객체(자리), 2 객체 스트림 안(스트림 번호, 차례)
  const size = xrefNum + 1
  const rows = Buffer.alloc(size * 7)
  const packedIdx = new Map([...packed.keys()].map((n, i) => [n, i]))
  offs.set(xrefNum, len)
  for (let n = 0; n < size; n++) {
    const at = n * 7
    if (offs.has(n)) { rows[at] = 1; rows.writeUInt32BE(offs.get(n)!, at + 1) }
    else if (packedIdx.has(n)) { rows[at] = 2; rows.writeUInt32BE(stmNum, at + 1); rows.writeUInt16BE(packedIdx.get(n)!, at + 5) }
  }
  const xref = stream(rows, [], `/Type /XRef /Size ${size} /W [1 4 2] /Root 1 0 R`)
  parts.push(Buffer.from(`${xrefNum} 0 obj\n`), xref, Buffer.from(`\nendobj\nstartxref\n${len}\n%%EOF\n`))
  return Buffer.concat(parts)
}

/**
 * 한 바이트를 total 바이트 넘게 되풀이한 내용의 LZW 부호(EarlyChange 1, 큰 부호 먼저 쓰는 비트 순서).
 * 표가 찰 때까지 앞 항목 + 그 바이트로 늘어나는 부호(길이 2, 3, …)를 쓰고, 그 뒤로는 가장 긴 항목(3,839바이트)을 되풀이한다
 */
export function lzwRun(byte: number, total: number): Buffer {
  const out: number[] = []
  let acc = 0, nbits = 0
  const put = (code: number, width: number) => {
    acc = (acc << width) | code
    nbits += width
    while (nbits >= 8) { out.push((acc >>> (nbits - 8)) & 0xff); nbits -= 8; acc &= (1 << nbits) - 1 }
  }
  const width = (entries: number) => { const a = entries + 1; return a >= 2048 ? 12 : a >= 1024 ? 11 : a >= 512 ? 10 : 9 }
  let entries = 258, decoded = 1
  put(byte, width(entries))
  while (entries < 4096 && decoded < total) { decoded += entries - 256; put(entries, width(entries)); entries++ }
  while (decoded < total) { decoded += 4095 - 256; put(4095, width(entries)) }
  put(257, width(entries))
  if (nbits) out.push((acc << (8 - nbits)) & 0xff)
  return Buffer.from(out)
}

export const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
type Warned = { warnings?: Array<{ code?: string; message: string; page?: number }> }
export const partial = (r: Warned, re: RegExp) => (r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && re.test(w.message))
export const failedPages = (r: Warned) => (r.warnings ?? []).filter(w => /파싱 실패/.test(w.message)).map(w => w.message)
