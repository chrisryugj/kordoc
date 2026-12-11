// review61-docx-ragged-grid.test.ts 의 자식: node --import tsx 이파일 표수 첫행칸수 → {"ok","ms","maxRssMB","bytes"} 한 줄
import JSZip from "jszip"
import { parse } from "../src/index.js"

const tables = Number(process.argv[2]), wide = Number(process.argv[3])
const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`
const first = "<w:tr>" + Array.from({ length: wide }, (_, c) => cell(c === 0 ? "h" : "")).join("") + "</w:tr>"
const rest = Array.from({ length: 9999 }, () => "<w:tr>" + cell("x") + "</w:tr>").join("")
const body = Array.from({ length: tables }, () => `<w:tbl>${first}${rest}</w:tbl><w:p><w:r><w:t>사이</w:t></w:r></w:p>`).join("")
const z = new JSZip()
z.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
z.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
z.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)
const u8: Uint8Array = await z.generateAsync({ type: "uint8array", compression: "DEFLATE" })
const t0 = performance.now()
const r = await parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer)
console.log(JSON.stringify({ ok: r.success, ms: Math.round(performance.now() - t0), maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024), bytes: u8.length }))
