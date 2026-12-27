/**
 * 문서 비교(compare)가 메모나 숨은 설명만 바뀐 문서를 "모두 동일"(CLI exit 0)로 내던 것. 메모는 parse 결과 memos 에 있는데 견주지 않았고,
 * 숨은 설명은 파서가 버렸다. 바뀐 메모는 본문 diffs 뒤에 source 를 단 문단으로 낸다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import JSZip from "jszip"
import { compare, diffBlocks, hwpToHwpx, hwpxToHwp, parse } from "../src/index.js"
import { ab, docx, hiddenHwp, hiddenHwpx, hwp, hwpx, pptx, xls, xlsx, type Build } from "./compare-memo-docs.js"
import { call, withRoot } from "./review46-mcp.js"

const SAME = { added: 0, removed: 0, modified: 0 }
const run = (a: ArrayBuffer, b: ArrayBuffer, options?: Parameters<typeof compare>[2]) => compare(a.slice(0), b.slice(0), options)
const changes = async (a: ArrayBuffer, b: ArrayBuffer, options?: Parameters<typeof compare>[2]) => {
  const { added, removed, modified } = (await run(a, b, options)).stats
  return { added, removed, modified }
}
const NOTE = { text: "금액 다시 확인 바람" }
const FORMATS: Array<[name: string, build: Build]> = [["HWP", hwp], ["HWPX", hwpx], ["DOCX", docx], ["XLSX", xlsx], ["XLS", xls], ["PPTX", pptx]]

describe("compare: 메모", () => {
  for (const [name, build] of FORMATS) {
    it(`${name}: 메모 글만 고치면 변경 1, 달면 추가 1, 지우면 삭제 1, 같은 문서는 0`, async () => {
      const none = await build([]), one = await build([NOTE])
      const r = await run(one, await build([{ text: "금액 다시 확인 완료" }]))
      assert.deepEqual([r.stats.added, r.stats.removed, r.stats.modified], [0, 0, 1])
      const d = r.diffs.at(-1)!
      assert.deepEqual([d.type, d.source], ["modified", "memo"])
      assert.match(d.before!.text!, /^\[메모\] 금액 다시 확인 바람 「/)
      assert.match(d.after!.text!, /^\[메모\] 금액 다시 확인 완료 「/)
      assert.deepEqual(await changes(none, one), { ...SAME, added: 1 })
      assert.deepEqual(await changes(one, none), { ...SAME, removed: 1 })
      assert.deepEqual(await changes(one, one), SAME)
    })

    it(`${name}: 작성자나 시각만 다르면 같은 메모다`, async () => {
      assert.deepEqual(await changes(await build([NOTE]), await build([{ ...NOTE, author: "이서기", date: "2026-12-01T09:00:00Z" }])), SAME)
    })
  }

  for (const [name, build, from, to] of [["HWPX", hwpx, "예산", "3억 원"], ["HWP", hwp, "예산", "3억 원"], ["DOCX", docx, "예산", "3억 원"], ["XLSX", xlsx, "A1", "B1"], ["XLSX 빈 칸", xlsx, "C3", "C4"], ["XLS", xls, "A1", "B1"]] as const) {
    it(`${name}: 글이 같은 메모를 다른 자리로 옮기면 변경 1`, async () => {
      assert.deepEqual(await changes(await build([{ ...NOTE, at: from }]), await build([{ ...NOTE, at: to }])), { ...SAME, modified: 1 })
    })
  }

  it("본문이 바뀐 문단의 메모는 붙은 글이 달라도 메모 변경으로 세지 않는다", async () => {
    const a = await docx([{ ...NOTE, at: "3억 원" }]), b = await docx([{ ...NOTE, at: "5억 원" }], "예산은 5억 원이다")
    const r = await run(a, b)
    assert.deepEqual([r.stats.added, r.stats.removed, r.stats.modified], [0, 0, 1])
    assert.equal(r.diffs.find(d => d.type === "modified")!.source, undefined)
  })

  it("글이 같은 메모 여럿 가운데 하나를 지우면 삭제 1 뿐이다", async () => {
    const at = (...words: string[]) => docx(words.map(w => ({ text: "확인", at: w })), "가 나 다 라")
    assert.deepEqual(await changes(await at("가", "나", "다", "라"), await at("가", "다", "라")), { ...SAME, removed: 1 })
  })

  it("본문의 빈칸 수만 다르면 메모 자리도 같다", async () => {
    assert.deepEqual(await changes(await docx([NOTE], "예산은  3억 원이다"), await docx([NOTE])), SAME)
  })

  it("두 메모가 자리를 맞바꾸면 변경 2 (추가·삭제로 갈라지지 않는다)", async () => {
    const a = await docx([{ text: "금액 확인", at: "가" }, { text: "날짜?", at: "나" }], "가 나 다"), b = await docx([{ text: "날짜?", at: "가" }, { text: "금액 확인", at: "나" }], "가 나 다")
    assert.deepEqual(await changes(a, b), { ...SAME, modified: 2 })
  })

  it("손상된 HWPX 를 복구해 읽으면 메모를 알 수 없으므로 견주지 않는다", async () => {
    for (const whole of [await hwpx([NOTE]), await hiddenHwpx(["내부 검토용"])]) {
      const at = Buffer.from(whole).indexOf(Buffer.from([0x50, 0x4b, 1, 2])) // 중앙 디렉터리
      assert.deepEqual(await changes(whole, whole.slice(0, at)), SAME)
    }
  })

  it("쪽 범위를 주면 범위 밖 메모와 숨은 설명은 견주지 않는다", async () => {
    // 쪽을 나눈 두 시트: 둘째 시트의 메모만 다르다
    const book = async (text: string) => {
      const zip = await JSZip.loadAsync(await xlsx([{ text, at: "B1" }]))
      zip.file("xl/workbook.xml", (await zip.file("xl/workbook.xml")!.async("string")).replace(/<sheet /, '<sheet name="앞" sheetId="9" r:id="rId9"/><sheet '))
      zip.file("xl/_rels/workbook.xml.rels", (await zip.file("xl/_rels/workbook.xml.rels")!.async("string")).replace("</Relationships>", '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet9.xml"/></Relationships>'))
      zip.file("xl/worksheets/sheet9.xml", '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>표지</t></is></c></row></sheetData></worksheet>')
      return ab(await zip.generateAsync({ type: "uint8array" }))
    }
    const a = await book("확인할 것"), b = await book("확인한 것")
    assert.deepEqual(await changes(a, b), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(a, b, { pages: "1" }), SAME)
    assert.deepEqual(await changes(a, b, { pages: "2" }), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(await hiddenHwpx(["내부용"]), await hiddenHwpx(["외부용"]), { pages: "1" }), SAME)
  })

  it("본문 diff 는 메모가 없을 때와 같고, 메모는 그 뒤에 온다", async () => {
    const plain = await run(await hwpx([]), await hwpx([], "예산은 4억 원이다"))
    const noted = await run(await hwpx([NOTE]), await hwpx([], "예산은 4억 원이다"))
    assert.deepEqual(noted.diffs.slice(0, plain.diffs.length), plain.diffs)
    assert.deepEqual(noted.diffs.slice(plain.diffs.length).map(d => [d.type, d.source]), [["removed", "memo"]])
  })

  it("HWP ↔ HWPX: 바꾼 문서는 같고, 메모 글이 다르면 변경 1", async () => {
    const tricky = [{ text: "단가 $100 <부가세 별도>  확인 바람", at: "예산" }, { text: "둘째 메모", at: "3억 원" }]
    for (const memos of [[NOTE], tricky]) {
      const x = await hwpx(memos), h = await hwp(memos)
      assert.deepEqual(await changes(x, ab(await hwpxToHwp(new Uint8Array(x)))), SAME)
      assert.deepEqual(await changes(h, ab(await hwpToHwpx(new Uint8Array(h)))), SAME)
      assert.deepEqual(await changes(x, h), SAME)
    }
    assert.deepEqual(await changes(await hwpx([NOTE]), await hwp([{ text: "금액 다시 확인 완료" }])), { ...SAME, modified: 1 })
  })

  it("메모를 읽지 않는 형식과 견줄 때는 메모를 뺀다 (HWPX ↔ PDF 에 가짜 삭제가 없다)", async () => {
    const pdf = ab(readFileSync(new URL("./fixtures/compare-plain.pdf", import.meta.url)))
    const [plain, noted] = [await run(await hwpx([]), pdf), await run(await hwpx([NOTE]), pdf)]
    assert.deepEqual(noted.stats, plain.stats)
  })

  it("memos: false 를 주면 견주지 않는다. diffBlocks 결과에는 source 가 없다", async () => {
    assert.deepEqual(await changes(await docx([NOTE]), await docx([]), { memos: false }), SAME)
    assert.deepEqual(await changes(await hiddenHwpx(["가"]), await hiddenHwpx([]), { memos: false }), SAME)
    assert.ok(!("source" in diffBlocks([{ type: "paragraph", text: "가" }], [{ type: "paragraph", text: "나" }]).diffs[0]))
  })

  it("CLI 는 exit 1 과 이전·이후 메모, compare_documents 도 같다. 자리만 바뀌면 그렇게 적는다", async () => {
    await withRoot(async root => {
      const [a, b, c] = [join(root, "a.docx"), join(root, "b.docx"), join(root, "c.docx")]
      await writeFile(a, Buffer.from(await docx([NOTE], "예산 3억 원, 결산 3억 원")))
      await writeFile(b, Buffer.from(await docx([{ text: "금액 다시 확인 완료" }], "예산 3억 원, 결산 3억 원")))
      await writeFile(c, Buffer.from(await docx([{ text: "금액 다시 확인 바람", at: "결산" }], "예산 3억 원, 결산 3억 원")))
      const cli = (x: string, y: string) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", x, y], { encoding: "utf8" })
      const changed = cli(a, b)
      assert.equal(changed.status, 1, changed.stdout + changed.stderr)
      assert.match(changed.stdout, /^추가 0 · 삭제 0 · 변경 1 · 동일 3\n~ \[메모\] 금액 다시 확인 바람 「3억 원」\n {2}→ \[메모\] 금액 다시 확인 완료 「3억 원」\n$/)
      const { text } = await call("compare_documents", { file_path_a: a, file_path_b: b })
      assert.match(text, /변경: 1/)
      assert.match(text, /^~ \[메모\] 금액 다시 확인 완료 「3억 원」 \(\d+%\)\n {2}이전: \[메모\] 금액 다시 확인 바람 「3억 원」$/m)
      const moved = cli(a, c)
      assert.equal(moved.status, 1, moved.stdout + moved.stderr)
      assert.match(moved.stdout, /~ \[메모\] 금액 다시 확인 바람 「3억 원」\n {2}→ \[메모\] 금액 다시 확인 바람 「결산」\n/)
    })
  })

  it("보이는 글이 같고 붙은 자리만 바뀐 메모에는 까닭을 적는다", async () => {
    await withRoot(async root => {
      // 붙은 글은 앞 40자만 보인다: 그 뒤만 다르다
      const body = `${"가".repeat(50)}나다`
      const [a, b] = [join(root, "a.docx"), join(root, "b.docx")]
      await writeFile(a, Buffer.from(await docx([{ ...NOTE, at: body.slice(0, 51) }], body)))
      await writeFile(b, Buffer.from(await docx([{ ...NOTE, at: body }], body)))
      const cli = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", a, b], { encoding: "utf8" })
      assert.match(cli.stdout, /\n {2}\(메모 글은 같고 붙은 자리가 바뀜\)\n$/)
      assert.match((await call("compare_documents", { file_path_a: a, file_path_b: b })).text, /^ {2}\(메모 글은 같고 붙은 자리가 바뀜\)$/m)
    })
  })
})

describe("compare: 숨은 설명", () => {
  for (const [name, build] of [["HWPX", hiddenHwpx], ["HWP", hiddenHwp]] as const) {
    it(`${name}: 숨은 설명만 고치면 변경 1, 넣으면 추가 1, 같은 문서는 0`, async () => {
      const one = await build(["내부 검토용 문서입니다\n둘째 줄"])
      const r = await run(one, await build(["외부 검토용 문서입니다\n둘째 줄"]))
      assert.deepEqual([r.stats.added, r.stats.removed, r.stats.modified], [0, 0, 1])
      const d = r.diffs.at(-1)!
      assert.deepEqual([d.source, d.before!.text, d.after!.text], ["hiddenComment", "[숨은 설명] 내부 검토용 문서입니다\n둘째 줄", "[숨은 설명] 외부 검토용 문서입니다\n둘째 줄"])
      assert.deepEqual(await changes(await build([]), one), { ...SAME, added: 1 })
      assert.deepEqual(await changes(one, one), SAME)
    })

    it(`${name}: parse 결과에는 숨은 설명 글이 나오지 않는다`, async () => {
      const r = await parse(await build(["내부 검토용 문서입니다"]), { memos: true })
      assert.ok(r.success)
      assert.doesNotMatch(JSON.stringify(r), /내부 검토용/)
    })
  }

  it("HWP ↔ HWPX: 바꾼 문서는 같고, 글이 다르면 변경 1", async () => {
    const h = await hiddenHwp(["단가 $100 <별도>\n둘째 줄"])
    assert.deepEqual(await changes(h, ab(await hwpToHwpx(new Uint8Array(h)))), SAME)
    assert.deepEqual(await changes(await hiddenHwp(["내부 검토용 문서"]), await hiddenHwpx(["외부 검토용 문서"])), { ...SAME, modified: 1 })
  })
})
