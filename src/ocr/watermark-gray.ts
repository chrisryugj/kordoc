import type { PageArtwork } from "./page-artwork.js"

/** 옅은 무늬가 없을 때만, 본문을 가로지르는 짙은 회색 사선 문구를 찾는다. */
export function darkDiagonal(data: Uint8Array, width: number, height: number, step: number,
  copy: (source: Uint8Array) => Uint8Array, art?: PageArtwork): Uint8Array {
  const cols = Math.floor(width / step), rows = Math.floor(height / step)
  const n = cols * rows, half = Math.floor(step / 2)
  // RGBA와 BGRA에서 같은 녹색 채널만 4칸마다 먼저 본다. 회색 반점이 드문 쪽은 여기서 끝낸다.
  const probe = new Uint32Array(145)
  let seen = 0
  for (let y = 0; y < rows; y += 4) {
    for (let x = 0; x < cols; x += 4) {
      const v = data[((y * step + half) * width + x * step + half) * 4 + 1]
      if (v >= 105 && v < 145) seen = Math.max(seen, ++probe[v])
    }
  }
  if (seen < n * 0.00005) return data
  const tone = new Int16Array(n), histogram = new Uint32Array(145)
  let peak = 0
  for (let i = 0; i < n; i++) {
    const p = ((Math.floor(i / cols) * step + half) * width + i % cols * step + half) * 4
    const high = Math.max(data[p], data[p + 1], data[p + 2])
    const v = data[p + 3] === 255 && high - Math.min(data[p], data[p + 1], data[p + 2]) <= 5 ? high : -1
    tone[i] = v
    if (v >= 110 && v < 145 && ++histogram[v] > histogram[peak]) peak = v
  }
  if (histogram[peak] < n * 0.0015) return data

  // 중심과 이웃 세 칸 이상이 같은 농도인 굵은 획으로만 직선을 맞춘다.
  const near = (i: number) => Math.abs(tone[i] - peak) <= 8 ? 1 : 0
  const tiles = new Uint8Array(n)
  let count = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0, gaps = 0
  for (let x = 1; x < cols - 1; x++) {
    let prev = -1, split = false
    for (let y = 1; y < rows - 1; y++) {
      const i = y * cols + x
      const stroke = near(i)
      if (!stroke && (tone[i] < 0 || tone[i] >= peak / 2)) continue
      // 세 방향이 회색인 잉크만 교차로 센다. 끊기지 않는 표·차트의 괘선은 제외된다.
      if (near(i - 1) + near(i + 1) + near(i - cols) + near(i + cols) < 3) continue
      if (!stroke) { tiles[i] = 2; continue }
      tiles[i] = 1
      count++
      sx += x; sy += y; xx += x * x; yy += y * y; xy += x * y
      if (prev >= 0 && y - prev > Math.min(cols, rows) * 0.015 && tone[Math.floor((prev + y) / 2) * cols + x] >= 235) split = true
      prev = y
    }
    if (split) gaps++
  }
  if (count < n * 0.005 || count > n * 0.06 || gaps < cols * 0.2 || gaps > cols * 0.85) return data
  // 두 축에 걸쳐 충분히 길고 한 직선에 밀집해야 한다.
  const mx = sx / count, my = sy / count
  const vx = xx / count - mx * mx, vy = yy / count - my * my, cov = xy / count - mx * my
  if (vx < cols * cols * 0.025 || vy < rows * rows * 0.025 || cov * cov < 0.95 * vx * vy) return data

  // 단선·평행선 제외. 중심선에도 획과 흰 틈이 있고, 멀리 떨어진 여러 곳에서 본문 잉크가 획을 갈라야 한다.
  const line = (x: number) => my + (x - mx) * cov / vx
  const band = rows * 0.095
  const onBand = (i: number) => Math.abs(Math.floor(i / cols) - line(i % cols)) < band
  let letters = 0, blank = 0, runs = 0, crossings = 0, left = cols, right = 0
  for (let x = 0; x < cols; x++) {
    const y = Math.round(line(x))
    if (y < 0 || y >= rows) continue
    const i = y * cols + x
    if (tone[i] >= 235) blank++
    if (near(i)) {
      if (blank >= 2) runs++
      letters++
      blank = 0
    }
  }
  if (letters < cols * 0.12 || runs < 6) return data
  const sample: number[] = [], interval = Math.ceil(count / 1024)
  let marked = 0
  for (let i = 0; i < n; i++) {
    if (!tiles[i] || !onBand(i)) continue
    if (tiles[i] === 1) {
      if (marked++ % interval === 0) sample.push(i)
      continue
    }
    crossings++
    left = Math.min(left, i % cols)
    right = Math.max(right, i % cols)
  }
  if (crossings < 8 || right - left < cols * 0.25) return data

  // 사선 방향으로 조금 밀었을 때 같은 획이 주기적으로 겹치면 빗금이나 반복 도형이다.
  for (let dx = Math.max(4, Math.round(cols * 0.03)); dx < cols * 0.23; dx++) {
    const delta = dx + Math.round(dx * cov / vx) * cols
    let same = 0
    for (const i of sample) {
      const j = i - delta
      if (i % cols >= dx && j >= 0 && j < n && near(j)) same++
    }
    if (same >= sample.length * 0.6) return data
  }

  const floor = Math.max(110, peak - 14)
  const ink = (p: number) => Math.min(data[p], data[p + 1], data[p + 2]) < 100
  const out = copy(data), radius = step * 2, stride = width * 4
  // 왼쪽부터 훑고, 이전 격자에서 이미 다룬 구간은 건너뛴다.
  const done = new Uint32Array(height)
  for (let col = 0; col < cols; col++) for (let i = col; i < n; i += cols) {
    if (tiles[i] !== 1 || !onBand(i)) continue
    const cx = col * step + half, cy = Math.floor(i / cols) * step + half
    const end = Math.min(width - 2, cx + radius)
    for (let y = Math.max(1, cy - radius); y <= Math.min(height - 2, cy + radius); y++) {
      const left = Math.max(1, cx - radius, done[y])
      done[y] = end + 1
      for (let x = left; x <= end; x++) {
        const p = (y * width + x) * 4
        const low = Math.min(data[p], data[p + 1], data[p + 2])
        if (low < floor || low >= 250 || data[p + 3] !== 255 || Math.max(data[p], data[p + 1], data[p + 2]) - low > 8) continue
        // 본문 글자 가장자리의 회색은 글자 쪽에 남긴다.
        if (low > peak && (ink(p - 4) || ink(p + 4) || ink(p - stride) || ink(p + stride))) continue
        out[p] = out[p + 1] = out[p + 2] = Math.min(255, Math.round(low * 255 / peak))
      }
    }
  }
  art?.keepFigures(data, out, width, height)
  return out
}
