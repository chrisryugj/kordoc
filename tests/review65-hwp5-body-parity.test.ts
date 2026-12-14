/**
 * 65차 리뷰: 같은 문서를 HWPX 로 바꿔 읽으면 맞는데 HWP 파서만 틀리던 네 자리. (1) 문단을 넘는 메모가 경고 없이 빠짐 (2) 입력 상자에 적힌 글이
 * 빠짐 (3) 사용자 기호 각주 "※" 가 "1" 이 됨 (4) 변경 추적으로 지운 각주·수식·머리말이 최종본 글에 남음.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, parse } from "../src/index.js"
import { atno, docInfo, footnote, headfoot, pack, para, rec, secd, u16, u32, wstr, type Piece } from "./review65-hwp5.js"

type Read = { markdown: string; memos?: Array<{ text: string; anchor: string }>; warnings?: Array<{ code: string }> }
const read = async (hwp: Buffer): Promise<{ hwp: Read; hwpx: Read }> => {
  const a = await parse(hwp, { memos: true }), b = await parse(Buffer.from((await convertToHwpx(hwp)).data), { memos: true })
  assert.ok(a.success && b.success)
  return { hwp: a as Read, hwpx: b as Read }
}
const TRACK = 1 << 14
const width = (pieces: Piece[]): number => pieces.reduce((n, p) => n + (typeof p === "string" ? p.length : 8), 0)

const memoBegin = (n: number): Piece => {
  const cmd = `MEMO/65535/${n}/1/31200000/작성자/`
  return { ch: 3, id: "%unk", data: Buffer.concat([u32(0), Buffer.from([0]), u16(cmd.length), wstr(cmd), u32(n)]) }
}
const fieldEnd: Piece = { ch: 4, id: "%unk" }
/** 구역 마지막 문단 밑 메모 목록 */
const memoList = (n: number, text: string): Buffer => Buffer.concat([rec(0x5d, 1, u32(n)), rec(0x48, 1, Buffer.alloc(16)), para([text], { level: 1 })])

test("(1) 문단을 넘는 메모는 시작 문단 끝까지 붙은 글로, 붙은 글이 없는 메모도 남는다", async () => {
  const span = await read(pack([Buffer.concat([para([secd(), "앞 ", memoBegin(1), "붙은 글 첫 문단"]), para(["둘째 문단", fieldEnd]), para(["끝"], { tail: memoList(1, "검토 의견") })])]))
  assert.deepEqual(span.hwp.memos?.map(m => [m.text, m.anchor]), [["검토 의견", "붙은 글 첫 문단"]])
  assert.deepEqual(span.hwp.memos?.map(m => m.anchor), span.hwpx.memos?.map(m => m.anchor))
  assert.equal(span.hwp.markdown, span.hwpx.markdown)
  const empty = await read(pack([para([secd(), "앞글", memoBegin(2), fieldEnd, " 뒷글"], { tail: memoList(2, "빈 자리 메모") })]))
  assert.deepEqual(empty.hwp.memos?.map(m => m.text), ["빈 자리 메모"])
  assert.equal(empty.hwpx.memos?.length, 1)
})

test("(2) 입력 상자에 적힌 글", async () => {
  const edit = (text: string): Piece => {
    const props = `Name:wstring:4:Edit Text:wstring:${text.length}:${text} `
    return { ch: 11, id: "form", data: Buffer.concat([u32(1), Buffer.alloc(8), u32(6000, 1500), Buffer.alloc(22)]), kids: lv => rec(0x5b, lv, Buffer.concat([Buffer.from("tde+tde+", "latin1"), u32(0), u16(props.length), wstr(props)])) }
  }
  const r = await read(pack([para([secd(), "부서 ", edit("총무과 $5 <sub>"), " 귀하"])]))
  assert.equal(r.hwp.markdown, "부서 총무과 \\$5 \\<sub> 귀하")
  assert.equal(r.hwp.markdown, r.hwpx.markdown)
  assert.equal((await read(pack([para([secd(), "빈칸은 ", edit(""), "그대로"])]))).hwp.markdown, "빈칸은 그대로")
  // 여러 줄 입력 상자의 CRLF 는 줄바꿈 하나로, 제어 글자(파서 안 표 자리 표지 U+001E 등)는 뺀다
  const multi = await read(pack([para([secd(), "의견 ", edit("첫 줄\r\n둘째\x1e 줄\x02"), " 끝"])]))
  assert.equal(multi.hwp.markdown, "의견 첫 줄\n둘째 줄 끝")
  assert.equal(multi.hwp.markdown, multi.hwpx.markdown)
})

