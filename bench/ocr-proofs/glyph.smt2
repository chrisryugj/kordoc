; 글자 모양 되살리기(glyph-restore·glyph-shapes·checkbox-frames·ink)의 불변조건. 좌표와 크기는 정수, 배율이 섞인 것은 실수다
; 유한한 그림이나 글자표로 확인하는 것은 tests/ocr-inv-glyph.test.ts 에 있다. 0.1~0.8 배의 올림·내림·반올림이 JS 에서도 아래 실수 식과 같은 정수인지도 거기서 대조한다
(define-fun fl ((x Real)) Int (to_int x))
(define-fun ce ((x Real)) Int (- (to_int (- x))))
(define-fun rd ((x Real)) Int (to_int (+ x 0.5)))
(define-fun imax ((a Int) (b Int)) Int (ite (> a b) a b))
(define-fun imin ((a Int) (b Int)) Int (ite (< a b) a b))
(define-fun rmax ((a Real) (b Real)) Real (ite (> a b) a b))
(define-fun rmin ((a Real) (b Real)) Real (ite (< a b) a b))

; ─── 상자와 화소 ───

; @id glyph-31.run
; @say 행 y 에서 뜬 잉크 토막은 그 행 안이라 x 구간이 [0, w] 안의 빈 데 없는 구간이고 화소 번호는 그림 안이다
; @src src/ocr/ink.ts | const row = from.length, end = (y + 1) * w
; @src src/ocr/ink.ts | for (let p = end - w; p < end; p++) {
; @src src/ocr/ink.ts | while (++p < end && (gray[p] ^ flip) <= darkest);
; @src src/ocr/ink.ts | const y = Math.floor(from[i] / w), x0 = from[i] - y * w, x1 = to[i] - y * w
; @fp 번호가 2^53 보다 작아 from / w 의 반올림이 정수 경계를 넘지 못한다(나머지가 있으면 경계에서 1/w 이상 떨어진다)
(push)
(declare-const w Int) (declare-const h Int) (declare-const y Int) (declare-const a Int) (declare-const b Int) (declare-const q Int)
(assert (and (>= w 1) (>= h 1) (<= 0 y) (< y h)))
(assert (and (<= (- (* (+ y 1) w) w) a) (< a b) (<= b (* (+ y 1) w))))
; q = floor(a / w)
(assert (and (<= (* q w) a) (< a (* (+ q 1) w))))
(check-sat) ; sat
(assert (not (and (= q y) (<= 0 (- a (* q w))) (< (- a (* q w)) (- b (* q w))) (<= (- b (* q w)) w) (<= 0 a) (<= b (* w h)))))
(check-sat) ; unsat
(pop)

; @id glyph-31.step
; @say 토막을 더해 넓힌 성분 외곽은 늘 상자 안이고 폭과 높이가 1 이상이다 — 채움 비율의 분모가 0 이 아니다
; @src src/ocr/ink.ts | const c = owner[root(i)] ?? { x0, x1, y0: y, y1: y, id: 0 }
; @src src/ocr/ink.ts | c.x0 = Math.min(c.x0, x0)
; @src src/ocr/ink.ts | c.x1 = Math.max(c.x1, x1)
; @src src/ocr/ink.ts | c.y1 = y + 1
; @src src/ocr/glyph-shapes.ts | get fill() { return total(this.rows) / (this.cw * this.ch) }
(push)
(declare-const w Int) (declare-const h Int) (declare-const y Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const fresh Bool)
(declare-const cx0 Int) (declare-const cx1 Int) (declare-const cy0 Int) (declare-const cy1 Int)
(assert (and (<= 0 x0) (< x0 x1) (<= x1 w) (<= 0 y) (< y h)))
; 토막은 위에서부터 온다 — 앞선 토막의 행은 y 를 넘지 않는다
(assert (ite fresh (and (= cx0 x0) (= cx1 x1) (= cy0 y)) (and (<= 0 cx0) (< cx0 cx1) (<= cx1 w) (<= 0 cy0) (< cy0 cy1) (<= cy1 (+ y 1)))))
(check-sat) ; sat
(assert (not (and (<= 0 (imin cx0 x0)) (< (imin cx0 x0) (imax cx1 x1)) (<= (imax cx1 x1) w) (<= 0 cy0) (< cy0 (+ y 1)) (<= (+ y 1) h) (>= (* (- (imax cx1 x1) (imin cx0 x0)) (- (+ y 1) cy0)) 1))))
(check-sat) ; unsat
(pop)

; @id glyph-14.walk
; @say 휘도를 줄 세운 rank 번째를 찾는 걸음은 255 를 넘지 않는다
; @src src/ocr/ink.ts | for (let n = hist[0]; n <= rank;) n += hist[++v]
(push)
(declare-const total Int) (declare-const rank Int) (declare-const v Int) (declare-const n Int)
(assert (and (<= 0 rank) (< rank total) (<= 0 v) (<= v 255)))
; n 은 휘도 v 까지의 화소 수 — 255 까지면 모두다
(assert (and (<= 0 n) (<= n total) (=> (= v 255) (= n total))))
(assert (<= n rank))
(check-sat) ; sat
(assert (not (<= (+ v 1) 255)))
(check-sat) ; unsat
(pop)

; @id glyph-14.median
; @say 줄 끝 무늬를 가르는 배경은 누적 화소 수가 절반에 처음 닿는 휘도다
; @src src/ocr/glyph-restore.ts | bg = grayAt(gray, (gray.length - 1) >> 1)
; @src src/ocr/ink.ts | for (let n = hist[0]; n <= rank;) n += hist[++v]
(push)
(declare-const total Int) (declare-const n Int)
(assert (and (>= total 1) (<= 0 n) (<= n total)))
(check-sat) ; sat
(assert (not (= (> n (div (- total 1) 2)) (>= (* 2 n) total))))
(check-sat) ; unsat
(pop)

; @id glyph-14.column
; @say 한 열에서 센 잉크는 상자 높이를 넘지 않는다 — k 번째로 보는 화소의 행이 h 보다 작다
; @src src/ocr/glyph-restore.ts | for (let p = x; p < gray.length; p += w) if (Math.abs(gray[p] - bg) > INKLESS_DELTA) n++
(push)
(declare-const w Int) (declare-const h Int) (declare-const x Int) (declare-const k Int)
(assert (and (>= h 1) (<= 0 x) (< x w) (>= k 0) (< (+ x (* k w)) (* w h))))
(check-sat) ; sat
(assert (not (< k h)))
(check-sat) ; unsat
(pop)

; @id glyph-15
; @say 쪽 안의 정수 상자이면 휘도를 뜰 때 읽는 바이트는 모두 쪽 안이다(밖이면 undefined 가 검은 잉크가 된다)
; @src src/ocr/ink.ts | let si = ((box.y + y) * pageW + box.x) * 4
; @src src/ocr/ink.ts | for (let x = 0; x < box.w; x++, si += 4, di++) {
; @src src/ocr/ink.ts | out[di] = (rgba[si] * 77 + rgba[si + 1] * 150 + rgba[si + 2] * 29) >> 8
(push)
(declare-const pageW Int) (declare-const pageH Int) (declare-const bx Int) (declare-const by Int) (declare-const bw Int) (declare-const bh Int) (declare-const x Int) (declare-const row Int)
(assert (and (<= 0 bx) (<= (+ bx bw) pageW) (<= 0 by) (<= (+ by bh) pageH) (<= 0 x) (< x bw)))
; row = box.y + y
(assert (and (<= by row) (< row (+ by bh))))
(check-sat) ; sat
(assert (not (and (<= 0 (* 4 (+ (* row pageW) bx x))) (< (+ (* 4 (+ (* row pageW) bx x)) 2) (* 4 pageW pageH)))))
(check-sat) ; unsat
(pop)

; @id glyph-15.ring
; @say 되묻는 상자는 줄 상자 안이라, 줄 상자가 쪽 안이면 이것도 쪽 안의 정수 상자다
; @src src/ocr/glyph-restore.ts | box: { x: box.x + r.x0 - 1, y: box.y + r.y0 - 1, w: r.x1 - r.x0 + 2, h: r.y1 - r.y0 + 2 }
(push)
(declare-const page Int) (declare-const b Int) (declare-const size Int) (declare-const r0 Int) (declare-const r1 Int)
(assert (and (<= 0 b) (<= (+ b size) page)))
; glyph-16 이 준 속 글자 상자
(assert (and (>= (- r0 1) 0) (< r0 r1) (<= (+ r1 1) size)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ b r0 (- 1))) (<= (+ b r0 (- 1) (- r1 r0) 2) page) (>= (+ (- r1 r0) 2) 3))))
(check-sat) ; unsat
(pop)

