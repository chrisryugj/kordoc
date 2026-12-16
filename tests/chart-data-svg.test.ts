import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { loadSharp } from "../src/image/webp.js"
import { parseChartXml } from "../src/shared/chart-xml.js"
import { chartDataSvg } from "../src/render/chart-data-svg.js"
import { prepareChartRenderXml } from "../src/shared/chart-render-xml.js"
import { DOMParser } from "../src/xml/dom.js"

const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
const categories = ["첫째", "둘째", "셋째", "넷째"]

function points(values: (string | null)[]) {
  return `<c:ptCount val="${values.length}"/>` + values.map((value, i) =>
    value === null ? "" : `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join("")
}

function numbers(field: string, values: (string | null)[]) {
  return `<c:${field}><c:numLit><c:formatCode>General</c:formatCode>${points(values)}</c:numLit></c:${field}>`
}

function series(values: (string | null)[], name = "집행", cats = categories) {
  return `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:cat><c:strLit>${points(cats)}</c:strLit></c:cat>${numbers("val", values)}</c:ser>`
}

function chart(kind: string, data: string, groupSettings = "", title = "상반기 보고", chartSettings = '<c:legend/>') {
  return chartWithPlot(`<c:${kind}>${groupSettings}${data}</c:${kind}>`, title, chartSettings)
}

function chartWithPlot(plot: string, title: string, chartSettings = "<c:legend/>") {
  return `<c:chartSpace ${NS}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea>${plot}</c:plotArea>${chartSettings}</c:chart></c:chartSpace>`
}

const axisId = (id: number) => `<c:axId val="${id}"/>`

function axis(kind: "catAx" | "valAx", id: number, pos: string, scaling = "", format = "") {
  return `<c:${kind}>${axisId(id)}<c:scaling>${scaling}</c:scaling><c:axPos val="${pos}"/>${format}</c:${kind}>`
}

const attrNumber = (el: Element, attr: string) => Number(el.getAttribute(attr))

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.005, `${actual} ≈ ${expected}`)
}

function rendered(xml: string) {
  const svg = chartDataSvg(xml, 480, 270)
  assert.ok(svg)
  return svg
}

function parseSvg(svg: string) {
  return new DOMParser({
    onError(level, message) {
      if (level !== "warning" || !message.startsWith("대체 문자(U+FFFD)가 있음")) throw new Error(message)
    },
  }).parseFromString(svg, "image/svg+xml")
}

describe("차트 캐시 SVG", () => {
  it("표 열 상한으로 자른 계열도 그림의 칸 예산 안에서는 그린다", () => {
    const data = Array.from({ length: 200 }, (_, i) => series([String(i + 1)], String(i), ["A"])).join("")
    const xml = chartWithPlot(`<c:barChart>${data}</c:barChart>${axis("valAx", 1, "l", '<c:orientation val="maxMin"/>')}`, "200 series", "")
    assert.equal(parseChartXml(xml)?.series.length, 199)
    assert.ok(chartDataSvg(xml, 1600, 900))
  })

  it("희소 캐시의 마지막 인덱스와 선언한 점 수가 상한을 넘으면 그림을 생략한다", () => {
    const sparse = (last: number, count: number) => chart("lineChart",
      `<c:ser><c:val><c:numLit><c:ptCount val="${count}"/><c:pt idx="0"><c:v>1</c:v></c:pt>`
      + `<c:pt idx="${last}"><c:v>999</c:v></c:pt></c:numLit></c:val></c:ser>`)
    assert.ok(chartDataSvg(sparse(9999, 10000), 480, 270))
    for (const xml of [sparse(10000, 2), sparse(1, 10001)]) {
      assert.equal(chartDataSvg(xml, 480, 270), undefined)
      assert.equal(parseChartXml(xml)?.series[0].values[0], "1")
    }
  })

  it("다단 항목 캐시의 점 수가 상한을 넘으면 값이 적어도 그림을 생략한다", () => {
    const labels = '<c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="10001"/>'
      + '<c:lvl><c:pt idx="0"><c:v>A</c:v></c:pt></c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat>'
    const xml = chart("barChart", `<c:ser>${labels}${numbers("val", ["1", "2"])}</c:ser>`)
    assert.equal(chartDataSvg(xml, 480, 270), undefined)
    assert.deepEqual(parseChartXml(xml)?.categories, ["A"])
  })

  const variants = [
    ["doughnutChart", '<c:holeSize val="65"/>'],
    ["radarChart", '<c:radarStyle val="marker"/>'],
    ["areaChart", '<c:grouping val="standard"/>'],
    ["areaChart", '<c:grouping val="stacked"/>'],
    ["area3DChart", '<c:grouping val="standard"/>'],
    ["area3DChart", '<c:grouping val="stacked"/>'],
  ]

  it("도넛·방사·영역 6종을 레이블이 있는 서로 다른 그림으로 래스터화한다", async t => {
    const sharp = await loadSharp()
    if (!sharp) return t.skip("sharp 미설치")
    const images = new Set<string>()
    const width = 480, height = 270
    const values = ["3", "5", "2", "7"]
    const other = series(["6", "3", "7", "2"], "예산")
    for (const [kind, group] of variants) {
      const svg = rendered(chart(kind, series(values) + (kind === "doughnutChart" ? "" : other), group))
      assert.match(svg, /<svg[^>]+viewBox="0 0 /)
      assert.match(svg, />첫째<\/text>/)
      assert.match(svg, />상반기 보고<\/text>/)
      const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
      assert.equal(info.width, width)
      assert.equal(info.height, height)
      const pixel = (x: number, y: number) => data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)
      if (kind === "doughnutChart") {
        const path = parseSvg(svg).getElementsByTagName("path")[0]
        assert.match(path.getAttribute("d") ?? "", / A [^A]+ L [^A]+ A /)
        assert.deepEqual([...pixel(width / 2, height / 2)], [255, 255, 255])
      }
      assert.ok(data.some((v, i) => i % 3 === 0 && v === 40 && data[i + 1] === 93 && data[i + 2] === 168))
      images.add(data.toString("base64"))
    }
    assert.equal(images.size, variants.length)
  })

  it("값 캐시의 문자 참조와 CDATA를 숫자로 읽고 빈 지점은 원래 칸에 남긴다", () => {
    const make = (v: string) => chart("barChart", series([v, null, "-4", null]), '<c:barDir val="col"/>')
    const svg = rendered(make("&#x31;0"))
    assert.equal(svg, rendered(make("<![CDATA[10]]>")))
    assert.equal(svg, rendered(make("10")))
    const bars = [...parseSvg(svg).getElementsByTagName("rect")].filter(rect => rect.firstChild?.nodeName === "title")
    assert.deepEqual(bars.map(rect => rect.textContent), ["첫째 · 집행: 10", "셋째 · 집행: -4"])
    assert.ok(Number(bars[1].getAttribute("x")) - Number(bars[0].getAttribute("x")) > 2 * Number(bars[0].getAttribute("width")))
    assert.ok(Math.abs(Number(bars[0].getAttribute("y")) + Number(bars[0].getAttribute("height")) - Number(bars[1].getAttribute("y"))) < 0.002)
  })

  it("영역별 평균 점수 막대는 그룹이 숨긴 값도 계열에서 켜면 표시한다", () => {
    const seriesLabels = '<c:dLbls><c:dLblPos val="outEnd"/><c:showVal val="1"/></c:dLbls>'
    const values = ["65.400000000000006", "60", "66", "48"]
    const names = ["듣기", "말하기", "읽기", "쓰기"]
    const data = values.map((value, i) => series([value], names[i], ["1"]).replace("</c:ser>", `${seriesLabels}</c:ser>`)).join("")
    const group = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${data}<c:dLbls><c:showVal val="0"/></c:dLbls>${axisId(2)}</c:barChart>`
    const plot = group + axis("valAx", 2, "l", '<c:min val="30"/>')
    const svg = chartDataSvg(chartWithPlot(plot, "영역별 평균 점수"), 905, 197)
    assert.ok(svg)
    const text = [...parseSvg(svg).getElementsByTagName("text")].map(el => el.textContent)
    assert.equal(text.filter(value => value === "66").length, 2)
    assert.equal(text.filter(value => value === "48").length, 2)
    assert.ok(text.includes("65.4"))
    assert.ok(text.includes("60"))
  })

  it("막대 값 레이블은 지점의 숨김과 숫자 서식을 반영한다", () => {
    const groupLabels = '<c:dLbls><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:showVal/></c:dLbls>'
    const seriesLabels = '<c:dLbls><c:dLbl><c:idx val="0"/><c:delete val="1"/></c:dLbl>' +
      '<c:dLbl><c:idx val="3"/><c:numFmt formatCode="#,##0.00" sourceLinked="0"/></c:dLbl></c:dLbls>'
    const data = series(["0.5863", "0.7554", null, "1234.5"]).replace("</c:ser>", `${seriesLabels}</c:ser>`)
    const hidden = series(["1", "2", "3", "4"]).replace("</c:ser>", '<c:dLbls><c:showVal val="false"/></c:dLbls></c:ser>')
    const group = `<c:barChart><c:barDir val="col"/>${data}${hidden}${groupLabels}${axisId(2)}</c:barChart>`
    const plot = group + axis("valAx", 2, "l").replace("</c:valAx>", '<c:delete val="1"/></c:valAx>')
    const doc = parseSvg(rendered(chartWithPlot(plot, "", "")))
    assert.deepEqual([...doc.getElementsByTagName("text")].map(el => el.textContent), categories.concat("75.5%", "1,234.50"))
  })

  it("누적 막대의 값 레이블에는 누적합 대신 캐시에 연결된 백분율을 쓴다", () => {
    const data = (series(["0.5863"], "항목", ["A"]) + series(["0.2454"], "항목", ["A"]))
      .replaceAll("<c:formatCode>General</c:formatCode>", "<c:formatCode>0%</c:formatCode>")
    const labels = '<c:dLbls><c:numFmt formatCode="0.00" sourceLinked="1"/><c:showVal val="1"/></c:dLbls>'
    const group = `<c:barChart><c:barDir val="col"/><c:grouping val="stacked"/>${data}${labels}${axisId(2)}</c:barChart>`
    const plot = group + axis("valAx", 2, "l").replace("</c:valAx>", '<c:delete val="1"/></c:valAx>')
    const doc = parseSvg(rendered(chartWithPlot(plot, "", "")))
    assert.deepEqual([...doc.getElementsByTagName("text")].map(el => el.textContent), ["A", "59%", "25%"])
  })

  it("축 범위를 벗어난 가로 막대는 안 보이면 값을 숨기고 일부가 보이면 경계 안에 쓴다", () => {
    const data = series(["5", "15", "25"], "항목", ["A", "B", "C"])
    const group = `<c:barChart><c:barDir val="bar"/>${data}<c:dLbls><c:showVal val="1"/></c:dLbls>${axisId(2)}</c:barChart>`
    const plot = group + axis("valAx", 2, "b", '<c:min val="10"/><c:max val="20"/><c:orientation val="maxMin"/>')
    const doc = parseSvg(rendered(chartWithPlot(plot, "", "")))
    const labels = [...doc.getElementsByTagName("text")]
    assert.ok(!labels.some(el => el.textContent === "5"))
    const clipped = labels.find(el => el.textContent === "25")
    assert.ok(clipped)
    const clip = doc.getElementsByTagName("clipPath")[0].getElementsByTagName("rect")[0]
    assert.ok(attrNumber(clipped, "x") > attrNumber(clip, "x"))
    assert.ok(attrNumber(clipped, "x") < attrNumber(clip, "x") + attrNumber(clip, "width"))
  })

  it("누적 막대는 같은 항목의 양수와 음수를 각각 0에서 누적한다", () => {
    const data = series(["5", "-4"], "첫 계열") + series(["8", "-2"], "다른 계열")
    const svg = rendered(chart("barChart", data, '<c:barDir val="col"/><c:grouping val="stacked"/>'))
    const bars = [...parseSvg(svg).getElementsByTagName("rect")].filter(rect => rect.firstChild?.nodeName === "title")
    const y = (rect: Element) => Number(rect.getAttribute("y"))
    const h = (rect: Element) => Number(rect.getAttribute("height"))
    assert.equal(bars.length, 4)
    assert.ok(Math.abs(y(bars[2]) + h(bars[2]) - y(bars[0])) < 0.002)
    assert.ok(Math.abs(y(bars[1]) + h(bars[1]) - y(bars[3])) < 0.002)
  })

  it("막대·선 혼합형은 빠진 값 뒤에도 항목 자리와 보조 축을 유지한다", () => {
    const axes = (valueAxis: number) => `<c:axId val="1"/><c:axId val="${valueAxis}"/>`
    const valueAxis = (id: number, side: string, max: number) =>
      `<c:valAx><c:axId val="${id}"/><c:scaling><c:min val="0"/><c:max val="${max}"/></c:scaling><c:axPos val="${side}"/></c:valAx>`
    const bars = `<c:barChart><c:barDir val="col"/>${series(["20", "30", "40", "50"], "재정 &amp; 예산")}${axes(2)}</c:barChart>`
    const lines = `<c:lineChart>${series(["6", null, "12", "18"], "비율")}${axes(3)}</c:lineChart>`
    const area = `<c:areaChart>${series(["5", "7", "12", "15"], "비용")}${axes(2)}</c:areaChart>`
    const plot = bars + lines + area + '<c:catAx><c:axId val="1"/></c:catAx>' + valueAxis(2, "l", 100) + valueAxis(3, "r", 24)
    const doc = parseSvg(rendered(chartWithPlot(plot, "예산 현황")))
    const rects = [...doc.getElementsByTagName("rect")].filter(rect => rect.firstChild?.nodeName === "title")
    const points = [...doc.getElementsByTagName("circle")]
    const paths = [...doc.getElementsByTagName("path")].filter(p => p.getAttribute("stroke") === "#bb4c37")
    assert.deepEqual(points.map(p => p.textContent), ["첫째 · 비율: 6", "셋째 · 비율: 12", "넷째 · 비율: 18"])
    assert.deepEqual(paths.map(p => (p.getAttribute("d")?.match(/ L /g) ?? []).length), [0, 1])
    assert.equal(rects.length, 4)
    assert.match(rects[2].textContent ?? "", /셋째 · 재정 & 예산: 40/)
    const barCenter = Number(rects[2].getAttribute("x")) + Number(rects[2].getAttribute("width")) / 2
    assert.ok(Math.abs(Number(points[1].getAttribute("cx")) - barCenter) < 0.002)
    assert.ok(Number(points[1].getAttribute("cy")) < Number(rects[2].getAttribute("y")))
    assert.ok([...doc.getElementsByTagName("text")].some(e => e.getAttribute("text-anchor") === "start" && e.textContent === "24"))
    assert.ok([...doc.getElementsByTagName("text")].some(e => e.getAttribute("text-anchor") === "end" && e.textContent === "100"))
    assert.ok([...doc.getElementsByTagName("path")].some(p => p.getAttribute("fill") === "#267c69"))
  })

  it("두 항목 축을 쓰는 혼합형은 각 축의 항목명과 방향을 쓴다", () => {
    const bars = `<c:barChart>${series(["4", "6"])}<c:axId val="1"/><c:axId val="2"/></c:barChart>`
    const lines = `<c:lineChart>${series(["5", "7"], "분기", ["봄", "여름"])}<c:axId val="3"/><c:axId val="2"/></c:lineChart>`
    const axes = '<c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/></c:valAx>' +
      '<c:catAx><c:axId val="3"/><c:scaling><c:orientation val="maxMin"/></c:scaling></c:catAx>'
    const xml = chartWithPlot(bars + lines + axes, "두 항목 축")
    assert.equal(prepareChartRenderXml(xml)?.fallback, true)
    const doc = parseSvg(rendered(xml))
    const points = [...doc.getElementsByTagName("circle")]
    assert.deepEqual(points.map(p => p.textContent), ["봄 · 분기: 5", "여름 · 분기: 7"])
    assert.ok(Number(points[0].getAttribute("cx")) > Number(points[1].getAttribute("cx")))
    const names = [...doc.getElementsByTagName("text")].map(el => el.textContent)
    assert.ok(names.includes("첫째") && names.includes("봄"))
  })

  it("줄의 누락 값 양옆을 잇지 않고 제목과 항목명의 XML 문자를 보존한다", () => {
    const svg = rendered(chart("lineChart", series(["4", null, "5", "6"], "이름 &amp; 부제", [
      "1 &amp; 2", "빈 칸", "<![CDATA[항목 <값>]]>", "끝",
    ]), "", "표 제목 &lt;검토&gt; &#xFFFD;"))
    const doc = parseSvg(svg)
    assert.deepEqual([...doc.getElementsByTagName("path")].filter(path =>
      path.getAttribute("stroke") === "#285da8").map(path => (path.getAttribute("d")?.match(/ L /g) ?? []).length), [0, 1])
    const text = [...doc.getElementsByTagName("text")].map(el => el.textContent)
    assert.ok(text.includes("1 & 2"))
    assert.ok(text.includes("항목 <값>"))
    assert.ok(text.includes("이름 & 부제"))
    assert.ok(text.includes("표 제목 <검토> �"))
    assert.equal(doc.getElementsByTagName("값").length, 0)
  })

  it("분산형은 각 계열의 원래 순서와 X·Y 쌍을 유지한다", () => {
    const xy = (name: string, xs: string[], ys: (string | null)[]) =>
      `<c:ser><c:tx><c:v>${name}</c:v></c:tx>${numbers("xVal", xs)}${numbers("yVal", ys)}</c:ser>`
    const data = xy("첫 계열", ["30", "10", "20"], ["-4", null, "3"]) +
      xy("다른 계열", ["12", "30", "25"], ["1", "6", "4"])
    const svg = rendered(chart("scatterChart", data, '<c:scatterStyle val="lineMarker"/>'))
    const doc = parseSvg(svg)
    const markers = [...doc.getElementsByTagName("circle")]
    assert.deepEqual(markers.map(el => el.textContent), [
      "첫 계열: (30, -4)", "첫 계열: (20, 3)", "다른 계열: (12, 1)", "다른 계열: (30, 6)", "다른 계열: (25, 4)",
    ])
    assert.ok(Number(markers[1].getAttribute("cx")) < Number(markers[0].getAttribute("cx")))
    assert.ok(Number(markers[1].getAttribute("cy")) < Number(markers[0].getAttribute("cy")))
    assert.equal([...doc.getElementsByTagName("path")].filter(path => path.getAttribute("stroke") === "#285da8").length, 0)
  })

  it("분산형은 참조된 X·Y 축의 방향과 범위로 점 좌표를 계산한다", () => {
    const reverse = '<c:orientation val="maxMin"/>'
    const unused = axis("valAx", 13, "b", reverse + '<c:max val="900"/><c:min val="800"/>')
    const data = `<c:ser>${numbers("xVal", ["10", "20", "50", "75"])}${numbers("yVal", ["10", "30", "20", "40"])}</c:ser>`
    const group = `<c:scatterChart>${data}${axisId(12)}${axisId(11)}</c:scatterChart>`
    const make = (x = "", y = "") => chartWithPlot(group + unused + axis("valAx", 12, "l", y) + axis("valAx", 11, "b", x), "분산")
    assert.equal(prepareChartRenderXml(make())?.fallback, false)
    const xBounds = '<c:max val="50"/><c:min val="10"/>'
    assert.equal(prepareChartRenderXml(make(xBounds))?.fallback, true)
    const xml = make(reverse + xBounds, reverse + '<c:max val="40"/><c:min val="0"/>')
    assert.equal(prepareChartRenderXml(xml)?.fallback, true)
    const doc = parseSvg(rendered(xml))
    const clip = doc.getElementsByTagName("clipPath")[0].getElementsByTagName("rect")[0]
    const left = attrNumber(clip, "x"), width = attrNumber(clip, "width")
    const top = attrNumber(clip, "y"), height = attrNumber(clip, "height")
    const points = Array.from(doc.getElementsByTagName("circle"))
    const xs = points.map(point => attrNumber(point, "cx"))
    const ys = points.map(point => attrNumber(point, "cy"))
    near(xs[0], left + width)
    near(xs[1], left + 0.75 * width)
    near(xs[2], left)
    assert.ok(xs[3] < left)
    near(ys[0], top + 0.25 * height)
    near(ys[1], top + 0.75 * height)
    near(ys[2], top + 0.5 * height)
    assert.equal((points[3].parentNode as Element).getAttribute("clip-path"), "url(#plot)")
  })

  it("분산형 로그 축은 같은 배율을 같은 간격으로 두고 양수가 아닌 값을 건너뛴다", () => {
    const data = `<c:ser>${numbers("xVal", ["1", "2", "0", "4", "8", "16"])}${numbers("yVal", ["1", "3", "8", "9", "27", "0"])}</c:ser>`
    const group = `<c:scatterChart><c:scatterStyle val="lineMarker"/>${data}${axisId(1)}${axisId(2)}</c:scatterChart>`
    const x = axis("valAx", 1, "b", '<c:logBase val="2"/><c:max val="8"/><c:min val="1"/>')
    const y = axis("valAx", 2, "l", '<c:logBase val="3"/><c:max val="27"/><c:min val="0"/>')
    const xml = chartWithPlot(group + x + y, "로그 분산")
    assert.equal(prepareChartRenderXml(xml)?.fallback, true)
    const doc = parseSvg(rendered(xml))
    const points = Array.from(doc.getElementsByTagName("circle"))
    assert.deepEqual(points.map(p => p.textContent?.split(": ")[1]), ["(1, 1)", "(2, 3)", "(4, 9)", "(8, 27)"])
    const xs = points.map(p => attrNumber(p, "cx")), ys = points.map(p => attrNumber(p, "cy"))
    assert.ok(xs[1] > xs[0] && ys[1] < ys[0])
    for (let i = 2; i < 4; i++) {
      near(xs[i] - xs[i - 1], xs[1] - xs[0])
      near(ys[i] - ys[i - 1], ys[1] - ys[0])
    }
    const paths = [...doc.getElementsByTagName("path")].filter(p => p.getAttribute("stroke") === "#285da8")
    assert.equal(paths.length, 2)
    assert.ok(paths.every(p => p.getAttribute("d")?.match(/ L /g)?.length === 1))
    const labels = [...doc.getElementsByTagName("text")].filter(el => el.getAttribute("text-anchor") === "end")
    assert.deepEqual(labels.map(el => el.textContent), ["1", "3", "9", "27"])
  })

  it("항목형 로그 막대는 축의 최솟값에서 시작하고 방향과 범위를 반영한다", () => {
    const make = (values: string[]) => {
      const reverse = '<c:orientation val="maxMin"/>'
      const group = `<c:barChart><c:barDir val="col"/>${series(values)}${axisId(1)}${axisId(2)}</c:barChart>`
      const axes = axis("catAx", 1, "b", reverse) + axis("valAx", 2, "l",
        '<c:logBase val="10"/>' + reverse + '<c:max val="1000"/><c:min val="1"/>')
      return chartWithPlot(group + axes, "로그 막대")
    }
    const xml = make(["10", "100", "-10", "1000"])
    assert.equal(prepareChartRenderXml(xml)?.fallback, true)
    const doc = parseSvg(rendered(xml))
    const bars = [...doc.getElementsByTagName("rect")].filter(rect => rect.firstChild?.nodeName === "title")
    assert.deepEqual(bars.map(bar => bar.textContent), ["첫째 · 집행: 10", "둘째 · 집행: 100", "넷째 · 집행: 1000"])
    assert.ok(attrNumber(bars[0], "x") > attrNumber(bars[2], "x"))
    const height = attrNumber(bars[0], "height")
    assert.ok(height > 0)
    near(attrNumber(bars[1], "height"), 2 * height)
    near(attrNumber(bars[2], "height"), 3 * height)
    for (const bar of bars) near(attrNumber(bar, "y"), attrNumber(bars[0], "y"))
    assert.equal(chartDataSvg(make(["0", "-10"]), 480, 270), undefined)
  })

  it("값 축의 백분율 형식은 축 눈금의 소수 자릿수에 반영한다", () => {
    const group = `<c:barChart>${series(["0.1", "0.2", "0.4", "0.3"])}${axisId(1)}${axisId(2)}</c:barChart>`
    const val = axis("valAx", 2, "l", '<c:max val="0.4"/><c:min val="0"/>', '<c:numFmt formatCode="0.0%" sourceLinked="0"/>')
    const doc = parseSvg(rendered(chartWithPlot(group + axis("catAx", 1, "b") + val, "비율")))
    const labels = [...doc.getElementsByTagName("text")].filter(el => el.getAttribute("text-anchor") === "end")
    assert.deepEqual(labels.map(el => el.textContent), ["0.0%", "10.0%", "20.0%", "30.0%", "40.0%"])
  })

  it("분산형은 X 캐시가 생략된 계열에만 Y값의 자리 번호를 쓴다", () => {
    const implicit = `<c:ser><c:tx><c:v>R&amp;D</c:v></c:tx>${numbers("yVal", ["5", null, "9"])}</c:ser>`
    const explicit = `<c:ser><c:tx><c:v>S</c:v></c:tx>${numbers("xVal", ["10", null, "30"])}${numbers("yVal", ["5", "7", "9"])}</c:ser>`
    const empty = `<c:ser>${numbers("xVal", [])}${numbers("yVal", ["5", "7", "9"])}</c:ser>`
    const xml = chart("scatterChart", implicit + explicit + empty)
    assert.equal(prepareChartRenderXml(xml)?.fallback, true)
    const doc = parseSvg(rendered(xml))
    assert.deepEqual([...doc.getElementsByTagName("circle")].map(p => p.textContent), [
      "R&D: (1, 5)", "R&D: (3, 9)", "S: (10, 5)", "S: (30, 9)",
    ])
  })

  it("분산형 그림은 다른 계열의 X값만큼 빈 칸을 만들지 않는다", () => {
    const samples = Array.from({ length: 120 }, (_, k) => String(k + 1))
    const data = Array.from({ length: 16 }, (_, j) => {
      const xs = samples.map((_, k) => String(j * samples.length + k))
      return `<c:ser>${numbers("xVal", xs)}${numbers("yVal", samples)}</c:ser>`
    }).join("")
    const svg = rendered(chart("scatterChart", data, '<c:scatterStyle val="marker"/>', "분산", ""))
    assert.equal(svg.match(/<circle /g)?.length, 16 * samples.length)
  })

  it("가로 막대와 선은 뒤집힌 항목 축에서 같은 칸에 놓인다", () => {
    const data = series(["1", "4"], "계열", ["A", "B"])
    const ids = axisId(1) + axisId(2)
    const bars = `<c:barChart><c:barDir val="bar"/>${data}${ids}</c:barChart>`
    const lines = `<c:lineChart>${data}${ids}</c:lineChart>`
    const axes = axis("catAx", 1, "l", '<c:orientation val="maxMin"/>') + axis("valAx", 2, "b")
    const xml = chartWithPlot(bars + lines + axes, "비교")
    const padded = xml.replace('<c:catAx><c:axId val="1"/>', '<c:catAx><c:axId val="001"/>')
    assert.equal(prepareChartRenderXml(padded)?.fallback, true)
    assert.equal(rendered(xml), rendered(padded))
    const doc = parseSvg(rendered(xml))
    const rects = [...doc.getElementsByTagName("rect")].filter(rect => rect.firstChild?.nodeName === "title")
    const points = [...doc.getElementsByTagName("circle")]
    assert.equal(points.length, 2)
    assert.equal(rects.length, 2)
    for (const [i, point] of points.entries()) {
      near(attrNumber(point, "cx"), attrNumber(rects[i], "x") + attrNumber(rects[i], "width"))
      near(attrNumber(point, "cy"), attrNumber(rects[i], "y") + attrNumber(rects[i], "height") / 2)
    }
  })

  it("가로 막대와 선의 항목 축 방향이 다르면 두 쪽에 각 축의 이름을 표시한다", () => {
    const data = series(["1", "4"], "계열", ["A", "B"])
    const bars = `<c:barChart><c:barDir val="bar"/>${data}${axisId(1)}${axisId(2)}</c:barChart>`
    const lines = `<c:lineChart>${data}${axisId(3)}${axisId(4)}</c:lineChart>`
    const primary = axis("catAx", 1, "l", '<c:orientation val="maxMin"/>') + axis("valAx", 2, "b")
    const secondary = axis("catAx", 3, "r") + axis("valAx", 4, "t")
    const doc = parseSvg(rendered(chartWithPlot(bars + lines + primary + secondary, "비교")))
    const labels = [...doc.getElementsByTagName("text")].filter(el => el.textContent === "A")
    const rect = [...doc.getElementsByTagName("rect")].find(r => r.firstChild?.nodeName === "title")!
    const point = doc.getElementsByTagName("circle")[0]
    assert.equal(labels.length, 2)
    assert.ok(attrNumber(labels[0], "x") < attrNumber(labels[1], "x"))
    assert.ok(attrNumber(labels[0], "y") < attrNumber(labels[1], "y"))
    near(attrNumber(labels[0], "y") - 4, attrNumber(rect, "y") + attrNumber(rect, "height") / 2)
    near(attrNumber(labels[1], "y") - 4, attrNumber(point, "cy"))
  })

  it("원형 차트 색상 설정의 문자열과 숫자 표기를 동일하게 처리한다", () => {
    const pie = (flag: string) => chart("pieChart", series(["2", "5", "3"]), `<c:varyColors val="${flag}"/>`)
    assert.equal(rendered(pie("false")), rendered(pie("0")))
    assert.equal(rendered(pie("true")), rendered(pie("1")))
    assert.notEqual(rendered(pie("true")), rendered(pie("false")))
    const legend = [...parseSvg(rendered(pie("false"))).getElementsByTagName("text")].map(t => t.textContent)
    for (const name of categories.slice(0, 3)) assert.ok(legend.includes(name))
  })

  it("뒤집힌 분산형 차트의 숨긴 축을 다시 표시하지 않는다", () => {
    const group = `<c:scatterChart><c:ser>${numbers("xVal", ["1", "2"])}${numbers("yVal", ["3", "5"])}</c:ser></c:scatterChart>`
    const x = axis("valAx", 1, "b", '<c:orientation val="maxMin"/>', '<c:delete val="true"/>')
    const y = axis("valAx", 2, "l", "", '<c:delete val="1"/>')
    const doc = parseSvg(rendered(chartWithPlot(group + x + y, "", "")))
    assert.equal(doc.getElementsByTagName("text").length, 0)
    assert.equal(doc.getElementsByTagName("circle").length, 2)
  })

  it("빈 캐시·미지원 종류·잘못된 크기로 그림을 꾸며내지 않는다", () => {
    assert.equal(chartDataSvg(chart("barChart", series([null, null])), 480, 270), undefined)
    assert.equal(chartDataSvg(chart("pieChart", series(["0", "0"])), 480, 270), undefined)
    assert.equal(chartDataSvg(chart("surfaceChart", series(["1", "2"])), 480, 270), undefined)
    assert.equal(chartDataSvg(chart("radarChart", series(["1", "2"])), 0, 270), undefined)
  })
})

