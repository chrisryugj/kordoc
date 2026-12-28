/**
 * 채우기 두 경로 동등성 — fillFormFields(IR)와 fillHwpx(원본 보존)가
 * 같은 입력에서 같은 filled/unmatched를 내는지 검증 (v3.7 P2 정합).
 * 병합 라벨셀 값 유실(silent)과 중첩표 라벨 미재귀 교정을 명세로 고정한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, parseHwpx, fillForm, fillFormFields, fillHwpx, fillWithUniqueGuard, blocksToMarkdown } from "../src/index.js"

// 라벨이 colspan=2로 병합된 신청서형 표 — 값 열이 전부 비면 파서가 후행 열을
// 트리밍해 값 셀 자체가 사라지므로, 교체 대상 플레이스홀더 텍스트를 둔다
const MERGED_LABEL_MD = [
  "<table>",
  '<tr><th colspan="2">성 명</th><th>미기재</th></tr>',
  '<tr><td colspan="2">전화번호</td><td>미기재</td></tr>',
  "</table>",
].join("\n")

// 셀 안 중첩표에 라벨-값 쌍이 있는 서식 (바깥 라벨은 값 키와 접두 충돌 없는 이름)
const NESTED_LABEL_MD = [
  "<table>",
  "<tr><th>구분</th><th>상세</th></tr>",
  "<tr><td>세부내용</td><td><table>",
  "<tr><td>담당자</td><td>미정</td></tr>",
  "<tr><td>연락처</td><td>미정</td></tr>",
  "</table></td></tr>",
  "</table>",
].join("\n")

async function makeHwpx(md: string): Promise<ArrayBuffer> {
  const buf = await markdownToHwpx(md)
  return buf instanceof ArrayBuffer ? buf : (buf as Uint8Array).buffer as ArrayBuffer
}

/** 두 경로 실행 → {label, value} 시퀀스와 unmatched 비교용 요약 */
async function runBoth(md: string, values: Record<string, string>) {
  const buffer = await makeHwpx(md)

  const parsed = await parseHwpx(buffer)
  assert.ok(parsed.success)
  const ir = fillFormFields(parsed.blocks, values)
  const irMarkdown = blocksToMarkdown(ir.blocks)

  const hx = await fillHwpx(buffer, values)
  const hxParsed = await parseHwpx(hx.buffer)
  assert.ok(hxParsed.success)

  const pairs = (f: { label: string; value: string }[]) => f.map(x => `${x.label}=${x.value}`)
  return {
    ir, irMarkdown,
    hx, hxMarkdown: hxParsed.markdown,
    irPairs: pairs(ir.filled), hxPairs: pairs(hx.filled),
  }
}

describe("채우기 경로 동등성: 병합 라벨셀", () => {
  it("colspan 라벨의 값이 두 경로 모두 실제 다음 셀에 쓰인다", async () => {
    const r = await runBoth(MERGED_LABEL_MD, { "성명": "홍길동", "전화번호": "010-1234-5678" })

    assert.deepEqual(r.irPairs, r.hxPairs, "filled 동일")
    assert.deepEqual(r.ir.unmatched, r.hx.unmatched, "unmatched 동일")
    assert.deepEqual(r.ir.unmatched, [], "전부 매칭")

    // 핵심: 렌더에서 값이 보여야 함 (병합 플레이스홀더에 쓰면 사라짐)
    assert.ok(r.irMarkdown.includes("홍길동"), `IR 렌더에 값 존재: ${r.irMarkdown}`)
    assert.ok(r.irMarkdown.includes("010-1234-5678"), "IR 렌더에 전화번호 존재")
    assert.ok(r.hxMarkdown.includes("홍길동") && r.hxMarkdown.includes("010-1234-5678"), "hwpx 렌더에 값 존재")
  })
})

