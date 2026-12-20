/** 왼쪽 번호 열과 오른쪽 설명 — 번호 바로 뒤에 같은 줄 설명이 오고, 짧은 번호 목록은 들여쓰기 폭이 조금 달라도 목록이다 (#359) */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { FONT, ab, build, stream } from "./review63-pdf-helpers.js"

type Row = { size: number; text: string }
function pdf(top: number, x: number, rows: Row[], intro = ""): ArrayBuffer {
  const at = (px: number, y: number, size: number, t: string) => `BT /F1 ${size} Tf ${px} ${y} Td (${t.replace(/[()\\]/g, "\\$&")}) Tj ET\n`
  const body = (intro ? at(50, 720, 12, intro) : "") + rows.map((r, i) => at(50, 800 - top - 28 * i, r.size, `${i + 1})`) + at(x, 800 - top - 28 * i, r.size, r.text)).join("")
  return ab(build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", stream(Buffer.from(body)), FONT]))
}
const read = async (b: ArrayBuffer) => { const r = await parse(b, { ocr: false }); assert.ok(r.success); return { tables: r.blocks.filter(x => x.type === "table").length, lines: r.markdown.replace(/\\/g, "").replace(/\t/g, " ").split("\n").filter(l => l.trim()) } }
const notes = (n: number) => Array.from({ length: n }, (_, i) => ({ size: 8, text: `Note ${i + 1} explains the source and provides supporting details.` }))
const names = ["Service Alpha", "Service Bravo", "Service Charlie", "Service Delta"]

for (const [where, top, intro] of [["쪽 위", 80, ""], ["쪽 아래", 640, "Body text with references 1, 2, 3, 4."]] as const) {
  test(`번호 열에서 멀리 떨어진 설명도 번호 바로 뒤에 온다 (${where})`, async () => {
    const { lines } = await read(pdf(top, 180, notes(4), intro))
    for (let i = 1; i <= 4; i++) assert.ok(lines.some(l => l.includes(`${i}) Note ${i} explains`)), lines.join("\n"))
  })
}

for (const [where, top, intro] of [["쪽 위", 80, ""], ["쪽 아래", 640, "Body text with references 1, 2, 3, 4."]] as const) {
  test(`긴 설명은 표 후보가 아니라 layoutTables "keep" 도 같은 목록이다 (#387, ${where})`, async () => {
    const visual = await parse(pdf(top, 180, notes(4), intro), { ocr: false })
    const keep = await parse(pdf(top, 180, notes(4), intro), { ocr: false, layoutTables: "keep" })
    assert.ok(visual.success && keep.success)
    assert.equal(keep.markdown, visual.markdown)
    const items = keep.blocks.filter(b => b.type === "list").map(b => b.text)
    assert.deepEqual(items, notes(4).map((n, i) => `${i + 1})\t${n.text}`))
    assert.equal(keep.blocks.filter(b => b.type === "table").length, 0)
  })
}

/**
 * 번호 열 위에 두 열 머리글 한 줄(ID·Description)을 같은 왼끝에 둔 것. 괘선은 없다 (#407, 이슈 본문의 header.pdf 와 같은 자리).
 * o: idX 왼쪽 머리글 왼끝, gap 머리글과 첫 번호 사이, nums 번호, noHead 머리글 없음(list.pdf), grid 괘선(grid.pdf)
 */
function headed(headX: number, rows = 4, pitch = 18, o: { idX?: number; gap?: number; nums?: number[]; noHead?: boolean; grid?: boolean } = {}): ArrayBuffer {
  const at = (px: number, y: number, t: string) => `BT /F1 8 Tf ${px} ${y} Td (${t.replace(/[()\\]/g, "\\$&")}) Tj ET\n`
  const top = 762 + (o.gap ?? pitch) - pitch
  let body = o.noHead ? "" : at(o.idX ?? 50, top, "ID") + at(headX, top, "Description")
  for (let i = 1; i <= rows; i++) body += at(50, 762 - pitch * i, `${o.nums?.[i - 1] ?? i})`) + at(180, 762 - pitch * i, notes(rows)[i - 1]!.text)
  if (o.grid) {
    for (const x of [40, 160, 460]) body += `${x} 775 m ${x} 685 l S\n`
    for (let y = 775; y >= 685; y -= 18) body += `40 ${y} m 460 ${y} l S\n`
  }
  return ab(build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", stream(Buffer.from(body)), FONT]))
}

for (const layoutTables of ["visual", "keep"] as const) for (const [rows, pitch] of [[4, 18], [12, 18], [4, 28]] as const) {
  test(`두 열 머리글 아래 번호 열도 번호 바로 뒤에 설명이 온다 (#407, ${layoutTables}, ${rows}줄 ${pitch}pt)`, async () => {
    const r = await parse(headed(180, rows, pitch), { ocr: false, layoutTables })
    assert.ok(r.success)
    const lines = r.markdown.replace(/\\/g, "").replace(/\t/g, " ").split("\n").filter(l => l.trim())
    assert.equal(r.blocks.filter(b => b.type === "table").length, 0)
    assert.match(lines[0]!, /^ID\s+Description$/, lines.join("\n"))
    for (let i = 1; i <= rows; i++) assert.ok(lines.some(l => l.includes(`${i}) Note ${i} explains`)), lines.join("\n"))
  })
}

test("머리글 없는 번호 목록과 괘선 있는 표는 그대로다 (#407 list·grid)", async () => {
  const list = await parse(headed(180, 4, 18, { noHead: true }), { ocr: false, layoutTables: "keep" })
  assert.ok(list.success)
  assert.deepEqual(list.blocks.filter(b => b.type === "list").map(b => b.text), notes(4).map((n, i) => `${i + 1})\t${n.text}`))
  assert.equal(list.blocks.filter(b => b.type === "table").length, 0)
  const grid = await parse(headed(180, 4, 18, { grid: true }), { ocr: false, layoutTables: "keep" })
  assert.ok(grid.success)
  const tables = grid.blocks.filter(b => b.type === "table")
  assert.equal(tables.length, 1)
  assert.deepEqual(tables[0]!.table!.cells.map(row => row.map(c => c.text)), [["ID", "Description"], ...notes(4).map((n, i) => [`${i + 1})`, n.text])])
})

// 두 단 문서의 첫 줄일 수 있는 것: 머리글 왼끝이 아래 열과 어긋나거나, 머리글이 멀리 떨어졌거나, 번호가 이어지지 않으면 머리글을 번호 열에 넣지 않는다
for (const [kind, headX, o] of [
  ["오른쪽 머리글 왼끝이 설명과 어긋남", 300, {}],
  ["왼쪽 머리글 왼끝이 번호와 어긋남", 180, { idX: 100 }],
  ["머리글이 줄 간격 두 배보다 멀다", 180, { gap: 40 }],
  ["번호가 이어지지 않는다", 180, { nums: [1, 2, 4, 5] }],
] as const) {
  test(`두 열 머리글 판정은 열이 맞을 때만: ${kind} (#407)`, async () => {
    const r = await parse(headed(headX, 4, 18, o), { ocr: false })
    assert.ok(r.success)
    const lines = r.markdown.replace(/\\/g, "").replace(/\t/g, " ").split("\n").filter(l => l.trim())
    assert.ok(!lines.some(l => /\bID\b.*Description/.test(l)), lines.join("\n"))
    assert.ok(!lines.some(l => /\d\) Note \d explains/.test(l)), lines.join("\n"))
  })
}

test("번호가 열둘이어도 같다", async () => {
  const { lines } = await read(pdf(80, 180, notes(12)))
  for (let i = 1; i <= 12; i++) assert.ok(lines.some(l => l.includes(`${i}) Note ${i} explains`)), lines.join("\n"))
})

for (const x of [81, 81.5, 86]) for (const [kind, sizes] of [["같은 크기", [11, 11, 11, 11]], ["둘째 줄만 작음", [11, 8, 11, 11]]] as const) {
  test(`짧은 번호 목록은 들여쓰기 ${x} 에서도 목록 (${kind})`, async () => {
    const { tables, lines } = await read(pdf(120, x, names.map((text, i) => ({ size: sizes[i]!, text }))))
    assert.equal(tables, 0)
    assert.deepEqual(lines, names.map((t, i) => `- ${i + 1}) ${t}`))
  })
}
