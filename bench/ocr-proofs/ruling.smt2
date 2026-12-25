; 괘선(ruling-lines · empty-cell-rescue)과 그 위에서 도는 칸 다시 읽기(stacked-cell-lines), 도형 보호(page-artwork)의 불변조건
; 화소 자리·개수는 정수, 배율이 섞인 값은 실수로 옮긴다. rnd 는 Math.round(x) = floor(x + 0.5), ceil 은 Math.ceil 이다
(define-fun rnd ((x Real)) Int (to_int (+ x 0.5)))
(define-fun ceil ((x Real)) Int (- (to_int (- x))))
(define-fun imin ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun imax ((a Int) (b Int)) Int (ite (> a b) a b))
(define-fun rmin ((a Real) (b Real)) Real (ite (< a b) a b))
(define-fun rmax ((a Real) (b Real)) Real (ite (> a b) a b))

; ─── 휘도와 잉크 ───

; @id ruling-01
; @say 휘도 (77R+150G+29B)>>8 은 0~255 이고, 회색(R=G=B=v)이면 v 다
; @src src/ocr/ruling-lines.ts | l = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
(push)
(declare-const r Int) (declare-const g Int) (declare-const b Int)
(assert (and (<= 0 r 255) (<= 0 g 255) (<= 0 b 255)))
(define-fun l () Int (div (+ (* 77 r) (* 150 g) (* 29 b)) 256))
(check-sat) ; sat
(assert (not (and (<= 0 l 255) (=> (= r g b) (= l r)))))
(check-sat) ; unsat
(pop)

; @id ruling-72
; @say 휘도가 128 보다 어두운 화소는 초록이 219 보다 작다 — 초록만 보고 먼저 거르는 지름길이 잉크를 놓치지 않는다
; @src src/ocr/empty-cell-rescue.ts | const isInk = (rgba: Uint8Array, p: number) => rgba[p + 1] < 219 && rgba[p + 3] >= 128 && rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29 < 128 * 256
(push)
(declare-const r Int) (declare-const g Int) (declare-const b Int)
(assert (and (<= 0 r 255) (<= 0 g 255) (<= 0 b 255) (< (+ (* 77 r) (* 150 g) (* 29 b)) (* 128 256))))
(check-sat) ; sat
(assert (not (< g 219)))
(check-sat) ; unsat
(pop)

; 최빈 휘도: v 칸까지 접었을 때 m 은 255 이거나 255 보다 많은 칸이고, 본 칸 가운데 가장 많으며, 앞에 같은 수가 없다
; @id ruling-04.init
; @say 최빈 휘도를 찾는 고리의 불변식이 첫걸음(0칸, m=255)에서 선다
; @src src/ocr/ruling-lines.ts | const mode = (hist: Uint32Array) => hist.reduce((m, n, v) => n > hist[m] ? v : m, 255)
(define-fun best ((h (Array Int Int)) (v Int) (m Int)) Bool
  (and (or (= m 255) (and (<= 0 m) (< m v) (> (select h m) (select h 255))))
    (forall ((u Int)) (=> (and (<= 0 u) (< u v)) (<= (select h u) (select h m))))
    (forall ((u Int)) (=> (and (<= 0 u) (< u m) (not (= m 255))) (< (select h u) (select h m))))))
(push)
(declare-const h (Array Int Int))
(assert (>= (select h 255) 0))
(check-sat) ; sat
(assert (not (best h 0 255)))
(check-sat) ; unsat
(pop)

; @id ruling-04.step
; @say 한 칸 더 보아도 불변식이 선다 (더 많을 때만 바꾼다)
; @src src/ocr/ruling-lines.ts | const mode = (hist: Uint32Array) => hist.reduce((m, n, v) => n > hist[m] ? v : m, 255)
(push)
(declare-const h (Array Int Int)) (declare-const v Int) (declare-const m Int)
(assert (and (<= 0 v 255) (best h v m)))
(push)
(assert (= h (store ((as const (Array Int Int)) 2) 7 3)))
(check-sat) ; sat
(pop)
(assert (not (best h (+ v 1) (ite (> (select h v) (select h m)) v m))))
(check-sat) ; unsat
(pop)

; @id ruling-04.end
; @say 다 보면 최빈값이다. 같은 수면 255 가 먼저, 그다음은 가장 어두운 휘도다
; @src src/ocr/ruling-lines.ts | const mode = (hist: Uint32Array) => hist.reduce((m, n, v) => n > hist[m] ? v : m, 255)
(push)
(declare-const h (Array Int Int)) (declare-const m Int) (declare-const u Int)
(assert (and (best h 256 m) (<= 0 u 255)))
(push)
(assert (= h (store (store ((as const (Array Int Int)) 2) 7 3) 9 3)))
(check-sat) ; sat
(pop)
(assert (not (and (<= 0 m 255) (<= (select h u) (select h m)) (=> (and (= (select h u) (select h m)) (not (= u m))) (and (not (= u 255)) (or (= m 255) (< m u)))))))
(check-sat) ; unsat
(pop)

; @id ruling-05
; @say 칸 바탕 분위를 찾는 고리는 255 에서 멎고, 잉크로 볼 휘도 상한은 0~220 이다
; @src src/ocr/ruling-lines.ts | for (let seen = h[0]; bg < 255 && seen < cell.length * BG_PERCENTILE;) seen += h[++bg]
; @src src/ocr/ruling-lines.ts | if (luma[p] > Math.max(0, bg - INK_BG_DELTA)) ink[p] = 0
; @src src/ocr/ruling-lines.ts | const INK_BG_DELTA = 35
(push)
(declare-const bg Int) (declare-const more Bool)
(assert (<= 0 bg 255)) ; 불변식 (첫 값 0)
(define-fun next () Int (ite (and more (< bg 255)) (+ bg 1) bg))
(check-sat) ; sat
(assert (not (and (<= 0 next 255) (=> (not (= next bg)) (< (- 255 next) (- 255 bg))) (<= 0 (imax 0 (- bg 35)) 220))))
(check-sat) ; unsat
(pop)