describe("채우기 경로 동등성: 중첩표 라벨", () => {
  it("중첩표 안 라벨-값 쌍을 두 경로 모두 채운다", async () => {
    const r = await runBoth(NESTED_LABEL_MD, { "담당자": "김주무", "연락처": "02-120" })

    assert.deepEqual(r.irPairs, r.hxPairs, `filled 동일 (ir=${r.irPairs} hx=${r.hxPairs})`)
    assert.deepEqual(r.ir.unmatched, r.hx.unmatched, "unmatched 동일")
    assert.deepEqual(r.ir.unmatched, [], "전부 매칭")

    assert.ok(r.irMarkdown.includes("김주무") && r.irMarkdown.includes("02-120"), `IR 중첩표 채움: ${r.irMarkdown}`)
    assert.ok(r.hxMarkdown.includes("김주무") && r.hxMarkdown.includes("02-120"), "hwpx 중첩표 채움")
  })
})

describe("IR filler: 병합 플레이스홀더 유실 차단", () => {
  it("전략2 데이터 칸이 세로 병합에 덮이면 값을 소진하지 않는다", async () => {
    // 부서 열의 두 번째 데이터 칸이 rowspan에 덮임 — 배열 값이 유실되면 안 됨
    const md = [
      "<table>",
      "<tr><th>성명</th><th>부서</th></tr>",
      '<tr><td></td><td rowspan="2"></td></tr>',
      "<tr><td></td></tr>",
      "</table>",
    ].join("\n")
    const buffer = await makeHwpx(md)
    const parsed = await parseHwpx(buffer)
    assert.ok(parsed.success)

    const r = fillFormFields(parsed.blocks, { "성명": ["갑", "을"], "부서": ["기획", "감사"] })
    const rendered = blocksToMarkdown(r.blocks)
    assert.ok(rendered.includes("갑") && rendered.includes("을"), `성명 배열 채움: ${rendered}`)
    assert.ok(rendered.includes("기획"), "부서 첫 값은 병합 셀(앵커)에 채움")
    // 병합에 덮인 칸으로 값이 사라지지 않아야 함 — "감사"는 미소진(렌더에 없어도 유실 아님)
    const filledValues = r.filled.map(f => f.value)
    assert.ok(!filledValues.includes("감사") || rendered.includes("감사"),
      `filled로 보고된 값은 렌더에 존재해야 함: ${JSON.stringify(r.filled)} / ${rendered}`)
  })

  it("filled로 보고된 값은 항상 렌더 결과에 나타난다 (silent 유실 금지)", async () => {
    const r = await runBoth(MERGED_LABEL_MD, { "성명": "검증자" })
    for (const f of r.ir.filled) {
      assert.ok(r.irMarkdown.includes(f.value), `filled 값 "${f.value}"이 렌더에 존재`)
    }
  })
})

