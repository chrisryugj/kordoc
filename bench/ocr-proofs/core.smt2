; OCR 엔진 핵심(engine·engine-decode·page-read·crop·ctc-beam)의 불변조건 증명. 확인: node bench/ocr-proofs/run.mjs core
; to_int 는 내림이다. Math.round(x) = to_int(x + 0.5), Math.ceil(x) = -to_int(-x)
(set-logic ALL)
(define-fun lo2 ((a Int) (b Int)) Int (ite (<= a b) a b))
(define-fun hi2 ((a Int) (b Int)) Int (ite (>= a b) a b))
(define-fun lo2r ((a Real) (b Real)) Real (ite (<= a b) a b))
(define-fun hi2r ((a Real) (b Real)) Real (ite (>= a b) a b))
(define-fun round ((x Real)) Int (to_int (+ x 0.5)))
(define-fun ceil ((x Real)) Int (- (to_int (- x))))

; ─── 상자 ───

; @id core-01
; @say 검출 상자는 쪽 안의 정수 상자이고 폭과 높이가 3 이상이다 (세로도 같은 식)
; @src src/ocr/engine.ts | const x = Math.max(0, Math.floor((rb.x1 - delta) * sx)), y = Math.max(0, Math.floor((rb.y1 - delta) * sy))
; @src src/ocr/engine.ts | const w = Math.min(width, Math.ceil((rb.x2 + 1 + delta) * sx)) - x, h = Math.min(height, Math.ceil((rb.y2 + 1 + delta) * sy)) - y
; @src src/ocr/engine.ts | return w < DET_MIN_SIZE || h < DET_MIN_SIZE ? [] : [{ x, y, w, h }]
; @src src/ocr/engine-params.ts | export const DET_MIN_SIZE = 3
; @fp 되팽창한 양 끝 p·q 를 아무 실수로 두어 곱셈 오차가 모형 안에 든다. 나머지는 2^53 아래 정수 계산이다
(push)
(declare-const width Int) (declare-const p Real) (declare-const q Real)
(define-fun x () Int (hi2 0 (to_int p)))
(define-fun w () Int (- (lo2 width (ceil q)) x))
(assert (>= w 3))
(check-sat) ; sat
(assert (not (and (>= x 0) (<= (+ x w) width) (>= w 3))))
(check-sat) ; unsat
(pop)

; @id core-07.apart
; @say 띠 상자는 아래 띠 상자와 겹치지 않는다. a·c 는 두 띠가 틈 안으로 넓힌 여유(높이의 20%, 많아야 틈의 절반)다
; @src src/ocr/crop.ts | const upGap = i > 0 ? (y0 - bands[i - 1].y1) / 2 : y0
; @src src/ocr/crop.ts | const downGap = i < bands.length - 1 ? (bands[i + 1].y0 - y1) / 2 : b.h - y1
; @src src/ocr/crop.ts | const top = Math.max(0, Math.round(b.y + y0 - Math.min(bh * 0.2, upGap)))
; @src src/ocr/crop.ts | const bot = Math.min(pageH, Math.round(b.y + y1 + Math.min(bh * 0.2, downGap)))
; @fp 여유를 틈의 절반까지의 아무 실수로 두었다. 틈의 절반은 정수의 절반이라 정확하고, 덧셈과 반올림은 단조다
(push)
(declare-const by Int) (declare-const y1 Int) (declare-const next0 Int) (declare-const pageH Int) (declare-const a Real) (declare-const c Real)
(define-fun half () Real (/ (to_real (- next0 y1)) 2.0))
(assert (and (>= by 0) (>= y1 1) (<= y1 next0) (<= 0.0 a half) (<= 0.0 c half)))
(check-sat) ; sat
(assert (not (<= (lo2 pageH (round (+ by y1 a))) (hi2 0 (round (- (to_real (+ by next0)) c))))))
(check-sat) ; unsat
(pop)

; @id core-07.inside
; @say 띠 상자는 원 상자 안이고 폭과 높이가 3 이상이다. up·down 은 upGap·downGap 이고 이웃 띠나 상자 끝까지의 틈을 넘지 않는다
; @src src/ocr/crop.ts | const top = Math.max(0, Math.round(b.y + y0 - Math.min(bh * 0.2, upGap)))
; @src src/ocr/crop.ts | const bot = Math.min(pageH, Math.round(b.y + y1 + Math.min(bh * 0.2, downGap)))
; @src src/ocr/crop.ts | const left = Math.max(b.x, Math.round(b.x + x0 - bh * 0.2))
; @src src/ocr/crop.ts | const right = Math.min(b.x + b.w, Math.round(b.x + x1 + bh * 0.2))
; @src src/ocr/crop.ts | if (bot - top >= MIN_SIZE && right - left >= MIN_SIZE) out.push({ x: left, y: top, w: right - left, h: bot - top })
; @src src/ocr/crop.ts | const MIN_SIZE = 3
; @fp 여유를 틈까지의 아무 실수로 두었다
(push)
(declare-const bx Int) (declare-const by Int) (declare-const bw Int) (declare-const bh Int) (declare-const pageH Int)
(declare-const x0 Int) (declare-const x1 Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const up Real) (declare-const down Real) (declare-const side Real)
(define-fun top () Int (hi2 0 (round (- (to_real (+ by y0)) up))))
(define-fun bot () Int (lo2 pageH (round (+ by y1 down))))
(define-fun left () Int (hi2 bx (round (- (to_real (+ bx x0)) side))))
(define-fun right () Int (lo2 (+ bx bw) (round (+ bx x1 side))))
(assert (and (>= bx 0) (>= by 0) (<= 0 y0) (< y0 y1) (<= y1 bh) (<= 0.0 up (to_real y0)) (<= 0.0 down (to_real (- bh y1))) (>= side 0.0)))
(assert (and (>= (- bot top) 3) (>= (- right left) 3)))
(check-sat) ; sat
(assert (not (and (<= by top) (<= bot (+ by bh)) (<= bot pageH) (<= bx left) (<= right (+ bx bw)))))
(check-sat) ; unsat
(pop)