; ─── 고리 ───

; @id glyph-16
; @say 고리가 품은 조각들을 감싼 상자는 사방 1px 를 넓혀도 고리 안이고, 고리는 줄 상자 안이다
; @src src/ocr/glyph-shapes.ts | const within = (b: Rect, a: Rect) => b.x0 > a.x0 && b.x1 < a.x1 && b.y0 > a.y0 && b.y1 < a.y1
; @src src/ocr/glyph-shapes.ts | const inside = pieces.filter(d => within(d, box))
; @src src/ocr/glyph-shapes.ts | inside = held(ring), text = join(inside)
; @src src/ocr/glyph-shapes.ts | inner: { x0: text.x0, x1: text.x1, y0: text.y0, y1: text.y1 }
(push)
(declare-const size Int) (declare-const r0 Int) (declare-const r1 Int) (declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int)
; 고리 호의 자리는 제 화소에서 재 줄 상자 안이다. a 는 지금까지 감싼 상자, b 는 더하는 조각(한 축씩 본다)
(assert (and (<= 0 r0) (< r0 r1) (<= r1 size)))
(assert (and (< r0 a0) (< a0 a1) (< a1 r1) (< r0 b0) (< b0 b1) (< b1 r1)))
(check-sat) ; sat
(assert (not (and (< r0 (imin a0 b0)) (< (imin a0 b0) (imax a1 b1)) (< (imax a1 b1) r1) (<= 0 (- (imin a0 b0) 1)) (<= (+ (imax a1 b1) 1) size))))
(check-sat) ; unsat
(pop)

; @id glyph-16.nest
; @say 겹고리는 맨 안쪽 고리의 속 글자를 바깥 고리 자리에 두어도 속 글자가 고리 안에 엄격히 든다
; @src src/ocr/glyph-shapes.ts | rings.find(r => within(c, r) && cores.every(o => o === c || !within(o, r))) ?? c, inner: c.inner, jamo: c.jamo }))
(push)
(declare-const r0 Int) (declare-const r1 Int) (declare-const c0 Int) (declare-const c1 Int) (declare-const n0 Int) (declare-const n1 Int)
; 바깥 고리 r ⊃ 안쪽 고리 c ⊃ 속 글자 n (한 축씩 본다)
(assert (and (< r0 c0) (< c1 r1) (< c0 n0) (< n0 n1) (< n1 c1)))
(check-sat) ; sat
(assert (not (and (< r0 n0) (< n0 n1) (< n1 r1))))
(check-sat) ; unsat
(pop)

; @id glyph-40
; @say 품은 조각이 있을 때만 내는 고리는 줄 상자 안이고, 속 글자를 감싸기 시작하는 첫 조각이 그 안에 엄격히 든다
; @src src/ocr/glyph-shapes.ts | const extent = (slices: Slice[]) => ({ x0: Math.min(...slices.map(s => s.lo)), x1: Math.max(...slices.map(s => s.hi)) + 1 })
; @src src/ocr/glyph-shapes.ts | arcs = [...r.rows.slice(0, band), ...r.rows.slice(-band)]
; @src src/ocr/glyph-shapes.ts | if (!inside.length || !between((ring.x1 - ring.x0) / r.ch, 0.8, 1.25)) return []
(push)
(declare-const w Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const lo Int) (declare-const hi Int) (declare-const d0 Int) (declare-const d1 Int)
; 호의 첫·끝 화소 lo·hi 는 고리 성분 [x0, x1) 의 화소다(줄마다 하나는 있다, glyph-32). d 는 품은 첫 조각
(assert (and (<= 0 x0) (<= x1 w) (<= x0 lo) (<= lo hi) (<= hi (- x1 1)) (< lo d0) (< d0 d1) (< d1 (+ hi 1))))
(check-sat) ; sat
(assert (not (and (<= 0 lo) (< lo d0) (< d1 (+ hi 1)) (<= (+ hi 1) w))))
(check-sat) ; unsat
(pop)