describe("채우기 경로 동등성: 끝 괄호 설명 라벨 (labelBase)", () => {
  async function runFormBoth(md: string, values: Record<string, string>) {
    const buffer = await makeHwpx(md)
    const parsed = await parse(buffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
    assert.ok(parsed.success)
    const ir = fillFormFields(parsed.blocks, values)
    const hx = await fillHwpx(buffer, values)
    const pairs = (f: { label: string; value: string }[]) => f.map(x => `${x.label}=${x.value}`)
    return { ir, hx, buffer, irPairs: pairs(ir.filled), hxPairs: pairs(hx.filled) }
  }

  it("전략 1(인접 라벨-값): 긴 괄호 설명 라벨 매칭과 기존 값 재채우기에서 두 경로가 일치한다", async () => {
    const md = [
      "<table>",
      "<tr><td>성명(법인명 또는 사업자명)</td><td></td></tr>",
      "<tr><td>주소(연락처)</td><td></td></tr>",
      "<tr><td>생년월일(법인등록번호)</td><td></td></tr>",
      "<tr><td>대표자(성명)</td><td>홍길동</td></tr>",
      "</table>",
    ].join("\n")
    const values = {
      성명: "주식회사 가온",
      주소: "서울특별시 종로구 세종대로 1",
      생년월일: "110111-1234567",
      대표자: "김하늘",
    }

    const r = await runFormBoth(md, values)
    assert.deepEqual(r.irPairs, r.hxPairs)
    assert.deepEqual(r.ir.unmatched, [])
    assert.deepEqual(r.hx.unmatched, [])
    assert.equal(r.ir.warnings, undefined)
    assert.equal(r.hx.warnings, undefined)

    // 공개 fillForm 경로(markdown·hwpx 출력 vs hwpx-preserve) 동등성 확인
    const mdOut = await fillForm(r.buffer, values, "markdown")
    const hwpxOut = await fillForm(r.buffer, values, "hwpx")
    const pxOut = await fillForm(r.buffer, values, "hwpx-preserve")
    assert.deepEqual(mdOut.fill.unmatched, [])
    assert.deepEqual(hwpxOut.fill.unmatched, [])
    assert.deepEqual(pxOut.fill.unmatched, [])
    assert.equal(mdOut.fill.warnings, undefined)
    assert.equal(hwpxOut.fill.warnings, undefined)
    assert.ok(typeof mdOut.output === "string" && mdOut.output.includes("김하늘") && !mdOut.output.includes("홍길동"))
    const hwpxReparsed = await parseHwpx(hwpxOut.output as ArrayBuffer)
    assert.ok(hwpxReparsed.success && hwpxReparsed.markdown.includes("주식회사 가온") && hwpxReparsed.markdown.includes("김하늘"))
  })

  it("줄바꿈이 포함된 괄호 설명 라벨 셀에서도 두 경로가 일치한다", async () => {
    const md = [
      "<table>",
      "<tr><td>사업자<br>등록번호(법인등록번호)</td><td></td></tr>",
      "<tr><td>신청인<br>성명(한글)</td><td>박지훈</td></tr>",
      "</table>",
    ].join("\n")
    const values = { 사업자등록번호: "123-45-67890", 신청인성명: "이서연" }
    const r = await runFormBoth(md, values)
    assert.deepEqual(r.ir.unmatched, [])
    assert.deepEqual(r.hx.unmatched, [])
    assert.equal(r.ir.warnings, undefined)
    assert.equal(r.hx.warnings, undefined)
    assert.deepEqual(r.ir.filled.map(f => f.value), r.hx.filled.map(f => f.value))
    assert.deepEqual(r.ir.filled.map(f => f.value), ["123-45-67890", "이서연"])
  })

  it("전략 2(첫 행 열 머리): 괄호 설명 열 머리 매칭·재채우기와 정확 일치 열 우선이 일치한다", async () => {
    const md = [
      "<table>",
      "<tr><th>성명(한글)</th><th>상호(법인명)</th><th>업종(종목)</th></tr>",
      "<tr><td></td><td>기존상호</td><td>기존업종</td></tr>",
      "</table>",
    ].join("\n")
    const r = await runFormBoth(md, { 성명: "이서연", 상호: "나래상사", 업종: "소프트웨어" })
    assert.deepEqual(r.irPairs, r.hxPairs)
    assert.deepEqual(r.ir.unmatched, [])
    assert.equal(r.ir.warnings, undefined)
    assert.equal(r.hx.warnings, undefined)

    // 같은 머리 행에 정확 일치 열("성명")이 있으면 괄호 설명 열("성명(법인명)")보다 우선한다
    const exactPrecedenceMd = [
      "<table>",
      "<tr><th>성명</th><th>성명(법인명)</th></tr>",
      "<tr><td></td><td></td></tr>",
      "</table>",
    ].join("\n")
    const exact = await runFormBoth(exactPrecedenceMd, { 성명: "박지훈" })
    assert.deepEqual(exact.irPairs, exact.hxPairs)
    assert.deepEqual(exact.irPairs, ["성명=박지훈"])
  })

  it("전략 2b(표 가운데 열 머리): 괄호 설명 열 머리 매칭과 재채우기에서 두 경로가 일치한다", async () => {
    const md = [
      "<table>",
      "<tr><td>접수번호</td><td>2026-001</td><td>비고</td></tr>",
      "<tr><td>성명(한글)</td><td>생년월일(법인등록번호)</td><td>대표자(성명)</td></tr>",
      "<tr><td></td><td></td><td>기존대표</td></tr>",
      "</table>",
    ].join("\n")
    const r = await runFormBoth(md, { 성명: "최민수", 생년월일: "1990-05-01", 대표자: "김가온" })
    assert.deepEqual(r.irPairs, r.hxPairs)
    assert.deepEqual(r.ir.unmatched, [])
    assert.equal(r.ir.warnings, undefined)
    assert.equal(r.hx.warnings, undefined)
  })

  it("1열 표: 괄호 설명 이름표 아래 빈 행 매칭과 뒤 비어 있지 않은 행에서 두 경로가 일치한다", async () => {
    const md = [
      "<table>",
      "<tr><td>사유(변경내용)</td></tr>",
      "<tr><td></td></tr>",
      "</table>",
    ].join("\n")
    const r = await runFormBoth(md, { 사유: "사업장 소재지 변경" })
    assert.deepEqual(r.irPairs, r.hxPairs)
    assert.deepEqual(r.ir.unmatched, [])
    assert.equal(r.ir.warnings, undefined)

    // 1열 표 배열 값 소진 중 뒤 행에 기존 글이 있어도 labelBase 일치에 fuzzy 경고를 내지 않는다
    const trailingMd = [
      "<table>",
      "<tr><td>사유(변경내용)</td></tr>",
      "<tr><td></td></tr>",
      "<tr><td>기존 안내문</td></tr>",
      "</table>",
    ].join("\n")
    const buf = await makeHwpx(trailingMd)
    const parsed = await parse(buf, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
    assert.ok(parsed.success)
    const irArr = fillFormFields(parsed.blocks, { 사유: ["첫째 사유", "둘째 사유"] })
    assert.deepEqual(irArr.filled.map(f => f.value), ["첫째 사유"])
    assert.ok(!irArr.warnings?.some(w => w.includes("이름이 앞부분만 같은 칸")), JSON.stringify(irArr.warnings))
  })

  it("fillWithUniqueGuard: 정확 일치 칸과 괄호 설명 칸이 함께 있으면 정확 일치 칸만 채운다 (두 경로)", async () => {
    const md = [
      "<table>",
      "<tr><td>성명</td><td></td></tr>",
      "<tr><td>성명(법인명)</td><td></td></tr>",
      "</table>",
    ].join("\n")
    const buffer = await makeHwpx(md)
    const parsed = await parse(buffer, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
    assert.ok(parsed.success)
    const ir = await fillWithUniqueGuard({ 성명: "홍길동" }, (v, b) => fillFormFields(parsed.blocks, v, b))
    const hx = await fillWithUniqueGuard({ 성명: "홍길동" }, (v, b) => fillHwpx(buffer, v, b))
    assert.deepEqual(ir.rejected, [])
    assert.deepEqual(hx.rejected, [])
    assert.deepEqual(ir.filled.map(f => `${f.label}=${f.value}`), ["성명=홍길동"])
    assert.deepEqual(hx.filled.map(f => `${f.label}=${f.value}`), ["성명=홍길동"])
  })

  it("괄호 설명이 아닌 일반 접두사 매칭은 기존 글 보호(fuzzy 경고)를 유지한다", async () => {
    const md = [
      "<table>",
      "<tr><td>신고인</td><td>주소 (전화번호·휴대전화 번호)</td></tr>",
      "</table>",
    ].join("\n")
    const r = await runFormBoth(md, { 신고: "2026-12-28" })
    assert.deepEqual(r.irPairs, r.hxPairs)
    assert.deepEqual(r.ir.unmatched, ["신고"])
    assert.deepEqual(r.hx.unmatched, ["신고"])
    assert.ok(r.ir.warnings?.some(w => w.includes("이름이 앞부분만 같은 칸")))
    assert.ok(r.hx.warnings?.some(w => w.includes("이름이 앞부분만 같은 칸")))
  })
})
