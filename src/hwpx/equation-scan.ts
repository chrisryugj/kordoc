/**
 * 수식 변환 뒤 단계(over·root…of·행렬·막대·묶음 괄호)를 한 번 훑기로. equation.ts 의 종전 단계는 자리마다 처음부터 indexOf 로 찾고,
 * 괄호 짝을 다시 세고(앞으로 findBrackets·뒤로 findEnclosingBrackets), 글 전체를 다시 이어 붙여 자리 수 × 글 길이였다
 * ("cases{a#b}" 반복 13만 자 4.8초, 26만 자 19초).
 *
 * 여기서는 입력을 왼쪽부터 한 번 읽으며 결과를 쌓는다. 종전처럼 가장 왼쪽 자리부터 바꾸고, 바꾼 자리의 인자는 이어서 읽으므로
 * 안쪽 자리도 종전과 같은 차례·같은 문맥(감싼 묶음 = 열린 괄호 더미의 맨 위)에서 바뀐다. 지운 자리는 건너뛸 표로 적는다.
 * 중괄호 짝이 맞지 않는 입력, 지우는 글에 닫는 괄호·따옴표가 끼어 괄호 짝·가림이 바뀌는 입력은 null 을 돌려
 * 부르는 쪽이 종전 단계로 처리한다(결과가 종전과 같아야 하므로).
 */

const SPACE = /\s/

/** 중괄호 짝(앞으로 세는 findBrackets 와 같은 짝). 짝이 하나라도 없으면 null */
function braceMatches(s: string): Int32Array | null {
  const match = new Int32Array(s.length).fill(-1)
  const open: number[] = []
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 123) open.push(i)
    else if (c === 125) {
      if (!open.length) return null
      match[open.pop()!] = i
    }
  }
  return open.length ? null : match
}

/** 다음 { 자리(키 뒤 첫 {, findBrackets 와 같다). 사이에 } 가 있으면 -2(괄호 짝이 바뀐다), 없으면 -1 */
function nextOpen(s: string, from: number, bad?: (c: string) => boolean): number {
  for (let i = from; i < s.length; i++) {
    const c = s[i]
    if (c === "{") return i
    if (c === "}" || bad?.(c)) return -2
  }
  return -1
}

/** 열린 묶음: 입력 자리, 결과 조각 번호(그 { 자리), 그 뒤에 빈칸 아닌 글이 나왔는가 */
interface Open { at: number; out: number; solid: boolean }

/**
 * 막대(`HULKBAR {x}` → `\overline{x}`). 바깥 묶음이 막대와 인자만 담고 분수·첨자·근호 인자 자리가 아니면 그 묶음째 바꾼다
 * (equation.ts replaceBar 와 같은 판정)
 */
export function replaceBarScan(s: string, key: string, cmd: string): string | null {
  const match = braceMatches(s)
  if (!match) return null
  const out: string[] = [] // 입력 글자는 한 자씩, 넣는 명령은 한 조각(빈칸 없음)
  const stack: Open[] = []
  const skip = new Map<number, number>()
  const solid = () => { if (stack.length) stack[stack.length - 1].solid = true }
  /** out[0, end) 끝 빈칸을 뺀 글이 \frac·\sqrt·} ] ^ _ 로 끝나는가 (종전 정규식 /(?:\\frac|\\sqrt|[}\]^_])\s*$/) */
  const argSlot = (end: number): boolean => {
    let k = end - 1
    while (k >= 0 && out[k].length === 1 && SPACE.test(out[k])) k--
    let tail = ""
    for (; k >= 0 && tail.length < 5; k--) tail = out[k] + tail
    return /(?:\\frac|\\sqrt|[}\]^_])$/.test(tail)
  }
  let stopped = false
  for (let pos = 0; pos < s.length;) {
    const to = skip.get(pos)
    if (to !== undefined) { pos = to; continue }
    if (!stopped && s.startsWith(key, pos)) {
      const e = nextOpen(s, pos + key.length)
      if (e === -2) return null
      if (e === -1) { stopped = true; continue } // 인자 묶음이 없다: 종전처럼 여기서부터 그대로
      const eEnd = match[e] + 1
      const top = stack[stack.length - 1]
      if (top && !top.solid) {
        let close = eEnd
        while (close < s.length && SPACE.test(s[close])) close++
        if (s[close] === "}" && !argSlot(top.out)) {
          out.length = top.out // 바깥 { 와 그 뒤 빈칸을 걷고, 닫는 } 까지 건너뛴다
          stack.pop()
          skip.set(eEnd, close + 1)
        }
      }
      solid()
      out.push(cmd)
      pos = e
      continue
    }
    const c = s[pos]
    if (c === "{") { solid(); stack.push({ at: pos, out: out.length, solid: false }); out.push(c) }
    else if (c === "}") { out.push(c); stack.pop() }
    else { if (!SPACE.test(c)) solid(); out.push(c) }
    pos++
  }
  return out.join("")
}

