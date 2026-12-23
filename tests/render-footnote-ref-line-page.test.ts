import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { endNoteLayout, footNoteStories } from "../src/render/page-stories.js"

const ns = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const note = (n: number) => `<hp:ctrl><hp:footNote number="${n}"><hp:subList><hp:p><hp:run><hp:t>각주${n}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="765" spacing="0" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList></hp:footNote></hp:ctrl>`
const seg = (tp: number, v: number) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/>`

describe("render: 쪽에 걸친 문단의 각주", () => {
  it("각주는 참조 글자가 든 줄의 쪽 아래에 놓는다", () => {
    // 첫 줄(글자 0~3)은 1쪽 아래쪽, 둘째 줄(글자 4~)은 2쪽 맨 위. 각주1 은 첫 줄, 각주2 는 둘째 줄.
    // 첫 줄 아래에 각주1 영역(2317)이 드는 자리에 둔다(안 들면 각주는 다음 쪽 각주 자리로 간다: review60-render-footnote)
    const root = createXmlParser().parseFromString(`<hs:sec ${ns}><hp:p><hp:run><hp:t>가나</hp:t>${note(1)}<hp:t>다라마</hp:t>${note(2)}<hp:t>바</hp:t></hp:run>` +
      `<hp:linesegarray>${seg(0, 60000)}${seg(4, 0)}</hp:linesegarray></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    const p = root.getElementsByTagName("hp:p")[0] as unknown as Element
    const { stories } = footNoteStories(root, new Map([[p, [0, 1]]]), { ML: 0, MT: 0, BODY_W: 10000, BODY_H: 70000 })
    assert.deepEqual(stories.map(s => s.page), [0, 1])
  })
})

