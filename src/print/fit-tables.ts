/**
 * 종이보다 넓은 표를 종이 폭에 맞춘다. htmlToPdf 가 인쇄 직전 페이지 안에서 돌리는 스크립트다(문서에서 온 글의 JS 는 꺼져 있다).
 *
 * 브라우저는 종이를 넘는 내용이 하나라도 있으면 문서 전체를 줄여 찍고, 그래도 넘는 오른쪽은 잘라 낸다. 넘치는 표에만 차례로:
 * 1. 띄어 쓰지 않은 긴 글(주소·파일 경로)이 든 칸은 아무 데서나 줄을 바꾼다
 * 2. 글자를 최대 60%까지 줄인다
 * 3. 그래도 넘치면 모든 칸에서 줄을 바꾼다
 * 넘치지 않는 표는 건드리지 않는다. 자리 재기와 고치기를 묶어 표가 많아도 다시 짜는 횟수는 정해져 있다.
 */
export const FIT_TABLES_SCRIPT = `(() => {
  const probe = document.createElement("div")
  document.body.append(probe)
  const px = css => { probe.style.width = "0"; probe.style.width = css; return parseFloat(getComputedStyle(probe).width) || 0 }
  let size = "A4", left = "0", right = "0"
  for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSPageRule) || rule.selectorText) continue
    size = rule.style.getPropertyValue("size") || size
    left = rule.style.marginLeft || left
    right = rule.style.marginRight || right
  }
  const paper = { a3: ["297mm", "420mm"], a4: ["210mm", "297mm"], a5: ["148mm", "210mm"], letter: ["8.5in", "11in"], legal: ["8.5in", "14in"] }
  const words = size.toLowerCase().split(/\\s+/), lengths = words.filter(w => /^[\\d.]/.test(w))
  const sides = (lengths.length ? [lengths[0], lengths[1] ?? lengths[0]] : paper[words.find(w => w in paper)] ?? paper.a4).map(px)
  const width = words.includes("landscape") ? Math.max(...sides) : words.includes("portrait") ? Math.min(...sides) : sides[0]
  const root = document.documentElement, was = root.style.width
  root.style.width = width - px(left) - px(right) + "px"
  probe.remove()

  // 바깥 표만 본다: 칸 안 표가 넓으면 바깥 표도 넓어진다
  let wide = [...document.querySelectorAll("table")].filter(t => !t.parentElement.closest("table"))
  const over = () => {
    wide = wide.filter(t => t.getBoundingClientRect().right > t.parentElement.getBoundingClientRect().right + 1)
    return wide.length > 0
  }
  const cells = t => t.querySelectorAll("th,td")
  if (over()) {
    for (const t of wide) for (const c of cells(t)) if (/[!-~]{25}/.test(c.textContent)) c.style.overflowWrap = "anywhere"
    if (over()) {
      for (const t of wide) for (const c of cells(t)) c.style.paddingLeft = c.style.paddingRight = "2px"
      // 칸 여백과 테두리(칸마다 5px, 마지막 1px)는 글자를 줄여도 그대로다
      const ratios = wide.map(t => {
        const fixed = 5 * Math.max(...[...t.rows].map(r => [...r.cells].reduce((n, c) => n + c.colSpan, 0))) + 1
        return Math.min(1, Math.max(0.6, (t.parentElement.getBoundingClientRect().width - fixed) / (t.getBoundingClientRect().width - fixed) * 0.98))
      })
      wide.forEach((t, i) => { t.style.fontSize = "calc(1em * " + ratios[i] + ")" })
      if (over()) for (const t of wide) for (const c of cells(t)) c.style.overflowWrap = "anywhere"
    }
  }
  root.style.width = was
})()`
