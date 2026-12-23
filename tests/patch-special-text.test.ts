/**
 * patch 로 넣는 특수 글자: 고치는 자리(문단·새 문단·GFM 칸·새 행·병합 칸·병합 새 행)와 포맷이 달라도 문서에 같은 글이 남는다.
 * 종전엔 HWPX 표에 "9~10월"·"단가* 기준"·"010-****-1234" 가 든 행을 더하면 행 변경을 통째로 거부했고(HWP 는 됐다),
 * HWP 는 "x<y"·"<A형> 기준"·"[별표 1](제3조 관련)" 이 든 행과 "<AI 활용 사례>"·"US$5" 문단을 거부했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hasNonTextMarkup } from "../src/table/md-escape.js"
import { docOf, edit, FORMATS, runsOf } from "./fixtures/patch-doc.js"

const TEXTS = [
  "9~10월", "5~6명 / 7~8명", "010-****-1234", "단가* 기준", "a_b_c 와 __d__", "가*나*다", "~표시~", "50% & 60%", "US$5", "$5 와 $7", "10^4",
  "<예시>", "<A형> 기준", "<AI 활용 사례>", "x<y", "3 > 2", "[붙임]", "[별표 1](제3조 관련)", "(1) 값 [2]", "{중괄호}", "가\\나", "※ 참고",
  "제1조(목적)", "2025. 1. 1.", "a@b.kr", "https://www.gwangjin.go.kr/a_b", "\"따옴표\" '홑'",
]
const SRC = `첫 문단의 글이다

| 구분 | 내용 |
| --- | --- |
| 가나 | 칸글자 |
| 마바 | 사아 |

중간 문단

<table>
<tr><th colspan="2">구분 칸</th></tr>
<tr><td>일정 표</td><td>병합글</td></tr>
<tr><td>끝 행</td><td>끝 값</td></tr>
</table>

끝 문단`

const PLACES: Array<[string, (md: string, t: string) => string, (t: string) => string]> = [
  ["문단 글", (m, t) => m.replace("중간 문단", () => t), t => t],
  ["문단 가운데", (m, t) => m.replace("첫 문단의 글이다", () => `첫 문단의 ${t} 글이다`), t => `첫 문단의 ${t} 글이다`],
  ["새 문단", (m, t) => m.replace("중간 문단", () => `중간 문단\n\n새로 넣은 ${t} 문단이다`), t => `새로 넣은 ${t} 문단이다`],
  ["GFM 칸", (m, t) => m.replace("칸글자", () => t), t => t],
  ["GFM 새 행", (m, t) => m.replace("| 마바", () => `| 새 행 | ${t} |\n| 마바`), t => t],
  ["병합 칸", (m, t) => m.replace("병합글", () => t), t => t],
  ["병합 새 행", (m, t) => m.replace("<tr><td>끝 행", () => `<tr><td>새 행</td><td>${t}</td></tr>\n<tr><td>끝 행`), t => t],
]
const plain = (runs: string[]) => runs.map(r => r.replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))

describe("patch: 특수 글자가 든 글을 어느 자리에 넣어도 같다", () => {
  for (const format of FORMATS) for (const [place, change, want] of PLACES) it(`${format} ${place}`, async () => {
    const src = await docOf(format, SRC)
    for (const t of TEXTS) {
      const r = await edit(format, src, md => change(md, t))
      assert.deepEqual(r.notes, [], t)
      assert.ok(plain(r.runs).includes(want(t)), `${t}: ${r.runs.join(" | ")}`)
    }
  })

  it("고치지 않은 특수 글자 칸이 있는 표에도 행이 들어간다", async () => {
    for (const format of FORMATS) {
      const src = await docOf(format, "| 구분 | 내용 |\n| --- | --- |\n| 기간 | 9~10월* 과 x<y |\n| 마바 | 사아 |")
      const r = await edit(format, src, md => md.replace("| 마바", "| 새 행 | 새 값 |\n| 마바"))
      assert.deepEqual(r.notes, [])
      assert.equal(r.runs.length, (await runsOf(format, src)).length + 2)
    }
  })
})

describe("글로 실을 수 없는 표기", () => {
  it("링크·그림·태그만 가린다", () => {
    for (const md of ["[누리집](https://a.kr)", "앞 ![그림](a.png) 뒤", "<b>굵게</b>", "</p>", "<img src=x>", "<https://a.kr>", "<a@b.kr>", "[위로](#top)", "<br><i>"]) assert.ok(hasNonTextMarkup(md), md)
    for (const md of ["<u>밑줄</u> <sup>2</sup> <br>", "\\[이름](https://a.kr)", "[이름\\](https://a.kr)", "\\<b> 글자", "<A형>", "<AI 활용 사례>", "<Table 3: 결과>", "x<y", "<0.01", "[별표 1](제3조 관련)", "![그림]"]) assert.ok(!hasNonTextMarkup(md), md)
  })

  it("hwp 의 새 행·새 문단에서는 안내하고 문서를 그대로 둔다", async () => {
    const src = await docOf("hwp", SRC)
    for (const t of ["[누리집](https://a.kr)", "<b>굵게</b>", "<https://a.kr>"]) for (const [place, change] of PLACES.filter(p => p[0] === "GFM 새 행" || p[0] === "새 문단" || p[0] === "병합 새 행" && t.startsWith("["))) {
      const r = await edit("hwp", src, md => change(md, t))
      assert.equal(r.notes.length, 1, `${place} ${t}`)
      assert.ok(r.runs.every(x => !x.includes("새로 넣은") && x !== "새 행"), `${place} ${t}`)
    }
  })
})
