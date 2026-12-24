/** XLSX 스레드 댓글(xl/threadedComments, [MS-XLSX] 2.1.17·2.6.205) → 결과 memos. 옛 엑셀용 사본 메모(작성자 "tc={id}")는 내지 않는다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { MemoNote } from "../src/types.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const MS_REL = "http://schemas.microsoft.com/office/2017/10/relationships"
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const TC = "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"
const ID = (n: number) => `{0000000${n}-AAAA-4BBB-8CCC-0123456789AB}`
const relationships = (...items: Array<[type: string, target: string]>) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type}" Target="${target}"/>`).join("") + `</Relationships>`
const NOTICE = "[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment; however, any edits to it will get removed if the file is opened in a newer version of Excel.\n\nComment:\n    "
const thread = (id: number, ref: string, text: string, o: { person?: number; parent?: number; at?: string } = {}) =>
  `<threadedComment ref="${ref}" dT="${o.at ?? "2026-12-01T01:30:00.00"}" personId="${ID(o.person ?? 8)}" id="${ID(id)}"${o.parent ? ` parentId="${ID(o.parent)}"` : ""}><text>${text}</text></threadedComment>`
/** 옛 메모: 작성자 이름과 글 */
type Legacy = [ref: string, author: string, text: string]

async function memos(threads: string | null, legacy: Legacy[], persons = true): Promise<MemoNote[]> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
  zip.file("xl/workbook.xml", `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="현황" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", relationships([`${REL}/worksheet`, "worksheets/sheet1.xml"], [`${MS_REL}/person`, "persons/person.xml"]))
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>예산</t></is></c><c r="B1" t="inlineStr"><is><t>집행</t></is></c></row></sheetData></worksheet>`)
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", relationships([`${REL}/comments`, "../comments1.xml"], [`${MS_REL}/threadedComment`, "../threadedComments/threadedComment1.xml"]))
  if (threads !== null) zip.file("xl/threadedComments/threadedComment1.xml", `<ThreadedComments xmlns="${TC}">${threads}</ThreadedComments>`)
  if (persons) zip.file("xl/persons/person.xml", `<personList xmlns="${TC}"><person displayName="김주무관" id="${ID(8)}"/><person displayName="이과장" id="${ID(9)}"/></personList>`)
  zip.file("xl/comments1.xml", `<comments xmlns="${MAIN}"><authors>${legacy.map(l => `<author>${l[1]}</author>`).join("")}</authors><commentList>`
    + legacy.map((l, i) => `<comment ref="${l[0]}" authorId="${i}"><text><t>${l[2]}</t></text></comment>`).join("") + `</commentList></comments>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return r.memos ?? []
}
const brief = (list: MemoNote[]) => list.map(m => [m.anchor, m.text, m.author, m.createdAt])

describe("XLSX 스레드 댓글", () => {
  it("댓글과 답글을 저마다 메모로 내고 작성자 이름·시각을 채운다. 옛 엑셀용 사본의 안내 글은 없다", async () => {
    const got = await memos(thread(1, "A1", "금액 확인 바랍니다") + thread(2, "A1", "확인했습니다", { person: 9, parent: 1, at: "2026-12-01T02:00:00.00" }),
      [["A1", `tc=${ID(1)}`, `${NOTICE}금액 확인 바랍니다\nReply:\n    확인했습니다`]])
    assert.deepEqual(got.map(({ blockIndex, ...m }) => m), [
      { text: "금액 확인 바랍니다", anchor: "예산", paragraph: "예산", offset: 0, author: "김주무관", createdAt: "2026-12-01T01:30:00.00Z" },
      { text: "확인했습니다", anchor: "예산", paragraph: "예산", offset: 0, author: "이과장", createdAt: "2026-12-01T02:00:00.00Z" },
    ])
  })

  it("보통 메모와 섞여도 차례를 지키고, 답글은 떨어져 적혀도 제 댓글 뒤에 온다", async () => {
    const got = await memos(thread(1, "A1", "가") + thread(2, "B1", "나") + thread(3, "A1", "가 답", { parent: 1 }),
      [["A1", `tc=${ID(1)}`, `${NOTICE}가`], ["C5", "국세청", "보통 메모"], ["B1", `tc=${ID(2).toLowerCase()}`, `${NOTICE}나`]])
    assert.deepEqual(got.map(m => [m.anchor, m.text]), [["예산", "가"], ["예산", "가 답"], ["C5", "보통 메모"], ["집행", "나"]])
  })

  it("사본 메모가 없는 스레드와 부모를 잃은 답글도 낸다", async () => {
    const got = await memos(thread(1, "A1", "가") + thread(3, "B1", "고아", { parent: 7 }), [])
    assert.deepEqual(got.map(m => [m.anchor, m.text]), [["예산", "가"], ["집행", "고아"]])
  })

  it("스레드 파트를 읽지 못하면 사본 메모를 그대로 두고, 작성자 파트가 없으면 이름만 빠진다", async () => {
    const copy: Legacy[] = [["A1", `tc=${ID(1)}`, `${NOTICE}가`]]
    const kept = await memos(null, copy)
    assert.equal(kept.length, 1)
    assert.ok(kept[0].text.endsWith("가") && kept[0].text.startsWith("[Threaded comment]"))
    assert.deepEqual(brief(await memos(thread(1, "A1", "가", { at: "2026-12-01T10:00:00+09:00" }), copy, false)), [["예산", "가", undefined, "2026-12-01T10:00:00+09:00"]])
  })

  it("글 안 엑셀 이스케이프(_x000D_)를 풀고, 서로를 부모로 적은 손상 댓글도 한 번씩만 낸다", async () => {
    const got = await memos(thread(1, "A1", "첫 줄_x000D_\n둘째 줄") + thread(2, "A1", "나", { parent: 3 }) + thread(3, "A1", "다", { parent: 2 }), [])
    assert.deepEqual(got.map(m => m.text), ["첫 줄\n둘째 줄", "나", "다"])
  })
})
