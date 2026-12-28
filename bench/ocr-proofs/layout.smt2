; OCR 표 배치의 불변조건 — 차트 눈금, 표 고치기, 빈칸 열, 그림 영역 글 넣기, 머리 칸 세로선, 쌓인 줄 다시 읽기

; ── 차트 눈금 (ocr-chart-axes) ──

; @id layout-01
; @say 고른 구간으로 받은 이웃 눈금은 자리가 늘 늘어난다
; @src src/ocr/ocr-chart-axes.ts | if (first.value === 0 || first.pos <= 0) return
; @src src/ocr/ocr-chart-axes.ts | !(Math.abs(all[end].pos - first.pos) > first.pos * 0.35 || Math.abs(all[end].value - first.value) > Math.abs(first.value) * 0.25)
; @fp 뺄셈의 부호는 IEEE 에서 정확하고 결론에 0.65 배의 여유가 있어 반올림이 0 을 넘기지 못한다
(push)
(declare-const first Real) (declare-const d Real)
(assert (not (<= first 0)))
(assert (not (> (abs (- d first)) (* first 0.35))))
(check-sat) ; sat
(assert (not (>= d (* 0.65 first))))
(check-sat) ; unsat
(pop)
(push)
(declare-const first Real) (declare-const d Real)
(assert (and (> first 0) (>= d (* 0.65 first)) (not (> d 0))))
(check-sat) ; unsat
(pop)

; @id layout-02
; @say 고른 구간의 값은 첫 간격과 같은 쪽으로만 바뀐다. 그래서 run[1] 과 run[0] 만 견줘 구간 전체의 방향을 안다
; @src src/ocr/ocr-chart-axes.ts | if (first.value === 0 || first.pos <= 0) return
; @src src/ocr/ocr-chart-axes.ts | Math.abs(all[end].value - first.value) > Math.abs(first.value) * 0.25
; @src src/ocr/ocr-chart-axes.ts | run[1].value < run[0].value
; @fp 값은 첫 간격의 0.75~1.25 배라 반올림이 부호를 바꾸지 못한다
(push)
(declare-const first Real) (declare-const v Real)
(assert (not (= first 0)))
(assert (not (> (abs (- v first)) (* (abs first) 0.25))))
(check-sat) ; sat
(assert (not (or (and (> first 0) (> v 0)) (and (< first 0) (< v 0)))))
(check-sat) ; unsat
(pop)

