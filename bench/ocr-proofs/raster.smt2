; 래스터 준비(기울기·원근·사진)와 워터마크 보정의 불변조건. 확인은 node bench/ocr-proofs/run.mjs raster
; w·h 는 화소 크기, cols·rows 는 격자 칸 수다. 내림 q = floor(n/d) 는 q*d <= n < (q+1)*d 로 옮긴다

; ── deskew.ts ──

; @id raster-01
; @say 줄인 잉크 점을 읽는 화소 자리와 그 열을 적는 자리는 배열 안이다
; @src src/ocr/deskew.ts | const sw = Math.floor(width / step), xs = new Uint16Array(sw * height)
; @src src/ocr/deskew.ts | const ink = { xs, len, top, step, sw, sh: Math.floor(h / step), n: 0 }
; @src src/ocr/deskew.ts | for (let y = 0, r = top; y < ink.sh; y++, r += step)
; @src src/ocr/deskew.ts | let k = r * sw
; @src src/ocr/deskew.ts | for (let x = 0, i = r * width; x < sw;)
(push)
(declare-const w Int) (declare-const h Int) (declare-const band Int) (declare-const top Int) (declare-const step Int)
(declare-const sw Int) (declare-const sh Int) (declare-const x Int) (declare-const y Int)
(define-fun r () Int (+ top (* y step)))
(assert (and (>= step 1) (>= top 0) (<= (+ top band) h) (<= (* sw step) w) (<= (* sh step) band)))
(assert (and (<= 0 x) (< x sw) (<= 0 y) (< y sh)))
(check-sat) ; sat
(assert (not (and (<= 0 r) (< r h) (<= 0 (+ (* r w) (* x step))) (< (+ (* r w) (* x step)) (* h w)) (< (+ (* r sw) x) (* h sw)))))
(check-sat) ; unsat
(pop)

; @id raster-04
; @say 줄인 쪽의 긴 변은 1000 칸을 넘지 않는다
; @fp L/1000 은 L 이 1000 의 배수면 정확하고, 아니면 정수에서 1/1000 넘게 떨어져 올림이 같다
; @src src/ocr/deskew.ts | const TARGET_LONG = 1000
; @src src/ocr/deskew.ts | Math.max(1, Math.ceil(Math.max(width, height) / TARGET_LONG))
(push)
(declare-const long Int) (declare-const up Int) (declare-const cells Int)
(define-fun step () Int (ite (> up 1) up 1))
(assert (and (>= long 1) (< (* 1000 (- up 1)) long) (<= long (* 1000 up)) (<= (* cells step) long)))
(check-sat) ; sat
(assert (not (<= cells 1000)))
(check-sat) ; unsat
(pop)

; @id raster-05
; @say 점마다 센 행은 project 가 돌려준 [lo, hi] 안이고, 한 변이 1000 칸 안이면 범위가 65536 칸보다 좁아 두 행이 한 자리에 겹치지 않는다
; @fp 행 자리의 반올림 오차 e 는 1e-9 보다 작고 lo·hi 는 1 씩 넉넉하다
; @src src/ocr/deskew.ts | [h0, h1, h2, h3] = sin.map((s, k) => (s < 0 || cos[k] < 0 ? 0.5 : BELOW_HALF))
; @src src/ocr/deskew.ts | H0[Math.floor(y0 + x * s0 + h0) & LAST_BIN]++
; @src src/ocr/deskew.ts | return [Math.floor(sh * Math.min(0, ...cos) + sw * Math.min(0, ...sin)) - 1, Math.ceil(sh * Math.max(0, ...cos) + sw * Math.max(0, ...sin)) + 1]
; @src src/ocr/deskew.ts | const BINS = 1 << 16, LAST_BIN = BINS - 1
(push)
(declare-const c Real) (declare-const s Real) (declare-const c0 Real) (declare-const s0 Real) (declare-const c1 Real) (declare-const s1 Real)
(declare-const x Real) (declare-const y Real) (declare-const sw Real) (declare-const sh Real) (declare-const half Real) (declare-const e Real)
(declare-const bin Int) (declare-const lo Int) (declare-const hi Int)
(define-fun v () Real (+ (* y c) (* x s) half e))
(define-fun low () Real (+ (* sh c0) (* sw s0)))
(define-fun high () Real (+ (* sh c1) (* sw s1)))
(assert (and (<= (- 1) c0 0) (<= c0 c c1) (<= 0 c1 1) (<= (- 1) s0 0) (<= s0 s s1) (<= 0 s1 1)))
(assert (and (<= 0 x sw) (<= 0 y sh) (<= sw 1000) (<= sh 1000) (<= 0.4 half 0.5) (<= (- 0.001) e 0.001)))
(assert (and (<= bin v) (< v (+ bin 1)) (<= lo (- low 1)) (< (- low 2) lo) (>= hi (+ high 1)) (< hi (+ high 2))))
(check-sat) ; sat
(assert (not (and (<= lo bin hi) (< (- hi lo) 65536))))
(check-sat) ; unsat
(pop)

; @id raster-31
; @say 사진의 넓은 각 훑기도 같다: 줄인 격자가 한 변 640 칸 안이라 -101°~270° 어느 각에서도 행이 [lo, hi] 안이고 겹치지 않는다
; @fp raster-05 와 같다
; @src src/ocr/deskew.ts | const WIDE_LONG = 640
; @src src/ocr/deskew.ts | const scale = Math.max(1, Math.ceil(Math.max(width, height) / WIDE_LONG)), sw = Math.floor(width / scale), sh = Math.floor(height / scale)
; @src src/ocr/deskew.ts | return [Math.floor(sh * Math.min(0, ...cos) + sw * Math.min(0, ...sin)) - 1, Math.ceil(sh * Math.max(0, ...cos) + sw * Math.max(0, ...sin)) + 1]
(push)
(declare-const w Int) (declare-const up Int) (declare-const sw Int) (declare-const sh Int) (declare-const x Int) (declare-const y Int)
(declare-const c Real) (declare-const s Real) (declare-const bin Int) (declare-const lo Int) (declare-const hi Int)
(define-fun scale () Int (ite (> up 1) up 1))
(define-fun neg ((a Real)) Real (ite (< a 0) a 0.0))
(define-fun pos ((a Real)) Real (ite (> a 0) a 0.0))
(define-fun low () Real (+ (* sh (neg c)) (* sw (neg s))))
(define-fun high () Real (+ (* sh (pos c)) (* sw (pos s))))
; w 는 긴 변이다
(assert (and (>= w 1) (< (* 640 (- up 1)) w) (<= w (* 640 up)) (<= (* sw scale) w) (<= (* sh scale) w)))
(assert (and (<= 0 x) (< x sw) (<= 0 y) (< y sh) (= (+ (* c c) (* s s)) 1)))
(assert (and (<= bin (+ (* y c) (* x s) 0.501)) (< (+ (* y c) (* x s) 0.4) (+ bin 1))))
(assert (and (<= lo (- low 1)) (< (- low 2) lo) (>= hi (+ high 1)) (< hi (+ high 2))))
(check-sat) ; sat
(assert (not (and (<= lo bin hi) (< (- hi lo) 65536))))
(check-sat) ; unsat
(pop)

; @id raster-94
; @say 봉우리 하나를 읽고 나면 공용 히스토그램은 다시 0 이다: 지우는 [0, hi] 와 [65536+lo, 65535] 가 lo…hi 행의 자리를 다 덮는다
; @src src/ocr/deskew.ts | hist.fill(0, 0, hi + 1).fill(0, lo)
(push)
(declare-const lo Int) (declare-const hi Int) (declare-const row Int)
(define-fun slot () Int (ite (>= row 0) row (+ 65536 row)))
(assert (and (< (- 32768) lo 0) (<= 0 hi 32767) (<= lo row hi)))
(check-sat) ; sat
(assert (not (or (<= 0 slot hi) (<= (+ 65536 lo) slot 65535))))
(check-sat) ; unsat
(pop)

; @id raster-06
; @say 제곱합은 점 수의 제곱을 넘지 않아 2^53 안의 정수이고, 더하는 차례와 상관없이 정확하다
; @src src/ocr/deskew.ts | for (let i = lo; i <= hi; i++) { const v = hist[i & LAST_BIN]; score += v * v }
(push)
(declare-const seen Int) (declare-const score Int) (declare-const v Int) (declare-const n Int)
(assert (and (>= seen 0) (>= v 0) (<= 0 score (* seen seen)) (<= (+ seen v) n) (<= n 1000000)))
(check-sat) ; sat
(assert (not (and (<= (+ score (* v v)) (* (+ seen v) (+ seen v))) (< (+ score (* v v)) 9007199254740992))))
(check-sat) ; unsat
(pop)

