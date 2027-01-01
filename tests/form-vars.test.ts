/** 변수 틀 채우기: {{이름}} 값, {{#목록}}…{{/목록}} 반복·조건 (src/form/vars.ts) */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillVars, listVars, type VarValue } from "../src/form/vars.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { scanSectionXml } from "../src/roundtrip/source-map.js"
import { budget } from "./time-budget.js"

const SECTION = "Contents/section0.xml"
const sectionOf = async (buf: ArrayBuffer): Promise<string> => (await JSZip.loadAsync(buf)).file(SECTION)!.async("string")
/** 구역 XML 을 고친 문서 */
async function withSection(buf: ArrayBuffer, edit: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(buf), before = await zip.file(SECTION)!.async("string"), after = edit(before)
  assert.notEqual(after, before, "시험이 구역을 고치지 못함")
  zip.file(SECTION, Buffer.from(after, "utf8"))
  return zip.generateAsync({ type: "arraybuffer" })
}
const mdOf = async (buf: ArrayBuffer): Promise<string> => { const r = await parse(buf); assert.ok(r.success); return r.success ? r.markdown : "" }
const fillMd = async (md: string, data: { [k: string]: VarValue }) => { const r = await fillVars(await markdownToHwpx(md), data); return { ...r, md: await mdOf(r.buffer) } }
/** 표 줄 번호·줄 수·칸 배치가 맞는지 */
function checkTable(xml: string, rows: number): void {
  const t = scanSectionXml(xml, 0).tables[0]
  assert.equal(t.rows.length, rows)
  assert.equal(/\browCnt="(\d+)"/.exec(xml.slice(t.start))![1], String(rows))
  t.rows.forEach((row, r) => row.forEach(c => assert.equal(c.rowAddr, r)))
}

const ROWS = "| 연번 | 성명 | 소속 |\n|---|---|---|\n| {{#명단}}{{@번호}} | {{성명}} | {{소속}}{{/명단}} |\n| 계 | {{합계}}명 | |\n"
const PEOPLE = [{ 성명: "김가온", 소속: "총무과" }, { 성명: "박하늘" }, { 성명: "이나라", 소속: "기획과" }]

test("값: 여러 곳, 띄어 쓴 이름, 묶음 안의 값, 글자 그대로 들어가는 기호", async () => {
  const r = await fillMd("# {{제목}}\n\n{{성 명}} 님, {{성명}} 님 ({{신청인.주소}})\n\n문의 {{전화}}", { 제목: "안내 <1> & \"2\"", 성명: "홍길동", 신청인: { 주소: "가온시 1" } })
  assert.match(r.md, /홍길동 님, 홍길동 님 \(가온시 1\)/)
  assert.match(r.md, /안내 <1> & "2"/)
  assert.match(r.md, /\{\{전화\}\}/)
  assert.deepEqual([...r.used].sort(), ["성명", "신청인", "제목"])
  assert.match(r.warnings.join(), /값이 없어 그대로 둔 변수: \{\{전화\}\}/)
  assert.equal(r.filled.length, 4)
})

test("표: 줄을 항목마다 늘리고 줄 번호·줄 수·표 높이를 맞춘다", async () => {
  const src = await markdownToHwpx(ROWS), r = await fillVars(src, { 명단: PEOPLE, 합계: 3 })
  const xml = await sectionOf(r.buffer), md = await mdOf(r.buffer)
  checkTable(xml, 5)
  assert.match(md, /\| 1 \| 김가온 \| 총무과 \|\n\| 2 \| 박하늘 \| +\|\n\| 3 \| 이나라 \| 기획과 \|\n\| 계 \| 3명 \|/)
  assert.deepEqual(r.warnings, [])
  const height = (x: string): number => +/<hp:sz\b[^>]*\bheight="(\d+)"/.exec(x.slice(x.indexOf("<hp:tbl")))![1]
  const row = +/<hp:cellSz\b[^>]*\bheight="(\d+)"/.exec(xml)![1]
  assert.equal(height(xml), height(await sectionOf(src)) + 2 * row)
})