; @id ruling-06
; @say 어두운 쪽을 나눈 네모 칸은 쪽을 빈틈과 겹침 없이 덮는다 — 자리 x 를 품는 칸은 block·⌊x/block⌋ 에서 시작하는 하나뿐이다
; @src src/ocr/ruling-lines.ts | const block = Math.max(8, Math.round(BG_BLOCK_PT * scale))
; @src src/ocr/ruling-lines.ts | for (let y0 = 0; y0 < height; y0 += block) for (let x0 = 0; x0 < width; x0 += block) {
; @src src/ocr/ruling-lines.ts | for (let y = y0; y < Math.min(height, y0 + block); y++) for (let x = x0; x < Math.min(width, x0 + block); x++)
(push)
(declare-const width Int) (declare-const block Int) (declare-const x Int) (declare-const q Int) (declare-const j Int)
(assert (and (>= block 8) (<= 0 x) (< x width) (<= (* q block) x) (< x (+ (* q block) block)))) ; q = ⌊x/block⌋
(define-fun holds ((k Int)) Bool (and (>= k 0) (< (* k block) width) (<= (* k block) x) (< x (imin width (+ (* k block) block)))))
(check-sat) ; sat
(assert (not (and (holds q) (=> (holds j) (= j q)))))
(check-sat) ; unsat
(pop)

; @id ruling-08.row
; @say 자리 번호 견줌 light[k] < (y+r+1)·width 는 그 화소의 행이 y+r 이하라는 뜻이다
; @src src/ocr/ruling-lines.ts | while (light[next] < (y + r + 1) * width) col[light[next++] % width]++
; @src src/ocr/ruling-lines.ts | while (light[last] < (y - r) * width) col[light[last++] % width]--
(push)
(declare-const width Int) (declare-const row Int) (declare-const x Int) (declare-const to Int)
(assert (and (<= 0 x) (< x width) (>= row 0)))
(check-sat) ; sat
(assert (not (= (< (+ (* row width) x) (* to width)) (< row to))))
(check-sat) ; unsat
(pop)

; row(k) = k 번째 옅은 화소의 행(오름차순). 끝낸 고리에서 col 에 더하고 아직 빼지 않은 것은 last ≤ k < next 다
; @id ruling-08.step
; @say 열 합에는 창 [y-r, y+r] 행의 옅은 화소만 하나씩 들어 있고, 다음 화소로 가도 두 손가락은 되돌아갈 일이 없다
; @src src/ocr/ruling-lines.ts | while (light[next] < (y + r + 1) * width) col[light[next++] % width]++
; @src src/ocr/ruling-lines.ts | while (light[last] < (y - r) * width) col[light[last++] % width]--
(declare-fun row (Int) Int)
(define-fun split ((k Int) (to Int)) Bool (forall ((i Int)) (= (< i k) (< (row i) to)))) ; k 앞은 to 행 위, 뒤는 아래
(push)
(declare-const y Int) (declare-const y2 Int) (declare-const r Int) (declare-const next Int) (declare-const last Int) (declare-const next2 Int) (declare-const last2 Int) (declare-const i Int)
(assert (and (>= r 2) (<= 0 y y2) (split next (+ y r 1)) (split last (- y r)) (split next2 (+ y2 r 1)) (split last2 (- y2 r))))
(push)
(assert (forall ((k Int)) (= (row k) k)))
(check-sat) ; sat
(pop)
(assert (not (and (<= last next) (<= next next2) (<= last last2) (= (and (<= last i) (< i next)) (<= (- y r) (row i) (+ y r))))))
(check-sat) ; unsat
(pop)

; ─── 옅은 면 묶기 ───

; @id ruling-10
; @say 면을 훑는 고리는 끝난다: 담을 때마다 묶지 않은 후보(잉크 3)가 하나 줄어, 담은 수가 후보 수를 넘지 못한다
; @src src/ocr/ruling-lines.ts | const visit = (p: number) => { if (ink[p] === 3) { ink[p] = 2; pix.push(p) } }
; @src src/ocr/ruling-lines.ts | for (const p of pix) {
(push)
(declare-const k Int) (declare-const n Int) (declare-const wait Int) (declare-const all Int) (declare-const add Int)
(assert (and (<= 0 k) (< k n) (>= wait 0) (= (+ n wait) all) (<= 0 add 4) (<= add wait))) ; k 번째를 보며 add 개를 더 담는다
(check-sat) ; sat
(assert (not (and (<= (+ k 1) (+ n add)) (= (+ n add (- wait add)) all) (>= (- wait add) 0) (<= 0 (- all (+ k 1))) (< (- all (+ k 1)) (- all k)))))
(check-sat) ; unsat
(pop)

; @id ruling-11
; @say 면의 행은 빈틈없이 이어진다: 담은 화소의 행이 y0~b 이면 다음 화소는 위아래로 한 행 안이라 그대로거나 한 행 늘 뿐이다. 그래서 행마다 lo ≤ hi 가 있다
; @src src/ocr/ruling-lines.ts | for (const seed of flat) {
; @src src/ocr/ruling-lines.ts | lo[i] = Math.min(lo[i] ?? x, x)
; @src src/ocr/ruling-lines.ts | hi[i] = Math.max(hi[i] ?? x, x)
; @src src/ocr/ruling-lines.ts | visit(p - width)
(push)
(declare-const y0 Int) (declare-const b Int) (declare-const y Int) (declare-const n Int) (declare-const i Int)
(assert (and (<= y0 y b) (<= (- y 1) n (+ y 1)) (>= n y0))) ; seed 는 남은 후보 가운데 가장 위 행이라 n ≥ y0
(check-sat) ; sat
(define-fun had ((k Int)) Bool (<= y0 k b))
(assert (not (= (or (had i) (= i n)) (<= y0 i (imax b n)))))
(check-sat) ; unsat
(pop)

; @id ruling-12
; @say 두 음영 칸이 괘선 하나 너머로 맞닿았는지는 견주는 차례와 상관없고, 자기 자신과는 맞닿지 않는다
; @src src/ocr/ruling-lines.ts | const gap = -overlap(a[m], b[m]), p = a[1 - m], q = b[1 - m]
; @src src/ocr/ruling-lines.ts | return gap > 0 && gap <= 3 * r && overlap(p, q) >= Math.min(len(p), len(q)) * 0.5
; @src src/ocr/ruling-lines.ts | const overlap = (a: Span, b: Span) => Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo)
(push)
(declare-datatypes ((Box 0)) (((box (xl Int) (xh Int) (yl Int) (yh Int)))))
(declare-const a Box) (declare-const b Box) (declare-const r Int)
(define-fun ok ((c Box)) Bool (and (<= (xl c) (xh c)) (<= (yl c) (yh c))))
(define-fun ov ((l Int) (h Int) (l2 Int) (h2 Int)) Int (- (imin h h2) (imax l l2)))
(define-fun side ((l Int) (h Int) (l2 Int) (h2 Int) (p Int) (p2 Int) (q Int) (q2 Int)) Bool
  (let ((gap (- (ov l h l2 h2)))) (and (> gap 0) (<= gap (* 3 r)) (>= (* 2 (ov p p2 q q2)) (imin (- p2 p) (- q2 q))))))
(define-fun beside ((a Box) (b Box)) Bool (or (side (xl a) (xh a) (xl b) (xh b) (yl a) (yh a) (yl b) (yh b)) (side (yl a) (yh a) (yl b) (yh b) (xl a) (xh a) (xl b) (xh b))))
(assert (and (ok a) (ok b) (>= r 2)))
(push)
(assert (beside a b))
(check-sat) ; sat
(pop)
(assert (not (and (= (beside a b) (beside b a)) (not (beside a a)))))
(check-sat) ; unsat
(pop)

; ─── 런과 띠 ───

; @id ruling-14
; @say 틈 g 까지 이은 런의 길이는 잉크 c 개로 c+(c-1)g 를 넘지 못한다(조각 하나를 더 이을 때의 한 걸음). 그래서 길이 m 이상인 런에는 잉크가 (m+g)/(g+1) 개 이상 있다
; @src src/ocr/ruling-lines.ts | if (!long && (i === s || seg[i] - seg[i - 1] - 1 <= gap)) continue
; @src src/ocr/ruling-lines.ts | if (seg[i - 1] - seg[s] + 1 >= min
(push)
(declare-const g Int) (declare-const m Int) (declare-const c Int) (declare-const l Int) (declare-const p Int) (declare-const e Int)
(assert (and (>= g 0) (>= m 1) (>= c 1) (<= l (+ c (* (- c 1) g))) (>= p 1) (<= 0 e g)))
(check-sat) ; sat
(assert (not (and (<= (+ l e p) (+ c p (* (+ c p (- 1)) g))) (=> (>= l m) (>= (* c (+ g 1)) (+ m g))))))
(check-sat) ; unsat
(pop)

; @id ruling-16
; @say 점선은 조각이 8개 이상일 때만 간격을 잰다 — 가운데값을 고를 목록은 언제나 7개 이상이고 첨자가 목록 안이다
; @src src/ocr/ruling-lines.ts | for (; i < c.length; i += 2) gaps.push(c[i] - c[i - back])
; @src src/ocr/ruling-lines.ts | return c.length >= DOT_MIN_COUNT * 2 && (typical(2, 2) <= maxPeriod || typical(1, 1) + 1 >= 1.5 * (typical(2, 1) - 1))
; @src src/ocr/ruling-lines.ts | const DOT_MIN_COUNT = 8
(push)
(declare-const n Int) (declare-const from Int) (declare-const back Int)
(assert (and (>= (* 2 n) 16) (or (and (= from 2) (= back 2)) (and (= from 1) (= back 1)) (and (= from 2) (= back 1)))))
(define-fun gaps () Int (div (+ (- (* 2 n) from) 1) 2)) ; from 부터 둘씩
(check-sat) ; sat
(assert (not (and (>= gaps 7) (>= (- from back) 0) (< (+ from (* 2 (- gaps 1))) (* 2 n)) (< (div gaps 2) gaps))))
(check-sat) ; unsat
(pop)

; @id ruling-17
; @say 한 줄을 보고 나면 열린 띠의 마지막 줄(first+줄 수-1)은 언제나 그 줄이다. 줄을 건너뛴 띠는 남지 않는다
; @src src/ocr/ruling-lines.ts | if (!run) { close(b); return false }
; @src src/ocr/ruling-lines.ts | b.runs.push(run)
; @src src/ocr/ruling-lines.ts | open.push(...runs.map(r => ({ ...r, first: line, runs: [r] })))
; @src src/ocr/ruling-lines.ts | const height = b.runs.length, span = len(b) + 1, last = b.first + height - 1
(push)
(declare-const line Int) (declare-const first Int) (declare-const n Int) (declare-const found Bool) (declare-const new Bool)
(assert (and (>= line 1) (>= first 0) (>= n 1) (= (+ first n -1) (- line 1)))) ; 앞 줄까지의 불변식
(check-sat) ; sat
(assert (not (and (=> found (= (+ first (+ n 1) -1) line)) (=> new (= (+ line 1 -1) line)))))
(check-sat) ; unsat
(pop)

; @id ruling-18
; @say 런 하나는 띠 하나에만 들어간다: 남은 런에서 골라 바로 빼고, 끝까지 남은 런은 새 띠가 된다
; @src src/ocr/ruling-lines.ts | const run = runs.find(r => {
; @src src/ocr/ruling-lines.ts | runs.splice(runs.indexOf(run), 1)
; @src src/ocr/ruling-lines.ts | open.push(...runs.map(r => ({ ...r, first: line, runs: [r] })))
(push)
(declare-const left Bool) (declare-const owners Int) (declare-const picked Bool)
(assert (and (= (+ owners (ite left 1 0)) 1) (=> picked left))) ; 고르는 것은 남은 런뿐
(define-fun left2 () Bool (and left (not picked)))
(define-fun owners2 () Int (+ owners (ite picked 1 0)))
(check-sat) ; sat
(assert (not (and (= (+ owners2 (ite left2 1 0)) 1) (= (ite left2 (+ owners2 1) owners2) 1))))
(check-sat) ; unsat
(pop)

; @id ruling-19.step
; @say 띠 넓이는 폭×줄 수를 넘지 않는다 — 줄이 하나 늘고 폭이 넓어져도 선다
; @src src/ocr/ruling-lines.ts | b.lo = Math.min(b.lo, run.lo)
; @src src/ocr/ruling-lines.ts | b.hi = Math.max(b.hi, run.hi)
(push)
(declare-const area Int) (declare-const n Int) (declare-const s Int) (declare-const s2 Int) (declare-const run Int)
(assert (and (>= n 1) (>= s 1) (>= s2 s) (<= 1 run s2) (<= n area (* s n))))
(check-sat) ; sat
(assert (not (<= (+ n 1) (+ area run) (* s2 (+ n 1)))))
(check-sat) ; unsat
(pop)

; @id ruling-19.end
; @say 그래서 기운 선의 두께(넓이÷폭 올림)는 1 이상이고 띠 높이를 넘지 않는다
; @src src/ocr/ruling-lines.ts | const thick = sloped ? Math.ceil(b.runs.reduce((n, r) => n + len(r) + 1, 0) / span) : height
(push)
(declare-const area Int) (declare-const n Int) (declare-const s Int) (declare-const t Int)
(assert (and (>= n 1) (>= s 1) (<= n area (* s n)) (>= (* t s) area) (< (* (- t 1) s) area))) ; t = ⌈area/s⌉
(check-sat) ; sat
(assert (not (<= 1 t n)))
(check-sat) ; unsat
(pop)

; @id ruling-20
; @say 띠에서 나온 선은 쪽 안에 있고 두께가 1~상한이며, 최소 길이가 2 이상이면 두 끝이 다르다
; @src src/ocr/ruling-lines.ts | out.push({ at: (b.first + last) / 2, lo: b.lo, hi: b.hi, thick })
; @src src/ocr/ruling-lines.ts | if (thick <= maxThick &&
; @src src/ocr/ruling-lines.ts | if (seg[i - 1] - seg[s] + 1 >= min
(push)
(declare-const first Int) (declare-const last Int) (declare-const lines Int) (declare-const lo Int) (declare-const hi Int) (declare-const span Int) (declare-const t Int) (declare-const max Int) (declare-const min Int)
(assert (and (<= 0 first last) (< last lines) (<= 0 lo hi) (< hi span) (<= 1 t (+ (- last first) 1)) (<= t max) (>= (+ (- hi lo) 1) min)))
(define-fun at () Real (/ (to_real (+ first last)) 2.0))
(check-sat) ; sat
(assert (not (and (<= 0.0 at (to_real (- lines 1))) (<= 1 t max) (=> (>= min 2) (< lo hi)))))
(check-sat) ; unsat
(pop)

; @id ruling-23
; @say 칠한 칸 속인지 보는 두 행은 괘선에서 위아래로 똑같이 떨어져 있다. 높이만큼 두꺼운 선이면 first-2 와 last+2 다
; @src src/ocr/ruling-lines.ts | const above = Math.ceil(h.at - h.thick / 2) - 2, below = Math.floor(h.at + h.thick / 2) + 2
(push)
(declare-const first Int) (declare-const last Int) (declare-const t Int)
(assert (and (<= 0 first last) (<= 1 t (+ (- last first) 1))))
(define-fun at () Real (/ (to_real (+ first last)) 2.0))
(define-fun above () Int (- (ceil (- at (/ (to_real t) 2.0))) 2))
(define-fun below () Int (+ (to_int (+ at (/ (to_real t) 2.0))) 2))
(check-sat) ; sat
(assert (not (and (= (- at (to_real above)) (- (to_real below) at)) (=> (= t (+ (- last first) 1)) (and (= above (- first 2)) (= below (+ last 2)))))))
(check-sat) ; unsat
(pop)

; @id ruling-24
; @say 칸 구분선 양옆은 같은 거리에서 잰다: 가장 가까운 열이 왼쪽은 first-2, 오른쪽은 last+2 다. 뒤집은 쪽에서도 그 열이 그대로 뒤집힌다
; @src src/ocr/ruling-lines.ts | const column = (at: number, dir: number) => dir * Math.round(dir * at)
; @src src/ocr/ruling-lines.ts | if (ink[y * width + column(v.at, dir) + dir * d]) n++
; @src src/ocr/ruling-lines.ts | const half = Math.ceil(v.thick / 2) + 1
(push)
(declare-const first Int) (declare-const last Int) (declare-const width Int)
(assert (and (<= 0 first last) (< last width)))
(define-fun at () Real (/ (to_real (+ first last)) 2.0))
(define-fun half () Int (+ (ceil (/ (to_real (+ (- last first) 1)) 2.0)) 1))
(define-fun column ((v Real) (dir Int)) Int (* dir (rnd (* (to_real dir) v))))
(check-sat) ; sat
(assert (not (and (= (- (column at (- 1)) half) (- first 2)) (= (+ (column at 1) half) (+ last 2))
  (= (column (- (to_real (- width 1)) at) 1) (- width 1 (column at (- 1)))))))
(check-sat) ; unsat
(pop)

; ─── 옅은 세로선 늘이기 ───

; @id ruling-28
; @say 늘이는 고리는 한 방향으로만 가서 끝나고, 늘인 끝은 쪽 안이며 원래 끝보다 안쪽으로 오지 않는다
; @src src/ocr/ruling-lines.ts | for (let y = to + dir, gap = 0; y >= 0 && y < height && gap <= GAP_TOL_PX; y += dir) {
; @src src/ocr/ruling-lines.ts | if (faint) { to = y; gap = 0 } else if (!cross) gap++
(push)
(declare-const h Int) (declare-const y Int) (declare-const to Int) (declare-const end Int) (declare-const dir Int) (declare-const faint Bool)
(assert (and (or (= dir 1) (= dir (- 1))) (<= 0 end) (< end h) (<= 0 to) (< to h) (>= (* dir (- to end)) 0) (> (* dir (- y to)) 0) (<= 0 y) (< y h)))
(define-fun to2 () Int (ite faint y to))
(define-fun left ((p Int)) Int (ite (= dir 1) (- h p) (+ p 1))) ; 남은 행 수
(check-sat) ; sat
(assert (not (and (<= 0 to2) (< to2 h) (>= (* dir (- to2 end)) 0) (> (* dir (- (+ y dir) to2)) 0) (< (left (+ y dir)) (left y)) (>= (left (+ y dir)) 0))))
(check-sat) ; unsat
(pop)

; @id ruling-29
; @say 옅은 선 판정이 보는 열 q-3·q·q+3 은 모두 같은 행 안이다
; @src src/ocr/ruling-lines.ts | for (let q = Math.max(3, x - 1); q <= Math.min(width - 4, x + 1); q++) {
(push)
(declare-const width Int) (declare-const x Int) (declare-const q Int)
(assert (and (<= 0 x) (< x width) (<= (imax 3 (- x 1)) q (imin (- width 4) (+ x 1)))))
(check-sat) ; sat
(assert (not (and (<= 0 (- q 3)) (< (+ q 3) width))))
(check-sat) ; unsat
(pop)

; @id ruling-31
; @say 표 틀은 32개를 넘지 않는다. 옅은 괘선을 더하는 고리는 틀을 늘리지 않아 끝난다
; @src src/ocr/ruling-lines.ts | if (frames.length >= MAX_FRAMES || !same(a, b)) continue
; @src src/ocr/ruling-lines.ts | if (frames.length >= MAX_FRAMES) break
; @src src/ocr/ruling-lines.ts | const MAX_FRAMES = 32
; @src src/ocr/ruling-lines.ts | for (const f of frames) {
(push)
(declare-const n Int) (declare-const add Bool)
(assert (<= 0 n 32))
(define-fun n2 () Int (ite (and (< n 32) add) (+ n 1) n)) ; 두 고리 모두 한 바퀴에 많아야 하나
(check-sat) ; sat
(assert (not (<= 0 n2 32)))
(check-sat) ; unsat
(pop)

; @id ruling-36
; @say 채움 변을 쪽 화소로 되돌린 자리는 쪽 안이고 순서가 바뀌지 않는다
; @src src/ocr/ruling-lines.ts | const c = (v: number) => v * k + (k - 1) / 2
; @src src/ocr/ruling-lines.ts | w = Math.floor(width / k), h = Math.floor(height / k)
(push)
(declare-const v Real) (declare-const u Real) (declare-const k Int) (declare-const w Int) (declare-const width Int)
(assert (and (>= k 1) (<= (* w k) width) (<= 0.0 v u (to_real (- w 1)))))
(define-fun c ((a Real)) Real (+ (* a (to_real k)) (/ (to_real (- k 1)) 2.0)))
(check-sat) ; sat
(assert (not (and (>= (c v) 0.0) (<= (c u) (to_real (- width 1))) (=> (< v u) (< (c v) (c u))))))
(check-sat) ; unsat
(pop)

; @id ruling-37
; @say PDF 좌표로 옮긴 선은 왼쪽→오른쪽, 아래→위이고 0 보다 위, 쪽 높이 안이다
; @src src/ocr/ruling-lines.ts | ({ x1: x1 / scale, y1: pdfHeight - y1 / scale, x2: x2 / scale, y2: pdfHeight - y2 / scale, lineWidth: thick / scale })
; @src src/ocr/ruling-lines.ts | return toPt(x, Math.max(s.y1, s.y2), x, Math.min(s.y1, s.y2), s.thicknessPx)
; @fp 나누기와 빼기의 반올림은 순서를 뒤집지 않는다. 0 까지의 여유는 1/scale 이라 반올림 오차(쪽 높이의 2^-52)보다 크다
(push)
(declare-const p Real) (declare-const height Real) (declare-const a Real) (declare-const b Real) ; p = 1/scale
(assert (and (> p 0.0) (>= height 1.0) (<= 0.0 a b (- height 1.0))))
(define-fun y ((v Real)) Real (- (* height p) (* v p)))
(check-sat) ; sat
(assert (not (and (<= (* a p) (* b p)) (<= (y b) (y a)) (> (y b) 0.0) (<= (y a) (* height p)))))
(check-sat) ; unsat
(pop)

; ─── 빈 칸 다시 읽기 ───

; @id ruling-38
; @say 다시 읽을 칸은 정수 자리이고 쪽 안이며 가로세로 8 이상이다
; @src src/ocr/empty-cell-rescue.ts | const x = Math.ceil(x1 + inset(vs, x1, 1, y1, y2)), w = Math.floor(x2 - inset(vs, x2, -1, y1, y2)) - x
; @src src/ocr/empty-cell-rescue.ts | if (w >= 8 && h >= 8) cells.push({ x1, y1, x, y, w, h })
; @src src/ocr/empty-cell-rescue.ts | Math.max(d, (r.at - at) * dir + r.half + dir / 2) : d, INSET)
; @src src/ocr/empty-cell-rescue.ts | const INSET = 4
(push)
(declare-const x1 Real) (declare-const x2 Real) (declare-const d Real) (declare-const e Real) (declare-const width Int)
(assert (and (<= 0.0 x1 x2 (to_real (- width 1))) (>= d 4.0) (>= e 4.0)))
(define-fun x () Int (ceil (+ x1 d)))
(define-fun w () Int (- (to_int (- x2 e)) x))
(assert (>= w 8))
(check-sat) ; sat
(assert (not (and (>= x 4) (<= (+ x w) (- width 5)))))
(check-sat) ; unsat
(pop)

; @id ruling-39
; @say 가로선을 훑는 고리는 끝나고, 한 열에서 본 구간 [ys[i], ys[k]) 은 끝과 시작이 맞닿아 겹치지 않는다
; @src src/ocr/empty-cell-rescue.ts | for (let i = 0, k = 1; k < ys.length; i = k++) {
; @src src/ocr/empty-cell-rescue.ts | while (k + 1 < ys.length && !drawn(hs, ys[k], x1, x2)) k++
(push)
(declare-const n Int) (declare-const i Int) (declare-const k Int) (declare-const k2 Int)
(assert (and (<= 0 i) (< i k) (< k n) (<= k k2) (< k2 n))) ; k2 = 안쪽 고리가 멈춘 자리
(check-sat) ; sat
(assert (not (and (< i k2) (< (- n (+ k2 1)) (- n k)) (=> (< k2 n) (>= (- n (+ k2 1)) 0)) (< k2 (+ k2 1)))))
(check-sat) ; unsat
(pop)

; @id ruling-40
; @say 겹선을 하나로 묶은 자리는 3px 넘게 떨어져 커지고, 묶인 선은 대표보다 0~3px 뒤다 (줄지은 자리를 하나씩 볼 때의 한 걸음)
; @src src/ocr/empty-cell-rescue.ts | .sort((a, b) => a - b).reduce<number[]>((out, v) => v - out[out.length - 1] <= TOL ? out : [...out, v], [])
; @src src/ocr/empty-cell-rescue.ts | const TOL = 3
(push)
(declare-const top Real) (declare-const seen Real) (declare-const v Real)
(assert (and (<= 0.0 (- seen top) 3.0) (>= v seen))) ; top = 마지막 대표, seen = 바로 앞에 본 자리
(define-fun top2 () Real (ite (<= (- v top) 3.0) top v))
(check-sat) ; sat
(assert (not (and (<= 0.0 (- v top2) 3.0) (or (= top2 top) (> (- top2 top) 3.0)))))
(check-sat) ; unsat
(pop)

; @id ruling-41
; @say 칸 안쪽에는 겹선·굵은 괘선의 잉크가 없다. 두께 8px 까지의 홑선이면 여백은 늘 4px 그대로다
; @src src/ocr/empty-cell-rescue.ts | rules.reduce((d, r) => Math.abs(r.at - at) <= TOL && r.lo < hi - INSET && r.hi > lo + INSET ? Math.max(d, (r.at - at) * dir + r.half + dir / 2) : d, INSET)
; @src src/ocr/empty-cell-rescue.ts | half: h.thicknessPx / 2
(push)
(declare-const rep Real) (declare-const first Int) (declare-const last Int) (declare-const d Real) (declare-const e Real)
(define-fun at () Real (/ (to_real (+ first last)) 2.0))
(define-fun half () Real (/ (to_real (+ (- last first) 1)) 2.0))
(define-fun need ((dir Real)) Real (+ (* (- at rep) dir) half (/ dir 2.0)))
(assert (and (<= 0 first last) (<= 0.0 rep) (<= (- 3.0) (- at rep) 3.0) (>= d (rmax 4.0 (need 1.0))) (>= e (rmax 4.0 (need (- 1.0)))))) ; rep = 겹선의 대표 자리, d·e = 아래쪽·위쪽 칸까지의 여백
(check-sat) ; sat
(assert (not (and (> (ceil (+ rep d)) last) (<= (to_int (- rep e)) first)
  (=> (and (= rep at) (<= (- last first) 7)) (and (= (ceil (+ rep (rmax 4.0 (need 1.0)))) (ceil (+ rep 4.0))) (= (to_int (- rep (rmax 4.0 (need (- 1.0))))) (to_int (- rep 4.0))))))))
(check-sat) ; unsat
(pop)

; @id ruling-42.keep
; @say 표마다 열을 갈라도 전에 읽던 칸은 그대로다: 칸을 닫은 왼·오른 세로선은 윗변 가로선에 함께 닿아 한 표이고, 이웃한 두 열 자리 사이에는 다른 세로선이 없다
; @src src/ocr/empty-cell-rescue.ts | v.at >= h.lo - TOL * 2 && v.at <= h.hi + TOL * 2 && h.at >= v.lo - TOL * 2 && h.at <= v.hi + TOL * 2
; @src src/ocr/empty-cell-rescue.ts | rules.some(r => Math.abs(r.at - at) <= TOL && r.lo <= lo + TOL && r.hi >= hi - TOL)
; @src src/ocr/empty-cell-rescue.ts | if (vs.some(v => v.at > x1 + TOL && v.at < x2 && v.lo < y2 - TOL && v.hi > y1 + TOL)) continue
(push)
(declare-datatypes ((Rule 0)) (((rule (at Real) (lo Real) (hi Real)))))
(declare-const x1 Real) (declare-const x2 Real) (declare-const y1 Real) (declare-const y2 Real)
(declare-const l Rule) (declare-const r Rule) (declare-const h Rule) (declare-const v Rule) (declare-const rep Real)
(define-fun drawn ((r Rule) (a Real) (from Real) (to Real)) Bool (and (<= (- 3.0) (- (at r) a) 3.0) (<= (lo r) (+ from 3.0)) (>= (hi r) (- to 3.0))))
(define-fun meets ((v Rule) (h Rule)) Bool (and (>= (at v) (- (lo h) 6.0)) (<= (at v) (+ (hi h) 6.0)) (>= (at h) (- (lo v) 6.0)) (<= (at h) (+ (hi v) 6.0))))
(assert (and (>= (- x2 x1) 20.0) (>= (- y2 y1) 16.0) (drawn l x1 y1 y2) (drawn r x2 y1 y2) (drawn h y1 x1 x2)))
(assert (and (<= rep (at v) (+ rep 3.0)) (or (<= rep x1) (>= rep x2)))) ; 다른 세로선 v 의 대표 자리는 x1·x2 사이에 없다
(check-sat) ; sat
(assert (not (and (meets l h) (meets r h) (not (and (> (at v) (+ x1 3.0)) (< (at v) x2))))))
(check-sat) ; unsat
(pop)

; @id ruling-43.cap
; @say 다시 읽는 칸은 60개를 넘지 않는다
; @src src/ocr/empty-cell-rescue.ts | let left = MAX_CELLS
; @src src/ocr/empty-cell-rescue.ts | if (!left) break
; @src src/ocr/empty-cell-rescue.ts | left--
; @src src/ocr/empty-cell-rescue.ts | const MAX_CELLS = 60
(push)
(declare-const left Int) (declare-const asked Int)
(assert (and (= (+ left asked) 60) (>= left 0) (not (= left 0))))
(check-sat) ; sat
(assert (not (and (= (+ (- left 1) (+ asked 1)) 60) (>= (- left 1) 0) (<= (+ asked 1) 60))))
(check-sat) ; unsat
(pop)

; @id ruling-43.apart
; @say 한 표에서 이웃한 열 구간, 한 열에서 이웃한 행 구간의 칸 안쪽은 겹치지 않는다
; @src src/ocr/empty-cell-rescue.ts | const x1 = own[j], x2 = own[j + 1]
; @src src/ocr/empty-cell-rescue.ts | const y = Math.ceil(y1 + inset(hs, y1, 1, x1, x2)), h = Math.floor(y2 - inset(hs, y2, -1, x1, x2)) - y
(push)
(declare-const a Real) (declare-const b Real) (declare-const d Real) (declare-const e Real)
(assert (and (<= a b) (>= d 4.0) (>= e 4.0))) ; 앞 칸은 a 에서 끝나고 뒤 칸은 b 에서 시작한다
(check-sat) ; sat
(assert (not (< (to_int (- a e)) (ceil (+ b d)))))
(check-sat) ; unsat
(pop)

; @id ruling-43.tables
; @say 서로 다른 표에서 받은 두 칸도 겹치지 않는다 — 한 가로선에 함께 닿으면 한 표이고, 안을 지나는 세로선이 있으면 칸이 아니다
; @src src/ocr/empty-cell-rescue.ts | if (vs.some(v => v.at > x1 + TOL && v.at < x2 && v.lo < y2 - TOL && v.hi > y1 + TOL)) continue
; @src src/ocr/empty-cell-rescue.ts | if (![y1, y2].every(at => drawn(hs, at, x1, x2)) || ![x1, x2].every(at => drawn(table, at, y1, y2))) continue
; @src src/ocr/empty-cell-rescue.ts | if (met.length > 1) tables = [...tables.filter(t => !met.includes(t)), met.flat()]
(push)
(declare-datatypes ((Rule 0)) (((rule (at Real) (lo Real) (hi Real)))))
(declare-datatypes ((Cell 0)) (((cell (x1 Real) (x2 Real) (y1 Real) (y2 Real) (left Rule) (right Rule) (top Rule) (foot Rule)))))
(declare-const a Cell) (declare-const c Cell)
(define-fun drawn ((r Rule) (p Real) (from Real) (to Real)) Bool (and (<= (- 3.0) (- (at r) p) 3.0) (<= (lo r) (+ from 3.0)) (>= (hi r) (- to 3.0)) (<= (lo r) (hi r))))
(define-fun closed ((c Cell)) Bool (and (>= (- (x2 c) (x1 c)) 20.0) (>= (- (y2 c) (y1 c)) 16.0) (drawn (left c) (x1 c) (y1 c) (y2 c)) (drawn (right c) (x2 c) (y1 c) (y2 c)) (drawn (top c) (y1 c) (x1 c) (x2 c)) (drawn (foot c) (y2 c) (x1 c) (x2 c))))
(define-fun meets ((v Rule) (h Rule)) Bool (and (>= (at v) (- (lo h) 6.0)) (<= (at v) (+ (hi h) 6.0)) (>= (at h) (- (lo v) 6.0)) (<= (at h) (+ (hi v) 6.0))))
(define-fun joined ((a Cell) (c Cell)) Bool (or (meets (left a) (top c)) (meets (right a) (top c)) (meets (left a) (foot c)) (meets (right a) (foot c))))
(define-fun through ((v Rule) (c Cell)) Bool (and (> (at v) (+ (x1 c) 3.0)) (< (at v) (x2 c)) (< (lo v) (- (y2 c) 3.0)) (> (hi v) (+ (y1 c) 3.0))))
(define-fun whole ((c Cell) (o Cell)) Bool (not (or (through (left o) c) (through (right o) c))))
(define-fun cuts ((p Real) (q Real)) Bool (or (= p q) (> (- p q) 3.0) (> (- q p) 3.0))) ; 묶은 자리끼리는 같거나 3 넘게 떨어진다 (ruling-40)
(assert (and (closed a) (closed c) (not (joined a c)) (not (joined c a)) (whole a c) (whole c a)))
(assert (and (cuts (x1 a) (x1 c)) (cuts (x2 a) (x2 c)) (cuts (x1 a) (x2 c)) (cuts (x2 a) (x1 c)) (cuts (y1 a) (y1 c)) (cuts (y2 a) (y2 c)) (cuts (y1 a) (y2 c)) (cuts (y2 a) (y1 c))))
(check-sat) ; sat
(assert (and (< (+ (x1 a) 4.0) (- (x2 c) 4.0)) (< (+ (x1 c) 4.0) (- (x2 a) 4.0)) (< (+ (y1 a) 4.0) (- (y2 c) 4.0)) (< (+ (y1 c) 4.0) (- (y2 a) 4.0))))
(check-sat) ; unsat
(pop)

; @id ruling-44
; @say 칸을 옮겨 담는 줄은 원본과 새 그림 모두 배열 안이고 길이가 같다
; @src src/ocr/empty-cell-rescue.ts | for (let r = 0; r < h; r++) crop.set(rgba.subarray(((y + r) * width + x) * 4, ((y + r) * width + x + w) * 4), ((r + PAD) * cropW + PAD) * 4)
; @src src/ocr/empty-cell-rescue.ts | const cropW = w + PAD * 2, cropH = h + PAD * 2, crop = new Uint8Array(cropW * cropH * 4).fill(255)
; @src src/ocr/empty-cell-rescue.ts | const PAD = 16
(push)
(declare-const x Int) (declare-const y Int) (declare-const w Int) (declare-const h Int) (declare-const width Int) (declare-const height Int) (declare-const r Int)
(assert (and (<= 0 x) (<= 0 y) (> w 0) (> h 0) (<= (+ x w) width) (<= (+ y h) height) (<= 0 r) (< r h)))
(define-fun cw () Int (+ w 32))
(check-sat) ; sat
(assert (not (and (<= 0 (+ (* (+ y r) width) x)) (<= (+ (* (+ y r) width) x w) (* width height)) (<= 0 (+ (* (+ r 16) cw) 16)) (<= (+ (* (+ r 16) cw) 16 w) (* cw (+ h 32))))))
(check-sat) ; unsat
(pop)

; @id ruling-45
; @say 되돌린 글 상자는 언제나 쪽 안이고, 쪽 안에 들던 상자는 그대로다
; @src src/ocr/empty-cell-rescue.ts | const from = Math.min(end, Math.max(0, at))
; @src src/ocr/empty-cell-rescue.ts | return [from, Math.max(0, Math.min(size + Math.min(0, at), end - from))]
; @fp 쪽 안에 들던 상자는 size + 0 이라 반올림이 끼지 않는다
(push)
(declare-const at Real) (declare-const size Real) (declare-const end Real)
(assert (and (>= size 0.0) (> end 0.0)))
(define-fun from () Real (rmin end (rmax 0.0 at)))
(define-fun len () Real (rmax 0.0 (rmin (+ size (rmin 0.0 at)) (- end from))))
(check-sat) ; sat
(assert (not (and (>= from 0.0) (>= len 0.0) (<= (+ from len) end) (=> (and (>= at 0.0) (<= (+ at size) end)) (and (= from at) (= len size))))))
(check-sat) ; unsat
(pop)

; ─── 쌓인 줄 다시 읽기 ───

; @id ruling-47
; @say 세로선이 왼쪽부터 놓여 있어, 폭이 상한을 넘은 자리에서 멈춰도 더 볼 짝이 없다
; @src src/ocr/stacked-cell-lines.ts | if (x2 - x1 > lineH * NARROW + 8) break
; @src src/ocr/stacked-cell-lines.ts | .sort((a, b) => a.at - b.at)
(push)
(declare-const x1 Real) (declare-const x2 Real) (declare-const later Real) (declare-const cap Real)
(assert (and (>= later x2) (> (- x2 x1) cap)))
(check-sat) ; sat
(assert (not (> (- later x1) cap)))
(check-sat) ; unsat
(pop)

; @id ruling-48
; @say 좁은 상자는 정수 자리이고 쪽 안이며 폭 10·높이 8 이상이라 빈 조각이 나오지 않는다
; @src src/ocr/stacked-cell-lines.ts | x = Math.ceil(x1 + INSET), y = Math.ceil(y1 + INSET), w = Math.floor(x2 - INSET) - x, h = Math.floor(y2 - INSET) - y
; @src src/ocr/stacked-cell-lines.ts | if (x2 - x1 < 20 || bottom - top < lineH * TWO_LINES) continue
; @src src/ocr/stacked-cell-lines.ts | if (y2 - y1 >= lineH * TWO_LINES && h >= 8 &&
; @src src/ocr/stacked-cell-lines.ts | const INSET = 4
(push)
(declare-const x1 Real) (declare-const x2 Real) (declare-const width Int)
(assert (and (<= 0.0 x1) (<= x2 (to_real (- width 1))) (>= (- x2 x1) 20.0)))
(define-fun x () Int (ceil (+ x1 4.0)))
(define-fun w () Int (- (to_int (- x2 4.0)) x))
(check-sat) ; sat
(assert (not (and (>= x 4) (>= w 10) (<= (+ x w) (- width 5)))))
(check-sat) ; unsat
(pop)

; @id ruling-49
; @say 한 줄 높이의 1.5배를 넘는 띠는 2~4 줄로 가른다 (한 줄로 가르는 일은 없다)
; @src src/ocr/stacked-cell-lines.ts | if (h <= lineH * 1.5) return [band]
; @src src/ocr/stacked-cell-lines.ts | Math.min(4, Math.round(h / lineH))
; @fp h > lineH·1.5 이면 나눈 값은 반올림해도 1.5 이상이고 Math.round(1.5) 는 2 다
(push)
(declare-const ratio Real) ; h ÷ lineH
(assert (>= ratio 1.5))
(check-sat) ; sat
(assert (not (<= 2 (imin 4 (rnd ratio)) 4)))
(check-sat) ; unsat
(pop)

; @id ruling-51
; @say 이웃한 두 띠를 넓힌 상자는 겹치지 않고, 넓힌 상자는 칸 상자 안이다
; @src src/ocr/crop.ts | const upGap = i > 0 ? (y0 - bands[i - 1].y1) / 2 : y0
; @src src/ocr/crop.ts | const downGap = i < bands.length - 1 ? (bands[i + 1].y0 - y1) / 2 : b.h - y1
; @src src/ocr/crop.ts | const top = Math.max(0, Math.round(b.y + y0 - Math.min(bh * 0.2, upGap)))
; @src src/ocr/crop.ts | const bot = Math.min(pageH, Math.round(b.y + y1 + Math.min(bh * 0.2, downGap)))
; @fp 두 띠 사이 틈의 절반은 .5 단위라 반올림 없이 같은 값이고, 거기서 멀어지는 쪽으로만 틀린다
(push)
(declare-const by Int) (declare-const bh Int) (declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int) (declare-const u Real) (declare-const d Real)
(assert (and (>= by 0) (<= 0 a0) (< a0 a1) (<= a1 b0) (< b0 b1) (<= b1 bh)))
(define-fun mid () Real (/ (to_real (- b0 a1)) 2.0))
(assert (and (= u (rmin (* 0.2 (to_real (- a1 a0))) (to_real a0))) (= d (rmin (* 0.2 (to_real (- b1 b0))) (to_real (- bh b1))))))
(define-fun lower () Int (rnd (+ (to_real (+ by a1)) (rmin (* 0.2 (to_real (- a1 a0))) mid)))) ; 윗띠 아래끝
(define-fun upper () Int (rnd (- (to_real (+ by b0)) (rmin (* 0.2 (to_real (- b1 b0))) mid)))) ; 아랫띠 위끝
(check-sat) ; sat
(assert (not (and (<= lower upper) (>= (rnd (- (to_real (+ by a0)) u)) by) (<= (rnd (+ (to_real (+ by b1)) d)) (+ by bh)))))
(check-sat) ; unsat
(pop)

; @id ruling-53
; @say 가장 가까운 줄을 고를 목록은 비지 않는다: 띠가 둘 이상이고 상자 수가 띠 수와 같을 때만, 읽은 줄이 둘 이상일 때만 고른다
; @src src/ocr/stacked-cell-lines.ts | if (bands.length < Math.max(2, rows) ||
; @src src/ocr/stacked-cell-lines.ts | if (lines.length !== bands.length || had.some(it => {
; @src src/ocr/stacked-cell-lines.ts | if (read.length < Math.max(2, rows) ||
(push)
(declare-const bands Int) (declare-const lines Int) (declare-const read Int) (declare-const rows Int)
(assert (and (>= rows 0) (not (< bands (imax 2 rows))) (= lines bands) (not (< read (imax 2 rows)))))
(check-sat) ; sat
(assert (not (and (>= lines 2) (>= read 2))))
(check-sat) ; unsat
(pop)

; ─── 도형 단면과 보호 ───

; @id ruling-58
; @say 단면 교점을 셈할 때 나누는 b-a 는 0 이 아니다 — 두 끝이 같으면 고리가 돌지 않는다
; @src src/ocr/page-artwork.ts | for (let i = Math.ceil(Math.min(a, b) - 0.5); i + 0.5 < Math.max(a, b); i++) {
(push)
(declare-const a Real) (declare-const b Real) (declare-const i Int)
(assert (and (>= i (ceil (- (rmin a b) 0.5))) (< (+ (to_real i) 0.5) (rmax a b))))
(check-sat) ; sat
(assert (= a b))
(check-sat) ; unsat
(pop)

; @id ruling-59
; @say 단면 번호는 0~127 이라 값 자리 2i·2i+1 이 256칸 안이다
; @src src/ocr/page-artwork.ts | const at = 2 * i + (a < b ? 0 : 1)
; @src src/ocr/page-artwork.ts | const values = new Float32Array(2 * SLICES).fill(NaN)
; @src src/ocr/page-artwork.ts | const SLICES = 128
(push)
(declare-const a Real) (declare-const b Real) (declare-const i Int)
(assert (and (<= 0.0 a 128.0) (<= 0.0 b 128.0) (>= i (ceil (- (rmin a b) 0.5))) (< (+ (to_real i) 0.5) (rmax a b))))
(check-sat) ; sat
(assert (not (<= 0 (* 2 i) (+ (* 2 i) 1) 255)))
(check-sat) ; unsat
(pop)

; @id ruling-61
; @say 도형 안인지 볼 때 읽는 자리는 0~254 의 짝수다
; @src src/ocr/page-artwork.ts | j = 2 * Math.floor(u * SLICES)
; @src src/ocr/page-artwork.ts | return u >= 0 && u < 1 &&
; @fp 128 은 2의 거듭제곱이라 u·128 에 반올림이 없다
(push)
(declare-const u Real)
(assert (and (>= u 0.0) (< u 1.0)))
(check-sat) ; sat
(assert (not (<= 0 (* 2 (to_int (* u 128.0))) 254)))
(check-sat) ; unsat
(pop)

; @id ruling-62
; @say 남기는 채움의 밝기는 128 이상 245 미만, 채도는 0~255 다
; @src src/ocr/page-artwork.ts | const tone = 255 - (255 - lo) * alpha, chroma = (Math.max(...channels) - lo) * alpha
; @src src/ocr/page-artwork.ts | if (tone < 128 || tone >= 245) return
(push)
(declare-const lo Real) (declare-const hi Real) (declare-const alpha Real)
(assert (and (<= 0.0 lo hi 255.0) (<= 0.0 alpha 1.0)))
(define-fun tone () Real (- 255.0 (* (- 255.0 lo) alpha)))
(define-fun chroma () Real (* (- hi lo) alpha))
(assert (not (or (< tone 128.0) (>= tone 245.0))))
(check-sat) ; sat
(assert (not (and (<= 128.0 tone) (< tone 245.0) (<= 0.0 chroma 255.0))))
(check-sat) ; unsat
(pop)

; @id ruling-63
; @say 채움을 화소와 견주는 일은 쪽 하나만큼에서 멎는다: 남은 몫보다 큰 칸은 건너뛰어 몫이 음수가 되지 않는다
; @src src/ocr/page-artwork.ts | if (r.rgb === undefined || w < 3 || h < 3 || w * h > Math.min(remaining, width * height / 2)) continue
; @src src/ocr/page-artwork.ts | if (w <= 0 || h <= 0 || w * h > Math.min(remaining, tones.length / 2)) continue
; @src src/ocr/page-artwork.ts | remaining -= w * h
; @src src/ocr/page-artwork.ts | const MAX_FILLS = 512
; @src src/ocr/page-artwork.ts | const MAX_CHARTS = 32
(push)
(declare-const page Int) (declare-const left Int) (declare-const done Int) (declare-const n Int)
(assert (and (= (+ left done) page) (>= left 0) (>= done 0) (> n 0) (<= n left)))
(check-sat) ; sat
(assert (not (and (>= (- left n) 0) (= (+ (- left n) (+ done n)) page) (<= (+ done n) page))))
(check-sat) ; unsat
(pop)

; @id ruling-66
; @say 채움색을 확인하는 표본 아홉 곳은 그 칸 안이다
; @src src/ocr/page-artwork.ts | ((y0 + Math.floor(j * h / 6)) * width + x0 + Math.floor(i * w / 6)) * 4
; @src src/ocr/page-artwork.ts | for (const j of [1, 3, 5]) for (const i of [1, 3, 5])
(push)
(declare-const x0 Int) (declare-const w Int) (declare-const i Int)
(assert (and (>= w 3) (or (= i 1) (= i 3) (= i 5))))
(define-fun x () Int (+ x0 (div (* i w) 6)))
(check-sat) ; sat
(assert (not (and (<= x0 x) (< x (+ x0 w)))))
(check-sat) ; unsat
(pop)

; @id ruling-69
; @say 삽화 줄을 되돌리는 구간은 쪽 배열 안이고, 비거나 뒤집힌 구간은 베끼지 않는다
; @src src/ocr/page-artwork.ts | for (let y = y0; x0 < x1 && y < y1; y++) {
; @src src/ocr/page-artwork.ts | result.set(data.subarray(start, (y * width + x1) * 4), start)
; @src src/ocr/page-artwork.ts | const x0 = Math.max(0, lo(r.x1 * sx)), x1 = Math.min(cols, hi(r.x2 * sx))
(push)
(declare-const x0 Int) (declare-const x1 Int) (declare-const y Int) (declare-const width Int) (declare-const height Int)
(assert (and (>= x0 0) (<= x1 width) (>= y 0) (< y height) (< x0 x1)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ (* y width) x0)) (< (+ (* y width) x0) (+ (* y width) x1)) (<= (+ (* y width) x1) (* width height)))))
(check-sat) ; unsat
(pop)
