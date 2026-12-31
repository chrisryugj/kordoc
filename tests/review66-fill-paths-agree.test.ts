/**
 * 채우기 두 경로(원본 보존 fillHwpx · 읽은 블록 fillFormFields)가 같은 이름을 같은 칸에 쓰는지.
 * 표마다 이름을 넣고 두 경로가 쓴 칸(표·행·열)과 그 칸 글을 함께 본다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, fillHwpx, fillFormFields, extractFormFields } from "../src/index.js"
import type { FillInput } from "../src/form/match.js"
import type { IRBlock, IRTable } from "../src/types.js"

const KEEP = { layoutTables: "keep", keepTrailingEmptyCols: true } as const
const table = (...rows: string[]): string => `<table>\n${rows.map(r => `<tr>${r}</tr>`).join("\n")}\n</table>`
const td = (text = "", attr = ""): string => `<td${attr && " " + attr}>${text}</td>`
const tablesOf = (blocks: IRBlock[]): IRTable[] =>
  blocks.flatMap(b => (b.table ? [b.table, ...b.table.cells.flatMap(row => row.flatMap(c => tablesOf(c?.blocks ?? [])))] : []))

async function edit(doc: ArrayBuffer | Uint8Array, change: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(doc)
  const xml = await zip.file("Contents/section0.xml")!.async("string"), next = change(xml)
  assert.notEqual(next, xml, "시험 문서를 고치지 못했다")
  zip.file("Contents/section0.xml", next)
  return zip.generateAsync({ type: "arraybuffer" })
}

/** 두 경로로 채우고 쓴 칸 "표:행,열 글" 목록이 같은지 본 뒤 그 목록과 경고를 준다 */
async function fill(md: string, values: Record<string, FillInput>, change?: (xml: string) => string): Promise<{ at: string[]; warnings: string[]; text: string }> {
  const made = await markdownToHwpx(md), doc = change ? await edit(made, change) : made
  const src = await parse(doc, KEEP)
  assert.ok(src.success)
  const ir = fillFormFields(src.blocks, values), hx = await fillHwpx(doc, values)
  const out = await parse(hx.buffer, KEEP)
  assert.ok(out.success)
  const where = (filled: typeof ir.filled, blocks: IRBlock[]): string[] => {
    const tables = tablesOf(blocks)
    return filled.map(f => (f.target ? `${f.target.table}:${f.target.row},${f.target.col} ${tables[f.target.table].cells[f.target.row][f.target.col].text.replace(/\s+/g, " ").trim()}` : `본문 ${f.value}`)).sort()
  }
  const a = where(ir.filled, ir.blocks), b = where(hx.filled, out.blocks)
  assert.deepEqual(a, b, "두 경로가 쓴 칸이 다르다")
  return { at: b, warnings: (hx.warnings ?? []).filter(w => w.startsWith("입력")), text: out.markdown }
}

