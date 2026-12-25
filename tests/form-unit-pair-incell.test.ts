/**
 * 양식 칸 찾기에서 빠지거나 잘못 짝지어지던 꼴 (앱 리뷰):
 * - 단위 괄호 이름표("면적(㎡)"·"면적(m2)"·"면적(m<sup>2</sup>)")가 칸 목록에 없고 채우기도 못 찾았다. "금액(원)" 은 잡혔다
 * - 이름표·값·이름표·값 줄에서 값 칸과 다음 이름표 칸을 짝으로 냈다("총무과 → 담당자")
 * - 이름표가 위에 있는 1열 표, 칸마다 이름과 쌍점만 있는 줄("성명: | 생년월일:")을 놓쳤다
 * 인식과 두 채우기 경로(서식 보존·마크다운)가 같은 판정을 쓴다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { extractFormFields, fillForm, markdownToHwpx, parse } from "../src/index.js"
import { isUnitLabelBeside, singleColumnHeads, isInCellLabelRow, isLabelCell, isDatePlaceholder } from "../src/form/recognize.js"
import { pairValueCells } from "../src/form/match.js"

async function fieldsOf(md: string): Promise<Array<[string, string]>> {
  const p = await parse(Buffer.from(await markdownToHwpx(md)), { layoutTables: "keep", keepTrailingEmptyCols: true })
  assert.ok(p.success)
  return p.success ? extractFormFields(p.blocks).fields.map(f => [f.label, f.value]) : []
}

/** 두 채우기 경로로 채운 결과 마크다운과 못 맞춘 키 */
async function fillBoth(md: string, values: Record<string, string | string[]>): Promise<Array<{ fmt: string; md: string; unmatched: string[] }>> {
  const doc = Buffer.from(await markdownToHwpx(md))
  const out = []
  for (const fmt of ["hwpx-preserve", "markdown"] as const) {
    const r = await fillForm(doc, values, fmt)
    const text = fmt === "markdown" ? r.output as string : await parse(Buffer.from(r.output as ArrayBuffer), { layoutTables: "keep" }).then(p => (p.success ? p.markdown : ""))
    out.push({ fmt, md: text, unmatched: r.fill.unmatched })
  }
  return out
}

test("단위 괄호 이름표는 옆 칸이 값 꼴일 때 칸이다", async () => {
  const md = "| 성명 | 홍길동 |\n|---|---|\n| 면적(㎡) | 30 |\n| 면적(m2) | 30 |\n| 금액(원) | 30 |\n| 길이(m) |  |\n| 무게(kg) | 3.5 |\n| 비율(%) | 5 |\n"
  const fields = await fieldsOf(md)
  for (const want of [["면적(㎡)", "30"], ["면적(m2)", "30"], ["금액(원)", "30"], ["길이(m)", ""], ["무게(kg)", "3.5"], ["비율(%)", "5"]]) {
    assert.ok(fields.some(f => f[0] === want[0] && f[1] === want[1]), `${want[0]}: ${JSON.stringify(fields)}`)
  }
  for (const r of await fillBoth(md, { "면적(㎡)": "55", "길이(m)": "7" })) {
    assert.deepEqual(r.unmatched, [], r.fmt)
    assert.ok(r.md.includes("| 면적(㎡) | 55 |") && r.md.includes("| 길이(m) | 7 |"), `${r.fmt}: ${r.md}`)
  }
})

test("첨자 단위와 원문 글자 태그 꼴 단위도 같은 칸이다", async () => {
  for (const label of ["면적(m<sup>2</sup>)", "면적(m\\<sup>2\\</sup>)"]) {
    const md = `| 성명 | 홍길동 |\n|---|---|\n| ${label} | 30 |\n`
    assert.ok((await fieldsOf(md)).some(f => f[0] === label && f[1] === "30"), label)
    for (const r of await fillBoth(md, { "면적(m2)": "55" })) {
      assert.deepEqual(r.unmatched, [], `${label} ${r.fmt}`)
      assert.ok(r.md.includes("| 55 |"), `${label} ${r.fmt}: ${r.md}`)
    }
  }
})

