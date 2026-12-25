; 줄 가르기·표지의 불변조건 (line-split.ts·row-marks.ts 와 그 바탕 ink.ts·checkbox-frames.ts)
; 읽는 법: 블록마다 전제가 서는지(sat) 보고, 결론을 뒤집으면 모순인지(unsat) 본다. 나머지는 tests/ocr-inv-lines.test.ts

; ─── 휘도와 문턱 ───

; @id lines-01
; @say 휘도는 0~255 정수이고 흰색은 255, 검정은 0 이다
; @src src/ocr/ink.ts | (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8
; @src src/ocr/row-marks.ts | (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8
(push)
(declare-const r Int) (declare-const g Int) (declare-const b Int)
(define-fun luma () Int (div (+ (* 77 r) (* 150 g) (* 29 b)) 256))
(assert (and (<= 0 r 255) (<= 0 g 255) (<= 0 b 255)))
(check-sat) ; sat
(assert (not (and (<= 0 luma 255) (=> (= r g b 255) (= luma 255)) (=> (= r g b 0) (= luma 0)))))
(check-sat) ; unsat
(pop)

; @id lines-04
; @say 화소 2^31 개까지 휘도 합은 255×화소 수 이하라 2^53 안의 정확한 정수다 (휘도 v 까지의 합 s, 화소 수 c 로 귀납)
; @src src/ocr/ink.ts | for (let v = 0; v < 256; v++) sumAll += v * hist[v]
(push)
(declare-const s Int) (declare-const c Int) (declare-const v Int) (declare-const n Int) (declare-const total Int)
(assert (and (<= 0 s (* 255 c)) (<= 0 v 255) (>= n 0) (<= 0 c total) (<= total 2147483648)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ s (* v n)) (* 255 (+ c n))) (< (* 255 total) 9007199254740992))))
(check-sat) ; unsat
(pop)