; @id glyph-41.band
; @say 한 변이 4 이상인 속 글자의 세 가로 띠와 두 세로 띠는 비지 않고 상자 안이며, 덮은 비율은 0 이상 1 이하다
; @src src/ocr/glyph-shapes.ts | if (cw < 4 || ch < 4) return null
; @src src/ocr/glyph-shapes.ts | [[rows, 0, 0.25, cw], [rows, 0.35, 0.65, cw], [rows, 0.75, 1, cw], [cols, 0, 0.25, ch], [cols, 0.75, 1, ch]]
; @src src/ocr/glyph-shapes.ts | peak(lines.slice(Math.floor(y0 + lines.length * a) - y0, Math.ceil(lines.length * z))) / length
; @fp 0.35·0.65 배는 딱 떨어지지 않아 양끝을 0.001 만큼 흔든 모든 값에서 본다. 0·0.25·0.75·1 배는 정확하다
(push)
(declare-const len Int) (declare-const across Int) (declare-const n Int) (declare-const a Real) (declare-const z Real) (declare-const e Real) (declare-const f Real)
(assert (and (>= len 4) (>= across 4) (<= 0 n) (<= n across)))
(assert (or (and (= a 0.0) (= z 0.25) (= e 0.0) (= f 0.0)) (and (= a 0.35) (= z 0.65) (<= (- 0.001) e 0.001) (<= (- 0.001) f 0.001)) (and (= a 0.75) (= z 1.0) (= e 0.0) (= f 0.0))))
(check-sat) ; sat
(assert (not (and (<= 0 (fl (+ (* len a) e))) (< (fl (+ (* len a) e)) (ce (+ (* len z) f))) (<= (ce (+ (* len z) f)) len) (<= 0.0 (/ (to_real n) (to_real across)) 1.0))))
(check-sat) ; unsat
(pop)