/** 행렬류(`HULKCASE {a # b}` → `\begin{cases}a \\ b\end{cases}`). outer 면 감싼 묶음 전체를 바꾼다(equation.ts replaceMatrix 와 같다) */
export function replaceMatrixScan(s: string, key: string, begin: string, end: string, outer: boolean): string | null {
  if (s.includes("&amp;")) return null
  const match = braceMatches(s)
  if (!match) return null
  const out: string[] = []
  const stack: Open[] = []
  const closeAt = new Map<number, number>() // 인자 } 자리 → 끝 표지를 낸 뒤 이어 읽을 자리
  const inside: number[] = [] // 읽는 중인 인자들의 } 자리(안쪽이 맨 위). 안에서는 # 가 줄 바꿈
  let stopped = false
  for (let pos = 0; pos < s.length;) {
    const to = closeAt.get(pos)
    if (to !== undefined) {
      out.push(end)
      while (inside.length && inside[inside.length - 1] < to) inside.pop()
      pos = to
      continue
    }
    if (!stopped && s.startsWith(key, pos)) {
      const e = nextOpen(s, pos + key.length)
      if (e === -2) return null
      if (e === -1) { stopped = true; continue }
      const top = outer ? stack[stack.length - 1] : undefined
      let next = match[e] + 1
      if (top) {
        out.length = top.out
        stack.pop()
        next = match[top.at] + 1
      }
      out.push(begin)
      closeAt.set(match[e], next)
      inside.push(match[e])
      pos = e + 1
      continue
    }
    const c = s[pos]
    if (c === "{") { stack.push({ at: pos, out: out.length, solid: false }); out.push(c) }
    else if (c === "}") { out.push(c); stack.pop() }
    else out.push(c === "#" && inside.length ? " \\\\ " : c)
    pos++
  }
  return out.join("")
}

/** 묶음 괄호(`HULKOVERBRACE {a} {b}` → `\overbrace{a}^{b}`) */
export function replaceBraceScan(s: string, key: string, cmd: string): string | null {
  const match = braceMatches(s)
  if (!match) return null
  const out: string[] = []
  const caret = new Map<number, number>() // 첫 인자 끝 → ^ 를 낸 뒤 이어 읽을 둘째 인자 {
  let stopped = false
  for (let pos = 0; pos < s.length;) {
    const to = caret.get(pos)
    if (to !== undefined) { caret.delete(pos); out.push("^"); pos = to; continue }
    if (!stopped && s.startsWith(key, pos)) {
      const e1 = nextOpen(s, pos + key.length)
      const e2 = e1 >= 0 ? nextOpen(s, match[e1] + 1) : e1
      if (e1 === -2 || e2 === -2) return null
      if (e2 === -1) { stopped = true; continue }
      out.push(cmd)
      caret.set(match[e1] + 1, e2)
      pos = e1
      continue
    }
    out.push(s[pos])
    pos++
  }
  return out.join("")
}

/**
 * `{1} over {2}` → `\frac{1}{2}` (equation.ts replaceFrac 와 같다). 결과를 앞뒤 고리(연결 목록)로 쌓아 분자 앞에 \frac 을 끼워도 뒤를
 * 밀지 않고, 닫는 } 는 붙일 때 짝 { 를 적어 두어 거꾸로 세지 않는다(종전 배열 splice·역방향 짝 찾기는 겹친 묶음마다 묶음 길이라
 * "{ { x } over y } over y" 겹 1만 2천 단 0.9초). 맨 분자 안 괄호 짝이 분자 밖과 이어지면 null
 */