; @id lines-05
; @say 두 색 이상이면 가장 어두운 색이 문턱 후보가 되고, 후보의 점수는 0 이상이라 첫 후보가 처음 값 -1 을 이긴다
; @src src/ocr/ink.ts | let wB = 0, sumB = 0, best = -1
; @src src/ocr/ink.ts | if (wB === 0 || wF === 0) continue
; @src src/ocr/ink.ts | const between = wB * wF * (mB - mF) * (mB - mF)
; @src src/ocr/ink.ts | if (between > best) { best = between
; @fp 음이 아닌 double 끼리의 곱은 반올림해도 음이 아니다
(push)
(declare-const darkest Int) (declare-const others Int) (declare-const wB Real) (declare-const wF Real) (declare-const d Real)
(define-fun total () Int (+ darkest others))
(assert (and (>= darkest 1) (>= others 1) (> wB 0) (> wF 0)))
(check-sat) ; sat
(assert (not (and (not (= darkest 0)) (not (= (- total darkest) 0)) (> (* wB wF d d) (- 1)))))
(check-sat) ; unsat
(pop)

; @id lines-06
; @say 두 색 이상이면 대비는 1 이상이다: 어두운 쪽 평균은 문턱 t 이하, 밝은 쪽 평균은 t+1 이상이다
; @src src/ocr/ink.ts | const mB = sumB / wB, mF = (sumAll - sumB) / wF
; @src src/ocr/ink.ts | contrast: mF - mB
; @fp 합은 정확한 정수이고 나눗셈 반올림은 차례를 지켜 정수 t·t+1 을 넘지 않는다
(push)
(declare-const t Real) (declare-const wB Real) (declare-const wF Real) (declare-const mB Real) (declare-const mF Real)
(assert (and (<= 0 t 254) (>= wB 1) (>= wF 1) (<= (* mB wB) (* t wB)) (>= (* mF wF) (* (+ t 1) wF))))
(check-sat) ; sat
(assert (not (>= (- mF mB) 1)))
(check-sat) ; unsat
(pop)

; @id lines-07
; @say 두 색 이상이면 잉크 비율은 0 초과 0.5 이하다
; @src src/ocr/ink.ts | inkRatio: Math.min(wB, wF) / total
(push)
(declare-const wB Real) (declare-const wF Real)
(define-fun low () Real (ite (< wB wF) wB wF))
(assert (and (>= wB 1) (>= wF 1)))
(check-sat) ; sat
(assert (not (and (> (/ low (+ wB wF)) 0) (<= (/ low (+ wB wF)) 0.5))))
(check-sat) ; unsat
(pop)

; ─── 연결 성분: 행 토막을 잇는 고리 ───

; @id lines-83
; @say 토막의 first 는 늘 자기보다 앞이거나 자신이라, 뿌리를 찾는 고리는 돌 때마다 앞으로 가다 멈춘다
; @src src/ocr/ink.ts | while (first[i] !== i) i = first[i] = first[first[i]]
; @src src/ocr/ink.ts | first[Math.max(a, b)] = Math.min(a, b)
(push)
(declare-const i Int) (declare-const parent Int) (declare-const grand Int) (declare-const a Int) (declare-const b Int)
(assert (and (<= 0 parent i) (<= 0 grand parent) (not (= parent i)) (>= a 0) (>= b 0)))
(check-sat) ; sat
(assert (not (and (<= 0 grand) (< grand i) (<= 0 (ite (< a b) a b) (ite (< a b) b a)))))
(check-sat) ; unsat
(pop)

; @id lines-84
; @say 닿을 수 없는 윗행 토막을 넘기는 고리는 이 행 첫 토막(끝 p 가 시작보다 뒤)에서는 반드시 멈춘다
; @src src/ocr/ink.ts | while (to[above] < start - w) above++
; @src src/ocr/ink.ts | to.push(p)
(push)
(declare-const w Int) (declare-const y Int) (declare-const firstStart Int) (declare-const firstEnd Int) (declare-const start Int) (declare-const row Int)
(assert (and (>= w 1) (= row (* y w)) (<= row firstStart) (< firstStart firstEnd) (<= firstStart start) (< start (+ row w))))
(check-sat) ; sat
(assert (not (>= firstEnd (- start w))))
(check-sat) ; unsat
(pop)

; ─── 고리와 구간의 바탕 ───

; @id lines-86
; @say seek 는 목표 쪽으로 한 칸씩 가므로 정수이고 목표를 지나 있지 않으면 끝난다
; @src src/ocr/line-split.ts | while (from !== to && !f(from)) from += d
(push)
(declare-const from Int) (declare-const to Int) (declare-const d Int)
(assert (and (or (= d 1) (= d (- 1))) (>= (* d (- to from)) 0) (not (= from to))))
(check-sat) ; sat
(define-fun left () Int (* d (- to from)))
(define-fun next () Int (* d (- to (+ from d))))
(assert (not (and (>= next 0) (= next (- left 1)))))
(check-sat) ; unsat
(pop)

; @id lines-86.calls
; @say 뒤로 가는 seek 와 0 이 아닌 데서 여는 seek 는 모두 목표를 지나지 않은 자리에서 연다
; @src src/ocr/line-split.ts | seek(Math.max(first, Math.floor(h * 0.3)), first,
; @src src/ocr/row-marks.ts | seek(wall, x0, x => filled(x - 1) < 0.5, -1)
; @src src/ocr/row-marks.ts | seek(g.y - 1, -1, blank, -1)
; @src src/ocr/row-marks.ts | seek(end, Math.max(end, height), blank)
; @src src/ocr/row-merge.ts | end = all.x + all.w - u.x
; @src src/ocr/row-merge.ts | seek(all.x - u.x, end,
(push)
(declare-const first Int) (declare-const third Int) (declare-const wall Int) (declare-const x0 Int) (declare-const gy Int) (declare-const end Int) (declare-const height Int) (declare-const at Int) (declare-const w Int)
(define-fun max2 ((a Int) (b Int)) Int (ite (> a b) a b))
(assert (and (<= x0 wall) (>= gy 0) (>= w 1)))
(check-sat) ; sat
(assert (not (and (>= (max2 first third) first) (>= wall x0) (>= (- gy 1) (- 1)) (<= end (max2 end height)) (<= at (+ at w)))))
(check-sat) ; unsat
(pop)

; @id lines-72
; @say spans 는 자리마다 한 번만 물어 끝나고, 구간은 비지 않으며 뒤 구간은 앞 구간 끝보다 뒤에서 연다 (asked = 지금까지 물은 수)
; @src src/ocr/line-split.ts | while (i < n && on(i)) i++
; @src src/ocr/line-split.ts | if (i > from) out.push([from, i])
(push)
(declare-const n Int) (declare-const from Int) (declare-const i Int) (declare-const asked Int) (declare-const before Int)
(assert (and (= asked from) (<= 0 from) (< from n) (<= from i n) (< before from)))
(check-sat) ; sat
(define-fun now () Int (+ asked (- i from) (ite (< i n) 1 0)))
(assert (not (and (<= now n) (=> (< i n) (= now (+ i 1))) (> (+ i 1) from) (=> (> i from) (and (< before from) (< i (+ i 1)))))))
(check-sat) ; unsat
(pop)

; @id lines-25
; @say chain 의 무리는 왼쪽부터 서고, 앞 무리 끝과 뒤 무리 시작은 gap 이상 떨어진다 (gap 0 이면 겹치지 않는다)
; @src src/ocr/line-split.ts | [...parts].sort((a, b) => a.x0 - b.x0)
; @src src/ocr/line-split.ts | if (last && x0 - last.x1 < gap) { last.x1 = Math.max(last.x1, x1)
; @src src/ocr/line-split.ts | else out.push({ x0, x1, y0, y1 })
(push)
(declare-const gap Real) (declare-const before Real) (declare-const l0 Real) (declare-const l1 Real) (declare-const x0 Real) (declare-const x1 Real)
(assert (and (>= gap 0) (<= (+ before gap) l0) (< l0 l1) (<= l0 x0) (< x0 x1)))
(check-sat) ; sat
(define-fun joined () Bool (< (- x0 l1) gap))
(define-fun end () Real (ite joined (ite (> l1 x1) l1 x1) l1))
(assert (not (and (< l0 end) (<= (+ before gap) l0) (=> joined (>= end x1)) (=> (not joined) (<= (+ end gap) x0)))))
(check-sat) ; unsat
(pop)

; ─── 행 띠 ───

; @id lines-15
; @say 이웃한 두 띠를 합쳐도 띠는 비지 않고 차례로 서며 겹치지 않는다 (처음 띠들은 spans 라 떨어져 있다, lines-72)
; @src src/ocr/line-split.ts | bands.splice(i, 2, [bands[i][0], bands[i + 1][1]])
(push)
(declare-const before Int) (declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int) (declare-const after Int)
(assert (and (< before a0) (< a0 a1) (< a1 b0) (< b0 b1) (< b1 after)))
(check-sat) ; sat
(assert (not (and (< before a0) (< a0 b1) (< b1 after))))
(check-sat) ; unsat
(pop)

; @id lines-17
; @say 얇은 띠를 이웃에 넣을 때 합칠 자리 k 와 k+1 은 늘 있는 띠이고, 한 번에 띠가 하나 준다
; @src src/ocr/line-split.ts | while (bands.length > 1) {
; @src src/ocr/line-split.ts | join(i > 0 && (i === bands.length - 1 || gap(i - 1) <= gap(i)) ? i - 1 : i)
(push)
(declare-const n Int) (declare-const i Int) (declare-const nearer Bool)
(define-fun k () Int (ite (and (> i 0) (or (= i (- n 1)) nearer)) (- i 1) i))
(assert (and (> n 1) (<= 0 i) (< i n)))
(check-sat) ; sat
(assert (not (and (<= 0 k) (< (+ k 1) n) (= (+ (- n 2) 1) (- n 1)))))
(check-sat) ; unsat
(pop)

; @id lines-18
; @say 가까운 띠를 합치는 고리는 돌 때마다 남은 수(띠 수 - i)가 하나씩 줄어 끝난다
; @src src/ocr/line-split.ts | for (let i = 0; i + 1 < bands.length;) {
; @src src/ocr/line-split.ts | join(i) else i++
(push)
(declare-const n Int) (declare-const i Int) (declare-const near Bool)
(assert (and (>= i 0) (< (+ i 1) n)))
(check-sat) ; sat
(define-fun rest () Int (ite near (- (- n 1) i) (- n (+ i 1))))
(assert (not (and (>= rest 1) (= rest (- (- n i) 1)))))
(check-sat) ; unsat
(pop)

; @id lines-21
; @say 받아들인 경계는 1 이상 h-2 이하로 늘어나기만 해, k 개 띠가 0 에서 h 까지 빈틈없이 덮고 모두 비지 않는다 (맨 끝 행은 이웃 행이 없어 NaN 으로 떨어진다)
; @src src/ocr/line-split.ts | (rows[y - 1] + rows[y] + rows[y + 1]) / 3
; @src src/ocr/line-split.ts | if (!(mean(y) <= deepest) || y <= edges[j - 1]) return null
; @src src/ocr/line-split.ts | edges.map((y0, i) => toBand(m, [y0, edges[i + 1] ?? h]))
(push)
(declare-const h Int) (declare-const y Int) (declare-const before Int) (declare-const next Int) (declare-const last Bool)
(define-fun known ((r Int)) Bool (and (<= 0 r) (< r h)))
(define-fun taken ((r Int) (prev Int)) Bool (and (known (- r 1)) (known r) (known (+ r 1)) (> r prev)))
(assert (and (>= before 0) (taken y before) (or last (taken next y))))
(check-sat) ; sat
(assert (not (and (<= 1 y (- h 2)) (< before y) (< y (ite last h next)))))
(check-sat) ; unsat
(pop)

; @id lines-23
; @say 골짜기로 가를 줄 수 k 는 1~4 의 정수이고 1 이면 가르지 않는다 (줄 높이 u 는 읽힌 줄 높이라 0 보다 크다)
; @src src/ocr/page-read.ts | b.h < lineH * MULTI_LINE_RATIO
; @src src/ocr/engine-params.ts | export const MULTI_LINE_RATIO = 1.8
; @src src/ocr/page-read.ts | n = Math.min(4, Math.round(b.h / lineH))
; @src src/ocr/stacked-cell-lines.ts | if (h <= lineH * 1.5) return [band]
; @src src/ocr/stacked-cell-lines.ts | Math.min(4, Math.round(h / lineH))
; @src src/ocr/line-split.ts | if (k < 2) return null
; @fp 몫이 1.5 를 넘으면 double 로도 1.5 이상이라 round 는 2 이상이다
(push)
(declare-const h Real) (declare-const u Real) (declare-const q Real)
(assert (and (> u 0) (= h (* q u)) (> h (* 1.5 u))))
(check-sat) ; sat
(define-fun k () Int (let ((r (to_int (+ q 0.5)))) (ite (< r 4) r 4)))
(assert (not (and (<= 2 k 4) (<= 1 (- k 1) 3))))
(check-sat) ; unsat
(pop)

; @id lines-24
; @say 잉크 행이 없어 중앙값이 NaN 이거나 맨 끝 행이라 평균이 NaN 이면 견줌이 거짓이라 가르지 않는다
; @src src/ocr/line-split.ts | if (!(mean(y) <= deepest)
(push)
(declare-const mean (_ FloatingPoint 11 53)) (declare-const deepest (_ FloatingPoint 11 53))
(assert (or (fp.isNaN mean) (fp.isNaN deepest)))
(check-sat) ; sat
(assert (not (not (fp.leq mean deepest))))
(check-sat) ; unsat
(pop)

; ─── 리더 점 ───

; @id lines-26
; @say 리더 구간은 비지 않고 오른쪽으로만 나아가 서로 겹치지 않는다 (덩어리 i·j-1 과 다음 구간의 첫 덩어리 m)
; @src src/ocr/line-split.ts | i = Math.max(j, i + 1)
; @src src/ocr/line-split.ts | const x0 = blobs[i].x0, x1 = blobs[j - 1].x1
(push)
(declare-const i Int) (declare-const j Int) (declare-const m Int)
(declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int) (declare-const c0 Int)
(assert (and (< i j) (>= m (ite (> j (+ i 1)) j (+ i 1))) (< a0 a1) (< b0 b1)))
(assert (ite (= i (- j 1)) (and (= a0 b0) (= a1 b1)) (<= a1 b0)))
(assert (=> (< (- j 1) m) (<= b1 c0)))
(check-sat) ; sat
(assert (not (and (< a0 b1) (<= b1 c0))))
(check-sat) ; unsat
(pop)

; @id lines-27
; @say 바깥 고리의 i 는 돌 때마다 1 이상 늘고, 안쪽 자리 j 는 덩어리 수를 넘지 않는다
; @src src/ocr/line-split.ts | i = Math.max(j, i + 1)
; @src src/ocr/line-split.ts | j = seek(i, blobs.length,
(push)
(declare-const n Int) (declare-const i Int) (declare-const j Int)
(assert (and (<= 0 i) (< i n) (<= i j n)))
(check-sat) ; sat
(define-fun next () Int (ite (> j (+ i 1)) j (+ i 1)))
(assert (not (and (> next i) (<= next n))))
(check-sat) ; unsat
(pop)

; @id lines-28
; @say 상자 왼끝에 닿은 덩어리 앞에도, 오른끝에 닿은 덩어리 뒤에도 덩어리가 없다: 통계에서 빠지는 점은 맨 앞과 맨 뒤뿐이다
; @src src/ocr/line-split.ts | .filter(b => b.x0 > 0 && b.x1 < w)
(push)
(declare-const w Int) (declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int)
(assert (and (<= 0 a0) (< a0 a1) (<= a1 b0) (< b0 b1) (<= b1 w)))
(check-sat) ; sat
(assert (not (and (> b0 0) (< a1 w))))
(check-sat) ; unsat
(pop)

; @id lines-29
; @say 리더 통계는 빈 배열을 받지 않고(점 크기 둘 이상, 간격 하나 이상), 양 끝을 빼도 값이 셋 이상 남는다
; @src src/ocr/engine-params.ts | export const LEADER_MIN_DOTS = 4
; @src src/ocr/line-split.ts | if (j - i < minDots) continue
; @src src/ocr/line-split.ts | const k = +(v.length >= 5); return v[v.length - 1 - k] / Math.max(1, v[k]) <= max
(push)
(declare-const run Int) (declare-const cut Int) (declare-const n Int)
(assert (and (>= run 4) (<= 0 cut 2) (or (= n (- run cut)) (= n (- run cut 1)))))
(check-sat) ; sat
(define-fun k () Int (ite (>= n 5) 1 0))
(assert (not (and (>= n 1) (<= 0 k (- n 1 k)) (=> (= k 1) (>= (- n 2) 3)))))
(check-sat) ; unsat
(pop)

; ─── 잉크 외곽 ───

; @id lines-30
; @say 점선을 건너뛴 시작 행은 h 를 넘지 않아 잉크 행 찾기가 끝나고, 위아래 끝은 0~h 안이다 (위 a, 아래에서 b 행)
; @src src/ocr/line-split.ts | const first = seek(0, h, k => inked(at(k)) && !dotted(at(k)))
; @src src/ocr/line-split.ts | seek(Math.max(first, Math.floor(h * 0.3)), first,
; @src src/ocr/line-split.ts | return seek(line > first ? line + 1 : 0, h, k => inked(at(k)))
; @src src/ocr/line-split.ts | [trim(k => k), n - trim(k => n - 1 - k)]
(push)
(declare-const h Int) (declare-const first Int) (declare-const line Int) (declare-const a Int) (declare-const b Int)
(define-fun third () Int (to_int (* 0.3 (to_real h))))
(define-fun start () Int (ite (> line first) (+ line 1) 0))
(assert (and (>= h 1) (<= 0 first h) (<= first line (ite (> first third) first third)) (<= 0 a h) (<= 0 b h)))
(check-sat) ; sat
(assert (not (and (<= 0 start h) (<= 0 (- h b) h))))
(check-sat) ; unsat
(pop)

; @id lines-32
; @say 잉크 열 다음에서 본문을 찾는 자리는 w 를 넘지 않아 끝나고, 상자 밖 열은 잉크로 세지 않아 고른 열은 늘 상자 안이다
; @src src/ocr/line-split.ts | (x < 0 || x >= w || rule(x) ? -1 :
; @src src/ocr/line-split.ts | from = edge + (ink(edge + 1) > 0 ? 2 : 1), body = seek(from, w, ink)
; @src src/ocr/line-split.ts | return speck && body - from >= 3 && ink(body) > 0 ? body : edge
(push)
(declare-const w Int) (declare-const edge Int) (declare-const wide Bool) (declare-const body Int) (declare-const inkAtBody Bool)
(define-fun from () Int (+ edge (ite wide 2 1)))
(assert (and (<= 0 edge) (< edge w) (=> wide (< (+ edge 1) w)) (<= from body) (=> inkAtBody (< body w))))
(check-sat) ; sat
(define-fun chosen () Int (ite (and (>= (- body from) 3) inkAtBody) body edge))
(assert (not (and (<= from w) (<= 0 chosen) (< chosen w))))
(check-sat) ; unsat
(pop)

; @id lines-33
; @say 한쪽 끝만 다듬으면 두 끝은 엇갈리지 않는다: 다듬은 끝도 글 잉크가 있는 열이라 첫 잉크 열보다 앞설 수 없다
; @src src/ocr/line-split.ts | edge = seek(0, w, k => ink(k) > 0)
; @src src/ocr/line-split.ts | return speck && body - from >= 3 && ink(body) > 0 ? body : edge
(push)
(declare-const firstInk Int) (declare-const lastInk Int) (declare-const other Int)
(assert (and (<= 0 firstInk) (<= firstInk lastInk) (<= firstInk other lastInk)))
(check-sat) ; sat
(assert (not (and (< firstInk (+ other 1)) (< other (+ lastInk 1)))))
(check-sat) ; unsat
(pop)

; @id lines-31
; @say 잉크 외곽은 늘 상자 안의 비지 않은 상자다: 두 끝이 엇갈리거나 만나면 상자 전체를 낸다
; @src src/ocr/line-split.ts | const whole = { x0: 0, y0: 0, x1: w, y1: h } if (y0 >= y1) return whole
; @src src/ocr/line-split.ts | return x0 < x1 ? { x0, y0, x1, y1 } : whole
(push)
(declare-const w Int) (declare-const h Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const y0 Int) (declare-const y1 Int)
(assert (and (>= w 1) (>= h 1) (<= 0 x0 w) (<= 0 x1 w) (<= 0 y0 h) (<= 0 y1 h)))
(check-sat) ; sat
(define-fun kept () Bool (and (< y0 y1) (< x0 x1)))
(define-fun l () Int (ite kept x0 0)) (define-fun r () Int (ite kept x1 w))
(define-fun t () Int (ite kept y0 0)) (define-fun b () Int (ite kept y1 h))
(assert (not (and (<= 0 l) (< l r) (<= r w) (<= 0 t) (< t b) (<= b h))))
(check-sat) ; unsat
(pop)

; @id lines-36
; @say 점선 행에는 잉크가 6 화소 이상 있고 왼쪽 15% 안에서 열어 오른쪽 15% 안에서 닫는다 (토막 n 개, 첫 토막 시작 a, 끝 토막 끝 z)
; @src src/ocr/line-split.ts | runs.length >= 6 && runs.at(-1)![1] - runs[0][0] >= w * 0.85
(push)
(declare-const w Int) (declare-const n Int) (declare-const a Int) (declare-const z Int) (declare-const ink Int)
(assert (and (>= w 1) (>= n 6) (>= ink n) (<= 0 a) (<= z w) (>= (to_real (- z a)) (* 0.85 (to_real w)))))
(check-sat) ; sat
(assert (not (and (>= ink 6) (<= (to_real a) (* 0.15 (to_real w))) (>= (to_real z) (* 0.85 (to_real w))))))
(check-sat) ; unsat
(pop)

; @id lines-37
; @say 점선 판정은 토막 6 개, 틈 5 개 이상에서만 최댓값을 구하고, 토막 수는 폭의 절반이라 폭 10만까지 펼친 인자가 5만을 넘지 않는다
; @src src/ocr/line-split.ts | const max = Math.max(...v)
; @src src/ocr/line-split.ts | && even(runs.map(([a, b]) => b - a)) && even(runs.slice(1).map(([a], i) => a - runs[i][1]))
(push)
(declare-const w Int) (declare-const n Int) (declare-const ink Int) (declare-const blank Int)
(assert (and (<= 1 w 100000) (>= n 6) (>= ink n) (>= blank (- n 1)) (<= (+ ink blank) w)))
(check-sat) ; sat
(assert (not (and (>= n 1) (>= (- n 1) 1) (<= n 50000))))
(check-sat) ; unsat
(pop)

; @id lines-38
; @say 상자 밖 행을 물으면 배열 밖 자리라 값이 없어(undefined) 어느 극성에서도 잉크가 아니다
; @src src/ocr/line-split.ts | darkInk ? gray[y * w + x] <= threshold : gray[y * w + x] > threshold
; @src src/ocr/line-split.ts | [-3, 3].every(d => count(0, w, x => on(x, y) && on(x, y + d)) < rows[y] * 0.3)
(push)
(declare-const w Int) (declare-const h Int) (declare-const x Int) (declare-const y Int)
(assert (and (>= w 1) (>= h 1) (<= 0 x) (< x w) (or (< y 0) (>= y h))))
(check-sat) ; sat
(define-fun at () Int (+ (* y w) x))
(assert (not (or (< at 0) (>= at (* w h)))))
(check-sat) ; unsat
(pop)

; ─── 줄 끝 자르기 ───

; @id lines-39
; @say 위아래를 잘라도 남는 행이 있다: 띠가 둘이면 하나는 가장 높은 띠라 한쪽만 잘리고, 셋 이상이면 둘째 띠와 끝에서 둘째 띠가 남는다
; @src src/ocr/line-split.ts | thin = Math.max(...bands.map(size)) * 0.45
; @src src/ocr/line-split.ts | if (top[0] <= 1 && size(top) < thin) y0 = (top[1] + bands[1][0]) >> 1
; @src src/ocr/line-split.ts | if (bot[1] >= h - 1 && size(bot) < thin) y1 = (bot[0] + bands.at(-2)![1] + 1) >> 1
(push)
(declare-const h Int) (declare-const two Bool) (declare-const tall Int)
(declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const z0 Int) (declare-const z1 Int)
; 첫 띠 a, 둘째 띠 b, 끝에서 둘째 띠 y, 끝 띠 z
(assert (and (<= 0 a0) (< a0 a1) (< a1 b0) (< b0 b1) (< y0 y1) (< y1 z0) (< z0 z1) (<= z1 h)))
(assert (ite two (and (= y0 a0) (= y1 a1) (= z0 b0) (= z1 b1) (= tall (ite (> (- a1 a0) (- b1 b0)) (- a1 a0) (- b1 b0)))) (and (<= b0 y0) (>= tall (- a1 a0)) (>= tall (- z1 z0)))))
(define-fun thin ((v Int)) Bool (< (to_real v) (* 0.45 (to_real tall))))
(define-fun top () Int (ite (thin (- a1 a0)) (div (+ a1 b0) 2) 0))
(define-fun bottom () Int (ite (thin (- z1 z0)) (div (+ z0 y1 1) 2) h))
(check-sat) ; sat
(assert (not (and (<= 0 top) (< top bottom) (<= bottom h))))
(check-sat) ; unsat
(pop)

; @id lines-41
; @say 겹선을 따라가는 고리는 끝난다: 상자 밖은 테두리가 아니라 k 는 w 앞에서 늘기만 하고, 테두리가 아니면 i 가 는다
; @src src/ocr/line-split.ts | for (let i = 1; i <= gap; i++) {
; @src src/ocr/line-split.ts | if (border(at(k + i))) { k += i; i = 0 }
; @src src/ocr/line-split.ts | else if (k + i >= w || isText(at(k + i))) return 0
(push)
(declare-const w Int) (declare-const gap Int) (declare-const k Int) (declare-const i Int) (declare-const line Bool)
(assert (and (>= gap 2) (<= 0 k) (< k w) (<= 1 i gap) (< (+ k i) w)))
(check-sat) ; sat
(define-fun k2 () Int (ite line (+ k i) k)) (define-fun i2 () Int (ite line 1 (+ i 1)))
(assert (not (and (<= 0 k2) (< k2 w) (or (> k2 k) (and (= k2 k) (> i2 i))))))
(check-sat) ; unsat
(pop)

; @id lines-42
; @say 테두리 안쪽 gap 열은 상자 안의 글 없는 열이라 잘라낼 열 수는 w-gap 이하이고 gap 은 2 이상이다
; @src src/ocr/line-split.ts | const gap = Math.max(2, Math.round(h * 0.1))
; @src src/ocr/line-split.ts | else if (k + i >= w || isText(at(k + i))) return 0 } return k + 1
(push)
(declare-const w Int) (declare-const h Int) (declare-const k Int)
(define-fun tenth () Int (to_int (+ (* 0.1 (to_real h)) 0.5)))
(define-fun gap () Int (ite (> tenth 2) tenth 2))
(assert (and (>= h 1) (>= k 0) (< (+ k gap) w)))
(check-sat) ; sat
(assert (not (and (>= gap 2) (<= 1 (+ k 1) (- w gap)))))
(check-sat) ; unsat
(pop)

; @id lines-40
; @say 자른 구간에는 남길 열이 있다: 양쪽에서 잘라낸 열이 엇갈리면 자르지 않는다
; @src src/ocr/line-split.ts | const x0 = frame(k => k, Math.ceil(w * 0.2)), x1 = w - frame(k => w - 1 - k, reach)
; @src src/ocr/line-split.ts | return x0 < x1 && (y0 > 0 || y1 < h || x0 > 0 || x1 < w) ? { x0, x1, y0, y1 } : null
(push)
(declare-const w Int) (declare-const left Int) (declare-const right Int) (declare-const given Bool)
(define-fun x0 () Int left) (define-fun x1 () Int (- w right))
(assert (and (>= w 1) (<= 0 left w) (<= 0 right w) (=> given (< x0 x1)) given))
(check-sat) ; sat
(assert (not (and (<= 0 x0) (< x0 x1) (<= x1 w))))
(check-sat) ; unsat
(pop)

; @id lines-44
; @say 잉크가 높이의 35% 이상인 열에는 잉크 토막이 있어 첫 토막과 끝 토막을 읽을 수 있다
; @src src/ocr/line-split.ts | if (solid(x) || !(cols[x] >= h * 0.35)) return solid(x)
; @src src/ocr/line-split.ts | return runs[0][0] <= h * 0.1 && runs.at(-1)![1] - 1 >= h * 0.9
(push)
(declare-const h Int) (declare-const ink Int)
(assert (and (>= h 1) (>= (to_real ink) (* 0.35 (to_real h)))))
(check-sat) ; sat
(assert (not (>= ink 1)))
(check-sat) ; unsat
(pop)

; ─── 체크 칸 ───

; @id lines-48
; @say 체크 칸은 높이 12 이상에서만 찾아 비교 거리는 2, 끊김 허용은 1, 칸 변은 8 이상이다
; @src src/ocr/checkbox-frames.ts | if (!ink.darkInk || h < 12 || w < h) return []
; @src src/ocr/checkbox-frames.ts | k = Math.max(2, Math.round(h * 0.05))
; @src src/ocr/checkbox-frames.ts | gap = Math.max(1, Math.round(h * 0.04)), sMin = Math.max(8, h * 0.15)
(push)
(declare-const h Real)
(define-fun max2 ((a Real) (b Real)) Real (ite (> a b) a b))
(define-fun round ((v Real)) Real (to_real (to_int (+ v 0.5))))
(assert (>= h 12))
(check-sat) ; sat
(assert (not (and (>= (max2 2 (round (* 0.05 h))) 2) (>= (max2 1 (round (* 0.04 h))) 1) (>= (max2 8 (* 0.15 h)) 8))))
(check-sat) ; unsat
(pop)

; @id lines-50
; @say 누적합은 한 칸에 0 이나 1 늘어, a ≤ b 인 구간의 덮임은 0~1 이다 (구간 [a, b] 의 합 s 로 귀납: 빈 구간 0 에서 한 칸씩)
; @src src/ocr/checkbox-frames.ts | p[t + 1] = p[t] + +(seen >= t - gap)
; @src src/ocr/checkbox-frames.ts | (p[b + 1] - p[a]) / (b - a + 1)
(push)
(declare-const len Int) (declare-const s Int) (declare-const more Int)
(assert (and (>= len 0) (<= 0 s len) (<= 0 more 1)))
(check-sat) ; sat
(define-fun share () Real (/ (to_real (+ s more)) (to_real (+ len 1))))
(assert (not (and (<= 0 (+ s more) (+ len 1)) (<= 0.0 share) (<= share 1.0))))
(check-sat) ; unsat
(pop)

; @id lines-53
; @say 세로 변 무리는 대표 열을 품고 왼쪽부터 떨어져 서며, 세로 구간은 상자 안이고 칸 변 하한의 0.8배 이상이다
; @src src/ocr/checkbox-frames.ts | { long[c] = y - start[c] + 1; top[c] = start[c] }
; @src src/ocr/checkbox-frames.ts | if (long[x] < sMin * 0.8) continue
; @src src/ocr/checkbox-frames.ts | if (!p || x - p.x1 > 1) strokes.push({ x0: x, x1: x, ...own })
; @src src/ocr/checkbox-frames.ts | else Object.assign(p, { x1: x }, long[x] > p.y1 - p.y0 && own)
(push)
(declare-const h Int) (declare-const least Real) (declare-const y Int) (declare-const start Int)
(declare-const p0 Int) (declare-const px Int) (declare-const p1 Int) (declare-const x Int) (declare-const longer Bool)
(define-fun long () Int (+ (- y start) 1))
(assert (and (<= 0 start y) (< y h) (>= least 8) (>= (to_real long) (* 0.8 least)) (<= p0 px p1) (< p1 x)))
(check-sat) ; sat
(define-fun joins () Bool (<= (- x p1) 1))
(assert (not (and (=> joins (<= p0 (ite longer x px) x)) (=> (not joins) (> x (+ p1 1))) (<= 0 start) (< start (+ start long)) (<= (+ start long) h))))
(check-sat) ; unsat
(pop)

; @id lines-54
; @say 재는 칸의 두 세로 변과 위아래 행은 모두 상자 안이고 순서가 바르다
; @src src/ocr/checkbox-frames.ts | const d = rx - lx, y0 = Math.max(0, ya), y1 = Math.min(h - 1, ya + d)
; @src src/ocr/checkbox-frames.ts | if (d >= sMin && d <= h && lx >= 0 && rx < w && y1 - y0 >= d * 0.8)
(push)
(declare-const w Int) (declare-const h Int) (declare-const lx Int) (declare-const rx Int) (declare-const ya Int)
(define-fun d () Int (- rx lx))
(define-fun y0 () Int (ite (> ya 0) ya 0)) (define-fun y1 () Int (ite (< (- h 1) (+ ya d)) (- h 1) (+ ya d)))
(assert (and (>= h 12) (>= d 8) (<= d h) (>= lx 0) (< rx w) (>= (to_real (- y1 y0)) (* 0.8 (to_real d)))))
(check-sat) ; sat
(assert (not (and (<= 0 lx) (< lx rx) (< rx w) (<= 0 y0) (< y0 y1) (< y1 h))))
(check-sat) ; unsat
(pop)

; @id lines-55
; @say 표시 비율의 분모인 칸 안 넓이는, 칸으로 받아들인 자리에서 4 이상이다
; @src src/ocr/checkbox-frames.ts | if (iw < 2 || ih < 2 || fill >= 0.6) return
(push)
(declare-const iw Int) (declare-const ih Int)
(assert (not (or (< iw 2) (< ih 2))))
(check-sat) ; sat
(assert (not (>= (* iw ih) 4)))
(check-sat) ; unsat
(pop)

; @id lines-56
; @say 체크 칸의 가로 끝은 두 변을 품고 상자 안이며, 끝 열을 넣은 자리다
; @src src/ocr/checkbox-frames.ts | x0 = Math.max(0, lx - lw), x1 = Math.min(w - 1, rx + rw)
(push)
(declare-const w Int) (declare-const lx Int) (declare-const rx Int) (declare-const lw Int) (declare-const rw Int)
(define-fun x0 () Int (ite (> (- lx lw) 0) (- lx lw) 0)) (define-fun x1 () Int (ite (< (- w 1) (+ rx rw)) (- w 1) (+ rx rw)))
(assert (and (<= 0 lx) (< lx rx) (< rx w) (>= lw 0) (>= rw 0)))
(check-sat) ; sat
(assert (not (and (<= 0 x0 lx) (< lx rx) (<= rx x1 (- w 1)))))
(check-sat) ; unsat
(pop)

; @id lines-85
; @say 표지판에서 상자 밖 3 열을 넘겨 본 자리는 아무 화소도 적지 않는 빈 테두리다
; @src src/ocr/checkbox-frames.ts | stride = w + 3, marks = new Uint8Array(stride * (h + 6)), spot = (x: number, y: number) => (y + 3) * stride + x
(push)
(declare-const w Int) (declare-const x Int) (declare-const y Int) (declare-const px Int) (declare-const py Int)
(assert (and (>= w 12) (<= 0 px) (< px w) (or (<= (- 3) x (- 1)) (<= w x (+ w 2)))))
(check-sat) ; sat
(define-fun spot ((c Int) (r Int)) Int (+ (* (+ r 3) (+ w 3)) c))
(assert (not (not (= (spot x y) (spot px py)))))
(check-sat) ; unsat
(pop)

; ─── 줄 밖 표지 ───

; @id lines-59
; @say 줄 앞에서 읽는 열은 0 이상이고 첫 아이템 앞이라 쪽 안이며, 행은 아이템들의 세로 범위라 쪽 안이다
; @src src/ocr/row-marks.ts | from = Math.max(0, Math.round(first.x - 2.5 * h))
; @src src/ocr/row-marks.ts | from = Math.max(0, Math.round(first.x - 4 * h)), to = first.x - 2
; @src src/ocr/row-marks.ts | for (let x = x0; x < x1; x++) {
; @src src/ocr/row-marks.ts | y0: y, y1: y + h
(push)
(declare-const width Int) (declare-const page Int) (declare-const firstX Int) (declare-const firstW Int) (declare-const far Int) (declare-const x Int) (declare-const y Int)
(declare-const a Int) (declare-const ah Int) (declare-const b Int) (declare-const bh Int)
(define-fun from () Int (ite (> far 0) far 0))
(define-fun top () Int (ite (< a b) a b)) (define-fun bottom () Int (ite (> (+ a ah) (+ b bh)) (+ a ah) (+ b bh)))
(assert (and (>= firstX 0) (>= firstW 1) (<= (+ firstX firstW) width) (<= from x) (< x (- firstX 2))))
(assert (and (>= a 0) (>= b 0) (> ah 0) (> bh 0) (<= (+ a ah) page) (<= (+ b bh) page) (<= top y) (< y bottom)))
(check-sat) ; sat
(assert (not (and (<= 0 x) (< x width) (<= 0 y) (< y page))))
(check-sat) ; unsat
(pop)

; @id lines-60
; @say 잉크가 없는 열은 무리에 들지 않는다: 처음 값(top = y1, bottom = 0)이 남아 높이가 하한보다 작다
; @src src/ocr/row-marks.ts | let top = y1, bottom = 0
; @src src/ocr/row-marks.ts | if (bottom - top >= minH) columns.push(
(push)
(declare-const y1 Real) (declare-const minH Real)
(assert (and (>= y1 0) (> minH 0)))
(check-sat) ; sat
(assert (not (not (>= (- 0 y1) minH))))
(check-sat) ; unsat
(pop)

; @id lines-61
; @say 막대 양끝에서 2~4px 떨어져 읽는 열은 쪽 안이다 (첫 아이템 폭 2 이상)
; @src src/ocr/row-marks.ts | end = bar.x + bar.w - 1
; @src src/ocr/row-marks.ts | [2, 3, 4].some(d => (bar.x >= d && isInk(faint, bar.x - d, y)) || isInk(faint, end + d, y))
(push)
(declare-const width Int) (declare-const firstX Int) (declare-const barX Int) (declare-const barW Int) (declare-const d Int)
(define-fun end () Int (- (+ barX barW) 1))
(assert (and (<= 2 d 4) (<= 0 barX) (>= barW 1) (<= (+ barX barW) (- firstX 2)) (<= (+ firstX 2) width)))
(check-sat) ; sat
(assert (not (and (=> (>= barX d) (<= 0 (- barX d))) (< (+ end d) width))))
(check-sat) ; unsat
(pop)

; @id lines-63
; @say 줄 끝·줄 머리·바닥글 상자는 잉크 무리를 품은 쪽 안의 상자다. 여백 pad 가 얼마든 같다
; @src src/ocr/row-marks.ts | const left = Math.max(0, x - pad), top = Math.max(0, y - pad)
; @src src/ocr/row-marks.ts | return { x: left, y: top, w: Math.min(ink.width, x + w + pad) - left, h: Math.min(pageHeight(ink), y + h + pad) - top }
; @src src/ocr/row-marks.ts | ? [padded(ink, group, 4)] : []
; @src src/ocr/row-marks.ts | return [padded(ink, group, Math.max(4, Math.round(group.h * 0.3)))]
; @src src/ocr/row-marks.ts | ? padded(ink, g, 4) : null
(push)
(declare-const width Int) (declare-const page Int) (declare-const pad Int) (declare-const x Int) (declare-const y Int) (declare-const w Int) (declare-const h Int)
(define-fun max2 ((a Int) (b Int)) Int (ite (> a b) a b))
(define-fun min2 ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun bx () Int (max2 0 (- x pad))) (define-fun bw () Int (- (min2 width (+ x w pad)) bx))
(define-fun by () Int (max2 0 (- y pad))) (define-fun bh () Int (- (min2 page (+ y h pad)) by))
(assert (and (>= pad 0) (>= x 0) (>= y 0) (>= w 1) (>= h 1) (<= (+ x w) width) (<= (+ y h) page)))
(check-sat) ; sat
(assert (not (and (<= 0 bx x) (<= (+ x w) (+ bx bw) width) (<= 0 by y) (<= (+ y h) (+ by bh) page))))
(check-sat) ; unsat
(pop)

; @id lines-65
; @say 네 쪽 여백은 모두 pad 이고, 쪽 끝이 그보다 가까우면 거기까지다
; @src src/ocr/row-marks.ts | const left = Math.max(0, x - pad), top = Math.max(0, y - pad)
; @src src/ocr/row-marks.ts | return { x: left, y: top, w: Math.min(ink.width, x + w + pad) - left, h: Math.min(pageHeight(ink), y + h + pad) - top }
(push)
(declare-const size Int) (declare-const pad Int) (declare-const at Int) (declare-const len Int)
(define-fun min2 ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun start () Int (ite (> (- at pad) 0) (- at pad) 0)) (define-fun span () Int (- (min2 size (+ at len pad)) start))
(assert (and (>= pad 0) (>= at 0) (>= len 1) (<= (+ at len) size)))
(check-sat) ; sat
(assert (not (and (= (- at start) (min2 pad at)) (= (- (+ start span) at len) (min2 pad (- size at len))))))
(check-sat) ; unsat
(pop)

; @id lines-66
; @say 두 아이템 사이를 보는 상자는 쪽 안이고 비지 않는다
; @src src/ocr/row-marks.ts | if (g1 - g0 < h * 3) continue
; @src src/ocr/row-marks.ts | x = Math.max(0, g0 - h), y = Math.max(0, both.y - pad)
; @src src/ocr/row-marks.ts | w: Math.min(width, g1 + h) - x, h: Math.min(pageHeight({ rgba, width }), both.y + both.h + pad) - y }
(push)
(declare-const width Int) (declare-const page Int) (declare-const h Int) (declare-const pad Int) (declare-const g0 Int) (declare-const g1 Int) (declare-const by Int) (declare-const bh Int)
(define-fun max2 ((a Int) (b Int)) Int (ite (> a b) a b))
(define-fun min2 ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun x () Int (max2 0 (- g0 h))) (define-fun w () Int (- (min2 width (+ g1 h)) x))
(define-fun y () Int (max2 0 (- by pad))) (define-fun t () Int (- (min2 page (+ by bh pad)) y))
(assert (and (>= h 1) (>= pad 0) (>= g0 1) (>= (- g1 g0) (* 3 h)) (< g1 width) (>= by 0) (>= bh 1) (<= (+ by bh) page)))
(check-sat) ; sat
(assert (not (and (<= 0 x) (>= w 1) (<= (+ x w) width) (<= 0 y) (>= t 1) (<= (+ y t) page))))
(check-sat) ; unsat
(pop)

; @id lines-67
; @say 리더가 덮은 길이는 틈 길이를 넘지 않는다 (겹치지 않는 구간을 왼쪽부터 더하며, 앞 구간 끝 e 까지의 합 s 로 귀납)
; @src src/ocr/row-marks.ts | k + Math.max(0, Math.min(b, g1 - x) - Math.max(a, g0 - x)), 0) < (g1 - g0) * 0.6
(push)
(declare-const g0 Int) (declare-const g1 Int) (declare-const e Int) (declare-const s Int) (declare-const a Int) (declare-const b Int)
(define-fun max2 ((p Int) (q Int)) Int (ite (> p q) p q))
(define-fun min2 ((p Int) (q Int)) Int (ite (< p q) p q))
(define-fun reach ((t Int)) Int (max2 0 (- (min2 t g1) g0)))
(assert (and (< g0 g1) (<= 0 s (reach e)) (<= e a) (< a b)))
(check-sat) ; sat
(define-fun sum () Int (+ s (max2 0 (- (min2 b g1) (max2 a g0)))))
(assert (not (and (<= 0 sum (reach b)) (<= (reach b) (- g1 g0)))))
(check-sat) ; unsat
(pop)

; @id lines-70
; @say 골짜기 행으로 가르면 위아래 조각이 모두 7 행 이상이다 (e1·e2 는 곱셈 반올림 오차)
; @src src/ocr/row-marks.ts | if (h < 24) return null const { rows } = inkMap(gray, w, h, ink), y = lowest(Math.floor(h * 0.3), Math.ceil(h * 0.7), i => rows[i])
; @src src/ocr/row-marks.ts | ? [y, y + 1] : null
; @fp h 가 10만 이하면 h*0.3·h*0.7 의 오차는 1e-9 보다 작다. 그 오차를 e1·e2 로 넣고 증명한다
(push)
(declare-const h Int) (declare-const y Int) (declare-const e1 Real) (declare-const e2 Real)
(define-fun from () Int (to_int (+ (* 0.3 (to_real h)) e1)))
(define-fun to () Int (- (to_int (- (+ (* 0.7 (to_real h)) e2)))))
(assert (and (<= 24 h 100000) (< (- 0.000000001) e1 0.000000001) (< (- 0.000000001) e2 0.000000001) (<= from y) (< y to)))
(check-sat) ; sat
(assert (not (and (>= y 7) (>= (- h (+ y 1)) 7))))
(check-sat) ; unsat
(pop)

; @id lines-73
; @say 성분을 넓히는 왼쪽·오른쪽 이웃은 같은 행의 화소다 (화소 p 는 y 행 x 열, start 는 그 행의 첫 화소)
; @src src/ocr/row-marks.ts | y = (p / width) | 0, x = p - y * width
; @src src/ocr/row-marks.ts | if (x > 0) push(p - 1)
; @src src/ocr/row-marks.ts | if (x < width - 1) push(p + 1)
(push)
(declare-const width Int) (declare-const start Int) (declare-const p Int)
(define-fun x () Int (- p start))
(assert (and (>= width 1) (<= start p) (< p (+ start width))))
(check-sat) ; sat
(define-fun same ((q Int)) Bool (and (<= start q) (< q (+ start width))))
(assert (not (and (=> (> x 0) (same (- p 1))) (=> (< x (- width 1)) (same (+ p 1))))))
(check-sat) ; unsat
(pop)

; @id lines-77
; @say 네모 잇기는 한 번에 네모를 하나 쓰며 오른쪽으로만 가서, 남은 네모가 다하면 끝난다
; @src src/ocr/row-marks.ts | level(q) && q.x >= end && q.x - end < side * 2
; @src src/ocr/row-marks.ts | squares.splice(i, 1) end = next.x + next.w
(push)
(declare-const n Int) (declare-const end Int) (declare-const x Int) (declare-const w Int)
(assert (and (>= n 1) (>= x end) (>= w 1)))
(check-sat) ; sat
(assert (not (and (< (- n 1) n) (>= (- n 1) 0) (> (+ x w) end))))
(check-sat) ; unsat
(pop)

; @id lines-79
; @say 닫는 괄호를 찾는 열은 쪽 안이고, 아이템이 쪽 끝에 닿아 볼 자리가 없으면 한 열도 읽지 않는다
; @src src/ocr/row-marks.ts | x0 = it.x + it.w + 2
; @src src/ocr/row-marks.ts | const limit = Math.max(x0, Math.min(width, x0 + h * 16,
; @src src/ocr/row-marks.ts | const x1 = wall < limit ? seek(wall, x0, x => filled(x - 1) < 0.5, -1) : limit
(push)
(declare-const width Int) (declare-const right Int) (declare-const near Int) (declare-const wall Int) (declare-const back Int) (declare-const x Int)
(define-fun x0 () Int (+ right 2))
(define-fun low () Int (ite (< width near) width near)) (define-fun limit () Int (ite (> x0 low) x0 low))
(define-fun x1 () Int (ite (< wall limit) back limit))
(assert (and (>= right 1) (<= right width) (<= x0 wall limit) (<= x0 back wall)))
(check-sat) ; sat
(assert (not (and (<= x0 x1 limit) (=> (and (<= x0 x) (< x limit)) (and (<= 0 x) (< x width))) (=> (> x0 width) (= limit x0)))))
(check-sat) ; unsat
(pop)

; @id lines-80
; @say 가운데나 위아래 띠에 잉크가 없어 평균이 NaN 이면 휜 정도도 NaN 이라 괄호를 내지 않는다
; @src src/ocr/row-marks.ts | return middle - (meanX(g.y, g.y + band) + meanX(end - band, end)) / 2 >= 0.8 ?
(push)
(declare-const middle (_ FloatingPoint 11 53)) (declare-const ends (_ FloatingPoint 11 53))
(assert (or (fp.isNaN middle) (fp.isNaN ends)))
(check-sat) ; sat
(assert (fp.geq (fp.sub RNE middle ends) ((_ to_fp 11 53) RNE 0.8)))
(check-sat) ; unsat
(pop)

; @id lines-81
; @say 위아래로 넓히는 고리는 쪽 끝(-1 과 height)에서 멈춘다: 남은 거리가 한 번에 하나씩 준다
; @src src/ocr/row-marks.ts | seek(g.y - 1, -1, blank, -1) + seek(end, Math.max(end, height), blank) - end
(push)
(declare-const height Int) (declare-const y Int) (declare-const z Int) (declare-const top Int) (declare-const end Int)
(assert (and (>= top 0) (<= (- 1) y (- top 1)) (not (= y (- 1))) (<= end z (ite (> end height) end height)) (not (= z (ite (> end height) end height)))))
(check-sat) ; sat
(assert (not (and (>= (- y 1) (- 1)) (<= (+ z 1) (ite (> end height) end height)))))
(check-sat) ; unsat
(pop)
