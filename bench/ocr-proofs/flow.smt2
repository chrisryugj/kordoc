; OCR 흐름과 옵션의 불변조건 — 쪽 그리기, 영역 자르기, 이음매, 이미지 배율, 쪽 그림 상한, 제한 시간. 확인: node bench/ocr-proofs/run.mjs flow
; 정의역이 유한하거나 함수를 돌려야 보이는 규칙은 tests/ocr-inv-flow.test.ts 에 있다
(define-fun max2 ((a Real) (b Real)) Real (ite (> a b) a b))
(define-fun min2 ((a Real) (b Real)) Real (ite (< a b) a b))
(define-fun floor ((a Real)) Real (to_real (to_int a)))
(define-fun ceil ((a Real)) Real (- (floor (- a))))
(define-fun round ((a Real)) Real (floor (+ a 0.5)))

; @id flow-01
; @say 쪽을 그리는 배율 s 가 fit 이하이면 래스터 화소는 2400만 이하다. W·H 는 쪽 크기(pt), fw·fh 는 pdfium 이 먼저 내린 크기다(시험이 진짜 pdfium 으로 본다)
; @fp 곱셈의 상대 오차는 1e-15 아래라 상한을 넘더라도 2400만의 1e-7 화소 안이고, 화소 수는 정수라 상한을 넘지 못한다
; @src src/ocr/pdf-ocr.ts | const fit = Math.sqrt(MAX_OCR_PIXELS / Math.max(1, w * h))
; @src src/ocr/pdf-ocr.ts | return { scale: Math.min(OCR_RENDER_SCALE, fit), fit }
; @src src/ocr/pdf-ocr.ts | page.render({ scale: closer ? drawn * 2 : drawn, render: retainPdfiumRgba })
; @src src/ocr/raster-ocr.ts | export const MAX_OCR_PIXELS = 24_000_000
(push)
(declare-const W Real) (declare-const H Real) (declare-const fw Real) (declare-const fh Real)
(declare-const s Real) (declare-const rw Real) (declare-const rh Real)
(assert (and (<= 0 fw W) (<= 0 fh H) (< 0 s) (<= (* s s (* W H)) 24000000)))
(assert (and (<= 0 rw (* fw s)) (<= 0 rh (* fh s))))
(check-sat) ; sat
(assert (not (<= (* rw rh) 24000000)))
(check-sat) ; unsat
(pop)

; @id flow-02.scale
; @say 그림 영역 쪽을 두 배로 그리는 것은 쪽 배율이 꼭 3 일 때뿐이다
; @src src/ocr/pdf-ocr.ts | const OCR_RENDER_SCALE = 3
; @src src/ocr/pdf-ocr.ts | return { scale: Math.min(OCR_RENDER_SCALE, fit), fit }
; @src src/ocr/pdf-ocr.ts | const closer = regions && mode === "builtin" && drawn * 2 <= fit
(push)
(declare-const fit Real)
(define-fun drawn () Real (min2 3 fit))
(assert (and (> fit 0) (<= (* drawn 2) fit)))
(check-sat) ; sat
(assert (not (= drawn 3)))
(check-sat) ; unsat
(pop)

; @id flow-02.size
; @say 그때 두 배 래스터의 폭은 짝수이고, 반으로 줄인 폭은 배율 3 으로 그린 폭과 같다
; @src src/ocr/pdf-ocr.ts | const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H * 4)
; @src src/ocr/pdf-ocr.ts | const { rgba, width, height } = closer ? halve(full) : full
(push)
(declare-const fw Int)
(define-fun full () Int (to_int (* (to_real fw) 6.0)))
(assert (>= fw 0))
(check-sat) ; sat
(assert (not (and (= (* 2 (div full 2)) full) (= (div full 2) (to_int (* (to_real fw) 3.0))))))
(check-sat) ; unsat
(pop)

