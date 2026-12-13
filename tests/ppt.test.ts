/**
 * PowerPoint 97-2003 (.ppt) 파서 시험:슬라이드 구조·글·발표자 노트.
 *
 * 픽스처는 [MS-PPT]·[MS-ODRAW] 레코드 꼴로 이 파일에서 직접 짠다(OLE2 는 cfb 패키지로 감싼다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import CFB from "cfb"
import { parse } from "../src/index.js"

// ─── 레코드 짜기 ─────────────────────────────────────

const u32 = (...vs: number[]) => { const b = Buffer.alloc(4 * vs.length); vs.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b }

/** 레코드 머리(ver 4비트 + instance 12비트, type, len) + 데이터 */
function rec(type: number, data: Buffer, ver = 0, instance = 0): Buffer {
  const h = Buffer.alloc(8)
  h.writeUInt16LE((instance << 4) | ver, 0)
  h.writeUInt16LE(type, 2)
  h.writeUInt32LE(data.length, 4)
  return Buffer.concat([h, data])
}
const box = (type: number, kids: Buffer[], instance = 0) => rec(type, Buffer.concat(kids), 0xf, instance)

const textHeader = (textType: number) => rec(0x0f9f, u32(textType))
const chars = (s: string) => rec(0x0fa0, Buffer.from(s, "utf16le"))
const bytes = (s: string) => rec(0x0fa8, Buffer.from(s, "latin1"))
const outlineRef = (i: number) => rec(0x0f9e, u32(i))
/** 꼬리표 그릇: ProgTags → ProgBinaryTag(이름 "___PPT9" + BinaryTagDataBlob 안에 레코드들) */
const pp9Tags = (records: Buffer[]) => box(0x1388, [box(0x138a, [rec(0x0fba, Buffer.from("___PPT9", "utf16le")), rec(0x138b, Buffer.concat(records))])])

interface Shape {
  /** PlaceholderAtom.placementId */
  ph?: number
  /** 글상자 안 글: [textType, 글]:글 atom 은 bytes 가 true 면 TextBytesAtom */
  text?: [number, string]
  bytes?: boolean
  /** 슬라이드 목록 글 번호(OutlineTextRefAtom) */
  ref?: number
  deleted?: boolean
  /** 글상자 글 뒤 StyleTextPropAtom */
  style?: Buffer
  /** 도형 꼬리표 "___PPT9" 에 담을 StyleTextProp9Atom */
  prop9?: Buffer
}

function shape(s: Shape): Buffer {
  const kids = [rec(0xf00a, u32(1024, s.deleted ? 0x8 : 0), 2, 1)]
  const clientData: Buffer[] = []
  if (s.ph !== undefined) {
    const ph = Buffer.alloc(8); ph.writeInt32LE(0, 0); ph[4] = s.ph
    clientData.push(rec(0x0bc3, ph))
  }
  if (s.prop9) clientData.push(pp9Tags([s.prop9]))
  if (clientData.length) kids.push(box(0xf011, clientData))
  if (s.ref !== undefined) kids.push(box(0xf00d, [outlineRef(s.ref)]))
  else if (s.text) kids.push(box(0xf00d, [textHeader(s.text[0]), s.bytes ? bytes(s.text[1]) : chars(s.text[1]), ...(s.style ? [s.style] : [])]))
  return box(0xf004, kids)
}
/** 그룹:첫 도형은 그룹 자신 */
const group = (items: Buffer[]) => box(0xf003, [box(0xf004, [rec(0xf009, Buffer.alloc(16), 1), rec(0xf00a, u32(1, 0x5), 2)]), ...items])
const drawing = (items: Buffer[]) => box(0x040c, [box(0xf002, [group(items)])])

interface Slide {
  shapes: Buffer[]
  /** 슬라이드 목록 글 [textType, 글, StyleTextPropAtom]:도형의 ref 가 가리킨다 */
  outline?: [number, string, Buffer?][]
  notes?: string
  hidden?: boolean
}

