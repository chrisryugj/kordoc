/**
 * 패치 건너뜀 사유 코드(PatchSkip.reasonCode). 사유가 문장뿐이라 쓰는 쪽이 문장을 맞대어 옮겼다(앱 리뷰 12번).
 * 코드는 필수 필드라 코드 없는 경로는 타입 검사가 막는다. 여기서는 타입 검사가 못 보는 것을 고정한다:
 * 코드 목록과 문서 표가 같은지, 소스의 모든 건너뜀 자리가 목록의 코드를 쓰는지, 한 문장이 두 코드로 나가지 않는지, 실제 결과의 값.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx, parseHwpx, patchHwpx, patchHwp, PATCH_SKIP_CODES, type PatchSkip } from "../src/index.js"
import { HwpxSession } from "../src/roundtrip/session.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { paragraph, buildHwp } from "./fixtures/hwp5-patch-fixture.js"
import { call, withRoot } from "./review46-mcp.js"

const ROOT = join(import.meta.dirname, "..")
const CODES = new Set<string>(PATCH_SKIP_CODES)

/** 문서의 「건너뜀 사유 코드」 표 → [코드, 뜻] */
function docTable(file: string, heading: string): Array<[string, string]> {
  const text = readFileSync(join(ROOT, "docs", file), "utf-8")
  const at = text.indexOf(heading)
  assert.ok(at >= 0, `${file}: ${heading} 절이 없음`)
  const end = text.indexOf("\n## ", at)
  return [...text.slice(at, end < 0 ? undefined : end).matchAll(/^\| `([A-Z_]+)` \| (.+) \|$/gm)].map(m => [m[1], m[2]])
}

describe("사유 코드 목록 ↔ 문서", () => {
  it("코드는 겹치지 않고 대문자·밑줄 꼴", () => {
    assert.equal(CODES.size, PATCH_SKIP_CODES.length)
    for (const c of PATCH_SKIP_CODES) assert.match(c, /^[A-Z][A-Z_]*[A-Z]$/)
  })

  it("docs/usage.md 표의 코드·차례·뜻이 src/types.ts 의 목록·줄 주석과 같다", () => {
    const src = readFileSync(join(ROOT, "src", "types.ts"), "utf-8")
    const body = src.slice(src.indexOf("export const PATCH_SKIP_CODES = ["), src.indexOf("] as const\n\nexport type PatchSkipCode"))
    const listed = [...body.matchAll(/^  "([A-Z_]+)", \/\/ (.+)$/gm)].map(m => [m[1], m[2]])
    assert.deepEqual(listed.map(r => r[0]), [...PATCH_SKIP_CODES], "코드마다 한 줄 뜻(줄 주석)이 있어야 한다")
    assert.deepEqual(docTable("usage.md", "#### 건너뜀 사유 코드"), listed)
  })

  it("docs/usage-en.md 표의 코드·차례가 목록과 같다", () => {
    assert.deepEqual(docTable("usage-en.md", "#### Skip reason codes").map(r => r[0]), [...PATCH_SKIP_CODES])
  })
})