test("단위 괄호 이름표 판정은 옆 칸 짝에서만: 글자 모음(isLabelCell)과 머리 행 판정은 그대로", () => {
  assert.equal(isLabelCell("면적(㎡)"), false)
  assert.equal(isLabelCell("전월차(%p)"), false)
  for (const [label, beside] of [["면적(㎡)", "30"], ["면적(m2)", ""], ["길이(m)", "1,234.5"], ["폭(m)", "3"], ["농도(mg/L)", "0.5"], ["수위(EL.m)", "12.5"]]) {
    assert.equal(isUnitLabelBeside(label, beside), true, `${label} | ${beside}`)
  }
  // 옆 칸이 값 꼴이 아니면(다음 머리·글) 이름표가 아니다. 단위 괄호가 없거나 이름이 이름표 꼴이 아니어도 아니다
  for (const [label, beside] of [["전월차(%p)", "구성비(%)"], ["면적(㎡)", "비고"], ["면적(㎡)", undefined], ["30(㎡)", "5"], ["면적", "30"], ["ABC(kg)", "3"]] as const) {
    assert.equal(isUnitLabelBeside(label, beside), false, `${label} | ${beside}`)
  }
})

test("열 머리 표의 줄 이름에 단위 괄호가 있어도 머리 아래 값으로 읽는다", async () => {
  const fields = await fieldsOf("| 구분 | A 기간 | B 기간 |\n|---|---|---|\n| 노령화 지수 증가율(%) | 60 | 50 |\n| 노년 인구 증가율(%) | 100 | 50 |\n")
  assert.deepEqual(fields, [["구분", "노령화 지수 증가율(%)"], ["A 기간", "60"], ["B 기간", "50"], ["구분", "노년 인구 증가율(%)"], ["A 기간", "100"], ["B 기간", "50"]])
})

test("이름표·값·이름표·값 줄은 둘씩 끊어 읽는다", async () => {
  const md = "| 부서명 | 총무과 | 담당자 | 김가온 |\n|---|---|---|---|\n| 참석 여부 | 참석 | 참석 인원 | 3 |\n"
  assert.deepEqual(await fieldsOf(md), [["부서명", "총무과"], ["담당자", "김가온"], ["참석 여부", "참석"], ["참석 인원", "3"]])
  // 값 칸 "안전" 은 이름표가 아니다: 종전엔 키 "안전" 의 값이 다음 이름표 칸 "안전 점검" 을 덮었다
  const row = "| 분야 | 안전 | 안전 점검 | 3 |\n|---|---|---|---|\n| 부서명 | 총무과 | 담당자 | 김가온 |\n"
  for (const r of await fillBoth(row, { 안전: "덮음" })) {
    assert.deepEqual(r.unmatched, ["안전"], r.fmt)
    assert.ok(r.md.includes("| 분야 | 안전 | 안전 점검 | 3 |"), `${r.fmt}: ${r.md}`)
  }
})

test("짝 표의 둘째 줄부터는 값이 이름표 꼴이어도(짧은 한글 값) 줄째 빠지지 않는다", async () => {
  const md = "| 회의일 | 2026. 12. 24. | 안건 | 조례 개정 |\n|---|---|---|---|\n| 발언자 | 김가온 | 의견 | 찬성 |\n| 참석 부서 | 총무과 | 참석 인원 | 2명 |\n"
  assert.deepEqual(await fieldsOf(md), [["회의일", "2026. 12. 24."], ["안건", "조례 개정"], ["발언자", "김가온"], ["의견", "찬성"], ["참석 부서", "총무과"], ["참석 인원", "2명"]])
  for (const r of await fillBoth(md, { 발언자: "이나래", 의견: "반대" })) {
    assert.deepEqual(r.unmatched, [], r.fmt)
    assert.ok(r.md.includes("| 발언자 | 이나래 | 의견 | 반대 |"), `${r.fmt}: ${r.md}`)
  }
  // 첫 줄이 모두 이름표 꼴이면 열 머리와 구분할 수 없어 짝으로 읽지 않는다
  const head = "| 교육 종류 | 교육 대상 | 교육 시간 | 이수 시기 |\n|---|---|---|---|\n| 기본 교육 | 처음 맡은 사람 | 최초 교육 | 업무를 맡은 날부터 6개월 안 |\n"
  assert.ok(!(await fieldsOf(head)).some(f => f[0] === "교육 종류" && f[1] === "교육 대상"))
})

test("짝 표 판정: 고른 격자에서 모든 행이 이름표·값 짝일 때만", () => {
  assert.deepEqual([...pairValueCells([["부서명", "총무과", "담당자", "김가온"]])], [1, 3])
  assert.deepEqual([...pairValueCells([["참석 여부", "참석", "참석 인원", "3"], ["회의명", "주간 회의", "회의 장소", "회의실"]])], [1, 3])
  // 값 열에 키워드 라벨·이름 하위 이름표가 있으면(행 머리 + 이름표 + 값), 열 머리 표, 칸 수가 홀수거나 행마다 다르면 종전대로
  assert.equal(pairValueCells([["구분", "성명", "홍길동", "서울"]]).size, 0)
  assert.equal(pairValueCells([["구분", "업체명", "가온건설", "02-000-0000"]]).size, 0)
  assert.equal(pairValueCells([["구분", "위원장", "위원", "간사"], ["성명", "홍길동", "김철수", "이영희"]]).size, 0)
  assert.equal(pairValueCells([["번호", "품명", "수량", "단가"], ["1", "볼펜", "10", "500"]]).size, 0)
  assert.equal(pairValueCells([["구분", "성명", "홍길동"]]).size, 0)
  assert.equal(pairValueCells([["부서명", "총무과", "담당자", "김가온"], ["비고", "없음"]]).size, 0)
})

