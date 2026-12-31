/** PDF·HTML(renderHtml)이 줄을 HWPX 생성과 같게 읽는가 (src/print/line-rules.ts) */
import { test } from "node:test"
import assert from "node:assert/strict"
import { renderHtml } from "../src/index.js"
import { budget } from "./time-budget.js"

const body = (md: string, breaks = false): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md, { breaks }))![1].trim()

test("날짜로 시작하는 줄은 번호 목록이 아니다", () => {
  for (const line of ["2027. 1. 1.", "2027. 1. 1. 시행", "2027. 1. 1.(금) 10:00", "2027. 1월", "2026. 하반기 채용", "12. 31.(목)까지", "27. 1. 1. 시행"]) {
    for (const breaks of [false, true]) assert.equal(body(line, breaks), `<p>${line}</p>`)
  }
  assert.equal(body("- 2027. 1. 1. 시행"), "<ul>\n<li>2027. 1. 1. 시행</li>\n</ul>")
  assert.equal(body("> 2027. 1. 1."), "<blockquote>\n<p>2027. 1. 1.</p>\n</blockquote>")
  assert.equal(body("1. 가\n\n2027. 1. 1. 시행"), "<ol>\n<li>가</li>\n</ol>\n<p>2027. 1. 1. 시행</p>")
  // 번호 목록은 그대로
  assert.equal(body("1. 10. 28.(수) 회의\n2. 3.5% 인상"), "<ol>\n<li>10. 28.(수) 회의</li>\n<li>3.5% 인상</li>\n</ol>")
  assert.equal(body("글\n- 가\n- 나"), "<p>글</p>\n<ul>\n<li>가</li>\n<li>나</li>\n</ul>")
  assert.equal(body("3. 셋\n4. 넷"), '<ol start="3">\n<li>셋</li>\n<li>넷</li>\n</ol>')
})

test("문장 바로 아래의 --- 는 가로줄이다", () => {
  assert.equal(body("사업을 추진한다.\n---\n다음"), "<p>사업을 추진한다.</p>\n<hr>\n<p>다음</p>")
  assert.equal(body("첫 줄\n둘째 줄\n---\n다음"), "<p>첫 줄\n둘째 줄</p>\n<hr>\n<p>다음</p>")
  assert.equal(body("추진 배경\n---\n본문"), "<h2>추진 배경</h2>\n<p>본문</p>")
  assert.equal(body("제목이다.\n===\n본문"), "<h1>제목이다.</h1>\n<p>본문</p>")
})

test(">= 는 부등호, 부르지 않은 링크 정의는 글로 남는다", () => {
  assert.equal(body(">= 90점\n> 인용"), "<p>&gt;= 90점</p>\n<blockquote>\n<p>인용</p>\n</blockquote>")
  const link = '<a href="https://b.kr">https://b.kr</a>'
  assert.equal(body("[공고][1]\n\n[1]: https://a.kr\n[2]: https://b.kr"), `<p><a href="https://a.kr">공고</a></p>\n<p>[2]: ${link}</p>`)
  // 부르지 않은 정의 바로 아래의 정의도 읽는다
  assert.equal(body("[공고][1]\n\n[2]: https://b.kr\n[1]: https://a.kr"), `<p><a href="https://a.kr">공고</a></p>\n<p>[2]: ${link}</p>`)
  assert.equal(body("[//]: # (메모)\n[comment]: <> (메모)\n본문"), "<p>본문</p>")
  assert.equal(body("출처 [2]: 가\n\n[2]: https://b.kr"), '<p>출처 <a href="https://b.kr">2</a>: 가</p>')
  assert.equal(body("![][image1]\n\n[image1]: <data:image/png;base64,AAAA>"), '<p><img src="data:image/png;base64,AAAA" alt=""></p>')
})

test("<br> 만 있는 줄 아래도 마크다운으로 읽는다", () => {
  assert.equal(body("<br>\n**굵게**"), "<p><br>\n<strong>굵게</strong></p>")
  assert.equal(body("<br>\n<center>가운데</center>"), '<p><br></p>\n<p style="text-align:center;text-indent:0">가운데</p>')
  assert.equal(body("<script>\nalert(1)\n</script>"), "<p>&lt;script&gt;\nalert(1)\n&lt;/script&gt;</p>")
})

test("정의가 많아도 선형 시간", () => {
  const t = performance.now()
  body(Array.from({ length: 20_000 }, (_, i) => `[a${i}]: https://a.kr/${i}`).join("\n\n"))
  body("2027. 1. 1. 가\n\n".repeat(20_000))
  body("[".repeat(50_000) + "\n\n[a]: https://a.kr")
  assert.ok(performance.now() - t < budget(5_000), `${performance.now() - t}ms`)
})
