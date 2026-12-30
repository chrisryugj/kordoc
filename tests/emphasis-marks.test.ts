/**
 * 강조 표지로 읽을 별·물결과 글자로 둘 별·물결: 생성(parseInlineMarkdown)과 patch(styledInline)가 같은 글을 같게 읽는다.
 * 종전엔 가린 번호의 별이 짝을 이뤄 "010-****-1234, 김철수 010-****-5678" 이 "010-*-1234 …" 굵은 기울임이 되고 별이 사라졌다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseInlineMarkdown } from "../src/hwpx/md-runs.js"
import { styledInline } from "../src/roundtrip/inline-edit.js"
import { closeAtBreaks } from "../src/table/break-marks.js"
import { markdownToHwpx, patchHwpx } from "../src/index.js"
import { plainScripts } from "../src/script-tags.js"
import { docOf, edit, FORMATS, markdownOf, runsOf, table } from "./fixtures/patch-doc.js"
import { budget } from "./time-budget.js"

const name = (flags: number) => (flags & 1 ? "굵" : "") + (flags & 2 ? "기" : "")
const show = (parts: Array<[string, number]>) => {
  const out: Array<[string, number]> = []
  for (const [text, f] of parts) { const last = out.at(-1); if (last && last[1] === f) last[0] += text; else if (text) out.push([text, f]) }
  return out.map(([text, f]) => f ? `[${name(f)}:${text}]` : text).join("")
}
const generated = (md: string) => show(parseInlineMarkdown(md).map(s => [s.text, (s.bold ? 1 : 0) | (s.italic ? 2 : 0)]))
const patched = (md: string) => { const p = styledInline(md); return show(p.segs.map((s, i) => [s, p.flags[i] & 3])) }
const reads = (md: string, want: string) => { assert.equal(generated(md), want, `생성: ${md}`); assert.equal(patched(md), want, `patch: ${md}`) }

/** 별이 표지가 아닌 글 */
const LITERAL = [
  "홍길동 010-****-1234, 김철수 010-****-5678", "900101-1****** / 900202-2******", "계좌 110-***-123456, 220-***-654321",
  "ab****@naver.com, cd****@daum.net", "1234-****-****-5678", "홍길동(9001**-1******) 김철수(9002**-2******)", "카드 5***-****-****-1***",
  "서울 12가 **** / 34나 ****", "비밀번호 ********, 확인 ********", "123*** / 456***",
  "성명 *****님 외 *****님", "끝번호 010-****번, 011-****번", "kim*****n@naver.com, lee*****k@naver.com",
  "담당 홍*동, 김*수", "담당 홍**, 김**", "담당 홍****, 김****", "단가*, 수량*", "비고***(주1), 참고***(주2)", "가로*세로*높이", "600*900*1200 규격", "2 * 3 * 4",
]

describe("가린 번호·이름·곱하기의 별은 글자다", () => {
  it("생성과 patch 의 읽기", () => { for (const s of LITERAL) reads(s, s) })

  it("만든 문서의 문단·GFM 칸 글이 원고와 같고 서식이 없다", async () => {
    for (const s of LITERAL) for (const md of [`앞 문단\n\n${s}`, table(s)]) {
      assert.equal((await runsOf("hwpx", new Uint8Array(await markdownToHwpx(md)))).at(-1), s, md)
    }
  })

  for (const format of FORMATS) it(`${format} 를 고칠 때도 같다: 문단·칸·새 행`, async () => {
    const src = await docOf(format, `담당 부서 문의\n\n${table("연락처 자리", "전화번호")}`)
    for (const s of LITERAL) {
      const r = await edit(format, src, md => md.replace("담당 부서 문의", s).replace("연락처 자리 |", `${s} |\n| 새 전화 | ${s} |`))
      assert.deepEqual(r.notes, [], s)
      assert.equal(r.runs.filter(x => x === s).length, 3, `${s}: ${r.runs.join(" | ")}`)
    }
  })

  it("hwpx 에 새로 넣은 표의 칸도 같다", async () => {
    const src = await docOf("hwpx", "담당 부서 문의")
    const r = await patchHwpx(src, `담당 부서 문의\n\n${table("010-****-1234, 010-****-5678", "홍*동, 김*수")}`)
    assert.ok(r.success && r.data)
    const runs = await runsOf("hwpx", r.data)
    assert.ok(runs.includes("010-****-1234, 010-****-5678") && runs.includes("홍*동, 김*수"), runs.join(" | "))
  })

  it("<br> 을 사이에 둔 별들도 짝이 아니다", () => {
    for (const s of ["110-***-1<br>220-***-2", "홍*동<br>김*수", "010-****-1234<br>010-****-5678", "123***<br>456***"]) assert.equal(closeAtBreaks(s), s)
  })

  it("굵은 글 안의 가린 번호·곱하기 별은 남고 바깥 굵게는 그대로다", () => {
    reads("**연락처 010-****-1234**", "[굵:연락처 010-****-1234]")
    reads("**홍길동** 010-****-1234 **김철수** 010-****-5678", "[굵:홍길동] 010-****-1234 [굵:김철수] 010-****-5678")
    reads("**담당** 홍** / 김**", "[굵:담당] 홍** / 김**")
    reads("**600*900 크기**", "[굵:600*900 크기]")
  })
})