test("1열 표: 이름표 아래 빈 행이 값 자리다 (목록과 두 채우기 경로)", async () => {
  const md = "<table>\n<tr><td>신청 사유</td></tr>\n<tr><td></td></tr>\n<tr><td>첨부 서류</td></tr>\n<tr><td></td></tr>\n</table>\n"
  assert.deepEqual(await fieldsOf(md), [["신청 사유", ""], ["첨부 서류", ""]])
  for (const r of await fillBoth(md, { "신청 사유": "주소 이전", "첨부 서류": "없음" })) {
    assert.deepEqual(r.unmatched, [], r.fmt)
    assert.ok(/신청 사유\s+주소 이전\s+첨부 서류\s+없음/.test(r.md), `${r.fmt}: ${r.md}`)
  }
  assert.deepEqual(singleColumnHeads(["신청 사유", "", "첨부 서류", "  "]), [0, 2])
  // 아래가 글이면(제목 상자와 본문) 값 자리로 보지 않는다. 안내 문장도 이름표가 아니다
  assert.deepEqual(singleColumnHeads(["참고", "본문은 여기에 적혀 있습니다", "작성 방법을 확인합니다", ""]), [])
  // 제목 상자·쪽 표시는 이름표가 아니다 (코퍼스 결재문서·법령 서식 실측)
  assert.deepEqual(singleColumnHeads(["한시임기제공무원 채용 계획", "", "(뒤쪽)", "", "(6쪽 중 제5쪽)", ""]), [])
})

test("칸마다 이름과 쌍점만 있는 줄은 칸 안 쌍점 뒤가 값 자리다", async () => {
  const md = "| 성명: | 생년월일: |\n|---|---|\n| 주소: | 연락처: |\n"
  assert.deepEqual(await fieldsOf(md), [["성명", ""], ["생년월일", ""], ["주소", ""], ["연락처", ""]])
  for (const r of await fillBoth(md, { 성명: "홍길동", 생년월일: "1990. 1. 1.", 주소: "가온시 한빛로 1", 연락처: "02-000-0000" })) {
    assert.deepEqual(r.unmatched, [], r.fmt)
    for (const want of ["성명: 홍길동", "생년월일: 1990. 1. 1.", "주소: 가온시 한빛로 1", "연락처: 02-000-0000"]) assert.ok(r.md.includes(want), `${r.fmt} ${want}: ${r.md}`)
  }
  // 괄호로 끝나는 이름·띄어 쓴 이름도 두 경로가 같게 채운다(서식 보존 경로는 인라인 이름표 읽기로는 괄호 뒤 쌍점을 못 읽는다)
  const paren = "| 성명(한글): | 생년월일: |\n|---|---|\n| 주 소 : | 연락처(휴대전화) : |\n"
  for (const r of await fillBoth(paren, { "성명(한글)": "홍길동", 생년월일: "1990. 1. 1.", 주소: "가온시", "연락처(휴대전화)": "02-000-0000" })) {
    assert.deepEqual(r.unmatched, [], r.fmt)
    for (const want of ["성명(한글): 홍길동", "생년월일: 1990. 1. 1.", "주 소 : 가온시", "연락처(휴대전화) : 02-000-0000"]) assert.ok(r.md.includes(want), `${r.fmt} ${want}: ${r.md}`)
  }
  // 아래 행이 값으로 시작하면 열 머리다: 채우기는 아래 칸에 쓰고, 목록도 칸 안 이름표 줄로 읽지 않는다
  const head = "| 성명: | 생년월일: |\n|---|---|\n| 3 | 4 |\n"
  for (const r of await fillBoth(head, { 성명: "홍길동" })) assert.ok(r.md.includes("| 성명: | 생년월일: |") && r.md.includes("| 홍길동 | 4 |"), `${r.fmt}: ${r.md}`)
  assert.ok(!(await fieldsOf(head)).some(f => f[0] === "성명" && f[1] === ""))
  assert.equal(isInCellLabelRow(["성명:", "생년월일 :"]), true)
  // 옆이 값 칸이면 종전대로 이름표와 값
  assert.equal(isInCellLabelRow(["성명:", ""]), false)
  assert.equal(isInCellLabelRow(["성명:", "홍길동"]), false)
  assert.deepEqual(await fieldsOf("| 성명: | 홍길동 |\n|---|---|\n| 주소: |  |\n"), [["성명", "홍길동"], ["주소", ""]])
})