; @id glyph-41.kinds
; @say 획 다섯의 있음·사이·없음 어떤 짝에서도 홀자모 꼴 둘에 함께 맞지 않는다 — 표의 차례가 답을 바꾸지 않는다
; @src src/ocr/glyph-shapes.ts | [["ㅁ", /#\.###/], ["ㄹ", /###[^#]{2}/], ["ㄷ", /#.##\./], ["ㄱ", /#.\.\.#/], ["ㄴ", /\..##\./]]
; @src src/ocr/glyph-shapes.ts | return cover >= 0.75 ? "#" : cover < 0.45 ? "." : "-"
(push)
; 2 는 #, 1 은 -, 0 은 . 이다. 차례는 위·가운데·아래·왼쪽·오른쪽
(declare-const t Int) (declare-const m Int) (declare-const b Int) (declare-const l Int) (declare-const r Int)
(assert (and (<= 0 t 2) (<= 0 m 2) (<= 0 b 2) (<= 0 l 2) (<= 0 r 2)))
(define-fun one ((p Bool)) Int (ite p 1 0))
(check-sat) ; sat
(assert (> (+ (one (and (= t 2) (= m 0) (= b 2) (= l 2) (= r 2))) (one (and (= t 2) (= m 2) (= b 2) (< l 2) (< r 2))) (one (and (= t 2) (= b 2) (= l 2) (= r 0))) (one (and (= t 2) (= b 0) (= l 0) (= r 2))) (one (and (= t 0) (= b 2) (= l 2) (= r 0)))) 1))
(check-sat) ; unsat
(pop)

; ─── 줄 끝 떼기와 토막 훑기 ───

; @id glyph-13
; @say 양 끝을 떼는 두 고리는 0 <= a <= b <= 글자 수를 지키고 남은 글자를 한 걸음에 하나씩 줄여 끝난다. 보는 칸은 줄 안이다
; @src src/ocr/glyph-restore.ts | let a = 0, b = chars.length
; @src src/ocr/glyph-restore.ts | while (a < b && drop(a)) a++
; @src src/ocr/glyph-restore.ts | while (b > a && drop(b - 1)) b--
(push)
(declare-const n Int) (declare-const a Int) (declare-const b Int) (declare-const a2 Int) (declare-const b2 Int) (declare-const seen Int)
(assert (or (and (= a 0) (= b n) (>= n 0)) (and (<= 0 a) (<= a b) (<= b n))))
(assert (or (and (< a b) (= seen a) (= a2 (+ a 1)) (= b2 b)) (and (> b a) (= seen (- b 1)) (= a2 a) (= b2 (- b 1)))))
(check-sat) ; sat
(assert (not (and (<= 0 a2) (<= a2 b2) (<= b2 n) (= (- b2 a2) (- (- b a) 1)) (<= 0 seen) (< seen n))))
(check-sat) ; unsat
(pop)

; @id glyph-22
; @say 평행 기호 훑기는 걸음마다 s 가 1 이상 늘고, 토막 끝 e 는 줄 안에 머문다
; @src src/ocr/glyph-restore.ts | for (let s = 0, e = 0; s < chars.length; s = ++e) {
; @src src/ocr/glyph-restore.ts | while (/^[I|]$/.test(at(e + 1))) e++
; @src src/ocr/glyph-restore.ts | at = (i: number) => chars[i] ?? ""
(push)
(declare-const n Int) (declare-const s Int) (declare-const e Int) (declare-const grow Bool)
; 걸음 머리에서 e = s 고, 안쪽 고리는 줄 안의 칸(at 이 빈 글이 아닌 칸)에만 늘어난다
(assert (and (<= 0 s) (< s n) (<= s e) (< e n) (=> grow (< (+ e 1) n))))
(check-sat) ; sat
(assert (not (and (> (+ e 1) s) (<= (+ e 1) n) (=> grow (and (< (+ e 1) n) (<= s (+ e 1)))))))
(check-sat) ; unsat
(pop)

; @id glyph-23
; @say 로마 숫자 훑기는 첫 칸을 보며 e 를 먼저 넘기므로 어느 갈래로 가도 s 가 1 이상 늘고 줄 끝에서 멈춘다
; @src src/ocr/glyph-restore.ts | for (let s = 0, e = 0; s < chars.length; s = e) {
; @src src/ocr/glyph-restore.ts | if (!inRoman(e++) || /[A-Za-z]$/.test(at(s - 1))) continue
; @src src/ocr/glyph-restore.ts | while (inRoman(e) || at(e) === "|" && at(e + 1) !== "|") e++
(push)
(declare-const n Int) (declare-const s Int) (declare-const e Int) (declare-const k Int)
; k 는 안쪽 고리의 걸음 수 — 줄 밖 칸은 빈 글이라 조건이 거짓이다
(assert (and (<= 0 s) (< s n) (= e s) (>= k 0) (=> (> k 0) (< (+ e 1 (- k 1)) n))))
(check-sat) ; sat
(assert (not (and (> (+ e 1 k) s) (<= (+ e 1 k) n))))
(check-sat) ; unsat
(pop)

; @id glyph-25
; @say 별표를 채울 때 더하는 수는 1~3 이고 채운 뒤에도 넷을 넘지 않으며, 토막 끝 찾기는 줄 끝에서 멈춘다
; @src src/ocr/glyph-restore.ts | while (at(e + 1) === "*") e++
; @src src/ocr/glyph-restore.ts | const more = starRun(...ink, cx(i)) - (e - i + 1)
; @src src/ocr/glyph-restore.ts | if (more > 0 && e - i + 1 + more <= 4) chars[e] += "*".repeat(more)
(push)
(declare-const n Int) (declare-const i Int) (declare-const e Int) (declare-const found Int) (declare-const more Int)
(assert (and (<= 0 i) (<= i e) (< e n) (= more (- found (+ (- e i) 1))) (> more 0) (<= (+ (- e i) 1 more) 4)))
(check-sat) ; sat
(assert (not (and (<= 1 more 3) (<= (+ (- e i) 1 more) 4) (= (+ (- e i) 1 more) found) (< (- n (+ e 1)) (- n i)))))
(check-sat) ; unsat
(pop)

; @id glyph-48
; @say 별표 토막 넓히기에서 lo 와 hi 는 늘 목록 안이고 결과는 1 이상 별표 수 이하다
; @src src/ocr/glyph-shapes.ts | if (lo < 0) return 0
; @src src/ocr/glyph-shapes.ts | while (lo > 0 && stars[lo].x0 - stars[lo - 1].x1 <= stars[lo].cw) lo--
; @src src/ocr/glyph-shapes.ts | while (hi + 1 < stars.length && stars[hi + 1].x0 - stars[hi].x1 <= stars[hi].cw) hi++
; @src src/ocr/glyph-shapes.ts | return hi - lo + 1
(push)
(declare-const n Int) (declare-const lo Int) (declare-const hi Int) (declare-const lo2 Int) (declare-const hi2 Int)
(assert (and (<= 0 lo) (<= lo hi) (< hi n)))
(assert (or (and (= lo2 lo) (= hi2 hi)) (and (> lo 0) (= lo2 (- lo 1)) (= hi2 hi)) (and (< (+ hi 1) n) (= hi2 (+ hi 1)) (= lo2 lo))))
(check-sat) ; sat
(assert (not (and (<= 0 lo2) (<= lo2 hi2) (< hi2 n) (<= 1 (+ (- hi2 lo2) 1) n) (=> (< lo2 lo) (>= (- lo 1) 0)) (=> (> hi2 hi) (< (+ hi 1) n)))))
(check-sat) ; unsat
(pop)

; ─── 글자 자리 ───

; @id glyph-26
; @say 빠진 기호를 덮은 글자가 없고 앞 글자도 없으면 뒤 글자는 꼭 있다
; @src src/ocr/glyph-restore.ts | if (!glyphs.length || !cells.length) return
; @src src/ocr/glyph-restore.ts | Math.abs(cx(i) - midX(g)) <= Math.max(pitch * 0.45, (g.x1 - g.x0) / 2 + 1)
; @src src/ocr/glyph-restore.ts | const left = cells.filter(i => cx(i) < mid).pop(), right = cells.find(i => cx(i) > mid) ?? -1
(push)
(declare-const first Real) (declare-const mid Real) (declare-const pitch Real) (declare-const x0 Int) (declare-const x1 Int)
; first 는 비지 않은 줄의 첫 글자 자리. 덮지 않았고, 앞 글자(cx < mid)도 아니다
(assert (< x0 x1))
(assert (> (ite (>= first mid) (- first mid) (- mid first)) (rmax (* pitch 0.45) (+ (/ (to_real (- x1 x0)) 2.0) 1.0))))
(assert (not (< first mid)))
(check-sat) ; sat
(assert (not (> first mid)))
(check-sat) ; unsat
(pop)

; @id glyph-27
; @say 시점이 뒤로 갈수록 커지면 글자 간격은 0 보다 크다
; @src src/ocr/glyph-shapes.ts | export const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]
; @src src/ocr/glyph-restore.ts | const pitchOf = (gaps: number[], none: number) => (gaps.length >= 2 ? median(gaps) : none)
; @src src/ocr/glyph-restore.ts | pitch = pitchOf(spots.slice(1).map((x, k) => x - spots[k]), h * 0.6)
; @src src/ocr/glyph-restore.ts | [cx(i) - cx(cells[k])] : [])), bandH)
; @src src/ocr/glyph-shapes.ts | bandH: Math.max(0, bh) }
(push)
(declare-const n Int) (declare-const a Real) (declare-const b Real) (declare-const px Real) (declare-const h Int) (declare-const bandH Int) (declare-const none Real) (declare-const pitch Real)
; 중앙값은 n 개 가운데 n >> 1 번째라 목록 안의 한 간격이다. 기호가 하나라도 있으면 글줄 띠는 10 이상(glyph-30)
(assert (and (> px 0.0) (>= a 0.0) (< a b) (>= h 1) (>= bandH 10) (or (= none (* (to_real h) 0.6)) (= none (to_real bandH)))))
(assert (= pitch (ite (>= n 2) (- (* (+ b 0.5) px) (* (+ a 0.5) px)) none)))
(assert (>= n 0))
(check-sat) ; sat
(assert (not (and (=> (>= n 2) (and (<= 0 (div n 2)) (< (div n 2) n))) (> pitch 0.0))))
(check-sat) ; unsat
(pop)