describe("채우기 두 경로가 같은 칸에 쓴다", () => {
  it("이름표 칸이 이어지는 신청서: 넓은 이름표 칸 안, 이름 뒤에 적는다", async () => {
    const md = table(
      td("신고인", 'rowspan="2"') + td("성명", 'colspan="3"') + td("생년월일", 'colspan="2"'),
      td("주소", 'colspan="3"') + td("전화번호", 'colspan="2"'),
      td("신고사유") + td("", 'colspan="5"'))
    assert.deepEqual((await fill(md, { 성명: "갑", 주소: "을", 전화번호: "병", 신고사유: "정" })).at,
      ["0:0,1 성명 갑", "0:1,1 주소 을", "0:1,4 전화번호 병", "0:2,1 정"])
  })

  it("서식 머리 줄: \"접수번호\" 값이 옆 이름 \"접수일\" 을 덮지 않는다", async () => {
    for (const last of [td("처리기간 30일", 'colspan="4"'), td("처리기간", 'colspan="2"') + td("30일", 'colspan="2"')]) {
      const md = table(td("신청서", 'colspan="8"'), td("접수번호", 'colspan="2"') + td("접수일", 'colspan="2"') + last)
      assert.deepEqual((await fill(md, { 접수번호: "12", 접수일: "오늘" })).at, ["0:1,0 접수번호 12", "0:1,2 접수일 오늘"])
    }
  })

  it("「제 호」 칸은 제와 호 사이에 번호를 적는다", async () => {
    assert.deepEqual((await fill(table(td("제 호") + td("") + td("발급일") + td("")), { 제호: "제 12 호", 발급일: "오늘" })).at, ["0:0,0 제 12 호", "0:0,3 오늘"])
  })

  it("칸이 \"(전화번호: )\" 하나면 이름표가 아니라 값 자리다", async () => {
    const md = table(td("사업장 소재지") + td("(전화번호: )"), td("전화번호") + td(""))
    assert.deepEqual((await fill(md, { "사업장 소재지": "서울", 전화번호: "02" })).at, ["0:0,1 서울 (전화번호: )", "0:1,1 02"])
  })

  it("묶음 이름표 칸에는 쓰지 않고 서명란에 쓴다", async () => {
    const md = table(
      td("신청인", 'rowspan="2"') + td("성명") + td(""),
      td("주소") + td(""),
      td("신청인", 'colspan="2"') + td("(서명 또는 인)"))
    assert.deepEqual((await fill(md, { 신청인: "갑", 성명: "을" })).at, ["0:0,2 을", "0:2,2 갑 (서명 또는 인)"])
  })

  it("묶음 이름표가 뒤 표에 설명과 함께 다시 나와도 설명 글을 덮지 않는다", async () => {
    const md = [
      table(td("신청내용", 'rowspan="2"') + td("구분") + td("") + td("소속") + td(""), td("인정일자") + td("") + td("비고") + td("")), "", "작성방법", "",
      table(td("신청내용") + td("1. 구분은 신청하는 이유에 따라 적습니다")),
    ].join("\n")
    const r = await fill(md, { 신청내용: "갑" })
    assert.deepEqual(r.at, [])
    assert.match(r.text, /1\. 구분은 신청하는 이유/)
  })

  it("넓은 가운데 이름표 칸(주소)은 옆이 짧은 이름표 두 줄이어도 이름 뒤에 적는다", async () => {
    const md = table(
      td("신고인", 'rowspan="2"') + td("주소", 'rowspan="2" colspan="3"') + td("전화번호", 'colspan="2"'),
      td("팩스번호", 'colspan="2"'))
    assert.deepEqual((await fill(md, { 주소: "서울", 팩스번호: "02" })).at, ["0:0,1 주소 서울", "0:1,4 팩스번호 02"])
  })

  it("묶음 머리 아래 하위 머리는 덮지 않고, 시각은 쓴다", async () => {
    const head = table(td("구분") + td("구매 현황", 'colspan="2"'), td("1분기") + td("총 가구수") + td("소화기 수"), td("2분기") + td("1") + td("2"))
    const r = await fill(head, { "구매 현황": "갑" })
    assert.deepEqual(r.at, [])
    const time = table(td("시간", 'colspan="2"') + td("내용"), td("10:00~10:05") + td("5분") + td("개회"), td("10:05~10:20") + td("15분") + td("발표"))
    assert.deepEqual((await fill(time, { 시간: ["9시", "10시"] })).at, ["0:1,0 9시", "0:2,0 10시"])
  })

  it("확인란 하나로 시작하는 칸은 고르기 칸이라 덮지 않는다", async () => {
    for (const box of ["☐ 완료 (예: 홍보물 배부)", "[ ] 측정검사지"]) {
      const r = await fill(table(td("검토 결과") + td(box), td("비고") + td("")), { "검토 결과": "갑", 비고: "을" })
      assert.deepEqual(r.at, ["0:1,1 을"], box)
      assert.match(r.warnings.join("\n"), /고르기 칸/, box)
    }
  })

  it("머리 아래가 단위뿐인 칸은 단위 앞에 적는다", async () => {
    const md = table(td("구분") + td("수량") + td("면적"), td("") + td("개") + td("㎢"), td("") + td("개") + td("㎢"))
    assert.deepEqual((await fill(md, { 수량: ["3", "4"], 면적: ["5"] })).at, ["0:1,1 3 개", "0:1,2 5 ㎢", "0:2,1 4 개"])
  })

  it("위쪽 머리 아래가 비었으면 아래쪽 같은 이름의 칸 안에 적지 않는다", async () => {
    const md = table(
      td("시험 항목", 'colspan="2"') + td("감점 기준", 'colspan="2"') + td("감점 방법", 'colspan="2"'),
      td("", 'colspan="2"') + td("", 'colspan="2"') + td("", 'colspan="2"'),
      td("시험 항목", 'colspan="2"') + td("감점 기준", 'colspan="2"') + td("감점 방법", 'colspan="2"'),
      td("굴절 코스를 지나는 시험입니다", 'colspan="2"') + td("5", 'colspan="2"') + td("검지선에 닿을 때마다 감점합니다", 'colspan="2"'))
    assert.deepEqual((await fill(md, { "시험 항목": "갑" })).at, ["0:1,0 갑"])
  })

  it("이름 낱말이 들어도 값인 칸: 문서번호, 끝을 비운 기간, 괄호 안내뿐인 칸", async () => {
    const md = table(
      td("문서번호 :") + td("인사과-34438"), td("결재일시 :") + td("2026. 7. 31."),
      td("시행기간") + td("계획인가일 ~ 일"), td("수령계좌") + td("(은행명) (계좌번호)"))
    assert.deepEqual((await fill(md, { 문서번호: "총무과-1", 시행기간: "올해", 수령계좌: "국민" })).at, ["0:0,1 총무과-1", "0:2,1 올해", "0:3,1 국민"])
  })

  it("이름 줄 아래가 빈자리 줄인 옆 칸은 제 이름이 있는 다른 칸이다", async () => {
    const r = await fill(table(td("업소 이름표") + td("허가연월일<br>년 월 일"), td("비고") + td("")), { "업소 이름표": "갑", 비고: "을" })
    assert.deepEqual(r.at, ["0:1,1 을"])
  })

  it("서명란 \"성명 :      (서명 또는 인)\" 은 쌍점과 날인 표시를 두고 그 사이에 적는다", async () => {
    const spread = (xml: string): string => xml.replaceAll("성명 :", "성명 :         ")
    const md = table(td("구분") + td("내용"), td("신고인") + td("성명 : (서명 또는 인)"), td("대리인") + td("성명 (서명 또는 인)"))
    for (const change of [undefined, spread])
      assert.deepEqual((await fill(md, { 신고인: "갑", 대리인: "을" }, change)).at, ["0:1,1 성명 : 갑 (서명 또는 인)", "0:2,1 성명 을 (서명 또는 인)"])
    assert.deepEqual((await fill(md, { 신고인: "갑", 성명: "을" })).at.filter(x => x.includes("갑")), [], "이름이 따로 있으면 그 이름의 자리다")
  })

  it("\"직위\"처럼 사람이 아닌 것을 묻는 이름의 값은 옆 \"성명 : (서명 또는 인)\" 에 적지 않고 알린다", async () => {
    const md = table(td("구분") + td("내용"), td("직위") + td("성명 : (서명 또는 인)"), td("주 소") + td("성명 (서명 또는 인)"), td("신고인") + td("성명 : (서명 또는 인)"))
    const r = await fill(md, { 직위: "갑", 주소: "을", 신고인: "병" })
    assert.deepEqual(r.at, ["0:3,1 성명 : 병 (서명 또는 인)"])
    assert.equal(r.warnings.length, 2)
    assert.deepEqual((await fill(table(td("직위") + td("(서명 또는 인)"), td("비고") + td("")), { 직위: "갑" })).at, ["0:0,1 갑 (서명 또는 인)"], "이름표 없는 서명란은 값 자리다")
  })

  it("사람마다 한 줄인 \"성명 (서명 또는 인)\" 에는 이름 하나를 첫 줄에만, 배열은 차례로 적는다", async () => {
    const rows = (...who: string[]): string => table(...who.map(w => td(w) + td("성명 (서명 또는 인)")))
    assert.deepEqual((await fill(rows("신청인", "대리인", "보증인"), { 성명: "갑" })).at, ["0:0,1 성명 갑 (서명 또는 인)"])
    assert.deepEqual((await fill(rows("1", "2"), { 성명: ["갑", "을"] })).at, ["0:0,1 성명 갑 (서명 또는 인)", "0:1,1 성명 을 (서명 또는 인)"])
    assert.deepEqual((await fill(table(td("성명") + td(""), td("위와 같이 신청합니다") + td("성명 (서명 또는 인)")), { 성명: "갑" })).at,
      ["0:0,1 갑", "0:1,1 성명 갑 (서명 또는 인)"], "이름 칸을 채운 뒤 서명란에도 적는다")
  })

  it("왼쪽 행 머리(\"가구원\")의 값이 표 아래의 인쇄된 문장을 덮지 않는다", async () => {
    const md = table(td("구분") + td("내용", 'colspan="3"'), td("가구원", 'rowspan="3"') + td("관계") + td("성명") + td("직업"), td() + td() + td(), td() + td() + td(),
      td("위와 같이 교육지원을 신청합니다.", 'colspan="4"'))
    assert.match((await fill(md, { 가구원: "갑" })).text, /위와 같이 교육지원을 신청합니다/)
    assert.deepEqual((await fill(md, { 직업: "을" })).at, ["0:2,3 을"])
  })

  it("줄 끝에 빈칸이 있는 두 단 머리(\"과징금 ⏎또는 ⏎과태료⏎(원)\")도 아래 칸에 적는다", async () => {
    const rows = [td("사건 처리 자료", 'colspan="6"'), td("피심인", 'colspan="2"') + ["사건번호", "과징금<br>또는<br>과태료<br>(원)", "접수일", "비고"].map(t => td(t, 'rowspan="2"')).join(""), td("상호") + td("등록번호"), td().repeat(6)]
    const spaced = (xml: string): string => xml.replace("과징금", "과징금 ").replace("또는", "또는 ")
    assert.deepEqual((await fill(table(...rows), { 사건번호: "갑", 접수일: "을", 비고: "병" }, spaced)).at, ["0:3,2 갑", "0:3,4 을", "0:3,5 병"])
  })

  it("한컴 전용 글자로 적힌 두 자리 번호(\"㉖\")도 이름표 번호로 읽고, 입력란 이름은 표준 글자로 낸다", async () => {
    const pua = (xml: string): string => xml.replace("㉖", "\u{F028A}\u{F0298}").replace("㉗", "\u{F028A}\u{F0299}")
    const md = table(td("㉖ 발행 번호") + td("㉗ 양도소득금액"), td("㉘ 비고") + td())
    const src = await parse(await edit(await markdownToHwpx(md), pua), KEEP)
    assert.ok(src.success)
    assert.ok(!extractFormFields(src.blocks).fields.some(f => /[\u{E000}-\u{F8FF}\u{F0000}-\u{10FFFF}]/u.test(f.label)))
    assert.deepEqual((await fill(md, { "㉘ 비고": "갑" }, pua)).at, ["0:1,1 갑"])
    assert.ok(!(await fill(md, { "㉖ 발행 번호": "갑" }, pua)).at.some(x => x.startsWith("0:0,1")), "옆 이름표를 덮지 않는다")
  })

  it("묶음 이름(\"소요 재원\") 옆에 하위 이름표가 세로로 놓이고 그 옆에 값이 적혀 있으면 하위 이름표를 덮지 않는다", async () => {
    const md = table(td("구분") + td("내용", 'colspan="2"'), td("소요<br>재원", 'rowspan="3"') + td("총규모") + td("총 844 백만원"), td("재원별 규모") + td("□ 국비 ☑ 시·도"), td("집행 방식") + td("직접 수행, 위탁 병행"))
    assert.deepEqual((await fill(md, { "소요 재원": "갑" })).at, [])
    assert.deepEqual((await fill(md, { 총규모: "을" })).at, ["0:1,2 을"])
    // 이름이 적힌 명단("참석자" 2행 | "가온" · "나래")은 배열 값으로 다시 채운다
    const list = table(td("참석자", 'rowspan="2"') + td("홍길동") + td("010-0000-0001"), td("성춘향") + td("010-0000-0002"))
    assert.equal((await fill(list, { 참석자: ["임꺽정", "장길산"] })).at[0], "0:0,1 임꺽정")
  })

  it("\"카테고리 | 구정소식\" 아래 표 폭 전체에 원고가 적힌 서식은 옆 칸에 쓰고 원고를 덮지 않는다", async () => {
    const body = td("□ 상자텃밭 회수 안내<br>○ 사업내용: 보급된 상자텃밭을 무상으로 회수<br>○ 문의: 공원녹지과", 'colspan="2"')
    assert.deepEqual((await fill(table(td("카테고리") + td("구정소식"), body), { 카테고리: "문화교육" })).at, ["0:0,1 문화교육"])
    // 옆 칸이 다른 이름표면 옆도 아래 원고도 덮지 않는다
    assert.deepEqual((await fill(table(td("신청인") + td("대표자"), body), { 신청인: "갑" })).at, [])
    // 아래 행이 열마다 나뉘거나 비어 있으면 종전처럼 열 머리다
    assert.deepEqual((await fill(table(td("카테고리") + td("구정소식"), td("가") + td("나")), { 카테고리: "갑" })).at, ["0:1,0 갑"])
  })

  it("겹쳐 쓴 번호가 붙은 옆 머리(\"⑳ 신고일\")를 값으로 덮지 않는다", async () => {
    const md = table(td("구분") + td("양도자산 내역", 'colspan="2"') + td("번호 신고ㆍ결정ㆍ경정일"), td("당초") + td("양도일") + td("소재지") + td())
    const drawn = (xml: string): string => xml.replace("번호 신고", '</hp:t><hp:compose circleType="SHAPE_CIRCLE" charSz="0" composeType="SPREAD" composeText="20"/><hp:t>신고')
    const src = await edit(await markdownToHwpx(md), drawn), shown = await parse(src, KEEP)
    assert.ok(shown.success && JSON.stringify(shown.blocks).includes("⑳신고"), "겹친 번호가 읽힌다")
    assert.deepEqual((await fill(md, { "양도자산 내역": "갑" }, drawn)).at, [])
    const items = table(td("구분") + td("㉝ 가산세 계") + td("㉞ 기신고ㆍ결정ㆍ경정 세액"), td("당초") + td("10") + td("20"), td("수정") + td("30") + td("40"))
    assert.ok(!(await fill(items, { "㉝ 가산세 계": "갑" })).at.some(x => x.startsWith("0:0,2")), "옆 번호 항목명을 덮지 않는다")
  })

  it("자간을 넓게 띄운 \"성명        (서명 또는 인)\" 칸 오른쪽 끝의 \"주민등록번호\" 칸에도 이름 뒤에 적는다", async () => {
    const md = table(td("1", 'rowspan="2"') + td("성명<br>(서명 또는 인)", 'colspan="2"') + td("주민등록번호"), td("주소", 'colspan="3"'))
    const wide = (xml: string): string => xml.replace("(서명 또는 인)", " ".repeat(40) + "(서명 또는 인)")
    assert.deepEqual((await fill(md, { 주민등록번호: "갑" }, wide)).at, ["0:0,3 주민등록번호 갑"])
  })

  it("쌍점 없는 \"성 명 (인)\" 칸은 이름을 두고 그 뒤에 적는다", async () => {
    assert.deepEqual((await fill(table(td("확인자") + td("성 명 (인)"), td("비고") + td("")), { 확인자: "갑" })).at, ["0:0,1 성 명 갑 (인)"])
  })

  it("줄 끝이 \"또는\" 인 값은 두 줄이어도 이름표로 보지 않는다", async () => {
    const md = table(td("업무명") + td("총조사") + td("분야") + td("업무보조원 또는<br>전산요원") + td("응시번호") + td("미기입"))
    assert.deepEqual((await fill(md, { 업무명: "갑", 응시번호: "7" })).at, ["0:0,1 갑", "0:0,5 7"])
  })

  it("줄바꿈 자리만 다른 같은 견본 글은 두 번째 등장에도 쓴다", async () => {
    const md = [table(td("담당 부서") + td("견본 글을<br>적는 곳입니다")), "", "다음", "", table(td("담당 부서") + td("견본 글을 적는<br>곳입니다"))].join("\n")
    assert.deepEqual((await fill(md, { "담당 부서": "총무과" })).at, ["0:0,1 총무과", "1:0,1 총무과"])
  })
})