test("숫자 칸이 이어지는 통계표 행의 단위 괄호 이름은 칸이 아니다", async () => {
  // 코퍼스에서 단위 괄호로 새로 나온 칸 248개 가운데 143개가 이런 행이었고, 키를 주면 통계 숫자를 덮었다
  const md = "| 구 분 | 1990 | 2002 | 2011 |\n|---|---|---|---|\n| 도시화율(%) | 79.6 | 88.1 | 89.7 |\n| 예산지출(a) | 57,549 | - | 9,108 |\n"
  assert.ok(!(await fieldsOf(md)).some(f => /도시화율|예산지출/.test(f[0])))
  for (const r of await fillBoth(md, { "도시화율(%)": "1" })) {
    assert.deepEqual(r.unmatched, ["도시화율(%)"], r.fmt)
    assert.ok(r.md.includes("| 도시화율(%) | 79.6 | 88.1 | 89.7 |"), `${r.fmt}: ${r.md}`)
  }
  // 옆 칸만 숫자이거나 다음 칸이 빈칸·이름표이거나 단위 글자가 붙은 수량이면 서식 칸이다
  for (const [label, beside, after, want] of [["면적(㎡)", "30", "40", false], ["면적(㎡)", "30", "", true], ["면적(㎡)", "30", undefined, true], ["면적(㎡)", "30", "용 도", true], ["면적(㎡)", "", "", true], ["지원금(a)", "7,000,000원", "70 %", true]] as const) {
    assert.equal(isUnitLabelBeside(label, beside, after), want, `${label} | ${beside} | ${after}`)
  }
})

test("1열 표: 본문 옆 표지·제목 상자·장 제목은 이름표가 아니다", async () => {
  // 정책 문서 하나에서 「강화」·「신규」 표지(빈 둘째 줄이 있는 2행 상자)가 126칸으로 나왔다
  for (const texts of [["강화", ""], ["신규", ""], ["목 차", "", ""], ["", "고용노동부 업무보고", ""], ["Ⅴ. 추진체계", ""]]) assert.deepEqual(singleColumnHeads(texts), [], texts.join("/"))
  // 하나뿐인 두 글자는 키워드 이름표만. 첫 행이 비거나 두 글자여도 이름표가 둘이면 서식이다
  assert.deepEqual(singleColumnHeads(["목적", ""]), [0])
  assert.deepEqual(singleColumnHeads(["제 목", "", "내 용", ""]), [0, 2])
  assert.deepEqual(singleColumnHeads(["키워드", "", "기대효과", ""]), [0, 2])
  assert.deepEqual(singleColumnHeads(["", "신청 사유", "", "첨부 서류", ""]), [1, 3])
  assert.deepEqual(await fieldsOf("| 강화 |\n|---|\n|  |\n"), [])
})

test("「일 시」 는 날짜 자리표시가 아니라 이름표다", async () => {
  assert.equal(isDatePlaceholder("일 시"), false)
  for (const t of ["년 월 일 시 분", "월 일", "년 월 일 ~ 년 월 일"]) assert.equal(isDatePlaceholder(t), true, t)
  // 머리 행: 종전엔 "일 시 → 장 소", "장 소 → 대 상" 처럼 머리끼리 짝지었다. 지금은 아래 값
  assert.deepEqual(await fieldsOf("| 일 시 | 매입대상 종목 | 규 모 |\n|---|---|---|\n| 9. 16. 10:40 | 국고02875 외 4종 | 15,000억원 |\n"), [["일 시", "9. 16. 10:40"], ["매입대상 종목", "국고02875 외 4종"], ["규 모", "15,000억원"]])
  // 표 가운데 이름표 행과 1열 표: 「장 소」 값이 "일 시" 를 덮지 않는다
  const row = "| 회의 개요 | 가 | 나 | 다 |\n|---|---|---|---|\n| 장 소 | 일 시 | 대 상 | 비 고 |\n| 본관 | 3일 | 김가온 | 없음 |\n"
  for (const r of await fillBoth(row, { 장소: "별관" })) assert.ok(r.md.includes("| 장 소 | 일 시 | 대 상 | 비 고 |"), `${r.fmt}: ${r.md}`)
  assert.deepEqual(singleColumnHeads(["장 소", "일 시", "참 여 자"]), [])
})