; @id core-08
; @say 높이 3 이상, 잉크 폭 2 이상인 띠는 띠 상자에서 걸러지지 않는다. 쌓인 글자는 띠마다 상자가 있어 신뢰도가 Math.min() 이 되지 않는다
; @src src/ocr/crop.ts | const left = Math.max(b.x, Math.round(b.x + x0 - bh * 0.2))
; @src src/ocr/crop.ts | const right = Math.min(b.x + b.w, Math.round(b.x + x1 + bh * 0.2))
; @src src/ocr/crop.ts | if (bot - top >= MIN_SIZE && right - left >= MIN_SIZE) out.push({ x: left, y: top, w: right - left, h: bot - top })
; @fp 높이의 20% 를 0.59 이상인 아무 실수로 두었다 (높이 3 이면 0.6)
(push)
(declare-const bx Int) (declare-const by Int) (declare-const bw Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const pageH Int)
(declare-const side Real) (declare-const up Real) (declare-const down Real)
(assert (and (>= bx 0) (>= by 0) (>= bw 3) (>= y0 0) (>= (- y1 y0) 3) (<= 0 x0) (>= (- x1 x0) 2) (<= x1 bw) (>= side 0.59) (>= up 0.0) (>= down 0.0) (<= (+ by y1) pageH)))
(check-sat) ; sat
(assert (not (and (>= (- (lo2 (+ bx bw) (round (+ bx x1 side))) (hi2 bx (round (- (to_real (+ bx x0)) side)))) 3)
  (>= (- (lo2 pageH (round (+ by y1 down))) (hi2 0 (round (- (to_real (+ by y0)) up)))) 3))))
(check-sat) ; unsat
(pop)

