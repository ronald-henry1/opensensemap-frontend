import { drizzleClient } from '~/db.server'
import { device, sensor, measurement } from '~/db/schema'
import { sql, desc } from 'drizzle-orm'

// ─── GET: find sensors + phenomena in polygon ────────────────────────────────

export const loader = async ({ request }: { request: Request }) => {
  const url = new URL(request.url)
  const polygonParam = url.searchParams.get('polygon')

  if (!polygonParam) {
    return Response.json({ error: 'polygon is required' }, { status: 400 })
  }

  try {
    const polygon = JSON.parse(polygonParam)
    const coords = polygon.geometry.coordinates[0]

    const lngs = coords.map((c: number[]) => c[0])
    const lats = coords.map((c: number[]) => c[1])
    const minLng = Math.min(...lngs)
    const maxLng = Math.max(...lngs)
    const minLat = Math.min(...lats)
    const maxLat = Math.max(...lats)

    const devices = await drizzleClient
      .select({
        id: device.id,
        name: device.name,
        latitude: device.latitude,
        longitude: device.longitude,
      })
      .from(device)
      .where(
        sql`${device.latitude} BETWEEN ${minLat} AND ${maxLat}
        AND ${device.longitude} BETWEEN ${minLng} AND ${maxLng}
        AND ${device.archivedAt} IS NULL`
      )

    const deviceIds = devices.map((d) => d.id)
    const phenomenaCount = new Map<string, number>()

    if (deviceIds.length > 0) {
      const sensors = await drizzleClient
        .select({ title: sensor.title, deviceId: sensor.deviceId })
        .from(sensor)
        .where(sql`${sensor.deviceId} = ANY(${sql.raw(`ARRAY[${deviceIds.map(id => `'${id}'`).join(',')}]`)})`)

      const seen = new Map<string, string>()
      for (const s of sensors) {
        if (s.title) {
          const normalized = s.title.toLowerCase().trim()
          if (!seen.has(normalized)) {
            seen.set(normalized, s.title)
            phenomenaCount.set(s.title, 1)
          } else {
            const original = seen.get(normalized)!
            phenomenaCount.set(original, (phenomenaCount.get(original) ?? 0) + 1)
          }
        }
      }
    }

    const phenomena = Array.from(phenomenaCount.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([title, count]) => ({ title, count }))

    return Response.json({
      deviceCount: devices.length,
      devices,
      phenomena,
      bbox: { minLng, maxLng, minLat, maxLat },
    })
  } catch (error) {
    console.error('Interpolation GET error:', error)
    return Response.json({ error: 'Failed to process polygon' }, { status: 500 })
  }
}

// ─── POST: run IDW or Kriging, return heatmap grid ───────────────────────────