describe("소스의 모든 건너뜀 자리에 코드", () => {
  const dir = join(ROOT, "src", "roundtrip")
  const sources = readdirSync(dir).filter(f => f.endsWith(".ts")).map(f => ({ f, text: readFileSync(join(dir, f), "utf-8") }))
  // 문장 자리의 꼴: "문장"·`문장 ${값}`·상수 이름(SWAP_SKIP.notFound 포함)
  const TOK = String.raw`("(?:[^"\\]|\\.)*"|` + "`[^`]*`" + String.raw`|[A-Z][A-Z_]*(?:\.[a-zA-Z]+)?)`
  /** 코드와 문장이 나란히 적힌 자리: skip("CODE", 문장) · { reasonCode: "CODE", reason: 문장 } */
  const pairs: Array<{ f: string; code: string; tok: string }> = []
  for (const { f, text } of sources) {
    for (const m of text.matchAll(new RegExp(String.raw`\b(?:skip|cellSkip|note)\("([A-Z_]+)", ` + TOK, "g"))) pairs.push({ f, code: m[1], tok: m[2] })
    for (const m of text.matchAll(new RegExp(String.raw`reasonCode: "([A-Z_]+)"(?: as const)?, reason: ` + TOK, "g"))) pairs.push({ f, code: m[1], tok: m[2] })
  }

  it("건너뜀 도우미 호출의 첫 인자는 목록의 코드(또는 받은 코드를 그대로 넘김)", () => {
    let calls = 0
    for (const { f, text } of sources) {
      for (const m of text.matchAll(/\b(?:skip|cellSkip|note)\(([^,)]*)/g)) {
        calls++
        const first = m[1].trim()
        if (/^\w+\.reasonCode$/.test(first)) continue
        const code = /^"([A-Z_]+)"$/.exec(first)?.[1]
        assert.ok(code && CODES.has(code), `${f}: ${m[0]} 의 첫 인자가 사유 코드가 아님`)
      }
    }
    assert.ok(calls >= 130, `호출 ${calls}곳: 도우미 이름이 바뀌었으면 이 시험의 정규식도 맞춘다`)
  })

  it("reason 을 적는 객체에는 reasonCode 가 함께 있다", () => {
    for (const { f, text } of sources) {
      text.split("\n").forEach((line, i) => {
        // 타입 선언(reason: string·reason?: string)과 문장을 읽기만 하는 자리(s.reason)는 뺀다
        if (!/(?<![\w.])reason(?:: (?!string\b)|,)/.test(line)) return
        assert.ok(/reasonCode/.test(line) || /\.\.\.\w+/.test(line), `${f}:${i + 1} 코드 없이 사유 문장만 적음: ${line.trim().slice(0, 120)}`)
      })
    }
  })

  it("코드와 문장이 나란히 적힌 자리의 코드는 모두 목록에 있다", () => {
    assert.ok(pairs.length >= 240, `짝 ${pairs.length}곳`)
    for (const p of pairs) assert.ok(CODES.has(p.code), `${p.f}: ${p.code} 는 목록에 없는 코드`)
  })

  it("한 문장(상수 포함)은 한 코드로만 나간다", () => {
    // 상수 이름 → 문장. 상수로 적은 문장과 같은 글을 따로 적은 자리도 같은 코드여야 한다
    const constText = new Map<string, string>()
    for (const { text } of sources) {
      for (const m of text.matchAll(/^(?:export )?\s*const ([A-Z][A-Z_]*) = ("(?:[^"\\]|\\.)*")$/gm)) constText.set(m[1], m[2])
      for (const m of text.matchAll(/^  ([a-zA-Z]+): ("그림 교체: [^"]*"),$/gm)) constText.set(`SWAP_SKIP.${m[1]}`, m[2])
    }
    const byText = new Map<string, Set<string>>()
    for (const p of pairs) {
      const key = /^["`]/.test(p.tok) ? p.tok.replace(/^`|`$/g, '"') : constText.get(p.tok)
      assert.ok(key, `${p.f}: 상수 ${p.tok} 의 문장을 찾지 못함`)
      byText.set(key, (byText.get(key) ?? new Set()).add(p.code))
    }
    assert.ok(byText.size >= 120, `문장 ${byText.size}개`)
    const split = [...byText].filter(([, codes]) => codes.size > 1).map(([t, codes]) => `${t} → ${[...codes].join("·")}`)
    assert.deepEqual(split, [])
  })

  it("목록의 코드는 모두 소스에서 쓰인다", () => {
    const all = sources.map(s => s.text).join("\n")
    const unused = PATCH_SKIP_CODES.filter(c => !all.includes(`"${c}"`))
    assert.deepEqual(unused, [])
  })
})

describe("실제 결과의 reasonCode", () => {
  const MD = "첫 문단입니다\n\n둘째 문단입니다\n\n셋째 문단입니다"
  const EDITED = (md: string) => md.replace("둘째 문단입니다\n\n", "") + "\n\n넷째 문단입니다"
  const keepMd = async (data: Uint8Array) => (await parseHwpx(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, { layoutTables: "keep" })).markdown
  const codeOf = (skipped: PatchSkip[], reason: RegExp) => skipped.find(s => reason.test(s.reason))?.reasonCode
  const allListed = (skipped: PatchSkip[]) => { for (const s of skipped) assert.ok(CODES.has(s.reasonCode), JSON.stringify(s)) }

  it("patchHwpx: structure: false 의 블록 넣기·지우기", async () => {
    const src = new Uint8Array(await markdownToHwpx(MD))
    const r = await patchHwpx(src, EDITED(await keepMd(src)), { structure: false })
    allListed(r.skipped)
    // 문장은 종전 그대로, 코드가 더해진다
    assert.deepEqual(r.skipped.map(s => [s.reasonCode, s.reason]).sort(), [
      ["STRUCTURE_OFF_ADD", "블록 추가는 미지원 (structure: false)"],
      ["STRUCTURE_OFF_REMOVE", "블록 삭제는 미지원 (structure: false) — 원본 유지"],
    ])
  })

  it("patchHwpx: 표의 열 수를 바꾼 편집과 서식만 바꾼 편집", async () => {
    const src = new Uint8Array(await markdownToHwpx("본문 글입니다\n\n| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나 | 2 |"))
    const md = await keepMd(src)
    const wide = await patchHwpx(src, md.replace("| 가 | 1 |", "| 가 | 1 | 더 |"))
    allListed(wide.skipped)
    assert.equal(codeOf(wide.skipped, /열 수 변경은 미지원/), "TABLE_STRUCTURE", JSON.stringify(wide.skipped))
    const bold = await patchHwpx(src, md.replace("본문 글입니다", "**본문** 글입니다"))
    allListed(bold.skipped)
    assert.equal(codeOf(bold.skipped, /스타일 변경은 미지원/), "STYLE_ONLY", JSON.stringify(bold.skipped))
  })

  it("patchHwp: 본뜰 제목이 없는 새 제목", async () => {
    const hwp = buildHwp([paragraph("첫 번째 문단입니다"), paragraph("두 번째 문단입니다")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md + "\n\n## 새 절")
    allListed(r.skipped)
    assert.equal(codeOf(r.skipped, /^블록 추가/), "BLOCK_ADD_UNSUPPORTED", JSON.stringify(r.skipped))
  })

  it("세션: 범위 밖·중복·형식 오류와 편집 가능성 판정", async () => {
    const session = await HwpxSession.open(new Uint8Array(await markdownToHwpx("주민 복지 사업을 넓힙니다\n\n| 이름 | 값 |\n| --- | --- |\n| 가 | 1 |")))
    const para = session.blocks.findIndex(b => b.text?.includes("주민 복지"))
    const table = session.blocks.findIndex(b => b.type === "table")
    const r = await session.patchBlocks([
      { blockIndex: 9999, newText: "x" },
      { blockIndex: para, newText: "첫 번째 편집입니다." },
      { blockIndex: para, newText: "두 번째 편집은 무시됩니다." },
      { blockIndex: table, newText: "표에 newText 는 불가" },
      { blockIndex: table, cells: [{ row: 99, col: 0, text: "밖" }] },
    ])
    assert.deepEqual(r.skipped.map(s => s.reasonCode), ["BLOCK_OUT_OF_RANGE", "DUPLICATE_EDIT", "EDIT_FORMAT", "CELL_OUT_OF_RANGE"], JSON.stringify(r.skipped))
    assert.equal(r.skipped[0].reason, "블록 인덱스 범위 밖: 9999")
    const locked = session.capability(9999)
    assert.deepEqual([locked.capability, locked.reasonCode, locked.reason], ["locked", "BLOCK_OUT_OF_RANGE", "블록 인덱스 범위 밖"])
    assert.equal(session.capability(para).reasonCode, undefined)
  })

  it("MCP patch_document: 종전 글 줄은 그대로, 코드는 따로 한 줄에 같은 차례로", async () => {
    await withRoot(async root => {
      const src = join(root, "a.hwpx")
      const data = new Uint8Array(await markdownToHwpx(MD))
      writeFileSync(src, Buffer.from(data))
      const res = await call("patch_document", { file_path: src, edited_markdown: EDITED(await keepMd(data)), output_path: join(root, "b.hwpx"), structure: false })
      assert.ok(!res.isError, res.text)
      const lines = res.text.split("\n")
      const skips = lines.filter(l => l.startsWith("  - "))
      const remove = skips.indexOf("  - 블록 삭제는 미지원 (structure: false) — 원본 유지 — 둘째 문단입니다")
      const add = skips.indexOf("  - 블록 추가는 미지원 (structure: false) — 넷째 문단입니다")
      assert.ok(remove >= 0 && add >= 0, res.text)
      const codeLine = lines.find(l => l.startsWith("사유 코드(위 차례): "))
      assert.ok(codeLine, res.text)
      const codes = codeLine.slice("사유 코드(위 차례): ".length).split(", ")
      assert.equal(codes.length, skips.length)
      assert.equal(codes[remove], "STRUCTURE_OFF_REMOVE")
      assert.equal(codes[add], "STRUCTURE_OFF_ADD")
      // 코드 줄은 미적용 줄 바로 다음
      assert.equal(lines.indexOf(codeLine), lines.indexOf(skips[skips.length - 1]) + 1)
    })
  })

  it("CLI patch --json: skipped 항목에 reasonCode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "patch-skip-code-"))
    const src = join(dir, "원본.hwpx"), edited = join(dir, "편집.md")
    const data = new Uint8Array(await markdownToHwpx(MD))
    writeFileSync(src, Buffer.from(data))
    writeFileSync(edited, EDITED(await keepMd(data)))
    let out: string
    // 건너뜀이 있으면 종료 코드 2: 그때도 stdout 의 JSON 을 읽는다
    try { out = execFileSync(process.execPath, ["--import", "tsx", join(ROOT, "src", "cli.ts"), "patch", src, edited, "-o", join(dir, "결과.hwpx"), "--no-structure", "--json", "--silent"], { cwd: import.meta.dirname, stdio: "pipe", encoding: "utf-8" }) }
    catch (e: any) { out = String(e.stdout) }
    const json = JSON.parse(out) as { skipped: PatchSkip[] }
    assert.deepEqual(json.skipped.map(s => s.reasonCode).sort(), ["STRUCTURE_OFF_ADD", "STRUCTURE_OFF_REMOVE"], out)
  })
})