; @id core-10
; @say 리더로 가른 조각은 상자 안에서 왼쪽부터 놓이고 다음 조각을 넘지 않는다. from ≤ a 는 다음 바퀴에도 선다
; @src src/ocr/page-read.ts | for (const [a, c] of [...leaders, [b.w, b.w]]) {
; @src src/ocr/page-read.ts | const bare = { ...b, x: b.x + from, w: a - from }, end = Math.min(c, a + Math.round(b.h * LEADER_CONTEXT))
; @src src/ocr/page-read.ts | add({ ...bare, w: end - from }, { join, dotsBefore: join.trailDots, trimDots: end > a })
; @src src/ocr/page-read.ts | from = c
(push)
(declare-const w Int) (declare-const from Int) (declare-const a Int) (declare-const c Int) (declare-const more Int) (declare-const nextA Int)
(define-fun end () Int (lo2 c (+ a more)))
(assert (and (<= 0 from a) (<= a c w) (>= more 0) (<= c nextA w)))
(check-sat) ; sat
(assert (not (and (<= from end) (<= end c w) (<= c nextA))))
(check-sat) ; unsat
(pop)

; @id core-11.step
; @say 세로 괘선에서 가른 조각은 앞 조각 뒤에 놓이고 상자 안이며 폭이 있다. 조각 사이에 빠지는 열은 괘선 두께 + 4 보다 적다
; @src src/ocr/crop.ts | const m = b.h * CELL_RULE_MARGIN
; @src src/ocr/crop.ts | const cuts = rules.filter(r => r.x1 > b.x + m && r.x1 < b.x + b.w - m
; @src src/ocr/crop.ts | const edge = Math.floor(r.x1 - r.thicknessPx / 2 - 1)
; @src src/ocr/crop.ts | if (edge - left < m) continue
; @src src/ocr/crop.ts | out.push({ ...b, x: left, w: edge - left })
; @src src/ocr/crop.ts | left = Math.ceil(r.x1 + r.thicknessPx / 2 + 1)
; @fp 내림과 올림 앞 값의 오차는 괘선 자리를 그만큼 옮긴 것과 같다. 어느 실수 자리에서나 선다
(push)
(declare-const bx Int) (declare-const bw Int) (declare-const left Int) (declare-const m Real) (declare-const x1 Real) (declare-const t Real)
(define-fun edge () Int (to_int (- x1 (/ t 2.0) 1.0)))
(define-fun after () Int (ceil (+ x1 (/ t 2.0) 1.0)))
(assert (and (>= bx 0) (>= left bx) (> m 0.0) (>= t 0.0) (> x1 (+ bx m)) (< x1 (- (+ bx bw) m)) (>= (to_real (- edge left)) m)))
(check-sat) ; sat
(assert (not (and (> edge left) (<= edge (+ bx bw)) (> after edge) (< (to_real (- after edge)) (+ t 4.0)))))
(check-sat) ; unsat
(pop)

; @id core-11.end
; @say 마지막 조각은 상자 끝까지 닿고, 하나도 가르지 못했으면 상자 전체가 그 조각이다
; @src src/ocr/crop.ts | let left = b.x
; @src src/ocr/crop.ts | if (left < b.x + b.w) out.push({ ...b, x: left, w: b.x + b.w - left })
(push)
(declare-const bx Int) (declare-const bw Int) (declare-const left Int) (declare-const cutBefore Bool)
(define-fun tail () Bool (< left (+ bx bw)))
(assert (and (>= bw 1) (=> (not cutBefore) (= left bx))))
(check-sat) ; sat
(assert (not (and (or cutBefore tail) (=> tail (= (+ left (- (+ bx bw) left)) (+ bx bw))) (=> (not cutBefore) (= (- (+ bx bw) left) bw)))))
(check-sat) ; unsat
(pop)

; @id core-35.order
; @say 조각을 버리는 관계에는 고리가 없다: 버리는 쪽이 늘 더 높고, 사슬을 이어도 그렇다
; @src src/ocr/postprocess.ts | a.h <= b.h * 0.6 && inside(a, b) && above(b.confidence, a.confidence)
(push)
(declare-const a Real) (declare-const b Real) (declare-const c Real)
(assert (and (> a 0.0) (<= a (* 0.6 b)) (<= b (* 0.6 c))))
(check-sat) ; sat
(assert (not (and (< a b) (< a c))))
(check-sat) ; unsat
(pop)

; @id core-35.cover
; @say 높이가 4px 를 넘는 조각은 저를 버린 상자까지 버려져도 그것을 버린 상자와 겹친다 (4px 까지는 겹치지 않을 수 있다)
; @src src/ocr/postprocess.ts | a.x >= b.x - slack && a.x + a.w <= b.x + b.w + slack && a.y >= b.y - slack && a.y + a.h <= b.y + b.h + slack
; @src src/ocr/postprocess.ts | export const inside = (a: Box, b: Box, slack = 2): boolean =>
(push)
(declare-const ay Int) (declare-const ah Int) (declare-const by Int) (declare-const bh Int) (declare-const cy Int) (declare-const ch Int)
(assert (and (> ah 4) (>= ay (- by 2)) (<= (+ ay ah) (+ by bh 2)) (>= by (- cy 2)) (<= (+ by bh) (+ cy ch 2)) (<= (to_real ah) (* 0.6 (to_real bh))) (<= (to_real bh) (* 0.6 (to_real ch)))))
(check-sat) ; sat
(assert (not (> (- (lo2 (+ ay ah) (+ cy ch)) (hi2 ay cy)) 0)))
(check-sat) ; unsat
(pop)

; ─── 줄 그림 ───

; @id core-09
; @say 상자가 쪽 안이면 줄 그림이 읽는 바이트는 네 회전 모두 쪽 버퍼 안이다. u·v 는 돌린 자리의 가로·세로 번호다
; @src src/ocr/crop.ts | const line = pageW * 4, left = box.x * 4, right = left + (box.w - 1) * 4, top = box.y * line, bottom = top + (box.h - 1) * line
; @src src/ocr/crop.ts | const [base, du, dv] = rot === 0 ? [top + left, 4, line] : rot === 90 ? [top + right, line, -4] : rot === 180 ? [bottom + right, -4, -line] : [bottom + left, -line, 4]
; @src src/ocr/crop.ts | const srcW = flat ? box.w : box.h, srcH = flat ? box.h : box.w
; @src src/ocr/crop.ts | const p = start + U.lo[x] * du, q = start + U.hi[x] * du
; @src src/ocr/crop.ts | const start = base + v * dv
(push)
(declare-const W Int) (declare-const H Int) (declare-const x Int) (declare-const y Int) (declare-const w Int) (declare-const h Int) (declare-const u Int) (declare-const v Int) (declare-const rot Int)
(define-fun line () Int (* 4 W))
(define-fun left () Int (* 4 x))
(define-fun right () Int (+ left (* 4 (- w 1))))
(define-fun top () Int (* y line))
(define-fun bottom () Int (+ top (* (- h 1) line)))
(define-fun p () Int (ite (= rot 0) (+ top left (* 4 u) (* v line)) (ite (= rot 90) (+ top right (* u line) (* -4 v))
  (ite (= rot 180) (+ bottom right (* -4 u) (- (* v line))) (+ bottom left (- (* u line)) (* 4 v))))))
; 읽는 화소의 쪽 안 자리
(define-fun row () Int (+ y (ite (= rot 0) v (ite (= rot 90) u (ite (= rot 180) (- h 1 v) (- h 1 u))))))
(define-fun col () Int (+ x (ite (= rot 0) u (ite (= rot 90) (- w 1 v) (ite (= rot 180) (- w 1 u) v)))))
(assert (or (= rot 0) (= rot 90) (= rot 180) (= rot 270)))
(assert (and (>= x 0) (>= y 0) (>= w 1) (>= h 1) (<= (+ x w) W) (<= (+ y h) H) (>= u 0) (>= v 0)))
(assert (ite (or (= rot 0) (= rot 180)) (and (< u w) (< v h)) (and (< u h) (< v w))))
(check-sat) ; sat
(assert (not (and (= p (* 4 (+ (* row W) col))) (<= 0 row) (< row H) (<= 0 col) (< col W))))
(check-sat) ; unsat
(pop)

; @id core-09.end
; @say 쪽 안 자리(row, col)의 네 바이트는 [0, W·H·4) 안이다
; @src src/ocr/crop.ts | out[o++] = rgba[p + 2] * s + rgba[q + 2] * t
(push)
(declare-const W Int) (declare-const H Int) (declare-const row Int) (declare-const col Int)
(assert (and (<= 0 row) (< row H) (<= 0 col) (< col W)))
(check-sat) ; sat
(assert (not (and (<= 0 (* 4 (+ (* row W) col))) (< (+ 3 (* 4 (+ (* row W) col))) (* 4 W H)))))
(check-sat) ; unsat
(pop)

; @id core-44.width
; @say 줄 그림의 폭은 16 이상 3200 이하인 정수다
; @src src/ocr/crop.ts | const w = Math.min(REC_MAX_WIDTH, Math.max(16, Math.round((srcW * REC_HEIGHT * stretch) / srcH)))
; @src src/ocr/crop.ts | const REC_MAX_WIDTH = 3200
(push)
(declare-const v Real)
(assert (> v 0.0))
(check-sat) ; sat
(assert (not (<= 16 (lo2 3200 (hi2 16 (round v))) 3200)))
(check-sat) ; unsat
(pop)

; @id core-44.value
; @say 두 번 보간한 화소는 0~255 정수라 Uint8 에 넣을 때 넘치지 않는다
; @src src/ocr/crop.ts | out[o++] = rgba[p] * s + rgba[q] * t
; @src src/ocr/crop.ts | for (let k = 0; k < w * 3; k++) rgb[o + k] = Math.round(upper[k] * s + lower[k] * t)
; @fp 오차는 1e-12 아래라 255.5 를 넘기지 못한다. 모형은 255.4 까지 허용한다
(push)
(declare-const a Real) (declare-const b Real) (declare-const c Real) (declare-const d Real) (declare-const t Real) (declare-const u Real) (declare-const e Real)
(define-fun up () Real (+ (* a (- 1.0 t)) (* b t)))
(define-fun low () Real (+ (* c (- 1.0 t)) (* d t)))
(assert (and (<= 0.0 a 255.0) (<= 0.0 b 255.0) (<= 0.0 c 255.0) (<= 0.0 d 255.0) (<= 0.0 t 1.0) (<= 0.0 u 1.0) (<= (- 0.4) e 0.4)))
(assert (and (<= 0.0 up 255.0) (<= 0.0 low 255.0)))
(check-sat) ; sat
(assert (not (<= 0 (round (+ (* up (- 1.0 u)) (* low u) e)) 255)))
(check-sat) ; unsat
(pop)

; @id core-44.mix
; @say 앞 블록의 전제: 0~255 두 값을 섞으면 0~255 다
; @src src/ocr/crop.ts | t = U.t[x], s = 1 - t
(push)
(declare-const a Real) (declare-const b Real) (declare-const t Real)
(assert (and (<= 0.0 a 255.0) (<= 0.0 b 255.0) (<= 0.0 t 1.0)))
(check-sat) ; sat
(assert (not (<= 0.0 (+ (* a (- 1.0 t)) (* b t)) 255.0)))
(check-sat) ; unsat
(pop)

; @id core-45
; @say 읽을 원본 자리와 그 이웃은 [0, src) 안이고 이웃 쪽 몫은 0 이상 1 미만이다. f 는 src / n 이다
; @src src/ocr/crop.ts | f = src / n
; @src src/ocr/crop.ts | at[i] = Math.max(0, (i + 0.5) * f - 0.5)
; @src src/ocr/crop.ts | lo[i] = Math.min(src - 1, Math.floor(at[i]))
; @src src/ocr/crop.ts | hi[i] = Math.min(src - 1, lo[i] + 1)
; @src src/ocr/crop.ts | t[i] = at[i] - lo[i]
; @fp 마지막 자리는 src - 0.5 보다 f/2 앞이다. f 는 1/3200 이상이라 오차(1e-12)보다 크다
(push)
(declare-const src Int) (declare-const n Int) (declare-const i Int) (declare-const f Real)
(define-fun at () Real (hi2r 0.0 (- (* (+ i 0.5) f) 0.5)))
(define-fun lo () Int (lo2 (- src 1) (to_int at)))
(define-fun hi () Int (lo2 (- src 1) (+ lo 1)))
(assert (and (>= src 1) (>= n 1) (>= i 0) (<= i (- n 1)) (> f 0.0) (= (* f n) (to_real src)) (<= (* (+ i 0.5) f) (* (- n 0.5) f))))
(check-sat) ; sat
(assert (not (and (<= 0 lo hi) (< hi src) (<= 0.0 (- at lo)) (< (- at lo) 1.0))))
(check-sat) ; unsat
(pop)

; @id core-47
; @say 상자 휘도는 0~255 이고 회색 화소는 제값이다
; @src src/ocr/ink.ts | out[di] = (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8
(push)
(declare-const r Int) (declare-const g Int) (declare-const b Int)
(define-fun luma ((r Int) (g Int) (b Int)) Int (div (+ (* r 77) (* g 150) (* b 29)) 256))
(assert (and (<= 0 r 255) (<= 0 g 255) (<= 0 b 255)))
(check-sat) ; sat
(assert (not (and (<= 0 (luma r g b) 255) (= (luma r r r) r))))
(check-sat) ; unsat
(pop)

; ─── 검출 ───

; @id core-40
; @say 성분 채우기는 화소마다 많아야 한 번 쌓는다: 쌓은 수 = 번호를 적은 화소 수 ≤ w·h 가 한 걸음 뒤에도 선다
; @src src/ocr/engine-decode.ts | const add = (p: number) => { if (!id[p] && prob[p] > thresh) { id[p] = k; stack.push(p) } }
; @src src/ocr/engine-decode.ts | k = out.push(b)
(push)
(declare-const size Int) (declare-const pushed Int) (declare-const marked Int) (declare-const idp Int) (declare-const k Int) (declare-const high Bool)
(define-fun go () Bool (and (= idp 0) high))
; 번호를 적지 않은 화소 p 가 남아 있으면 marked < size 다
(assert (and (= pushed marked) (<= 0 marked size) (=> (= idp 0) (< marked size)) (>= k 1)))
(check-sat) ; sat
(define-fun pushed2 () Int (ite go (+ pushed 1) pushed))
(define-fun marked2 () Int (ite (and go (not (= k 0))) (+ marked 1) marked))
(assert (not (and (= pushed2 marked2) (<= pushed2 size))))
(check-sat) ; unsat
(pop)

; @id core-42
; @say 검출 입력의 한 변은 32 의 배수이고 32 이상 4096 이하다. side 는 그 변, long 은 긴 변이다
; @src src/ocr/engine-params.ts | let ratio = Math.min(longSide, DET_MAX_LONG_SIDE) / Math.max(width, height)
; @src src/ocr/engine-params.ts | ratio = Math.min(DET_MIN_SHORT_SIDE / Math.min(width, height), DET_MAX_LONG_SIDE / Math.max(width, height))
; @src src/ocr/engine-params.ts | return { dw: Math.max(32, Math.round((width * ratio) / 32) * 32), dh: Math.max(32, Math.round((height * ratio) / 32) * 32) }
; @src src/ocr/engine-params.ts | export const DET_MAX_LONG_SIDE = 4096
; @fp 4096/32 = 128 에 붙은 오차는 반올림에서 사라진다. 모형은 0.4 까지 허용한다
(push)
(declare-const side Real) (declare-const long Real) (declare-const ratio Real) (declare-const e Real)
(define-fun d () Int (hi2 32 (* 32 (round (+ (/ (* side ratio) 32.0) e)))))
(assert (and (>= side 1.0) (<= side long) (> ratio 0.0) (<= (* ratio long) 4096.0) (<= (* side ratio) (* long ratio)) (<= (- 0.4) e 0.4)))
(check-sat) ; sat
(assert (not (and (= (mod d 32) 0) (<= 32 d 4096))))
(check-sat) ; unsat
(pop)

; @id core-43
; @say 짧은 변을 지키는 갈래는 배율을 줄이지 않는다
; @src src/ocr/engine-params.ts | if (Math.min(width, height) * ratio < DET_MIN_SHORT_SIDE) ratio = Math.min(DET_MIN_SHORT_SIDE / Math.min(width, height), DET_MAX_LONG_SIDE / Math.max(width, height))
; @src src/ocr/engine-params.ts | const DET_MIN_SHORT_SIDE = 80
; @fp 배율이 한 눈금 줄어도 입력 크기는 32 배수로 반올림한다
(push)
(declare-const short Real) (declare-const long Real) (declare-const asked Real) (declare-const ratio Real) (declare-const bySide Real) (declare-const byLong Real)
(assert (and (>= short 1.0) (>= long short) (>= asked 1.0)))
(assert (and (= (* ratio long) (lo2r asked 4096.0)) (= (* bySide short) 80.0) (= (* byLong long) 4096.0) (< (* short ratio) 80.0)))
(check-sat) ; sat
(assert (not (>= (lo2r bySide byLong) ratio)))
(check-sat) ; unsat
(pop)

; ─── 글자 ───

; @id core-18
; @say 이웃한 두 글자 경계는 줄 상자 안에서 왼쪽부터 놓인다. 상자들이 같은 경계를 나눠 쓰므로 빈틈도 겹침도 없다
; @src src/ocr/engine-decode.ts | const at = (i: number) => boxX + (steps[i] + 0.5) * stepPx
; @src src/ocr/engine-decode.ts | const edge = (i: number) => i <= 0 ? lo : i >= chars.length ? hi : Math.min(hi, Math.max(lo, (at(i - 1) + at(i)) / 2))
; @src src/ocr/engine-decode.ts | const x = Math.round(edge(i))
; @src src/ocr/engine-decode.ts | w: Math.max(0, Math.round(edge(i + 1)) - x)
; @fp 덧셈·곱셈·자르기·반올림이 모두 단조라 순서가 뒤집히지 않는다
(push)
(declare-const lo Int) (declare-const hi Int) (declare-const boxX Real) (declare-const px Real) (declare-const s0 Real) (declare-const s1 Real) (declare-const s2 Real)
(define-fun mid ((a Real) (b Real)) Real (+ boxX (* (+ (/ (+ a b) 2.0) 0.5) px)))
(define-fun edge ((a Real) (b Real)) Real (lo2r (to_real hi) (hi2r (to_real lo) (mid a b))))
(assert (and (<= lo hi) (>= px 0.0) (<= s0 s1 s2)))
(check-sat) ; sat
(assert (not (and (<= lo (round (edge s0 s1))) (<= (round (edge s0 s1)) (round (edge s1 s2))) (<= (round (edge s1 s2)) hi))))
(check-sat) ; unsat
(pop)

; @id core-19
; @say 글자 시점은 줄지 않고 [0, T-1] 안이다. 새 글자는 앞 글자 구간 [a, b] 가 끝난 뒤 시점 t 에서 열리고 t2 까지 는다
; @src src/ocr/engine-decode.ts | if (repeat && b !== 0) { for (const r of open) r[1] = t; continue }
; @src src/ocr/engine-decode.ts | open.push([t, t])
; @src src/ocr/engine-decode.ts | steps: runs.map(([a, b]) => (a + b) / 2)
(push)
(declare-const T Int) (declare-const a Int) (declare-const b Int) (declare-const t Int) (declare-const t2 Int)
(assert (and (<= 0 a b) (< b t) (<= t t2) (< t2 T)))
(check-sat) ; sat
(define-fun s1 () Real (/ (to_real (+ a b)) 2.0))
(define-fun s2 () Real (/ (to_real (+ t t2)) 2.0))
(assert (not (and (<= 0.0 s1) (<= s1 s2) (<= s2 (to_real (- T 1))))))
(check-sat) ; unsat
(pop)

; @id core-20
; @say 글자 자리는 모델 입력 폭을 원본으로 옮긴 폭 안이다. stepW = width / T, scale 은 원본 폭 / crop 폭이다
; @src src/ocr/engine.ts | stepW: width / T
; @src src/ocr/engine.ts | stepPx: stepW * ((job.rot === 0 ? job.box.w : job.box.h) / cropW)
; @fp 남는 몫이 시점 절반(적어도 2px 의 원본 폭)이라 오차보다 크다
(push)
(declare-const T Int) (declare-const step Real) (declare-const stepW Real) (declare-const width Real) (declare-const scale Real)
(assert (and (>= T 1) (> width 0.0) (= (* stepW T) width) (> scale 0.0) (<= 0.0 step (to_real (- T 1))) (> stepW 0.0)))
(check-sat) ; sat
(assert (not (and (< (* (+ step 0.5) stepW) width) (=> (< (* (+ step 0.5) stepW) width) (< (* (* (+ step 0.5) stepW) scale) (* width scale))))))
(check-sat) ; unsat
(pop)

; @id core-48
; @say 시점 확률은 0 이상 1.0001 이하다. 그 밖의 값이나 음수 섞인 시점은 1/denom 이 되고, denom 은 가장 큰 값의 몫 1 과 나머지(rest ≥ 0)의 합이다
; @src src/ocr/engine-decode.ts | let raw = v > 1.0001 || v < 0
; @src src/ocr/engine-decode.ts | for (let c = 0; c < C; c++) denom += Math.exp(data[at + c] - v)
; @src src/ocr/engine-decode.ts | v = 1 / denom
; @src src/ocr/engine-decode.ts | confidence: count > 0 ? sum / count : 0
; @fp exp(0) 은 정확히 1 이고 0 이상을 더하면 줄지 않는다
(push)
(declare-const v Real) (declare-const rest Real) (declare-const negative Bool) (declare-const inverse Real) (declare-const sum Real) (declare-const count Int)
(define-fun raw () Bool (or (> v 1.0001) (< v 0.0) negative))
(define-fun p () Real (ite raw inverse v))
(assert (and (>= rest 0.0) (= (* inverse (+ 1.0 rest)) 1.0) (> inverse 0.0)))
; 앞 글자들의 평균이 범위 안이면 하나를 더한 평균도 그렇다
(assert (and (>= count 0) (<= 0.0 sum (* 1.0001 count))))
(check-sat) ; sat
(assert (not (and (<= 0.0 p 1.0001) (<= 0.0 (+ sum p) (* 1.0001 (+ count 1))))))
(check-sat) ; unsat
(pop)

; ─── 읽기 후보 ───

; @id core-51
; @say 접두에 글자 코드로 담은 클래스 번호는 그대로 나오고, 문자열 끝의 뜻(글자 없음 -1, blank 0)과 섞이지 않는다. fromCharCode 는 65536 으로 나눈 나머지를 담는다
; @src src/ocr/ctc-beam.ts | // 접두는 클래스 번호를 글자 코드로 쓴 문자열 (C 는 사전 + 2 라 16비트 안)
; @src src/ocr/ctc-beam.ts | const s = slot(prefix + String.fromCharCode(top[i]))
; @src src/ocr/ctc-beam.ts | const last = prefix ? prefix.charCodeAt(prefix.length - 1) : -1
; @src src/ocr/ctc-beam.ts | if (last > 0) same[1] = logAdd(same[1], pnb + Math.log(prob(last)))
(push)
(declare-const c Int) (declare-const C Int)
(assert (and (<= C 65536) (<= 1 c) (< c C)))
(check-sat) ; sat
(assert (not (and (= (mod c 65536) c) (> (mod c 65536) 0))))
(check-sat) ; unsat
(pop)

; @id core-52
; @say 접두 정렬은 -∞ 끼리의 차(NaN, 정렬이 0 으로 받는다)가 끼어도 약순서다: 뒤집으면 부호가 바뀌고, 앞섬과 같음이 이어진다
; @src src/ocr/ctc-beam.ts | const ranked = [...next].sort((a, b) => logAdd(b[1][0], b[1][1]) - logAdd(a[1][0], a[1][1]))
; @src src/ocr/ctc-beam.ts | a === -Infinity ? b : b === -Infinity ? a :
(push)
(declare-datatypes ((Log 0)) (((zero) (at (value Real)))))
(declare-const a Log) (declare-const b Log) (declare-const c Log)
; 비교 함수의 부호: 음수면 a 가 앞이다. zero 는 확률 0(-∞)이다
(define-fun cmp ((a Log) (b Log)) Int (ite ((_ is zero) a) (ite ((_ is zero) b) 0 1) (ite ((_ is zero) b) (- 1) (ite (= (value a) (value b)) 0 (ite (> (value a) (value b)) (- 1) 1)))))
(check-sat) ; sat
(assert (not (and (= (cmp a b) (- (cmp b a))) (=> (and (<= (cmp a b) 0) (<= (cmp b c) 0)) (<= (cmp a c) 0)) (=> (and (= (cmp a b) 0) (= (cmp b c) 0)) (= (cmp a c) 0)))))
(check-sat) ; unsat
(pop)

; @id core-53
; @say 새 확률 p 를 넣은 뒤에도 top 여덟은 내림차순이고, 밀려난 값과 넣지 않은 값(out)은 남은 어느 것보다 크지 않다. 빈 칸은 0 으로 본다
; @src src/ocr/ctc-beam.ts | if (p < MIN_SYMBOL_PROB || (k === FRAME_TOP_K && p <= topP[k - 1])) continue
; @src src/ocr/ctc-beam.ts | for (; i > 0 && topP[i - 1] < p; i--) { top[i] = top[i - 1]; topP[i] = topP[i - 1] }
; @src src/ocr/ctc-beam.ts | const FRAME_TOP_K = 8
(push)
(declare-fun t (Int) Real) (declare-const p Real) (declare-const out Real)
; 앞에서 p 이상인 칸은 그대로, 처음으로 p 보다 작은 칸이 p, 그 뒤는 한 칸씩 밀린다
(define-fun r ((j Int)) Real (ite (>= (t j) p) (t j) (ite (or (= j 0) (>= (t (- j 1)) p)) p (t (- j 1)))))
(assert (and (>= (t 0) (t 1)) (>= (t 1) (t 2)) (>= (t 2) (t 3)) (>= (t 3) (t 4)) (>= (t 4) (t 5)) (>= (t 5) (t 6)) (>= (t 6) (t 7)) (>= (t 7) 0.0) (<= out (t 7)) (> p 0.0)))
(check-sat) ; sat
(assert (not (and (>= (r 0) (r 1)) (>= (r 1) (r 2)) (>= (r 2) (r 3)) (>= (r 3) (r 4)) (>= (r 4) (r 5)) (>= (r 5) (r 6)) (>= (r 6) (r 7))
  (<= out (r 7)) (<= (lo2r p (t 7)) (r 7))
  (= (+ (r 0) (r 1) (r 2) (r 3) (r 4) (r 5) (r 6) (r 7) (lo2r p (t 7))) (+ (t 0) (t 1) (t 2) (t 3) (t 4) (t 5) (t 6) (t 7) p)))))
(check-sat) ; unsat
(pop)

; ─── 끝남 ───

; @id core-37
; @say 상자 잇기 두 겹 반복은 끝난다: 합치면 상자가 하나 줄고, 아니면 (i, j) 가 앞으로 간다. 0 이상인 fuel 이 걸음마다 준다
; @src src/ocr/row-merge.ts | for (let i = 0; i < out.length; i++) for (let j = 0; j < out.length; j++) {
; @src src/ocr/row-merge.ts | out.splice(second, 1)
; @src src/ocr/row-merge.ts | i = first
(push)
(declare-const cells Int) (declare-const len Int) (declare-const pos Int) (declare-const pos2 Int) (declare-const joined Bool)
; cells 는 처음 상자 수의 제곱, pos 는 훑은 쌍의 차례다
(define-fun fuel ((l Int) (p Int)) Int (- (* l (+ cells 1)) p))
(assert (and (>= cells 1) (>= len 1) (<= 0 pos cells) (<= 0 pos2 cells) (=> joined (>= len 2)) (=> (not joined) (= pos2 (+ pos 1)))))
(check-sat) ; sat
(assert (not (and (< (fuel (ite joined (- len 1) len) pos2) (fuel len pos)) (>= (fuel len pos) 0))))
(check-sat) ; unsat
(pop)

; ─── 건너뛰어도 같은 것 ───

; @id core-75
; @say 지운 crop 을 읽지 않고 넘긴 줄은 읽었어도 원본 crop 이 이긴다. g·k 는 원본과 지운 crop 의 신뢰도이고 s 는 GPU 로 읽은 오차다
; @src src/ocr/page-read.ts | const settled = (r: LineRead | null) => r && r.confidence > 1.005 - KEEP_MARGIN && !/^\s*[가-힣]/.test(r.text)
; @src src/ocr/page-read.ts | const score = (job: LineJob, r: LineRead) => r.confidence - (job.keep ? KEEP_MARGIN : 0)
; @src src/ocr/engine-params.ts | export const KEEP_MARGIN = 0.06
; @src src/ocr/engine.ts | const GPU_SLACK = 0.015
; @src src/ocr/engine-decode.ts | spread += p[t] * (1 - p[t])
; @fp 남는 몫이 0.001 이라 오차보다 크다. spread 는 p(1-p) 의 평균이라 0.25 를 넘지 않는다
(push)
(declare-const g Real) (declare-const cpu Real) (declare-const k Real) (declare-const s Real) (declare-const spread Real)
(assert (and (<= 0.0 spread 0.25) (= s (+ (* 0.015 spread) 0.000002)) (<= (- s) (- g cpu) s) (<= 0.0 k 1.0001) (> g (- 1.005 0.06))))
(check-sat) ; sat
(assert (not (> cpu (- k 0.06))))
(check-sat) ; unsat
(pop)

; @id core-76
; @say GPU 로 읽은 신뢰도 g 를 그대로 쓰는 줄은 줄 신뢰도와 견주는 모든 문턱 t 의 어느 쪽인지가 CPU 와 같다
; @src src/ocr/engine.ts | slack > limit || nearScore(confidence, slack))
; @src src/ocr/engine.ts | slack = approx ? GPU_SLACK * spread + 2e-6 : 0
; @src src/ocr/engine-params.ts | const SCORES = [LOW_MARK_SCORE, DEFAULT_OCR_TUNING.textScore, WEAK_LINE_SCORE, JOIN_SCORE, RETRY_SCORE, TALL_LINE_SCORE]
; @src src/ocr/engine-params.ts | SCORES.some(s => Math.abs(confidence - s) <= slack)
; @fp 문턱에서 slack(2e-6 이상) 넘게 떨어진 값만 남아 오차(1e-15)가 편을 바꾸지 못한다
(push)
(declare-const g Real) (declare-const cpu Real) (declare-const s Real) (declare-const t Real)
(assert (and (<= 0.000002 s 0.003752) (<= (- s) (- g cpu) s) (<= 0.0 g 1.0001)))
(assert (or (= t 0.3) (= t 0.5) (= t 0.75) (= t 0.8) (= t 0.9)))
(assert (not (<= (abs (- g t)) s)))
(check-sat) ; sat
(assert (not (= (>= g t) (>= cpu t))))
(check-sat) ; unsat
(pop)

; @id core-77
; @say softmax 시점에서 0.52 를 넘는 값을 만나 훑기를 멈춰도 가장 큰 글자는 같고, 붙은 시점(close)도 아니다. rest 는 나머지 값의 합이다
; @src src/ocr/engine-decode.ts | for (let c = 1; c < C && !(softmax && v > 0.52); c++) {
; @src src/ocr/engine-decode.ts | if (softmax && v <= next * 1.04) close = true
; @fp float32 확률 1만여 개의 합은 1 에서 0.001 넘게 벗어나지 않는다
(push)
(declare-const v Real) (declare-const other Real) (declare-const rest Real)
(assert (and (> v 0.52) (>= other 0.0) (>= rest other) (<= 0.999 (+ v rest) 1.001)))
(check-sat) ; sat
(assert (not (and (< other v) (> v (* 1.04 other)))))
(check-sat) ; unsat
(pop)

; @id core-78
; @say 돌려 읽기를 중간에 멈춘 각은 끝까지 읽어도 문턱에 못 미친다. sum 은 i 개의 합, rest 는 남은 n - i 개의 합이다
; @src src/ocr/page-read.ts | if (sum + n - i < (need - 0.01) * n) return 0
; @src src/ocr/page-read.ts | sum += r?.confidence ?? 0
; @fp 0.01 이 확률의 넘침(1.0001)과 덧셈 오차보다 크다
(push)
(declare-const n Int) (declare-const i Int) (declare-const sum Real) (declare-const rest Real) (declare-const need Real)
(assert (and (>= n 1) (<= 0 i n) (<= 0.0 rest (* 1.0001 (- n i))) (< (+ sum (- n i)) (* (- need 0.01) n))))
(check-sat) ; sat
(assert (not (< (+ sum rest) (* need n))))
(check-sat) ; unsat
(pop)

; @id core-79
; @say 돌려준 읽기의 오차는 부른 쪽이 받는 상한(limit) 안이다. 넘으면 CPU 로 다시 읽어 0 이 된다
; @src src/ocr/engine.ts | if (!read || ((await read)?.slack ?? 0) > limit) {
; @src src/ocr/engine.ts | if (approx && (!text || steps!.close || slack > limit ||
; @src src/ocr/engine.ts | return this.inferCrop({ rgb, w }, nBest, nAlternatives, 0)
; @src src/ocr/engine.ts | await this.computeLine({ rgb, w, width, full }, !limit)
(push)
(declare-const known Bool) (declare-const kept Real) (declare-const approx Bool) (declare-const fresh Real) (declare-const close Bool) (declare-const empty Bool) (declare-const limit Real)
; 상한이 0 이면 CPU 로만 읽는다(approx 가 아니다). approx 가 아니면 slack 은 0 이다
(assert (and (>= limit 0.0) (>= kept 0.0) (>= fresh 0.0) (=> (= limit 0.0) (not approx)) (=> (not approx) (= fresh 0.0))))
(check-sat) ; sat
(define-fun inferred () Real (ite (and approx (or empty close (> fresh limit))) 0.0 fresh))
(assert (not (<= (ite (or (not known) (> kept limit)) inferred kept) limit)))
(check-sat) ; unsat
(pop)