test("값 칸 끝의 날인 표지는 직인·빗금·쉼표 꼴도 지우지 않는다", async () => {
  const md = "| 심사원 | (인/서명) |\n|---|---|\n| 기관장 | (직인) |\n| 작성자 | 홍길동 (인, 서명) |\n"
  for (const r of await fillBoth(md, { 심사원: "김가온", 기관장: "이새봄", 작성자: "박나래" })) {
    for (const want of ["| 심사원 | 김가온 (인/서명) |", "| 기관장 | 이새봄 (직인) |", "| 작성자 | 박나래 (인, 서명) |"]) assert.ok(r.md.includes(want), `${r.fmt}: ${r.md}`)
  }
})

test("칸 안 이름표 줄: 이미 든 값·밑줄·안내를 새 값으로 바꾸고, 다시 읽으면 이름과 값이다", async () => {
  const row = (...cells: string[]): string => `| 구분 | 내용 | 비고 |\n|---|---|---|\n| ${cells.join(" | ")} |\n| 1 | 2 | 3 |\n`
  const V = { 성명: "김가온", 생년월일: "1990. 1. 1.", 연락처: "010-0000-0000" }
  for (const cells of [["성명: 홍길동", "생년월일: 1980. 5. 5.", "연락처: 02-000-0000"], ["성명: \\_\\_\\_\\_", "생년월일：", "연락처 : "], ["성명: (한글)", "생년월일: (예: 1990. 1. 1.)", "연락처: (      )"]]) {
    for (const r of await fillBoth(row(...cells), V)) {
      assert.deepEqual(r.unmatched, [], `${cells[0]} ${r.fmt}`)
      assert.match(r.md, /\| 성명: 김가온 \| 생년월일(?::|：) 1990\. 1\. 1\. \| 연락처 ?: 010-0000-0000 \|/, `${cells[0]} ${r.fmt}: ${r.md}`)
    }
  }
  assert.deepEqual((await fieldsOf(row("성명: 홍길동", "생년월일: 1980. 5. 5.", "연락처: 02-000-0000"))).filter(f => f[0] in V), [["성명", "홍길동"], ["생년월일", "1980. 5. 5."], ["연락처", "02-000-0000"]])
})

test("칸 안 이름표 줄: 인쇄된 단위·날인·딸린 이름표 괄호·고르기 표지는 지우지 않는다", async () => {
  const fill = async (a: string, b: string, v: Record<string, string>): Promise<string[]> => (await fillBoth(`| 구분 | 내용 |\n|---|---|\n| ${a} | ${b} |\n| 1 | 2 |\n`, v)).map(r => r.md)
  for (const [a, b, v, want] of [
    ["당월 인수: 대", "금액: 30 천원", { "당월 인수": "5", 금액: "50" }, "| 당월 인수: 5 대 | 금액: 50 천원 |"],
    ["성명: (인/서명)", "기관장: 홍길동 (직인)", { 성명: "김가온", 기관장: "이새봄" }, "| 성명: 김가온 (인/서명) | 기관장: 이새봄 (직인) |"],
    // 종전엔 「발급부서」 값이 옆 칸 글을 통째로 덮었다
    ["발급부서:", "담당자 : (전화번호: )", { 발급부서: "총무과", 담당자: "김가온" }, "| 발급부서: 총무과 | 담당자 : 김가온 (전화번호: ) |"],
    ["발급부서:", "담당자: (전화번호: )", { 담당자: "김가온", 전화번호: "02-0" }, "| 발급부서: | 담당자: 김가온 (전화번호: 02-0) |"],
    ["성별: □ 남 □ 여", "소속:", { 성별: "남", 소속: "총무과" }, "| 성별: □ 남 □ 여 | 소속: 총무과 |"],
    ["담당자: 홍길동 (전화: 02-0) (인)", "소속:", { 담당자: "김가온" }, "| 담당자: 김가온 (인) | 소속: |"],
  ] as const) for (const md of await fill(a, b, v)) assert.ok(md.includes(want), `${want}\n${md}`)
  // 한 칸에 이름표가 둘이거나 쌍점이 괄호 안이면 칸 안 이름표가 아니다
  assert.equal(isInCellLabelRow(["성명:    생년월일:", "주소:"]), false)
  assert.equal(isInCellLabelRow(["연간매출액(단위: 원)", "1일 과징금(단위: 원)"]), false)
  assert.equal(isInCellLabelRow(["성명: 홍길동", "접수 시각: 10:30"]), true)
})