describe("파서가 내는 강조 꼴은 그대로 읽는다", () => {
  it("낱말에 이은 표지", () => {
    reads("집중도 CR*k*와 θ*z*", "집중도 CR[기:k]와 θ[기:z]")
    reads("공급하고**, 국산화 확대**", "공급하고[굵:, 국산화 확대]")
    reads("**법정동***,* 공동주택", "[굵:법정동][기:,] 공동주택")
    reads("**가 나** 다**라**마", "[굵:가 나] 다[굵:라]마")
    reads("단가**(원)** 기준", "단가[굵:(원)] 기준")
    reads("제3조*<신설>*", "제3조[기:<신설>]")
  })

  it("짝 없는 별은 글자로 남고 바깥이나 뒤의 짝을 막지 않는다", () => {
    reads("**주의(*표시는 필수)**", "[굵:주의(*표시는 필수)]")
    reads("**주의(*표시)** 뒤 글*", "[굵:주의(*표시)] 뒤 글*")
    reads("*주1 **담당* 부서** 확인", "*주1 [굵:담당* 부서] 확인")
  })

  it("낱말 뒤 기울인 첨자", async () => {
    const line = "세기 θ*<sub>h</sub>* 와 CR*(HL*<sub>4</sub>)"
    assert.deepEqual((await runsOf("hwpx", new Uint8Array(await markdownToHwpx(`앞 문단\n\n${line}`)))).slice(1), ["세기 θ", "h[아래]", " 와 CR", "(HL", "4[아래]", ")"])
    const p = styledInline(line)
    assert.deepEqual(p.segs.map((s, i) => [s, p.flags[i]]), [["세기 θ", 0], ["h", 34], [" 와 CR", 0], ["(HL", 2], ["4", 32], [")", 0]])
  })

  it("짝 없는 첨자 표지와 이스케이프한 첨자 표지는 글자다", () => {
    const show = (parts: Array<[string, string]>) => parts.map(([t, k]) => (k ? `[${k}:${t}]` : t)).join("")
    for (const [md, want] of [
      ["값<sup>2</sup>와 H<sub>2</sub>O", "값[위:2]와 H[아래:2]O"], ["값<sup>2 끝", "값<sup>2 끝"], ["값</sup>2<sup>3</sup>", "값</sup>2[위:3]"], ["값<sup>2</sup>3</sup>", "값[위:2]3</sup>"], ["값<sup>가<sup>나</sup>", "값<sup>가[위:나]"],
      ["값\\<sup>2</sup>", "값<sup>2</sup>"], ["값\\\\<sup>2</sup>", "값\\[위:2]"],
    ]) {
      const p = styledInline(md)
      assert.equal(show(parseInlineMarkdown(md, { scripts: true }).map(s => [s.text, s.script === "sup" ? "위" : s.script === "sub" ? "아래" : ""])), want, `생성: ${md}`)
      assert.equal(show(p.segs.map((s, i) => [s, p.flags[i] & 16 ? "위" : p.flags[i] & 32 ? "아래" : ""])), want, `patch: ${md}`)
    }
  })

  it("굵게와 기울임이 안팎으로 겹쳐 별 셋이 갈리는 꼴", () => {
    reads("***중요한* 내용**", "[굵기:중요한][굵: 내용]")
    reads("***중요한** 내용*", "[굵기:중요한][기: 내용]")
    reads("**내용 *중요한***", "[굵:내용 ][굵기:중요한]")
    reads("*내용 **중요한***", "[기:내용 ][굵기:중요한]")
    reads("**주의: *필독*** 참고", "[굵:주의: ][굵기:필독] 참고")
    reads("***가:** 나*, **다 *라***", "[굵기:가:][기: 나], [굵:다 ][굵기:라]")
    reads("**600*900 크기*** 이상", "[굵:600*900 크기]* 이상")
  })

  it("밑줄·취소선·첨자 안의 꺾쇠와 물결은 글자로 남고 표지는 찍히지 않는다", async () => {
    const bare = (md: string) => parseInlineMarkdown(md).map(s => s.text).join("")
    assert.equal(bare("<u><신  설></u>"), "<신  설>")
    assert.equal(bare("면적<sup><별표 참조></sup>"), "면적<별표 참조>")
    assert.equal(bare("<u>면적 m<sup>2</sup></u>"), "면적 m^2")
    assert.equal(bare("~~면적 5~6m~~ 끝"), "면적 5~6m 끝")
    assert.equal(plainScripts("면적<sup><시행령 2조></sup>"), "면적^(<시행령 2조>)")
    const doc = new Uint8Array(await markdownToHwpx("앞 문단\n\n<u><신  설></u> 면적<sup><시행령 제2조></sup>"))
    assert.deepEqual((await runsOf("hwpx", doc)).slice(1), ["&lt;신  설&gt;", " 면적", "&lt;시행령 제2조&gt;[위]"])
  })

  it("물결 셋 이상이나 안쪽이 빈칸인 물결 둘은 취소선이 아니다 (수식 $…$ 안의 띄우개)", () => {
    for (const s of ["$a ~~( t ) , b ~~( s )$", "$x & ~~~ y ~~~ z$", "0 ~~~~ 1", "가 ~~ 나 ~~ 다", "~~~가 나~~ 다"]) reads(s, s)
    assert.equal(styledInline("0 ~~~~ 1").plain, "0 ~~~~ 1")
    assert.equal(parseInlineMarkdown("~~없앤 글~~ 남은 글").map(s => s.text).join(""), "없앤 글 남은 글")
    assert.deepEqual(styledInline("~~없앤 글~~ 남은 글").segs, ["없앤 글", " 남은 글"])
  })

  it("누리집 주소로 끝나는 굵은 글", async () => {
    reads("☞ **제재정보 검색(www.ntis.go.kr)**", "☞ [굵:제재정보 검색(www.ntis.go.kr)]")
    reads("**문의: https://www.gwangjin.go.kr**", "[굵:문의: https://www.gwangjin.go.kr]")
    const doc = new Uint8Array(await markdownToHwpx("앞 문단\n\n**문의: www.ntis.go.kr**"))
    assert.equal(await markdownOf(doc), "앞 문단\n\n**문의: www.ntis.go.kr**")
  })
})

