import { type FeatureCollection, type Polygon } from 'geojson'
import centroid from '@turf/centroid'
import hexGrid from '@turf/hex-grid'
import squareGrid from '@turf/square-grid'
import triangleGrid from '@turf/triangle-grid'
import { type AggregatedBucket } from '~/db/models/measurement.aggregate.server'
import { quantile } from 'simple-statistics'
import { cleanControlPoints, type ControlPoint } from './control-points.server'

const grid_definition = {
  hex: hexGrid,
  square: squareGrid,
  triangle: triangleGrid,
}

type Sensor_meta_data = { lat: number; lon: number }

type Options_sensors = {
  rows: AggregatedBucket[]
  sensor_maps: Record<string, Sensor_meta_data>
  grid_type: 'hex' | 'square' | 'triangle'
  grid_size: number
  bbox: [number, number, number, number]
  cellWidth: number
  power: number
  numberTimeSteps: number
  numClass: number
  fromDate: Date
  toDate: Date
}

const K_NEIGHBORS = 16

function kmDist(ax: number, ay: number, bx: number, by: number): number {
  const mlat = (((ay + by) / 2) * Math.PI) / 180
  const dx = (bx - ax) * Math.cos(mlat) * 111.32
  const dy = (by - ay) * 110.57
  return Math.hypot(dx, dy)
}

function sphericalGamma(h: number, nugget: number, sill: number, range: number): number {
  if (h <= 0) return 0
  if (h >= range) return nugget + sill
  const hr = h / range
  return nugget + sill * (1.5 * hr - 0.5 * hr * hr * hr)
}


function fitVariogram(pts: ControlPoint[]) {
  const pairs: { h: number; g: number }[] = []
  let maxH = 0
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const h = kmDist(pts[i].x, pts[i].y, pts[j].x, pts[j].y)
      const g = 0.5 * Math.pow(pts[i].v - pts[j].v, 2)
      pairs.push({ h, g })
      if (h > maxH) maxH = h
    }
  }

  const mean = pts.reduce((a, p) => a + p.v, 0) / pts.length
  const variance = pts.reduce((a, p) => a + (p.v - mean) ** 2, 0) / pts.length
  const sill0 = variance > 0 ? variance : 1

  const nBins = 12
  const binW = maxH / nBins || 1
  const binSum = new Array(nBins).fill(0)
  const binCnt = new Array(nBins).fill(0)
  for (const { h, g } of pairs) {
    let b = Math.floor(h / binW)
    if (b >= nBins) b = nBins - 1
    binSum[b] += g
    binCnt[b]++
  }
  const emp: { h: number; g: number }[] = []
  for (let b = 0; b < nBins; b++) {
    if (binCnt[b] > 0) emp.push({ h: (b + 0.5) * binW, g: binSum[b] / binCnt[b] })
  }
  const fitEmp = emp.length > 3 ? emp.slice(1) : emp

  let best = { nugget: 0, sill: sill0, range: maxH || 1, err: Infinity }
  const ranges = [0.8, 1.0, 1.25, 1.5].map((f) => Math.max(f * maxH, 1e-6))
  const nuggets = [0, 0.1 * sill0, 0.2 * sill0, 0.3 * sill0]
  for (const range of ranges) {
    for (const nugget of nuggets) {
      const sill = Math.max(sill0 - nugget, 1e-6)
      let err = 0
      for (const e of fitEmp) {
        const model = sphericalGamma(e.h, nugget, sill, range)
        err += (model - e.g) ** 2
      }
      if (err < best.err) best = { nugget, sill, range, err }
    }
  }
  return best
}

function invert(A: number[][]): number[][] | null {
  const n = A.length
  const M = A.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, k) => (k === i ? 1 : 0)),
  ])
  for (let col = 0; col < n; col++) {
    let piv = col
    for (let r = col + 1; r < n; r++)
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r
    if (Math.abs(M[piv][col]) < 1e-12) return null
    ;[M[col], M[piv]] = [M[piv], M[col]]
    const d = M[col][col]
    for (let c = 0; c < 2 * n; c++) M[col][c] /= d
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      for (let c = 0; c < 2 * n; c++) M[r][c] -= f * M[col][c]
    }
  }
  return M.map((row) => row.slice(n))
}