export const action = async ({ request }: { request: Request }) => {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 })
  }

  try {
    const body = await request.json() as {
      polygon: GeoJSON.Feature
      phenomenon: string
      fromDate: string
      toDate: string
      method: 'idw' | 'kriging'
    }

    const { polygon, phenomenon, fromDate, toDate, method } = body

    if (!polygon || !phenomenon || !fromDate || !toDate) {
      return Response.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const coords = (polygon.geometry as GeoJSON.Polygon).coordinates[0]
    const lngs = coords.map((c) => c[0])
    const lats = coords.map((c) => c[1])
    const minLng = Math.min(...lngs)
    const maxLng = Math.max(...lngs)
    const minLat = Math.min(...lats)
    const maxLat = Math.max(...lats)

    // 1. Find devices in the bounding box
    const devices = await drizzleClient
      .select({
        id: device.id,
        latitude: device.latitude,
        longitude: device.longitude,
      })
      .from(device)
      .where(
        sql`${device.latitude} BETWEEN ${minLat} AND ${maxLat}
        AND ${device.longitude} BETWEEN ${minLng} AND ${maxLng}
        AND ${device.archivedAt} IS NULL`
      )

    if (devices.length === 0) {
      return Response.json({ error: 'No devices found in area' }, { status: 404 })
    }

    const deviceIds = devices.map((d) => d.id)

    // 2. Find matching sensors for the chosen phenomenon (match all title variants)
    const sensors = await drizzleClient
      .select({
        id: sensor.id,
        deviceId: sensor.deviceId,
        title: sensor.title,
        lastMeasurement: sensor.lastMeasurement,
      })
      .from(sensor)
      .where(
        sql`${sensor.deviceId} = ANY(${sql.raw(`ARRAY[${deviceIds.map(id => `'${id}'`).join(',')}]`)})
        AND LOWER(${sensor.title}) = LOWER(${phenomenon})`
      )

    if (sensors.length === 0) {
      return Response.json({ error: 'No sensors found for this phenomenon' }, { status: 404 })
    }

    // 3. Get measurement values
    const from = new Date(fromDate)
    const to = new Date(toDate)
    const now = new Date()
    const isRecent = (now.getTime() - to.getTime()) < 1000 * 60 * 60 * 24

    type SensorPoint = { lat: number; lng: number; value: number }
    const sensorPoints: SensorPoint[] = []

    if (isRecent) {
      // Fast path: use lastMeasurement JSON field on the sensor row
      for (const s of sensors) {
        const last = s.lastMeasurement
        if (!last || last.value === null || last.value === undefined) continue
        const measTime = new Date(last.createdAt)
        if (measTime < from || measTime > to) continue
        const dev = devices.find((d) => d.id === s.deviceId)
        if (!dev?.latitude || !dev?.longitude) continue
        sensorPoints.push({
          lat: Number(dev.latitude),
          lng: Number(dev.longitude),
          value: Number(last.value),
        })
      }
    }

    // If fast path returned nothing, query measurements table
    if (sensorPoints.length === 0) {
      const sensorIds = sensors.map((s) => s.id)

      const measurements = await drizzleClient
        .select({
          sensorId: measurement.sensorId,
          value: measurement.value,
          time: measurement.time,
        })
        .from(measurement)
        .where(
          sql`${measurement.sensorId} = ANY(${sql.raw(`ARRAY[${sensorIds.map(id => `'${id}'`).join(',')}]`)})
          AND ${measurement.time} BETWEEN ${from.toISOString()} AND ${to.toISOString()}`
        )
        .orderBy(desc(measurement.time))

      const sensorValueMap = new Map<string, number[]>()
      for (const m of measurements) {
        if (m.value !== null) {
          const vals = sensorValueMap.get(m.sensorId) ?? []
          vals.push(Number(m.value))
          sensorValueMap.set(m.sensorId, vals)
        }
      }

      for (const s of sensors) {
        const vals = sensorValueMap.get(s.id)
        if (!vals || vals.length === 0) continue
        const avg = vals.reduce((a, b) => a + b, 0) / vals.length
        const dev = devices.find((d) => d.id === s.deviceId)
        if (!dev?.latitude || !dev?.longitude) continue
        sensorPoints.push({
          lat: Number(dev.latitude),
          lng: Number(dev.longitude),
          value: avg,
        })
      }
    }

    if (sensorPoints.length === 0) {
      return Response.json({ error: 'No measurements found in this time range' }, { status: 404 })
    }

    // 4. Generate grid and run interpolation
    const GRID_SIZE = 30
    const gridPoints = generateGrid(minLat, maxLat, minLng, maxLng, GRID_SIZE)

    const interpolated =
      method === 'kriging'
        ? runKriging(sensorPoints, gridPoints)
        : runIDW(sensorPoints, gridPoints)

    // 5. Return GeoJSON FeatureCollection
    const features = interpolated.map((pt) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [pt.lng, pt.lat] },
      properties: { value: pt.value },
    }))

    const min = Math.min(...sensorPoints.map((p) => p.value))
    const max = Math.max(...sensorPoints.map((p) => p.value))

    return Response.json({
      type: 'FeatureCollection',
      features,
      meta: {
        method,
        phenomenon,
        sensorCount: sensorPoints.length,
        min,   // ✅ matches explore.tsx InterpolationGrid interface
        max,   // ✅ matches explore.tsx InterpolationGrid interface
        fromDate,
        toDate,
      },
    })
  } catch (error) {
    console.error('Interpolation POST error:', error)
    return Response.json({ error: 'Interpolation failed' }, { status: 500 })
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

type GridPoint = { lat: number; lng: number }
type ValuedPoint = GridPoint & { value: number }

function generateGrid(
  minLat: number, maxLat: number,
  minLng: number, maxLng: number,
  size: number,
): GridPoint[] {
  const points: GridPoint[] = []
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      points.push({
        lat: minLat + (i / (size - 1)) * (maxLat - minLat),
        lng: minLng + (j / (size - 1)) * (maxLng - minLng),
      })
    }
  }
  return points
}

