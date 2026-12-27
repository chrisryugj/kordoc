/**
 * XLS 칸 하이퍼링크: [MS-XLS] 2.4.140 HLink(0x01B8) = ref8(Ref8U: rwFirst rwLast colFirst colLast) · hlinkClsid(16) ·
 * hyperlink([MS-OSHARED] 2.3.7.1 Hyperlink Object). 바깥 주소만 꺼낸다: 문자열로 저장한 모니커(2.3.7.9 HyperlinkString)나
 * URL 모니커(2.3.7.6). 바깥 주소와 함께 든 위치(location)는 주소 문서 안 위치라 같이 꺼낸다(칸에는 주소#위치).
 * 파일 모니커·복합 모니커·문서 안 위치(location)만 있는 링크는 바깥 주소가 아니라 버린다(XLSX 칸 링크와 같다).
 * HYPERLINK("주소", 글) 수식 칸은 HLink 레코드가 없고 주소가 수식 토큰에만 있다: hyperlinkRgce
 */

const URL_MONIKER = "e0c9ea79f9bace118c8200aa004ba90b"  // {79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}

/** NUL 앞까지의 UTF-16LE 글(짝수 바이트만) */
function utf16z(d: Buffer, start: number, end: number): string {
  const s = d.subarray(start, start + ((Math.max(0, end - start)) & ~1)).toString("utf16le")
  const z = s.indexOf("\0")
  return z < 0 ? s : s.slice(0, z)
}

/** HLink 레코드 → 링크를 건 칸 범위와 바깥 주소(거르기 전), 주소 문서 안 위치(location). 바깥 주소가 없거나 잘린 레코드면 null */
export function decodeHLink(d: Buffer): { row: number; col: number; endRow: number; endCol: number; url: string; location?: string } | null {
  if (d.length < 32) return null
  const row = d.readUInt16LE(0), endRow = d.readUInt16LE(2), col = d.readUInt16LE(4), endCol = d.readUInt16LE(6)
  let at = 24
  if (d.readUInt32LE(at) !== 2) return null  // streamVersion MUST 2
  const flags = d.readUInt32LE(at + 4)
  at += 8
  /** HyperlinkString: 글자 수(끝 NUL 포함) u32 · 글. 넘치면 null */
  const hstr = (): string | null => {
    if (at + 4 > d.length) return null
    const n = d.readUInt32LE(at)
    const end = at + 4 + n * 2
    if (n > (d.length - at - 4) / 2) return null
    const s = utf16z(d, at + 4, end)
    at = end
    return s
  }
  if (flags & 0x10 && hstr() === null) return null  // hlstmfHasDisplayName
  if (flags & 0x80 && hstr() === null) return null  // hlstmfHasFrameName
  if (!(flags & 0x01)) return null  // hlstmfHasMoniker 가 없으면 문서 안 위치뿐
  let url: string | null
  if (flags & 0x100) url = hstr()  // hlstmfMonikerSavedAsStr
  else {
    if (at + 20 > d.length || d.subarray(at, at + 16).toString("hex") !== URL_MONIKER) return null
    // URLMoniker: length u32(뒤 바이트 수: url 또는 url + 24) · NUL 로 끝나는 url
    const len = d.readUInt32LE(at + 16)
    const start = at + 20
    if (len > d.length - start) return null  // 잘린 레코드: 주소 앞부분만 링크로 내지 않는다
    url = utf16z(d, start, start + len)
    at = start + len
  }
  if (!url) return null
  // hlstmfHasLocationStr: 모니커 뒤 location 은 그 주소 문서 안 위치(XLSX location 과 같다). 잘렸으면 링크를 내지 않는다
  const location = flags & 0x08 ? hstr() : undefined
  if (location === null) return null
  return { row, col, endRow, endCol, url, ...(location ? { location } : {}) }
}

/** 연산자 토큰이 스택에서 꺼내는 수: 0x03(PtgAdd)~0x11(PtgRange)은 둘, 0x12(PtgUplus)~0x14(PtgPercent)는 하나. [MS-XLS] 2.5.198.25 */
const operatorPops = (ptg: number): number => ptg >= 0x03 && ptg <= 0x11 ? 2 : ptg >= 0x12 && ptg <= 0x14 ? 1 : 0

/** 값 하나를 스택에 놓는 고정 길이 토큰 → 바이트 수. 값 종류 비트(0x20·0x40·0x60)는 0x20 으로 맞춘 번호 */
const OPERAND_SIZE: Record<number, number> = {
  0x16: 1, 0x1c: 2, 0x1d: 2, 0x1e: 3, 0x1f: 9, // PtgMissArg·PtgErr·PtgBool·PtgInt·PtgNum
  0x23: 5, 0x24: 5, 0x25: 9, 0x3a: 7, 0x3b: 11, // PtgName·PtgRef·PtgArea·PtgRef3d·PtgArea3d
}

/** 함수 번호(Ftab) HYPERLINK */
const FTAB_HYPERLINK = 0x0167

/**
 * 수식 토큰(역폴란드식 Rgce, [MS-XLS] 2.5.198.104)이 HYPERLINK 함수 하나이고 주소가 문자열 상수면 주소와 보이는 글.
 * label 은 둘째 인자도 문자열 상수일 때만, 인자가 하나면 주소가 곧 보이는 글이다(XLSX hyperlinkFormula 와 같다).
 * 주소가 셀 참조나 이어 붙인 식이거나, 여기서 길이를 모르는 토큰이 들었으면 null
 */
export function hyperlinkRgce(d: Buffer): { target: string; label?: string } | null {
  /** 계산 스택: 문자열 상수는 글, 그 밖은 null */
  const stack: Array<string | null> = []
  let at = 0
  while (at < d.length) {
    const ptg = d[at]
    const kind = ptg >= 0x40 ? (ptg & 0x1f) | 0x20 : ptg
    const pops = operatorPops(ptg)
    if (pops) {
      if (stack.length < pops) return null
      stack.length -= pops
      stack.push(null)
      at++
    } else if (ptg === 0x15) at++ // PtgParen: 화면 괄호만
    else if (ptg === 0x19) { // PtgAttr: 다시 셈 표지(bitSemi)와 빈칸(bitSpace)만. IF·CHOOSE 갈래가 든 식은 읽지 않는다
      if (at + 4 > d.length || (d[at + 1] & ~0x41) !== 0) return null
      at += 4
    } else if (ptg === 0x17) { // PtgStr: cch(1) · fHighByte(1) · 글
      if (at + 3 > d.length) return null
      const wide = (d[at + 2] & 1) !== 0, end = at + 3 + d[at + 1] * (wide ? 2 : 1)
      if (end > d.length) return null
      stack.push(d.subarray(at + 3, end).toString(wide ? "utf16le" : "latin1"))
      at = end
    } else if (kind === 0x22) { // PtgFuncVar: cparams(1) · tab(15비트) · fCeFunc(1비트)
      if (at + 4 > d.length || stack.length < d[at + 1]) return null
      const args = stack.splice(stack.length - d[at + 1])
      if (at + 4 === d.length) {
        if (d.readUInt16LE(at + 2) !== FTAB_HYPERLINK || stack.length || args.length < 1 || args.length > 2 || !args[0]) return null
        const label = args[args.length - 1]
        return { target: args[0], ...(label !== null ? { label } : {}) }
      }
      stack.push(null)
      at += 4
    } else if (OPERAND_SIZE[kind]) {
      stack.push(null)
      at += OPERAND_SIZE[kind]
    } else return null
  }
  return null
}