interface Built { doc: Buffer; user: Buffer }

/**
 * 문서 스트림 짜기: [문서][슬라이드…][노트…][persist 표][편집]. persist 1 = 문서, 2.. = 슬라이드, 그 뒤 노트.
 * extraEdit 이 있으면 그 뒤에 새 편집(덮어쓴 슬라이드 + persist 표 + 편집)을 더 붙인다(빠른 저장)
 */
interface StreamOpts {
  extraEdit?: { slide: number; shapes: Buffer[] }
  badLastEdit?: boolean
  /** 주 마스터의 TextMasterStyleAtom 들:슬라이드가 마스터 목록으로 가리키는 MainMasterContainer 에 담는다 */
  master?: Buffer[]
  /** 슬라이드가 제목 마스터를 가리키고, 제목 마스터가 주 마스터를 가리킨다 */
  titleMaster?: boolean
  /** 문서 기본 TextMasterStyleAtom 들(DocumentTextInfoContainer) */
  docStyles?: Buffer[]
  /** 문서 꼬리표의 OutlineTextProps9Container 항목: 슬라이드 번호(0부터)·그 슬라이드의 글 번호·StyleTextProp9Atom */
  outline9?: { slide: number; index: number; prop9: Buffer }[]
}

function buildStream(slides: Slide[], opts: StreamOpts = {}): Built {
  const slideIds = slides.map((_, i) => 256 + i)
  const notesSlides = slides.map((s, i) => (s.notes ? i : -1)).filter(i => i >= 0)
  const slidePersist = (i: number) => 2 + i
  const notesPersist = (k: number) => 2 + slides.length + k
  const slideList = box(0x0ff0, slides.flatMap((s, i) => [
    rec(0x03f3, u32(slidePersist(i), 0, s.outline?.length ?? 0, slideIds[i], 0)),
    ...(s.outline ?? []).flatMap(([t, txt, style]) => [textHeader(t), chars(txt), ...(style ? [style] : [])]),
  ]), 0)
  const MAIN_ID = 0x80000000, TITLE_ID = 0x80000001
  const mainPersist = 2 + slides.length + notesSlides.length, titlePersist = mainPersist + 1
  const masterList = opts.master ? [box(0x0ff0, [
    rec(0x03f3, u32(mainPersist, 0, 0, MAIN_ID, 0)),
    ...(opts.titleMaster ? [rec(0x03f3, u32(titlePersist, 0, 0, TITLE_ID, 0))] : []),
  ], 1)] : []
  const slideAtom = (masterId: number, notesId = 0) => rec(0x03ef, Buffer.concat([u32(0), Buffer.alloc(8), u32(masterId, notesId), Buffer.alloc(4)]), 2)
  const notesList = box(0x0ff0, notesSlides.map((_, k) => rec(0x03f3, u32(notesPersist(k), 0, 0, 512 + k, 0))), 2)
  const docAtom = rec(0x03e9, Buffer.alloc(40), 1)
  const environment = opts.docStyles ? [box(0x03f2, opts.docStyles)] : []
  const docInfo = opts.outline9 ? [box(0x07d0, [pp9Tags([box(0x0fae, opts.outline9.flatMap(o => [rec(0x0faf, u32(slideIds[o.slide], 1), 0, o.index), o.prop9]))])])] : []
  const document = box(0x03e8, [docAtom, ...environment, ...docInfo, ...masterList, slideList, ...(notesSlides.length ? [notesList] : [])])
  const slideRec = (s: Slide, i: number) => {
    const atom = slideAtom(opts.titleMaster ? TITLE_ID : MAIN_ID, s.notes ? 512 + notesSlides.indexOf(i) : 0)
    const showInfo = Buffer.alloc(16); if (s.hidden) showInfo.writeUInt16LE(0x4, 10)
    return box(0x03ee, [atom, ...(s.hidden ? [rec(0x03f9, showInfo)] : []), drawing(s.shapes)])
  }
  const notesRec = (i: number) => box(0x03f0, [
    rec(0x03f1, u32(slideIds[i], 0), 1),
    drawing([shape({ ph: 0x0b }), shape({ ph: 0x0c, text: [2, slides[i].notes!] })]),
  ])

  const parts: Buffer[] = []
  const offsets = new Map<number, number>()
  let at = 0
  const put = (id: number | null, b: Buffer) => { if (id !== null) offsets.set(id, at); parts.push(b); at += b.length }
  put(1, document)
  slides.forEach((s, i) => put(slidePersist(i), slideRec(s, i)))
  notesSlides.forEach((i, k) => put(notesPersist(k), notesRec(i)))
  if (opts.master) put(mainPersist, box(0x03f8, [slideAtom(0), ...opts.master]))
  if (opts.master && opts.titleMaster) put(titlePersist, box(0x03ee, [slideAtom(MAIN_ID)]))
  const dir = (ids: number[]) => rec(0x1772, Buffer.concat(ids.map(id => u32(id | (1 << 20), offsets.get(id)!))))
  const edit = (lastEdit: number, dirAt: number) => rec(0x0ff5, Buffer.concat([u32(0), Buffer.from([0, 0, 0, 3]), u32(lastEdit, dirAt, 1, 100), Buffer.alloc(4)]))
  const dirAt = at
  put(null, dir([...offsets.keys()]))
  let editAt = at
  put(null, edit(opts.badLastEdit ? at : 0, dirAt))
  if (opts.extraEdit) {
    // 빠른 저장: 같은 persist 번호의 새 슬라이드 레코드가 뒤에 붙고, 새 persist 표가 그것만 다시 가리킨다
    const id = slidePersist(opts.extraEdit.slide)
    put(id, slideRec({ shapes: opts.extraEdit.shapes }, opts.extraEdit.slide))
    const dir2 = at
    put(null, dir([id]))
    const prev = editAt
    editAt = at
    put(null, edit(prev, dir2))
  }
  const name = Buffer.from("kordoc", "latin1")
  const user = rec(0x0ff6, Buffer.concat([u32(0x14, 0xe391c05f, editAt), Buffer.from([name.length, 0, 0xf4, 0x03, 3, 0, 0, 0]), name, u32(8)]))
  return { doc: Buffer.concat(parts), user }
}