test("(3) 번호 모양이 사용자 기호인 각주와 자동 번호", async () => {
  const note = { ...(footnote(1, [atno(1, 1, { format: 0x81, user: "※", after: " " }), "주석 글"], { user: "※" }) as Exclude<Piece, string>) }
  note.data = Buffer.concat([u16(1, 0x203b, 0, 0), u32(0)])
  const r = await read(pack([para([secd(0x81), "본문", note, " 뒤"])]))
  assert.equal(r.hwp.markdown, "본문※ 뒤 (주: ※ 주석 글)")
  assert.equal(r.hwp.markdown, r.hwpx.markdown)
  // 숫자 모양 각주는 그대로
  assert.equal((await read(pack([para([secd(), "본문", footnote(1, [atno(1, 1, { after: ")" }), " 주석 글"]), " 뒤"])]))).hwp.markdown, "본문1) 뒤 (주: 1) 주석 글)")
})

test("(4) 변경 추적으로 지운 구간의 각주·수식·글자 겹침·머리말은 최종본에 없다", async () => {
  const equation: Piece = { ch: 11, id: "eqed", data: Buffer.concat([u32(1), Buffer.alloc(38)]), kids: lv => rec(0x58, lv, Buffer.concat([u32(0), u16(8), wstr("x over y"), Buffer.alloc(20)])) }
  const compose: Piece = { ch: 23, id: "tcps", data: Buffer.concat([u16(2), wstr("겹침"), Buffer.alloc(4)]) }
  const cases: Record<string, Piece> = { 각주: footnote(1, ["지운 각주"]), 수식: equation, "글자 겹침": compose, 머리말: headfoot("head", ["지운 머리말"]) }
  for (const [name, ctrl] of Object.entries(cases)) {
    const head: Piece[] = [secd(), "앞글 "], gone: Piece[] = ["지운글", ctrl]
    const from = width(head), doc = (deleted: boolean): Buffer =>
      pack([Buffer.concat([para([...head, ...gone, "뒷글"], deleted ? { deleted: [[from, from + width(gone)]] } : {}), para(["끝"])])], { flags: TRACK, info: docInfo() })
    const r = await read(doc(true))
    assert.equal(r.hwp.markdown, "앞글 뒷글\n\n끝", name)
    assert.equal(r.hwp.markdown, r.hwpx.markdown, name)
    assert.ok(r.hwp.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"), name)
    assert.notEqual((await read(doc(false))).hwp.markdown, "앞글 지운글뒷글\n\n끝", `${name}: 지우지 않은 판에는 있다`)
  }
})

test("(4) 지운 구간에 든 메모는 되살아나지 않는다", async () => {
  const head: Piece[] = [secd(), "앞 "], gone: Piece[] = [memoBegin(3), "지운글", fieldEnd], from = width(head)
  const doc = (deleted: boolean): Buffer => pack([para([...head, ...gone, "뒤"], { tail: memoList(3, "내부 의견"), ...(deleted ? { deleted: [[from, from + width(gone)]] } : {}) })], { flags: TRACK, info: docInfo() })
  const r = (await parse(doc(true), { memos: true })) as Read
  assert.equal(r.markdown, "앞 뒤")
  assert.equal(r.memos?.length ?? 0, 0)
  assert.equal(((await parse(doc(false), { memos: true })) as Read).memos?.length, 1)
})
