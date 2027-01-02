/**
 * 제목·인용·목록·코드 블록 표지를 빈 줄 없이 이어 썼거나 바꾼 편집본 (patch, HWPX·HWP 같은 시험).
 * 이어 쓴 줄을 모두 한 문단으로 보아, 제목 아래 빈 줄만 지워도 제목과 본문이 한 문단이 되고 HWP 에서는 앞뒤 글이 문서에서 사라졌다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rewriteEdited, rewriteNotes } from "../src/roundtrip/rewrite-fallback.js"
import { unwrapFence } from "../src/roundtrip/block-marks.js"
import { parse, patchHwp, patchHwpx } from "../src/index.js"
import { docOf, edit, FORMATS, markdownOf, type Format } from "./fixtures/patch-doc.js"

const HEAD = "# 문서 제목\n\n첫 문단 글\n\n", MID = `${HEAD}가운데 안내 글\n\n뒤 문단 글`
const BOX = (...lines: string[]): string => `<table><tr><td>${lines.join("<br>")}</td></tr></table>`
const COLUMN = (...rows: string[]): string => `<table>${rows.map(c => `<tr><td>${c}</td></tr>`).join("")}</table>`
const BREAK = (a: string, b: string) => (xml: string): string => xml.replace(`${a} ${b}`, `${a}<hp:lineBreak/>${b}`)
/** 제목 앞의 빈 줄 둘을 하나로 */
const one = (md: string): string => md.replace(/\n{3,}/g, "\n\n")

/** 편집 결과: 적용 수, 사유 코드, 되읽은 글 */
type Want = [applied: number, codes: string[], back: string]
/** 되읽은 글이 편집본과 같음 · 원본 그대로 */
const EDITED = "편집본", KEPT = "원본"
const check = async (format: Format, md: string, change: (md: string) => string, want: Want, xml?: (x: string) => string): Promise<void> => {
  const src = await docOf(format, md, xml), r = await edit(format, src, change)
  const back = want[2] === EDITED ? one(r.want) : want[2] === KEPT ? one(await markdownOf(src)) : want[2]
  assert.deepEqual([r.applied, r.codes, one(r.back)], [want[0], want[1], back])
}
/** MID 의 가운데 문단을 바꿔 적은 편집 */
const middle = (format: Format, line: string, want: Want): Promise<void> =>
  check(format, MID, md => md.replace("가운데 안내 글", line), [want[0], want[1], want[2] === KEPT ? KEPT : `${HEAD}${want[2]}\n\n뒤 문단 글`])