function pptFile(b: Built, opts: { noUser?: boolean; user?: Buffer } = {}): ArrayBuffer {
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "/PowerPoint Document", b.doc)
  if (!opts.noUser) CFB.utils.cfb_add(cfb, "/Current User", opts.user ?? b.user)
  const out = Buffer.from(CFB.write(cfb, { type: "buffer" }) as Uint8Array)
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)
}

// TextTypeEnum · PlaceholderEnum
const TITLE = 0, BODY = 1, OTHER = 4, CENTER_BODY = 5, CENTER_TITLE = 6
const PT_TITLE = 0x0d, PT_BODY = 0x0e, PT_CENTER_TITLE = 0x0f, PT_SUBTITLE = 0x10, PT_DATE = 0x07, PT_SLIDE_NUMBER = 0x08, PT_FOOTER = 0x09

const basic = (): Slide[] => [
  {
    outline: [[CENTER_TITLE, "분기 보고"], [CENTER_BODY, "기획팀\r2026년 12월"]],
    shapes: [shape({ ph: PT_CENTER_TITLE, ref: 0 }), shape({ ph: PT_SUBTITLE, ref: 1 })],
  },
  {
    outline: [[TITLE, "주요 일정"], [BODY, "착수 회의\r중간 점검\r\r최종 보고"]],
    shapes: [
      shape({ ph: PT_TITLE, ref: 0 }),
      shape({ ph: PT_BODY, ref: 1 }),
      shape({ text: [OTHER, "예산 $5 ~ $10 <sub>"] }),
      shape({ ph: PT_FOOTER, text: [OTHER, "바닥글"] }),
      shape({ ph: PT_SLIDE_NUMBER, text: [OTHER, "*"] }),
      shape({ ph: PT_DATE, text: [OTHER, "2026-12-11"] }),
    ],
    notes: "먼저 일정을 말한다\r질문은 끝에 받는다",
  },
]