test("표: 비었거나 하나뿐인 목록, 줄이 모두 없어지는 표", async () => {
  const none = await fillMd(ROWS, { 명단: [], 합계: 0 })
  assert.doesNotMatch(none.md, /\{\{/)
  assert.match(none.md, /\| 계 \| 0명 \|/)
  checkTable(await sectionOf(none.buffer), 2)
  checkTable(await sectionOf((await fillMd(ROWS, { 명단: [PEOPLE[0]], 합계: 1 })).buffer), 3)
  const src = await withSection(await markdownToHwpx("앞\n\n| {{#명단}}{{성명}} | {{소속}}{{/명단}} |\n|---|---|\n\n뒤"), xml => xml.replace("앞", "위"))
  const all = await fillVars(src, { 명단: [] })
  checkTable(await sectionOf(all.buffer), 1)
  assert.doesNotMatch(await mdOf(all.buffer), /\{\{/)
})

test("표: 늘린 줄 옆의 세로로 합친 칸은 늘린 만큼 덮고, 걸친 줄만 덮으면 그대로 둔다", async () => {
  const table = (tail: string): string => `<table><tr><td>구분</td><td>성명</td><td>소속</td></tr><tr><td rowspan="2">참석</td><td>성명</td><td>소속</td></tr><tr><td>{{#명단}}{{성명}}</td><td>{{소속}}${tail}</td></tr><tr><td>계</td><td>명</td><td>끝</td></tr></table>`
  const r = await fillVars(await markdownToHwpx(table("{{/명단}}")), { 명단: PEOPLE })
  const xml = await sectionOf(r.buffer), t = scanSectionXml(xml, 0).tables[0]
  checkTable(xml, 6)
  assert.equal(t.rows[1][0].rowSpan, 4)
  assert.deepEqual(t.rows.map(row => row.length), [3, 3, 2, 2, 2, 3])
  const two = "<table><tr><td rowspan=\"2\">가</td><td>{{#명단}}{{성명}}</td></tr><tr><td>{{소속}}{{/명단}}</td></tr><tr><td>끝</td><td>끝</td></tr></table>"
  const pair = await fillVars(await markdownToHwpx(two), { 명단: PEOPLE })
  checkTable(await sectionOf(pair.buffer), 7)
  assert.deepEqual(scanSectionXml(await sectionOf(pair.buffer), 0).tables[0].rows.map(row => row[0].rowSpan), [2, 1, 2, 1, 2, 1, 1])
  const below = "<table><tr><td>{{#명단}}{{성명}}</td><td rowspan=\"2\">{{소속}}{{/명단}}</td></tr><tr><td>끝</td></tr></table>"
  const last = scanSectionXml(await sectionOf((await fillVars(await markdownToHwpx(below), { 명단: PEOPLE })).buffer), 0).tables[0]
  assert.deepEqual(last.rows.map(row => row.map(c => c.rowSpan)), [[1, 1], [1, 1], [1, 2], [1]])
  const cut = "<table><tr><td rowspan=\"2\">가</td><td>나</td></tr><tr><td>{{#명단}}{{성명}}</td></tr><tr><td>{{소속}}</td><td>{{@번호}}{{/명단}}</td></tr><tr><td>{{합계}}</td><td>명</td></tr></table>"
  const kept = await fillVars(await markdownToHwpx(cut), { 명단: PEOPLE, 합계: 3 })
  assert.match(kept.warnings.join(), /합쳐진 칸에 걸쳤습니다/)
  assert.match(await mdOf(kept.buffer), /\{\{#명단\}\}/)
  assert.doesNotMatch(await mdOf(kept.buffer), /합계/)
  assert.deepEqual(kept.filled.map(f => f.label), ["합계"])
})

test("표: 합친 칸이 시작하는 줄을 지우면 그 칸은 남은 줄로 옮기고, 바깥선은 표 끝에 남는다", async () => {
  const table = `<table><tr><td>구분</td><td>성명</td><td>소속</td></tr><tr><td rowspan="2">{{부서}} 참석</td><td>{{#명단}}{{성명}}</td><td>{{소속}}{{/명단}}</td></tr><tr><td>외부</td><td>강사</td></tr><tr><td>{{#비고}}비고</td><td>{{.}}</td><td>끝{{/비고}}</td></tr></table>`
  const src = await markdownToHwpx(table, { gongmun: { preset: "report" } })
  const r = await fillVars(src, { 명단: [], 부서: "총무과", 비고: "" }), xml = await sectionOf(r.buffer), t = scanSectionXml(xml, 0).tables.at(-1)!
  assert.deepEqual(r.warnings.filter(w => !w.startsWith("미리보기")), [])
  assert.deepEqual(t.rows.map(row => row.map(c => [c.rowAddr, c.colAddr, c.rowSpan])), [[[0, 0, 1], [0, 1, 1], [0, 2, 1]], [[1, 0, 1], [1, 1, 1], [1, 2, 1]]])
  assert.match(await mdOf(r.buffer), /\| 총무과 참석 \| 외부 \| 강사 \|/)
  const header = async (b: ArrayBuffer) => (await JSZip.loadAsync(b)).file("Contents/header.xml")!.async("string")
  const bottoms = async (b: ArrayBuffer) => {
    const head = await header(b), x = await sectionOf(b), last = scanSectionXml(x, 0).tables.at(-1)!.rowRanges.at(-1)!
    return [...x.slice(last.start, last.end).matchAll(/<hp:tc\b[^>]*\bborderFillIDRef="(\d+)"/g)].map(m => new RegExp(`<hh:borderFill\\b[^>]*\\bid="${m[1]}"[\\s\\S]*?(<hh:bottomBorder[^>]*>)`).exec(head)![1])
  }
  assert.deepEqual(await bottoms(r.buffer), await bottoms(src))
})

test("표: 목록 안의 목록, 한 줄에 둔 두 구획", async () => {
  const md = "| 부서 | 성명 |\n|---|---|\n| {{#부서}}{{이름}} | {{인원}}명 |\n| {{#직원}}{{@번호}} | {{성명}}({{이름}}){{/직원}}{{/부서}} |\n"
  const r = await fillMd(md, { 부서: [{ 이름: "총무과", 인원: 2, 직원: [{ 성명: "김가온" }, { 성명: "박하늘" }] }, { 이름: "기획과", 인원: 0, 직원: [] }] })
  assert.match(r.md, /총무과 \| 2명 \|\n\| 1 \| 김가온\(총무과\) \|\n\| 2 \| 박하늘\(총무과\) \|\n\| 기획과 \| 0명 \|/)
  checkTable(await sectionOf(r.buffer), 5)
  const two = await fillMd("| 가 | 나 | 다 | 라 |\n|---|---|---|---|\n| {{#하나}}1 | 2{{/하나}} | {{#둘}}{{.}} | 4{{/둘}} |\n", { 하나: true, 둘: ["ㄱ", "ㄴ"] })
  assert.match(two.md, /\| 1 \| 2 \| ㄱ \| 4 \|\n\| 1 \| 2 \| ㄴ \| 4 \|/)
})

test("문단: 사이의 표까지 반복하고, 사본의 개체 번호는 겹치지 않는다", async () => {
  const md = "앞\n\n{{#건}}\n\n{{제목}} 건\n\n| 항목 | 값 |\n|---|---|\n| {{#줄}}{{이름}} | {{값}}{{/줄}} |\n\n{{/건}}\n\n뒤"
  const r = await fillMd(md, { 건: [{ 제목: "첫", 줄: [{ 이름: "a", 값: 1 }, { 이름: "b", 값: 2 }] }, { 제목: "둘", 줄: [{ 이름: "c", 값: 3 }] }] })
  assert.match(r.md, /앞\n\n첫 건\n\n\| 항목 \| 값 \|\n\| --- \| --- \|\n\| a \| 1 \|\n\| b \| 2 \|\n\n둘 건\n\n\| 항목 \| 값 \|\n\| --- \| --- \|\n\| c \| 3 \|\n\n뒤/)
  const ids = [...(await sectionOf(r.buffer)).matchAll(/<hp:tbl\b[^>]*?\bid="(\d+)"/g)].map(m => m[1])
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids).size, 2)
})

test("문단: 표시가 첫 문단이면 구역 정의는 한 번만 남고, 비었을 때도 사라지지 않는다", async () => {
  const md = "{{#사람}}{{성명}} 귀하\n\n안내문{{/사람}}"
  for (const n of [0, 1, 3]) {
    const r = await fillVars(await markdownToHwpx(md), { 사람: PEOPLE.slice(0, n) }), xml = await sectionOf(r.buffer)
    assert.equal(xml.match(/<hp:secPr\b/g)?.length, 1, `${n}명`)
    assert.equal(xml.match(/<hp:colPr\b/g)?.length, 1, `${n}명`)
    assert.equal((await mdOf(r.buffer)).match(/귀하/g)?.length ?? 0, n)
  }
  const alone = await fillVars(await markdownToHwpx("{{#사람}}\n\n{{성명}}\n\n{{/사람}}"), { 사람: PEOPLE })
  assert.equal((await sectionOf(alone.buffer)).match(/<hp:secPr\b/g)?.length, 1)
  assert.match(await mdOf(alone.buffer), /김가온\n\n박하늘\n\n이나라/)
})

test("글: 문단 가운데 구획은 글만, 문단 전체를 감싼 구획은 문단을, 칸 하나면 칸 안의 줄을", async () => {
  const r = await fillMd("참석: {{#명단}}{{성명}}({{소속}}) {{/명단}}끝\n\n{{#명단}}○ {{성명}}{{/명단}}\n\n{{#급함}}급한 {{/급함}}안내{{^급함}}문{{/급함}}", { 명단: PEOPLE, 급함: false })
  assert.match(r.md, /참석: 김가온\(총무과\) 박하늘\(\) 이나라\(기획과\) 끝/)
  assert.match(r.md, /○ 김가온\n\n○ 박하늘\n\n○ 이나라/)
  assert.match(r.md, /\n안내문/)
  const cell = await fillVars(await markdownToHwpx("| 명단 | {{#명단}}{{성명}}{{/명단}} |\n|---|---|\n| {{#없음}}x{{/없음}} | 끝 |\n"), { 명단: PEOPLE, 없음: [] })
  const t = scanSectionXml(await sectionOf(cell.buffer), 0).tables[0]
  assert.equal(t.rows[0][1].paragraphs.length, 3)
  assert.equal(t.rows[1][0].paragraphs.length, 1)
  assert.equal(t.rows[1][0].paragraphs[0].text, "")
})

test("글자 모양이 갈린 변수와 강제 줄바꿈 값", async () => {
  const src = await withSection(await markdownToHwpx("받는 사람 {{성명}} 님"), xml => xml.replace(/\{\{성명\}\}/, "{</hp:t></hp:run><hp:run charPrIDRef=\"0\"><hp:t>{성</hp:t></hp:run><hp:run charPrIDRef=\"0\"><hp:t>명}} "))
  const r = await fillVars(src, { 성명: "홍길동\n김가온" })
  assert.match(await sectionOf(r.buffer), /홍길동<hp:lineBreak\/>김가온/)
  assert.doesNotMatch(await mdOf(r.buffer), /[{}]/)
})

test("짝이 없거나 자리가 어긋난 표시, 값이 없는 구획은 그대로 두고 알린다", async () => {
  const r = await fillMd("{{#가}}여는 표시만\n\n{{/나}}닫는 표시만\n\n{{#모름}}{{성명}}{{/모름}}\n\n앞 글 {{#명단}}x\n\n{{/명단}}", { 가: true, 성명: "홍길동", 명단: PEOPLE })
  assert.match(r.md, /\{\{#가\}\}여는 표시만/)
  assert.match(r.md, /\{\{\/나\}\}닫는 표시만/)
  assert.match(r.md, /\{\{#모름\}\}\{\{성명\}\}\{\{\/모름\}\}/)
  assert.match(r.warnings.join("\n"), /\{\{#가\}\} 의 짝이 없어[\s\S]*문단 맨 앞/)
  assert.match(r.warnings[0], /\{\{모름\}\}/)
})

test("목록으로 준 값은 나온 차례로 하나씩, 값 속의 표시는 다시 풀지 않는다", async () => {
  const r = await fillMd("{{이름}}, {{이름}}, {{이름}}.\n\n| 이름 | {{이름}} |\n|---|---|\n\n{{틀}}", { 이름: ["가", "나", "다", "라"], 틀: "{{이름}}" })
  assert.match(r.md, /가, 나, 다\./)
  assert.match(r.md, /\| 이름 \| 라 \|/)
  assert.match(r.md, /\{\{이름\}\}/)
})

test("변수가 없는 문서는 바이트 그대로, 목록 보기는 구획과 그 안의 변수를 나눈다", async () => {
  const plain = await markdownToHwpx("| 성명 | |\n|---|---|\n\n{ 괄호 } 글"), r = await fillVars(plain, { 성명: "홍길동" })
  assert.equal(r.buffer, plain)
  const xml = await sectionOf(await markdownToHwpx(`{{제목}} {{제목}}\n\n${ROWS}`))
  assert.deepEqual(listVars([xml]), [
    { name: "제목", kind: "value" },
    { name: "명단", kind: "section", fields: [{ name: "@번호", kind: "value" }, { name: "성명", kind: "value" }, { name: "소속", kind: "value" }] },
    { name: "합계", kind: "value" },
  ])
})

test("큰 목록도 줄 수에 비례한다", async () => {
  const src = await markdownToHwpx(ROWS), data = Array.from({ length: 1000 }, (_, i) => ({ 성명: `사람${i}`, 소속: "총무과" }))
  const r = await fillVars(src, { 명단: data, 합계: 1000 })
  checkTable(await sectionOf(r.buffer), 1002)
})

test("줄·문단 수가 그대로면 표시가 없던 문단의 줄 배치 정보를 지킨다", async () => {
  const seg = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>'
  const md = "앞 글\n\n{{#가}}첫 문단\n\n둘째 문단\n\n셋째 문단{{/가}}\n\n| {{#줄}}가 | 나 | 다{{/줄}} |\n|---|---|---|\n| 라 | 마 | 바 |\n"
  const src = await withSection(await markdownToHwpx(md), xml => xml.replace(/<\/hp:p>/g, `${seg}</hp:p>`))
  const count = async (b: ArrayBuffer): Promise<number> => (await sectionOf(b)).match(/<hp:linesegarray/g)?.length ?? 0
  const all = await count(src)
  assert.equal(await count((await fillVars(src, { 가: true, 줄: [{}] })).buffer), all - 4) // 표시가 있던 문단 넷만
  assert.equal(await count((await fillVars(src, { 가: true, 줄: [{}, {}] })).buffer), all - 5) // 줄이 늘면 표를 놓은 문단도
})

test("깨진 글·긴 빈칸에도 오래 걸리지 않는다", async () => {
  const n = 40_000
  for (const xml of [`<hp:p><hp:run><hp:t>{{${" ".repeat(n)}</hp:t></hp:run></hp:p>`, `<hp:p><hp:run><hp:t>${"{{#가}}".repeat(n / 8)}</hp:t></hp:run></hp:p>`, "{<".repeat(n), `{{${"<hp:p>".repeat(n / 8)}`]) {
    const at = performance.now()
    listVars([xml])
    assert.ok(performance.now() - at < budget(1500), `${xml.slice(0, 30)} ${Math.round(performance.now() - at)}ms`)
  }
})
