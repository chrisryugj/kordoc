/**
 * 기호가 든 문단·칸의 편집 (patch·편집 세션).
 * 링크가 든 문단은 원문에서 글을 찾아 고치는데, 원문 글자와 마크다운 글자가 다른 기호(기호 글꼴 글자·두 자리 번호·소프트 하이픈)나 문단 모양이
 * 찍는 글머리표·자동 번호가 함께 들면 찾지 못하거나 기호를 글자로 넣었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { HwpxSession } from "../src/index.js"
import { docOf, edit, FORMATS, markdownOf, type Format } from "./fixtures/patch-doc.js"
import { B, headDoc, N } from "./fixtures/head-doc.js"

const LINK = "[누리집](https://a.kr)"
type Change = (md: string) => string
/** 적용 수, 사유 코드, 되읽은 글(편집본과 같음·원본 그대로·그 밖) */
const EDITED = "편집본", KEPT = "원본"
async function check(format: Format, src: Uint8Array, change: Change, applied: number, codes: string[], back: string | Change): Promise<Uint8Array> {
  const r = await edit(format, src, change), md = await markdownOf(src)
  assert.deepEqual([r.applied, r.codes, r.back], [applied, codes, back === EDITED ? r.want : back === KEPT ? md : (back as Change)(md)])
  return r.data
}

for (const format of FORMATS) {
  describe(`patch: 원문 글자와 마크다운 글자가 다른 기호와 링크 (${format})`, () => {
    /** 본문에 원문 글자 raw 를 넣은 문서. 되읽은 글에는 shown 으로 나온다 */
    const symbolDoc = async (raw: string, shown: string, line: (ch: string) => string): Promise<Uint8Array> => {
      const src = await docOf(format, `앞 문단\n\n${line("※")}\n\n끝 문단`, x => x.replace("※", raw))
      assert.ok((await markdownOf(src)).includes(line(shown)), "시험 전제: 기호가 표시값으로 읽힌다")
      return src
    }
    for (const [name, raw, shown] of [["기호 글꼴 글자", "\uF06C", "●"], ["보조 영역 번호", "\u{F02B1}", "①"], ["두 자리 번호", "\u{F0289}\u{F0298}", "⑯"], ["거꾸로 적은 두 자리 번호", "\u{F0298}\u{F0289}", "⑯"], ["소프트 하이픈", "\u00AD", "-"]])
      it(`${name}: 기호는 그대로 두고 글만 고친다`, async () => {
        for (const line of [(c: string) => `${c} 안내 ${LINK} 참고`, (c: string) => `안내 ${c} ${LINK} 참고`, (c: string) => `${c}안내 ${LINK} 참고`]) {
          const data = await check(format, await symbolDoc(raw, shown, line), md => md.replace("참고", "살펴보기"), 1, [], EDITED)
          assert.ok((await edit(format, data, md => md.replace("끝 문단", "끝 글"))).runs.join("").includes(raw), "기호의 원문 글자가 남는다")
        }
      })
    it("기호 둘레에 넣거나 기호를 지운다", async () => {
      const src = await symbolDoc("\uF06C", "●", c => `안내 ${c} ${LINK} 참고`)
      await check(format, src, md => md.replace("● [", "● 새말 ["), 1, [], EDITED)
      await check(format, src, md => md.replace("안내 ●", "안내 새말 ●"), 1, [], EDITED)
      await check(format, await symbolDoc("\uF06C", "●", c => `${c} 안내 ${LINK} 참고`), md => md.replace("● 안내", "안내"), 1, [], EDITED)
      await check(format, await symbolDoc("\u{F0289}\u{F0298}", "⑯", c => `${c} 안내 ${LINK} 참고`), md => md.replace("⑯", "⑰"), 1, [], EDITED)
    })
    it("표 칸", async () => {
      const src = await docOf(format, `| 구분 | 내용 |\n| --- | --- |\n| 가 | ※ 안내 ${LINK} 참고 |`, x => x.replace("※", "\uF06C"))
      assert.match(await markdownOf(src), /● 안내/, "시험 전제: 기호가 표시값으로 읽힌다")
      await check(format, src, md => md.replace("참고", "살펴보기"), 1, [], EDITED)
    })
  })

  describe(`patch: 문단 모양이 찍는 기호와 링크 (${format})`, () => {
    // 링크가 있는 문단과 없는 문단의 결과가 같다
    const cases: [name: string, mark: string, char: string][] = [["글머리표 ●", B, "●"], ["글머리표 ☞", B, "☞"], ["기호 글꼴 글머리표", B, "\uF06C"], ["자동 번호", N, "-"]]
    const shapes: [name: string, line: (body: string) => string][] = [
      ["본문", body => `앞 문단\n\n${body}\n\n끝 문단`],
      ["표 칸", body => `| 구분 | 내용 |\n| --- | --- |\n| 가 | ${body}<br>둘째 줄의 글 |`],
      ["병합 표 칸", body => `<table><tr><td rowspan="2">구분</td><td>가</td><td>${body}<br>둘째 줄의 글</td></tr><tr><td>나</td><td>다</td></tr></table>`],
    ]
    /** 기호와 "안내" 사이: 본문은 줄 첫머리, 칸은 칸 첫머리 */
    const HEAD = /(^|\| |<t[dh]>)(\S{1,2}) 안내/m
    for (const [shape, line] of shapes) for (const [name, mark, char] of cases) it(`${shape}: ${name}`, async () => {
      for (const site of [LINK, "누리집"]) {
        const src = await headDoc(format, line(`${mark}안내 ${site} 참고`), undefined, char)
        await check(format, src, md => md.replace("참고", "살펴보기"), 1, [], EDITED)
        await check(format, src, md => md.replace(HEAD, "$1$2 새 안내"), 1, [], EDITED)
        // 기호는 문단 모양에 있어 바꾸지 못한다: 적은 글자는 글로 들어가고 알린다
        await check(format, src, md => md.replace(HEAD, "$1○ 안내"), 1, ["HEAD_MARKER"], md => md.replace(HEAD, "$1$2 ○ 안내"))
        await check(format, src, md => md.replace(HEAD, "$1○ 안내").replace("참고", "살펴보기"), 1, ["HEAD_MARKER"], md => md.replace(HEAD, "$1$2 ○ 안내").replace("참고", "살펴보기"))
        const gone = await edit(format, src, md => md.replace(HEAD, "$1안내"))
        assert.deepEqual([gone.applied, gone.codes[0], gone.back], [0, "HEAD_MARKER", await markdownOf(src)])
      }
    })

    it("같은 글이 글머리표 문단과 글자로 적은 문단에 있으면 제 문단만 고친다", async () => {
      const drawn = `${B}안내 ${LINK} 참고`, typed = `● 안내 ${LINK} 참고`
      for (const [first, second] of [[drawn, typed], [typed, drawn]]) {
        const src = await headDoc(format, `앞 문단\n\n${first}\n\n가운데 문단\n\n${second}\n\n끝 문단`, undefined, "●")
        assert.equal((await markdownOf(src)).split(typed).length, 3, "시험 전제: 두 문단이 같은 글로 읽힌다")
        await check(format, src, md => md.replace(/참고(?=\n\n가운데)/, "살펴보기"), 1, [], EDITED)
        await check(format, src, md => md.replace(/참고(?=\n\n끝)/, "살펴보기"), 1, [], EDITED)
      }
    })

    it("자동 번호 뒤의 글이 숫자로 시작한다", async () => {
      const src = await headDoc(format, `앞 문단\n\n${N}10월 1일 ${LINK} 참고\n\n끝 문단`)
      assert.match(await markdownOf(src), /^1\. 10월/m, "시험 전제")
      await check(format, src, md => md.replace("10월", "11월"), 1, [], EDITED)
      await check(format, src, md => md.replace("참고", "살펴보기"), 1, [], EDITED)
    })
  })

  describe(`patch: 글이 그대로인 편집 (${format})`, () => {
    // HWP 는 기호가 든 문단을 "적용 1" 로 세고 다시 써서 기호 글꼴 글자가 보통 글자로 바뀌었다. 제목 표지는 두 형식 모두 글자로 들어갔다
    it("강조·제목 표지만 바꾸거나 글머리표만 지우면 문서를 바이트까지 그대로 둔다", async () => {
      for (const [body, char, change, code] of [
        ["앞 \uF06C 안내 글", "-", (md: string) => md.replace("안내", "**안내**"), "STYLE_ONLY"],
        ["앞 안내 글", "-", (md: string) => md.replace("안내", "**안내**"), "STYLE_ONLY"],
        ["앞 \uF06C 안내 글", "-", (md: string) => md.replace("앞 ", "## 앞 "), "STYLE_ONLY"],
        ["앞 가\u00AD나 글", "-", (md: string) => md.replace("앞 가", "## 앞 가"), "STYLE_ONLY"],
        [`${B}안내 글`, "\uF06C", (md: string) => md.replace(/^\S+ 안내/m, "안내"), "HEAD_MARKER"],
        [`${B}안내 글`, "●", (md: string) => md.replace(/^\S+ 안내/m, "안내"), "HEAD_MARKER"],
      ] as [string, string, Change, string][]) {
        const src = await headDoc(format, `첫 문단\n\n${body}\n\n끝 문단`, undefined, char), r = await edit(format, src, change)
        assert.deepEqual([r.applied, r.codes[0]], [0, code], body)
        assert.deepEqual(Buffer.from(r.data), Buffer.from(src), body)
      }
    })
  })
}

