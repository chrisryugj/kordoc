/**
 * 양식 개체에서 한컴이 찍는 글: 좁은 선택 상자의 이름표, "&&", 명령 단추·콤보 상자·입력 상자.
 * - 이름표는 표시(10pt 에서 1050) + 240 뒤에서 시작해 오른쪽 안쪽 225 앞까지라 폭 1,515 를 넘으면 찍힌다. 한컴 PDF: 폭 2,267 인 form-002 의 "E"·"S"·"G" 와
 *   폭 2,270 인 request 의 "TV" 는 나오고, 폭 1,295·1,297 은 상자만 나온다
 * - "&&" 는 "&" 하나다(form-002 한컴 PDF "IP R&D연계")
 * - 명령 단추 이름, 콤보 상자에 보이는 글도 찍힌다(calendar_year 한컴 PDF "2010 달력 보기")
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse } from "../src/index.js"
import { formButtonLabel } from "../src/shared/form-object.js"

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
const mdOf = async (u: Uint8Array): Promise<string> => { const r = await parse(ab(u)); assert.ok(r.success); return r.markdown.trim() }
async function hwpx(runInner: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  assert.ok(xml.includes("<hp:t>MARKERTEXT</hp:t>"))
  zip.file("Contents/section0.xml", xml.replace("<hp:t>MARKERTEXT</hp:t>", () => runInner))
  return zip.generateAsync({ type: "uint8array" })
}
const SZ = (w: number) => `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="1500" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>`
const FC = `<hp:formCharPr charPrIDRef="0" followContext="0" autoSz="0" wordWrap="0"/>`
const check = (cap: string, w: number) => `<hp:checkBtn caption="${cap}" value="UNCHECKED" name="c" printable="1">${FC}${SZ(w)}</hp:checkBtn>`
const button = (cap: string, printable = 1) => `<hp:btn caption="${cap}" value="UNCHECKED" name="b" printable="${printable}">${FC}${SZ(7000)}</hp:btn>`
const combo = (attr: string, items: string, printable = 1) => `<hp:comboBox ${attr} name="m" printable="${printable}">${FC}${items}${SZ(6000)}</hp:comboBox>`
const edit = (t: string, mask = "") => `<hp:edit passwordChar="${mask}" name="e" printable="1">${FC}<hp:text>${t}</hp:text>${SZ(6000)}</hp:edit>`

test("선택 상자 이름표는 폭 1,515 를 넘으면 나온다", async () => {
  assert.equal(formButtonLabel(true, false, 2267, "E"), "☑ E")
  assert.equal(formButtonLabel(false, true, 2270, "TV"), "○ TV")
  assert.equal(formButtonLabel(false, false, 1516, "가"), "☐ 가")
  assert.equal(formButtonLabel(false, false, 1515, "가"), "☐")
  assert.equal(formButtonLabel(false, false, 1297, "선택 상자"), "☐")
  const f = await hwpx(check("E", 2267) + `<hp:t> </hp:t>` + check("선택 상자", 1297))
  assert.equal(await mdOf(f), "☐ E ☐")
  assert.equal(await mdOf(await hwpxToHwp(ab(f))), "☐ E ☐")
})
test("이름표의 && 는 & 하나다", async () => {
  const f = await hwpx(check("IP R&amp;&amp;D연계", 8000) + button("A&amp;&amp;B"))
  assert.equal(await mdOf(f), "☐ IP R&D연계 A&B")
  assert.equal(await mdOf(await hwpxToHwp(ab(f))), "☐ IP R&D연계 A&B")
})
test("명령 단추 이름, 콤보 상자의 고른 글, 입력 상자의 글이 나온다", async () => {
  const f = await hwpx(edit("2010") + `<hp:t>년 </hp:t>` + combo(`selectedValue=""`, `<hp:listItem displayText="" value="3"/>`) + `<hp:t>월</hp:t>` + button("달력 보기") + button("달력 인쇄"))
  assert.equal(await mdOf(f), "2010년 3월 달력 보기 달력 인쇄")
  assert.equal(await mdOf(await hwpxToHwp(ab(f))), "2010년 3월 달력 보기 달력 인쇄")
  const items = `<hp:listItem displayText="첫째" value="1"/><hp:listItem displayText="둘째" value="2"/>`
  assert.equal(await mdOf(await hwpx(combo(`selectedValue="둘째"`, items))), "둘째")
  assert.equal(await mdOf(await hwpx(combo(`selectedValue=""`, items))), "첫째")
})
test("찍히지 않는 단추·콤보 상자는 나오지 않고, 암호 칸은 암호 문자로 나온다", async () => {
  const f = await hwpx(`<hp:t>앞</hp:t>` + button("인쇄", 0) + combo(`selectedValue="값"`, "", 0) + `<hp:t>뒤 </hp:t>` + edit("secret", "*"))
  assert.equal(await mdOf(f), "앞뒤 \\*\\*\\*\\*\\*\\*")
  assert.equal(await mdOf(await hwpxToHwp(ab(f))), "앞뒤 \\*\\*\\*\\*\\*\\*")
})
test("단추 이름의 리터럴 $·태그 모양 글자는 본문 글과 같다", async () => {
  assert.equal(await mdOf(await hwpx(button("$5 &lt;sub&gt;"))), await mdOf(await markdownToHwpx("\\$5 \\<sub>").then(b => new Uint8Array(b))))
})
test("HWPML 의 단추·콤보·암호 칸도 같은 글이다", async () => {
  const form = (caption: string, printable = "true") => `<SHAPEOBJECT><SIZE Width="7000" Height="1500"/></SHAPEOBJECT><FORMOBJECT Printable="${printable}"><BUTTONSET Caption="${caption}" Value="0"/></FORMOBJECT>`
  const body = `<EDIT PasswordChar="*"><EDITTEXT>ab</EDITTEXT></EDIT><BUTTON>${form("R&amp;&amp;D")}</BUTTON><BUTTON>${form("안 찍음", "false")}</BUTTON><COMBOBOX Text="봄">${form("")}</COMBOBOX>`
  const xml = `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.7"><HEAD><MAPPINGTABLE/></HEAD><BODY><SECTION Id="0"><P ParaShape="0" Style="0"><TEXT CharShape="0">${body}</TEXT></P></SECTION></BODY></HWPML>`
  assert.equal(await mdOf(new TextEncoder().encode(xml)), "\\*\\* R&D 봄")
})
const YEAR = new URL("../bench/corpus/rhwp/basic/calendar_year.hwp", import.meta.url)
test("HWP5 실문서 calendar_year: 한컴 PDF 처럼 첫 줄은 입력 상자와 단추, 달력 아래는 단추다", { skip: !existsSync(YEAR) && "코퍼스 없음" }, async () => {
  const md = await mdOf(readFileSync(YEAR))
  assert.match(md, /^2010 달력 보기\n/)
  assert.match(md, /\n달력 인쇄\n/)
})
