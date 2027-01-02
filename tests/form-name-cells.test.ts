/**
 * 옆에 값 칸이 없는 이름표 칸: 이름만 인쇄돼 있고 값은 그 칸 안, 이름 뒤에 적는 서식("신청인 | 성명 | 생년월일" 아래 "주소 | 직업").
 * 종전엔 한 열 폭 칸과 둘째 줄이 괄호 설명인 칸을 못 채웠고, 이름 낱말이 아닌 옆 이름("상호"·"직업")을 값으로 덮었으며, 입력란 목록은 옆 이름을 값으로 냈다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { extractFormSchema } from "../src/index.js"
import { blocksOf, fill, form, one, sectionOf, table, td } from "./helpers/form-fill.js"

const fieldsOf = async (doc: ArrayBuffer): Promise<string[]> => extractFormSchema(await blocksOf(doc)).fields.map(f => `${f.row},${f.col} ${one(f.label)}=${one(f.value)}`)

describe("이름표 칸 안에 적는 서식", () => {
  it("둘째 줄이 괄호 설명인 이름: 값은 이름 뒤에, 설명은 그대로 (문단 둘 · 한 문단 줄바꿈)", async () => {
    for (const br of ["<br>", "|줄|"]) {
      const doc = await form(table(
        td("신청인", 'rowspan="2"') + td("성명", 'colspan="3"') + td(`생년월일${br}(외국인은 국적)`, 'colspan="3"'),
        td(`사업자등록번호${br}(법인등록번호)`, 'colspan="6"'),
        td("비고") + td("", 'colspan="6"')))
      const r = await fill(doc, { 생년월일: "1990. 1. 1.", 사업자등록번호: "000-00-00000" })
      assert.deepEqual(r.at, ["0,4 생년월일 1990. 1. 1. (외국인은 국적)", "1,1 사업자등록번호 000-00-00000 (법인등록번호)"], br)
      assert.match(await sectionOf(r.buffer), br === "<br>" ? /1990\. 1\. 1\.<\/hp:t>[\s\S]*<hp:p [\s\S]*\(외국인은 국적\)/ : /1990\. 1\. 1\.(?:<\/hp:t>)?<hp:lineBreak\/>/, "줄은 그대로 나뉜다")
      assert.deepEqual(await fieldsOf(doc), ["0,1 성명=", "0,4 생년월일 (외국인은 국적)=", "1,1 사업자등록번호 (법인등록번호)=", "2,0 비고="], br)
    }
  })

  it("한 열 폭 이름 칸을 쌓은 서식은 칸마다 이름 뒤에 적는다", async () => {
    const doc = await form(table(td("대상자", 'rowspan="2"') + td("성명") + td("생년월일"), td("주소") + td("직업"), td("이송 사유", 'colspan="3"')))
    const r = await fill(doc, { 성명: "갑", 생년월일: "을", 주소: "병", 직업: "정" })
    assert.deepEqual([r.at, r.unmatched], [["0,1 성명 갑", "0,2 생년월일 을", "1,1 주소 병", "1,2 직업 정"], []])
    assert.deepEqual((await fieldsOf(doc)).slice(0, 4), ["0,1 성명=", "0,2 생년월일=", "1,1 주소=", "1,2 직업="])
  })

  it("왼쪽 이름표 칸에 값을 먼저 적은 뒤에도 오른쪽 끝 이름표 칸을 채운다", async () => {
    // 읽은 글로 채우는 경로는 값이 적힌 왼쪽 칸("사업장명 가나다(주) 2공장")을 이름표가 아니라고 보아 "사업의 종류" 를 넣지 않았다
    const doc = await form(table(td("접수번호") + td("", 'colspan="2"'), td("사업장명", 'colspan="2"') + td("사업의 종류"), td("대표자 성명", 'colspan="2"') + td("생년월일"), td("소재지", 'colspan="3"')))
    const r = await fill(doc, { 사업장명: "가나다(주) 2공장", "사업의 종류": "제조업", "대표자 성명": "홍길동", 생년월일: "1990. 1. 1." })
    assert.deepEqual([r.at, r.unmatched], [["1,0 사업장명 가나다(주) 2공장", "1,2 사업의 종류 제조업", "2,0 대표자 성명 홍길동", "2,2 생년월일 1990. 1. 1."], []])
  })

  it("아래가 값 자리인 열 머리에는 적지 않는다", async () => {
    const empty = await form(table(td("명단", 'rowspan="3"') + td("성명") + td("생년월일"), td() + td(), td() + td()))
    assert.deepEqual((await fill(empty, { 성명: "갑" })).at, ["1,1 갑"])
    const rows = await form(table(td("명단", 'rowspan="3"') + td("성명") + td("직업"), td("가나다 학교") + td("1명"), td("라마바 학교") + td("2명")))
    assert.deepEqual((await fill(rows, { 직업: "갑" })).at.filter(x => x.includes("직업")), [])
  })

  it("이름을 글자별로 나눠 적는 칸: 윗이름의 값은 한글 칸에 들어간다", async () => {
    for (const [cells, want] of [
      [td("성 명") + td("한글") + td("영문"), "1,1 한글 홍길동"],
      [td("성 명") + td("(한글)<br>(한자)") + td("생년월일"), "1,1 (한글) 홍길동 (한자)"],
      [td("성 명") + td("(한글)|줄|(한자)") + td("생년월일"), "1,1 (한글) 홍길동 (한자)"],
      [td("명칭") + td("(한글)", 'colspan="2"'), "1,1 (한글) 홍길동"],
    ]) {
      const r = await fill(await form(table(td("접수번호") + td("", 'colspan="2"'), cells, td("비고") + td("", 'colspan="2"'))), { 성명: "홍길동", 명칭: "홍길동" })
      assert.deepEqual(r.at, [want], cells)
    }
    const two = await form(table(td("성 명", 'rowspan="2"') + td("한글") + td(), td("한자") + td()))
    assert.deepEqual((await fill(two, { 성명: "홍길동" })).at, ["0,2 홍길동"])
    assert.deepEqual((await fill(await form(table(td("언어") + td("한글"), td("비고") + td())), { 언어: "영어" })).at, ["0,1 영어"], "괄호도 짝도 없는 한글은 값이다")
  })

  it("옆에 인쇄된 이름을 값으로 덮지 않는다 (이름 낱말이 아니어도)", async () => {
    for (const [label, beside] of [["성명(대표자)", "상호(명칭)"], ["주소", "직업"], ["자동차번호", "차종"], ["허가번호", "개설일"], ["접수번호", "발급일ㆍ열람일"], ["소재지", "시설 면적 (㎡)"], ["전화번호", "전자우편(E-mail)"], ["성명", "(한자)"]]) {
      const doc = await form(table(td("신청인", 'rowspan="2"') + td(label, 'colspan="2"') + td(beside, 'colspan="2"'), td("생년월일", 'colspan="4"'), td("신청사유") + td("", 'colspan="4"')))
      const r = await fill(doc, { [label]: "갑" })
      assert.deepEqual(r.at, [`0,1 ${label} 갑`], beside)
      assert.ok((await sectionOf(r.buffer)).includes(`<hp:t>${beside}</hp:t>`), beside)
      assert.ok((await fieldsOf(doc)).includes(`0,1 ${label}=`), beside)
    }
    const choice = await form(table(td("변경 항목") + td("상호"), td("변경 후") + td()))
    assert.deepEqual((await fill(choice, { "변경 항목": "주소" })).at, ["0,1 주소"], "이름을 고르는 칸의 글은 값이다")
  })

  it("입력란 목록: 여러 칸에 걸친 행 머리 옆과, 왼쪽 칸 글이 긴 행의 끝 이름표도 낸다 (안내 칸은 빼고)", async () => {
    const row = (...cells: Array<[text: string, cols?: number, rows?: number]>): string => cells.map(([t, c = 1, r = 1]) => td(t, `colspan="${c}" rowspan="${r}"`)).join("")
    const doc = await form(table(
      row(["접수번호", 2], ["", 2], ["접수일", 2], ["", 2]),
      row(["신고인", 2, 3], ["성명", 3], ["생년월일", 3]),
      row(["주소", 6]),
      row(["방사성동위원소 등을 사들일(예정) 곳", 3], ["전화번호", 3]),
      row(["명칭(제품명 또는 제품군명, 모델명)", 5], ["제품코드(등급)", 3]),
      row(["첨부서류", 2, 2], ["1. 사업계획서 1부, 2. 그 밖에 시장ㆍ군수ㆍ구청장이 정하는 서류", 4], ["수수료", 2]),
      row(["3. 위임장(대리인이 신청하는 경우만 해당합니다)", 4], ["없음", 2])))
    const fields = await fieldsOf(doc)
    assert.deepEqual(fields.filter(f => /^[0-4],/.test(f)), ["0,0 접수번호=", "0,4 접수일=", "1,2 성명=", "1,5 생년월일=", "2,2 주소=", "3,5 전화번호=", "4,5 제품코드(등급)="])
    assert.ok(!fields.some(f => f.includes("수수료=")))
  })

  it("입력란 목록: 이미 채운 표의 값은 글자 모양이 이름표 같아도 값으로 낸다", async () => {
    const filled = await form(table(
      td("작성자", 'rowspan="2"') + td("이름") + td("홍길동", 'colspan="2"'),
      td("연락처") + td("044-000-0000", 'colspan="2"'),
      td("과제 개요", 'rowspan="3"') + td("분야", 'colspan="2"') + td("첨단바이오"),
      td("미션", 'colspan="2"') + td("의약품, 원료와 장비의 생산기지 구축"),
      td("과제", 'colspan="2"') + td("고품질, 고생산성 제조공정 혁신")))
    assert.deepEqual(await fieldsOf(filled), ["0,1 이름=홍길동", "1,1 연락처=044-000-0000", "2,1 분야=첨단바이오", "3,1 미션=의약품, 원료와 장비의 생산기지 구축", "4,1 과제=고품질, 고생산성 제조공정 혁신"])
    assert.deepEqual((await fill(filled, { 이름: "선우진" })).at, ["0,2 선우진"], "다시 채우면 그 이름을 바꾼다")

    const words = await form(table(td("담당 부서") + td("사회통계국"), td("소속") + td("전남대학교"), td("선정 규모") + td("30개 내외")))
    assert.deepEqual(await fieldsOf(words), ["0,0 담당 부서=사회통계국", "1,0 소속=전남대학교", "2,0 선정 규모=30개 내외"], "이름 낱말(계·학교)이 든 값")

    const card = await form(table(td("성 명", 'rowspan="2"') + td("(한글) 홍길동") + td("연락처", 'rowspan="2"') + td("(휴대전화) 010-0000-0000"), td("(한자) 洪吉童") + td("(집) 02-000-0000")))
    assert.deepEqual((await fieldsOf(card)).filter(f => f.startsWith("0,")), ["0,0 성 명=(한글) 홍길동", "0,2 연락처=(휴대전화) 010-0000-0000"])
  })

  it("항목 번호가 앞에 인쇄된 이름은 번호를 빼고 주어도 채운다", async () => {
    const doc = await form(table(
      td("① 성 명(상호)") + td() + td("② 생년월일<br>(사업자등록번호)") + td(),
      td("주소지") + td() + td("1. 주 소") + td(),
      td("가) 사업 기간") + td() + td("1.5톤 이하") + td(),
      td("신청인", 'rowspan="2"') + td("㉑ 직업", 'colspan="3"'),
      td("㉒ 전화번호", 'colspan="3"')))
    const r = await fill(doc, { 성명: "갑", 생년월일: "을", 주소: "병", "사업 기간": "정", "5톤 이하": "무", 직업: "기", "㉒ 전화번호": "경" })
    assert.deepEqual(r.at, ["0,1 갑", "0,3 을", "1,3 병", "2,1 정", "3,1 ㉑ 직업 기", "4,1 ㉒ 전화번호 경"])
    assert.deepEqual(r.unmatched, ["5톤 이하"])
  })

  it("이름표 꼴이 아닌 글도 입력 이름과 꼭 같고 옆이 비어 있으면 채운다", async () => {
    const long = "최근 3년간 같은 사업으로 국가나 지방자치단체에서 받은 보조금 총액과 그 내역"
    const doc = await form(table(td("1. 사 업 명") + td(), td("2. 착수 예정일") + td("년  월  일"), td(long) + td(), td("3. 추진 배경") + td("지역 상권이 줄고 있음")))
    const r = await fill(doc, { 사업명: "갑", "착수 예정일": "2027. 1. 2.", [long]: "없음", "추진 배경": "을" })
    assert.deepEqual([r.at, r.unmatched], [["0,1 갑", "1,1 2027. 1. 2.", "2,1 없음"], ["추진 배경"]], "글이 든 칸은 덮지 않는다")
  })

  it("고르기 칸은 이름 낱말이 들거나 괄호가 전각이거나 표지가 뒤에 와도 지우지 않고, 이름표 옆에 비켜 적지도 않는다", async () => {
    for (const cell of ["[ ] 보험 [ ] 일반", "［ ］양도ㆍ양수 ［ ］상속 ［ ］기타", "제조소[ ]<br>저장소[ ]<br>취급소[ ]", "자택[ ]", "해당자료 제출 □", "[ ] 대표자 변경 [ ] 기타 변경사항"]) {
      const doc = await form(table(td("신청 여부", 'colspan="2"') + td(cell, 'colspan="3"'), td("비고", 'colspan="2"') + td("", 'colspan="3"')))
      const r = await fill(doc, { "신청 여부": "갑" })
      assert.deepEqual([r.at, r.unmatched], [[], ["신청 여부"]], cell)
      assert.equal(await sectionOf(r.buffer), await sectionOf(doc), cell)
    }
  })

  it("입력란 목록: 고르기 칸은 이름이 아니라 왼쪽 이름의 고를 항목이다", async () => {
    for (const [name, options] of [["당사자 구분", "[ ] 신청인 [ ] 피신청인"], ["견적 구분", "[ ] 보험 [ ] 일반"]]) {
      const pair = await form(table(td("접수번호") + td("", 'colspan="3"'), td(name, 'colspan="2"') + td(options, 'colspan="2"')))
      assert.deepEqual(await fieldsOf(pair), ["0,0 접수번호=", `1,0 ${name}=${options}`])
    }
    const next = await form(table(td("사업명") + td("", 'colspan="2"'), td("갈등 관리") + td("□ 이해관계자 간 갈등 발생 가능 □ 민원 발생 가능 (갈등요소:        )") + td("■ 해당 없음")))
    assert.deepEqual(await fieldsOf(next), ["0,0 사업명=", "1,0 갈등 관리=□ 이해관계자 간 갈등 발생 가능 □ 민원 발생 가능", "1,1 갈등요소="])
    const beside = await form(table(td("접수번호") + td("", 'colspan="2"') + td("접수일") + td("", 'colspan="2"'), td("정비업체", 'rowspan="2"') + td("주소", 'colspan="2"') + td("", 'colspan="3"'),
      td("견적 구분", 'colspan="2"') + td("[ ] 보험 [ ] 일반", 'colspan="3"')))
    assert.deepEqual((await fieldsOf(beside)).slice(-2), ["1,1 주소=", "2,1 견적 구분=[ ] 보험 [ ] 일반"])
    const list = await form(table(td("접수번호") + td("", 'colspan="4"'),
      td("변경구분", 'rowspan="4"') + td("[ ] 예금계좌 변경", 'colspan="2"') + td("금융기관명", 'rowspan="2" colspan="2"'), td("[ ] 계좌입금으로 변경", 'colspan="2"'),
      td("[ ] 전용계좌로 변경", 'colspan="2"') + td("계좌번호", 'rowspan="2" colspan="2"'), td("[ ] 현금지급으로 변경", 'colspan="2"')))
    assert.deepEqual(await fieldsOf(list), ["0,0 접수번호=", "1,0 변경구분=[ ] 예금계좌 변경", "1,3 금융기관명=", "3,3 계좌번호="])
    const r = await fill(list, { 금융기관명: "가나은행", 계좌번호: "1-2", "계좌입금으로 변경": "☑" })
    assert.deepEqual([r.at, r.unmatched], [["1,3 금융기관명 가나은행", "2,1 [√] 계좌입금으로 변경", "3,3 계좌번호 1-2"], []])
  })
})