; @id layout-03.init
; @say 구간 찾기는 end = s 에서 시작하고 간격 목록 안이다 (간격 수 m, 눈금 수 m+1)
; @src src/ocr/ocr-chart-axes.ts | steps(ticks).forEach((first, s, all) => {
; @src src/ocr/ocr-chart-axes.ts | let end = s
(push)
(declare-const s Int) (declare-const m Int) (declare-const end Int)
(assert (and (<= 0 s) (< s m) (= end s)))
(check-sat) ; sat
(assert (not (and (<= s end) (<= end m))))
(check-sat) ; unsat
(pop)

; @id layout-03.step
; @say 한 걸음마다 end 는 하나씩 늘고 간격 목록을 넘지 않는다. 첫 간격은 저와 견주므로 적어도 한 걸음은 간다
; @src src/ocr/ocr-chart-axes.ts | while (end < all.length && !(
(push)
(declare-const s Int) (declare-const m Int) (declare-const end Int) (declare-const next Int)
(declare-const pos Real) (declare-const val Real) (declare-const stop Bool)
(assert (and (<= 0 s) (<= s end) (<= end m) (< s m) (> pos 0)))
; end = s 이면 견주는 간격이 첫 간격 자신이다
(assert (=> (= end s) (= stop (or (> (abs (- pos pos)) (* pos 0.35)) (> (abs (- val val)) (* (abs val) 0.25))))))
(assert (= next (ite (and (< end m) (not stop)) (+ end 1) end)))
(check-sat) ; sat
(assert (not (and (<= s next) (<= next m) (=> (= end s) (= next (+ s 1))))))
(check-sat) ; unsat
(pop)

; @id layout-03.end
; @say 끝나면 구간은 눈금 목록의 이어진 부분이고 길이가 2 이상이다
; @src src/ocr/ocr-chart-axes.ts | const run = ticks.slice(s, end + 1)
(push)
(declare-const s Int) (declare-const m Int) (declare-const end Int)
(assert (and (<= 0 s) (<= (+ s 1) end) (<= end m)))
(check-sat) ; sat
(assert (not (and (<= (+ end 1) (+ m 1)) (>= (- (+ end 1) s) 2))))
(check-sat) ; unsat
(pop)

; @id layout-04
; @say run[1] 을 볼 때 run 은 셋 이상이다. 빈 run 은 끝 값이 없어 하한이 4 다
; @src src/ocr/ocr-chart-axes.ts | return run.length >= (run[run.length - 1]?.value === 0 ? 3 : 4) && run[1].value < run[0].value ? run : []
; @src src/ocr/ocr-chart-axes.ts | return run.length > 3 && run[1].value > run[0].value ? run : []
(push)
(declare-const n Int) (declare-const zero Bool) (declare-const across Bool)
(assert (>= n 0))
(assert (=> (= n 0) (not zero)))
(assert (ite across (> n 3) (>= n (ite zero 3 4))))
(check-sat) ; sat
(assert (not (< 1 n)))
(check-sat) ; unsat
(pop)

; @id layout-05.nan
; @say 눈금 글로 받은 수는 모두 자바스크립트 수 리터럴 꼴이라 NaN 이 되지 않는다
; @src src/ocr/ocr-chart-axes.ts | /^\s*(?:(\d{1,2}):(\d{2})|(-?\d+(?:\.\d+)?)%?)\s*-?$/
; @src src/ocr/ocr-chart-axes.ts | return hours ? Number(hours) * 60 + Number(minutes) : Number(value)
; @src src/ocr/ocr-chart-axes.ts | /^\s*(?:-?\d+(?:\.\d+)?%?(?:\s+|$))+$/
; @src src/ocr/ocr-chart-axes.ts | value: parseFloat(m[0])
(push)
(declare-const s String)
(define-fun digits () RegLan (re.+ (re.range "0" "9")))
(define-fun value () RegLan (re.++ (re.opt (str.to_re "-")) digits (re.opt (re.++ (str.to_re ".") digits))))
; ECMAScript StrDecimalLiteral 가운데 지수 없는 꼴. parseFloat 는 이 꼴로 시작하면 그 앞부분을 읽는다
(define-fun literal () RegLan (re.++ (re.opt (re.union (str.to_re "-") (str.to_re "+"))) digits (re.opt (re.++ (str.to_re ".") (re.* (re.range "0" "9"))))))
(assert (str.in_re s (re.union value ((_ re.loop 1 2) (re.range "0" "9")))))
(check-sat) ; sat
(assert (not (str.in_re s literal)))
(check-sat) ; unsat
(pop)

; @id layout-05.finite
; @say 정수부가 308 자리 안이면 유한한 수다
; @src src/ocr/ocr-chart-axes.ts | (-?\d+(?:\.\d+)?)%?
; @fp 가장 큰 배정밀도 수는 (2^53-1)·2^971 이고 그 아래 실수는 유한한 수로 반올림된다
(push)
(declare-const whole Int) (declare-const fraction Real)
(define-fun ten308 () Real (* (^ 2.0 308.0) (^ 5.0 308.0)))
(assert (and (<= 0 whole) (<= (to_real whole) (- ten308 1)) (<= 0 fraction) (< fraction 1)))
(check-sat) ; sat
(assert (not (< (+ (to_real whole) fraction) (* (- (^ 2.0 53.0) 1) (^ 2.0 971.0)))))
(check-sat) ; unsat
(pop)

; @id layout-06
; @say 값에 비례한 가로 눈금으로 받은 이웃은 값 차이와 자리 차이가 0 이 아니고 부호가 같다. 값이 같으면 기울기가 무한대라 받지 않는다
; @src src/ocr/ocr-chart-axes.ts | slopes = steps(ticks).map(d => d.pos / d.value)
; @src src/ocr/ocr-chart-axes.ts | minOf(slopes) > 0 && maxOf(slopes) < Infinity
; @fp 0 으로 나눈 몫(NaN·무한대)은 따로 적었고, 나머지 몫의 부호는 IEEE 에서 정확하다
(push)
(declare-const pos Real) (declare-const value Real) (declare-const slope Real) (declare-const nan Bool) (declare-const infinite Bool)
(assert (= nan (and (= pos 0) (= value 0))))
(assert (= infinite (and (not (= pos 0)) (= value 0))))
(assert (=> (not (= value 0)) (= (* slope value) pos)))
(assert (and (not nan) (not infinite) (> slope 0)))
(check-sat) ; sat
(assert (not (or (and (> pos 0) (> value 0)) (and (< pos 0) (< value 0)))))
(check-sat) ; unsat
(pop)

; @id layout-07
; @say 눈금 줄을 이룬 상자의 가운데 높이는 그 줄 위 끝보다 낮지 않아 at 을 늘 찾는다
; @src src/ocr/ocr-chart-axes.ts | const cy = (it: OcrItem) => it.y + it.h / 2
; @src src/ocr/ocr-chart-axes.ts | y1: minOf(boxes.map(it => it.y))
; @src src/ocr/ocr-chart-axes.ts | const at = rows.findIndex(y => y >= y1)
; @fp 반올림은 단조라 y 에 0 이상을 더한 값은 y 아래로 내려가지 않는다
(push)
(declare-const y Real) (declare-const h Real) (declare-const y1 Real)
(assert (and (>= h 0) (<= y1 y)))
(check-sat) ; sat
(assert (not (>= (+ y (/ h 2)) y1)))
(check-sat) ; unsat
(pop)

; @id layout-08
; @say 줄 훑기는 한 걸음마다 남은 줄이 하나 줄고 줄 목록을 벗어나지 않는다. 목록 밖 줄은 차이가 NaN 이라 멈춘다
; @src src/ocr/ocr-chart-axes.ts | while (Math.abs(rows[at + step] - rows[at]) <= 2.5 * h &&
; @src src/ocr/ocr-chart-axes.ts | at += step
(push)
(declare-const n Int) (declare-const at Int) (declare-const step Int) (declare-const next Int)
(define-fun left ((i Int)) Int (ite (= step 1) (- (- n 1) i) i))
(assert (and (<= 0 at) (< at n) (or (= step 1) (= step (- 1)))))
; 견줌이 참이려면 두 줄이 다 있어야 한다
(assert (and (<= 0 (+ at step)) (< (+ at step) n) (= next (+ at step))))
(check-sat) ; sat
(assert (not (and (<= 0 next) (< next n) (= (left next) (- (left at) 1)) (>= (left next) 0))))
(check-sat) ; unsat
(pop)

; @id layout-09
; @say 좌표가 유한하면 줄 높이는 NaN 이 아니라서, 같은 식으로 만든 목록에서 indexOf 가 늘 찾는다
; @src src/ocr/ocr-chart-axes.ts | const rows = [...new Set(items.map(cy))].sort((a, b) => a - b)
; @src src/ocr/ocr-chart-axes.ts | rows[reach(rows.indexOf(cy(risk)), 1, h)]
(push)
(declare-const y (_ FloatingPoint 11 53)) (declare-const half (_ FloatingPoint 11 53)) (declare-const cy (_ FloatingPoint 11 53))
(assert (not (or (fp.isNaN y) (fp.isInfinite y) (fp.isNaN half) (fp.isInfinite half))))
(assert (= cy (fp.add RNE y half)))
(check-sat) ; sat
(assert (not (fp.eq cy cy)))
(check-sat) ; unsat
(pop)

; @id layout-12
; @say 가로축도 범주 이름도 없으면 판을 그리지 않는다. 빈 목록의 ±Infinity 변은 쓰이지 않는다
; @src src/ocr/ocr-chart-axes.ts | const base = axis ?? bounds(names)
; @src src/ocr/ocr-chart-axes.ts | if (!axis && !(last.value === 0 && names.flatMap(words).length > 1 && base.x2 > x2 + 6 * h)) continue
(push)
(declare-const axis Bool) (declare-const zero Bool) (declare-const far Bool) (declare-const names Int) (declare-const words Int)
(assert (and (>= names 0) (>= words 0) (=> (= names 0) (= words 0))))
(assert (not (and (not axis) (not (and zero (> words 1) far)))))
(check-sat) ; sat
(assert (not (or axis (> names 0))))
(check-sat) ; unsat
(pop)

; ── 열 가르기 (ocr-table-repair splitColumn) ──
; 열 c 뒤에 k 열을 끼운다. 새 열 p 는 옛 열 old(p) 자리다: 끼운 열은 c 를 나눈 것으로 본다

; @id layout-14
; @say 행마다 정확히 k 칸이 늘어 모든 행 길이가 새 열 수와 같다. 갈린 값은 늘 k+1 개다
; @src src/ocr/ocr-table-repair.ts | const added = t.cells.map(() => Array.from({ length: extra }, blank))
; @src src/ocr/ocr-table-repair.ts | added[a.r] = texts.slice(1).map(text => ({ ...a.cell, text }))
; @src src/ocr/ocr-table-repair.ts | t.cells.forEach((row, r) => row.splice(c + 1, 0, ...added[r]))
; @src src/ocr/ocr-table-repair.ts | t.cols += extra
; @src src/ocr/ocr-table-repair.ts | [name, (m[2] + m[3]).trim()]
; @src src/ocr/ocr-table-repair.ts | ["", text]
; @src src/ocr/ocr-table-repair.ts | return [text.slice(0, n), text.slice(n).trim()]
; @src src/ocr/ocr-table-repair.ts | splitColumn(t, c, 1, a => {
; @src src/ocr/ocr-table-repair.ts | [m[1], bare(m[2]), contact]
; @src src/ocr/ocr-table-repair.ts | splitColumn(t, c, 2, a => contactParts(a.cell.text))
(push)
(declare-const cols Int) (declare-const k Int) (declare-const texts Int) (declare-const split Bool) (declare-const row Int)
(assert (and (>= cols 1) (or (and (= k 1) (= texts 2)) (and (= k 2) (= texts 3)))))
(assert (= row (+ cols (ite split (- texts 1) k))))
(check-sat) ; sat
(assert (not (= row (+ cols k))))
(check-sat) ; unsat
(pop)

; @id layout-15.kept
; @say 가르지 않은 칸은 열 가르기 뒤에도 옛 칸이 덮던 자리를 그대로 덮는다
; @src src/ocr/ocr-table-repair.ts | if (a.c > c || a.c + a.cs <= c) continue
; @src src/ocr/ocr-table-repair.ts | if (!texts) { a.cell.colSpan += extra; continue }
; @src src/ocr/ocr-table-repair.ts | row.splice(c + 1, 0, ...added[r])
(push)
(declare-const c Int) (declare-const k Int) (declare-const a Int) (declare-const cs Int) (declare-const p Int)
(define-fun old ((q Int)) Int (ite (<= q c) q (ite (<= q (+ c k)) c (- q k))))
(define-fun from () Int (ite (> a c) (+ a k) a))
(define-fun span () Int (ite (or (> a c) (<= (+ a cs) c)) cs (+ cs k)))
(assert (and (>= c 0) (>= k 1) (>= a 0) (>= cs 1) (>= p 0)))
(check-sat) ; sat
(assert (not (= (and (<= from p) (< p (+ from span))) (and (<= a (old p)) (< (old p) (+ a cs))))))
(check-sat) ; unsat
(pop)

; @id layout-15.split
; @say 가른 칸은 k+1 칸이 되어 옛 칸이 덮던 자리를 하나씩 겹치지 않게 덮는다
; @src src/ocr/ocr-table-repair.ts | const texts = a.cs === 1 && !a.cell.blocks?.length && parts(a)
; @src src/ocr/ocr-table-repair.ts | a.cell.text = texts[0]
; @src src/ocr/ocr-table-repair.ts | row.splice(c + 1, 0, ...added[r])
(push)
(declare-const c Int) (declare-const k Int) (declare-const p Int) (declare-const i Int) (declare-const j Int)
(define-fun old ((q Int)) Int (ite (<= q c) q (ite (<= q (+ c k)) c (- q k))))
(assert (and (>= c 0) (>= k 1) (>= p 0) (<= 0 i k) (<= 0 j k)))
(check-sat) ; sat
(assert (not (and
  (= (and (<= 0 (- p c)) (<= (- p c) k)) (= (old p) c))
  (=> (and (= p (+ c i)) (= p (+ c j))) (= i j)))))
(check-sat) ; unsat
(pop)

; @id layout-16
; @say 오른쪽 열부터 갈라서 아직 가르지 않은 왼쪽 열 번호는 그대로다
; @src src/ocr/ocr-table-repair.ts | for (const { c, first } of targets.reverse()) splitColumn(
; @src src/ocr/ocr-table-repair.ts | for (const { c } of splitTargets(t, 2, contactParts).reverse()) splitColumn(
; @src src/ocr/ocr-table-repair.ts | t.cells[0].flatMap((_, c) => {
(push)
(declare-const done Int) (declare-const c Int) (declare-const k Int)
(assert (and (<= 0 c) (< c done) (>= k 1)))
(check-sat) ; sat
(assert (not (= (ite (<= c done) c (+ c k)) c)))
(check-sat) ; unsat
(pop)

; @id layout-20
; @say 붙은 머리를 가르는 자리는 표 안이다: 낱말마다 제 열을 덮는 아래 칸이 있어야 하고 그 칸은 표를 넘지 않는다
; @src src/ocr/ocr-table-repair.ts | mostlyNumbers(0.8, a => a.c <= c + i && c + i < a.c + a.cs && a.r + a.rs > first)
; @src src/ocr/ocr-table-repair.ts | return texts.length > 1 &&
(push)
(declare-const cols Int) (declare-const c Int) (declare-const cs Int) (declare-const i Int) (declare-const a Int) (declare-const w Int)
(assert (and (>= c 0) (>= cs 2) (= i (- cs 1))))
(assert (and (<= 0 a) (>= w 1) (<= (+ a w) cols) (<= a (+ c i)) (< (+ c i) (+ a w))))
(check-sat) ; sat
(assert (not (<= (+ c cs) cols)))
(check-sat) ; unsat
(pop)

; @id layout-21
; @say 가른 머리는 낱말마다 한 칸이 원래 구간을 정확히 덮고 행 길이는 그대로다
; @src src/ocr/ocr-table-repair.ts | if (words.length === cs &&
; @src src/ocr/ocr-table-repair.ts | t.cells[r].splice(c, cs, ...words.map(text => ({ ...cell, text, colSpan: 1 })))
(push)
(declare-const cols Int) (declare-const c Int) (declare-const cs Int) (declare-const words Int) (declare-const p Int)
(assert (and (<= 0 c) (>= cs 2) (<= (+ c cs) cols) (= words cs)))
(check-sat) ; sat
; 구간 안 자리 p 는 낱말 p-c 의 자리이고, 구간 밖 칸은 제자리에 남는다
(assert (not (and
  (= (+ (- cols cs) words) cols)
  (= (and (<= c p) (< p (+ c cs))) (and (<= 0 (- p c)) (< (- p c) words)))
  (=> (>= p (+ c cs)) (= (+ (- p cs) words) p)))))
(check-sat) ; unsat
(pop)

; @id layout-24.step
; @say 머리 자르기: 앞 n 자의 공백 아닌 글자 수는 한 자마다 0 이나 1 늘어 목표 left 를 건너뛰지 못한다
; @src src/ocr/ocr-table-repair.ts | while (bare(text.slice(0, n)) !== cut.split(" ")[0]) n++
(push)
(declare-const left Int) (declare-const count Int) (declare-const next Int)
(assert (and (>= left 1) (<= 0 count) (< count left) (or (= next count) (= next (+ count 1)))))
(check-sat) ; sat
(assert (not (<= next left)))
(check-sat) ; unsat
(pop)

; @id layout-24.end
; @say 글 끝까지 가기 전에 멈춘다: 글 전체의 공백 아닌 글자 수는 left 이상이다
; @src src/ocr/ocr-table-repair.ts | bare(text) !== cut?.replace(" ", "")) return null
; @src src/ocr/ocr-table-repair.ts | while (bare(text.slice(0, n)) !== cut.split(" ")[0]) n++
(push)
(declare-const left Int) (declare-const right Int) (declare-const n Int) (declare-const length Int) (declare-const count Int)
(assert (and (>= left 1) (>= right 1) (<= 0 n length) (<= count left)))
(assert (=> (= n length) (= count (+ left right))))
; 아직 멈추지 않았다
(assert (not (= count left)))
(check-sat) ; sat
(assert (not (< n length)))
(check-sat) ; unsat
(pop)

; @id layout-25
; @say 머리 갈림은 표가 혼자 가장 많을 때만 정해져 센 차례와 무관하다
; @src src/ocr/ocr-table-repair.ts | const cut = best?.n > (second?.n ?? 0) ? best.x : undefined
; @src src/ocr/ocr-table-repair.ts | .sort((a, b) => b.n - a.n)
(push)
(declare-sort Cut 0) (declare-fun votes (Cut) Int)
(declare-const one Cut) (declare-const other Cut)
; 두 차례에서 각각 뽑힌 것은 나머지 모두보다 표가 많다
(assert (and (=> (not (= one other)) (< (votes other) (votes one))) (>= (votes one) 1)))
(check-sat) ; sat
(assert (=> (not (= one other)) (< (votes one) (votes other))))
(assert (not (= one other)))
(check-sat) ; unsat
(pop)

; @id layout-26
; @say 첫 값 행은 최빈 시작 행보다 늦지 않고, 바로 위 머리 행은 값으로 가르지 않는다
; @src src/ocr/ocr-table-repair.ts | tg.first = Math.min(tg.first, start.x)
; @src src/ocr/ocr-table-repair.ts | tg.first - 1 === a.r
; @src src/ocr/ocr-table-repair.ts | if (a.r >= first) return nameValue(text)
(push)
(declare-const own Int) (declare-const start Int) (declare-const first Int) (declare-const head Int)
(assert (and (>= own 0) (>= start 0) (= first (ite (<= own start) own start)) (= (- first 1) head)))
(check-sat) ; sat
(assert (not (and (<= first start) (<= first own) (not (>= head first)))))
(check-sat) ; unsat
(pop)

; ── 산문 행 꺼내기 ──

; @id layout-29
; @say 위 행에서 내려온 병합 칸은 표 폭을 덮는 칸이 있는 행을 지나지 못한다. 꺼낸 행에서 표를 끊어도 칸이 잘리지 않는다
; @src src/ocr/ocr-table-repair.ts | cell.colSpan >= t.cols && cell.rowSpan === 1
(push)
(declare-const cols Int) (declare-const r Int) (declare-const a Int) (declare-const rs Int) (declare-const c Int) (declare-const cs Int) (declare-const wide Int) (declare-const both Int)
(assert (and (>= cols 1) (>= wide cols) (<= 0 a) (>= rs 1) (<= 0 c) (>= cs 1) (<= (+ c cs) cols)))
; 바른 분할이면 자리 (r, both) 를 두 칸이 함께 덮지 못한다
(assert (=> (= both c) (not (and (<= 0 both) (< both wide) (<= a r) (< r (+ a rs)) (<= c both) (< both (+ c cs))))))
(assert (= both c))
(check-sat) ; sat
(assert (and (< a r) (> (+ a rs) r)))
(check-sat) ; unsat
(pop)

; @id layout-30
; @say 꺼낸 행은 글이 있고 칸 하나가 한 행으로 표 폭을 덮으며 안쪽 블록이 없다
; @src src/ocr/ocr-table-repair.ts | cell.colSpan >= t.cols && cell.rowSpan === 1 && !cell.blocks?.length ? cell.text.trim() : "")
; @src src/ocr/ocr-table-repair.ts | if (prose[r]) { part = undefined; out.push({ type: "paragraph", text: prose[r]
(push)
(declare-const wide Bool) (declare-const single Bool) (declare-const blocks Bool) (declare-const text Int) (declare-const prose Int)
(assert (and (>= text 0) (= prose (ite (and wide single (not blocks)) text 0))))
(assert (not (= prose 0)))
(check-sat) ; sat
(assert (not (and wide single (not blocks) (> text 0) (= prose text))))
(check-sat) ; unsat
(pop)

; @id layout-32
; @say 산문 묶음 찾기는 한 바퀴마다 r 이 하나 이상 늘고 end 는 행 수를 넘지 않는다. 행 밖은 값이 없어 멈춘다
; @src src/ocr/ocr-table-repair.ts | for (let r = 0, end = 0; r < t.rows; r = end + 1) {
; @src src/ocr/ocr-table-repair.ts | for (end = r; prose[end];) end++
(push)
(declare-const rows Int) (declare-const r Int) (declare-const end Int) (declare-const next Int)
(assert (and (<= 0 r) (< r rows) (<= r end) (<= end rows) (= next (+ end 1))))
(check-sat) ; sat
(assert (not (and (> next r) (=> (< end rows) (<= (+ end 1) rows)))))
(check-sat) ; unsat
(pop)

; ── 쌓인 행 가르기 ──

; @id layout-33
; @say 쌓인 칸의 줄은 k 줄을 넘지 않아 k 행에 한 번씩 모두 들어간다
; @src src/ocr/ocr-table-repair.ts | row.every((cell, c) => lines[c].length < 2 || cell.rowSpan === 1 && lines[c].length <= k && lines[c].length >= k * 0.8)
; @src src/ocr/ocr-table-repair.ts | Array.from({ length: k }, (_, i) => row.map((cell, c) => lines[c].length > 1 ? { ...cell, text: lines[c][i] ?? "" }
(push)
(declare-const k Int) (declare-const n Int) (declare-const line Int)
(assert (and (>= k 2) (> n 1) (or (< n 2) (<= n k)) (<= 0 line) (< line n)))
(check-sat) ; sat
(assert (not (and (<= 0 line) (< line k))))
(check-sat) ; unsat
(pop)

; @id layout-34.step
; @say 행 r 을 k 행으로 늘리면 그 행을 덮던 칸은 k-1 만큼 더 걸친다. starts 는 옛 행이 시작하는 새 행 번호다
; @src src/ocr/ocr-table-repair.ts | for (const a of anchors) if (a.r <= r && r < a.r + a.rs && lines[a.c].length < 2) a.cell.rowSpan += k - 1
; @src src/ocr/ocr-table-repair.ts | t.cells = t.cells.flatMap((row, r) => {
(push)
(declare-const r Int) (declare-const k Int) (declare-const a Int) (declare-const rs Int)
(declare-const sa Int) (declare-const sr Int) (declare-const next Int) (declare-const span Int) (declare-const grown Int)
(define-fun within () Bool (and (<= a r) (< r (+ a rs))))
(assert (and (>= a 0) (>= rs 1) (>= k 1) (>= r a) (= next (+ sr k))))
; 지금까지: 지난 행들은 새 행 수만큼, 남은 행은 한 행씩 센 걸침
(assert (=> within (= span (+ (- sr sa) (- (+ a rs) r)))))
(assert (= grown (ite within (+ span (- k 1)) span)))
(check-sat) ; sat
(assert (not (=> within (= grown (+ (- next sa) (- (+ a rs) (+ r 1)))))))
(check-sat) ; unsat
(pop)

; @id layout-34.end
; @say 처음 걸침은 rs 이고, 다 지나면 칸은 제 첫 행의 새 자리부터 옛 끝 행 다음의 새 자리까지를 꼭 덮는다
; @src src/ocr/ocr-table-repair.ts | for (const a of anchors) if (a.r <= r && r < a.r + a.rs && lines[a.c].length < 2) a.cell.rowSpan += k - 1
(push)
(declare-const a Int) (declare-const rs Int) (declare-const sa Int) (declare-const se Int) (declare-const start Int) (declare-const span Int)
(assert (and (>= rs 1) (= start (+ (- sa sa) (- (+ a rs) a)))))
(assert (= span (+ (- se sa) (- (+ a rs) (+ a rs)))))
(check-sat) ; sat
(assert (not (and (= start rs) (= (+ sa span) se))))
(check-sat) ; unsat
(pop)

; @id layout-38
; @say 줄 수 k 는 (나온 횟수, k) 가 가장 큰 하나라 칸 차례와 무관하다
; @src src/ocr/ocr-table-repair.ts | tally(lines.map(ls => ls.length).filter(n => n > 1).sort((a, b) => b - a))[0]?.x
; @src src/ocr/ocr-table-repair.ts | .sort((a, b) => b.n - a.n)
(push)
(declare-fun times (Int) Int) (declare-const k Int) (declare-const other Int)
(define-fun first ((x Int) (y Int)) Bool (or (> (times x) (times y)) (and (= (times x) (times y)) (>= x y))))
(assert (first k other))
(check-sat) ; sat
(assert (first other k))
(assert (not (= k other)))
(check-sat) ; unsat
(pop)

; @id layout-39
; @say 숫자 비율의 분모는 0 이 아니다: k 줄 쌓인 칸이 둘 이상일 때만 센다
; @src src/ocr/ocr-table-repair.ts | if (!(stacked.filter(ls => ls.length === k).length > 1 &&
; @src src/ocr/ocr-table-repair.ts | flat.filter(isNumeric).length / flat.length >= 0.6
(push)
(declare-const k Int) (declare-const cells Int) (declare-const rest Int) (declare-const flat Int)
(assert (and (>= k 2) (> cells 1) (>= rest 0) (>= flat (+ (* 2 k) rest))))
(check-sat) ; sat
(assert (not (> flat 0)))
(check-sat) ; unsat
(pop)

; ── 빈칸 열 (ocr-column-cuts · ocr-gutter-columns) ──

; @id layout-41
; @say 머리행에서 자를 자리는 그 빈 구간 안쪽이다
; @src src/pdf/ocr-column-cuts.ts | const left = Math.max(gap.left, split?.left ?? Infinity), right = Math.min(gap.right, split?.right ?? 0)
; @src src/pdf/ocr-column-cuts.ts | if (room > 0 && (active > most || widest && active === most && room > width)) { most = active; width = room; cut = x + room / 2 }
; @fp 겹친 폭이 배정밀도 한 눈금뿐이면 가운데가 끝점으로 반올림될 수 있다. 그때 cluster-build 는 가르지 않고 합친 칸으로 둔다
(push)
(declare-const gl Real) (declare-const gr Real) (declare-const x Real) (declare-const next Real) (declare-const cut Real)
; 끝점은 모두 [gap.left, gap.right] 안이다
(assert (and (<= gl x) (<= next gr) (> (- next x) 0) (= cut (+ x (/ (- next x) 2)))))
(check-sat) ; sat
(assert (not (and (< gl cut) (< cut gr))))
(check-sat) ; unsat
(pop)

; @id layout-42
; @say 끝점을 훑는 동안 열린 틈 수는 음수가 되지 않고 끝나면 0 이다: 틈마다 왼끝을 먼저 세어 0 이나 1 을 보탠다. 새 x 로 넘어가기 직전의 수는 그 사이를 비운 틈 수다
; @src src/pdf/ocr-column-cuts.ts | gaps.flatMap(g => [{ x: g.left, step: 1 }, { x: g.right, step: -1 }]).sort((a, b) => a.x - b.x)
; @src src/pdf/ocr-column-cuts.ts | active += step
; @src src/pdf/ocr-column-cuts.ts | const room = ends[i + 1]?.x - x
(push)
(declare-const left Real) (declare-const right Real) (declare-const x Real) (declare-const next Real)
(declare-const at Int) (declare-const count Int) (declare-const l Int) (declare-const r Int)
; 틈의 두 끝점이 놓인 차례 l, r. 같은 x 면 안정 정렬이라 먼저 넣은 왼끝이 앞이다
(assert (and (<= left right) (<= 0 l) (< l r) (< r count) (<= 0 at) (< at count)))
; at 까지 센 뒤 다음 x 가 더 크면 끝점은 x 이하이거나 next 이상이다
(assert (=> (< x next) (and (= (<= l at) (<= left x)) (= (<= r at) (<= right x)) (or (<= left x) (>= left next)) (or (<= right x) (>= right next)))))
(define-fun open () Int (- (ite (<= l at) 1 0) (ite (<= r at) 1 0)))
(check-sat) ; sat
(assert (not (and (<= 0 open 1) (=> (= at (- count 1)) (= open 0)) (=> (< x next) (= (= open 1) (and (<= left x) (>= right next)))))))
(check-sat) ; unsat
(pop)

; @id layout-43
; @say 한 행에서 같은 열로 가는 상자 무리는 하나뿐이다: 무리 수가 열 수를 넘지 않아 저마다 다른 열을 받고 남는 무리가 없다
; @src src/pdf/cluster-build.ts | .slice(0, numCols - 1)
; @src src/pdf/cluster-build.ts | if (assignedGroups.has(gi) || usedCols.has(ci)) continue
; @src src/pdf/cluster-build.ts | for (let g = 1; g < G; g++) for (let c = g; c < numCols; c++) for (let p = g - 1; p < c; p++) {
; @src src/pdf/cluster-build.ts | new Set(anchor).size === runs.length
(push)
(declare-const cols Int) (declare-const cuts Int) (declare-const groups Int) (declare-const taken Int) (declare-const left Bool)
(assert (and (>= cols 1) (<= 0 cuts (- cols 1)) (= groups (+ cuts 1)) (<= 0 taken groups)))
; 욕심 배정은 모든 (무리, 열) 짝을 본다. 무리가 남으려면 열이 다 찼어야 한다
(assert (= left (< taken groups)))
(assert (=> left (= taken cols)))
(check-sat) ; sat
(assert left)
(check-sat) ; unsat
(pop)

; @id layout-46.slot
; @say 이웃한 두 글자의 틈 자리는 겹치지 않는다: 앞 자리의 끝이 뒤 자리의 처음을 넘지 않는다
; @src src/ocr/text-gaps.ts | from: Math.max(0, Math.floor(places[i - 1]) + 1), end: Math.min(w, Math.ceil(places[i]))
; @src src/ocr/text-gaps.ts | return b - a >= min ? [{ at, left: x + from + a, right: x + from + b }] : []
(push)
(declare-const p Real) (declare-const w Int) (declare-const end Int) (declare-const from Int)
(define-fun ceil ((v Real)) Int (- (to_int (- v))))
(define-fun least ((a Int) (b Int)) Int (ite (<= a b) a b))
(define-fun most ((a Int) (b Int)) Int (ite (>= a b) a b))
(assert (and (>= p 0) (>= w 1) (= end (least w (ceil p))) (= from (most 0 (+ (to_int p) 1)))))
(check-sat) ; sat
(assert (not (<= end from)))
(check-sat) ; unsat
(pop)

; @id layout-46.spans
; @say 토큰 구간은 왼→오로 겹치지 않고 저마다 뒤집히지 않는다
; @src src/pdf/ocr-gutter-columns.ts | evidence.filter(g => g.left > it.x && g.right < it.x + it.w).sort((a, b) => a.at - b.at)
; @src src/pdf/ocr-gutter-columns.ts | left: gaps[i - 1]?.right ?? it.x, right: gaps[i]?.left ?? it.x + it.w
(push)
(declare-const x Real) (declare-const end Real)
(declare-const l0 Real) (declare-const r0 Real) (declare-const l1 Real) (declare-const r1 Real)
(declare-const first Bool) (declare-const last Bool)
; 이웃한 두 틈 (l0,r0) (l1,r1): 차례대로 놓이고(46.slot) 상자 안이다
(assert (and (< l0 r0) (<= r0 l1) (< l1 r1) (> l0 x) (< r1 end)))
(define-fun left () Real (ite first x r0))
(define-fun right () Real (ite last end l1))
(check-sat) ; sat
(assert (not (and (<= left right) (=> (not last) (< right r1)))))
(check-sat) ; unsat
(pop)

; @id layout-48
; @say 글줄마다 y 가 다르다. 그래서 y 를 글줄 이름으로 쓸 수 있다
; @src src/pdf/ocr-gutter-columns.ts | const line = lines.find(l => Math.abs(l.y - it.y) <= size * 0.5)
; @fp 뺄셈이 0 이면 두 수가 같다
(push)
(declare-const size Real) (declare-const line Real) (declare-const y Real)
(assert (and (>= size 0) (not (<= (abs (- line y)) (* size 0.5)))))
(check-sat) ; sat
(assert (= line y))
(check-sat) ; unsat
(pop)

; @id layout-49.cut
; @say 고른 x 는 그 자리를 비운 틈마다 안에 든다: 반올림해도 두 끝점 사이를 벗어나지 않는다
; @src src/pdf/ocr-column-cuts.ts | const room = ends[i + 1]?.x - x
; @src src/pdf/ocr-column-cuts.ts | cut = x + room / 2
; @src src/pdf/ocr-gutter-columns.ts | g.left <= cut && g.right >= cut
; @fp 정확한 가운데는 [x, next] 안이고 반올림은 단조라 두 배정밀도 수 사이에 머문다
(push)
(declare-const left Real) (declare-const right Real) (declare-const x Real) (declare-const next Real) (declare-const cut Real)
(assert (and (<= left x) (<= next right) (> (- next x) 0) (= cut (+ x (/ (- next x) 2)))))
(check-sat) ; sat
(assert (not (and (<= left cut) (>= right cut))))
(check-sat) ; unsat
(pop)

; @id layout-49.rank
; @say 가상선 찾기는 한 바퀴마다 틈이 둘 이상 줄어 끝난다: 고른 x 를 비운 틈이 둘 이상이고 모두 뺀다
; @src src/pdf/ocr-gutter-columns.ts | for (let x = commonGap(gaps); x !== undefined; x = commonGap(gaps)) {
; @src src/pdf/ocr-gutter-columns.ts | gaps = gaps.filter(g => !meets(g))
; @src src/pdf/ocr-column-cuts.ts | let active = 0, most = 1
(push)
(declare-const gaps Int) (declare-const active Int) (declare-const next Int)
(assert (and (> active 1) (<= active gaps) (= next (- gaps active))))
(check-sat) ; sat
(assert (not (and (<= 0 next) (<= next (- gaps 2)))))
(check-sat) ; unsat
(pop)

; @id layout-50
; @say 가상 세로선은 격자 열 안쪽에 글자 높이 0.3 넘게 들어와 서고 위아래로 길이가 있다
; @src src/pdf/ocr-gutter-columns.ts | if (cut - x1 < margin || x2 - cut < margin || support.length < minSupport) continue
; @src src/pdf/ocr-gutter-columns.ts | minSupport = valueLines === 2 ? 2 : Math.max(3, valueLines * 0.4)
; @src src/pdf/ocr-gutter-columns.ts | if (n > most) { most = n; from = r; to = end }
; @src src/pdf/ocr-gutter-columns.ts | if (most >= Math.min(3, minSupport)) out.push({ x1: cut, y1: rowYs[to], x2: cut, y2: rowYs[from], lineWidth: 0.5 })
(push)
(declare-const cut Real) (declare-const x1 Real) (declare-const x2 Real) (declare-const margin Real) (declare-const least Real)
(declare-const n Real) (declare-const from Int) (declare-const to Int) (declare-fun rowY (Int) Real)
(assert (and (>= margin 0) (not (or (< (- cut x1) margin) (< (- x2 cut) margin)))))
(assert (and (>= least 2) (>= n (ite (<= 3 least) 3 least)) (>= from 0)))
; 지지 글줄이 있는 구간은 행을 하나 이상 담는다. 격자 행 경계는 위에서 아래로 줄어든다
(assert (and (>= to from) (=> (= to from) (= n 0)) (=> (< from to) (> (rowY from) (rowY to)))))
(check-sat) ; sat
(assert (not (and (<= (+ x1 margin) cut) (<= cut (- x2 margin)) (< (rowY to) (rowY from)))))
(check-sat) ; unsat
(pop)

; @id layout-51
; @say 행 구간의 두 끝은 행 경계 목록 안이다. 행 밖은 값이 없어 멈춘다
; @src src/pdf/ocr-gutter-columns.ts | const rows = rowYs.slice(1).map((bottom, r) => {
; @src src/pdf/ocr-gutter-columns.ts | for (let r = 0, end = 0; r < rows.length; r = end + 1) {
; @src src/pdf/ocr-gutter-columns.ts | for (end = r; rows[end] >= 0; end++) n += rows[end]
(push)
(declare-const edges Int) (declare-const rows Int) (declare-const r Int) (declare-const end Int) (declare-const next Int)
(assert (and (>= edges 2) (= rows (- edges 1)) (<= 0 r) (< r rows) (<= r end) (<= end rows)))
(assert (= next (ite (< end rows) (+ end 1) end)))
(check-sat) ; sat
(assert (not (and (<= next rows) (<= 0 r) (< r edges) (< next edges) (> (+ next 1) r))))
(check-sat) ; unsat
(pop)

; @id layout-54
; @say 가른 묶음은 비지 않고 토큰을 차례대로 한 번씩 담는다
; @src src/pdf/ocr-gutter-columns.ts | spans.findIndex((s, i) => i > 0 &&
; @src src/pdf/ocr-gutter-columns.ts | const starts = [...new Set([0, ...breaks])].filter(k => k >= 0).sort((a, b) => a - b)
; @src src/pdf/ocr-gutter-columns.ts | const group = spans.slice(from, starts[i + 1])
(push)
(declare-const spans Int) (declare-const n Int) (declare-const i Int) (declare-const t Int) (declare-fun start (Int) Int)
(define-fun to ((j Int)) Int (ite (< (+ j 1) n) (start (+ j 1)) spans))
(assert (and (>= spans 2) (>= n 2) (<= 0 i) (< i n) (= (start 0) 0)))
; 서로 다른 값의 오름차순이고 0 뒤는 모두 1..spans-1 이다
(assert (and (< (start i) spans) (>= (start i) 0) (=> (< (+ i 1) n) (and (< (start i) (start (+ i 1))) (< (start (+ i 1)) spans)))))
(check-sat) ; sat
(assert (not (and (< (start i) (to i)) (<= (to i) spans) (=> (= (+ i 1) n) (= (to i) spans)))))
(check-sat) ; unsat
(pop)

; @id layout-55
; @say 여러 열에 걸친 상자를 가를 때 보는 열 경계는 모두 목록 안이다. 격자 바깥 변까지 넘은 상자는 가르지 않는다
; @src src/pdf/ocr-gutter-columns.ts | first = colXs.indexOf(crossed[0]) - 1
; @src src/pdf/ocr-gutter-columns.ts | k > 1 && first >= 0 && first + k < colXs.length
; @src src/pdf/ocr-gutter-columns.ts | const l = colXs[first + i], r = colXs[first + i + 1]
(push)
(declare-const length Int) (declare-const first Int) (declare-const k Int) (declare-const i Int)
(assert (and (> k 1) (>= first 0) (< (+ first k) length) (<= 0 i) (< i k)))
(check-sat) ; sat
(assert (not (and (<= 0 (+ first i)) (< (+ first i) length) (<= 0 (+ first i 1)) (< (+ first i 1) length))))
(check-sat) ; unsat
(pop)

; ── 그림 영역 글 넣기 (ocr-region-merge) ──

; @id layout-59
; @say 쪽 차례로 놓인 블록에 끼워 넣은 뒤에도 쪽 차례다
; @src src/pdf/ocr-region-merge.ts | if (existing.pageNumber !== page || !e) return false
; @src src/pdf/ocr-region-merge.ts | const next = blocks.findIndex(b => (b.pageNumber ?? 0) > page)
; @src src/pdf/ocr-region-merge.ts | blocks.splice(index >= 0 ? index : next < 0 ? blocks.length : next, 0, ...placed)
(push)
(declare-const n Int) (declare-const page Int) (declare-const index Int) (declare-const next Int) (declare-const at Int) (declare-fun of (Int) Int)
(assert (and (>= n 0) (< index n) (< next n)))
(assert (forall ((i Int) (j Int)) (=> (and (<= 0 i) (<= i j) (< j n)) (<= (of i) (of j)))))
(assert (=> (>= index 0) (= (of index) page)))
(assert (ite (>= next 0) (and (> (of next) page) (forall ((i Int)) (=> (and (<= 0 i) (< i next)) (<= (of i) page)))) (forall ((i Int)) (=> (and (<= 0 i) (< i n)) (<= (of i) page)))))
(assert (= at (ite (>= index 0) index (ite (< next 0) n next))))
(check-sat) ; sat
(assert (not (and (<= 0 at n) (=> (> at 0) (<= (of (- at 1)) page)) (=> (< at n) (<= page (of at))))))
(check-sat) ; unsat
(pop)

; @id layout-61
; @say 영역 글로 받는 블록은 영역과 실제로 겹친다. 폭이나 높이가 0 인 상자에도 넓이를 주어, 떨어진 블록은 넓이의 80% 를 채우지 못한다
; @src src/pdf/ocr-region-merge.ts | Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
; @src src/pdf/ocr-region-merge.ts | width: b.width || 0.01, height: b.height || 0.01
; @src src/pdf/ocr-region-merge.ts | x2: b.x + solid(b).width, y2: b.y + solid(b).height
; @src src/pdf/ocr-region-merge.ts | const { width: w, height: h } = solid(block.bbox!)
; @src src/pdf/ocr-region-merge.ts | all.filter(p => overlap(p, region) >= p.w * p.h * 0.8)
; @fp 결론은 부호만 본다. 두 변이 0.01 이상이라 곱이 0 으로 꺼지지 않는다
(push)
(declare-const x Real) (declare-const y Real) (declare-const width Real) (declare-const height Real)
(declare-const u Real) (declare-const v Real) (declare-const u1 Real) (declare-const v1 Real)
(define-fun least ((a Real) (b Real)) Real (ite (<= a b) a b))
(define-fun most ((a Real) (b Real)) Real (ite (>= a b) a b))
(define-fun solid ((side Real)) Real (ite (= side 0) 0.01 side))
(define-fun w () Real (solid width)) (define-fun h () Real (solid height))
(define-fun over () Real (* (most 0 (- (least (+ x w) u1) (most x u))) (most 0 (- (least (+ y h) v1) (most y v)))))
(assert (and (>= width 0) (>= height 0) (< u u1) (< v v1) (>= over (* w h 0.8))))
(check-sat) ; sat
(assert (not (and (< x u1) (< u (+ x w)) (< y v1) (< v (+ y h)))))
(check-sat) ; unsat
(pop)

; @id layout-64
; @say 표를 행 문단으로 풀 때 행 상자들은 표 상자를 위에서 아래로 빈틈없이 나눈다
; @src src/pdf/ocr-region-merge.ts | const height = p.h / t.rows
; @src src/pdf/ocr-region-merge.ts | y: p.y1 + height * (t.rows - 1 - r), height
; @fp 경계가 반올림 오차만큼 어긋날 수 있다. 행 상자는 읽는 차례를 정하는 데만 쓰고 행 높이는 그보다 훨씬 크다
(push)
(declare-const y Real) (declare-const h Real) (declare-const total Real) (declare-const rows Real) (declare-const r Real)
(define-fun bottom ((i Real)) Real (+ y (* h (- (- rows 1) i))))
(assert (and (>= rows 1) (> h 0) (= (* h rows) total) (<= 0 r (- rows 1))))
(check-sat) ; sat
(assert (not (and (= (bottom r) (+ (bottom (+ r 1)) h)) (= (+ (bottom 0) h) (+ y total)) (= (bottom (- rows 1)) y))))
(check-sat) ; unsat
(pop)

; @id layout-65
; @say 칸 안 표를 찾아 내려가는 깊이는 8 을 넘지 않아 끝난다
; @src src/pdf/ocr-region-merge.ts | function imageCellAt(blocks: IRBlock[], page: number, b: BoundingBox, depth = 0)
; @src src/pdf/ocr-region-merge.ts | cell.blocks && depth < 8 ? imageCellAt(cell.blocks, page, b, depth + 1) : undefined
(push)
(declare-const depth Int) (declare-const next Int)
(assert (and (<= 0 depth 8) (< depth 8) (= next (+ depth 1))))
(check-sat) ; sat
(assert (not (and (<= next 8) (< (- 8 next) (- 8 depth)) (>= (- 8 next) 0))))
(check-sat) ; unsat
(pop)

; ── 머리 칸 세로선 (ocr-straddle-verticals) ──

; @id layout-68
; @say 늘린 세로선은 옛 구간을 품는다
; @src src/pdf/ocr-straddle-verticals.ts | from: Math.min(l[`${along}1`], l[`${along}2`]), to: Math.max(l[`${along}1`], l[`${along}2`])
; @src src/pdf/ocr-straddle-verticals.ts | hs.filter(h => h.at > top + TOL &&
; @src src/pdf/ocr-straddle-verticals.ts | ? { ...line, y1: bottom, y2: above } : line
(push)
(declare-const y1 Real) (declare-const y2 Real) (declare-const above Real)
(define-fun bottom () Real (ite (<= y1 y2) y1 y2))
(define-fun top () Real (ite (>= y1 y2) y1 y2))
(assert (> above (+ top 2)))
(check-sat) ; sat
(assert (not (and (<= bottom y1 above) (<= bottom y2 above) (< bottom above))))
(check-sat) ; unsat
(pop)

; @id layout-70
; @say 여기 오는 가로선은 두 끝의 y 가, 세로선은 두 끝의 x 가 같다. 같은 값에서 같은 식으로 만든 두 좌표다
; @src src/ocr/ruling-lines.ts | const y = (s.y1 + s.y2) / 2; return toPt(Math.min(s.x1, s.x2), y, Math.max(s.x1, s.x2), y, s.thicknessPx)
; @src src/ocr/ruling-lines.ts | const x = (s.x1 + s.x2) / 2; return toPt(x, Math.max(s.y1, s.y2), x, Math.min(s.y1, s.y2), s.thicknessPx)
; @src src/pdf/line-extract.ts | horizontals.push({ x1, y1: y, x2, y2: y, lineWidth, fromFill })
; @src src/pdf/line-extract.ts | verticals.push({ x1: x, y1, x2: x, y2, lineWidth, fromFill })
; @src src/pdf/line-extract.ts | prev.y2 = prev.y1
; @src src/pdf/line-extract.ts | prev.x2 = prev.x1
; @fp 같은 연산에 같은 인자라 반올림도 같다
(push)
(declare-fun place (Real) Real) (declare-const a Real) (declare-const b Real) (declare-const one Real) (declare-const two Real)
(define-fun middle () Real (/ (+ a b) 2))
(assert (and (= one (place middle)) (= two (place middle))))
(check-sat) ; sat
(assert (not (= one two)))
(check-sat) ; unsat
(pop)

; ── 쌓인 줄 다시 읽기 (stacked-cell-lines) ──

; @id layout-72
; @say 한꺼번에 읽은 줄은 상자마다 제 몫만큼 차례로 나뉘어 겹치거나 남지 않는다. k 는 앞 상자들의 줄 수 합이다
; @src src/ocr/stacked-cell-lines.ts | asks.flatMap(a => a.lines)
; @src src/ocr/stacked-cell-lines.ts | for (const { lines, settle } of asks) settle(read.slice(k, k += lines.length))
(push)
(declare-const before Int) (declare-const mine Int) (declare-const after Int) (declare-const k Int) (declare-const next Int) (declare-const total Int)
(assert (and (>= before 0) (>= mine 1) (>= after 0) (= total (+ before mine after)) (= k before) (= next (+ k mine))))
(check-sat) ; sat
(assert (not (and (= (- next k) mine) (= next (+ before mine)) (<= next total) (=> (= after 0) (= next total)))))
(check-sat) ; unsat
(pop)

; @id layout-73
; @say 다시 읽을 칸은 네 괘선 안쪽에 온전히 들고 폭은 10px 을 넘고 높이는 8px 이상이다
; @src src/ocr/stacked-cell-lines.ts | if (x2 - x1 < 20 || bottom - top < lineH * TWO_LINES) continue
; @src src/ocr/stacked-cell-lines.ts | x = Math.ceil(x1 + INSET), y = Math.ceil(y1 + INSET), w = Math.floor(x2 - INSET) - x, h = Math.floor(y2 - INSET) - y
; @src src/ocr/stacked-cell-lines.ts | if (y2 - y1 >= lineH * TWO_LINES && h >= 8 &&
; @src src/ocr/stacked-cell-lines.ts | const INSET = 4
(push)
(declare-const x1 Real) (declare-const x2 Real) (declare-const y1 Real) (declare-const y2 Real)
(define-fun ceil ((v Real)) Int (- (to_int (- v))))
(define-fun x () Int (ceil (+ x1 4)))
(define-fun y () Int (ceil (+ y1 4)))
(define-fun w () Int (- (to_int (- x2 4)) x))
(define-fun h () Int (- (to_int (- y2 4)) y))
(assert (and (not (< (- x2 x1) 20)) (>= h 8)))
(check-sat) ; sat
(assert (not (and (> w 10) (> (to_real x) x1) (< (to_real (+ x w)) x2) (> (to_real y) y1) (< (to_real (+ y h)) y2))))
(check-sat) ; unsat
(pop)
