/**
 * 52차 리뷰 양식 칸 맞추기 결함 (합성 서식 + 법정 서식 실파일 tests/fixtures/forms).
 *  G1 이름이 꼭 같은 칸("검침시간")이 문서에 있어도 앞부분만 같은 칸("검침 시간대")에 값을 넣어 그 옆 머리 칸("항목 구분")을 덮고 제 칸은 비웠다
 *  G2 앞부분만 같은 칸의 옆 칸에 글이 있어도 덮었다("신고" 값이 "신고인" 옆 "주소 (전화번호 )" 를 지움). 같은 이름 막이도 못 막았다
 *  G3 이름표 바로 아래가 빈 값 칸인데 옆 머리 칸("계 | 부가가치세")을 값 자리로 보고 덮었다
 *  G4 처리 절차 상자(신고·접수·통 보)와 역할 행(신고인 | 처리기관)을 빈칸 후보로 내고, 채우기도 상자 옆 화살표 자리에 값을 넣었다
 *  G5 괄호 없는 날인 칸 "인" 을 값으로 덮었다
 *  H1 머리 "공임" 의 끝 "임" 을 문장 어미로 봐 머리 행을 놓치고 "계" 값이 옆 머리 "부가가치세" 를 덮었다
 *  H2 "법 원 | ______ 법원 | ______ 법원" 행을 열 머리로 봐 "법원" 값이 아래 행 이름표 "요 지" 를 덮었다
 *  H3 반각 가운뎃점 하위 이름표 "시･군･자치구" 를 이름표로 못 읽어 행 머리 "편입되는 지역" 값으로 덮었다
 *  H4 "분 야" 옆 묶음 머리 "토목분야" 를 값 자리로 덮었다
 *  H5 성별 고르기 표지 "(남ㆍ여)"·안내 글 "※ …"·고르기 칸 "□ 참석 □ 불참" 을 값으로 덮었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { markdownToHwpx, parse, fillHwpx, fillFormFields, fillWithUniqueGuard, extractFormSchema } from "../src/index.js"
import { findMatchingKey, normalizeValues, ValueCursor, type FillInput } from "../src/form/match.js"
import type { IRBlock, IRTable } from "../src/types.js"

const KEEP = { layoutTables: "keep", keepTrailingEmptyCols: true } as const
const sq = (s: string): string => s.replace(/\s+/g, "")
const count = (s: string, w: string): number => sq(s).split(sq(w)).length - 1

function fixture(name: string): ArrayBuffer {
  const b = readFileSync(fileURLToPath(new URL(`./fixtures/forms/${name}`, import.meta.url)))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}

async function blocksOf(buf: ArrayBuffer | Uint8Array): Promise<IRBlock[]> {
  const r = await parse(Buffer.from(buf as ArrayBuffer), KEEP)
  assert.ok(r.success)
  return r.blocks
}

async function markdownOf(buf: ArrayBuffer): Promise<string> {
  const r = await parse(Buffer.from(buf), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.markdown
}

function tablesOf(blocks: IRBlock[]): IRTable[] {
  const out: IRTable[] = []
  const walk = (bs: IRBlock[]): void => { for (const b of bs) if (b.table) { out.push(b.table); for (const row of b.table.cells) for (const c of row) if (c.blocks) walk(c.blocks) } }
  walk(blocks)
  return out
}

/** 두 채우기 경로(HWPX 원본·IR)를 같은 이름 막이와 함께 돌려 칸 글을 돌려준다 */
async function fillBoth(md: string, values: Record<string, FillInput>) {
  const form = await markdownToHwpx(md)
  const hx = await fillWithUniqueGuard(values, (v, b) => fillHwpx(form, v, b))
  const ir = await fillWithUniqueGuard(values, async (v, b) => fillFormFields(await blocksOf(form), v, b))
  return { hx, ir, hxTables: tablesOf(await blocksOf(hx.buffer)), irTables: tablesOf(ir.blocks) }
}

