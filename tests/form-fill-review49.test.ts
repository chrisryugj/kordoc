/**
 * 49차 리뷰 양식 채우기 결함 (합성 서식만).
 *  F1 값의 U+FFFE·U+FFFF·짝 없는 대리 쌍이 섹션 XML 을 깨뜨렸다 (표 칸·누름틀)
 *  F2 칸이 모두 이름표인 행("구분 | 위원장 | 위원 | 간사")에서 "위원" 값이 옆 머리 "간사" 칸을 덮었다
 *  F3 두 키가 같은 칸을 쓰면 앞 값은 사라지는데 둘 다 채웠다고 보고했다
 *  F4 IR 경로가 첫 행이 전부 라벨이고 둘째 행이 라벨로 시작하는 표에서 열 머리 칸을 덮었다
 *  F5 값 칸의 "(서명 또는 인)"·단위 "mm"·칸 안 이름표 "성 명:" 을 통째로 지웠다
 *  F6 extractFormSchema 가 가로 병합 이름표의 값을 병합에 덮인 빈 자리로 읽었다
 *  F7 엔티티가 든 문단을 채우면 굵게가 사라졌다
 *  F8 어노테이션 빈칸의 반각 ":" 가 전각 "：" 로 바뀌었다
 *  F9 IR 경로가 값의 글자 "<u>"·"$" 를 표지로 읽었다
 *  F10·F11 resolveUnmatched·fillPlan 이 키·칸 수의 제곱 시간이었다
 *  F12 숫자 값은 칸이 있어도 unmatched, null 값은 뜻 없는 오류였다
 *  F13 CLI fill -o 가 입력 파일과 같으면 원본을 덮었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, parse, fillForm, fillHwpx, fillFormFields, extractFormSchema, readBuiltinTemplate, resolveBuiltinTemplate } from "../src/index.js"
import { normalizeValues, resolveUnmatched, fillPlan } from "../src/form/match.js"
import { escapeXmlText } from "../src/roundtrip/source-map.js"
import type { IRBlock, IRTable } from "../src/types.js"
import { budget } from "./time-budget.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const KEEP = { layoutTables: "keep", keepTrailingEmptyCols: true } as const

async function sections(buf: ArrayBuffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf)
  const names = Object.keys(zip.files).filter(n => /section\d+\.xml$/i.test(n)).sort()
  return (await Promise.all(names.map(n => zip.file(n)!.async("text")))).join("\n")
}

/** XML 1.0 이 받지 않는 글자 */
const ILLEGAL = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

async function tables(buf: ArrayBuffer | Uint8Array): Promise<IRTable[]> {
  const r = await parse(Buffer.from(buf as ArrayBuffer), KEEP)
  assert.ok(r.success)
  const out: IRTable[] = []
  const walk = (bs: IRBlock[]) => { for (const b of bs) if (b.table) { out.push(b.table); for (const row of b.table.cells) for (const c of row) if (c.blocks) walk(c.blocks) } }
  walk(r.blocks)
  return out
}
const rowText = (t: IRTable, r: number) => t.cells[r].map(c => c.text)

const COMMITTEE = "| 구분 | 위원장 | 위원 | 간사 |\n| --- | --- | --- | --- |\n| 성명 | 김철수 | 이영희 | 박민수 |\n| 직위 | 국장 | 과장 | 주무관 |\n"
const TOTAL = "| 구분 | 종전 | 변경 |\n| --- | --- | --- |\n| 합계 |  |  |\n| 대형 |  |  |\n"