export function replaceFracScan(s: string, masked: string): string | null {
  const val: string[] = [""], prev: number[] = [-1], next: number[] = [-1], pair: number[] = [-1] // 0 은 머리
  const opens: number[] = []
  let tail = 0
  const link = (id: number, before: number) => { // before 앞에 끼운다(before -1 이면 꼬리에)
    const p = before < 0 ? tail : prev[before]
    prev[id] = p; next[id] = before; next[p] = id
    if (before < 0) tail = id
    else prev[before] = id
  }
  const node = (v: string, before = -1): number => {
    const id = val.length
    val.push(v); prev.push(-1); next.push(-1); pair.push(-1)
    link(id, before)
    return id
  }
  const push = (v: string) => {
    const id = node(v)
    if (v === "{") opens.push(id)
    else if (v === "}" && opens.length) pair[id] = opens.pop()!
  }
  let pos = 0
  for (let cursor = masked.indexOf("over"); cursor !== -1; cursor = masked.indexOf("over", cursor + 1)) {
    const okL = cursor === 0 || SPACE.test(masked[cursor - 1])
    const okR = cursor + 4 === masked.length || SPACE.test(masked[cursor + 4])
    if (!okL || !okR) continue
    for (; pos < cursor; pos++) push(s[pos])
    let end = tail
    while (end !== 0 && SPACE.test(val[end])) end = prev[end]
    if (end !== 0 && val[end] === "}") {
      if (pair[end] < 0) break // 짝 { 가 없다: 종전처럼 여기서 멈춘다
      next[end] = -1; tail = end // over 앞 빈칸을 뗀다
      node("\\frac", pair[end])
    } else {
      if (end === 0) break // 빈 분자
      let first = end, depth = 0
      for (let k = end; k !== 0 && !SPACE.test(val[k]); k = prev[k]) {
        if (val[k] === "}") depth++
        else if (val[k] === "{" && --depth < 0) return null
        first = k
      }
      if (depth) return null
      next[end] = -1; tail = end
      node("\\frac", first)
      const open = node("{", first)
      pair[node("}")] = open
    }
    pos = cursor + 4
  }
  let out = ""
  for (let k = next[0]; k > 0; k = next[k]) out += val[k]
  return out + s.slice(pos)
}

/**
 * `root {a} of {b}` → `\sqrt[a]{b}`, of 없는 root 는 `\sqrt{a}` (equation.ts replaceRootOf 와 같다). 예약어는 공백 경계의 낱말이고
 * 따옴표 글·\text{…} 안은 가린다(mask). 종전은 root 마다 글 전체를 다시 가렸다. 가림은 입력에서 한 번만 한다. 바꾸며 지우는 글에
 * 따옴표가 끼면 가림이 달라지므로 null
 */
export function replaceRootScan(s: string, masked: string): string | null {
  const match = braceMatches(s)
  if (!match) return null
  const n = s.length
  const free = (i: number) => masked[i] === s[i] // 가리지 않은 글자
  const spaceAt = (i: number) => SPACE.test(masked[i]) // 가린 글자는 빈칸이 아니다
  const out: string[] = []
  const swap = new Map<number, string>() // 그 자리 { · } 대신 낼 글
  const skip = new Map<number, number>()
  const quoteOrClose = (c: string) => c === "\""
  let lastSpace = true // 결과 마지막 글자가 가리지 않은 빈칸(또는 시작)
  let stopped = false
  for (let pos = 0; pos < n;) {
    const to = skip.get(pos)
    if (to !== undefined) { pos = to; continue }
    if (!stopped && lastSpace && s.startsWith("root", pos) && free(pos) && (pos + 4 === n || spaceAt(pos + 4))) {
      const e1 = nextOpen(s, pos + 4, quoteOrClose)
      if (e1 === -2) return null
      if (e1 === -1) { stopped = true; continue }
      const e1End = match[e1] + 1
      // of 는 첫 인자 바로 뒤(빈칸만 사이)의 낱말일 때만
      let j = e1End
      while (j < n && SPACE.test(s[j])) j++
      const of = j > e1End && spaceAt(j - 1) && s.startsWith("of", j) && free(j) && (j + 2 === n || spaceAt(j + 2))
      out.push("\\sqrt")
      lastSpace = false
      if (!of) { pos = e1; continue }
      const e2 = nextOpen(s, j + 2, quoteOrClose)
      if (e2 === -2) return null
      if (e2 === -1) { out.length--; stopped = true; continue } // 둘째 인자가 없으면 종전처럼 이 root 부터 그대로
      const e2End = match[e2] + 1
      if (e2End < n && /["{}]/.test(s[e2End])) return null // 둘째 인자 뒤 한 글자를 지운다(종전 그대로). 괄호·따옴표면 짝이 바뀐다
      swap.set(e1, "[")
      swap.set(e1End - 1, "]")
      skip.set(e1End, e2)
      if (e2End < n) skip.set(e2End, e2End + 1)
      pos = e1
      continue
    }
    const c = s[pos]
    out.push(swap.get(pos) ?? c)
    lastSpace = !swap.has(pos) && spaceAt(pos)
    pos++
  }
  return out.join("")
}