function localKriging(
  cx: number,
  cy: number,
  cps: ControlPoint[],
  vgm: { nugget: number; sill: number; range: number },
): number {
  const n = cps.length
  const ds = cps.map((c, i) => ({ i, d: kmDist(cx, cy, c.x, c.y) }))
  for (const o of ds) if (o.d === 0) return cps[o.i].v 
  ds.sort((a, b) => a.d - b.d)

  const m = Math.min(K_NEIGHBORS, n)
  const near = ds.slice(0, m) 

  const A: number[][] = []
  for (let a = 0; a < m; a++) {
    const row: number[] = []
    for (let b = 0; b < m; b++) {
      const h =
        a === b
          ? 0
          : kmDist(cps[near[a].i].x, cps[near[a].i].y, cps[near[b].i].x, cps[near[b].i].y)
      row.push(sphericalGamma(h, vgm.nugget, vgm.sill, vgm.range))
    }
    row.push(1)
    A.push(row)
  }
  const last = new Array(m).fill(1)
  last.push(0)
  A.push(last)

  const Ainv = invert(A)

  if (!Ainv) {
    let num = 0
    let den = 0
    for (let a = 0; a < m; a++) {
      const d = near[a].d
      const w = 1 / (d * d)
      num += w * cps[near[a].i].v
      den += w
    }
    return den > 0 ? num / den : NaN
  }

  const b: number[] = near.map((o) => sphericalGamma(o.d, vgm.nugget, vgm.sill, vgm.range))
  b.push(1) 

  let est = 0
  for (let a = 0; a < m; a++) {
    let w = 0
    for (let k = 0; k <= m; k++) w += Ainv[a][k] * b[k]
    est += w * cps[near[a].i].v
  }
  return est
}

export function kriging_compute(options: Options_sensors) {
  const compute_grid = grid_definition[options.grid_type](
    options.bbox,
    options.cellWidth,
    { units: 'kilometers' },
  )
  const grid_centers = compute_grid.features.map((f) => centroid(f))
  for (const c of compute_grid.features) {
    ;(c.properties as any).idwValues = []
  }

  const byBucket = new Map<number, AggregatedBucket[]>()
  for (const row of options.rows) {
    const list = byBucket.get(row.bucket) || []
    list.push(row)
    byBucket.set(row.bucket, list)
  }

  const all_values: number[] = []
  const diff_mean_time =
    (options.toDate.getTime() - options.fromDate.getTime()) / options.numberTimeSteps
  const time_steps: string[] = []

  for (let i = 0; i < options.numberTimeSteps; i++) {
    const buck_index = i + 1
    const rows = byBucket.get(buck_index) ?? []

    const rawCps: ControlPoint[] = []
    for (const row of rows) {
      const meta = options.sensor_maps[row.sensor_id]
      if (!meta) continue
      const value = Number(row.avg)
      if (isNaN(value)) continue
      rawCps.push({ x: meta.lon, y: meta.lat, v: value })
    }

    const cps = cleanControlPoints(rawCps)
    for (const c of cps) all_values.push(c.v)

    const n = cps.length
    const vgm = n >= 2 ? fitVariogram(cps) : null

    for (let j = 0; j < grid_centers.length; j++) {
      const coords = grid_centers[j].geometry.coordinates as number[]
      let v: number
      if (n === 0) v = NaN
      else if (n === 1) v = cps[0].v
      else v = localKriging(coords[0], coords[1], cps, vgm!)
      ;(compute_grid.features[j].properties as any).idwValues.push(v)
    }

    time_steps.push(
      new Date(
        options.fromDate.getTime() + diff_mean_time * i + diff_mean_time / 2,
      ).toISOString(),
    )
  }

  const breaks: number[] = []
  if (all_values.length > 0) {
    for (let i = 0; i < options.numClass; i++) {
      breaks.push(quantile(all_values, i / (options.numClass - 1)))
    }
  }

  return {
    breaks,
    feature_collection: compute_grid as FeatureCollection<Polygon, { idwValues: number[] }>,
    time_steps,
  }
}