it("막대 값 레이블의 구간별 서식과 사용자가 입력한 문구를 지킨다", () => {
  const settings = '<c:dLbls><c:dLbl><c:idx val="0"/><c:tx><c:rich><a:p><a:r><a:t>A &amp; B</a:t></a:r></a:p></c:rich></c:tx></c:dLbl>' +
    '<c:numFmt formatCode="0.0%;(0.0%);-" sourceLinked="0"/><c:showVal val="1"/></c:dLbls>'
  const data = series(["0.52345", "0.68123", "-0.25", "0"])
  const labels = (format: string) => {
    const group = `<c:barChart><c:barDir val="col"/>${data}${format}${axisId(2)}</c:barChart>`
    const plot = group + axis("valAx", 2, "l").replace("</c:valAx>", '<c:delete val="1"/></c:valAx>')
    const doc = parseSvg(rendered(chartWithPlot(plot, "", "")))
    return [...doc.getElementsByTagName("text")].map(el => el.textContent).slice(categories.length)
  }
  assert.deepEqual(labels(settings), ["A & B", "68.1%", "(25.0%)", "-"])
  assert.deepEqual(labels(settings.replace("0.0%;(0.0%);-", ";;;")), ["A & B"])
})

it("막대마다 반복되는 조판 테마 색상을 계열과 범례에 함께 쓴다", () => {
  const data = series(["2", "3"], "A", ["1", "2"]) + series(["4", "5"], "B", ["1", "2"])
  const xml = chart("barChart", data.replaceAll("<c:val>", '<c:spPr><a:solidFill><a:schemeClr val="accent5"/></a:solidFill></c:spPr><c:val>'))
  const svg = parseSvg('<svg><rect/><rect/><rect fill="#289b6e"/><rect fill="#000000"/><rect fill="#289b6e"/><rect fill="#000000"/></svg>')
  const image = chartDataSvg(xml, 800, 400, svg.documentElement!)
  assert.equal(image?.match(/fill="#289b6e"/g)?.length, 3)
})

it("공간이 충분한 누적 막대는 모든 연령 구간을 표시한다", () => {
  const names = ["20-29", "30-39", "40-49", "50-59", "60-69", "Total"]
  const data = series(["1", "2", "3", "4", "5", "6"], "집행", names)
  const xml = chart("barChart", data, '<c:barDir val="col"/><c:grouping val="stacked"/>')
  const svg = chartDataSvg(xml, 960, 641)
  assert.ok(svg)
  const labels = [...parseSvg(svg).getElementsByTagName("text")].map(el => el.textContent)
  assert.deepEqual(labels.filter(name => name && names.includes(name)), names)
})