; @id glyph-28
; @say 글자 자리가 차례대로면 체크 칸을 덮은 글자들은 이어진 한 토막이다 — 사이에 남의 글자가 끼지 않는다
; @src src/ocr/glyph-restore.ts | own = cells.filter((_, k) => Math.abs(spots[k] - mid) <= Math.max(pitch * 0.5, s / 2))
(push)
(declare-const a Real) (declare-const b Real) (declare-const c Real) (declare-const mid Real) (declare-const reach Real)
(define-fun held ((x Real)) Bool (<= (ite (>= x mid) (- x mid) (- mid x)) reach))
(assert (and (<= a b) (<= b c) (held a) (held c)))
(check-sat) ; sat
(assert (not (held b)))
(check-sat) ; unsat
(pop)

; @id glyph-29
; @say 체크 칸이 글을 바꾸려면 칸으로 읽힌 글자가 있거나, 칸이 들 만큼 벌어진 두 글자가 있거나, 첫 글자 앞이 비어야 한다
; @src src/ocr/glyph-restore.ts | if (!own.every(i => BOX_READ.test(chars[i]))) return null
; @src src/ocr/glyph-restore.ts | const next = own.length ? cells[cells.indexOf(last) + 1] : cells.find(i => cx(i) > mid)
; @src src/ocr/glyph-restore.ts | const free = cx(next) >= x1 + pitch * 0.5 &&
; @src src/ocr/glyph-restore.ts | return (own.length ? !BOX_NUMBER.test(read) : free || BOX_READ.test(held) || BOX_DRAWN.test(held)) ?
; @src src/ocr/checkbox-frames.ts | sMin = Math.max(8, h * 0.15)
; @src src/ocr/checkbox-frames.ts | if (d >= sMin && d <= h && lx >= 0 && rx < w && y1 - y0 >= d * 0.8) examine
; @src src/ocr/checkbox-frames.ts | d >= Math.max(len * 0.6, sMin)
; @src src/ocr/checkbox-frames.ts | x0 = Math.max(0, lx - lw), x1 = Math.min(w - 1, rx + rw)
(push)
(declare-const w Int) (declare-const h Int) (declare-const lx Int) (declare-const rx Int) (declare-const lw Int) (declare-const rw Int) (declare-const pitch Real) (declare-const prev Real) (declare-const next Real)
(declare-const covered Bool) (declare-const first Bool) (declare-const heldBox Bool)
(define-fun sMin () Real (rmax 8.0 (* (to_real h) 0.15)))
(define-fun x0 () Real (to_real (imax 0 (- lx lw))))
(define-fun x1 () Real (to_real (imin (- w 1) (+ rx rw))))
(define-fun mid () Real (/ (+ x0 x1) 2.0))
(assert (and (>= h 12) (>= lw 0) (>= rw 0) (<= 0 lx) (< rx w) (>= (to_real (- rx lx)) sMin) (> pitch 0.0)))
; 덮은 글자(모두 칸으로 읽힘)가 없으면 앞 글자는 칸 가운데에서 창 밖이고 뒤 글자는 가운데 뒤다
(assert (=> (not covered) (and (> next mid) (=> (not first) (< prev (- mid (rmax (* pitch 0.5) (/ (- x1 x0) 2.0))))))))
(assert (=> (not covered) (or (>= next (+ x1 (* pitch 0.5))) (and (not first) heldBox))))
(check-sat) ; sat
(assert (not (or covered (and (not first) heldBox) (and (not first) (> (- next prev) (+ pitch (/ sMin 2.0)))) (and first (>= next (+ sMin (* pitch 0.5)))))))
(check-sat) ; unsat
(pop)

; ─── 조각의 단면 ───

; @id glyph-30
; @say 가장 키 큰 조각은 글자 높이의 0.6배 이상이라, 조각이 있는 줄의 글줄 띠는 비지 않고 글자 높이보다 낮지 않다
; @src src/ocr/glyph-shapes.ts | charH = comps.reduce((m, c) => Math.max(m, c.y1 - c.y0), 0)
; @src src/ocr/glyph-shapes.ts | get band() { return join(pieces.filter(c => c.ch >= charH * 0.6)) }
; @fp 0.6 배의 반올림 오차는 값의 2^-53 배라 남는 0.4 배를 넘지 못한다
(push)
(declare-const least Int) (declare-const charH Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const b0 Int) (declare-const b1 Int)
; 가장 키 큰 조각 [y0, y1) 이 띠에 들면 띠 [b0, b1) 은 그것을 품는다
(assert (and (>= least 0) (>= charH least) (>= charH 1) (= (- y1 y0) charH) (=> (>= (to_real charH) (* (to_real charH) 0.6)) (and (<= b0 y0) (>= b1 y1)))))
(check-sat) ; sat
(assert (not (and (>= (to_real (- y1 y0)) (* (to_real charH) 0.6)) (>= (- b1 b0) charH) (>= (- b1 b0) 1))))
(check-sat) ; unsat
(pop)

; @id glyph-33
; @say 삼각형을 볼 때 읽는 60% 줄과 꼭대기 20% 줄은 조각 안이다
; @src src/ocr/glyph-shapes.ts | const first = pieces.filter(c => c.ch >= charH * 0.4).sort(byLeft)[0]
; @src src/ocr/glyph-shapes.ts | rows[Math.round(ch * 0.6)]
; @src src/ocr/glyph-shapes.ts | rows.slice(0, Math.max(1, Math.round(ch * 0.2)))
; @src src/ocr/glyph-shapes.ts | return runs.length >= 2 ? "△" : "▲" }, 8)
; @fp 0.5 를 넘는 여유가 있어(ch >= 4 에서 ch - 1 - 0.6ch >= 0.6) 반올림 오차가 줄을 바꾸지 못한다
(push)
(declare-const charH Int) (declare-const ch Int)
(assert (and (>= charH 8) (>= (to_real ch) (* (to_real charH) 0.4)) (<= ch charH)))
(check-sat) ; sat
(assert (not (and (>= ch 4) (<= 0 (rd (* ch 0.6))) (<= (rd (* ch 0.6)) (- ch 1)) (<= 1 (imax 1 (rd (* ch 0.2))) ch))))
(check-sat) ; unsat
(pop)