describe("49차 리뷰: 양식 채우기", () => {
  it("F1 값의 U+FFFE·U+FFFF·짝 없는 대리 쌍을 지워 섹션 XML 이 XML 1.0 을 지킨다 (표 칸·누름틀)", async () => {
    assert.equal(escapeXmlText("가\uFFFF나\uFFFE다\uD800라\uDC00마😀"), "가나다라마😀")
    const form = await markdownToHwpx("| 성명 |  |\n| --- | --- |\n| 주소 |  |\n")
    const r = await fillHwpx(form, { 성명: "홍길동\uFFFF", 주소: "서울\uFFFE\uD83D" })
    assert.equal(r.filled.length, 2)
    assert.doesNotMatch(await sections(r.buffer), ILLEGAL)
    const gian = await fillHwpx(readBuiltinTemplate(resolveBuiltinTemplate("gian")!), { 제목: "계획 보고\uFFFE" })
    assert.equal(gian.filled.length, 1)
    assert.doesNotMatch(await sections(gian.buffer), ILLEGAL)
  })

  it("F2 칸이 모두 이름표인 첫 행의 옆 머리 칸을 덮지 않고 그 열 아래 칸에 쓴다 (두 경로)", async () => {
    const form = await markdownToHwpx(COMMITTEE)
    const hx = await fillHwpx(form, { 위원: "홍길동" })
    const t = (await tables(hx.buffer))[0]
    assert.deepEqual(rowText(t, 0), ["구분", "위원장", "위원", "간사"])
    assert.equal(t.cells[1][2].text, "홍길동")
    assert.deepEqual(hx.filled.map(f => f.target), [{ table: 0, row: 1, col: 2 }])
    const p = await parse(Buffer.from(form), KEEP)
    assert.ok(p.success)
    const ir = fillFormFields(p.blocks, { 위원: "홍길동" })
    const it0 = ir.blocks.find(b => b.table)!.table!
    assert.deepEqual(rowText(it0, 0), ["구분", "위원장", "위원", "간사"])
    assert.equal(it0.cells[1][2].text, "홍길동")
  })

  it("F2 표 가운데 이름표만 있는 행은 옆 칸 대신 넓은 이름표 칸 안에 쓴다", async () => {
    const form = await markdownToHwpx("<table><tr><td>번호</td><td colspan=\"4\"></td></tr><tr><td rowspan=\"2\">신청인</td><td colspan=\"2\">상호(법인명)</td><td colspan=\"2\">업종(종목)</td></tr><tr><td colspan=\"2\">소재지</td><td colspan=\"2\"></td></tr></table>")
    const hx = await fillHwpx(form, { "상호(법인명)": "곰돌이상회" })
    const t = (await tables(hx.buffer))[0]
    assert.equal(t.cells[1][1].text, "상호(법인명) 곰돌이상회")
    assert.equal(t.cells[1][3].text, "업종(종목)")
  })

  it("F2 짧은 한글 값이 든 \"이름표 | 값\" 짝 행은 그대로 다시 채운다 (견본 값·채운 결과 다시 채우기)", async () => {
    const blank = await markdownToHwpx("<table><tr><td>성명</td><td></td><td>직위</td><td></td></tr><tr><td rowspan=\"2\">신청인</td><td>성 명</td><td></td></tr><tr><td>주소</td><td></td></tr></table>")
    const once = await fillHwpx(blank, { 성명: ["홍길동", "이영희"], 직위: "주무관", 주소: "서울" })
    const twice = await fillHwpx(once.buffer, { 성명: ["김철수", "박민수"], 직위: "팀장" })
    assert.deepEqual(twice.unmatched, [])
    const t = (await tables(twice.buffer))[0]
    assert.deepEqual(rowText(t, 0), ["성명", "김철수", "직위", "팀장"])
    assert.equal(t.cells[1][2].text, "박민수")
    const p = await parse(Buffer.from(once.buffer), KEEP)
    assert.ok(p.success)
    const ir = fillFormFields(p.blocks, { 성명: ["김철수", "박민수"], 직위: "팀장" })
    assert.deepEqual(ir.unmatched, [])
    assert.deepEqual(rowText(ir.blocks.find(b => b.table)!.table!, 0), ["성명", "김철수", "직위", "팀장"])
  })

  it("F3 같은 칸을 뒤 키가 다시 쓰면 앞 키는 filled 에서 빠지고 unmatched·경고로 (두 경로)", async () => {
    const form = await markdownToHwpx(TOTAL)
    const hx = await fillHwpx(form, { 합계: "10", 종전: "7" })
    const t = (await tables(hx.buffer))[0]
    assert.equal(t.cells[1][1].text, "7")
    assert.deepEqual(hx.filled.map(f => f.key), ["종전"])
    assert.deepEqual(hx.unmatched, ["합계"])
    assert.ok(hx.warnings?.some(w => w.includes("\"합계\"") && w.includes("\"종전\"")), JSON.stringify(hx.warnings))
    const p = await parse(Buffer.from(form), KEEP)
    assert.ok(p.success)
    const ir = fillFormFields(p.blocks, { 합계: "10", 종전: "7" })
    assert.deepEqual(ir.filled.map(f => f.key), ["종전"])
    assert.deepEqual(ir.unmatched, ["합계"])
    assert.ok(ir.warnings?.some(w => w.includes("\"합계\"")))
    // 같은 키가 같은 값을 다시 쓴 것은 잃은 것이 없다
    const same = await fillHwpx(form, { 합계: "10" })
    assert.deepEqual(same.unmatched, [])
  })

  it("F4 IR 경로도 첫 행 열 머리 칸을 덮지 않고 fillHwpx 와 같은 칸에 쓴다", async () => {
    const form = await markdownToHwpx(TOTAL)
    const p = await parse(Buffer.from(form), KEEP)
    assert.ok(p.success)
    const ir = fillFormFields(p.blocks, { 종전: "7" })
    const hx = await fillHwpx(form, { 종전: "7" })
    assert.deepEqual(rowText(ir.blocks.find(b => b.table)!.table!, 0), ["구분", "종전", "변경"])
    assert.deepEqual(ir.filled.map(f => f.target), hx.filled.map(f => f.target))
  })

  it("F5 값 칸 끝의 날인·단위와 칸 안 이름표는 두고 값을 적는다 (두 경로)", async () => {
    const form = await markdownToHwpx("<table><tr><td>성명</td><td>(서명 또는 인)</td></tr><tr><td>길이</td><td>mm</td></tr>"
      + "<tr><td>대표자</td><td>성    명:      (서명 또는 인)</td></tr><tr><td>금액</td><td>        원</td></tr><tr><td>대리인</td><td>(한자:              )</td></tr></table>")
    const values = { 성명: "홍길동", 길이: "4500", 대표자: "김철수", 금액: "10,000", 대리인: "박철수" }
    const t = (await tables((await fillHwpx(form, values)).buffer))[0]
    assert.deepEqual(t.cells.map(r => r[1].text), ["홍길동 (서명 또는 인)", "4500 mm", "성 명: 김철수 (서명 또는 인)", "10,000 원", "박철수 (한자: )"])
    const p = await parse(Buffer.from(form), KEEP)
    assert.ok(p.success)
    const ir = fillFormFields(p.blocks, values).blocks.find(b => b.table)!.table!
    assert.deepEqual(ir.cells.map(r => r[1].text.replace(/\s+/g, " ")), ["홍길동 (서명 또는 인)", "4500 mm", "성 명: 김철수 (서명 또는 인)", "10,000 원", "박철수 (한자: )"])
    // 다시 채우면 앞 값만 바뀐다
    const again = (await tables((await fillHwpx((await fillHwpx(form, values)).buffer, { 성명: "이영희", 길이: "4600" })).buffer))[0]
    assert.deepEqual(again.cells.slice(0, 2).map(r => r[1].text), ["이영희 (서명 또는 인)", "4600 mm"])
    // 값에 인쇄된 단위가 붙어 와도 단위는 한 번만
    const unit = (await tables((await fillHwpx(form, { 금액: "50,000원", 길이: "4500 mm" })).buffer))[0]
    assert.deepEqual([unit.cells[1][1].text, unit.cells[3][1].text], ["4500 mm", "50,000 원"])
  })

  it("F6 extractFormSchema 는 가로 병합 이름표의 값을 병합 범위 다음 칸에서 읽는다 (채우기와 같은 칸)", async () => {
    const form = await markdownToHwpx("<table><tr><td colspan=\"2\">대표자</td><td>성 명: (서명 또는 인)</td></tr><tr><td>주소</td><td colspan=\"2\"></td></tr></table>")
    const p = await parse(Buffer.from(form), KEEP)
    assert.ok(p.success)
    const field = extractFormSchema(p.blocks).fields.find(f => f.label === "대표자")!
    assert.equal(field.value, "성 명: (서명 또는 인)")
    assert.equal(field.empty, false)
    assert.equal((await fillHwpx(form, { 대표자: "홍길동" })).filled[0].target!.col, 2)
  })

  it("F7 엔티티가 든 문단을 채워도 다른 run 의 굵게가 남는다", async () => {
    const form = await markdownToHwpx("R&D 과제 **책임자** 성명: \n")
    const r = await fillHwpx(form, { 성명: "홍길동" })
    const md = (await parse(Buffer.from(r.buffer), KEEP)).markdown
    assert.match(md, /R&D 과제 \*\*책임자\*\* 성명: 홍길동/)
  })

  it("F8 어노테이션 빈칸의 쌍점은 인쇄된 그대로 둔다", async () => {
    const half = await markdownToHwpx("| 신청인 | 홍길동 (한자:        ) |\n| --- | --- |\n| 주소 |  |\n")
    const full = await markdownToHwpx("| 신청인 | 홍길동 (한자：        ) |\n| --- | --- |\n| 주소 |  |\n")
    assert.match((await parse(Buffer.from((await fillHwpx(half, { 한자: "洪吉童" })).buffer), KEEP)).markdown, /\(한자: 洪吉童\)/)
    assert.match((await parse(Buffer.from((await fillHwpx(full, { 한자: "洪吉童" })).buffer), KEEP)).markdown, /\(한자：洪吉童\)/)
  })

  it("F9 IR 경로는 값의 글자 \"<u>\"·\"$\" 를 IR 규약으로 담아 글 그대로 낸다", async () => {
    const form = Buffer.from(await markdownToHwpx("| 성명 |  |\n| --- | --- |\n| 주소 |  |\n\n비고: \n"))
    const values = { 주소: "A <u>밑</u> B", 성명: "$5 와 $6", 비고: "<sup>위</sup>" }
    const hx = await fillForm(form, values, "hwpx")
    const t = (await tables(hx.output as ArrayBuffer))[0]
    assert.equal(t.cells[1][1].text, "A \\<u>밑\\</u> B")
    assert.equal(t.cells[0][1].text, "\\$5 와 \\$6")
    assert.match((await parse(Buffer.from(hx.output as ArrayBuffer), KEEP)).markdown, /비고: \\<sup>위\\<\/sup>/)
    assert.deepEqual(hx.fill.filled.map(f => f.value).sort(), Object.values(values).sort(), "보고하는 값은 입력 그대로")
  })

  it("F10·F11 resolveUnmatched·fillPlan 은 키·칸 수에 선형이다", () => {
    const values: Record<string, string> = {}
    for (let i = 0; i < 16000; i++) values["없는 키 " + i] = "v"
    let t = performance.now()
    const u = resolveUnmatched(normalizeValues(values), new Set(), values)
    assert.equal(u.length, 16000)
    assert.equal(u[0], "없는 키 0")
    assert.ok(performance.now() - t < budget(1000), `${(performance.now() - t).toFixed(0)}ms`)
    const filled = Array.from({ length: 30000 }, (_, i) => ({ label: "성명", value: "v" + i, row: i, col: 1, key: "성명", target: { table: 0, row: i % 29999, col: 1 } }))
    t = performance.now()
    const plan = fillPlan({ 성명: filled.map(f => f.value) }, filled, [], [])
    assert.ok(performance.now() - t < budget(1000), `${(performance.now() - t).toFixed(0)}ms`)
    assert.equal(plan.targets[0].overwrittenBy, "성명", "같은 칸을 뒤 기록이 다시 쓰면 overwrittenBy")
    assert.equal(plan.targets[1].overwrittenBy, undefined)
  })

  it("F12 숫자 값은 글로 바꿔 채우고, null 값은 무엇을 고칠지 알리는 오류", async () => {
    const form = await markdownToHwpx("| 성명 |  |\n| --- | --- |\n| 나이 |  |\n")
    const r = await fillHwpx(form, { 나이: 30 as unknown as string, 성명: ["홍길동", 7 as unknown as string] })
    assert.deepEqual(r.unmatched, [])
    assert.deepEqual(r.filled.map(f => f.value).sort(), ["30", "홍길동"])
    await assert.rejects(fillHwpx(form, { 주소: null as unknown as string }), /"주소".*null/)
    const dir = mkdtempSync(join(tmpdir(), "kordoc-r49-null-"))
    try {
      writeFileSync(join(dir, "f.hwpx"), Buffer.from(form))
      writeFileSync(join(dir, "v.json"), JSON.stringify({ 성명: "홍길동", 주소: null }))
      const c = spawnSync(process.execPath, ["--import", "tsx", CLI, "fill", join(dir, "f.hwpx"), "-j", join(dir, "v.json"), "-o", join(dir, "o.hwpx")], { encoding: "utf-8", timeout: 60000 })
      assert.equal(c.status, 1)
      assert.match(c.stderr, /"주소" 의 값이 비었습니다\(null\)/, c.stderr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("F13 CLI fill 은 -o 가 입력 서식과 같은 파일이면 쓰지 않는다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-r49-same-"))
    try {
      const f = join(dir, "f.hwpx")
      writeFileSync(f, Buffer.from(await markdownToHwpx("| 성명 |  |\n| --- | --- |\n| 주소 |  |\n")))
      const before = readFileSync(f)
      const c = spawnSync(process.execPath, ["--import", "tsx", CLI, "fill", f, "-f", "성명=홍길동", "-o", f], { encoding: "utf-8", timeout: 60000 })
      assert.equal(c.status, 1)
      assert.match(c.stderr, /출력 경로가 입력 파일과 같습니다/)
      assert.ok(readFileSync(f).equals(before), "원본 서식이 그대로다")
      const ok = spawnSync(process.execPath, ["--import", "tsx", CLI, "fill", f, "-f", "성명=홍길동", "-o", join(dir, "o.hwpx")], { encoding: "utf-8", timeout: 60000 })
      assert.equal(ok.status, 0, ok.stderr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("49차 뒤: 인식(dry-run)도 이름표만 있는 행의 옆 칸을 필드로 내지 않는다", () => {
  it("\"구 분 | 위원장 | 위 원 | 간 사\" 가운데 행의 옆 칸 짝이 없다", async () => {
    const { extractFormFields } = await import("../src/form/recognize.js")
    const cell = (text: string) => ({ text, rowSpan: 1, colSpan: 1 })
    const table = { rows: 3, cols: 4, hasHeader: false, cells: [
      [cell("성명"), cell(""), cell("직위"), cell("")],
      [cell("구 분"), cell("위원장"), cell("위 원"), cell("간 사")],
      [cell("소속"), cell(""), cell("연락처"), cell("")],
    ] }
    const r = extractFormFields([{ type: "table", table } as never])
    const labels = r.fields.map(f => `${f.label}=${f.value}`)
    assert.ok(!labels.some(l => l.startsWith("위원장=") || l.startsWith("구 분=") || l.startsWith("위 원=")), labels.join(", "))
    assert.ok(labels.some(l => l.startsWith("성명=")), labels.join(", "))
  })
})