async function md(slides: Slide[], parseOpts?: Parameters<typeof parse>[1], streamOpts?: StreamOpts) {
  const r = await parse(pptFile(buildStream(slides, streamOpts)), parseOpts)
  assert.equal(r.success, true, r.success ? "" : r.error)
  if (!r.success) throw new Error()
  return r
}

// ─── 시험 ───────────────────────────────────────────

describe("PPT (PowerPoint 97-2003) 읽기", () => {
  it("슬라이드 글: 가운데 제목 1단·제목 2단, 본문 개체 틀은 글머리 목록, 부제·글상자는 문단, 쪽 번호·날짜·바닥글은 버린다", async () => {
    const r = await md(basic())
    assert.equal(r.fileType, "ppt")
    assert.equal(r.pageCount, 2)
    // 제목 앞 빈 줄 두 개·물결표 \~ 는 마크다운 렌더러 몫(PPTX 와 같다)
    assert.equal(r.markdown, [
      "# 분기 보고",
      "기획팀",
      "2026년 12월",
      "\n## 주요 일정",
      "- 착수 회의\n- 중간 점검\n- 최종 보고",
      "예산 \\$5 \\~ \\$10 \\<sub>",
      "> 발표자 노트: 먼저 일정을 말한다\n> \n> 질문은 끝에 받는다",
    ].join("\n\n"))
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 1, 1, 2, 2, 2, 2, 2, 2]) // 목록 항목은 블록 하나씩
    assert.deepEqual(r.outline?.map(o => [o.level, o.text, o.pageNumber]), [[1, "분기 보고", 1], [2, "주요 일정", 2]])
  })

  it("글상자 안 글: TextBytesAtom(한 바이트 글자)·줄바꿈(VT)은 공백, 지운 도형은 건너뛴다, 그룹 안 그룹도 읽는다", async () => {
    const r = await md([{
      shapes: [
        shape({ text: [OTHER, "Cafe\u000bMenu"], bytes: true }),
        shape({ text: [OTHER, "지운 글"], deleted: true }),
        group([shape({ text: [OTHER, "그룹 안"] }), group([shape({ text: [OTHER, "더 안쪽"] })])]),
      ],
    }])
    assert.equal(r.markdown, "Cafe Menu\n\n그룹 안\n\n더 안쪽")
  })

  it("숨긴 슬라이드는 쪽 번호를 지키고 건너뛰며 경고, pages 는 슬라이드 번호", async () => {
    const slides: Slide[] = [
      { shapes: [shape({ text: [OTHER, "하나"] })] },
      { shapes: [shape({ text: [OTHER, "숨김"] })], hidden: true },
      { shapes: [shape({ text: [OTHER, "셋"] })] },
    ]
    const r = await md(slides)
    assert.equal(r.markdown, "하나\n\n셋")
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 3])
    assert.ok(r.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED" && w.page === 2))
    assert.equal((await md(slides, { pages: "3" })).markdown, "셋")
  })

  it("빠른 저장으로 덧붙은 편집: 새 persist 표가 가리키는 슬라이드가 옛 것을 덮는다", async () => {
    const built = buildStream(
      [{ shapes: [shape({ text: [OTHER, "옛 글"] })] }, { shapes: [shape({ text: [OTHER, "그대로"] })] }],
      { extraEdit: { slide: 0, shapes: [shape({ text: [OTHER, "고친 글"] })] } },
    )
    const r = await parse(pptFile(built))
    assert.ok(r.success)
    if (r.success) assert.equal(r.markdown, "고친 글\n\n그대로")
  })

  it("Current User 스트림이 없으면 본문 스트림의 마지막 편집으로 읽고 경고", async () => {
    const r = await parse(pptFile(buildStream(basic()), { noUser: true }))
    // Current User 가 없는 OLE2 도 PowerPoint Document 스트림이 있으면 .ppt 로 판별한다
    assert.ok(r.success, r.success ? "" : r.error)
    if (!r.success) return
    assert.equal(r.fileType, "ppt")
    assert.match(r.markdown, /## 주요 일정/)
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /Current User/.test(w.message)))
  })

  it("암호화 문서(headerToken 0xF3D1C4DF)는 ENCRYPTED", async () => {
    const built = buildStream(basic())
    const user = Buffer.from(built.user)
    user.writeUInt32LE(0xf3d1c4df, 12)
    const r = await parse(pptFile(built, { user }))
    assert.equal(r.success, false)
    if (!r.success) assert.equal(r.code, "ENCRYPTED")
  })

  it("편집 사슬이 제자리를 가리켜도 끝난다", async () => {
    const r = await parse(pptFile(buildStream(basic(), { badLastEdit: true })))
    assert.ok(r.success)
    if (r.success) assert.match(r.markdown, /## 주요 일정/)
  })

  it("문서 레코드를 못 찾으면 CORRUPTED", async () => {
    const built = buildStream(basic())
    const doc = Buffer.from(built.doc)
    doc.writeUInt16LE(0x0fff, 2) // DocumentContainer 의 종류를 바꾼다
    const r = await parse(pptFile({ doc, user: built.user }))
    assert.equal(r.success, false)
    if (!r.success) assert.equal(r.code, "CORRUPTED")
  })

  it("그룹이 64겹 넘게 겹치면 바깥 글은 읽고 경고", async () => {
    let inner = shape({ text: [OTHER, "너무 깊음"] })
    for (let i = 0; i < 80; i++) inner = group([inner])
    const r = await md([{ shapes: [shape({ text: [OTHER, "바깥"] }), inner] }])
    assert.equal(r.markdown, "바깥")
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /중첩/.test(w.message)))
  })

  it("슬라이드 레코드를 못 읽으면 슬라이드 목록의 개체 틀 글로 대신하고 경고", async () => {
    const built = buildStream([{ outline: [[TITLE, "목록 제목"], [BODY, "목록 본문"]], shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })] }])
    const doc = Buffer.from(built.doc)
    const slideAt = doc.indexOf(Buffer.from([0x0f, 0x00, 0xee, 0x03]))
    doc.writeUInt16LE(0x0fff, slideAt + 2)
    const r = await parse(pptFile({ doc, user: built.user }))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.markdown, "## 목록 제목\n\n- 목록 본문")
    assert.ok(r.warnings?.some(w => /개체 틀 글만/.test(w.message)))
  })

  it("도형 여럿이 같은 큰 목록 글을 가리키면 낼 때마다 세어 글자 상한에서 멈춘다", async () => {
    const big = "가".repeat(1_000_000)
    const r = await parse(pptFile(buildStream([{ outline: [[OTHER, big]], shapes: Array.from({ length: 20 }, () => shape({ ref: 0 })) }])))
    assert.equal(r.success, false)
    if (!r.success) assert.match(r.error, /글자 수 크기 초과/)
  })

  it("깨진 파일 퍼징: 바이트를 바꾸고 자른 파일 400개가 예외 없이 빨리 끝난다", async () => {
    const built = buildStream(basic())
    const good = Buffer.from(pptFile(built))
    let seed = 12345
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const docAt = good.indexOf(built.doc.subarray(0, 32))
    assert.ok(docAt > 0)
    const t0 = Date.now()
    for (let i = 0; i < 400; i++) {
      const buf = Buffer.from(good)
      // 문서 스트림 안을 주로 흔든다:레코드 길이·종류·오프셋 자리
      for (let k = 0, n = 1 + rand(8); k < n; k++) buf[docAt + rand(built.doc.length)] = rand(256)
      const cut = i % 5 === 0 ? buf.subarray(0, 512 + rand(buf.length - 512)) : buf
      const r = await parse(cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength))
      assert.equal(typeof r.success, "boolean")
    }
    assert.ok(Date.now() - t0 < 20_000, `퍼징 ${Date.now() - t0}ms`)
  })
})