; @id glyph-34
; @say 화살표의 꼬리 열과 대 열은 조각 안이다
; @src src/ocr/glyph-shapes.ts | if (!main || main.ch < 8 || main.cw < main.ch * 0.6) return null
; @src src/ocr/glyph-shapes.ts | tail = cols[Math.round(cw * 0.8)], shaft = cols.slice(1, Math.max(2, Math.round(cw * 0.35)))
; @fp 0.35 배는 JS 에서 1 작게 반올림되기도 한다(90 × 0.35 → 31). 상한만 보는 자리라 작아져도 결론이 같다
(push)
(declare-const cw Int) (declare-const ch Int)
(assert (and (>= ch 8) (>= (to_real cw) (* (to_real ch) 0.6))))
(check-sat) ; sat
(assert (not (and (>= cw 5) (<= 0 (rd (* cw 0.8))) (< (rd (* cw 0.8)) cw) (<= 2 (imax 2 (rd (* cw 0.35))) cw))))
(check-sat) ; unsat
(pop)

; @id glyph-35
; @say 괄호 조각의 윗변·아랫변·채움은 0 초과 1 이하, 기울기 줄 비율은 0 이상 1 미만이다
; @src src/ocr/glyph-shapes.ts | if (!c || c.cw < 3 || c.ch < 8) return null
; @src src/ocr/glyph-shapes.ts | stroke = median(rows.slice(Math.floor(ch * 0.3), Math.ceil(ch * 0.7)).map(s => s.n))
; @src src/ocr/glyph-shapes.ts | taper: rows.filter(({ n }) => n > stroke && n < cw).length / ch
; @src src/ocr/glyph-shapes.ts | top: peak(this.rows.slice(0, band)) / this.cw, bottom: peak(this.rows.slice(-band)) / this.cw
(push)
(declare-const cw Int) (declare-const ch Int) (declare-const n Int) (declare-const sum Int) (declare-const lean Int) (declare-const even Int)
; 줄마다 제 화소가 1~cw 개다(glyph-32). 기울기 줄 lean 은 획 폭보다 넓은 줄이고, 획 폭과 같은 줄(고른 줄 자신)이 even >= 1 개다
(assert (and (>= cw 3) (>= ch 8) (<= 1 n cw) (<= ch sum) (<= sum (* cw ch)) (<= 0 lean) (>= even 1) (<= (+ lean even) ch)))
(check-sat) ; sat
(assert (not (and (< (fl (* ch 0.3)) (ce (* ch 0.7))) (<= (ce (* ch 0.7)) ch) (< 0.0 (/ (to_real n) (to_real cw))) (<= (/ (to_real n) (to_real cw)) 1.0) (> sum 0) (>= (* cw ch) sum) (<= 0.0 (/ (to_real lean) (to_real ch))) (< (/ (to_real lean) (to_real ch)) 1.0))))
(check-sat) ; unsat
(pop)

; @id glyph-37.edge
; @say 이웃 글자가 없어 자리가 ±∞ 여도 여유를 더하고 뺀 값은 그대로 ±∞ 고 견줌이 NaN 이 되지 않는다
; @src src/ocr/glyph-shapes.ts | const m = charH * 0.35, slant
; @src src/ocr/glyph-shapes.ts | midX(c) > prevX + m && midX(c) < nextX - m
; @src src/ocr/glyph-restore.ts | cx: (i: number) => (i < 0 ? -Infinity : i < steps.length ? (steps[i] + 0.5) * stepPx : Infinity)
(push)
(declare-const m (_ FloatingPoint 11 53)) (declare-const mid (_ FloatingPoint 11 53))
(assert (and (not (fp.isNaN m)) (not (fp.isInfinite m)) (not (fp.isNaN mid)) (not (fp.isInfinite mid))))
(check-sat) ; sat
(assert (not (and (= (fp.add RNE (_ -oo 11 53) m) (_ -oo 11 53)) (= (fp.sub RNE (_ +oo 11 53) m) (_ +oo 11 53)) (fp.gt mid (fp.add RNE (_ -oo 11 53) m)) (fp.lt mid (fp.sub RNE (_ +oo 11 53) m)))))
(check-sat) ; unsat
(pop)

