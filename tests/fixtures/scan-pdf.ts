/** 스캔 쪽 흉내 PDF: A4 쪽마다 쪽 전체를 덮는 무압축 회색 그림 하나(blank 면 흰 그림), 텍스트층 없음 (55차 리뷰 OCR 시험) */
export function scanPdf(pages: number, blank = false): ArrayBuffer {
  const W = 300, H = 420, px = Buffer.alloc(W * H, 0xff)
  if (!blank) for (let y = 0; y < H; y += 7) px.fill(0x20, y * W + 10, y * W + W - 10)
  const content = "q 595 0 0 842 0 0 cm /Im1 Do Q"
  const bodies: Buffer[] = [Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"), Buffer.alloc(0)]
  const kids: number[] = []
  for (let i = 0; i < pages; i++) {
    const n = bodies.length + 1
    kids.push(n)
    bodies.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`))
    bodies.push(Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`))
    bodies.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${px.length} >>\nstream\n`), px, Buffer.from("\nendstream")]))
  }
  bodies[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(" ")}] /Count ${pages} >>`)
  const parts = [Buffer.from("%PDF-1.4\n")]
  let len = parts[0].length
  const offsets: number[] = []
  bodies.forEach((b, i) => {
    offsets.push(len)
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), b, Buffer.from("\nendobj\n")])
    parts.push(chunk)
    len += chunk.length
  })
  parts.push(Buffer.from(`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`))
  const all = Buffer.concat(parts)
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length) as ArrayBuffer
}