// ─── 글머리·수준 (StyleTextPropAtom·TextMasterStyleAtom) ───────────

const u16 = (...vs: number[]) => { const b = Buffer.alloc(2 * vs.length); vs.forEach((v, i) => b.writeUInt16LE(v & 0xffff, i * 2)); return b }
/** TextPFException:bullet 이 있으면 masks.hasBullet + bulletFlags.fHasBullet 만 */
const pf = (bullet?: boolean) => bullet === undefined ? u32(0) : Buffer.concat([u32(0x1), u16(bullet ? 1 : 0)])
/** 필드를 다 채운 pf:bulletFlags(hasBullet·bulletHasFont)·bulletChar·bulletFontRef·bulletSize·bulletColor·textAlignment·lineSpacing·spaceBefore·spaceAfter·
 *  leftMargin·indent·defaultTabSize·tabStops(2개)·fontAlign·wrapFlags·textDirection */
const fullPf = (bullet: boolean) => Buffer.concat([
  u32(0x1 | 0x2 | 0x10 | 0x20 | 0x40 | 0x80 | 0x100 | 0x400 | 0x800 | 0x1000 | 0x2000 | 0x4000 | 0x8000 | 0x10000 | 0x20000 | 0x100000 | 0x200000),
  u16(bullet ? 0x3 : 0x2, 0x2022, 1, 100), u32(0xfe000000), u16(0, 100, 0, 0, 360, 0, 576), u16(2), u32(720, 1440), u16(0, 1, 0),
])
/** 필드를 다 채운 TextCFException:fontStyle·fontRef·oldEAFontRef·ansiFontRef·symbolFontRef·fontSize·color·position */
const fullCf = () => Buffer.concat([u32(0x1 | 0x2 | 0x10000 | 0x20000 | 0x40000 | 0x80000 | 0x200000 | 0x400000 | 0x800000), u16(0x3, 0, 1, 2, 3, 24), u32(0xfe000000), u16(0)])
const emptyCf = () => u32(0)
/** StyleTextPropAtom:CR 로 나눈 문단마다 [수준, 글머리] run(끝 문단은 보이지 않는 문단 끝까지) + 글자 run.
 *  글자 run 은 [글자 수, pp9rt] 들(pp9rt 가 0 이 아니면 masks.fHasStyle 로 fontStyle 을 넣는다), 없으면 글 전체 하나 */