describe("52차 리뷰: 양식 칸 맞추기", () => {
  it("G1 이름이 꼭 같은 칸이 있으면 앞부분 맞춤을 하지 않아 제 칸에 쓰고 다른 표의 머리 칸을 덮지 않는다 (두 경로)", async () => {
    const md = "|  | 항목 구분 | 전일 지침(㎥) | 검침 시간대 | 항목 구분 | 배출량(㎥/일) |\n| --- | --- | --- | --- | --- | --- |\n"
      + "|  | 계 |  |  | 폐수발생량 |  |\n\n"
      + "| 가동시간 | 검침시간 | 참고사항 |\n| --- | --- | --- |\n|  |  |  |\n"
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 검침시간: "09:00" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.deepEqual(r.filled.map(f => sq(f.label)), ["검침시간"])
      assert.equal(tables[0].cells[0][4].text, "항목 구분")
      assert.equal(tables[1].cells[1][1].text, "09:00")
    }
    // 이름이 꼭 같은 칸이 문서에 없을 때만 앞부분 맞춤
    const cursor = new ValueCursor(normalizeValues({ 검침시간: "x" }))
    assert.equal(findMatchingKey("검침시간대", cursor), "검침시간")
    cursor.addDocLabels(["검침 시간"])
    assert.equal(findMatchingKey("검침시간대", cursor), undefined)
  })

  it("G1 운영일지(실서식): \"검침시간\" 값이 \"검침 시간대\" 옆 \"항목 구분\" 을 덮지 않고 제 칸에 들어간다", async () => {
    const src = fixture("licbyl-18201177.hwpx")
    const sc = extractFormSchema(await blocksOf(src))
    assert.ok(sc.fields.some(f => sq(f.label) === "검침시간" && f.empty))
    const r = await fillWithUniqueGuard({ 검침시간: "09:00" }, (v, b) => fillHwpx(src, v, b))
    assert.deepEqual(r.filled.map(f => sq(f.label)), ["검침시간"])
    const before = await markdownOf(src), after = await markdownOf(r.buffer)
    assert.equal(count(after, "항목 구분"), count(before, "항목 구분"))
    assert.equal(count(after, "09:00"), 1)
  })

  it("G2 앞부분만 같은 칸은 빈 자리에만 쓰고, 글이 든 자리는 덮지 않고 경고로 알린다 (두 경로)", async () => {
    const md = "| 신고인 | 주소 (전화번호·휴대전화 번호) |\n| --- | --- |\n| 신청인 성명 |  |\n"
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 신고: "2026. 12. 10.", 신청인: "홍길동" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.equal(tables[0].cells[0][1].text, "주소 (전화번호·휴대전화 번호)")
      assert.deepEqual(r.unmatched, ["신고"])
      assert.ok(r.warnings?.some(w => w.startsWith("입력 \"신고\" 의 값은 넣지 않았습니다") && w.includes("신고인")), JSON.stringify(r.warnings))
      // 빈 자리는 종전대로 앞부분 맞춤으로 채운다
      assert.equal(tables[0].cells[1][1].text, "홍길동")
    }
  })

  it("G2 위험물 신고서(실서식): \"신고\" 값이 신고인 칸의 \"주소 (전화번호 )\" 를 덮지 않는다", async () => {
    const src = fixture("licbyl-18269889.hwpx")
    const r = await fillWithUniqueGuard({ 신고: "2026. 12. 10." }, (v, b) => fillHwpx(src, v, b))
    assert.ok(!r.filled.some(f => sq(f.label) === "신고인"))
    const before = await markdownOf(src), after = await markdownOf(r.buffer)
    assert.equal(count(after, "(전화번호 )"), count(before, "(전화번호 )"))
    assert.equal(count(after, "2026. 12. 10."), 0)
  })

  it("G3 이름표 바로 아래가 빈 값 칸이면 옆 머리 칸을 덮지 않는다. 다시 채우는 값은 그대로 덮는다 (두 경로)", async () => {
    // 앞 칸이 빈 행은 열 머리 행으로 잡히지 않는다: 옆 칸 채우기에서 지켜야 한다. 머리가 셋이면 아래 빈 칸에 적는다 (isHeadOverSlot)
    const wide = await fillBoth("|  | 계 | 부가가치세 | 총액 |\n| --- | --- | --- | --- |\n|  |  |  |  |\n", { 계: "1,000" })
    for (const [table] of [wide.hxTables, wide.irTables]) assert.deepEqual(table.cells.map(row => row.map(c => c.text)), [["", "계", "부가가치세", "총액"], ["", "1,000", "", ""]])
    const md = "|  | 계 | 부가가치세 |\n| --- | --- | --- |\n|  |  |  |\n\n| 성명 | 홍길동 |\n| --- | --- |\n| 주소 |  |\n"
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 계: "1,000", 성명: "김철수" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.equal(tables[0].cells[0][2].text, "부가가치세")
      assert.ok(r.warnings?.some(w => w.startsWith("입력 \"계\" 의 값은 넣지 않았습니다") && w.includes("다른 칸의 이름")), JSON.stringify(r.warnings))
      assert.equal(tables[1].cells[0][1].text, "김철수")
    }
  })

  it("G4 처리 절차 상자·역할 행은 칸 찾기에 나오지 않고 채우기도 쓰지 않는다 (두 경로)", async () => {
    const md = "| 신고인 |  |\n| --- | --- |\n| 주소 |  |\n\n"
      + "| 처리절차 |  |  |\n| --- | --- | --- |\n| 신고인 |  | 처리기관 |\n| 신고 | ▶ | 접수 |\n| 통 보 | ◀ | 현장확인 |\n\n"
      + "| 신청서 작성 | → | 접수 | → | 결재 |\n| --- | --- | --- | --- | --- |\n| 신청인 |  | 처리기관 |  |  |\n"
    const form = await markdownToHwpx(md)
    const labels = extractFormSchema(await blocksOf(form)).fields.map(f => sq(f.label))
    assert.deepEqual(labels.sort(), ["신고인", "주소"])
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 신고: "X", 접수: "Y", 결재: "Z" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.deepEqual(r.filled, [])
      assert.deepEqual(r.unmatched.sort(), ["결재", "신고", "접수"])
      assert.equal(tables[1].cells[2][1].text, "▶")
      assert.equal(tables[2].cells[0][1].text, "→")
      assert.equal(sq(tables[0].cells[0][1].text), "")
    }
    // 화살표가 상자 사이에 없으면(증표 치수) 처리 절차가 아니다. 제목 없는 그림은 화살표 행 구역(위 역할 행·마지막 ▼ 밑 상자)까지만
    const plain = async (m: string) => extractFormSchema(await blocksOf(await markdownToHwpx(m))).fields.map(f => sq(f.label)).sort()
    assert.deepEqual(await plain("| ◀ | 25mm | ▶ |\n| --- | --- | --- |\n| 성명 |  |  |\n"), ["성명"])
    assert.deepEqual(await plain("| 신청인 | 처리기관 |  |\n| --- | --- | --- |\n| 신청서 작성 | ▶ | 접수 |\n| ▼ |  |  |\n| 결재 |  |  |\n| 성명 |  |  |\n"), ["성명"])
  })

  it("G4 위험물 신고서(실서식): 뒤쪽 처리 절차 상자 7칸이 빈칸 후보에서 빠지고 앞쪽 칸은 그대로다", async () => {
    const fields = extractFormSchema(await blocksOf(fixture("licbyl-18269889.hwpx"))).fields.map(f => sq(f.label))
    for (const box of ["신고", "접수", "현장확인", "수리사실표시", "안전조치명령", "통보"]) assert.ok(!fields.includes(box), box)
    for (const real of ["설치장소", "사용중지사유", "안전조치방법", "접수번호"]) assert.ok(fields.includes(real), real)
    // 날짜 자리표시 칸 「년 월 일」은 이름표가 아니다: 옆 「사용중지기간 ∼」을 값으로 낸 짝이 빠져 19 → 18
    assert.ok(!fields.includes("년월일"))
    // 설치자·신고인 칸의 "주소⏎(전화번호 :      )" 를 주소와 전화번호로 따로 낸다. 종전엔 "신고인 = 주소 (전화번호 )" 한 짝이었다: 18 → 21
    assert.ok(!fields.includes("신고인"))
    assert.deepEqual(["주소", "전화번호"].map(l => fields.filter(f => f === l).length), [2, 2])
    assert.equal(fields.length, 21)
  })

  it("G5 괄호 없는 날인 칸 \"인\" 은 두고 그 앞에 값을 쓴다 (두 경로)", async () => {
    const { hx, ir, hxTables, irTables } = await fillBoth("| 대표자 | 인 |\n| --- | --- |\n", { 대표자: "홍길동" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.equal(r.filled.length, 1)
      assert.equal(tables[0].cells[0][1].text, "홍길동 인")
    }
  })

  it("H1 2~3자 명사 끝 \"임\"(공임)은 문장 어미가 아니라 머리 행을 머리로 읽고 \"계\" 값을 그 열 아래에 쓴다 (두 경로)", async () => {
    const md = "| 부품 | 공임 | 계 | 부가가치세 | 총액 |\n| --- | --- | --- | --- | --- |\n|  |  |  |  |  |\n"
    const labels = extractFormSchema(await blocksOf(await markdownToHwpx(md))).fields.map(f => sq(f.label))
    assert.ok(labels.includes("공임") && labels.includes("부가가치세"), JSON.stringify(labels))
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 계: "1,000" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.deepEqual(r.unmatched, [])
      assert.equal(tables[0].cells[0][3].text, "부가가치세")
      assert.equal(tables[0].cells[1][2].text, "1,000")
    }
  })

  it("H2 첫 칸 글을 되풀이한 값 칸 행(\"법 원 | 법원 | 법원\")은 열 머리가 아니라 아래 행 이름표(\"요 지\")를 덮지 않는다 (두 경로)", async () => {
    const md = "| 연 월 일 | . . . | . . . |\n| --- | --- | --- |\n| 법 원 | 법원 | 법원 |\n| 요 지 |  |  |\n"
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { 법원: "서울중앙지방" })
    for (const [, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.equal(tables[0].cells[2][0].text, "요 지")
    }
  })

  it("H3 행 머리 옆 하위 이름표 \"시･군･자치구\"(반각 가운뎃점)를 덮지 않고 머리 아래 제 칸에 쓴다 (실서식)", async () => {
    const src = fixture("licbyl-18010101.hwpx")
    const r = await fillWithUniqueGuard({ 편입되는지역: "가온시 나래동" }, (v, b) => fillHwpx(src, v, b))
    const before = await markdownOf(src), after = await markdownOf(r.buffer)
    assert.equal(count(after, "시･군･자치구"), count(before, "시･군･자치구"))
    assert.equal(count(after, "가온시 나래동"), 1)
    const ir = fillFormFields(await blocksOf(src), { 편입되는지역: "가온시 나래동" })
    assert.equal(tablesOf(ir.blocks).flatMap(t => t.cells.flat()).filter(c => c?.text === "시･군･자치구").length, 2)
  })

  it("H4 묶음 머리(\"분 야 | 토목분야\" 아래 \"교량 및 터널 | 수리시설 | 항만\")는 덮지 않는다 (실서식, 두 경로)", async () => {
    const src = fixture("licbyl-18380135.hwpx")
    const r = await fillWithUniqueGuard({ 분야: "구조" }, (v, b) => fillHwpx(src, v, b))
    const before = await markdownOf(src), after = await markdownOf(r.buffer)
    assert.equal(count(after, "토목분야"), count(before, "토목분야"))
    assert.equal(count(after, "구조"), count(before, "구조") + 1)
    const ir = fillFormFields(await blocksOf(src), { 분야: "구조" })
    assert.ok(tablesOf(ir.blocks).some(t => t.cells.flat().some(c => c?.text === "토목분야")))
  })

  it("H5 성별 고르기 표지·안내 글(※)·고르기 칸은 지우지 않는다 (두 경로)", async () => {
    const md = "| 생년월일(성별) | ( 남 ㆍ 여 ) |\n| --- | --- |\n| 참석 여부 | □ 참석 □ 불참 |\n\n| 기타 | ※ 해당 사항을 적을 것 |\n| --- | --- |\n\n| 기타 |  |\n| --- | --- |\n"
    const { hx, ir, hxTables, irTables } = await fillBoth(md, { "생년월일(성별)": "1990. 1. 1.", 참석여부: "참석", 기타: "없음" })
    for (const [r, tables] of [[hx, hxTables], [ir, irTables]] as const) {
      assert.equal(tables[0].cells[0][1].text, "1990. 1. 1. ( 남 ㆍ 여 )")
      assert.equal(tables[0].cells[1][1].text, "□ 참석 □ 불참")
      assert.ok(r.warnings?.some(w => w.startsWith("입력 \"참석여부\" 의 값은 넣지 않았습니다") && w.includes("고르기 칸")), JSON.stringify(r.warnings))
      assert.equal(tables[1].cells[0][1].text, "※ 해당 사항을 적을 것")
      assert.equal(tables[2].cells[0][1].text, "없음")
    }
  })
})