; @id raster-07
; @say 쪽 기울기는 ±5.2° 안이다 (굵은 봉우리 ±5° 에서 0.2° 더 다듬는다)
; @fp 누적 덧셈 51 번의 오차는 1e-12 보다 작고 상한 비교에는 1e-9 여유가 있다. a 는 각의 100 배를 반올림한 정수다
; @src src/ocr/deskew.ts | inside = (d: number) => d <= (slide ? Math.max(start, best.deg) : start) + span + 1e-9
; @src src/ocr/deskew.ts | for (let next = start - span; inside(next);)
; @src src/ocr/deskew.ts | peak: climb(ink, flat, MAX_SKEW_DEG, COARSE_DEG)
; @src src/ocr/deskew.ts | const { deg, score, lines } = climb(ink, peak, COARSE_DEG, 0.02)
; @src src/ocr/deskew.ts | return { angle: +(-deg).toFixed(2)
(push)
(declare-const peak Real) (declare-const deg Real) (declare-const a Int)
(assert (and (<= (- 5.000000001) peak 5.000000002) (<= (- peak 0.200000001) deg (+ peak 0.200000002))))
(assert (<= (- 0.5) (- a (* (- 100) deg)) 0.5))
(check-sat) ; sat
(assert (not (<= (- 520) a 520)))
(check-sat) ; unsat
(pop)

; @id raster-11
; @say 원근을 재는 여섯 띠는 쪽 안에 있고, 첫 띠는 맨 위에서 시작해 끝 띠가 맨 아래에서 끝나며, 이웃 띠가 이어져 쪽을 다 덮는다
; @fp h/3.5 = 2h/7 이 정수가 아니면 정수에서 1/7 넘게 떨어져 내림이 같다
; @src src/ocr/deskew.ts | const DEWARP_BANDS = 6
; @src src/ocr/deskew.ts | const bh = Math.floor(height / (DEWARP_BANDS / 2 + 0.5))
; @src src/ocr/deskew.ts | Array.from({ length: DEWARP_BANDS }, (_, k) => Math.floor((k * (height - bh)) / (DEWARP_BANDS - 1)))
(push)
(declare-const h Int) (declare-const bh Int) (declare-const k Int) (declare-const top Int) (declare-const next Int)
(define-fun at ((t Int) (j Int)) Bool (and (<= (* 5 t) (* j (- h bh))) (< (* j (- h bh)) (* 5 (+ t 1)))))
(assert (and (<= (* 7 bh) (* 2 h)) (< (* 2 h) (* 7 (+ bh 1))) (>= bh 50) (<= 0 k 5) (at top k) (at next (+ k 1))))
(check-sat) ; sat
(assert (not (and (<= 0 top) (<= (+ top bh) h) (=> (= k 0) (= top 0)) (=> (= k 5) (= (+ top bh) h)) (=> (< k 5) (<= next (+ top bh))))))
(check-sat) ; unsat
(pop)

; @id raster-12
; @say 기준점의 높이는 엄격히 커져서 fieldAngle 이 0 으로 나누지 않는다
; @src src/ocr/deskew.ts | if (bh < 50) return null
; @src src/ocr/deskew.ts | knots.push([tops[k] + bh / 2, e.angle])
; @src src/ocr/deskew.ts | t = (y - y0) / (y1 - y0)
(push)
(declare-const h Int) (declare-const bh Int) (declare-const k Int) (declare-const top Int) (declare-const next Int)
(define-fun at ((t Int) (j Int)) Bool (and (<= (* 5 t) (* j (- h bh))) (< (* j (- h bh)) (* 5 (+ t 1)))))
(assert (and (<= (* 7 bh) (* 2 h)) (>= bh 50) (<= 0 k 4) (at top k) (at next (+ k 1))))
(check-sat) ; sat
(assert (not (> next top)))
(check-sat) ; unsat
(pop)

; @id raster-13
; @say fieldAngle 은 이웃한 두 기준점 각 사이의 값이다
; @fp 반올림은 1ulp 안팎이라 각 1e-15° 만큼 벗어날 수 있다. 쓰는 곳은 tan 과 1° 비교뿐이다
; @src src/ocr/deskew.ts | const i = knots.findIndex(k => y <= k[0])
; @src src/ocr/deskew.ts | if (i < 1) return knots.at(i)![1]
; @src src/ocr/deskew.ts | return a0 * (1 - t) + a1 * t
(push)
(declare-const y Real) (declare-const y0 Real) (declare-const y1 Real) (declare-const a0 Real) (declare-const a1 Real) (declare-const t Real)
(assert (and (< y0 y) (<= y y1) (= (* t (- y1 y0)) (- y y0))))
(check-sat) ; sat
(define-fun a () Real (+ (* a0 (- 1 t)) (* a1 t)))
(assert (not (and (< 0 t) (<= t 1) (or (<= a0 a a1) (<= a1 a a0)))))
(check-sat) ; unsat
(pop)

; @id raster-14
; @say 각 차이가 0.8° 이상이어야 기준점을 내므로 기준점은 둘 이상이다 (하나면 차이가 0, 없으면 -∞)
; @src src/ocr/deskew.ts | const spread = (degs: number[]) => Math.max(...degs) - Math.min(...degs)
; @src src/ocr/deskew.ts | const DEWARP_SPREAD_DEG = 0.8
; @src src/ocr/deskew.ts | return spread(as) < DEWARP_SPREAD_DEG || zigzag ? null : { cx: (width - 1) / 2, knots }
; @src src/ocr/deskew.ts | return { cx, knots: [[0, at(0)], [height - 1, at(height - 1)]] }
(push)
(declare-const n Int) (declare-const top Real) (declare-const low Real) (declare-const first Real)
(assert (and (>= n 1) (>= top first) (<= low first) (=> (= n 1) (and (= top first) (= low first))) (>= (- top low) 0.8)))
(check-sat) ; sat
(assert (not (>= n 2)))
(check-sat) ; unsat
(pop)

; @id raster-15
; @say 높이가 다른 기준점이 둘 이상이면 직선 맞춤의 분모 Σ(y-my)² 가 0 보다 크다
; @src src/ocr/deskew.ts | sum((y, a) => (y - my) * (a - ma)) / sum(y => (y - my) ** 2)
(push)
(declare-const p Real) (declare-const q Real) (declare-const my Real) (declare-const rest Real)
(assert (and (not (= p q)) (>= rest 0)))
(check-sat) ; sat
(assert (not (> (+ (* (- p my) (- p my)) (* (- q my) (- q my)) rest) 0)))
(check-sat) ; unsat
(pop)

; @id raster-16
; @say 한 직선 펴기를 쪽 끝까지 늘려도 각은 ±37° 안이라 tan 이 유한하고 부호가 뒤집히지 않는다
; @src src/ocr/deskew.ts | const DEWARP_LINEAR_TOL_DEG = 0.8
; @src src/ocr/deskew.ts | if (as.length < 3 || knots.some(([y, a]) => Math.abs(a - at(y)) > DEWARP_LINEAR_TOL_DEG)) return null
; @src src/ocr/deskew.ts | knots: [[0, at(0)], [height - 1, at(height - 1)]]
(push)
; 기준점 각은 ±5.2° 안이라(raster-07) 직선은 첫·끝 기준점에서 ±6° 안이다. 기준점이 셋 이상이라 둘은 띠 두 칸 넘게 떨어졌다
(declare-const h Int) (declare-const bh Int) (declare-const j Int) (declare-const k Int) (declare-const t0 Int) (declare-const t1 Int)
(declare-const a Real) (declare-const b Real)
(define-fun at ((t Int) (i Int)) Bool (and (<= (* 5 t) (* i (- h bh))) (< (* i (- h bh)) (* 5 (+ t 1)))))
(define-fun line ((y Real)) Real (+ a (* b y)))
(assert (and (<= (* 7 bh) (* 2 h)) (< (* 2 h) (* 7 (+ bh 1))) (>= bh 50) (<= 0 j) (<= (+ j 2) k) (<= k 5) (at t0 j) (at t1 k)))
(assert (and (<= (- 6) (line (+ t0 (/ bh 2.0))) 6) (<= (- 6) (line (+ t1 (/ bh 2.0))) 6)))
(check-sat) ; sat
(assert (not (and (< (- 37) (line 0) 37) (< (- 37) (line (- h 1)) 37))))
(check-sat) ; unsat
(pop)

; @id raster-17
; @say 원근을 펼 때 섞는 아래 화소까지 배열 안이다
; @src src/ocr/deskew.ts | if (!(sy >= 0 && sy < height - 1)) continue
; @src src/ocr/deskew.ts | const y0 = sy | 0, i = y0 * width + x
; @src src/ocr/deskew.ts | if (from[i] === from[i + width]) to[o] = from[i]
; @src src/ocr/deskew.ts | else blend(out, o * 4, rgba, i * 4, 0, width * 4, 0, sy - y0)
(push)
(declare-const w Int) (declare-const h Int) (declare-const x Int) (declare-const y0 Int) (declare-const sy Real) (declare-const c Int)
(assert (and (<= 0 x) (< x w) (<= 0 sy) (< sy (- h 1)) (<= y0 sy) (< sy (+ y0 1)) (<= 0 c 3)))
(check-sat) ; sat
(define-fun i () Int (+ (* y0 w) x))
(assert (not (and (<= 0 i) (< (+ i w) (* w h)) (< (+ (* 4 i) (* 4 w) c) (* 4 (* w h))))))
(check-sat) ; unsat
(pop)

; @id raster-20
; @say 네 화소의 값이 v 로 같으면 섞은 값도 v 다. 그래서 불투명한 쪽은 돌려도 불투명하다
; @fp d 는 곱·합 하나의 반올림 오차 한도 255·2^-52 이고 e1…e9 가 그 오차다. p = v·ux 이고 ux+wx 는 1 에서 2^-53 안이다
; @src src/ocr/deskew.ts | const ux = 1 - wx, uy = 1 - wy
; @src src/ocr/deskew.ts | const top = rgba[i] * ux + rgba[i + right] * wx, bot = rgba[i + down] * ux + rgba[i + down + right] * wx
; @src src/ocr/deskew.ts | out[o] = top * uy + bot * wy + BELOW_HALF
; @src src/ocr/deskew.ts | const BELOW_HALF = 0.5 - 2 ** -54
(push)
(declare-const v Int) (declare-const p Real) (declare-const q Real) (declare-const top Real) (declare-const uy Real) (declare-const got Real) (declare-const out Int)
(declare-const e1 Real) (declare-const e2 Real) (declare-const e3 Real) (declare-const e4 Real)
(define-fun d () Real (/ 255 4503599627370496))
(define-fun tiny ((e Real) (k Real)) Bool (<= (- (* k d)) e (* k d)))
(assert (and (<= 0 v 255) (<= 0 uy 1) (tiny e1 1) (tiny e2 3) (tiny e3 1) (tiny e4 4)))
(assert (= (+ p q) (+ v e1)))                 ; v·ux + v·wx
(assert (= top (+ p q e2)))                   ; 곱 둘과 합 하나의 오차. bot 은 같은 식이라 top 과 같다
(assert (= got (+ (* top (+ 1 e3)) e4 0.5)))  ; uy + wy 의 오차 e3, 곱 둘·합 둘의 오차와 2^-54 는 e4
(assert (and (<= out got) (< got (+ out 1))))
(check-sat) ; sat
(assert (not (= out v)))
(check-sat) ; unsat
(pop)

; @id raster-95
; @say 0 이상 2048 미만인 수의 반올림은 0.5 바로 아래 수를 더해 내린 값과 늘 같다 (배정도 그대로, 지수마다 증명)
; @src src/ocr/deskew.ts | const BELOW_HALF = 0.5 - 2 ** -54
(push)
(declare-const m (_ BitVec 52))
(define-fun below () (_ FloatingPoint 11 53) (fp #b0 #b01111111101 #xfffffffffffff))
; Math.round 는 0 이상에서 0.5 를 올리는 반올림(RNA)이다. 0.25 미만은 더해도 0.75 를 넘지 않아 둘 다 0 이다
(define-fun wrong ((v (_ FloatingPoint 11 53))) Bool (not (fp.eq (fp.roundToIntegral RTN (fp.add RNE v below)) (fp.roundToIntegral RNA v))))
(check-sat) ; sat
(push) (assert (wrong (fp #b0 #b01111111101 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b01111111110 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b01111111111 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000000 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000001 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000010 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000011 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000100 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000101 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000110 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000000111 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000001000 m)))
(check-sat) ; unsat
(pop)
(push) (assert (wrong (fp #b0 #b10000001001 m)))
(check-sat) ; unsat
(pop)
(pop)

; @id raster-96
; @say 네 화소를 한꺼번에 건너뛰어도 잉크를 놓치지 않는다: AND 의 녹색 위 세 비트가 켜졌으면 넷 다 휘도가 128 이상이다
; @src src/ocr/deskew.ts | const pale = (px[i] & px[i + step] & px[i + 2 * step] & px[i + 3 * step] & 0xe000) === 0xe000
; @src src/ocr/deskew.ts | if (!pale && (v & 255) * 77 + ((v >> 8) & 255) * 150 + ((v >> 16) & 255) * 29 < 128 << 8) xs[k++] = x
(push)
(declare-const v (_ BitVec 32)) (declare-const others (_ BitVec 32))
(define-fun chan ((n (_ BitVec 32))) (_ BitVec 32) (bvand (bvlshr v n) #x000000ff))
(assert (= (bvand v others #x0000e000) #x0000e000))
(check-sat) ; sat
(assert (bvult (bvadd (bvmul (chan #x00000000) #x0000004d) (bvmul (chan #x00000008) #x00000096) (bvmul (chan #x00000010) #x0000001d)) #x00008000))
(check-sat) ; unsat
(pop)

; @id raster-21
; @say 한 행에서 표본 자리는 x 에 대해 단조라, 넣은 그림 안쪽 화소는 이어진 한 구간이고 흰 바깥은 행의 앞뒤뿐이다
; @fp 반올림 rnd 는 단조 함수라는 것만 쓴다
; @src src/ocr/deskew.ts | const sx = c * dx - across + cx, sy = s * dx + down + cy
; @src src/ocr/deskew.ts | if (!(sx >= 0 && sy >= 0 && sx < width - 1 && sy < height - 1)) continue
(push)
(declare-fun r1 (Real) Real) (declare-fun r2 (Real) Real) (declare-fun r3 (Real) Real)
(declare-const c Real) (declare-const across Real) (declare-const cx Real) (declare-const a Real) (declare-const b Real) (declare-const d Real) (declare-const end Real)
(define-fun sx ((dx Real)) Real (r3 (+ (r2 (- (r1 (* c dx)) across)) cx)))
; 세 자리에서 쓰는 만큼만 단조성을 푼다. c >= 0 이든 c < 0 이든 같고 sy 도 같은 꼴이다
(define-fun mono1 ((p Real) (q Real)) Bool (=> (<= p q) (<= (r1 p) (r1 q))))
(define-fun mono2 ((p Real) (q Real)) Bool (=> (<= p q) (<= (r2 p) (r2 q))))
(define-fun mono3 ((p Real) (q Real)) Bool (=> (<= p q) (<= (r3 p) (r3 q))))
(define-fun step2 ((p Real)) Real (- (r1 (* c p)) across))
(define-fun step3 ((p Real)) Real (+ (r2 (step2 p)) cx))
(define-fun up ((p Real) (q Real)) Bool (and (mono1 (* c p) (* c q)) (mono2 (step2 p) (step2 q)) (mono3 (step3 p) (step3 q))))
(assert (and (up a b) (up b a) (up b d) (up d b) (< a b) (< b d)))
(assert (and (<= 0 (sx a)) (< (sx a) end) (<= 0 (sx d)) (< (sx d) end)))
(check-sat) ; sat
(assert (not (and (<= 0 (sx b)) (< (sx b) end))))
(check-sat) ; unsat
(pop)

; @id raster-22
; @say 돌릴 때 섞는 네 화소는 배열 안이다
; @src src/ocr/deskew.ts | if (!(sx >= 0 && sy >= 0 && sx < width - 1 && sy < height - 1)) continue
; @src src/ocr/deskew.ts | const x0 = sx | 0, y0 = sy | 0, i = y0 * width + x0, v = from[i]
; @src src/ocr/deskew.ts | else blend(out, o * 4, rgba, i * 4, 4, width * 4, sx - x0, sy - y0)
(push)
(declare-const w Int) (declare-const h Int) (declare-const x0 Int) (declare-const y0 Int) (declare-const sx Real) (declare-const sy Real)
(assert (and (<= 0 sx) (< sx (- w 1)) (<= 0 sy) (< sy (- h 1)) (<= x0 sx) (< sx (+ x0 1)) (<= y0 sy) (< sy (+ y0 1))))
(check-sat) ; sat
(define-fun i () Int (+ (* y0 w) x0))
(assert (not (and (<= 0 i) (< (+ i w 1) (* w h)))))
(check-sat) ; unsat
(pop)

; @id raster-23
; @say 펴기 평균각의 표본은 높이가 1 이상이면 ceil(높이/8) 개다
; @src src/ocr/deskew.ts | for (let y = 0; y < height; y += 8, n++) sum += fieldAngle(f, y)
; @src src/ocr/deskew.ts | Math.abs(sum / Math.max(1, n)) < STRAIGHT_MEAN_DEG
(push)
(declare-const h Int) (declare-const n Int) (declare-const y Int)
; 고리 불변식 y = 8n 과, 마지막으로 돈 y-8 은 높이 안이었다는 것
(assert (and (>= h 1) (= y (* 8 n)) (>= y h) (< (- y 8) h)))
(check-sat) ; sat
(assert (not (and (>= n 1) (< (* 8 (- n 1)) h) (<= h (* 8 n)))))
(check-sat) ; unsat
(pop)

; @id raster-24
; @say 4분의 1 바퀴 돌리기는 화소마다 서로 다른 자리로 옮기고 그 자리는 배열 안이다
; @src src/ocr/deskew.ts | const [start, dx, dy] = { 90: [(width - 1) * height, -height, 1], 180: [width * height - 1, -1, -width], 270: [height - 1, height, -1] }[rot]
; @src src/ocr/deskew.ts | to[start + x * dx + y * dy] = from[y * width + x]
(push)
(declare-const w Int) (declare-const h Int) (declare-const x Int) (declare-const y Int) (declare-const u Int) (declare-const v Int) (declare-const rot Int)
(define-fun to ((a Int) (b Int)) Int
  (ite (= rot 90) (+ (- (* (- w 1) h) (* a h)) b) (ite (= rot 180) (- (- (- (* w h) 1) a) (* b w)) (- (+ (- h 1) (* a h)) b))))
(assert (and (<= 0 x) (< x w) (<= 0 y) (< y h) (<= 0 u) (< u w) (<= 0 v) (< v h) (or (= rot 90) (= rot 180) (= rot 270))))
(check-sat) ; sat
(assert (not (and (<= 0 (to x y)) (< (to x y) (* w h)) (=> (= (to x y) (to u v)) (and (= x u) (= y v))))))
(check-sat) ; unsat
(pop)

; @id raster-28
; @say 사진 축소의 칸 하나가 읽는 화소는 배열 안이다 (빈 칸 확인은 네 화소씩 보다 칸을 넘을 수 있지만, 넘은 화소는 "비었다"를 거짓으로만 바꾼다)
; @src src/ocr/deskew.ts | cellLuma(px, (y * width + x) * scale, width, scale)
; @src src/ocr/deskew.ts | const end = first + scale * width
; @src src/ocr/deskew.ts | for (let p = first; p < end; p += width) for (let i = p; i < p + scale; i++) sum += luma(px[i])
(push)
(declare-const w Int) (declare-const h Int) (declare-const scale Int) (declare-const sw Int) (declare-const sh Int)
(declare-const x Int) (declare-const y Int) (declare-const dx Int) (declare-const dy Int)
(assert (and (>= scale 1) (<= (* sw scale) w) (<= (* sh scale) h) (<= 0 x) (< x sw) (<= 0 y) (< y sh) (<= 0 dx) (< dx scale) (<= 0 dy) (< dy scale)))
(check-sat) ; sat
(define-fun row () Int (+ (* y scale) dy))
(define-fun col () Int (+ (* x scale) dx))
; (y*w + x)*scale + dy*w + dx = row*w + col
(assert (not (and (= (+ (* (+ (* y w) x) scale) (* dy w) dx) (+ (* row w) col)) (<= 0 row) (< row h) (<= 0 col) (< col w))))
(check-sat) ; unsat
(pop)

; @id raster-29
; @say 국소 평균 창은 한 칸 이상이고 적분 영상 색인이 (sw+1)×(sh+1) 안이다
; @src src/ocr/deskew.ts | const r = Math.max(3, Math.round(Math.max(sw, sh) / 50))
; @src src/ocr/deskew.ts | const x0 = Math.max(0, x - r), x1 = Math.min(sw, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(sh, y + r + 1)
; @src src/ocr/deskew.ts | (area[y1 * w1 + x1] - area[y0 * w1 + x1] - area[y1 * w1 + x0] + area[y0 * w1 + x0]) / ((y1 - y0) * (x1 - x0))
(push)
(declare-const sw Int) (declare-const sh Int) (declare-const x Int) (declare-const y Int) (declare-const r Int)
(define-fun lo ((a Int)) Int (ite (> (- a r) 0) (- a r) 0))
(define-fun hi ((a Int) (n Int)) Int (ite (< (+ a r 1) n) (+ a r 1) n))
(assert (and (>= r 3) (<= 0 x) (< x sw) (<= 0 y) (< y sh)))
(check-sat) ; sat
(assert (not (and (>= (- (hi y sh) (lo y)) 1) (>= (- (hi x sw) (lo x)) 1) (<= 0 (lo y)) (<= 0 (lo x))
  (< (+ (* (hi y sh) (+ sw 1)) (hi x sw)) (* (+ sw 1) (+ sh 1))))))
(check-sat) ; unsat
(pop)

; @id raster-30.step
; @say 덩어리 찾기는 표시 1 인 칸만 2 로 바꾸며 줄에 넣는다: 한 번 넣을 때 (1 인 칸 수)+(넣은 칸 수)가 그대로다
; @src src/ocr/deskew.ts | if (mask[near] === 1) { mask[near] = 2; queue[size++] = near }
(push)
(declare-const ones Int) (declare-const twos Int) (declare-const size Int) (declare-const area Int)
(assert (and (>= ones 1) (<= 0 size twos) (<= (+ ones twos) area)))
(check-sat) ; sat
(assert (not (and (< size area) (>= (- ones 1) 0) (<= (+ size 1) (+ twos 1)) (<= (+ (- ones 1) (+ twos 1)) area))))
(check-sat) ; unsat
(pop)
; @id raster-30
; @say 그래서 줄에 넣는 칸은 sw×sh 를 넘지 않고, 꺼낼 때마다 (남은 1)·2 + (줄에 남은 칸)이 줄어 고리가 끝난다
; @src src/ocr/deskew.ts | queue = new Int32Array(sw * sh)
; @src src/ocr/deskew.ts | for (let k = 0; k < size; k++)
(push)
(declare-const ones Int) (declare-const size Int) (declare-const k Int) (declare-const found Int)
; 한 바퀴에 이웃 넷 가운데 found 칸을 더 넣고 k 가 하나 는다
(assert (and (>= ones found) (<= 0 found 4) (<= 0 k) (< k size)))
(check-sat) ; sat
(define-fun before () Int (+ (* 2 ones) (- size k)))
(define-fun after () Int (+ (* 2 (- ones found)) (- (+ size found) (+ k 1))))
(assert (not (and (< after before) (>= after 0))))
(check-sat) ; unsat
(pop)

; @id raster-32
; @say 직각 쪽 훑기는 처음 각 ±10° 를 늘 다 잰다: 더 뾰족한 각을 어디서 찾든 상한이 처음 각+10° 아래로 내려오지 않는다
; @fp 1° 씩 스무 번 더한 오차는 1e-9 보다 작다
; @src src/ocr/deskew.ts | inside = (d: number) => d <= (slide ? Math.max(start, best.deg) : start) + span + 1e-9
; @src src/ocr/deskew.ts | { deg: best.deg > 0 ? best.deg - 90 : best.deg + 90, score: 0, lines: 0 }, 10, 1, true)
(push)
(declare-const start Real) (declare-const best Real) (declare-const j Int) (declare-const e Real)
(assert (and (<= 0 j 20) (<= (- 0.0000000005) e 0.0000000005)))
(check-sat) ; sat
(assert (not (<= (+ (- start 10) j e) (+ (ite (> best start) best start) 10 0.000000001))))
(check-sat) ; unsat
(pop)

; @id raster-33
; @say 직각 쪽 훑기는 끝난다: 각을 하나 잴 때마다 (점수 상한 - 최고 점수)·22 + (상한까지 남은 각)이 1 넘게 준다
; @fp 점수는 정수라(raster-06) 더 뾰족하면 1 넘게 크다. 1e-9 여유는 22 에 들어 있다
; @src src/ocr/deskew.ts | inside = (d: number) => d <= (slide ? Math.max(start, best.deg) : start) + span + 1e-9
; @src src/ocr/deskew.ts | if (score > best.score)
; @src src/ocr/deskew.ts | score: 0, lines: 0 }, 10, 1, true)
(push)
(declare-const cap Int) (declare-const s Int) (declare-const s2 Int) (declare-const start Real) (declare-const best Real) (declare-const best2 Real) (declare-const d Real)
(define-fun top ((b Real)) Real (+ (ite (> b start) b start) 10.000000001))
(assert (and (<= 0 s cap) (<= s2 cap) (<= (- start 10) d (top best)) (<= best d)))
(assert (or (and (= s2 s) (= best2 best)) (and (> s2 s) (= best2 d))))
(check-sat) ; sat
(define-fun left ((score Int) (b Real) (next Real)) Real (+ (* 22 (- cap score)) (- (top b) next)))
(assert (not (<= (left s2 best2 (+ d 1)) (- (left s best d) 1))))
(check-sat) ; unsat
(pop)

; @id raster-34
; @say 사진 각은 -90° 이상 90° 이하다
; @fp 두 번 다듬는 폭 1.1° 에 1e-8 여유를 둔다. a 는 각의 100 배를 반올림한 정수다
; @src src/ocr/deskew.ts | const refine = (from: Peak) => climb(ink, climb(ink, from, 1, 0.1), 0.1, 0.02)
; @src src/ocr/deskew.ts | let best = refine(climb(ink, flat, 90, 1))
; @src src/ocr/deskew.ts | if (angle > 90) angle -= 180
; @src src/ocr/deskew.ts | if (angle <= -90) angle += 180
; @src src/ocr/deskew.ts | return { angle: +angle.toFixed(2)
(push)
; 아래 끝은 직각 쪽 -90° 에서 10°+1.1° 더 간 -101.2°. 위 끝은 270°: 180° 돌린 투영은 행 차례만 뒤집혀 점수가 같으므로
; 직각 쪽 훑기는 처음 각보다 180° 넘게 올라가며 더 뾰족해질 수 없다 (90 - 10 + 180 + 1.1 = 261.1)
(declare-const deg Real) (declare-const a Int)
(define-fun once () Real (ite (> (- deg) 90) (- (- deg) 180) (- deg)))
(define-fun angle () Real (ite (<= once (- 90)) (+ once 180) once))
(assert (and (<= (- 101.2) deg 270) (<= (- 0.5) (- a (* 100 angle)) 0.5)))
(check-sat) ; sat
(assert (not (<= (- 9000) a 9000)))
(check-sat) ; unsat
(pop)

; @id raster-35
; @say 뾰족함을 나누는 두 점수는 0 보다 크다: 잉크가 300 점 이상이면 0° 점수가 점 수 이상이고, 범위 안 최고 점수는 그 이상이다
; @src src/ocr/deskew.ts | if (ink.n < WIDE_MIN_INK) return { angle: 0, gain: 1, gainNear: 1, lines: 0 }
; @src src/ocr/deskew.ts | const flat = level(ink), near = climb(ink, flat, MAX_SKEW_DEG, 1)
; @src src/ocr/deskew.ts | gainNear = best.score / near.score
; @src src/ocr/deskew.ts | gain: best.score / flat.score
(push)
(declare-const seen Int) (declare-const score Int) (declare-const v Int) (declare-const flat Int) (declare-const near Int)
; 한 행을 더할 때 score >= seen 이 이어지고, 다 더하면 seen = n 이다
(assert (and (>= seen 0) (>= score seen) (>= v 0) (>= (+ seen v) 300) (= flat (+ score (* v v))) (>= near flat)))
(check-sat) ; sat
(assert (not (and (>= flat (+ seen v)) (> flat 0) (> near 0))))
(check-sat) ; unsat
(pop)

; @id raster-37
; @say 넓힌 캔버스는 넣은 화소 가운데를 모두 [0, W-1]×[0, H-1] 안에 담는다
; @fp 올림이 반올림 오차 1e-11 때문에 한 칸 작아져도 화소 가운데는 0.5 칸 안에서 벗어난다
; @src src/ocr/deskew.ts | const outW = Math.ceil(Math.abs(width * c) + Math.abs(height * s)), outH = Math.ceil(Math.abs(width * s) + Math.abs(height * c))
; @src src/ocr/deskew.ts | ox = (outW - 1) / 2, oy = (outH - 1) / 2
(push)
(declare-const w Real) (declare-const h Real) (declare-const c Real) (declare-const s Real) (declare-const dx Real) (declare-const dy Real) (declare-const W Real)
; H 는 c 와 s 를 바꾼 같은 식이다. c·s 의 부호는 dx·dy 의 부호로 옮길 수 있어 0 이상만 본다
(assert (and (>= w 1) (>= h 1) (>= c 0) (>= s 0) (= (+ (* c c) (* s s)) 1) (>= W (+ (* w c) (* h s)))))
(assert (and (<= (- (/ (- w 1) 2)) dx (/ (- w 1) 2)) (<= (- (/ (- h 1) 2)) dy (/ (- h 1) 2))))
(check-sat) ; sat
(define-fun x () Real (+ (* c dx) (* s dy) (/ (- W 1) 2)))
(assert (>= (+ c s) 1)) ; raster-37.unit
(assert (not (<= 0 x (- W 1))))
(check-sat) ; unsat
(pop)
; @id raster-37.unit
; @say 0 이상인 c·s 가 c²+s²=1 이면 c+s >= 1 이다
; @src src/ocr/deskew.ts | const cosSin = (deg: number) => [Math.cos(radians(deg)), Math.sin(radians(deg))]
(push)
(declare-const c Real) (declare-const s Real)
(assert (and (>= c 0) (>= s 0) (= (+ (* c c) (* s s)) 1)))
(check-sat) ; sat
(assert (not (>= (+ c s) 1)))
(check-sat) ; unsat
(pop)

; @id raster-38
; @say 잘라 낼 글자 자리를 옮기는 식은 돌리기 식의 역이다
; @src src/ocr/deskew.ts | const across = s * (y - oy), down = c * (y - oy)
; @src src/ocr/deskew.ts | const sx = c * dx - across + cx, sy = s * dx + down + cy
; @src src/ocr/deskew.ts | at[i++] = a * ((xs[k] + 0.5) * scale - (width - 1) / 2) + b * ((y + 0.5) * scale - (height - 1) / 2) + (size - 1) / 2
; @src src/ocr/deskew.ts | const [x0, x1] = bounds(c, s, page.width, 0.06), [y0, y1] = bounds(-s, c, page.height, 0.04)
(push)
(declare-const c Real) (declare-const s Real) (declare-const X Real) (declare-const Y Real) (declare-const cx Real) (declare-const cy Real) (declare-const ox Real) (declare-const oy Real)
(assert (= (+ (* c c) (* s s)) 1))
(check-sat) ; sat
; 돌린 화소 (X, Y) 의 원본 자리 (sx, sy) 를 다시 옮기면 (X, Y) 다
(define-fun sx () Real (+ (- (* c (- X ox)) (* s (- Y oy))) cx))
(define-fun sy () Real (+ (* s (- X ox)) (* c (- Y oy)) cy))
(assert (not (and (= (+ (* c (- sx cx)) (* s (- sy cy)) ox) X) (= (+ (* (- s) (- sx cx)) (* c (- sy cy)) oy) Y))))
(check-sat) ; unsat
(pop)

; @id raster-39
; @say 양끝 0.2% 를 버리는 분위 색인은 점 목록 안이다
; @src src/ocr/deskew.ts | const lo = at[Math.floor(n * 0.002)], hi = at[Math.min(n - 1, Math.ceil(n * 0.998))]
; @src src/ocr/deskew.ts | if (n < WIDE_MIN_INK) return null
(push)
(declare-const n Int) (declare-const lo Int) (declare-const up Int)
(define-fun hi () Int (ite (< up (- n 1)) up (- n 1)))
(assert (and (>= n 300) (<= lo (* n 0.002001)) (> (+ lo 1) (* n 0.001999)) (>= up (* n 0.997999)) (< up (+ (* n 0.998001) 1))))
(check-sat) ; sat
(assert (not (and (<= 0 lo) (< lo n) (<= 0 hi) (< hi n) (<= lo hi))))
(check-sat) ; unsat
(pop)

; @id raster-40
; @say 잘라 낸 상자는 폭·높이가 1 이상이고 캔버스 안이다
; @src src/ocr/deskew.ts | return [Math.max(0, Math.floor(lo - pad - scale)), Math.min(size, Math.ceil(hi + pad + scale))]
; @src src/ocr/deskew.ts | w = x1 - x0, h = y1 - y0
; @src src/ocr/deskew.ts | if (w <= 0 || h <= 0 || w * h > page.width * page.height * CROP_MAX_AREA) return null
(push)
(declare-const a Int) (declare-const b Int) (declare-const size Int)
(define-fun x0 () Int (ite (> a 0) a 0))
(define-fun x1 () Int (ite (< b size) b size))
(assert (and (>= size 1) (not (<= (- x1 x0) 0))))
(check-sat) ; sat
(assert (not (and (<= 0 x0) (<= (+ x0 (- x1 x0)) size) (>= (- x1 x0) 1))))
(check-sat) ; unsat
(pop)

; @id raster-41
; @say 테두리 표본은 하나 이상이고, 안쪽을 건너뛰어도 빠지는 테두리 표본이 없다
; @src src/ocr/deskew.ts | b = Math.max(2, Math.round(long * 0.03))
; @src src/ocr/deskew.ts | if (x >= b && x < width - b && y >= b && y < height - b) { x = Math.floor((width - b - 1) / step) * step; continue }
(push)
(declare-const w Int) (declare-const b Int) (declare-const step Int) (declare-const k Int) (declare-const last Int) (declare-const other Int)
; 안쪽 표본 x = k*step 에서 last*step 으로 건너뛴다. other 는 그 사이의 표본이다
(assert (and (>= step 1) (>= b 2) (>= w 1) (<= 0 k) (<= b (* k step)) (< (* k step) (- w b))))
(assert (and (<= (* last step) (- w b 1)) (< (- w b 1) (* (+ last 1) step)) (<= k other last)))
(check-sat) ; sat
; 맨 왼쪽 위 화소(0 < b)는 늘 테두리이고, 뒤로 가지 않으며, 사이 표본은 모두 안쪽이다
(assert (not (and (< 0 b) (>= last k) (<= b (* other step)) (< (* other step) (- w b)) (>= (* (+ last 1) step) (- w b)))))
(check-sat) ; unsat
(pop)

; @id raster-42
; @say 두 각의 차가 90°±15° 인지는 180° 를 접어 본 것과 같다
; @src src/ocr/deskew.ts | apart = Math.abs(near.angle - w.angle)
; @src src/ocr/deskew.ts | Math.abs(apart - 90) < 15
(push)
(declare-const near Real) (declare-const wide Real)
(define-fun d () Real (- near wide))
(define-fun size () Real (ite (< d 0) (- d) d))
(define-fun fold () Real (ite (< d 0) (+ d 180) d))
(define-fun close ((a Real)) Bool (< (- 15) (- a 90) 15))
(assert (and (<= (- 5.2) near 5.2) (<= (- 90) wide 90)))
(check-sat) ; sat
(assert (not (and (<= 0 fold) (< fold 180) (= (close size) (close fold)))))
(check-sat) ; unsat
(pop)

; ── 그림 읽기 · 도형 ──

; @id raster-99
; @say 상한을 넘는 그림은 줄이면 상한 안이다. 한 변이 1 화소 아래로 줄어 1 로 올린 띠도 다른 변을 상한에서 자른다
; @src src/ocr/image-ocr.ts | const shrink = w0 * h0 > MAX_OCR_PIXELS ? Math.sqrt(MAX_OCR_PIXELS / (w0 * h0)) : 1
; @src src/ocr/image-ocr.ts | const side = (v: number) => Math.min(MAX_OCR_PIXELS, Math.max(1, Math.floor(v * shrink)))
; @src src/ocr/image-ocr.ts | chain.resize(side(w0), side(h0), { fit: "fill" })
(push)
(declare-const wk Real) (declare-const hk Real) (declare-const a Int) (declare-const b Int)
; wk·hk 는 줄인 두 변, a·b 는 그것을 화소로 자른 것
(assert (and (> wk 0) (> hk 0) (<= (* wk hk) 24000000)))
(assert (and (<= 1 a 24000000) (<= 1 b 24000000) (or (= a 1) (<= a wk)) (or (= b 1) (<= b hk))))
(check-sat) ; sat
(assert (not (<= (* a b) 24000000)))
(check-sat) ; unsat
(pop)

; @id raster-97
; @say 도형 단면은 128 칸 안에 들고, 자리 묻기도 같은 칸 안이다
; @fp 끝점은 (max-min)/size = 1 이 정확하고 128 을 곱하는 것도 정확하다
; @src src/ocr/page-artwork.ts | const values = new Float32Array(2 * SLICES).fill(NaN)
; @src src/ocr/page-artwork.ts | ends(s, alongX).map(u => SLICES * ((u - min) / size))
; @src src/ocr/page-artwork.ts | for (let i = Math.ceil(Math.min(a, b) - 0.5); i + 0.5 < Math.max(a, b); i++)
; @src src/ocr/page-artwork.ts | const at = 2 * i + (a < b ? 0 : 1)
; @src src/ocr/page-artwork.ts | j = 2 * Math.floor(u * SLICES)
; @src src/ocr/page-artwork.ts | return u >= 0 && u < 1 && (v - values[j]) * (v - values[j + 1]) <= 0
(push)
(declare-const a Real) (declare-const b Real) (declare-const i Int) (declare-const u Real) (declare-const j Int)
(assert (and (<= 0 a 128) (<= 0 b 128) (< a b) (>= i (- a 0.5)) (< (+ i 0.5) b)))
(assert (and (<= 0 u) (< u 1) (<= j (* 128 u)) (< (* 128 u) (+ j 1))))
(check-sat) ; sat
(assert (not (and (<= 0 (* 2 i)) (<= (+ (* 2 i) 1) 255) (<= 0 (* 2 j)) (<= (+ (* 2 j) 1) 255))))
(check-sat) ; unsat
(pop)

; @id raster-98
; @say PDF 사각형을 옮긴 칸 범위와 채움색을 확인하는 표본 아홉 곳은 판 안이다
; @src src/ocr/page-artwork.ts | const x0 = Math.max(0, lo(r.x1 * sx)), x1 = Math.min(cols, hi(r.x2 * sx))
; @src src/ocr/page-artwork.ts | if (r.rgb === undefined || w < 3 || h < 3
; @src src/ocr/page-artwork.ts | ((y0 + Math.floor(j * h / 6)) * width + x0 + Math.floor(i * w / 6)) * 4
(push)
(declare-const a Int) (declare-const b Int) (declare-const cols Int) (declare-const i Int) (declare-const k Int)
(define-fun x0 () Int (ite (> a 0) a 0))
(define-fun x1 () Int (ite (< b cols) b cols))
(assert (and (>= (- x1 x0) 3) (or (= i 1) (= i 3) (= i 5)) (<= (* 6 k) (* i (- x1 x0))) (< (* i (- x1 x0)) (* 6 (+ k 1)))))
(check-sat) ; sat
(assert (not (and (<= 0 x0) (<= x0 (+ x0 k)) (< (+ x0 k) x1) (<= x1 cols))))
(check-sat) ; unsat
(pop)

; ── watermark.ts ──

; @id raster-43
; @say 보정하는 쪽의 격자는 칸이 3 화소 이상이고 짧은 변이 85 칸 이상 513 칸 이하다
; @src src/ocr/watermark.ts | if (data.length === 0 || side < 256 || (large && !exporting) || pixels > 24_000_000) return data
; @src src/ocr/watermark.ts | const step = Math.max(3, Math.round(side / 440))
(push)
(declare-const side Int) (declare-const long Int) (declare-const r Int) (declare-const cells Int)
(define-fun step () Int (ite (> r 3) r 3))
(assert (and (<= 256 side long) (<= (* side long) 24000000) (<= (* 880 r) (+ (* 2 side) 440)) (< (+ (* 2 side) 440) (* 880 (+ r 1)))))
(assert (and (<= (* cells step) side) (< side (* (+ cells 1) step))))
(check-sat) ; sat
(assert (not (and (<= side 4898) (<= 85 cells 513))))
(check-sat) ; unsat
(pop)

; @id raster-49
; @say 바탕으로 나눈 보정값은 원래 값보다 어두워지지 않고 255 를 넘지 않는다
; @fp 몫이 정수 dark 이상이면 반올림한 몫도 그 이상이다
; @src src/ocr/watermark.ts | Math.min(255, Math.round(dark * 255 / bg))
(push)
(declare-const dark Int) (declare-const bg Int) (declare-const q Int)
(define-fun v () Int (ite (< q 255) q 255))
(assert (and (<= 0 dark 249) (<= 145 bg 237) (<= (* 2 bg q) (+ (* 510 dark) bg)) (< (+ (* 510 dark) bg) (* 2 bg (+ q 1)))))
(check-sat) ; sat
(assert (not (<= dark v 255)))
(check-sat) ; unsat
(pop)

; @id raster-51
; @say 칸 농도는 145~237 의 평균이라 그 안이고, 채널 차는 110 을 넘지 않는다
; @src src/ocr/watermark.ts | if (v >= MIN_WHITE_CHANNEL) white++
; @src src/ocr/watermark.ts | else if (v > MAX_SHADE) paper += Math.max(r, g, b) - v < MIN_TINT_CHROMA ? 1 : 0
; @src src/ocr/watermark.ts | else if (v >= 145) {
; @src src/ocr/watermark.ts | tones[i] = Math.round(sum / hits)
; @src src/ocr/watermark.ts | colors[i] = Math.round(color / hits)
(push)
(declare-const hits Int) (declare-const sum Int) (declare-const color Int) (declare-const v Int) (declare-const most Int) (declare-const tone Int) (declare-const chroma Int)
; 화소 하나를 더해도 145·hits <= sum <= 237·hits 와 0 <= color <= 110·hits 가 이어진다
(assert (and (>= hits 0) (<= (* 145 hits) sum (* 237 hits)) (<= 0 color (* 110 hits)) (<= 145 v 237) (<= v most 255)))
(define-fun n () Int (+ hits 1))
(assert (and (<= (- n) (- (* 2 n tone) (* 2 (+ sum v))) n) (<= (- n) (- (* 2 n chroma) (* 2 (+ color (- most v)))) n)))
(check-sat) ; sat
(assert (not (and (<= (* 145 n) (+ sum v) (* 237 n)) (<= 0 (+ color (- most v)) (* 110 n)) (<= 145 tone 237) (<= 0 chroma 110))))
(check-sat) ; unsat
(pop)

; @id raster-52
; @say 성분에 잇는 칸은 농도가 131 이상이라 빈 칸이 끼지 않고, 표시한 칸을 다시 넣지 않아 성분끼리 겹치지 않는다
; @src src/ocr/watermark.ts | for (const start of shades) if (tones[start] && !seen[start]) {
; @src src/ocr/watermark.ts | if (!seen[j] && Math.abs(tones[j] - tone) <= TONE_TOLERANCE) {
; @src src/ocr/watermark.ts | const TONE_TOLERANCE = 14
(push)
(declare-const tone Int) (declare-const t Int) (declare-const taken Int) (declare-const listed Int) (declare-const seen Bool)
; taken 은 표시한 칸 수, listed 는 모든 성분에 넣은 칸 수다
(assert (and (>= tone 145) (<= (- 14) (- t tone) 14) (= taken listed) (not seen)))
(check-sat) ; sat
(assert (not (and (>= t 131) (= (+ taken 1) (+ listed 1)))))
(check-sat) ; unsat
(pop)

; @id raster-54
; @say 칸이 겹친 화소의 값은 마지막에 통과한 칸이 정한다: 앞에서부터 덮어쓴 값과 뒤에서부터 처음 정한 값이 같다
; @src src/ocr/watermark.ts | for (const { cells, colored, atEdge, tint } of strokes.reverse()) for (const i of cells.reverse()) {
; @src src/ocr/watermark.ts | if (done[q]) continue
; @src src/ocr/watermark.ts | done[q] = 1
(push)
(declare-const pass Bool) (declare-const value Int) (declare-const forward Int) (declare-const backward Int)
; 앞의 칸들에서 두 값이 같다고 놓고 칸 하나(value, 통과 여부 pass)를 뒤에 더한다. 화소의 원래 값만 읽으므로 value 는 차례와 상관없다
(assert (= forward backward))
(check-sat) ; sat
(assert (not (= (ite pass value forward) (ite pass value backward))))
(check-sat) ; unsat
(pop)

; @id raster-55
; @say 칸 한가운데 화소의 상하좌우 이웃은 쪽 안이다
; @src src/ocr/watermark-gray.ts | mid = Math.floor(step / 2)
; @src src/ocr/watermark-gray.ts | const at = (x: number, y: number) => ((y * step + mid) * width + x * step + mid) * 4
; @src src/ocr/watermark-gray.ts | test(p - 4) || test(p + 4) || test(p - width * 4) || test(p + width * 4)
(push)
(declare-const size Int) (declare-const step Int) (declare-const cells Int) (declare-const mid Int) (declare-const x Int)
(assert (and (>= step 3) (<= (* cells step) size) (<= (* 2 mid) step) (< step (* 2 (+ mid 1))) (<= 0 x) (< x cells)))
(check-sat) ; sat
(define-fun c () Int (+ (* x step) mid))
(assert (not (and (>= (- c 1) 0) (< (+ c 1) size))))
(check-sat) ; unsat
(pop)

; @id raster-56
; @say 옆 칸을 두 칸까지 볼 때 다음 행으로 넘어간 칸은 열 차이로 걸러진다
; @src src/ocr/watermark.ts | const j = i + dist * d, p = center(j)
; @src src/ocr/watermark.ts | tones[j] === undefined || Math.abs(j % cols - i % cols) > dist
(push)
(declare-const cols Int) (declare-const x Int) (declare-const dist Int) (declare-const d Int) (declare-const x2 Int)
; 앞이나 뒤 행으로 넘어간 칸의 열 x2
(assert (and (>= cols 85) (<= 0 x) (< x cols) (<= 1 dist 2) (or (= d 1) (= d (- 1)))))
(assert (or (and (>= (+ x (* dist d)) cols) (= x2 (- (+ x (* dist d)) cols))) (and (< (+ x (* dist d)) 0) (= x2 (+ x (* dist d) cols)))))
(check-sat) ; sat
(assert (not (> (ite (> x2 x) (- x2 x) (- x x2)) dist)))
(check-sat) ; unsat
(pop)

; @id raster-57
; @say 옅은 획의 경계 밖을 볼 때 offset 만큼 나간 칸도 격자 안이다
; @src src/ocr/watermark.ts | const margin = Math.min(left, top, cols - right - 1, rows - bottom - 1), nearEdge = margin < shorter * 0.1
; @src src/ocr/watermark.ts | !column && (atPageEnd || nearEdge))) continue
; @src src/ocr/watermark.ts | blendsIntoPaper(shape, Math.min(margin, Math.ceil(Math.min(w, h) / 2)))
; @src src/ocr/watermark.ts | const outside = low(center(i + offset * d))
(push)
(declare-const cols Int) (declare-const left Int) (declare-const right Int) (declare-const margin Int) (declare-const half Int) (declare-const x Int)
(define-fun offset () Int (ite (< margin half) margin half))
; 여백이 짧은 변의 1할(8.5 칸) 이상인 성분만 온다. 세로도 같다
(assert (and (<= left x right) (<= margin left) (<= margin (- cols right 1)) (>= margin 8.5) (>= half 3)))
(check-sat) ; sat
(assert (not (and (>= offset 1) (<= 0 (- x offset)) (< (+ x offset) cols) (<= 0 (- x 1)) (< (+ x 1) cols))))
(check-sat) ; unsat
(pop)

; @id raster-58
; @say 네 화소를 AND 해 희다고 본 칸은 넷 다 불투명하고 세 채널이 245 이상이다. 그래서 화소마다 센 여백과 같다
; @src src/ocr/watermark.ts | view.getInt32(p, true) & view.getInt32(p + 4, true) & view.getInt32(p + 8, true) & view.getInt32(p + 12, true)
; @src src/ocr/watermark.ts | if (((all & ~0x808080) + 0x0b0b0b & all | 0x7f7f7f) !== -1)
(push)
(declare-const px (_ BitVec 32)) (declare-const others (_ BitVec 32))
(define-fun all () (_ BitVec 32) (bvand px others))
(assert (= (bvor (bvand (bvadd (bvand all (bvnot #x00808080)) #x000b0b0b) all) #x007f7f7f) #xffffffff))
(check-sat) ; sat
(assert (not (and (= ((_ extract 31 24) px) #xff) (bvuge ((_ extract 23 16) px) #xf5) (bvuge ((_ extract 15 8) px) #xf5) (bvuge ((_ extract 7 0) px) #xf5))))
(check-sat) ; unsat
(pop)

; @id raster-59
; @say 한 화소를 네 번 겹친 셈으로 보면 이 비트 식은 "불투명하고 세 채널이 모두 245 이상"과 정확히 같다
; @src src/ocr/watermark.ts | if (((all & ~0x808080) + 0x0b0b0b & all | 0x7f7f7f) !== -1)
(push)
(declare-const px (_ BitVec 32))
(check-sat) ; sat
(assert (not (= (= (bvor (bvand (bvadd (bvand px (bvnot #x00808080)) #x000b0b0b) px) #x007f7f7f) #xffffffff)
  (and (= ((_ extract 31 24) px) #xff) (bvuge ((_ extract 23 16) px) #xf5) (bvuge ((_ extract 15 8) px) #xf5) (bvuge ((_ extract 7 0) px) #xf5)))))
(check-sat) ; unsat
(pop)

; @id raster-100
; @say 희지 않은 네 화소 묶음은 닿은 칸을 빠짐없이 표시한다: 묶음은 많아야 두 칸에 걸치고 표시 자리는 배열 안이다
; @src src/ocr/watermark.ts | busy = new Uint8Array(cols + 1)
; @src src/ocr/watermark.ts | x < cols * step; x += 4, p += 16)
; @src src/ocr/watermark.ts | busy[Math.floor(x / step)] = busy[Math.floor((x + 3) / step)] = 1
(push)
(declare-const step Int) (declare-const cols Int) (declare-const x Int) (declare-const k Int) (declare-const a Int) (declare-const b Int) (declare-const t Int)
(define-fun cell ((q Int) (v Int)) Bool (and (<= (* q step) v) (< v (* (+ q 1) step))))
(assert (and (>= step 3) (<= 0 x) (< x (* cols step)) (<= 0 k 3) (cell a x) (cell b (+ x 3)) (cell t (+ x k))))
(check-sat) ; sat
(assert (not (and (or (= t a) (= t b)) (<= 0 a) (<= b cols))))
(check-sat) ; unsat
(pop)

; @id raster-60
; @say 여백이 모자라 일찍 멈춰도 끝까지 잰 것과 같은 답(undefined)이다
; @src src/ocr/watermark.ts | const possible = white + (n - i) * area
; @src src/ocr/watermark.ts | if (possible < minWhite && (!exporting || possible + paper < minWhite || !(checked ||= enoughTint(g, i, Math.max(...tints))))) break
; @src src/ocr/watermark.ts | if (cast && !(exporting && white + paper >= minWhite && tinted >= n * MIN_TINT_SHARE)) return
(push)
; dw·dp·dt 는 남은 칸에서 늘 여백·옅은 바탕·유색 칸이다. counted 는 enoughTint 의 셈이고 유색 칸은 이를 넘지 않는다고 본다 (어긋나는 입력은 raster-61)
(declare-const white Int) (declare-const paper Int) (declare-const room Int) (declare-const dw Int) (declare-const dp Int) (declare-const tint Int) (declare-const dt Int) (declare-const counted Int)
(declare-const min Real) (declare-const few Real) (declare-const exporting Bool)
(define-fun none ((w Int) (p Int) (t Int)) Bool (and (< w min) (not (and exporting (>= (+ w p) min) (>= t few)))))
(assert (and (>= white 0) (>= paper 0) (>= dw 0) (>= dp 0) (<= (+ dw dp) room) (>= dt 0) (<= (+ tint dt) counted)))
(assert (and (< (+ white room) min) (or (not exporting) (< (+ white room paper) min) (< counted few))))
(check-sat) ; sat
(assert (not (and (none white paper tint) (none (+ white dw) (+ paper dp) (+ tint dt)))))
(check-sat) ; unsat
(pop)

; @id raster-62
; @say 가장 어두운 채널만 세어 여백이 모자라다고 본 쪽은 다 재도 undefined 다
; @src src/ocr/watermark.ts | const level = exporting ? MAX_SHADE + 1 : MIN_WHITE_CHANNEL, end = width * height * 4, limit = (end - minWhite * 4) / stride
; @src src/ocr/watermark.ts | shaded += (data[p] - level) >>> 31
; @src src/ocr/watermark.ts | if (lacksPaper(4004) && lacksPaper(4)) return
(push)
(declare-const pixels Int) (declare-const shaded Int) (declare-const white Int) (declare-const paper Int) (declare-const min Real) (declare-const exporting Bool)
; 흰 화소는 모든 채널이 245 이상, 옅은 바탕은 238 이상이라 그 채널이 level 미만인 화소와 겹치지 않는다
(assert (and (>= shaded 0) (>= white 0) (>= paper 0) (<= (+ shaded white (ite exporting paper 0)) pixels) (> shaded (/ (- (* 4 pixels) (* min 4)) 4))))
(check-sat) ; sat
(assert (not (and (< white min) (not (and exporting (>= (+ white paper) min))))))
(check-sat) ; unsat
(pop)

; @id raster-63
; @say 남은 칸을 세기 시작하는 자리는 늘 행의 첫 칸이다
; @src src/ocr/watermark.ts | for (let i = 0, top = 0; i < n; top += step) {
; @src src/ocr/watermark.ts | for (let x = 0; x < cols; x++, i++) {
; @src src/ocr/watermark.ts | for (let y = row(from); y < rows && seen < n * MIN_TINT_SHARE; y++)
(push)
(declare-const cols Int) (declare-const k Int) (declare-const i Int) (declare-const y Int)
; 바깥 고리 한 바퀴에 i 가 cols 만큼 는다. y = row(i) 다
(assert (and (>= cols 1) (>= k 0) (= i (* k cols)) (<= (* y cols) i) (< i (* (+ y 1) cols))))
(check-sat) ; sat
(assert (not (and (= y k) (= (* y cols) i) (= (+ i cols) (* (+ k 1) cols)))))
(check-sat) ; unsat
(pop)

; @id raster-64
; @say 겹쳐 찍힌 잉크의 자리로 0 번 화소는 나오지 않는다 (맞은편 종이가 쪽 밖이다). 부르는 곳도 undefined 하고만 견준다
; @src src/ocr/watermark.ts | const r = 2 * q - p, rx = 2 * x - i % cols * step - mid
; @src src/ocr/watermark.ts | if (rx < 0 || rx >= width
; @src src/ocr/watermark.ts | tint !== undefined && (!tinted || !sameTint(data, p, tint))
; @src src/ocr/watermark.ts | overprint(grid(data, g.width, rows * g.step, g.step), used) === undefined) return
(push)
(declare-const w Int) (declare-const x Int) (declare-const y Int) (declare-const col Int) (declare-const step Int) (declare-const mid Int)
(assert (and (>= w 256) (<= 0 x) (< x w) (>= y 0) (>= col 0) (>= step 3) (>= mid 1)))
(assert (>= (- (* 2 x) (* col step) mid) 0))
(check-sat) ; sat
(assert (= (+ (* y w) x) 0))
(check-sat) ; unsat
(pop)

; @id raster-65
; @say 가장자리 그림자를 볼 때 네 끝에서 (dx, dy) 를 더한 칸은 성분 상자의 그 변 위다
; @src src/ocr/watermark.ts | [[0, cy, left, 0], [cols - 1, cy, right + 1 - cols, 0], [cx, 0, 0, top], [cx, rows - 1, 0, bottom + 1 - rows]]
; @src src/ocr/watermark.ts | tones[(y + dy) * cols + x + dx]
(push)
(declare-const cols Int) (declare-const rows Int) (declare-const left Int) (declare-const top Int) (declare-const w Int) (declare-const h Int) (declare-const hw Int) (declare-const hh Int) (declare-const k Int)
(define-fun right () Int (+ left w (- 1)))
(define-fun bottom () Int (+ top h (- 1)))
(define-fun x () Int (ite (= k 0) left (ite (= k 1) (+ (- cols 1) (- (+ right 1) cols)) (+ left hw))))
(define-fun y () Int (ite (= k 2) top (ite (= k 3) (+ (- rows 1) (- (+ bottom 1) rows)) (+ top hh))))
(assert (and (>= left 0) (>= top 0) (>= w 5) (>= h 5) (< right cols) (< bottom rows) (<= (* 2 hw) w) (>= hw 0) (<= (* 2 hh) h) (>= hh 0) (<= 0 k 3)))
(check-sat) ; sat
(assert (not (and (<= left x right) (<= top y bottom) (or (= x left) (= x right) (= y top) (= y bottom)))))
(check-sat) ; unsat
(pop)

; @id raster-66
; @say 글상자 끝에서 센 칸 수는 성분 폭을 넘지 않고, 그때 보는 화소는 성분 상자 안이다
; @src src/ocr/watermark.ts | const at = (x: number, part: number) => ((top * step + Math.floor(part * size / 16)) * width + x) * 4
; @src src/ocr/watermark.ts | for (let i = 0; dir && i < w; i++) {
; @src src/ocr/watermark.ts | const x = (dir > 0 ? left + i : left + w - 1 - i) * step + mid
; @src src/ocr/watermark.ts | return i * 4 >= h ? dir * i : 0
; @src src/ocr/watermark.ts | return dir * w
(push)
(declare-const left Int) (declare-const top Int) (declare-const w Int) (declare-const h Int) (declare-const step Int) (declare-const mid Int) (declare-const i Int) (declare-const dir Int) (declare-const part Int) (declare-const dy Int)
(define-fun x () Int (+ (* (ite (> dir 0) (+ left i) (- (+ left w) 1 i)) step) mid))
(assert (and (>= left 0) (>= top 0) (>= step 3) (<= 1 mid) (< mid step) (<= 0 i) (< i w) (or (= dir 1) (= dir (- 1))) (<= 0 part 15)))
(assert (and (<= (* 16 dy) (* part h step)) (< (* part h step) (* 16 (+ dy 1))) (>= h 1)))
(check-sat) ; sat
(assert (not (and (<= (- w) (* dir i) w) (<= (* left step) x) (< x (* (+ left w) step)) (<= 0 dy) (< dy (* h step)))))
(check-sat) ; unsat
(pop)

; @id raster-67
; @say 긴 직선은 두 방향 모두 원래 농도에서 찾고 한꺼번에 뗀다: 표시한 칸은 0 이 되고 나머지는 그대로이며, 방향 차례와 상관없다
; @src src/ocr/watermark.ts | for (let at = i; at < end; at += stride) mask[at] = tones[at]
; @src src/ocr/watermark.ts | for (const i of shades) if (mask[i]) tones[i] = 0
(push)
(declare-const t Int) (declare-const across Bool) (declare-const down Bool)
; 칸 하나에서 두 방향이 차례로 표시한다. 표시하는 동안 농도 t 는 바뀌지 않고, 이어진 칸만 표시하므로 t > 0 이다
(define-fun mark ((m Int) (hit Bool)) Int (ite hit t m))
(define-fun one () Int (mark (mark 0 across) down))
(define-fun two () Int (mark (mark 0 down) across))
(define-fun after ((m Int)) Int (ite (not (= m 0)) 0 t))
(assert (and (>= t 0) (=> (or across down) (> t 0))))
(check-sat) ; sat
(assert (not (and (= one two) (= (after one) (ite (or across down) 0 t)) (=> (not (= one 0)) (= one t)))))
(check-sat) ; unsat
(pop)

; @id raster-68
; @say 반복 사선의 띠 번호와 횡단선·대각선 번호는 배열 안이다
; @src src/ocr/watermark.ts | bandOf = (i: number) => Math.floor((across(i) + row(i)) / bin)
; @src src/ocr/watermark.ts | const bands = new Uint32Array(Math.ceil((cols + rows) / bin))
; @src src/ocr/watermark.ts | const starts = new Int32Array(rows + cols), runs = new Int32Array(rows + cols)
; @src src/ocr/watermark.ts | const y = row(i), u = across(i), line = rows + u - y
(push)
(declare-const cols Int) (declare-const rows Int) (declare-const x Int) (declare-const y Int) (declare-const bin Int) (declare-const band Int) (declare-const count Int) (declare-const up Bool)
(define-fun u () Int (ite up x (- (- cols 1) x)))
(assert (and (>= bin 1) (<= 0 x) (< x cols) (<= 0 y) (< y rows)))
(assert (and (<= (* band bin) (+ u y)) (< (+ u y) (* (+ band 1) bin)) (>= (* count bin) (+ cols rows))))
(check-sat) ; sat
(assert (not (and (<= 0 band) (< band count) (<= 1 (- (+ rows u) y)) (< (- (+ rows u) y) (+ rows cols)) (<= 0 (+ u y)) (< (+ u y) (+ rows cols)))))
(check-sat) ; unsat
(pop)

; @id raster-71
; @say 띠의 넓이는 늘 0 보다 크다
; @src src/ocr/watermark.ts | const area = bin * Math.min(cols, rows, (i + 1) * bin, rows + cols - i * bin)
(push)
(declare-const cols Int) (declare-const rows Int) (declare-const bin Int) (declare-const i Int) (declare-const count Int)
(assert (and (>= cols 1) (>= rows 1) (>= bin 1) (<= 0 i) (< i count) (< (* (- count 1) bin) (+ cols rows))))
(check-sat) ; sat
(assert (not (and (> (* (+ i 1) bin) 0) (> (- (+ rows cols) (* i bin)) 0))))
(check-sat) ; unsat
(pop)

; ── watermark-gray.ts ──

; @id raster-72
; @say 짙은 사선의 농도는 110~144 다: 아무 칸도 못 세었으면(most = 0) 거기서 끝난다
; @src src/ocr/watermark-gray.ts | if (++this.counts[tone] > this.most) this.top = tone
; @src src/ocr/watermark-gray.ts | if (gray && v >= 110 && v < 145) grays.add(v)
; @src src/ocr/watermark-gray.ts | if (grays.most < n * 0.0015) return data
(push)
(declare-const top Int) (declare-const most Int) (declare-const v Int) (declare-const count Int) (declare-const n Int)
; count 는 이번에 센 농도 v 의 수(1 이상), 이미 v 가 top 이면 most 도 함께 는다
(define-fun most2 () Int (ite (= v top) count most))
(define-fun top2 () Int (ite (> count most2) v top))
(define-fun fine ((t Int) (m Int)) Bool (or (and (= t 0) (= m 0)) (and (<= 110 t 144) (>= m 1))))
(assert (and (fine top most) (<= 110 v 144) (>= count 1) (>= n 1)))
(check-sat) ; sat
(assert (not (and (fine top2 (ite (> count most2) count most2)) (=> (not (< most (* n 0.0015))) (<= 110 top 144)))))
(check-sat) ; unsat
(pop)

; @id raster-73
; @say 사선의 기울기는 0 으로 나누지 않는다
; @src src/ocr/watermark-gray.ts | if (vx < cols * cols * 0.025 || vy < rows * rows * 0.025 || cov * cov < 0.95 * vx * vy) return data
; @src src/ocr/watermark-gray.ts | const line = (x: number) => my + (x - mx) * cov / vx
(push)
(declare-const cols Int) (declare-const vx Real)
(assert (and (>= cols 85) (not (< vx (* cols cols 0.025)))))
(check-sat) ; sat
(assert (not (> vx 0)))
(check-sat) ; unsat
(pop)

; @id raster-74
; @say 획 둘레 화소를 두 번 보지 않는다: 열마다 이미 본 행 아래에서 시작하고 본 끝은 내려가기만 한다
; @src src/ocr/watermark-gray.ts | end = Math.min(height - 1 - pad, cy + radius)
; @src src/ocr/watermark-gray.ts | for (let y = Math.max(pad, bottom[x] + 1, cy - radius); y <= end; y++) visit((y * width + x) * 4)
; @src src/ocr/watermark-gray.ts | bottom[x] = end
(push)
(declare-const last Int) (declare-const r Int) (declare-const before Int) (declare-const cy Int) (declare-const pad Int) (declare-const y Int)
(define-fun end ((c Int)) Int (ite (< last (+ c r)) last (+ c r)))
(define-fun start () Int (let ((a (ite (> pad (+ (end before) 1)) pad (+ (end before) 1)))) (ite (> a (- cy r)) a (- cy r))))
; 칸은 위에서부터 오므로 before <= cy 다. last = 높이-1-pad
(assert (and (>= r 1) (>= pad 1) (>= last pad) (<= 0 before cy) (<= start y (end cy))))
(check-sat) ; sat
(assert (not (and (> y (end before)) (>= (end cy) (end before)) (<= pad y last))))
(check-sat) ; unsat
(pop)

; @id raster-88
; @say 획 둘레 화소를 빠뜨리지도 않는다: 건너뛴 행은 바로 앞 칸이 이미 본 행이고, 첫 칸이 건너뛰는 0 행은 어차피 가장자리다
; @src src/ocr/watermark-gray.ts | for (const i of cells) {
; @src src/ocr/watermark-gray.ts | for (let i = cols; i < n - cols; i++) {
; @src src/ocr/watermark-gray.ts | const bottom = new Uint32Array(width), radius = step * 2
; @src src/ocr/watermark-paper.ts | aroundStroke(g, band, tinted ? 2 : 1, p => {
(push)
(declare-const last Int) (declare-const r Int) (declare-const before Int) (declare-const cy Int) (declare-const pad Int) (declare-const y Int) (declare-const first Bool)
(define-fun end ((c Int)) Int (ite (< last (+ c r)) last (+ c r)))
(define-fun bottom () Int (ite first 0 (end before)))
(assert (and (>= r 1) (>= pad 1) (>= last pad) (<= 0 before cy) (<= pad y (end cy)) (>= y (- cy r))))
(check-sat) ; sat
(assert (not (or (> y bottom) (and (not first) (<= (- before r) y (end before))))))
(check-sat) ; unsat
(pop)

; @id raster-75
; @say 짙은 사선에서 바꾼 화소는 어두워지지 않고, 농도 하한보다 어두운 잉크는 바꾸지 않는다
; @src src/ocr/watermark-gray.ts | if (v >= Math.max(110, peak - 14) && v < 250 && chroma(p) <= 8
; @src src/ocr/watermark-gray.ts | out[p] = out[p + 1] = out[p + 2] = Math.min(255, Math.round(v * 255 / peak))
(push)
(declare-const v Int) (declare-const peak Int) (declare-const q Int)
(assert (and (<= 110 peak 144) (>= v 110) (>= v (- peak 14)) (< v 250) (<= (* 2 peak q) (+ (* 510 v) peak)) (< (+ (* 510 v) peak) (* 2 peak (+ q 1)))))
(check-sat) ; sat
; 채널 차가 8 이하라 가장 밝은 채널(v+8)보다도 어두워지지 않는다
(assert (not (and (<= (ite (< (+ v 8) 255) (+ v 8) 255) (ite (< q 255) q 255)) (<= v 255))))
(check-sat) ; unsat
(pop)

; @id raster-76
; @say 띠 안에 획이 없으면 첫 번째 겹침 검사에서 원본을 돌려준다 (0 >= 0). 그 검사는 적어도 한 번 돈다
; @src src/ocr/watermark-gray.ts | for (let dx = Math.max(4, Math.round(cols * 0.03)); dx < cols * 0.23; dx++) {
; @src src/ocr/watermark-gray.ts | >= sample.length * 0.6) return data
(push)
(declare-const cols Int) (declare-const r Int) (declare-const hits Int) (declare-const size Int)
(assert (and (>= cols 85) (<= (- r 0.5) (* cols 0.0301)) (<= 0 hits size) (= size 0)))
(check-sat) ; sat
(assert (not (and (< (ite (> r 4) r 4) (* cols 0.2299)) (>= hits (* size 0.6)))))
(check-sat) ; unsat
(pop)

; ── watermark-paper.ts ──

; @id raster-83
; @say 색지 표본은 12만 개를 넘지 않아 채널 합이 32비트 안이다
; @fp w·h/120000 이 제곱수가 아니면 제곱근이 정수에서 1e-9 넘게 떨어져 올림이 같다
; @src src/ocr/watermark-paper.ts | Math.max(2, Math.round(Math.min(width, height) / 220), Math.ceil(Math.sqrt(width * height / 120_000)))
; @src src/ocr/watermark-gray.ts | red = new Uint32Array(256)
(push)
(declare-const w Int) (declare-const h Int) (declare-const step Int) (declare-const cols Int) (declare-const rows Int)
(assert (and (>= w 1) (>= h 1) (>= step 2) (<= (* w h) (* 120000 step step)) (<= 0 cols) (<= 0 rows) (<= (* cols step) w) (<= (* rows step) h)))
(check-sat) ; sat
(assert (not (and (<= (* cols rows) 120000) (< (* 255 120000) 4294967296))))
(check-sat) ; unsat
(pop)

; @id raster-85
; @say 종이색과 문구색의 평균은 한 칸이라도 센 뒤에만 나눈다
; @src src/ocr/watermark-paper.ts | if (Math.min(papers.most, tinted ? dim : n) < n * MIN_PAPER_SHARE) return undefined
; @src src/ocr/watermark-paper.ts | if (colors.most < n * 0.001 || colors.most <= grays.most) return data
; @src src/ocr/watermark-gray.ts | get tint() { return [this.red, this.blue].map(sum => sum[this.top] / this.most) }
(push)
(declare-const n Int) (declare-const papers Int) (declare-const other Int) (declare-const colors Int)
(assert (and (>= n 1) (not (< (ite (< papers other) papers other) (* n 0.06))) (not (< colors (* n 0.001)))))
(check-sat) ; sat
(assert (not (and (> papers 0) (> colors 0))))
(check-sat) ; unsat
(pop)

; @id raster-87
; @say 유색 문구의 농도는 종이보다 12% 넘게 어두워 혼합 비율의 분모가 18 이상이다
; @src src/ocr/watermark-paper.ts | (tinted ? r + v + b < 3 * MIN_PAPER || Math.max(r, v, b) - dark > 255 - MIN_PAPER : dark < MIN_PAPER)) continue
; @src src/ocr/watermark-paper.ts | if (v < paper * 0.62 || v > paper * 0.88 || data[p + 3] < 255) continue
; @src src/ocr/watermark-paper.ts | ([r, b][k] - mean) / (paper - peak)
(push)
(declare-const r Int) (declare-const paper Int) (declare-const b Int) (declare-const peak Int)
(define-fun within ((p Int) (q Int)) Bool (<= (- 63) (- p q) 63))
(assert (and (<= 0 r 255) (<= 0 paper 255) (<= 0 b 255) (or (and (>= r 192) (>= paper 192) (>= b 192)) (and (>= (+ r paper b) 576) (within r paper) (within r b) (within paper b)))))
(assert (not (> peak (* paper 0.88))))
(check-sat) ; sat
(assert (not (and (>= paper 150) (>= (- paper peak) 18))))
(check-sat) ; unsat
(pop)

; @id raster-89
; @say 획의 안쪽인지 보는 5×5 와 상하좌우 화소는 쪽 안이다
; @src src/ocr/watermark-gray.ts | for (let x = Math.max(pad, cx - radius); x <= Math.min(width - 1 - pad, cx + radius); x++) {
; @src src/ocr/watermark-paper.ts | core(p + ((Math.floor(k / 5) - 2) * width + k % 5 - 2) * 4)
; @src src/ocr/watermark-paper.ts | if (tinted ? !core(p) || !deep(p)
(push)
(declare-const size Int) (declare-const x Int) (declare-const tinted Bool) (declare-const d Int)
(define-fun pad () Int (ite tinted 2 1))
(assert (and (<= pad x (- size 1 pad)) (<= (- pad) d pad)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ x d)) (< (+ x d) size))))
(check-sat) ; unsat
(pop)

; @id raster-90
; @say 획의 무게중심은 획 칸이 하나 이상일 때만 구한다
; @src src/ocr/watermark-paper.ts | if (strokes.length < n * 0.0015 || strokes.length > n * 0.05) return data
; @src src/ocr/watermark-gray.ts | if (count < n * 0.005 || count > n * 0.06
; @src src/ocr/watermark-gray.ts | cells.reduce((sum, i) => sum + f(i % cols, row(i)), 0) / cells.length
(push)
(declare-const n Int) (declare-const count Int)
(assert (and (>= n 1) (not (< count (* n 0.0015)))))
(check-sat) ; sat
(assert (not (>= count 1)))
(check-sat) ; unsat
(pop)

; ── watermark-rings.ts ──

; @id raster-91
; @say 원 맞춤의 행렬식이 0 보다 크면 분산의 합도 0 보다 크고 타원 비는 1 보다 작다. 행렬식이 0 이라 반지름이 NaN 이면 견줌이 거짓이라 거부한다
; @src src/ocr/watermark-rings.ts | const det = 2 * (xx * yy - xy * xy)
; @src src/ocr/watermark-rings.ts | if (!(det > 0 && radius >= longer * 0.4 && radius <= longer * 0.75)) return false
; @src src/ocr/watermark-rings.ts | const skew = Math.hypot(xx - yy, 2 * xy) / (xx + yy)
(push)
(declare-const xx Real) (declare-const yy Real) (declare-const xy Real)
(assert (and (>= xx 0) (>= yy 0) (> (- (* xx yy) (* xy xy)) 0)))
(check-sat) ; sat
(assert (not (and (> (+ xx yy) 0) (< (+ (* (- xx yy) (- xx yy)) (* 4 xy xy)) (* (+ xx yy) (+ xx yy))))))
(check-sat) ; unsat
(pop)

; @id raster-92
; @say 반지름마다 센 방향 수는 16 을 넘지 않아 8비트 안이고, 두 원의 끝을 넓힐 때 배열 밖은 undefined 라 멈춘다
; @src src/ocr/watermark-rings.ts | const counts = new Uint8Array(Math.ceil(radius * step * 1.75))
; @src src/ocr/watermark-rings.ts | for (let turn = 0; turn < 16; turn++) {
; @src src/ocr/watermark-rings.ts | if (Math.abs(low((y * width + x) * 4) - tone) <= tolerance) counts[j]++
; @src src/ocr/watermark-rings.ts | while (counts[first - 1] > 4) first--
(push)
(declare-const turn Int) (declare-const count Int) (declare-const hit Bool)
(assert (and (<= 0 turn 15) (<= 0 count turn)))
(check-sat) ; sat
(assert (not (and (<= (ite hit (+ count 1) count) (+ turn 1)) (<= (ite hit (+ count 1) count) 255))))
(check-sat) ; unsat
(pop)

; @id raster-93
; @say 두 겹 테두리로 지킬 화소는 쪽 안이고, 표시한 화소는 다시 바뀌지 않아 원본 값 그대로다
; @src src/ocr/watermark-gray.ts | for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
; @src src/ocr/watermark-gray.ts | for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) if (test((y * w + x) * unit, x, y)) return true
; @src src/ocr/watermark-rings.ts | if (r2 >= inner ** 2 && r2 <= outer ** 2) keep(p)
; @src src/ocr/watermark.ts | protect = (p: number) => { done[p / 4] = 1 }
; @src src/ocr/watermark.ts | if (done[q]) continue
(push)
(declare-const kept Bool) (declare-const written Bool)
(assert (=> written (not kept)))
(declare-const w Int) (declare-const h Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const x Int) (declare-const y Int)
(assert (and (>= x x0) (>= x 0) (< x w) (< x x1) (>= y y0) (>= y 0) (< y h) (< y y1)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ (* y w) x)) (< (+ (* y w) x) (* w h)) (=> kept (not written)))))
(check-sat) ; unsat
(pop)
