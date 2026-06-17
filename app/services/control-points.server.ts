

export type ControlPoint = { x: number; y: number; v: number }


export function cleanControlPoints(cps: ControlPoint[]): ControlPoint[] {
  if (cps.length < 3) return cps

  const sorted = cps.map((c) => c.v).sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const absdev = cps.map((c) => Math.abs(c.v - median)).sort((a, b) => a - b)
  const mad = absdev[Math.floor(absdev.length / 2)] || 1e-9
  const k = 3.5 
  let filtered = cps.filter((c) => Math.abs(c.v - median) <= k * 1.4826 * mad)
  if (filtered.length < 3) filtered = cps // Sicherheitsnetz

  const snap = (deg: number) => Math.round(deg / 0.0002) * 0.0002 
  const groups = new Map<string, { x: number; y: number; sum: number; n: number }>()
  for (const c of filtered) {
    const key = `${snap(c.x)},${snap(c.y)}`
    const g = groups.get(key) || { x: c.x, y: c.y, sum: 0, n: 0 }
    g.sum += c.v
    g.n++
    groups.set(key, g)
  }
  return [...groups.values()].map((g) => ({ x: g.x, y: g.y, v: g.sum / g.n }))
}