/**
 * fetch-munster-temperature.ts
 *
 * Fetches real temperature measurements from openSenseMap API
 * for devices in Münster (lat 51.8–52.1, lng 7.4–7.9).
 *
 * Run with: npx tsx scripts/db/fetch-munster-temperature.ts
 */

import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { device, sensor, measurement } from '~/db/schema'
import { envDBSchema } from './env-schema'

const OSEM_API = 'https://api.opensensemap.org'
const BATCH_SIZE = 20
const DELAY_MS = 400

const MUNSTER_LAT_MIN = 51.8
const MUNSTER_LAT_MAX = 52.1
const MUNSTER_LNG_MIN = 7.4
const MUNSTER_LNG_MAX = 7.9

const TEMPERATURE_TITLES = [
  'Temperatur',
  'Lufttemperatur',
  'Temperature',
  'Temp',
  'temperature',
  'Temperatur BMP280',
  'BME280-Temperatur',
  'Temperatur HDC',
  'Temperatur (intern)',
  'Temperatur - BME280',
  'Temperatur_BMP280',
  'Temperatur 2',
  'Tmperature',
  'Temparatur',
  'Temperatur Sensor 1',
  'Temperatur Sensor 2',
  'Temperatur (BMP280)',
  'Temperatur DHT22',
  'Temperatur_intern',
]

console.log(`Connecting to ${envDBSchema.DATABASE_URL}`)

const queryClient = postgres(envDBSchema.DATABASE_URL, {
  max: 1,
  ssl: envDBSchema.PG_CLIENT_SSL === 'true' ? true : false,
})
const client = drizzle(queryClient)

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchTemperatureForDevice(deviceId: string): Promise<{
  sensorId: string
  value: number
  time: Date
} | null> {
  try {
    const res = await fetch(`${OSEM_API}/boxes/${deviceId}/sensors`, {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) return null
    const data = (await res.json()) as any
    const sensors = data.sensors ?? data
    if (!Array.isArray(sensors)) return null

    for (const s of sensors) {
      const titleMatch = TEMPERATURE_TITLES.some(
        (t) => t.toLowerCase() === (s.title ?? '').toLowerCase().trim()
      )
      if (!titleMatch) continue
      const last = s.lastMeasurement
      if (!last || last.value === undefined || last.value === null) continue
      const value = Number(last.value)
      if (isNaN(value) || value < -40 || value > 60) continue
      return {
        sensorId: s._id,
        value,
        time: new Date(last.createdAt ?? Date.now()),
      }
    }
    return null
  } catch {
    return null
  }
}

async function main() {
  console.log('Loading Munster devices from local DB...')

  const devices = await client
    .select({ id: device.id, name: device.name })
    .from(device)
    .where(
      sql`
        ${device.latitude} BETWEEN ${MUNSTER_LAT_MIN} AND ${MUNSTER_LAT_MAX}
        AND ${device.longitude} BETWEEN ${MUNSTER_LNG_MIN} AND ${MUNSTER_LNG_MAX}
      `
    )

  console.log(`Found ${devices.length} Munster devices\n`)

  let totalInserted = 0
  let devicesWithData = 0
  let devicesNoData = 0

  for (let i = 0; i < devices.length; i += BATCH_SIZE) {
    const batch = devices.slice(i, i + BATCH_SIZE)

    await Promise.all(
      batch.map(async (dev) => {
        const result = await fetchTemperatureForDevice(dev.id)
        if (!result) { devicesNoData++; return }
        devicesWithData++
        try {
          await client
            .insert(measurement)
            .values({ sensorId: result.sensorId, value: result.value, time: result.time })
            .onConflictDoNothing()
          await client
            .update(sensor)
            .set({
              lastMeasurement: {
                value: result.value,
                createdAt: result.time.toISOString(),
                sensorId: result.sensorId,
              },
              updatedAt: new Date(),
            })
            .where(sql`${sensor.id} = ${result.sensorId}`)
          totalInserted++
        } catch { }
      })
    )

    process.stdout.write(
      `\rProgress: ${Math.min(i + BATCH_SIZE, devices.length)}/${devices.length} | With data: ${devicesWithData} | No data: ${devicesNoData} | Inserted: ${totalInserted}`
    )

    if (i + BATCH_SIZE < devices.length) await sleep(DELAY_MS)
  }

  console.log('\n==========================================')
  console.log(`Munster devices processed: ${devices.length}`)
  console.log(`Devices with data:         ${devicesWithData}`)
  console.log(`Devices with no data:      ${devicesNoData}`)
  console.log(`Measurements inserted:     ${totalInserted}`)
  console.log('==========================================')
}

main()
  .catch((e) => { console.error('Fatal error:', e); process.exit(1) })
  .finally(async () => { await queryClient.end({ timeout: 5 }) })