describe("편집 세션: 링크와 기호가 함께 든 문단", () => {
  const change = async (src: Uint8Array, to: (text: string) => string) => {
    const s = await HwpxSession.open(src), i = s.blocks.findIndex(b => b.text?.includes("안내")), before = s.blocks[i].text!
    const r = await s.patchBlocks([{ blockIndex: i, newText: to(before) }])
    assert.ok(r.success, r.error)
    return [r.applied, r.skipped.map(x => x.reasonCode), s.blocks[i].text, before] as const
  }
  it("기호 글꼴 글자가 든 문단", async () => {
    const src = await docOf("hwpx", `앞 문단\n\n※ 안내 ${LINK} 참고\n\n끝 문단`, x => x.replace("※", "\uF06C"))
    const [applied, codes, after, before] = await change(src, t => t.replace("참고", "살펴보기"))
    assert.deepEqual([applied, codes, after], [1, [], before.replace("참고", "살펴보기")])
  })
  it("글머리표 문단: 바꾸거나 지운 기호는 그대로 두고 알린다", async () => {
    const src = await headDoc("hwpx", `앞 문단\n\n${B}안내 ${LINK} 참고\n\n끝 문단`, undefined, "●")
    const line = `● 안내 ${LINK} 참고`
    assert.deepEqual(await change(src, t => t.replace("참고", "살펴보기")), [1, [], line.replace("참고", "살펴보기"), line])
    assert.deepEqual(await change(src, t => t.replace("● ", "○ ").replace("참고", "살펴보기")), [1, ["HEAD_MARKER"], line.replace("● ", "● ○ ").replace("참고", "살펴보기"), line])
    assert.deepEqual(await change(src, t => t.replace("● ", "")), [0, ["HEAD_MARKER"], line, line])
  })
})