function styleOf(text: string, specs: [number, boolean?][], cf?: [number, number][]): Buffer {
  const counts = text.split("\r").map(line => line.length + 1)
  const cfRuns = (cf ?? [[text.length + 1, 0]]).map(([n, rt]) => Buffer.concat([u32(n), rt ? Buffer.concat([u32(0x400), u16(rt << 10)]) : emptyCf()]))
  return rec(0x0fa1, Buffer.concat([...counts.map((n, i) => Buffer.concat([u32(n), u16(specs[i][0]), pf(specs[i][1])])), ...cfRuns]))
}
/** TextMasterStyleAtom:수준마다 [pf, cf], 글 종류 5 이상은 수준 번호가 앞에 붙는다 */
const masterStyle = (textType: number, levels: Buffer[][]) =>
  rec(0x0fa3, Buffer.concat([u16(levels.length), ...levels.flatMap(([p, c], i) => [...(textType >= 5 ? [u16(i)] : []), p, c])]), 0, textType)

describe("PPT 글머리·수준 (StyleTextPropAtom·TextMasterStyleAtom)", () => {
  it("본문 개체 틀 문단의 수준: 수준 1 은 앞 항목의 2단 목록", async () => {
    const body = "흡수\r위장관\r간 초회 통과\r분포"
    const r = await md([{
      outline: [[TITLE, "약동학"], [BODY, body, styleOf(body, [[0], [1], [1], [0]])]],
      shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })],
    }])
    assert.equal(r.markdown, "## 약동학\n\n- 흡수\n  - 위장관\n  - 간 초회 통과\n- 분포")
  })

  it("문단이 정한 글머리: 본문 개체 틀이라도 끈 문단은 문단, 글상자라도 켠 문단은 목록", async () => {
    const body = "요약\r핵심 하나\r핵심 둘", box = "주의\r금기 확인"
    const r = await md([{
      outline: [[BODY, body, styleOf(body, [[0, false], [0, true], [0, true]])]],
      shapes: [shape({ ph: PT_BODY, ref: 0 }), shape({ text: [OTHER, box], style: styleOf(box, [[0, false], [0, true]]) })],
    }])
    assert.equal(r.markdown, "요약\n\n- 핵심 하나\n- 핵심 둘\n\n주의\n\n- 금기 확인")
  })

  it("문단이 정하지 않은 글머리는 글 종류별 주 마스터 수준 양식에서: 앞 수준의 필드 많은 pf·cf 를 건너뛰고, 개체 틀 아닌 본문 종류 글상자도 따른다", async () => {
    const body = "개요\r세부"
    const r = await md([{
      outline: [[BODY, body, styleOf(body, [[0], [1]])]],
      shapes: [
        shape({ ph: PT_BODY, ref: 0 }),
        shape({ text: [OTHER, "글상자"] }),
        shape({ text: [BODY, "본문 종류 글상자"], style: styleOf("본문 종류 글상자", [[1]]) }),
      ],
    }], undefined, { master: [masterStyle(TITLE, [[fullPf(false), fullCf()]]), masterStyle(BODY, [[fullPf(false), fullCf()], [pf(true), emptyCf()]])] })
    assert.equal(r.markdown, "개요\n\n- 세부\n\n글상자\n\n- 본문 종류 글상자")
  })

  it("제목 마스터는 그 주 마스터로, 마스터에 없는 글 종류는 문서 기본 양식으로", async () => {
    const r = await md([{
      outline: [[BODY, "하나", styleOf("하나", [[0]])]],
      shapes: [shape({ ph: PT_BODY, ref: 0 }), shape({ text: [OTHER, "둘"] })],
    }], undefined, { master: [masterStyle(BODY, [[pf(false), emptyCf()]])], titleMaster: true, docStyles: [masterStyle(OTHER, [[pf(true), emptyCf()]])] })
    assert.equal(r.markdown, "하나\n\n- 둘")
  })

  it("레코드를 넘는 run 은 버리고 앞 run 까지만 쓴다: 나머지 문단은 종전 기본값", async () => {
    const text = "가\r나"
    const good = Buffer.concat([u32(2), u16(0), pf(false)])
    const cut = Buffer.concat([u32(2), u16(1), u32(0x1)]) // masks.hasBullet 인데 bulletFlags 가 없다
    const r = await md([{ outline: [[BODY, text, rec(0x0fa1, Buffer.concat([good, cut]))]], shapes: [shape({ ph: PT_BODY, ref: 0 })] }])
    assert.equal(r.markdown, "가\n\n- 나")
  })
})

