/**
 * patchHwp 표 칸 고치기: 굵은 조각 칸, 1열 여러 줄 칸, 실문서 표 짝짓기, GFM·HTML 표 칸, 빈 칸 채우기, 칸 다중줄, 표 매핑.
 * 합성 빌더는 fixtures/hwp5-patch-fixture.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { patchHwp } from "../src/roundtrip/hwp5-patch.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_CHAR_SHAPE } from "../src/hwp5/record.js"
import { CFB, rec, utf16, lineSeg36, paragraph, table2x2, tableMerged, buildHwp } from "./fixtures/hwp5-patch-fixture.js"

describe("patchHwp — 굵은 조각이 있는 표 칸", () => {
  const charShape = (attr: number): Buffer => { const b = Buffer.alloc(74); b.writeUInt32LE(100, 42); b.writeUInt32LE(attr, 46); return b }
  const docInfo = Buffer.concat([rec(0x15, 0, charShape(0)), rec(0x15, 0, charShape(0x02))]) // 글자 모양 0 보통 · 1 굵게
  function styled(text: string, runs: Array<[number, number]>): Buffer {
    const header = Buffer.alloc(24)
    header.writeUInt32LE(text.length + 1, 0)
    header.writeUInt16LE(runs.length, 12)
    header.writeUInt16LE(1, 16)
    const cs = Buffer.alloc(runs.length * 8)
    runs.forEach(([p, id], k) => { cs.writeUInt32LE(p, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return Buffer.concat([rec(0x42, 2, header), rec(0x43, 3, Buffer.concat([utf16(text), Buffer.from([0x0d, 0x00])])), rec(0x44, 3, cs), rec(0x45, 3, lineSeg36())])
  }
  function table(cells: Buffer[][]): Buffer {
    const anchorHeader = Buffer.alloc(24)
    const ctrlChar = Buffer.alloc(16)
    ctrlChar.writeUInt16LE(0x0b, 0)
    ctrlChar.write(" lbt", 2, "ascii")
    ctrlChar.writeUInt16LE(0x0b, 14)
    const anchorText = Buffer.concat([ctrlChar, Buffer.from([0x0d, 0x00])])
    anchorHeader.writeUInt32LE(anchorText.length / 2, 0)
    anchorHeader.writeUInt32LE(1 << 11, 4)
    anchorHeader.writeUInt16LE(1, 12)
    anchorHeader.writeUInt16LE(1, 16)
    const tableData = Buffer.alloc(8)
    tableData.writeUInt16LE(2, 4)
    tableData.writeUInt16LE(2, 6)
    const parts = [rec(0x42, 0, anchorHeader), rec(0x43, 1, anchorText), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36)),
      rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, tableData)]
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
      const lh = Buffer.alloc(34)
      lh.writeUInt16LE(1, 0); lh.writeUInt16LE(c, 8); lh.writeUInt16LE(r, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
      parts.push(rec(0x48, 2, lh), cells[r][c])
    }
    return Buffer.concat(parts)
  }

  it("칸 글의 강조 표지는 걷고 글만 고친다 — 굵은 조각 run 은 그대로", async () => {
    const hwp = buildHwp([table([[styled("구분", [[0, 0]]), styled("성명 홍길동", [[0, 0], [3, 1]])], [styled("가", [[0, 0]]), styled("나", [[0, 0]])]])], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("성명 **홍길동**"), md)
    // 같은 표의 다른 칸도 고친다 — 표 경로가 한 칸이라도 고치면 원문 글 찾기로 넘어가지 않으므로 표 경로가 바뀐 자리만 써야 한다
    const r = await patchHwp(hwp, md.replace("성명 **홍길동**", "성명 **김철수**").replace("| 구분 |", "| 구분2 |"))
    assert.equal(r.applied, 2, JSON.stringify(r.skipped))
    const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
    assert.ok(out.includes("성명 **김철수**"), out)
  })

  it("칸 굵은 조각 끝 표지 밖에 붙인 글은 굵게를 물려받지 않는다", async () => {
    const hwp = buildHwp([table([[styled("구분", [[0, 0]]), styled("성명 홍길동", [[0, 0], [3, 1]])], [styled("가", [[0, 0]]), styled("나", [[0, 0]])]])], 0, docInfo)
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const r = await patchHwp(hwp, md.replace("성명 **홍길동**", "성명 **홍길동** 귀하"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.ok(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown.includes("성명 **홍길동** 귀하"))
  })
})

describe("patchHwp — 1열 표 여러 줄 칸", () => {
  /** 1열 표 — 칸마다 문단 여러 개(줄) */
  function columnTable(rows: string[][]): Buffer {
    const anchorHeader = Buffer.alloc(24)
    const ctrlChar = Buffer.alloc(16)
    ctrlChar.writeUInt16LE(0x0b, 0)
    ctrlChar.write(" lbt", 2, "ascii")
    ctrlChar.writeUInt16LE(0x0b, 14)
    const anchorText = Buffer.concat([ctrlChar, Buffer.from([0x0d, 0x00])])
    anchorHeader.writeUInt32LE(anchorText.length / 2, 0)
    anchorHeader.writeUInt32LE(1 << 11, 4)
    anchorHeader.writeUInt16LE(1, 12)
    anchorHeader.writeUInt16LE(1, 16)
    const tableData = Buffer.alloc(8)
    tableData.writeUInt16LE(rows.length, 4)
    tableData.writeUInt16LE(1, 6)
    const parts = [rec(0x42, 0, anchorHeader), rec(0x43, 1, anchorText), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, Buffer.alloc(36)),
      rec(0x47, 1, Buffer.concat([Buffer.from(" lbt", "ascii"), Buffer.alloc(42)])), rec(0x4d, 2, tableData)]
    rows.forEach((lines, r) => {
      const lh = Buffer.alloc(34)
      lh.writeUInt16LE(lines.length, 0); lh.writeUInt16LE(0, 8); lh.writeUInt16LE(r, 10); lh.writeUInt16LE(1, 12); lh.writeUInt16LE(1, 14)
      parts.push(rec(0x48, 2, lh), ...lines.map(l => paragraph(l, 2)))
    })
    return Buffer.concat(parts)
  }

  it("여러 줄 칸(제목 상자)의 한 줄을 표 좌표로 고친다 — builder 처럼 칸 줄을 따로 재현", async () => {
    const hwp = buildHwp([paragraph("머리"), columnTable([["법무부 위원회 발족", "및 조사 권고"], ["- 신뢰 회복의 첫걸음 -"]])])
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("법무부 위원회 발족\n및 조사 권고\n- 신뢰 회복의 첫걸음 -"), JSON.stringify(md))
    const edited = md.replace("및 조사 권고", "및 조사 권고 수정")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    assert.equal(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown, edited)
  })
})