for (const format of FORMATS) {
  describe(`patch: 빈 줄 없이 이어 쓴 블록 (${format})`, () => {
    const SECTION = `${HEAD}## 절 제목\n\n절 아래 글\n\n끝 문단 글`

    it("제목 앞뒤의 빈 줄을 지운 편집은 문서를 바꾸지 않는다", async () => {
      await check(format, SECTION, md => md.replace("## 절 제목\n\n", "## 절 제목\n"), [0, [], KEPT])
      await check(format, SECTION, md => md.replace(/\n+## 절 제목\n+/, "\n## 절 제목\n"), [0, [], KEPT])
    })

    it("제목 둘레의 빈 줄을 지우며 문단 하나를 뺀 편집은 그 문단만 뺀다", async () => {
      const md = `${HEAD}## 첫 절\n\n가 문단 글\n\n나 문단 글\n\n## 둘째 절\n\n다 문단 글`
      await check(format, md, m => m.replace(/\n+나 문단 글\n+/, "\n").replace(/둘째 절\n+다/, "둘째 절\n다"), [1, [], md.replace("나 문단 글\n\n", "")])
    })

    it("이어 쓴 새 제목·항목은 줄마다 문단이 된다", async () => {
      await check(format, `${HEAD}## 1. 첫 절\n\n가운데 글\n\n뒤 문단 글`, m => m.replace("가운데 글", "가운데 글\n## 2. 둘째 절\n둘째 절 글"),
        [2, [], `${HEAD}## 1. 첫 절\n\n가운데 글\n\n## 2. 둘째 절\n\n둘째 절 글\n\n뒤 문단 글`])
      await middle(format, "가운데 안내 글\n- 하나\n- 둘", [2, [], "가운데 안내 글\n\n- 하나\n\n- 둘"])
      await middle(format, "가운데 안내 글\n① 새 항목\n가. 새 항목\n1) 새 항목", [3, [], "가운데 안내 글\n\n① 새 항목\n\n가. 새 항목\n\n1) 새 항목"])
      await middle(format, "가운데 안내 글\n붙임 1. 계획서 1부.\n2. 명단 1부. 끝.", [2, [], "가운데 안내 글\n\n붙임 1. 계획서 1부.\n\n2. 명단 1부. 끝."])
      const items = `${HEAD}□ 큰 항목\n\n○ 중간 항목\n\n- 작은 항목\n\n뒤 문단 글`
      await check(format, items, m => m.replace("□ 큰 항목", "□ 큰 항목\n○ 새 중간 항목\n- 새 작은 항목"), [2, [], items.replace("□ 큰 항목", "□ 큰 항목\n\n○ 새 중간 항목\n\n- 새 작은 항목")])
    })

    it("표지가 없는 줄과 날짜로 시작하는 줄은 앞줄과 한 문단이다", async () => {
      await middle(format, "가운데 안내 글\n이어 쓴 글", [1, [], "가운데 안내 글 이어 쓴 글"])
      await middle(format, "가운데 안내 글\n2027. 1. 2. 오후 2시", [1, [], "가운데 안내 글 2027. 1. 2. 오후 2시"])
      await middle(format, "가운데 안내 글\n12. 31.(목)까지", [1, [], "가운데 안내 글 12. 31.(목)까지"])
      await middle(format, "가운데 안내 글\n#해시태그 글", [1, [], "가운데 안내 글 #해시태그 글"])
      await middle(format, "가운데 안내 글\n>= 90점 이상", [1, [], "가운데 안내 글 >= 90점 이상"])
    })

    it("원본 한 문단을 여러 줄로 나눠 적은 편집은 문단을 가르지 않는다", async () => {
      const split = (line: string, change: (m: string) => string, want: Want) => check(format, `${HEAD}${line}\n\n뒤 문단 글`, change, want)
      await split("이 사업은 1. 인력 2. 예산 3. 장비로 나뉜다", m => m.replace("인력 2. 예산 3.", "인력\n2. 예산\n3."), [0, ["STYLE_ONLY"], KEPT])
      await split("담당 부서 - 총무과 에서 접수를 받는다", m => m.replace("부서 - 총", "부서\n- 총"), [0, ["STYLE_ONLY"], KEPT])
      await split("세부 내용은 붙임 참고", m => m.replace("내용은 붙임", "내용은\n붙임"), [0, ["STYLE_ONLY"], KEPT])
      // 정한 폭으로 꺾어 쓴 편집본: 줄 첫머리의 "- " 는 우연이다
      const a = "이 계획은 주민 불편을 줄이고 행정의 신뢰를 높이기 위하여 마련하였으며 부서마다 세부 계획을 따로 세운다"
      const b = "담당 부서는 총무과 - 기획과 순으로 맡고 결과는 분기마다 보고한다"
      await split(`${a}\n\n${b}`, m => m.replace("행정의 신뢰를", "행정의\n신뢰를").replace("총무과 - 기획과 순으로", "총무과\n- 기획과 차례로"),
        [1, ["STYLE_ONLY"], `${HEAD}${a}\n\n${b.replace("순으로", "차례로")}\n\n뒤 문단 글`])
    })

    it("한 칸 표·1열 표의 줄은 그 표에 남고, 앞뒤 문단과 섞이지 않는다", async () => {
      const box = `${HEAD}${BOX("상자 첫 줄", "상자 끝 줄")}\n\n뒤 문단 글\n\n끝 문단`
      await check(format, box, m => m.replace("상자 끝 줄", "상자 끝 줄\n- 새 항목 줄"), [1, [], EDITED])
      await check(format, box, m => m.replace("상자 첫 줄", "- 새 항목 줄\n상자 첫 줄"), [1, [], EDITED])
      await check(format, box, m => m.replace("상자 끝 줄", "상자 끝 줄\n새로 더한 문장"), [1, [], EDITED])
      await check(format, box, m => m.replace("상자 끝 줄\n\n", "상자 끝 줄\n"), [0, [], KEPT])
      await check(format, box, m => m.replace("첫 문단 글\n\n", "첫 문단 글\n"), [0, [], KEPT])
      await check(format, `${HEAD}${BOX("상자 안의 글")}\n\n뒤 문단 글`, m => m.replace("상자 안의 글\n\n", "상자 안의 글\n"), [0, [], KEPT])
      const column = `${HEAD}${COLUMN("- 가 항목", "- 나 항목", "- 다 항목")}\n\n뒤 문단 글`
      await check(format, column, m => m.replace("나 항목", "나 새 항목"), [1, [], EDITED])
      await check(format, column, m => m.replace("- 나 항목", "- 나 항목\n- 새 항목 줄"), [1, [], EDITED])
    })

    it("글을 모두 새로 쓰며 줄 수를 바꾼 상자도 그 표에 남는다", async () => {
      const rewrite = "- 도로를 넓힘\n- 나무를 심음\n- 창구를 늘림"
      await check(format, `${HEAD}${BOX("- 첫째 항목", "- 둘째 항목")}\n\n뒤 문단 글`, m => m.replace("- 첫째 항목\n- 둘째 항목", rewrite), [1, [], EDITED])
      await check(format, `${HEAD}${BOX("상자 안의 글")}\n\n뒤 문단 글`, m => m.replace("상자 안의 글", rewrite), [1, [], EDITED])
      // 상자의 글이 아니라 뒤 문단의 글을 이어 쓴 줄이면 그 문단이다
      await check(format, `${HEAD}${BOX("- 첫째 항목", "- 둘째 항목")}\n\n- 뒤 항목 글`, m => m.replace(/- 첫째 항목\n- 둘째 항목\n+/, "- 도로를 넓힘\n- 나무를 심음\n- 창구를 늘림\n"),
        [1, [], `${HEAD}${rewrite}\n\n- 뒤 항목 글`])
      await check(format, `${HEAD}${BOX("- 첫째 항목", "- 둘째 항목")}\n\n뒤 문단 글`, m => m.replace(/첫 문단 글\n\n- 첫째 항목\n- 둘째 항목/, `첫 문단 글\n${rewrite}`), [1, [], `${HEAD}${rewrite}\n\n뒤 문단 글`])
    })

    it("상자와 앞뒤 문단 사이의 빈 줄을 지우며 글도 고친 편집은 줄마다 제 블록의 글이다", async () => {
      const doc = (front: string, box: string, back: string): string => `# 문서 제목\n\n${front}\n\n${box}\n\n${back}\n\n끝 문단`
      const front = "주민 의견을 모아 정리한 글", back = "담당 부서에서 결과를 알린다", src = doc(front, BOX("상자 첫 줄", "상자 끝 줄"), back)
      const lines = "상자 첫 줄\n상자 끝 줄"
      await check(format, src, m => m.replace(`끝 줄\n\n${back}`, `끝 줄 고침\n${back}`), [1, [], doc(front, `${lines} 고침`, back)])
      await check(format, src, m => m.replace(`끝 줄\n\n${back}`, `끝 줄\n${back}는 내용`), [1, [], doc(front, lines, `${back}는 내용`)])
      await check(format, src, m => m.replace(`${front}\n\n`, `${front}과 사진\n`), [1, [], doc(`${front}과 사진`, lines, back)])
      await check(format, src, m => m.replace("상자 첫 줄", "- 하나\n- 둘\n- 셋\n상자 첫 줄"), [1, [], EDITED])
    })

    it("한 칸 표에 넣은 제목 줄은 글만 넣고 알린다", async () => {
      await check(format, `${HEAD}${BOX("상자 첫 줄", "상자 끝 줄")}\n\n뒤 문단 글`, m => m.replace("상자 첫 줄", "상자 첫 줄\n## 새 줄"),
        [1, ["STYLE_NOT_APPLIED"], `${HEAD}상자 첫 줄\n새 줄\n상자 끝 줄\n\n뒤 문단 글`])
    })

    it("강제 줄바꿈이 든 문단·제목의 줄", async () => {
      const para = `${HEAD}가나 첫 줄 다라 둘째 줄\n\n뒤 문단 글`, head = `${HEAD}## 절 제목 둘째 줄의 글\n\n뒤 문단 글`
      await check(format, para, m => m.replace("다라 둘째 줄", "다라 둘째 줄\n- 새 항목 줄"), [1, [], EDITED], BREAK("가나 첫 줄", "다라 둘째 줄"))
      await check(format, head, m => m.replace("둘째 줄의 글", "둘째 줄의 새 글"), [1, [], EDITED], BREAK("절 제목", "둘째 줄의 글"))
      await check(format, head, m => m.replace(/둘째 줄의 글\n+뒤/, "둘째 줄의 글\n뒤"), [0, [], KEPT], BREAK("절 제목", "둘째 줄의 글"))
    })

    it("구분선·그림 줄은 앞 문단에 글자로 들어가지 않는다", async () => {
      await middle(format, "가운데 안내 글\n---", [0, ["BLOCK_ADD_UNSUPPORTED"], KEPT])
      await middle(format, "가운데 안내 글\n![새 그림](a.png)", [0, ["BLOCK_ADD_UNSUPPORTED"], KEPT])
    })
  })

  describe(`patch: 코드 블록이 든 편집본 (${format})`, () => {
    it("새 코드 블록은 빈 줄이 들어도 통째로 건너뛴다", async () => {
      await middle(format, "가운데 안내 글\n```\n# 주석 줄\n- 줄\n```", [0, ["BLOCK_ADD_UNSUPPORTED"], KEPT])
      await middle(format, "가운데 안내 글\n\n```sh\nnpm i\n\n# 둘째 덩이\n- 줄\n\nnpm run build\n```", [0, ["BLOCK_ADD_UNSUPPORTED", "BLOCK_ADD_UNSUPPORTED", "BLOCK_ADD_UNSUPPORTED"], KEPT])
      await middle(format, "가운데 안내 글\n```sh\nnpm i\n```\n이어 쓴 글", [1, ["BLOCK_ADD_UNSUPPORTED"], "가운데 안내 글\n\n이어 쓴 글"])
    })
    it("닫지 않은 코드 블록은 뒤의 편집을 막지 않는다", async () => {
      await check(format, MID, m => m.replace("가운데 안내 글", "가운데 안내 글\n\n```sh\nnpm i").replace("뒤 문단 글", "뒤 문단을 고친 글입니다"),
        [1, ["BLOCK_ADD_UNSUPPORTED"], MID.replace("뒤 문단 글", "뒤 문단을 고친 글입니다")])
    })
    it("있는 문단을 코드 블록으로 감싼 편집은 글도 표지도 넣지 않는다", async () => {
      await middle(format, "```\n가운데 안내 글\n```", [0, ["BLOCK_KIND_CHANGE"], KEPT])
      await middle(format, "```\n가운데 새 안내 글\n```", [0, ["BLOCK_KIND_CHANGE"], KEPT])
    })
    it("편집본 전체를 감싼 표지는 벗기고 읽는다", async () => {
      const src = await docOf(format, MID), md = (await markdownOf(src)).replace("가운데 안내", "가운데 새 안내")
      for (const wrapped of [`\`\`\`markdown\n${md}\n\`\`\`\n`, `\`\`\`\n${md}\n\`\`\``, `~~~md\r\n${md}\n~~~`]) {
        const r = await edit(format, src, () => wrapped)
        assert.deepEqual([r.applied, r.codes, r.back], [1, [], md])
      }
    })
  })

  describe(`patch: 기본 출력에서 고친 편집본 (${format})`, () => {
    // 테두리가 안 보이는 틀 표: 기본 출력은 칸 글을 문단으로 푼다
    const frame = async (): Promise<Uint8Array> => docOf(format, `${HEAD}| 머리 글 | 옆 글 |\n| --- | --- |\n| 보도 일시 | 배포 즉시 |\n\n## 절 제목\n\n가운데 안내 글\n\n<table><tr><td>상자 안내 글</td></tr></table>\n\n뒤 문단 글`, x => x,
      h => h.replace(/<hh:(left|right|top|bottom)Border type="SOLID"/g, '<hh:$1Border type="NONE"'))
    const visual = async (data: Uint8Array): Promise<string> => { const r = await parse(data as unknown as ArrayBuffer); assert.ok(r.success); return r.markdown.trim() }
    const run = async (change: (md: string) => string) => {
      const src = await frame(), md = await visual(src), want = change(md)
      assert.notEqual(md, await markdownOf(src), "전제: 두 출력이 다르다")
      assert.notEqual(want, md)
      const r = await (format === "hwp" ? patchHwp : patchHwpx)(src, want)
      assert.ok(r.success, JSON.stringify(r))
      return { applied: r.applied, codes: r.skipped.map(s => s.reasonCode), back: one(await visual(r.data ?? src)), md: one(md), data: r.data ?? src }
    }
    it("제목 아래 빈 줄을 지운 편집은 문서를 바꾸지 않는다", async () => {
      const r = await run(md => md.replace("## 절 제목\n\n", "## 절 제목\n").replace(/배포 즉시\n+/, "배포 즉시\n"))
      assert.deepEqual([r.applied, r.codes, r.back], [0, [], r.md])
    })
    it("이어 쓴 새 항목은 줄마다 문단이 된다", async () => {
      const r = await run(md => md.replace("가운데 안내 글", "가운데 안내 글\n- 하나\n- 둘"))
      assert.deepEqual([r.applied, r.codes, r.back], [2, [], r.md.replace("가운데 안내 글", "가운데 안내 글\n\n- 하나\n\n- 둘")])
    })
    it("한 칸 표의 글에 이어 쓴 줄은 그 표에 들어간다", async () => {
      const r = await run(md => md.replace("상자 안내 글", "상자 안내 글\n- 하나\n- 둘"))
      assert.deepEqual([r.applied, r.codes, r.back.replace(/\n+/g, "\n")], [1, [], r.md.replace("상자 안내 글", "상자 안내 글\n- 하나\n- 둘").replace(/\n+/g, "\n")])
      assert.equal((await markdownOf(r.data)).includes("상자 안내 글\n- 하나\n- 둘"), true, "표의 줄")
    })
  })
}

describe("patch: 제목·인용 표지를 바꾼 편집", () => {
  // 첫 문단(문서 제목)은 구역 정의가 들어 견본이 되지 못한다. HWP 는 인용을 보통 글로 읽는다
  const SRC = `${HEAD}> 인용한 글 하나\n\n가운데 안내 글\n\n## 절 제목\n\n절 아래 글\n\n끝 문단`
  const turn = (format: Format, from: string, to: string, applied: number, codes: string[], back?: string) =>
    check(format, SRC, m => m.replace(from, to), [applied, codes, back === undefined ? EDITED : back === KEPT ? KEPT : (format === "hwp" ? SRC.replace("> ", "") : SRC).replace(from, back)])

  it("HWPX 는 같은 모양의 원본 문단이 있으면 그 서식으로 바꾼다", async () => {
    await turn("hwpx", "인용한 글", "인용한 새 글", 1, [])
    await turn("hwpx", "> 인용한 글", "인용한 글", 1, [])
    await turn("hwpx", "가운데 안내 글", "> 가운데 새 안내 글", 1, [])
    await turn("hwpx", "가운데 안내 글", "## 가운데 새 안내 글", 1, [])
    await turn("hwpx", "## 절 제목", "절 새 제목", 1, [])
  })
  it("HWPX 에 그 모양의 문단이 없으면 표지를 글자로 넣지 않고 알린다", async () => {
    await turn("hwpx", "가운데 안내 글", "### 가운데 안내 글", 0, ["STYLE_ONLY"], KEPT)
    await turn("hwpx", "가운데 안내 글", "### 가운데 새 안내 글", 1, ["STYLE_NOT_APPLIED"], "가운데 새 안내 글")
    await turn("hwpx", "## 절 제목", "#### 절 새 제목", 1, ["STYLE_NOT_APPLIED"], "## 절 새 제목")
  })
  it("HWPX: 인용 바로 뒤에 넣은 보통 문단은 인용이 아니다", async () => {
    await turn("hwpx", "> 인용한 글 하나", "> 인용한 글 하나\n\n새로 넣은 문단", 1, [])
    await turn("hwpx", "> 인용한 글 하나", "> 인용한 글 하나\n새로 넣은 문단", 1, [], "> 인용한 글 하나\n\n새로 넣은 문단")
  })
  it("HWPX: 인용 한 줄을 여러 줄로 꺾기만 한 편집은 문서를 바꾸지 않는다", async () => {
    await turn("hwpx", "> 인용한 글 하나", "> 인용한 글\n> 하나", 0, [], KEPT)
    await turn("hwpx", "> 인용한 글 하나", "> 인용한 글\n하나", 0, [], KEPT)
  })
  it("HWPX: 인용 안에 쓴 제목 표지도 글자로 넣지 않는다", async () => {
    await turn("hwpx", "> 인용한 글 하나", "> ### 인용한 새 글 하나", 1, ["STYLE_NOT_APPLIED"], "> 인용한 새 글 하나")
    await turn("hwpx", "> 인용한 글 하나", "> ## 인용한 새 글 하나", 1, [], "## 인용한 새 글 하나")
  })
  it("HWPX: 본뜰 인용이 없는 새 인용은 본문 모양으로 넣고 알린다", () =>
    middle("hwpx", "가운데 안내 글\n> 새 인용", [1, ["STYLE_NOT_APPLIED"], "가운데 안내 글\n\n새 인용"]))
  it("HWP 는 글만 고치고 알린다", async () => {
    await turn("hwp", "가운데 안내 글", "## 가운데 안내 글", 0, ["STYLE_ONLY"], KEPT)
    await turn("hwp", "가운데 안내 글", "## 가운데 새 안내 글", 1, ["STYLE_NOT_APPLIED"], "가운데 새 안내 글")
    await middle("hwp", "가운데 안내 글\n> 새 인용", [0, ["BLOCK_ADD_UNSUPPORTED"], KEPT])
  })
  for (const format of FORMATS) it(`글자 "#"·">" 로 시작하는 원본 글에서 역슬래시만 빠뜨린 편집은 표지가 아니다 (${format})`, async () => {
    const src = `${HEAD}\\# 글자 하나\n\n\\> 글자 둘\n\n뒤 문단 글`
    await check(format, src, m => m.replace("\\# 글자", "# 글자").replace("\\> 글자", "> 글자"), [0, ["STYLE_ONLY", "STYLE_ONLY"], KEPT])
    await check(format, src, m => m.replace("뒤 문단 글", "뒤 문단 글\n\n>= 90점 이상"), [1, [], `${src}\n\n\\>= 90점 이상`])
  })
})

describe("patch: HWP 대체본", () => {
  const TABLE = "\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |"
  it("이어 쓴 편집이 함께 있어도 원본 서식을 지킨 판에 반영한다", async () => {
    const SRC = `${HEAD}## 절 제목\n\n가운데 안내 글\n\n뒤 문단 글`, src = await docOf("hwp", SRC), md = await markdownOf(src)
    for (const [change, want] of [
      [(m: string) => m.replace("## 절 제목\n\n", "## 절 제목\n").replace("안내 글", `안내 글${TABLE}`), SRC.replace("안내 글", `안내 글${TABLE}`)],
      [(m: string) => m.replace("안내 글", `안내 글\n- 하나\n- 둘${TABLE}`), SRC.replace("안내 글", `안내 글\n\n- 하나\n\n- 둘${TABLE}`)],
      [(m: string) => `\`\`\`markdown\n${m.replace("안내 글", `안내 글${TABLE}`)}\n\`\`\``, SRC.replace("안내 글", `안내 글${TABLE}`)],
    ] as [(m: string) => string, string][]) {
      const r = await rewriteEdited(src, false, change(md), true)
      assert.deepEqual([r?.how, one(await markdownOf(r!.data))], ["patch", want])
    }
  })

  const MARK = "대체본: 제목·인용 표지를 바꾼 편집: 글만 적용, 문단 모양은 원본 그대로"
  for (const [name, from, to, back, notes] of [
    ["문단을 제목으로", "뒤 문단 글", "## 뒤 문단 글", "## 뒤 문단 글", []],
    ["문단을 제목으로 바꾸며 글도 고침", "뒤 문단 글", "## 뒤 문단 고친 글", "## 뒤 문단 고친 글", []],
    ["제목을 문단으로", "## 둘째 절 제목", "둘째 절 제목", "둘째 절 제목", []],
    ["본뜰 제목이 없는 수준으로 바꾸며 글도 고침", "뒤 문단 글", "#### 뒤 문단 고친 글", "뒤 문단 고친 글", [MARK]],
    ["문단을 인용으로", "뒤 문단 글", "> 뒤 문단 글", "뒤 문단 글", [MARK]],
    ["새 인용", "뒤 문단 글", "뒤 문단 글\n\n> 새 인용 글", "뒤 문단 글\n\n새 인용 글", ["대체본: 블록 추가: 원본에 본뜰 인용 문단이 없어 새 인용을 본문 모양으로 넣음"]],
    ["상자에 더한 줄", "상자 끝 줄", "상자 끝 줄\n상자에 더한 줄\n- 새 항목", "상자 끝 줄\n상자에 더한 줄\n- 새 항목", []],
  ] as [string, string, string, string, string[]][]) it(`표를 더하며 ${name}: 원본 서식을 지킨 판에 반영하고, 못 만든 모양은 알린다`, async () => {
    const SRC = `${HEAD}## 첫 절 제목\n\n가운데 안내 글\n\n${BOX("상자 첫 줄", "상자 끝 줄")}\n\n## 둘째 절 제목\n\n뒤 문단 글`, src = await docOf("hwp", SRC), md = await markdownOf(src)
    const r = await rewriteEdited(src, false, md.replace("안내 글", `안내 글${TABLE}`).replace(from, to), true)
    assert.deepEqual([r?.how, one(await markdownOf(r!.data))], ["patch", one(md).replace("안내 글", `안내 글${TABLE}`).replace(from, back)])
    assert.deepEqual(rewriteNotes(r).notes.filter(n => !n.includes("미리보기 그림")), notes)
  })
})

describe("unwrapFence: 편집본 전체를 감싼 코드 블록 표지", () => {
  it("markdown·md 로 감싼 글은 안에 코드 블록이 있어도 벗긴다", () => {
    assert.equal(unwrapFence("```markdown\n# 제목\n\n```sh\nnpm i\n```\n\n끝\n```\n"), "# 제목\n\n```sh\nnpm i\n```\n\n끝")
    assert.equal(unwrapFence("\n````md\n글\n````"), "글")
  })
  it("이름 없는 표지는 안에 코드 블록이 없을 때만 벗긴다", () => {
    assert.equal(unwrapFence("```\n# 제목\n\n글\n```"), "# 제목\n\n글")
    for (const md of ["```\n첫 코드\n```\n\n글\n\n```\n끝 코드\n```", "```js\nlet a\n```", "글\n\n```\n코드\n```", "```\n닫지 않은 글"]) assert.equal(unwrapFence(md), md)
  })
})