; @id flow-03.value
; @say 2×2 평균은 0..255 이고 네 값의 가장 작은 값과 큰 값 사이다
; @src src/ocr/pdf-ocr.ts | out[o + c] = (src[a + c] + src[a + 4 + c] + src[b + c] + src[b + 4 + c] + 2) >> 2
(push)
(declare-const a (_ BitVec 32)) (declare-const b (_ BitVec 32)) (declare-const c (_ BitVec 32)) (declare-const d (_ BitVec 32))
(declare-const lo (_ BitVec 32)) (declare-const hi (_ BitVec 32))
(define-fun mean () (_ BitVec 32) (bvashr (bvadd a b c d #x00000002) #x00000002))
(assert (and (bvule hi #x000000ff) (bvule lo a) (bvule a hi) (bvule lo b) (bvule b hi) (bvule lo c) (bvule c hi) (bvule lo d) (bvule d hi)))
(check-sat) ; sat
(assert (not (and (bvule lo mean) (bvule mean hi))))
(check-sat) ; unsat
(pop)

; @id flow-03.index
; @say 읽는 마지막 자리는 w*h*4 안, 쓰는 마지막 자리는 W*H*4 안이다
; @src src/ocr/pdf-ocr.ts | const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H * 4)
; @src src/ocr/pdf-ocr.ts | for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
; @src src/ocr/pdf-ocr.ts | const a = ((2 * y) * w + 2 * x) * 4, b = a + w * 4, o = (y * W + x) * 4
(push)
(declare-const w Real) (declare-const h Real) (declare-const HW Real) (declare-const HH Real) (declare-const x Real) (declare-const y Real)
(assert (and (<= (* 2 HW) w) (<= (* 2 HH) h) (<= 0 x (- HW 1)) (<= 0 y (- HH 1))))
(define-fun a () Real (* (+ (* 2 y w) (* 2 x)) 4))
(define-fun b () Real (+ a (* w 4)))
(define-fun o () Real (* (+ (* y HW) x) 4))
(check-sat) ; sat
(assert (not (and (< (+ b 4 3) (* w h 4)) (< (+ o 3) (* HW HH 4)))))
(check-sat) ; unsat
(pop)

; @id flow-04
; @say 붉은빛과 푸른빛을 두 번 바꾸면 원래 화소이고, 한 번 바꿔도 초록과 알파는 그대로다
; @src src/ocr/pdf-ocr.ts | for (let i = 0; i < data.length; i += 4) { const red = data[i] data[i] = data[i + 2] data[i + 2] = red }
(push)
(declare-const m (Array Int (_ BitVec 8))) (declare-const i Int) (declare-const j Int)
(define-fun swap ((d (Array Int (_ BitVec 8)))) (Array Int (_ BitVec 8)) (store (store d i (select d (+ i 2))) (+ i 2) (select d i)))
(assert (and (<= 0 j) (not (= j i)) (not (= j (+ i 2)))))
(check-sat) ; sat
(assert (not (and (= (swap (swap m)) m) (= (select (swap m) j) (select m j)))))
(check-sat) ; unsat
(pop)

; @id flow-10
; @say 버린 줄이 많은 쪽을 다시 읽는 검출 긴 변은 처음보다 크고 4096 이하다. 긴 변 L 은 옵션 검증이 32 이상으로 받는다
; @fp 5L/3 의 소수부는 0·1/3·2/3 이라 반올림 경계에서 멀다
; @src src/ocr/raster-ocr.ts | t.detLongSide >= DET_MAX_LONG_SIDE
; @src src/ocr/raster-ocr.ts | detLongSide: Math.min(DET_MAX_LONG_SIDE, Math.round(t.detLongSide * REDETECT.scale))
; @src src/ocr/raster-ocr.ts | const REDETECT = { minDropped: 15, minShare: 0.15, scale: 5 / 3 }
; @src src/ocr/engine-params.ts | export const DET_MAX_LONG_SIDE = 4096
; @src src/ocr/options.ts | side < 32 || side > 4096
(push)
(declare-const L Int)
; round(5L/3) = floor((10L + 3) / 6)
(define-fun again () Int (ite (< (div (+ (* 10 L) 3) 6) 4096) (div (+ (* 10 L) 3) 6) 4096))
(assert (and (>= L 32) (< L 4096)))
(check-sat) ; sat
(assert (not (and (> again L) (<= again 4096))))
(check-sat) ; unsat
(pop)

; @id flow-12
; @say 손글씨 다시 읽기가 빈 목록을 내면(돌릴 쪽이라고 본 때) 그 결과를 쓰지 않는다: 처음 결과를 두거나, GPU 오차만큼 붙었으면 CPU 로 다시 정한다
; @src src/ocr/raster-ocr.ts | return n ? sum / n : 0
; @src src/ocr/raster-ocr.ts | const now = meanConfidence(alt.items)
; @src src/ocr/raster-ocr.ts | if (aboveMean(auto.gain, now - mean, base, alt)) return base
; @src src/ocr/raster-ocr.ts | const AUTO_REC = { pageConf: 0.9, gain: 0.06 }
; @src src/ocr/raster-ocr.ts | const DEFAULT_AUTO_REC = { pageConf: 0.9, gain: 0.08,
; @src src/ocr/raster-ocr.ts | if (total && gap <= total) {
(push)
(declare-const gain Real) (declare-const mean Real) (declare-const total Real)
(define-fun now () Real 0.0)
(define-fun gap () Real (abs (- gain (- now mean))))
(define-fun closeCall () Bool (and (not (= total 0)) (<= gap total)))
(assert (and (or (= gain 0.06) (= gain 0.08)) (<= 0 mean 1) (>= total 0)))
(check-sat) ; sat
(assert (not (or closeCall (> gain (- now mean)))))
(check-sat) ; unsat
(pop)

; @id flow-21
; @say 잘라 낸 영역은 래스터 안이고 폭과 높이가 16 이상이다. 가로 한 축으로 보인다 (세로는 뒤집은 좌표로 같은 식). 영역 좌표는 유한한 수다
; @src src/ocr/pdf-ocr.ts | const x0 = Math.max(0, Math.floor(r.x1 * scale)), y0 = Math.max(0, Math.floor((pdfH - r.y2) * scale))
; @src src/ocr/pdf-ocr.ts | const w = Math.min(width, Math.ceil(r.x2 * scale)) - x0, h = Math.min(height, Math.ceil((pdfH - r.y1) * scale)) - y0
; @src src/ocr/pdf-ocr.ts | if (w < 16 || h < 16) return null
(push)
(declare-const p1 Real) (declare-const p2 Real) (declare-const width Int)
(define-fun x0 () Real (max2 0 (floor p1)))
(define-fun w () Real (- (min2 (to_real width) (ceil p2)) x0))
(assert (and (>= width 0) (not (< w 16))))
(check-sat) ; sat
(assert (not (and (<= 0 x0) (<= (+ x0 w) (to_real width)) (>= w 16))))
(check-sat) ; unsat
(pop)

; @id flow-22
; @say 두 배 래스터에서 읽은 상자와 글자 틈은 같은 식으로 쪽 래스터에 옮겨지고, 두 배 배율로 나눈 자리와 쪽 배율로 나눈 자리가 같다
; @src src/ocr/pdf-ocr.ts | const half = (b: { x: number; y: number; w: number; h: number }) => ({ x: (b.x + x0) / 2, y: (b.y + y0) / 2, w: b.w / 2, h: b.h / 2 })
; @src src/ocr/pdf-ocr.ts | copyOcrTextGaps(it, placed, 0.5, x0 / 2)
; @src src/ocr/pdf-ocr.ts | closerRead(twice, pdfH, scale * 2, r, engine, { ...tuning, slack: limit }, stats)
; @src src/ocr/text-gaps.ts | gaps.map(g => ({ ...g, left: g.left * scale + offsetX, right: g.right * scale + offsetX }))
(push)
(declare-const x Real) (declare-const x0 Real) (declare-const scale Real) (declare-const near Real) (declare-const page Real)
(define-fun half () Real (/ (+ x x0) 2))
(assert (and (> scale 0) (= (* near (* scale 2)) (+ x x0)) (= (* page scale) half)))
(check-sat) ; sat
(assert (not (and (= half (+ (* x 0.5) (/ x0 2))) (= near page))))
(check-sat) ; unsat
(pop)

; @id flow-26
; @say 홀로 남은 상자를 다시 넣는 훑기는 줄마다 한 번이고, 줄 수와 상자 수는 그대로이며 옮긴 줄은 빈다. l·t 는 옮기기 전 두 줄의 상자 수, k 는 다음에 볼 줄이다
; @src src/ocr/ocr-blocks.ts | for (const alone of lines) { if (alone.length !== 1) continue
; @src src/ocr/ocr-blocks.ts | const target = lines.find(l => l !== alone && l.length > 0 && accepts(l, alone[0]))
; @src src/ocr/ocr-blocks.ts | if (target) target.push(alone.pop()!)
(push)
(declare-const n Int) (declare-const k Int) (declare-const l Int) (declare-const t Int) (declare-const rest Int) (declare-const found Bool)
(define-fun l2 () Int (ite (and (= l 1) found) (- l 1) l))
(define-fun t2 () Int (ite (and (= l 1) found) (+ t 1) t))
(assert (and (<= 0 k) (< k n) (>= l 0) (>= rest 0) (=> found (> t 0))))
(check-sat) ; sat
(assert (not (and (= (+ l2 t2 rest) (+ l t rest)) (or (= l2 l) (= l2 0)) (>= t2 t) (<= 0 (- n (+ k 1))) (< (- n (+ k 1)) (- n k)))))
(check-sat) ; unsat
(pop)

; @id flow-28.init
; @say 한 줄의 첫 상자는 폭이 1 이상이라 왼쪽 끝이 오른쪽 끝보다 1 이상 앞이다. 좌표는 0.5px 단위 정수로 둔다(두 배로 다시 읽은 상자는 정수의 절반이다)
; @src src/ocr/ocr-blocks.ts | x: it.x, right: it.x + it.w, bottom: it.y + it.h, space: false
(push)
(declare-const x Int) (declare-const w Int)
(assert (>= w 2))
(check-sat) ; sat
(assert (not (<= x (- (+ x w) 2))))
(check-sat) ; unsat
(pop)

; @id flow-28.step
; @say 이웃 L·R 의 이음매를 가르면 L.x < L.right <= R.x < R.right 이고, R 도 왼쪽 끝이 오른쪽 끝보다 1 이상 앞이라 다음 이웃으로 이어진다. lx 는 앞 이음매에서 이미 밀린 자리, lx0 은 원래 자리다
; @fp 좌표는 수만 px 이하라 반올림 오차가 1e-10 아래다. 0.5px 간격을 뒤집지 못한다
; @src src/ocr/ocr-blocks.ts | const overlap = Math.min(it.x + it.w, o.x + o.w) - Math.max(it.x, o.x), apart = Math.max(0, -overlap) if (overlap >= Math.min(it.w, o.w) / 2) return false
; @src src/ocr/ocr-blocks.ts | row.sort((a, b) => a.it.x - b.it.x)
; @src src/ocr/ocr-blocks.ts | if (R.x >= L.right) continue
; @src src/ocr/ocr-blocks.ts | const mid = (R.x + L.right) / 2, half = Math.min(L.it.h, R.it.h) * 0.15
; @src src/ocr/ocr-blocks.ts | L.right = Math.max(L.x + 1, mid - half)
; @src src/ocr/ocr-blocks.ts | R.x = Math.max(L.right, Math.min(R.right - 1, mid + half))
(push)
(declare-const lx Real) (declare-const lx0 Int) (declare-const lr Int) (declare-const rx Int) (declare-const rr Int) (declare-const half Real)
(define-fun lap () Real (- (min2 (to_real lr) (to_real rr)) (max2 (to_real lx0) (to_real rx))))
(define-fun mid () Real (/ (+ (to_real rx) (to_real lr)) 2))
(define-fun lr1 () Real (ite (>= rx lr) (to_real lr) (max2 (+ lx 2) (- mid half))))
(define-fun rx1 () Real (ite (>= rx lr) (to_real rx) (max2 lr1 (min2 (- (to_real rr) 2) (+ mid half)))))
(assert (and (<= lx0 rx) (>= (- lr lx0) 2) (>= (- rr rx) 2) (<= lx (- (to_real lr) 2)) (>= half 0)))
(assert (< lap (/ (min2 (to_real (- lr lx0)) (to_real (- rr rx))) 2)))
(check-sat) ; sat
(assert (not (and (< lx lr1) (<= lr1 rx1) (<= rx1 (- (to_real rr) 2)))))
(check-sat) ; unsat
(pop)

; @id flow-30
; @say 글자 크기는 1 이상인 정수다. v 는 it.h / scale / 0.9 로, scale 이 0 이 아니라 유한한 수다
; @src src/ocr/ocr-blocks.ts | fontSize: Math.max(1, Math.round(it.h / scale / 0.9))
(push)
(declare-const v Real)
(define-fun size () Int (ite (> (to_int (+ v 0.5)) 1) (to_int (+ v 0.5)) 1))
(assert (> v 0))
(check-sat) ; sat
(assert (not (>= size 1)))
(check-sat) ; unsat
(pop)

; @id flow-33
; @say 제목 수준은 1 또는 2 이고, 위아래 두 제목을 이은 상자의 높이는 두 높이의 합 이상, 폭은 두 폭 가운데 큰 것 이상이다. 이을 때마다 블록이 하나 준다
; @src src/ocr/ocr-blocks.ts | b.level = big || (chapter && !/^제\s*\d+\s*절/.test(text)) ? 1 : 2
; @src src/ocr/ocr-blocks.ts | const top = p.y + p.height, right = Math.max(p.x + p.width, q.x + q.width), gap = p.y - (q.y + q.height), x = Math.min(p.x, q.x)
; @src src/ocr/ocr-blocks.ts | if (gap < 0 || gap > size * (marker ? 3 : 1.2)
; @src src/ocr/ocr-blocks.ts | a.level = Math.min(a.level ?? 2, b.level ?? 2)
; @src src/ocr/ocr-blocks.ts | a.bbox = { ...p, x, y: q.y, width: right - x, height: top - q.y } blocks.splice(i, 1)
(push)
(declare-const px Real) (declare-const py Real) (declare-const pw Real) (declare-const ph Real) (declare-const qx Real) (declare-const qy Real) (declare-const qw Real) (declare-const qh Real)
(declare-const bigA Bool) (declare-const bigB Bool)
(define-fun level ((big Bool)) Int (ite big 1 2))
(define-fun joined () Int (ite (< (level bigA) (level bigB)) (level bigA) (level bigB)))
(define-fun width () Real (- (max2 (+ px pw) (+ qx qw)) (min2 px qx)))
(define-fun height () Real (- (+ py ph) qy))
(assert (and (>= pw 0) (>= ph 0) (>= qw 0) (>= qh 0) (not (< (- py (+ qy qh)) 0))))
(check-sat) ; sat
(assert (not (and (<= 1 joined 2) (>= height (+ ph qh)) (>= width (max2 pw qw)))))
(check-sat) ; unsat
(pop)

; @id flow-36
; @say OCR 없이 그리는 쪽이 예산에서 잡는 폭은 실제로 그리는 폭 이상이다 (높이도 같은 식)
; @fp 두 곱은 같은 배율을 곱하고 fw <= w 라 반올림한 곱의 크기 차례도 같다
; @src src/ocr/pdf-ocr.ts | if (!out.reserve(Math.ceil(w * scale) * Math.ceil(h * scale))) continue
(push)
(declare-const w Real) (declare-const fw Real) (declare-const s Real) (declare-const real Real) (declare-const asked Real)
(assert (and (<= 0 fw w) (> s 0) (= real (* fw s)) (= asked (* w s))))
(check-sat) ; sat
(assert (not (<= (floor real) (ceil asked))))
(check-sat) ; unsat
(pop)

; @id flow-37
; @say 폭과 높이가 0 보다 크면 이미지 배율은 0 보다 크고, 가로와 세로를 바꿔도 같다. q 는 √2, r 은 긴 변 / 짧은 변이다
; @fp 문턱에 딱 걸린 비(33/25)는 반올림에 따라 갈래가 갈리지만, 어느 갈래든 0 보다 크고 가로·세로와 무관하다
; @src src/ocr/image-ocr.ts | if (densityDpi && densityDpi >= 100 && densityDpi <= 1200) return densityDpi / 72
; @src src/ocr/image-ocr.ts | const long = Math.max(width, height), short = Math.min(width, height)
; @src src/ocr/image-ocr.ts | if (Math.abs(r / Math.SQRT2 - 1) <= 0.02) return long / 842
; @src src/ocr/image-ocr.ts | if (Math.abs(r / (11 / 8.5) - 1) <= 0.02) return long / 792
; @src src/ocr/image-ocr.ts | if (!skewed && Math.abs(r / (257 / 188) - 1) <= 0.02) return long / 728.5
; @src src/ocr/image-ocr.ts | const IMAGE_SCALE = 3
(push)
(declare-const w Real) (declare-const h Real) (declare-const dpi Real) (declare-const skewed Bool) (declare-const q Real) (declare-const r Real)
(define-fun near ((v Real) (c Real)) Bool (<= (abs (- v c)) (* 0.02 c)))
(define-fun scaleOf ((long Real)) Real
  (ite (<= 100 dpi 1200) (/ dpi 72) (ite (near r q) (/ long 842) (ite (near r (/ 22 17)) (/ long 792) (ite (and (not skewed) (near r (/ 257 188))) (/ long 728.5) 3)))))
(assert (and (> w 0) (> h 0) (> q 0) (= (* q q) 2) (= (* r (min2 w h)) (max2 w h))))
(check-sat) ; sat
(assert (not (and (> (scaleOf (max2 w h)) 0) (= (scaleOf (max2 w h)) (scaleOf (max2 h w))) (= (min2 w h) (min2 h w)))))
(check-sat) ; unsat
(pop)

; @id flow-38
; @say 판형 구간은 A판과 4·6배판만 겹친다. Letter 는 둘과 떨어져 있어 먼저 보는 차례가 답을 바꾸지 않는다
; @fp 구간 사이가 0.019 넘게 떨어져 있어 반올림 오차로 겹치지 않는다
; @src src/ocr/image-ocr.ts | if (Math.abs(r / Math.SQRT2 - 1) <= 0.02) return long / 842 if (Math.abs(r / (11 / 8.5) - 1) <= 0.02) return long / 792 if (!skewed && Math.abs(r / (257 / 188) - 1) <= 0.02) return long / 728.5
(push)
(declare-const q Real) (declare-const r Real)
(define-fun near ((c Real)) Bool (<= (abs (- r c)) (* 0.02 c)))
(assert (and (> q 0) (= (* q q) 2)))
(push)
(assert (and (near q) (near (/ 257 188))))
(check-sat) ; sat
(pop)
(assert (near (/ 22 17)))
(check-sat) ; sat
(assert (or (near q) (near (/ 257 188))))
(check-sat) ; unsat
(pop)

; @id flow-39
; @say 줄여 읽은 이미지의 지면 폭(pt)은 줄이지 않은 폭으로 잰 배율 S 로만 정해진다. 줄인 비율 k 는 지워진다. 가로와 세로를 같은 비율로 줄인다
; @fp 줄인 변은 정수로 내려 비가 1px 만큼 흔들린다. 판형 문턱에 그만큼 붙은 그림은 줄이기 전과 다른 갈래의 S 를 쓸 수 있다
; @src src/ocr/image-ocr.ts | const scale = imageScale(width / shrink, height / shrink, density, !!photo || straight.angle !== 0 || !!straight.dewarp) * shrink
; @src src/ocr/image-ocr.ts | blocks: ocrItemsToBlocks(items, page, read.width / scale, pdfH, scale, extraLines, options?.tables !== false)
(push)
(declare-const w0 Real) (declare-const k Real) (declare-const S Real) (declare-const width Real) (declare-const scale Real) (declare-const pt Real)
(assert (and (> w0 0) (< 0 k) (<= k 1) (> S 0) (= width (* w0 k)) (= scale (* S k)) (= (* pt scale) width)))
(check-sat) ; sat
(assert (not (= (* pt S) w0)))
(check-sat) ; unsat
(pop)

; @id flow-40
; @say 줄인 이미지의 화소는 2400만 이하다. 두 변이 모두 1px 이상으로 줄 때(한 변이 1px 로 올라가면 flow-40.thin)
; @src src/ocr/image-ocr.ts | const shrink = w0 * h0 > MAX_OCR_PIXELS ? Math.sqrt(MAX_OCR_PIXELS / (w0 * h0)) : 1
; @src src/ocr/image-ocr.ts | const side = (v: number) => Math.min(MAX_OCR_PIXELS, Math.max(1, Math.floor(v * shrink)))
; @src src/ocr/image-ocr.ts | if (shrink < 1) chain = chain.resize(side(w0), side(h0), { fit: "fill" })
; @fp flow-01 과 같다: 화소 수는 정수라 반올림 오차로 상한을 넘지 못한다
(push)
(declare-const w Real) (declare-const h Real) (declare-const s Real) (declare-const a Real) (declare-const b Real)
(assert (and (> w 0) (> h 0) (> s 0) (= (* s s (* w h)) 24000000) (>= (* w s) 1) (>= (* h s) 1)))
; 내린 값과 1 가운데 큰 것은 줄인 변 이하다
(assert (and (<= 1 a (* w s)) (<= 1 b (* h s))))
(check-sat) ; sat
(assert (not (<= (* a b) 24000000)))
(check-sat) ; unsat
(pop)

; @id flow-40.thin
; @say 한 변이 1px 아래로 줄어 1px 로 올라가도 다른 변이 2400만 이하라 화소는 상한 안이다. v 는 줄인 다른 변이다
; @src src/ocr/image-ocr.ts | const side = (v: number) => Math.min(MAX_OCR_PIXELS, Math.max(1, Math.floor(v * shrink)))
(push)
(declare-const v Real) (declare-const thin Real)
(define-fun side ((v Real)) Real (min2 24000000 (max2 1 (floor v))))
(assert (and (< 0 thin 1) (> v 0)))
(check-sat) ; sat
(assert (not (and (= (side thin) 1) (<= (* (side v) (side thin)) 24000000))))
(check-sat) ; unsat
(pop)

; @id flow-42
; @say DCX 쪽 머리글은 12바이트 이상일 때만 읽으므로 두 바이트씩 읽는 자리 4·6·8·10 이 쪽 안이고, 뒤집힌 좌표의 화소 수는 0 이다
; @src src/ocr/image-ocr.ts | if (!p || p.length < 12) return 0
; @src src/ocr/image-ocr.ts | return Math.max(0, v.getUint16(8, true) - v.getUint16(4, true) + 1) * Math.max(0, v.getUint16(10, true) - v.getUint16(6, true) + 1)
(push)
(declare-const len Int) (declare-const o Int) (declare-const w Int) (declare-const h Int)
(assert (and (not (< len 12)) (or (= o 4) (= o 6) (= o 8) (= o 10))))
(check-sat) ; sat
(assert (not (and (<= (+ o 2) len) (>= (* (ite (> w 0) w 0) (ite (> h 0) h 0)) 0) (=> (<= w 0) (= (* (ite (> w 0) w 0) (ite (> h 0) h 0)) 0)))))
(check-sat) ; unsat
(pop)

; @id flow-43
; @say 사용자 함수에 원본 바이트를 넘기는 PNG·JPEG·WebP 는 형식 이름이 앞 두 바이트로 정한 이름과 같다. 그 밖의 형식은 늘 PNG 로 바꿔 이름도 덮는다. b0·b1 은 첫 두 바이트, 0 png · 1 jpeg · 2 webp · 3 그 밖
; @src src/detect.ts | if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png"
; @src src/detect.ts | if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg"
; @src src/detect.ts | if (at(0, "RIFF") && at(8, "WEBP")) return "webp"
; @src src/ocr/image-ocr.ts | if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg" if (b[0] === 0x52 && b[1] === 0x49) return "image/webp" return "image/png"
; @src src/ocr/image-ocr.ts | const direct = kind === "png" || kind === "jpeg" || kind === "webp" if (!direct || filter) {
; @src src/ocr/image-ocr.ts | if (!direct || input !== px.data) { bytes = encodePng(px.width, px.height, input) mime = "image/png" }
(push)
(declare-const b0 Int) (declare-const b1 Int) (declare-const kind Int) (declare-const filtered Bool) (declare-const changed Bool)
(define-fun first () Int (ite (and (= b0 255) (= b1 216)) 1 (ite (and (= b0 82) (= b1 73)) 2 0)))
(define-fun direct () Bool (<= kind 2))
(define-fun remade () Bool (and (or (not direct) filtered) (or (not direct) changed)))
(define-fun mime () Int (ite remade 0 first))
(assert (<= 0 kind 3))
(assert (and (=> (= kind 0) (and (= b0 137) (= b1 80))) (=> (= kind 1) (and (= b0 255) (= b1 216))) (=> (= kind 2) (and (= b0 82) (= b1 73)))))
(check-sat) ; sat
(assert (not (= mime (ite remade 0 kind))))
(check-sat) ; unsat
(pop)

; @id flow-45
; @say 쪽 그림의 바이트·화소 합은 줄지 않고, 한 번 상한을 넘으면 끝까지 넘은 채이며 더 잡아 주지 않는다
; @src src/ocr/page-images.ts | return this.bytes > this.maxBytes || this.pixels > this.maxPixels
; @src src/ocr/page-images.ts | if (this.bytes <= this.maxBytes && (this.pixels += Math.max(MIN_PAGE_PIXELS, pixels)) <= this.maxPixels) return true
; @src src/ocr/page-images.ts | if ((this.bytes += image.data.length) > this.maxBytes) { this.skipped++; return }
(push)
(declare-const bytes Int) (declare-const pixels Int) (declare-const maxB Int) (declare-const maxP Int) (declare-const n Int) (declare-const len Int)
(define-fun pixels2 () Int (ite (<= bytes maxB) (+ pixels (ite (> n 1000000) n 1000000)) pixels))
(define-fun granted () Bool (and (<= bytes maxB) (<= pixels2 maxP)))
(define-fun bytes2 () Int (+ bytes len))
(assert (and (>= n 0) (>= len 0)))
(check-sat) ; sat
(assert (not (and (>= pixels2 pixels) (>= bytes2 bytes) (=> (or (> bytes maxB) (> pixels maxP)) (and (or (> bytes2 maxB) (> pixels2 maxP)) (not granted))))))
(check-sat) ; unsat
(pop)

; @id flow-46.init
; @say 아무 쪽도 담지 않은 처음에는 담은 바이트와 쪽 수가 0 이다
; @src src/ocr/page-images.ts | private bytes = 0 private pixels = 0 private skipped = 0
(push)
(declare-const maxB Int) (declare-const maxP Int)
(assert (and (>= maxB 0) (>= maxP 0)))
(check-sat) ; sat
(assert (not (and (<= 0 0 maxB) (<= (* 1000000 0) 0 maxP))))
(check-sat) ; unsat
(pop)

; @id flow-46.step
; @say 화소를 잡아 준 쪽만 담으면, 담은 바이트 합(kept)은 상한 안이고 담은 쪽 수(count)는 화소 상한 / 100만 이하다
; @src src/ocr/page-images.ts | if (this.reserve(raster.width * raster.height)) this.push(await this.encode(pageNumber, raster))
; @src src/ocr/pdf-ocr.ts | if (!out.reserve(Math.ceil(w * scale) * Math.ceil(h * scale))) continue
; @src src/ocr/page-images.ts | const MIN_PAGE_PIXELS = 1_000_000
; @src src/ocr/page-images.ts | if ((this.bytes += image.data.length) > this.maxBytes) { this.skipped++; return }
(push)
(declare-const bytes Int) (declare-const pixels Int) (declare-const kept Int) (declare-const count Int) (declare-const maxB Int) (declare-const maxP Int) (declare-const n Int) (declare-const len Int)
(define-fun pixels2 () Int (+ pixels (ite (> n 1000000) n 1000000)))
(define-fun bytes2 () Int (+ bytes len))
(define-fun stays () Bool (<= bytes2 maxB))
(define-fun kept2 () Int (ite stays (+ kept len) kept))
(define-fun count2 () Int (ite stays (+ count 1) count))
(assert (and (>= n 0) (>= len 0) (<= 0 kept bytes) (<= kept maxB) (<= (* 1000000 count) pixels) (<= (* 1000000 count) maxP)))
(assert (and (<= bytes maxB) (<= pixels2 maxP)))
(check-sat) ; sat
(assert (not (and (<= kept2 bytes2) (<= kept2 maxB) (<= (* 1000000 count2) pixels2) (<= (* 1000000 count2) maxP))))
(check-sat) ; unsat
(pop)

; @id flow-52
; @say 수식 영역과 가로로 겹친 글상자는 폭이 0 보다 커서 나눌 수 있고, 자르는 자리는 0..n 이다. 글을 자르는 두 곳의 식이 같다
; @src src/ocr/image-formula.ts | Math.min(it.x + it.w, r.bbox.x2) - Math.max(it.x, r.bbox.x1) > 0
; @src src/ocr/image-formula.ts | at = (x: number) => Math.max(0, Math.min(n, Math.round(((x - it.x) / it.w) * n)))
; @src src/ocr/image-formula.ts | const ox = Math.min(p.x + p.w, f.bbox.x2) - Math.max(p.x, f.bbox.x1)
; @src src/ocr/image-formula.ts | if (ox <= 0 || oy < p.h * 0.5) { next.push(p); continue }
; @src src/ocr/image-formula.ts | const cut = (x: number) => Math.max(0, Math.min(n, Math.round(((x - p.x) / p.w) * n)))
(push)
(declare-const px Real) (declare-const pw Real) (declare-const x1 Real) (declare-const x2 Real) (declare-const n Int) (declare-const at Real)
(define-fun cut () Real (max2 0 (min2 (to_real n) (round at))))
(assert (and (>= n 0) (> (- (min2 (+ px pw) x2) (max2 px x1)) 0)))
(check-sat) ; sat
(assert (not (and (> pw 0) (<= 0 cut (to_real n)))))
(check-sat) ; unsat
(pop)

; @id flow-53.order
; @say 수식 왼쪽 끝을 글자 자리로 옮긴 값은 오른쪽 끝을 옮긴 값보다 크지 않다. u 는 (x - p.x) / p.w, v 는 거기에 글자 수 n 을 곱한 값이다
; @fp 빼기·나누기·곱하기의 반올림은 크기 차례를 뒤집지 않는다
; @src src/ocr/image-formula.ts | const cut = (x: number) => Math.max(0, Math.min(n, Math.round(((x - p.x) / p.w) * n)))
; @src src/ocr/image-formula.ts | const a = cut(f.bbox.x1), b = cut(f.bbox.x2)
(push)
(declare-const px Real) (declare-const pw Real) (declare-const x1 Real) (declare-const x2 Real) (declare-const u1 Real) (declare-const u2 Real) (declare-const n Real)
(assert (and (> pw 0) (>= n 0) (<= x1 x2) (= (* u1 pw) (- x1 px)) (= (* u2 pw) (- x2 px))))
(check-sat) ; sat
(assert (not (<= (* u1 n) (* u2 n))))
(check-sat) ; unsat
(pop)

; @id flow-53.cut
; @say 그래서 자른 자리는 0 <= a <= b <= n 이고, 앞 [0, a)·가운데 [a, b)·뒤 [b, n) 조각이 글자를 겹치지 않고 다 덮는다
; @src src/ocr/image-formula.ts | const cut = (x: number) => Math.max(0, Math.min(n, Math.round(((x - p.x) / p.w) * n)))
; @src src/ocr/image-formula.ts | const left = chars.slice(0, a).join("").trimEnd(), right = chars.slice(b).join("").trimStart()
(push)
(declare-const v1 Real) (declare-const v2 Real) (declare-const n Int) (declare-const r1 Int) (declare-const r2 Int)
; r 은 round(v) = floor(v + 0.5) 이다
(assert (and (<= r1 (+ v1 0.5)) (< (+ v1 0.5) (+ r1 1)) (<= r2 (+ v2 0.5)) (< (+ v2 0.5) (+ r2 1))))
(define-fun cut ((r Int)) Int (ite (> 0 (ite (< n r) n r)) 0 (ite (< n r) n r)))
(assert (and (>= n 0) (<= v1 v2)))
(check-sat) ; sat
(assert (not (<= 0 (cut r1) (cut r2) n)))
(check-sat) ; unsat
(pop)

; @id flow-56.enter
; @say 기다린 시간(held)은 받기를 기다리기 시작할 때 뛰지 않는다. t0 은 문지기를 만든 때, 불변식은 0 <= held <= t - t0 이다
; @src src/ocr/fetch-gate.ts | if (this.holding++ === 0) this.holdStart = Date.now()
; @src src/ocr/fetch-gate.ts | return this.heldTotal + (this.holding ? now - this.holdStart : 0)
(push)
(declare-const t0 Real) (declare-const t Real) (declare-const n Int) (declare-const start Real) (declare-const total Real)
(define-fun held ((n Int) (start Real) (total Real) (t Real)) Real (+ total (ite (> n 0) (- t start) 0)))
(define-fun start2 () Real (ite (= n 0) t start))
(assert (and (<= t0 t) (>= n 0) (>= total 0) (=> (> n 0) (<= start t)) (<= (held n start total t) (- t t0))))
(check-sat) ; sat
(assert (not (and (= (held (+ n 1) start2 total t) (held n start total t)) (<= start2 t))))
(check-sat) ; unsat
(pop)

; @id flow-56.leave
; @say 기다림이 끝날 때도 뛰지 않는다. 겹친 기다림은 마지막이 끝날 때 한 번만 더한다
; @src src/ocr/fetch-gate.ts | if (--this.holding === 0) this.heldTotal += Date.now() - this.holdStart
; @src src/ocr/fetch-gate.ts | return this.heldTotal + (this.holding ? now - this.holdStart : 0)
(push)
(declare-const t Real) (declare-const n Int) (declare-const start Real) (declare-const total Real)
(define-fun held ((n Int) (start Real) (total Real) (t Real)) Real (+ total (ite (> n 0) (- t start) 0)))
(define-fun total2 () Real (ite (= (- n 1) 0) (+ total (- t start)) total))
(assert (and (>= n 1) (>= total 0) (<= start t)))
(check-sat) ; sat
(assert (not (and (= (held (- n 1) start total2 t) (held n start total t)) (>= total2 0))))
(check-sat) ; unsat
(pop)

; @id flow-56.wait
; @say 아무 일 없이 t 에서 t2 로 흐르면 held 는 줄지 않고 흐른 시간보다 많이 늘지 않는다. 그래서 0 <= held <= t2 - t0 이 이어진다
; @src src/ocr/fetch-gate.ts | return this.heldTotal + (this.holding ? now - this.holdStart : 0)
(push)
(declare-const t0 Real) (declare-const t Real) (declare-const t2 Real) (declare-const n Int) (declare-const start Real) (declare-const total Real)
(define-fun held ((t Real)) Real (+ total (ite (> n 0) (- t start) 0)))
(assert (and (<= t0 t t2) (>= n 0) (>= total 0) (=> (> n 0) (<= start t)) (<= (held t) (- t t0))))
(check-sat) ; sat
(assert (not (and (<= 0 (held t) (held t2)) (<= (- (held t2) (held t)) (- t2 t)) (<= (held t2) (- t2 t0)))))
(check-sat) ; unsat
(pop)

; @id flow-57.timer
; @say 다시 볼 때까지 기다리는 시간은 제한 시간 이하이고 setTimeout 이 받는 2^31 - 1 안이다. 환경 변수로 줄 수 있는 가장 긴 99999초여도 그렇다. d 는 제 쪽에 쓰지 못한 시간(flow-56, flow-57.share)
; @src src/ocr/fetch-gate.ts | const now = Date.now(), left = ms - (now - start - ((gate?.heldMs(now) ?? 0) - held0))
; @src src/ocr/runtime-env.ts | return sec ? sec * 1000 : defaultMs
; @src src/ocr/runtime-env.ts | /^\s*[1-9]\d{0,4}\s*$/.test(raw ?? "") ? Number(raw) : undefined
(push)
(declare-const sec Int) (declare-const elapsed Real) (declare-const d Real)
(define-fun ms () Real (to_real (* sec 1000)))
(define-fun left () Real (- ms (- elapsed d)))
(assert (and (<= 1 sec 99999) (<= 0 d elapsed)))
(check-sat) ; sat
(define-fun wait () Int (- (to_int (- left)))) ; Math.ceil(left)
(assert (not (and (<= (to_real wait) ms) (<= ms 2147483647))))
(check-sat) ; unsat
(pop)

; @id flow-57.share
; @say 함께 읽는 쪽의 시계: 잰 사이에 흐른 시간 passed 가운데 받기를 기다린 fetched 를 뺀 것을 읽는 쪽 수로 나눈 몫만 쪽의 시간이다. 못 쓴 시간 lost 는 0 이상이고 passed 를 넘지 않는다.
;      혼자 읽고 받기도 없으면 lost 는 그대로라 제한 시간이 벽시계 그대로 흐른다
; @src src/ocr/fetch-gate.ts | const fetched = this.gate.heldMs(now), passed = now - this.at, own = Math.max(0, passed - (fetched - this.fetched))
; @src src/ocr/fetch-gate.ts | this.lost += passed - own / Math.max(1, this.reading)
(push)
(declare-const passed Real) (declare-const fetched Real) (declare-const reading Int)
(define-fun own () Real (ite (> (- passed fetched) 0) (- passed fetched) 0))
(define-fun lost () Real (- passed (/ own (to_real (ite (> reading 1) reading 1)))))
(assert (and (<= 0 fetched passed) (<= 0 reading 3)))
(check-sat) ; sat
(assert (not (and (<= 0 lost passed) (=> (and (<= reading 1) (= fetched 0)) (= lost 0)))))
(check-sat) ; unsat
(pop)

; @id flow-57.end
; @say 받기가 끝나 d 가 멈춘 뒤에는 남은 시간만큼 한 번 더 기다리면 끝난다. 타이머는 청한 시간보다 일찍 오지 않는다고 본다
; @src src/ocr/fetch-gate.ts | if (left <= 0) reject(new Error(msg)) else timer = setTimeout(check, Math.ceil(left))
(push)
(declare-const ms Real) (declare-const e1 Real) (declare-const e2 Real) (declare-const d Real)
(define-fun left ((e Real)) Real (- ms (- e d)))
(assert (and (> (left e1) 0) (>= e2 (+ e1 (to_real (- (to_int (- (left e1)))))))))
(check-sat) ; sat
(assert (not (<= (left e2) 0)))
(check-sat) ; unsat
(pop)

; @id flow-65
; @say 세션을 만들 때 보는 후보 번호 i 는 늘 후보 수보다 작고, 마지막 후보가 실패하면 그 오류를 던져 끝난다. gpus 는 GPU 후보 수, 후보는 끝에 하나를 더 넣어 1 개 이상이다
; @src src/ocr/runtime-env.ts | return [...gpus.map(ep => [ep, "cpu"]), ["cpu"]]
; @src src/ocr/runtime-env.ts | return [list.length > 0 ? list : ["cpu"]]
; @src src/ocr/runtime-env.ts | for (let i = 0; ; i++) { const eps = candidates[i]
; @src src/ocr/runtime-env.ts | if (i >= candidates.length - 1) throw e
(push)
(declare-const gpus Int) (declare-const auto Bool) (declare-const i Int)
(define-fun n () Int (ite auto (+ gpus 1) 1))
(define-fun throws () Bool (>= i (- n 1)))
(assert (and (>= gpus 0) (<= 0 i) (< i n)))
(check-sat) ; sat
(assert (not (and (< 0 n) (or throws (< (+ i 1) n)) (=> throws (= i (- n 1))))))
(check-sat) ; unsat
(pop)

; @id flow-66
; @say GPU 오차로 갈릴 만한 비교를 만나면 받아들일 오차(slack)를 줄여 처음부터 다시 정한다. 다섯 번 넘게 되풀이하면 slack 이 0 이라 CPU 로만 읽고, 그러면 붙었다고 던지지 않아 끝난다. t 는 지금까지 다시 정한 횟수, page 는 읽은 줄의 오차 상한, each 는 평균에 든 줄 하나의 오차 상한이다
; @src src/ocr/raster-ocr.ts | for (let tries = 0; ; tries++) {
; @src src/ocr/raster-ocr.ts | slack = tries < 4 ? Math.min(slack, e.limit) : 0
; @src src/ocr/raster-ocr.ts | const each = slack.each.get(it.confidence) ?? slack.worst
; @src src/ocr/raster-ocr.ts | (sum += e.part) >= gap * 0.7)!.each * 0.999)
; @src src/ocr/engine-params.ts | if (slack && Math.abs(a - b) <= slack * 2) throw new CloseCall(Math.abs(a - b) * 0.49)
; @src src/ocr/engine.ts | const page: Reading = { limit: tuning.slack ?? 0, slack: 0, each: new Map() }
; @src src/ocr/engine.ts | if (approx && (!text || steps!.close || slack > limit
(push)
(declare-const t Int) (declare-const slack Real) (declare-const gap Real) (declare-const page Real) (declare-const each Real) (declare-const mean Bool)
(define-fun limit () Real (ite mean (* each 0.999) (* gap 0.49)))
(define-fun next () Real (ite (< t 4) (min2 slack limit) 0))
(assert (and (>= t 0) (>= slack 0) (=> (>= t 5) (= slack 0)) (<= 0 page slack)))
; 비교 하나가 붙었다고 던졌다
(assert (and (not (= page 0)) (<= 0 gap) (=> (not mean) (<= gap (* page 2))) (<= 0 each page)))
(check-sat) ; sat
(assert (not (and (<= t 4) (<= 0 next) (< next slack) (=> (>= (+ t 1) 5) (= next 0)))))
(check-sat) ; unsat
(pop)

; @id flow-68.step
; @say 쪽 확신도의 오차는 줄마다의 오차 상한을 글자 수 무게로 평균 낸 것을 넘지 않는다. 줄 하나(무게 w, 오차 d, 상한 s)를 더할 때마다 합의 오차 e 와 상한의 합 b 가 그 관계를 지킨다
; @src src/ocr/raster-ocr.ts | return { each, part: each * sizes[i] / n }
; @src src/ocr/raster-ocr.ts | n += len; sum += it.confidence * len
(push)
(declare-const e Real) (declare-const b Real) (declare-const w Real) (declare-const d Real) (declare-const s Real)
(assert (and (<= (abs e) b) (>= w 0) (<= (abs d) s)))
(check-sat) ; sat
(assert (not (<= (abs (+ e (* w d))) (+ b (* w s)))))
(check-sat) ; unsat
(pop)

; @id flow-68.side
; @say 두 읽기의 평균(또는 거기서 셈한 값)의 차가 오차 상한의 합 total 을 넘으면 어느 쪽이 큰지가 CPU 로만 읽은 것과 같다. a·b 는 GPU 로 읽은 값, ca·cb 는 CPU 값, ea·eb 는 두 읽기의 오차 상한이다
; @src src/ocr/raster-ocr.ts | const gap = Math.abs(a - b), total = errors.reduce((s, e) => s + e.part, 0)
; @src src/ocr/raster-ocr.ts | if (total && gap <= total) {
; @fp 상한에는 줄마다 2e-6 이 더 들어 있어 평균의 반올림(1e-15)이 편을 바꾸지 못한다
(push)
(declare-const a Real) (declare-const b Real) (declare-const ca Real) (declare-const cb Real) (declare-const ea Real) (declare-const eb Real)
(assert (and (<= (abs (- a ca)) ea) (<= (abs (- b cb)) eb) (not (and (not (= (+ ea eb) 0)) (<= (abs (- a b)) (+ ea eb))))))
(check-sat) ; sat
(assert (not (= (> a b) (> ca cb))))
(check-sat) ; unsat
(pop)