const LICBYL = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "licbyl")
const licDoc = existsSync(LICBYL) ? readdirSync(LICBYL).find(f => f.startsWith("16414867_") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 1열 표 여러 줄 칸(실문서)", { skip: !licDoc }, () => {
  it("별지 서식 \"(뒤쪽) 유의사항\" 상자의 줄을 표 좌표로 고친다", async () => {
    const hwp = new Uint8Array(readFileSync(join(LICBYL, licDoc!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const unit = md.split("\n\n").find(u => u.startsWith("(뒤쪽)") && u.includes("유의사항"))
    assert.ok(unit, md.slice(0, 400))
    const edited = md.replace(unit!, unit!.replace(/\s*$/, "") + " 수정")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped.filter(s => !s.partial), [])
  })
})

const KKP2 = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "korea-kr-pairs2")
const kkpDoc = existsSync(KKP2) ? readdirSync(KKP2).find(f => f.startsWith("156775878_") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 끝 빈 열 잘린 표 짝짓기(실문서)", { skip: !kkpDoc }, () => {
  it("앞 표가 끝 빈 열이 잘려 같은 크기 표를 건너뛰지 않아 뒤 표들 칸도 고친다", async () => {
    // 3x3(끝 열 비어 IR 3x2) 두 개 뒤에 진짜 3x2 두 개 — 같은 크기 표부터 찾으면 앞 3x2 가 뒤 짝을 가져가 뒤 표 12개가 짝을 잃었다
    const hwp = new Uint8Array(readFileSync(join(KKP2, kkpDoc!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    assert.ok(md.includes("87,891") && md.includes("(국내 계약액)"), md.slice(0, 400))
    const edited = md.replace("87,891", "87,892").replace("(국내 계약액)", "(국내 계약 금액)")
    const r = await patchHwp(hwp, edited)
    assert.equal(r.applied, 2, JSON.stringify(r.skipped))
    const out = parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown
    assert.ok(out.includes("87,892") && out.includes("(국내 계약 금액)"), out.slice(0, 400))
  })
})

const PAIRS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus", "pairs")
const p05 = existsSync(PAIRS) ? readdirSync(PAIRS).find(f => f.startsWith("pair05-") && f.endsWith(".hwp")) : undefined
describe("patchHwp — 칸 안 중첩 표(실문서)", { skip: !p05 }, () => {
  it("응시원서 칸 안 표의 칸 글을 고친다 — 소스맵 칸의 중첩 표로 재귀 (종전 \"셀 내 중첩표 수정은 HWP5 미지원\")", async () => {
    const hwp = new Uint8Array(readFileSync(join(PAIRS, p05!)))
    const md = parseHwp5Document(Buffer.from(hwp), { layoutTables: "keep" }).markdown
    const cell = "<th>해외통계포털 업무지원</th>"
    assert.ok(md.includes(cell), "코퍼스 문서 꼴이 바뀜")
    const r = await patchHwp(hwp, md.replace(cell, "<th>해외통계포털 업무지원 수정</th>"))
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped.filter(s => !s.partial), [])
    assert.ok(parseHwp5Document(Buffer.from(r.data!), { layoutTables: "keep" }).markdown.includes("<th>해외통계포털 업무지원 수정</th>"))
  })
})

describe("patchHwp — 표 셀", () => {
  it("GFM 표 셀 수정이 좌표 기반으로 적용된다", async () => {
    const hwp = buildHwp([
      paragraph("표 앞 문단"),
      table2x2([["항목", "값"], ["점수", "80"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 점수 | 80 |"), `GFM 표 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 | 95 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const reparsed = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(reparsed.includes("| 점수 | 95 |"))
    assert.ok(reparsed.includes("| 항목 | 값 |"))
  })

  it("글이 든 칸을 빈칸으로 만들면 PARA_TEXT 를 쓰지 않는다 (한글 빈 문단과 같은 nChars 1·글 레코드 없음, #236)", async () => {
    const hwp = buildHwp([table2x2([["항목", "값"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 점수 | 80 |", "| 점수 |  |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const recs = readRecords(Buffer.from(CFB.find(CFB.read(Buffer.from(r.data!), { type: "buffer" }), "/BodyText/Section0").content))
    // 끝 문자(0x0d)만 든 PARA_TEXT 가 없다
    assert.ok(!recs.some(x => x.tagId === TAG_PARA_TEXT && x.data.length === 2 && x.data.readUInt16LE(0) === 0x0d))
    const cell = recs.findIndex((x, i) => x.tagId === TAG_PARA_HEADER && (x.data.readUInt32LE(0) & 0x7fffffff) === 1 && recs[i + 1]?.tagId !== TAG_PARA_TEXT)
    assert.ok(cell >= 0, "빈칸 문단 = nChars 1 + PARA_TEXT 없음")
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 값 |") && !re.includes("80"), re)
    // 빈칸에 다시 글을 채우는 패치도 된다
    const back = await patchHwp(r.data!, re.replace("| 점수 |  |", "| 점수 | 90 |"))
    assert.equal(back.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(back.data!)).markdown.includes("| 점수 | 90 |"))
  })

  it("부등호(<) 평문 셀 — HTML 태그로 오인하지 않고 수정 적용", async () => {
    const hwp = buildHwp([
      table2x2([["유의확률", "값"], ["P-value", "<0.01"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<0.01"), `부등호 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("<0.01", "<0.05"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const reparsed = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(reparsed.includes("<0.05"))
  })
})

describe("patchHwp — 빈 셀 채우기", () => {
  it("빈 PARA_TEXT([0x0d]) 셀 값 채우기 — 치환 경로", async () => {
    const hwp = buildHwp([table2x2([["항목", ""], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 항목 |  |"), `빈 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 신규값 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 신규값 |"), `채움 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("PARA_TEXT 레코드가 없는(nChars=1 생략형) 셀 값 채우기 — 레코드 삽입 경로", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 항목 |  |"), `빈 셀 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 삽입값 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 항목 | 삽입값 |"), `삽입 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
    assert.equal(r.verification?.stats.modified, 0)
  })

  it("삽입된 PARA_TEXT 레코드의 nChars/CHAR_SHAPE 정합", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 정합검증 |"))
    assert.equal(r.applied, 1)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0")!.content)
    const recs = readRecords(stream)
    // 채워진 문단: PARA_HEADER nChars = 4(정합검증) + 1(문단끝), 뒤따르는 PARA_TEXT 존재
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT
      && rc.data.subarray(0, 8).toString("utf16le") === "정합검증")
    assert.ok(idx > 0, "삽입된 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx - 1].tagId, TAG_PARA_HEADER, "PARA_TEXT가 PARA_HEADER 직후에 위치해야 함")
    assert.equal(recs[idx - 1].data.readUInt32LE(0), 5, "nChars = 텍스트 4 + 문단끝 1")
    assert.equal(recs[idx + 1].tagId, TAG_CHAR_SHAPE, "CHAR_SHAPE가 PARA_TEXT 뒤를 따라야 함")
    // 문단끝(0x0d) 포함 확인 — 원본 nChars=1(문단끝 계상)이었으므로
    assert.equal(recs[idx].data.readUInt16LE(recs[idx].data.length - 2), 0x0d)
  })

  it("빈 셀 유지 no-op — 삽입 인프라가 비수정 경로에 영향 없음 (바이트 동일)", async () => {
    for (const cell of ["", null] as const) {
      const hwp = buildHwp([table2x2([["항목", cell], ["점수", "80"]])])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      const r = await patchHwp(hwp, md)
      assert.equal(r.success, true)
      assert.equal(r.applied, 0)
      assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp))
    }
  })

  it("HTML 병합 표의 빈 셀 채우기 — 치환/삽입 양 경로 (applyCellEdit5)", async () => {
    for (const cell of ["", null] as const) {
      const hwp = buildHwp([tableMerged("머리글", cell, "오른쪽")])
      const md = parseHwp5Document(Buffer.from(hwp)).markdown
      assert.ok(md.includes("<table") && md.includes("<td></td>"), `빈 셀 HTML 렌더 확인: ${md}`)
      const r = await patchHwp(hwp, md.replace("<td></td>", "<td>채운값</td>"))
      assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
      assert.equal(r.applied, 1, `cell=${JSON.stringify(cell)}: ${JSON.stringify(r.skipped)}`)
      assert.equal(r.skipped.length, 0)
      const re = parseHwp5Document(Buffer.from(r.data!)).markdown
      assert.ok(re.includes("채운값"), `채움 반영: ${re}`)
      assert.ok(re.includes("머리글") && re.includes("오른쪽"), "미수정 셀 보존")
    }
  })
})

describe("patchHwp — 셀 다중줄 (강제 줄바꿈 0x0a)", () => {
  it("GFM 단일 문단 셀을 <br> 다중줄 값으로 채움 — 한 문단 안 강제 줄바꿈", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 주소 | 서울 |"), `렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 서울시 강남구<br>테헤란로 123 |"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("서울시 강남구<br>테헤란로 123"), `다중줄 반영: ${re}`)
    assert.ok(re.includes("| 점수 | 80 |"), "미수정 셀 보존")
  })

  it("다중줄 채움 PARA_TEXT는 강제 줄바꿈을 0x000a 2바이트로 기록 + nChars 정합", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 가나<br>다라 |"))
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0").content)
    const recs = readRecords(stream)
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("가나"))
    assert.ok(idx > 0, "채워진 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx].data.toString("utf16le"), "가나\n다라\r")  // 0x0a=\n, 0x0d=\r
    assert.equal(recs[idx].data.readUInt16LE(4), 0x000a, "3번째 WCHAR가 강제 줄바꿈 0x000a")
    assert.equal(recs[idx - 1].data.readUInt32LE(0), 6, "nChars = 5글자 + 문단끝 1")
  })

  it("keepLineseg: 다중줄 채움은 LINE_SEG를 줄 수만큼 합성 — 1세그면 한컴이 줄바꿈을 씹음(실측)", async () => {
    const hwp = buildHwp([table2x2([["주소", "서울"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 주소 | 서울 |", "| 주소 | 가나<br>다라 |"), { keepLineseg: true })
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const recs = readRecords(Buffer.from(CFB.find(cfb, "/BodyText/Section0").content))
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("가나"))
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 2, "PARA_HEADER lineSegCount=2")
    const ls = recs.slice(ti).find(rc => rc.tagId === 0x45)!  // 이 문단의 LINE_SEG
    assert.equal(ls.data.length, 72, "LINE_SEG 2세그(72B)")
    assert.equal(ls.data.readInt32LE(0), 0, "seg0 textpos=0")
    assert.equal(ls.data.readInt32LE(36), 3, "seg1 textpos=3 (가나=2 + 줄바꿈 1)")
    assert.equal(ls.data.readInt32LE(40) - ls.data.readInt32LE(4), 1320, "seg1이 pitch(lineH+lineSpc=1320)만큼 아래")
  })

  it("HTML 병합셀에 줄 추가 — 새 줄은 새 문단으로 (#249, 종전엔 마지막 문단에 강제 줄바꿈으로 합침)", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<td>오른쪽</td>"), `HTML 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("<td>오른쪽</td>", "<td>오른쪽<br>둘째줄</td>"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("오른쪽") && re.includes("둘째줄"), `병합 반영: ${re}`)
  })

  it("keepLineseg: 빈 문단(PARA_TEXT 생략형) 셀에 <br> 다중줄 채움 — 삽입 경로도 LINE_SEG 합성 (§4b)", async () => {
    const hwp = buildHwp([table2x2([["항목", null], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 항목 |  |", "| 항목 | 첫줄<br>둘째줄 |"), { keepLineseg: true })
    assert.equal(r.applied, 1, `${JSON.stringify(r.skipped)}`)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("첫줄<br>둘째줄"), `채움 반영: ${re}`)
    const recs = readRecords(Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/BodyText/Section0")!.content))
    const ti = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("첫줄"))
    assert.ok(ti > 0, "삽입된 PARA_TEXT를 찾지 못함")
    assert.equal(recs[ti - 1].data.readUInt16LE(16), 2, "PARA_HEADER lineSegCount=2")
    const ls = recs.slice(ti).find(rc => rc.tagId === 0x45)!
    assert.equal(ls.data.length, 72, "LINE_SEG 2세그 합성")
    assert.equal(ls.data.readInt32LE(36), 3, "seg1 textpos=3 (첫줄=2 + 줄바꿈 1)")
    assert.equal(ls.data.readInt32LE(40) - ls.data.readInt32LE(4), 1320, "seg1이 pitch만큼 아래")
  })

  it("이미 다중줄인 셀(0x0a 포함)의 no-op 패치는 바이트 동일", async () => {
    const hwp = buildHwp([table2x2([["주소", "가나\n다라"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("가나<br>다라"), `다중줄 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md)
    assert.equal(r.success, true)
    assert.equal(r.applied, 0)
    assert.deepEqual(Buffer.from(r.data!), Buffer.from(hwp), "no-op 바이트 불변")
  })

  it("순수 줄바꿈 삽입(같은 단어) — 정확 비교로 감지(normForMatch로 스킵 안 함)", async () => {
    const hwp = buildHwp([table2x2([["주소", "강남구 테헤란로"], ["점수", "80"]])])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("| 주소 | 강남구 테헤란로 |"), `렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("| 주소 | 강남구 테헤란로 |", "| 주소 | 강남구<br>테헤란로 |"))
    assert.equal(r.success, true, `${JSON.stringify(r.skipped)}`)
    assert.equal(r.applied, 1, `줄바꿈만 추가돼도 적용돼야 함: ${JSON.stringify(r.skipped)}`)
    const cfb = CFB.parse(Buffer.from(r.data!))
    const stream = Buffer.from(CFB.find(cfb, "/BodyText/Section0").content)
    const recs = readRecords(stream)
    const idx = recs.findIndex(rc => rc.tagId === TAG_PARA_TEXT && rc.data.toString("utf16le").startsWith("강남구"))
    assert.ok(idx > 0, "채워진 PARA_TEXT를 찾지 못함")
    assert.equal(recs[idx].data.toString("utf16le"), "강남구\n테헤란로\r")  // 공백이 0x0a로 대체
  })
})

describe("patchHwp — 표 매핑 (시그니처 디스앰비규에이션)", () => {
  it("같은 시그니처 표 2개 — 내용으로 올바른 표에 매핑 (서수 밀림 방지)", async () => {
    const hwp = buildHwp([
      table2x2([["사과", "1"], ["배", "2"]]),
      table2x2([["서울", "9"], ["부산", "8"]]),
    ])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("| 부산 | 8 |", "| 부산 | 88 |"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("| 부산 | 88 |"), "둘째 표 셀 수정 반영")
    assert.ok(re.includes("| 사과 | 1 |"), "첫 표는 무변경 보존")
    assert.ok(re.includes("| 서울 | 9 |"))
  })
})

describe("patchHwp — HTML 병합셀 표", () => {
  it("병합셀 표가 HTML로 렌더되고 일반 셀 수정이 적용된다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽 칸", "오른쪽 칸")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    assert.ok(md.includes("<table") && /colspan="2"/i.test(md), `HTML 병합 렌더 확인: ${md}`)
    const r = await patchHwp(hwp, md.replace("오른쪽 칸", "오른쪽 칸 수정"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 0)
    const re = parseHwp5Document(Buffer.from(r.data!)).markdown
    assert.ok(re.includes("오른쪽 칸 수정"))
    assert.ok(re.includes("왼쪽 칸"), "미편집 셀 보존")
    assert.ok(re.includes("머리글"))
  })

  it("병합 헤더 셀(colspan=2) 수정도 적용된다", async () => {
    const hwp = buildHwp([tableMerged("머리글", "왼쪽", "오른쪽")])
    const md = parseHwp5Document(Buffer.from(hwp)).markdown
    const r = await patchHwp(hwp, md.replace("머리글", "새 머리글"))
    assert.equal(r.success, true)
    assert.equal(r.applied, 1)
    assert.ok(parseHwp5Document(Buffer.from(r.data!)).markdown.includes("새 머리글"))
  })
})