describe("본문 이름표와 표 번호", () => {
  it("네 칸 넘게 띄운 이름표 줄(\"장      소 :\")과 두 어절 이름표(\"경정   내역 :\")도 채운다", async () => {
    const r = await fill("1. 장 소 : 회의실\n\n2. 경정 내역 : 없음\n", { 장소: "강당", "경정 내역": "있음" },
      xml => xml.replace("장 소 :", "장        소 :").replace("경정 내역 :", "경정    내역 :"))
    assert.deepEqual(r.at, ["본문 강당", "본문 있음"])
    assert.match(r.text, /소 : 강당/)
    assert.match(r.text, /내역 : 있음/)
  })

  it("머리말에 표가 있어도 채운 칸의 표 번호가 읽은 표 번호와 같다", async () => {
    const md = [table(td("성명") + td("")), "", "다음", "", table(td("주소") + td(""))].join("\n")
    const r = await fill(md, { 성명: "갑", 주소: "을" }, xml => {
      const tbl = /<hp:tbl [\s\S]*?<\/hp:tbl>/.exec(xml)![0].replace(/성명/g, "로고")
      const at = xml.indexOf("<hp:run", xml.indexOf("<hp:p ")), end = xml.indexOf(">", at) + 1
      return xml.slice(0, end) + `<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${tbl}</hp:run></hp:p></hp:subList></hp:header></hp:ctrl>` + xml.slice(end)
    })
    assert.deepEqual(r.at, ["0:0,1 갑", "1:0,1 을"])
  })

  it("왼쪽 행 머리가 있는 두 단 머리 표: 머리 아래 자료 칸에 적는다", async () => {
    const md = table(
      td("신청서", 'colspan="6"'),
      td("토지에 관한 사항", 'rowspan="4" colspan="2"') + td("소재지", 'rowspan="2"') + td("지목", 'colspan="2"') + td("면적", 'rowspan="2"'),
      td("법정") + td("현실"),
      td() + td() + td() + td(),
      td() + td() + td() + td())
    assert.deepEqual((await fill(md, { 소재지: "갑", 법정: "을", 현실: "병", 면적: "정" })).at, ["0:3,2 갑", "0:3,3 을", "0:3,4 병", "0:3,5 정"])
    assert.deepEqual((await fill(md, { 지목: "을" })).at, [])
  })

  it("이름만 이어지는 머리 줄(\"접수번호 | 접수일 | 처리기간 30일\")의 이름을 입력란으로 낸다", async () => {
    const md = table(td("신청서", 'colspan="8"'), td("접수번호", 'colspan="2"') + td("접수일", 'colspan="2"') + td("처리기간 30일", 'colspan="4"'), td("비고") + td("", 'colspan="7"'))
    const doc = await parse(await markdownToHwpx(md), KEEP)
    assert.ok(doc.success)
    assert.deepEqual(extractFormFields(doc.blocks).fields.map(f => [f.label, f.value]), [["접수번호", ""], ["접수일", ""], ["비고", ""]])
  })

  it("결재문서 발신 줄의 문서번호는 입력란으로 내지 않는다", async () => {
    const doc = await parse(await markdownToHwpx(table(td("시행") + td("예방과-299") + td("(") + td("2026. 7. 1.") + td(")"))), KEEP)
    assert.ok(doc.success)
    assert.ok(!extractFormFields(doc.blocks).fields.some(f => f.label.includes("예방과")))
  })
})
