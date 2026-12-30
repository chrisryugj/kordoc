/** 깨진 글자 시험의 PDF. 글자 코드·폭·ToUnicode·폰트 파일을 바꿔 가며 만든다 */
export const BODY = ["The body text layer on this page is intact and stays as it is.", "Population grows until the middle of the century in most regions.",
  "Regional shares change slowly over the coming decades everywhere."]
const hex = (n: number) => n.toString(16).padStart(4, "0").toUpperCase()

export const LOST = 0xfffd
export const digits = { "0": LOST, "7": LOST }
/** 첫 줄 위로 그은 선 */
export const INK = "72 661 m 144 667 l S"

/** 본문 세 줄(Helvetica) + Type0(Identity-H) 폰트 줄들. 글자 코드는 유니코드 값 그대로고 ToUnicode 는 map 으로 바꾼 것만 다르다(undefined 면 뺀다). last 는 마지막 줄 앞의 연산자.
 *  쪽은 모두 같은 내용이고 page 는 쪽 사전에 더할 항목, form 은 쪽마다 그리는 폼 /Fm 의 압축한 내용, loca 는 폰트 파일(TrueType)의 글리프 위치 */
export function pdf(lines: string[], map: Record<string, number | undefined>, width = 500, body = BODY, art = "", last = "", { pages = 1, page = "", form = "", loca = [] as number[] } = {}): Uint8Array {
  const used = [...new Set(lines.join(""))]
  const chars = used.filter(ch => !(ch in map) || map[ch] !== undefined).map(ch => `<${hex(ch.charCodeAt(0))}> <${hex(map[ch] ?? ch.charCodeAt(0))}>`)
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <0000> <FFFF> endcodespacerange ${chars.length} beginbfchar ${chars.join(" ")} endbfchar endcmap end end`
  const content = [form && "/Fm Do", art, ...body.map((t, i) => `BT /F1 12 Tf 72 ${760 - i * 20} Td (${t}) Tj ET`),
    ...lines.map((t, i) => `${i === lines.length - 1 ? last : ""} BT /F2 12 Tf 72 ${660 - i * 20} Td <${[...t].map(ch => hex(ch.charCodeAt(0))).join("")}> Tj ET`)].join("\n")
  const sheet = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ${page} /Resources << /Font << /F1 5 0 R /F2 6 0 R >> ${form && `/XObject << /Fm ${10 + pages} 0 R >>`} >> /Contents 4 0 R >>`
  const file = trueType(loca)
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${["3 0 R", ...Array.from({ length: pages - 1 }, (_, k) => `${11 + k} 0 R`)].join(" ")}] /Count ${pages} >>`, sheet,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 9 0 R >>",
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW ${width} >>`,
    "<< /Type /FontDescriptor /FontName /X /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80" + (loca.length ? " /FontFile2 10 0 R >>" : " >>"),
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`, `<< /Length ${file.length} /Length1 ${file.length} >>\nstream\n${file}\nendstream`,
    ...Array.from({ length: pages - 1 }, () => sheet),
    ...(form ? [`<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Filter /FlateDecode /Length ${form.length} >>\nstream\n${form}\nendstream`] : [])]
  let out = "%PDF-1.7\n"
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(p => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, "latin1"))
}

/** 글리프 위치(loca, 4바이트)와 head·maxp·hhea·hmtx·glyf 만 있는 TrueType. 빈 글리프는 위치가 다음 글리프와 같다 */
function trueType(loca: number[]): string {
  const u16 = (n: number) => String.fromCharCode(n >> 8 & 255, n & 255), u32 = (n: number) => u16(n >>> 16) + u16(n & 0xffff), n = loca.length - 1
  if (n < 1) return ""
  const box = u16(1) + u16(0) + u16(0) + u16(500) + u16(700) + u16(3) + u16(0) + "\x01\x01\x01\x01" + u16(0) + u16(500) + u16(0) + u16(0xfe0c) + u16(0) + u16(0) + u16(700) + u16(0)
  const tables: Array<[string, string]> = [["glyf", box.padEnd(loca[n]!, "\0")], ["head", u32(0x10000) + u32(0x10000) + u32(0) + u32(0x5f0f3cf5) + u16(0) + u16(1000) + "\0".repeat(16) + u16(0) + u16(0) + u16(1000) + u16(1000) + u16(0) + u16(8) + u16(2) + u16(1) + u16(0)],
    ["hhea", u32(0x10000) + u16(800) + u16(0xff38) + "\0".repeat(26) + u16(1)], ["hmtx", u16(280) + u16(0) + u16(0).repeat(n - 1)], ["loca", loca.map(u32).join("")], ["maxp", u32(0x10000) + u16(n) + "\0".repeat(26)]]
  let at = 12 + 16 * tables.length, dir = "", data = ""
  for (const [tag, t] of tables) { const body = t.padEnd(Math.ceil(t.length / 4) * 4, "\0"); dir += tag + u32(0) + u32(at) + u32(t.length); data += body; at += body.length }
  return u32(0x10000) + u16(tables.length) + u16(64) + u16(2) + u16(32) + dir + data
}