// ─── 자동 번호 (PP9 확장 StyleTextProp9Atom) ───────────────────

/** StyleTextProp9 항목 하나: num 이 [체계, 시작 번호] 면 fBulletHasAutoNumber 1 + bulletAutoNumberScheme. full 이면 cf9(pp10ext)·si 필드를 다 채운다 */
function prop9Item(num?: [number, number], full = false): Buffer {
  const pf9 = num ? Buffer.concat([u32(0x2000000 | 0x1000000), u16(1), u16(num[0], num[1])]) : u32(0)
  const cf9 = full ? u32(0x100000, 0) : u32(0)
  // si: spellInfo·lid·altLid·bidi·(pp10runid…4바이트)·smartTags(2개)
  const si = full ? Buffer.concat([u32(0x1 | 0x2 | 0x4 | 0x20 | 0x40 | 0x200), u16(0, 0x412, 0x409, 0), u32(0), u32(2, 0, 1)]) : u32(0)
  return Buffer.concat([pf9, cf9, si])
}
const prop9 = (items: Buffer[]) => rec(0x0fac, Buffer.concat(items))
// TextAutoNumberSchemeEnum
const ANM_ALPHA_UC_PERIOD = 0x1, ANM_ALPHA_LC_PAREN_R = 0x9, ANM_ARABIC_PAREN_BOTH = 0xc