; @id glyph-37.slant
; @say 기울기를 재는 조각은 높이가 4 이상이고, 위아래 25% 줄은 한 줄 이상이며 조각 안이다
; @src src/ocr/glyph-shapes.ts | const q = Math.max(1, Math.round(ch / 4))
; @src src/ocr/glyph-shapes.ts | return (mean(rows.slice(0, q)) - mean(rows.slice(-q))) / ch
; @src src/ocr/glyph-shapes.ts | const bars = pieces.filter(c => c.ch >= m &&
; @src src/ocr/glyph-shapes.ts | least = 10, ...crop: ["tight"?]
(push)
(declare-const charH Int) (declare-const ch Int)
(assert (and (>= charH 10) (>= (to_real ch) (* (to_real charH) 0.35))))
(check-sat) ; sat
(assert (not (and (>= ch 4) (<= 1 (imax 1 (rd (/ (to_real ch) 4.0))) ch))))
(check-sat) ; unsat
(pop)

; @id glyph-38
; @say 로마 숫자의 가운데 줄은 한 줄 이상이고, 줄의 70% 를 채우는 획 수는 하나뿐이다
; @src src/ocr/glyph-shapes.ts | const edge = Math.floor(ch * 0.25), core = rows.slice(edge, ch - edge)
; @src src/ocr/glyph-shapes.ts | thin.filter(s => s.runs.length === n).length >= core.length * 0.7
; @fp 두 몫의 합 1.4 와 1 의 차가 반올림 오차보다 훨씬 크다
(push)
(declare-const ch Int) (declare-const a Int) (declare-const b Int)
(define-fun core () Int (- ch (* 2 (fl (* ch 0.25)))))
; a·b 는 획 수가 서로 다른 두 무리의 줄 수
(assert (and (>= ch 6) (>= a 0) (>= b 0) (<= (+ a b) core)))
(check-sat) ; sat
(assert (not (and (>= core 1) (not (and (>= (to_real a) (* 0.7 (to_real core))) (>= (to_real b) (* 0.7 (to_real core))))))))
(check-sat) ; unsat
(pop)

; @id glyph-42.sum
; @say 토막을 더해 가는 자리 합은 늘 (첫 자리 × 화소 수)와 (끝 자리 × 화소 수) 사이다
; @src src/ocr/glyph-shapes.ts | s.sum += len * (at + (from + t - 1) / 2)
(push)
(declare-const at Int) (declare-const size Int) (declare-const n Int) (declare-const sum Real) (declare-const from Int) (declare-const t Int)
(assert (and (<= 0 from) (< from t) (<= t size) (>= n 0)))
(assert (and (<= (* (to_real n) (to_real at)) sum) (<= sum (* (to_real n) (to_real (+ at size (- 1)))))))
(check-sat) ; sat
(define-fun len () Int (- t from))
(define-fun sum2 () Real (+ sum (* (to_real len) (+ (to_real at) (/ (to_real (+ from t (- 1))) 2.0)))))
(assert (not (and (<= (* (to_real (+ n len)) (to_real at)) sum2) (<= sum2 (* (to_real (+ n len)) (to_real (+ at size (- 1))))))))
(check-sat) ; unsat
(pop)

; @id glyph-42
; @say 따옴표 머리의 높이 비는 0 이상 1 미만이다
; @src src/ocr/glyph-shapes.ts | return c ? (mean(c.cols) - c.y0) / c.ch : null
; @src src/ocr/glyph-shapes.ts | const mean = (slices: Slice[]) => total(slices, "sum") / total(slices)
; @src src/ocr/glyph-shapes.ts | get cols() { return this.cut(this.stride, this.ch, 1, this.cw, this.y0) }
(push)
(declare-const y0 Int) (declare-const ch Int) (declare-const mean Real)
; 평균은 첫 자리와 끝 자리 사이다(glyph-42.sum 을 화소 수로 나눈 것)
(assert (and (>= ch 1) (<= (to_real y0) mean) (<= mean (to_real (+ y0 ch (- 1))))))
(check-sat) ; sat
(define-fun head () Real (/ (- mean (to_real y0)) (to_real ch)))
(assert (not (and (<= 0.0 head) (<= head (/ (to_real (- ch 1)) (to_real ch))) (< head 1.0))))
(check-sat) ; unsat
(pop)

; @id glyph-43.pair
; @say 이웃과 x 가 겹친 폭 하나로 세 물음이 갈린다: 음수면 빈 열이 있고, 0 이하면 함께 쓰는 열이 없고, 2 이하면 함께 쓰는 열이 셋보다 적다
; @src src/ocr/glyph-shapes.ts | lap = Math.max(lap, Math.min(o.x1, c.x1) - Math.max(o.x0, c.x0))
(push)
(declare-const a0 Int) (declare-const a1 Int) (declare-const b0 Int) (declare-const b1 Int)
(assert (and (< a0 a1) (< b0 b1)))
(define-fun lap () Int (- (imin a1 b1) (imax a0 b0)))
(check-sat) ; sat
(assert (not (and (= (< lap 0) (or (> b0 a1) (< b1 a0))) (= (<= lap 0) (or (>= b0 a1) (<= b1 a0))) (= (<= lap 2) (or (> (+ b0 3) a1) (< b1 (+ a0 3)) (< (- a1 a0) 3) (< (- b1 b0) 3))))))
(check-sat) ; unsat
(pop)

; @id glyph-43.stop
; @say 겹친 폭이 3 이상이 되면 더 재지 않아도 세 물음의 답은 끝까지 잰 것과 같다
; @src src/ocr/glyph-shapes.ts | for (const o of inLine) if (lap <= 2 && o !== c &&
; @src src/ocr/glyph-shapes.ts | apart = lap < 0
(push)
(declare-const lap Int) (declare-const full Int) (declare-const next Int)
; 걸음마다: 멈추지 않았으면 두 값이 같고, 멈췄으면 full 만 더 커진다
(assert (or (and (<= lap 2) (= lap full)) (and (> lap 2) (>= full lap))))
(define-fun lap2 () Int (ite (<= lap 2) (imax lap next) lap))
(define-fun full2 () Int (imax full next))
(check-sat) ; sat
(assert (not (and (or (and (<= lap2 2) (= lap2 full2)) (and (> lap2 2) (>= full2 lap2))) (= (< lap2 0) (< full2 0)) (= (<= lap2 0) (<= full2 0)) (= (<= lap2 2) (<= full2 2)))))
(check-sat) ; unsat
(pop)

; @id glyph-44
; @say 빠진 기호를 볼 때 읽는 가운데 줄·변 띠·빗금 양끝 줄은 조각 안이고, 낫표 줄기 줄은 한 줄 이상 남는다
; @src src/ocr/glyph-shapes.ts | const band = Math.max(1, Math.round(this.ch * 0.15))
; @src src/ocr/glyph-shapes.ts | hollow = rows[ch >> 1].runs.length === 2
; @src src/ocr/glyph-shapes.ts | if (lap <= 0 && between(tall, 0.3, 0.65) && fill < 0.5) {
; @src src/ocr/glyph-shapes.ts | const lean = () => mean([rows[band]]) - mean([rows[ch - 1 - band]])
; @src src/ocr/glyph-shapes.ts | return lap <= 2 && tall >= 0.6 &&
(push)
(declare-const bh Int) (declare-const ch Int)
(define-fun band () Int (imax 1 (rd (* ch 0.15))))
; 조각이 있으면 글줄 띠는 10 이상이다(glyph-30)
(assert (and (>= bh 10) (>= ch 1)))
(check-sat) ; sat
(assert (not (and (<= 0 (div ch 2)) (< (div ch 2) ch) (<= 1 band ch)
  (=> (>= (to_real ch) (* 0.3 (to_real bh))) (>= (- ch band) 1))
  (=> (>= (to_real ch) (* 0.6 (to_real bh))) (and (< band ch) (<= 0 (- ch 1 band)))))))
(check-sat) ; unsat
(pop)

; @id glyph-45
; @say 고리를 가를 때 띠 높이는 0 이 아니고, 가운데 줄이 두 토막이면 얇은 획과 두꺼운 획은 1 이상 폭 이하다
; @src src/ocr/glyph-shapes.ts | || runs.length !== 2 || c.cols[cw >> 1].runs.length !== 2) return null
; @src src/ocr/glyph-shapes.ts | const rel = ch / band.ch, thin = Math.min(...runs), thick = Math.max(...runs)
; @src src/ocr/glyph-shapes.ts | return h >= 10 && !!b &&
(push)
(declare-const cw Int) (declare-const bh Int) (declare-const a Int) (declare-const b Int) (declare-const gap Int)
; 토막은 잉크가 하나 이상이고 사이에 빈 화소가 있다. 띠는 글줄이면 glyph-30, 줄 머리 두 고리면 h 다
(assert (and (>= cw 1) (>= bh 10) (>= a 1) (>= b 1) (>= gap 1) (<= (+ a gap b) cw)))
(check-sat) ; sat
(assert (not (and (not (= bh 0)) (<= 0 (div cw 2)) (< (div cw 2) cw) (<= 1 (imin a b)) (<= (imin a b) (imax a b)) (< (imax a b) cw))))
(check-sat) ; unsat
(pop)

; @id glyph-46
; @say 줄 머리 고리의 네 귀퉁이 창은 맨 앞 덩어리 안이고, 위아래 끝 찾기는 잉크 있는 행에서 멈춘다
; @src src/ocr/glyph-shapes.ts | while (x1 < w && inked(x1, x1 + 1)) x1++
; @src src/ocr/glyph-shapes.ts | while (!inked(x0, x1, y0, y0 + 1)) y0++
; @src src/ocr/glyph-shapes.ts | while (!inked(x0, x1, y1 - 1, y1)) y1--
; @src src/ocr/glyph-shapes.ts | const kx = Math.max(1, Math.round((x1 - x0) * 0.1)), ky = Math.max(1, Math.round((y1 - y0) * 0.1))
(push)
(declare-const w Int) (declare-const h Int) (declare-const x0 Int) (declare-const x1 Int) (declare-const y0 Int) (declare-const y1 Int) (declare-const ink Int)
; ink 는 첫 열 x0 의 잉크 행 — 위에서 내려온 y0 과 아래에서 올라온 y1 은 그 행을 지나치지 못한다
(assert (and (<= 0 x0) (< x0 x1) (<= x1 w) (<= 0 ink) (< ink h) (<= 0 y0 ink) (< ink y1) (<= y1 h)))
(define-fun kx () Int (imax 1 (rd (* (- x1 x0) 0.1))))
(define-fun ky () Int (imax 1 (rd (* (- y1 y0) 0.1))))
(check-sat) ; sat
(assert (not (and (<= 0 x0 (- x1 kx)) (<= (+ x0 kx) x1 w) (<= 0 y0 (- y1 ky)) (<= (+ y0 ky) y1 h))))
(check-sat) ; unsat
(pop)

; @id glyph-47
; @say 로마 숫자 Ⅰ 의 줄기·윗머리·아랫머리 띠는 모두 한 줄 이상이라 잉크 구간이 유한하다
; @src src/ocr/glyph-shapes.ts | c.ch >= charH * 0.6).sort((a, b) => b.ch - a.ch)[0]
; @src src/ocr/glyph-shapes.ts | [[0.4, 0.6], [0, 0.2], [0.8, 1]].map(([a, b]) => extent(c.rows.slice(Math.floor(c.ch * a), Math.ceil(c.ch * b))))
; @fp 띠 폭이 0.2ch >= 1.2 라 양끝을 0.001 흔들어도 한 줄이 남는다
(push)
(declare-const charH Int) (declare-const ch Int) (declare-const a Real) (declare-const b Real) (declare-const e Real) (declare-const f Real)
(assert (and (>= charH 10) (>= (to_real ch) (* 0.6 (to_real charH))) (<= (- 0.001) e 0.001) (<= (- 0.001) f 0.001)))
(assert (or (and (= a 0.4) (= b 0.6)) (and (= a 0.0) (= b 0.2) (= e 0.0)) (and (= a 0.8) (= b 1.0) (= f 0.0))))
(check-sat) ; sat
(assert (not (and (<= 0 (fl (+ (* ch a) e))) (< (fl (+ (* ch a) e)) (ce (+ (* ch b) f))) (<= (ce (+ (* ch b) f)) ch))))
(check-sat) ; unsat
(pop)

; @id glyph-50
; @say 위·아래 띠는 1 줄 이상 조각 높이 이하라 두 띠의 줄이 모두 조각 안이다
; @src src/ocr/glyph-shapes.ts | const band = Math.max(1, Math.round(this.ch * 0.15))
; @src src/ocr/glyph-shapes.ts | peak(this.rows.slice(0, band)) / this.cw, bottom: peak(this.rows.slice(-band)) / this.cw
; @src src/ocr/glyph-shapes.ts | const { rows, fill, rims: { top, bottom } } = box
(push)
(declare-const ch Int) (declare-const k Int)
(define-fun band () Int (imax 1 (rd (* ch 0.15))))
(assert (and (>= ch 1) (<= 0 k) (< k band)))
(check-sat) ; sat
(assert (not (and (<= 0 k) (< k ch) (<= 0 (- ch band)) (< (+ (- ch band) k) ch))))
(check-sat) ; unsat
(pop)

; @id glyph-51
; @say 첫 글자 자리가 뒤로 갈수록 글머리 덮임은 참에서 거짓으로만 바뀐다. 첫 글자 자리는 이 식에만 나온다
; @src src/ocr/glyph-shapes.ts | covers = firstX <= box.x1 + ch * 0.3
(push)
(declare-const x1 Int) (declare-const ch Int) (declare-const a Real) (declare-const b Real)
(define-fun covers ((x Real)) Bool (<= x (+ (to_real x1) (* (to_real ch) 0.3))))
(assert (and (<= a b) (covers b)))
(check-sat) ; sat
(assert (not (covers a)))
(check-sat) ; unsat
(pop)