describe("render: 다음 쪽·단으로 이어진 각주·미주 줄", () => {
  const lines = (kind: "footNote" | "endNote", ...at: Array<number | [number, number]>): string =>
    `<hp:ctrl><hp:${kind}><hp:subList><hp:p><hp:run><hp:t>주석</hp:t></hp:run><hp:linesegarray>` +
    at.map(v => (typeof v === "number" ? [v, 0] : v)).map(([v, h]) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="900" textheight="900" baseline="765" spacing="272" horzpos="${h}" horzsize="9000"/>`).join("") +
    `</hp:linesegarray></hp:p></hp:subList></hp:${kind}></hp:ctrl>`
  const secOf = (bodies: string[], v: number): { root: Element; pages: Map<Element, number[]> } => {
    const root = createXmlParser().parseFromString(`<hs:sec ${ns}>${bodies.map(n => `<hp:p><hp:run>${n}<hp:t>본문</hp:t></hp:run><hp:linesegarray>${seg(0, v)}</hp:linesegarray></hp:p>`).join("")}</hs:sec>`, "text/xml").documentElement as unknown as Element
    return { root, pages: new Map(Array.from(root.childNodes as unknown as ArrayLike<Element>).map((p, i) => [p, [i]])) }
  }
  const linesOf = (e: { p: Element; pages: number[] }): number[][] =>
    Array.from(e.p.getElementsByTagName("hp:lineseg") as unknown as ArrayLike<Element>).map((s, i) => [e.pages[i], Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))])
  /** 본문 문단이 한 쪽에 하나씩. 각주 영역 = 구분선 위 850 + 아래 567 + 각주 높이 + 사이 283, 본문 높이 70000. 본문 줄은 end 에서 끝난다 */
  const foot = (end: number, ...bodies: string[]) => {
    const { root, pages } = secOf(bodies, end - 1000)
    const out = footNoteStories(root, pages, { ML: 0, MT: 0, BODY_W: 10000, BODY_H: 70000 })
    for (const [sg, v] of out.moves) sg.setAttribute("vertpos", String(v))
    return { ...out, at: out.paras.map(linesOf), ruleAt: out.rules.map(r => [r.page, r.y]) }
  }

  it("줄 자리가 0 으로 되돌아간 각주는 그 줄부터 다음 쪽 각주 자리 맨 위에 두고, 그 쪽 각주는 그 뒤다. 앞 줄에 겹쳐 그렸다(rhwp 1490000-201600081 109·110쪽)", () => {
    const { at, ruleAt, pageCount } = foot(65000, lines("footNote", 0, 1172, 0, 1172), lines("footNote", 0))
    // 첫 쪽: 영역 850 + 567 + 2072 → 구분선 67361, 첫 줄 67928. 다음 쪽: 850 + 567 + 2072 + 283 + 900 → 구분선 66178, 첫 줄 66745
    assert.deepEqual(at, [[[0, 67928, 0], [0, 69100, 0], [1, 66745, 0], [1, 67917, 0]], [[1, 69100, 0]]])
    assert.deepEqual(ruleAt, [[0, 67361], [1, 66178]])
    assert.equal(pageCount, 2)
  })
  it("첫 줄만 앞 쪽에 남은 각주(0 → 0)와, 같은 쪽에서 그 뒤에 나온 각주도 다음 쪽으로 간다(rhwp 1490000-201600081 121·122쪽)", () => {
    const { at } = foot(66500, lines("footNote", 0, 0, 1172) + lines("footNote", 0))
    assert.deepEqual(at.map(n => n.map(l => l[0])), [[0, 1, 1], [1]])
  })
  it("줄마다 0 으로 적은 각주는 남은 자리가 넉넉하면 같은 쪽에 차례로 놓는다. 쪽이 차서 넘어간 줄이 아니다", () => {
    const { at, ruleAt, pageCount } = foot(2000, lines("footNote", 0, 0, 0))
    // 영역 850 + 567 + 1172 × 2 + 900 → 구분선 66189, 첫 줄 66756
    assert.deepEqual(at, [[[0, 66756, 0], [0, 67928, 0], [0, 69100, 0]]])
    assert.deepEqual([ruleAt, pageCount], [[[0, 66189]], 1])
  })
  it("남은 자리보다 조금 긴 각주는 다음 쪽에 자리가 있을 때만 넘긴다. 없으면 그 쪽 맨 아래에 두고 구분선 위 간격을 줄인다(rhwp research-613 15·21쪽)", () => {
    // 본문 바닥 68000, 남은 자리 583 에 높이 900 인 각주. 다음 쪽이 비었으면 다음 쪽, 다음 쪽도 68000 까지 차 있으면 제 쪽
    assert.deepEqual(foot(68000, lines("footNote", 0)).at, [[[1, 69100, 0]]])
    const kept = foot(68000, lines("footNote", 0), "", lines("footNote", 0))
    assert.deepEqual(kept.at, [[[0, 69100, 0]], [[3, 69100, 0]]])
    assert.deepEqual([kept.ruleAt, kept.pageCount], [[[0, 68533], [3, 68533]], 4])
  })
  it("떠 있는 표로 끝나는 각주의 높이는 표 바닥까지다. 줄 바닥만 재면 표가 본문 바닥 아래로 내려갔다(rhwp 1130000-201900011 130쪽 한컴 PDF)", () => {
    // 글 한 줄(0) 뒤 문단(1172)에 표: 바깥 여백 100 + 자리 240 + 높이 5000 + 바깥 여백 100 → 바닥 6612
    const table = (text: string, v: number, wrap = "TOP_AND_BOTTOM", h = 5000) => lines("footNote", 0).replace("</hp:subList>", `<hp:p><hp:run><hp:tbl textWrap="${wrap}">` +
      `<hp:sz width="9000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="240"/><hp:outMargin left="0" right="0" top="100" bottom="100"/></hp:tbl>${text}</hp:run>` +
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="900" textheight="900" baseline="765" spacing="272" horzpos="0" horzsize="0"/></hp:linesegarray></hp:p></hp:subList>`)
    const top = (note: string) => { const { stories, ruleAt } = foot(2000, note); return [stories[0].y, ruleAt[0][1]] }
    assert.deepEqual(top(table("", 1172)), [70000 - 6612, 70000 - 6612 - 567])
    // 위아래 캡션은 표 높이에 더한다(줄 900 + 간격 283)
    const caption = `<hp:caption side="BOTTOM" width="9000" gap="283"><hp:subList><hp:p><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="765" spacing="272" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList></hp:caption>`
    assert.deepEqual(top(table("", 1172).replace("</hp:tbl>", caption + "</hp:tbl>")), [70000 - 7795, 70000 - 7795 - 567])
    // 글이 있는 문단은 줄이 이미 표 아래에 저장돼 있고, 글과 겹치는 표와 쪽 기준으로 놓은 표는 각주 자리를 차지하지 않는다
    assert.deepEqual(top(table("<hp:t>표 아래 글</hp:t>", 6612)), [70000 - 7512, 70000 - 7512 - 567])
    assert.deepEqual(top(table("", 1172, "IN_FRONT_OF_TEXT")), [70000 - 2072, 70000 - 2072 - 567])
    assert.deepEqual(top(table("", 1172).replace(`vertRelTo="PARA"`, `vertRelTo="PAGE"`)), [70000 - 2072, 70000 - 2072 - 567])
    // 표까지 드는 자리가 없으면 다음 쪽(본문 바닥 65000, 남은 자리 3583)
    assert.deepEqual(foot(65000, table("", 1172)).at, [[[1, 70000 - 6612, 0]], [[1, 70000 - 6612 + 1172, 0]]])
    // 쪽보다 긴 각주는 표가 들지 않는 줄부터 다음 쪽(글 한 줄은 제 쪽 맨 아래, 표 68440 은 다음 쪽)
    assert.deepEqual(foot(2000, table("", 1172, "TOP_AND_BOTTOM", 68000)).at, [[[0, 70000 - 900, 0]], [[1, 70000 - 68440, 0]]])
    // 줄마다 0 으로 적은 캐시에서 표 문단 뒤 줄은 표 바닥(6612)에 이어 놓는다
    const after = `<hp:p><hp:run><hp:t>뒤</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="900" textheight="900" baseline="765" spacing="272" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p></hp:subList>`
    for (const v0 of [1172, 0]) assert.deepEqual(foot(2000, table("", v0).replace("</hp:subList>", after)).at, [0, 1172, 6612].map(v => [[0, 70000 - 7512 + v, 0]]))
    assert.deepEqual(foot(2000, table("", 0)).at, [0, 1172].map(v => [[0, 70000 - 6612 + v, 0]]))
  })
  it("개체 옆으로 나란히 놓인 같은 줄 조각은 이어진 줄이 아니다", () => {
    const { stories, paras } = foot(65000, lines("footNote", 0, [0, 5000], 1172))
    assert.deepEqual([stories.length, paras.length], [1, 0])
  })
  it("첫 줄만 앞 단에 남은 미주(0 → 0)의 다음 줄은 앞 줄 뒤에 둔다(rhwp SO-SUEOP 43·45·46쪽)", () => {
    const layout = (bodyH: number): number[][] => {
      const { root, pages } = secOf([lines("endNote", 0, 0)], 0)
      return linesOf(endNoteLayout(root, pages, { ML: 0, MT: 0, BODY_W: 10000, BODY_H: bodyH })!.paras[0])
    }
    // 본문 바닥 1000 + 구분선 아래 567. 다음 줄은 앞 줄 + 1172, 쪽 바닥을 넘으면 다음 쪽 맨 위
    assert.deepEqual(layout(70000), [[0, 1567, 0], [0, 2739, 0]])
    assert.deepEqual(layout(3000), [[0, 1567, 0], [1, 0, 0]])
  })
})