// IDW — Inverse Distance Weighting (power = 2)
function runIDW(sensors: ValuedPoint[], grid: GridPoint[], power = 2): ValuedPoint[] {
  return grid.map((pt) => {
    let weightedSum = 0
    let weightTotal = 0
    for (const s of sensors) {
      const d = Math.sqrt((pt.lat - s.lat) ** 2 + (pt.lng - s.lng) ** 2)
      if (d === 0) return { ...pt, value: s.value }
      const w = 1 / d ** power
      weightedSum += w * s.value
      weightTotal += w
    }
    return { ...pt, value: weightedSum / weightTotal }
  })
}

// Kriging — Ordinary Kriging with spherical variogram
function runKriging(sensors: ValuedPoint[], grid: GridPoint[]): ValuedPoint[] {
  const n = sensors.length

  let maxDist = 0
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = dist(sensors[i], sensors[j])
      if (d > maxDist) maxDist = d
    }
  }

  const range = maxDist * 0.8
  const sill = variance(sensors.map((s) => s.value))
  const nugget = sill * 0.1

  const gamma = (d: number) => {
    if (d >= range) return sill
    return nugget + (sill - nugget) * (1.5 * (d / range) - 0.5 * (d / range) ** 3)
  }

  const size = n + 1
  const C: number[][] = Array.from({ length: size }, () => new Array(size).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      C[i][j] = gamma(dist(sensors[i], sensors[j]))
    }
    C[i][n] = 1
    C[n][i] = 1
  }
  C[n][n] = 0

  const Cinv = invertMatrix(C)
  if (!Cinv) return runIDW(sensors, grid)

  return grid.map((pt) => {
    const d0: number[] = sensors.map((s) => gamma(dist(pt, s)))
    d0.push(1)
    let value = 0
    for (let i = 0; i < n; i++) {
      let weight = 0
      for (let j = 0; j < size; j++) {
        weight += Cinv[i][j] * d0[j]
      }
      value += weight * sensors[i].value
    }
    return { ...pt, value }
  })
}

function dist(a: GridPoint, b: GridPoint): number {
  return Math.sqrt((a.lat - b.lat) ** 2 + (a.lng - b.lng) ** 2)
}

function variance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
}

function invertMatrix(m: number[][]): number[][] | null {
  const n = m.length
  const aug: number[][] = m.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ])
  for (let col = 0; col < n; col++) {
    let pivot = -1
    let pivotVal = 0
    for (let row = col; row < n; row++) {
      if (Math.abs(aug[row][col]) > pivotVal) {
        pivotVal = Math.abs(aug[row][col])
        pivot = row
      }
    }
    if (pivot === -1 || pivotVal < 1e-10) return null
    ;[aug[col], aug[pivot]] = [aug[pivot], aug[col]]
    const div = aug[col][col]
    for (let j = 0; j < 2 * n; j++) aug[col][j] /= div
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = aug[row][col]
      for (let j = 0; j < 2 * n; j++) aug[row][j] -= factor * aug[col][j]
    }
  }
  return aug.map((row) => row.slice(n))
} 