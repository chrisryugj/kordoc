/**
 * 65차 리뷰: HWPML 에서 머리말·꼬리말·숨은 설명은 문단 TEXT 의 자식인데 건너뛰는 코드가 문단 밖만 봐서 그 글이 본문 문장에 빈칸 없이 붙었다
 * (숨은 설명은 인쇄되지 않는 내부 메모다). 수식·덧말·글맵시·입력 상자·그림과 문단 번호·글머리표는 경고 없이 빠졌다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse, type ParseOptions } from "../src/index.js"

const P = (inner: string, shape = 0): string => `<P ParaShape="${shape}" Style="0"><TEXT CharShape="0">${inner}</TEXT></P>`
const C = (t: string): string => `<CHAR>${t}</CHAR>`
const list = (...ps: string[]): string => `<PARALIST>${ps.join("")}</PARALIST>`
const HEAD = `<PARASHAPELIST Count="5"><PARASHAPE Id="0"/><PARASHAPE Id="1" HeadingType="Number" Heading="1" Level="0"/><PARASHAPE Id="2" HeadingType="Number" Heading="1" Level="1"/>`
  + `<PARASHAPE Id="3" HeadingType="Bullet" Heading="1" Level="0"/><PARASHAPE Id="4" HeadingType="Outline" Level="0"/></PARASHAPELIST>`
  + `<NUMBERINGLIST Count="2"><NUMBERING Id="1" Start="1"><PARAHEAD Level="1" NumFormat="Digit" Start="1">^1.</PARAHEAD><PARAHEAD Level="2" NumFormat="HangulSyllable" Start="1">^2.</PARAHEAD></NUMBERING>`
  + `<NUMBERING Id="2" Start="1"><PARAHEAD Level="1" NumFormat="RomanCapital" Start="1">^1.</PARAHEAD></NUMBERING></NUMBERINGLIST><BULLETLIST Count="1"><BULLET Id="1" Char="☐"/></BULLETLIST>`
const read = (...body: string[]): Promise<{ md: string; codes: string[] }> => readWith({}, ...body)
async function readWith(options: ParseOptions, ...body: string[]): Promise<{ md: string; codes: string[] }> {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.7"><HEAD><MAPPINGTABLE>${HEAD}</MAPPINGTABLE></HEAD><BODY><SECTION Id="0">${body.join("")}</SECTION></BODY></HWPML>`
  const r = await parse(new TextEncoder().encode(xml).buffer as ArrayBuffer, options)
  assert.ok(r.success)
  return { md: r.markdown, codes: (r.warnings ?? []).map(w => w.code) }
}

test("머리말·꼬리말·숨은 설명·바탕쪽 글은 본문에 붙지 않고 한 번씩 알린다", async () => {
  const r = await read(
    P(`<SECDEF><MASTERPAGE Type="Both">${list(P(C("바탕쪽 글")))}</MASTERPAGE></SECDEF><HEADER ApplyPageType="Both">${list(P(C("머리말 글")))}</HEADER><FOOTER ApplyPageType="Both">${list(P(C("꼬리말 글")))}</FOOTER>${C("본문 첫 문단")}`),
    P(`${C("본문 앞 ")}<HIDDENCOMMENT>${list(P(C("내부 검토용 설명")))}</HIDDENCOMMENT>${C("본문 뒤")}`))
  assert.equal(r.md, "본문 첫 문단\n\n본문 앞 본문 뒤")
  assert.deepEqual(r.codes, ["HIDDEN_TEXT_FILTERED", "HIDDEN_TEXT_FILTERED", "HIDDEN_TEXT_FILTERED"])
})

test("숨은 설명·머리말 안의 표도 본문에 올리지 않는다", async () => {
  const table = `<TABLE><ROW><CELL ColAddr="0" RowAddr="0">${list(P(C("숨은 칸")))}</CELL></ROW></TABLE>`
  const r = await read(P(`${C("본문")}<HIDDENCOMMENT>${list(P(table))}</HIDDENCOMMENT><HEADER>${list(P(table))}</HEADER>`))
  assert.equal(r.md, "본문")
})

test("수식·덧말·글맵시·입력 상자·선택 상자 글", async () => {
  assert.equal((await read(P(`${C("합계는 ")}<EQUATION><SHAPEOBJECT/><SCRIPT>a over b</SCRIPT></EQUATION>${C(" 이다")}`))).md, "합계는 $\\frac{ a } { b }$ 이다")
  assert.equal((await read(P(`${C("앞 ")}<DUTMAL><MAINTEXT>본말</MAINTEXT><SUBTEXT>덧말</SUBTEXT></DUTMAL>${C(" 뒤")}`))).md, "앞 본말 덧말 뒤")
  assert.match((await read(P(`${C("앞")}<TEXTART Text="글맵시 제목"><SHAPEOBJECT/></TEXTART>${C("뒤")}`))).md, /^앞 글맵시 제목 뒤$/)
  assert.equal((await read(P(`${C("부서 ")}<EDIT><SHAPEOBJECT/><FORMOBJECT/><EDITTEXT>총무과</EDITTEXT></EDIT>`
    + `${C(" ")}<CHECKBUTTON><SHAPEOBJECT><SIZE Width="6000"/></SHAPEOBJECT><FORMOBJECT><BUTTONSET Caption="동의함" Value="1"/></FORMOBJECT></CHECKBUTTON>`))).md, "부서 총무과 ☑ 동의함")
})

test("하이퍼링크는 [글](주소) 로 낸다", async () => {
  const end = `<FIELDEND Type="Hyperlink"/>`
  const link = (command: string, label: string): string => `<FIELDBEGIN Type="Hyperlink" Command="${command}"/></TEXT><TEXT CharShape="1">${C(label)}</TEXT><TEXT CharShape="0">${end}`
  const md = async (inner: string): Promise<string> => (await read(P(inner))).md
  assert.equal(await md(`${C("신청은 ")}${link("https\\://www.gaon.go.kr/apply?no=1;1;0;0;", "신청 누리집")}${C("에서 합니다")}`), "신청은 [신청 누리집](https://www.gaon.go.kr/apply?no=1)에서 합니다")
  // 한 문단에 둘, 대괄호가 든 글, "www." 로만 적은 주소
  assert.equal(await md(`${link("www.gaon.go.kr;1;0;0;", "[공고]")}${C(" · ")}${link("mailto\\:help@gaon.go.kr;2;0;0;", "문의")}`), "[&#91;공고&#93;](http://www.gaon.go.kr) · [문의](mailto:help@gaon.go.kr)")
  // 낼 수 없는 주소, 글이 없는 링크, 닫히지 않은 링크는 글만
  assert.equal(await md(`${C("앞 ")}${link("javascript\\:alert(1);1;0;0;", "눌러 보기")}${C(" 뒤")}`), "앞 눌러 보기 뒤")
  assert.equal(await md(`${C("앞")}<FIELDBEGIN Type="Hyperlink" Command="https\\://a.kr;1;0;0;"/>${end}${C(" 뒤")}`), "앞 뒤")
  assert.equal(await md(`${C("앞 ")}<FIELDBEGIN Type="Hyperlink" Command="https\\://a.kr;1;0;0;"/>${C("닫히지 않은 링크")}`), "앞 닫히지 않은 링크")
  // 겹친 링크는 안쪽 것만, 누름틀은 링크가 아니다
  assert.equal(await md(`<FIELDBEGIN Type="Hyperlink" Command="https\\://a.kr;1;0;0;"/>${C("바깥 ")}${link("https\\://b.kr;1;0;0;", "안쪽")}${end}${C(" 끝")}`), "바깥 [안쪽](https://b.kr) 끝")
  assert.equal(await md(`<FIELDBEGIN Type="ClickHere" Command="https\\://a.kr;1;0;0;"/>${C("성명")}<FIELDEND Type="ClickHere"/>`), "성명")
  const cell = (c: number, inner: string): string => `<CELL ColAddr="${c}" RowAddr="0">${list(P(inner))}</CELL>`
  assert.match(await md(`<TABLE><ROW>${cell(0, C("누리집"))}${cell(1, link("https\\://a.kr;1;0;0;", "바로 가기"))}</ROW></TABLE>`), /\| 누리집 \| \[바로 가기\]\(https:\/\/a\.kr\) \|/)
})

test("글상자 글은 따로 문단으로, 칸 안에서는 줄로", async () => {
  const box = `<RECTANGLE><SHAPEOBJECT/><DRAWINGOBJECT><DRAWTEXT>${list(P(C("글상자 글")), P(C("둘째 줄")))}</DRAWTEXT></DRAWINGOBJECT></RECTANGLE>`
  assert.equal((await read(P(C("본문") + box + C(" 다음")))).md, "본문 다음\n\n글상자 글\n\n둘째 줄")
  const cell = await read(P(`<TABLE><ROW><CELL ColAddr="0" RowAddr="0">${list(P(C("칸 글") + box))}</CELL><CELL ColAddr="1" RowAddr="0">${list(P(C("옆 칸")))}</CELL></ROW></TABLE>`))
  assert.match(cell.md, /칸 글<br>글상자 글<br>둘째 줄/)
})

test("문단 번호·글머리표·개요 번호, 칸 문단을 여러 번 읽어도 번호는 한 번만 센다", async () => {
  const r = await read(P(C("사업 개요"), 1), P(C("세부"), 2), P("", 2), P(C("셋째"), 2), P(C("동의"), 3), P(`<SECDEF OutlineShape="2"/>${C("개요 제목")}`, 4))
  assert.equal(r.md.replace(/\\/g, "").replace(/\n{2,}/g, "\n"), "1. 사업 개요\n가. 세부\n다. 셋째\n☐ 동의\n# I. 개요 제목")
  const inner = `<TABLE><ROW><CELL ColAddr="0" RowAddr="0">${list(P(C("안쪽"), 1))}</CELL></ROW></TABLE>`
  const t = await read(P(`<TABLE><ROW><CELL ColAddr="0" RowAddr="0">${list(P(C("첫째"), 1), P(inner))}</CELL><CELL ColAddr="1" RowAddr="0">${list(P(C("셋째"), 1))}</CELL></ROW></TABLE>`), P(C("넷째"), 1))
  for (const want of ["1. 첫째", "2. 안쪽", "3. 셋째", "4. 넷째"]) assert.ok(t.md.replace(/\\/g, "").includes(want), `${want}: ${t.md}`)
})

test("읽지 못하는 그림·OLE 개체는 경고로 알린다", async () => {
  const body = P(`${C("본문")}<PICTURE><SHAPEOBJECT/><IMAGE BinItem="1"/></PICTURE><OLE><SHAPEOBJECT/></OLE>`), r = await read(body)
  assert.equal(r.md, "본문")
  assert.deepEqual(r.codes, ["SKIPPED_IMAGE", "SKIPPED_OLE"])
  assert.deepEqual((await readWith({ images: false }, body)).codes, ["SKIPPED_OLE"], "그림을 받지 않겠다고 한 호출에는 그림 경고를 내지 않는다")
})

test("글상자 안 글상자 1,000겹도 스택을 넘기지 않고 깊이 상한으로 알린다", async () => {
  let inner = P(C("가장 안"))
  for (let i = 0; i < 1000; i++) inner = P(`${C(`겹${i}`)}<RECTANGLE><DRAWINGOBJECT><DRAWTEXT>${list(inner)}</DRAWTEXT></DRAWINGOBJECT></RECTANGLE>`)
  const r = await read(P(C("앞 본문")), inner, P(C("뒤 본문")))
  assert.ok(r.md.includes("앞 본문") && r.md.includes("뒤 본문"))
  assert.ok(r.codes.includes("PARTIAL_PARSE"), r.codes.join())
})