describe("PPT 자동 번호 (StyleTextProp9Atom)", () => {
  it("글상자: 도형 꼬리표 ___PPT9 의 번호 체계·시작 번호로 번호 목록, 글머리를 끈 문단은 번호가 있어도 문단", async () => {
    const text = "준비물\r시약\r장갑"
    const r = await md([{
      shapes: [shape({ text: [OTHER, text], style: styleOf(text, [[0, false], [0, true], [0, true]]), prop9: prop9([prop9Item([ANM_ALPHA_LC_PAREN_R, 1])]) })],
    }])
    assert.equal(r.markdown, "준비물\n\na) 시약\nb) 장갑")
  })

  it("개체 틀 글: 문서 꼬리표의 OutlineTextProps9(슬라이드·글 번호), 글자 run 의 pp9rt 묶음이 항목을 고르고 i % 16 이 맞지 않는 항목은 건너뛴다", async () => {
    const body = "순서\r첫째\r둘째"
    const r = await md([{
      outline: [[TITLE, "실험 절차"], [BODY, body, styleOf(body, [[0], [0], [0]], [[3, 1], [body.length - 2, 2]])]],
      shapes: [shape({ ph: PT_TITLE, ref: 0 }), shape({ ph: PT_BODY, ref: 1 })],
    }], undefined, {
      outline9: [
        // 다른 글(제목)의 항목은 이 본문에 붙지 않는다
        { slide: 0, index: 0, prop9: prop9([prop9Item([ANM_ALPHA_UC_PERIOD, 1])]) },
        // 항목 0 은 묶음 pp9rt 1 과 맞지 않아 건너뛰고, 1 은 "순서"(번호 없음), 2 는 "첫째"·"둘째"
        { slide: 0, index: 1, prop9: prop9([prop9Item([ANM_ALPHA_UC_PERIOD, 1]), prop9Item(undefined, true), prop9Item([ANM_ARABIC_PAREN_BOTH, 3], true)]) },
      ],
    })
    assert.equal(r.markdown, "## 실험 절차\n\n- 순서\n(3) 첫째\n(4) 둘째")
  })

  it("잘린 StyleTextProp9Atom 은 읽은 항목까지만: 나머지 문단은 글머리", async () => {
    const text = "하나\r둘"
    const cut = prop9Item([ANM_ARABIC_PAREN_BOTH, 1]).subarray(0, 6)
    const r = await md([{
      shapes: [shape({ text: [BODY, text], style: styleOf(text, [[0, true], [0, true]], [[3, 0], [3, 1]]), prop9: prop9([prop9Item([ANM_ARABIC_PAREN_BOTH, 1]), cut]) })],
    }])
    assert.equal(r.markdown, "(1) 하나\n- 둘")
  })
})