describe("아무 별 글에서도 글자를 잃지 않고 선형이다", () => {
  it("무작위 별·물결 글 2만 개: 별과 물결을 뺀 글이 원고와 같고, 표지로 읽은 별은 짝수다", () => {
    let seed = 20261223
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }
    const PIECES = ["가", "나", "홍", "a", "k", "1", "5", " ", ",", "-", "(", ")", ".", "@", "*", "*", "**", "**", "***", "****", "~", "~~"]
    const rest = (s: string) => s.replace(/[*~]/g, ""), stars = (s: string) => s.split("*").length - 1
    for (let k = 0; k < 20_000; k++) {
      const s = Array.from({ length: 3 + rnd(14) }, () => PIECES[rnd(PIECES.length)]).join("")
      const gen = parseInlineMarkdown(s).map(x => x.text).join(""), pat = styledInline(s).plain
      assert.equal(rest(gen), rest(s), `생성: ${JSON.stringify(s)}`)
      assert.equal(rest(pat), rest(s), `patch: ${JSON.stringify(s)}`)
      for (const [read, text] of [["생성", gen], ["patch", pat]]) assert.equal((stars(s) - stars(text)) % 2, 0, `${read}: ${JSON.stringify(s)} → ${JSON.stringify(text)}`)
    }
  })

  it("가린 번호·이름 4만 개를 제때 읽는다", () => {
    for (const unit of ["홍*동, ", "홍**, ", "010-****-1234, ", "가*나", "CR*k ", "**600*900 ", "***가 ", "~~가 ", "<u>가<", "<sup>가<"]) {
      const s = unit.repeat(40_000), t = performance.now()
      parseInlineMarkdown(s); styledInline(s); closeAtBreaks(s)
      const ms = performance.now() - t
      assert.ok(ms < budget(2_000), `${unit}: ${Math.round(ms)}ms`)
    }
  })
})
