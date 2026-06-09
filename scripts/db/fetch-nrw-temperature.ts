/**
 * fetch-nrw-temperature.ts
 *
 * Fetches real temperature measurements from openSenseMap API
 * for devices in the NRW region (lat 50.5–52.0, lng 6.0–8.5).
 *
 * Run with: npx tsx scripts/db/fetch-nrw-temperature.ts
 */

import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { device, sensor, measurement } from '~/db/schema'
import { envDBSchema } from './env-schema'

const OSEM_API = 'https://api.opensensemap.org'
const BATCH_SIZE = 25
const DELAY_MS = 500

// NRW bounding box
const NRW_LAT_MIN = 50.5
const NRW_LAT_MAX = 52.0
const NRW_LNG_MIN = 6.0
const NRW_LNG_MAX = 8.5

// All known temperature sensor title variants in the DB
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

function printProgress(text: string) {
  if (process.stdout.cursorTo) process.stdout.cursorTo(0)
  process.stdout.write(text)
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

    // Find the first temperature sensor with a valid lastMeasurement
    for (const s of sensors) {
      const titleMatch = TEMPERATURE_TITLES.some(
        (t) => t.toLowerCase() === (s.title ?? '').toLowerCase().trim()
      )
      if (!titleMatch) continue

      const last = s.lastMeasurement
      if (!last || last.value === undefined || last.value === null) continue

      const value = Number(last.value)
      if (isNaN(value)) continue

      // Sanity check: temperature should be between -40 and 60°C
      if (value < -40 || value > 60) continue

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
  // 1. Get all NRW devices that have a temperature sensor in local DB
  console.log('Loading NRW temperature devices from local DB...')

  const titleList = TEMPERATURE_TITLES.map((t) => `'${t}'`).join(', ')

  const devices = await client
    .select({ id: device.id, name: device.name })
    .from(device)
    .where(
      sql`
        ${device.latitude} BETWEEN ${NRW_LAT_MIN} AND ${NRW_LAT_MAX}
        AND ${device.longitude} BETWEEN ${NRW_LNG_MIN} AND ${NRW_LNG_MAX}
        AND ${device.id} IN (
          SELECT device_id FROM sensor
          WHERE LOWER(TRIM(title)) IN (${sql.raw(
            TEMPERATURE_TITLES.map((t) => `'${t.toLowerCase()}'`).join(', ')
          )})
        )
      `
    )

  console.log(`Found ${devices.length} NRW devices with temperature sensors\n`)

  let totalInserted = 0
  let totalUpdated = 0
  let devicesWithData = 0
  let devicesNoData = 0

  // 2. Process in batches
  for (let i = 0; i < devices.length; i += BATCH_SIZE) {
    const batch = devices.slice(i, i + BATCH_SIZE)

    await Promise.all(
      batch.map(async (dev) => {
        const result = await fetchTemperatureForDevice(dev.id)

        if (!result) {
          devicesNoData++
          return
        }

        devicesWithData++

        try {
          // Insert measurement (ignore duplicates)
          await client
            .insert(measurement)
            .values({
              sensorId: result.sensorId,
              value: result.value,
              time: result.time,
            })
            .onConflictDoNothing()

          totalInserted++

          // Update lastMeasurement on the sensor row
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

          totalUpdated++
        } catch {
          // skip individual failures silently
        }
      })
    )

    printProgress(
      `Progress: ${Math.min(i + BATCH_SIZE, devices.length)}/${devices.length} devices | ` +
        `With data: ${devicesWithData} | No data: ${devicesNoData} | Inserted: ${totalInserted}`
    )

    if (i + BATCH_SIZE < devices.length) {
      await sleep(DELAY_MS)
    }
  }

  process.stdout.write('\n\n')
  console.log('==========================================')
  console.log(`Done!`)
  console.log(`NRW devices processed:    ${devicesWithData + devicesNoData}`)
  console.log(`Devices with data:        ${devicesWithData}`)
  console.log(`Devices with no data:     ${devicesNoData}`)
  console.log(`Measurements inserted:    ${totalInserted}`)
  console.log(`Sensors updated:          ${totalUpdated}`)
  console.log('==========================================')
}

main()
  .catch((e) => {
    console.error('Fatal error:', e)
    process.exit(1)
  })
  .finally(async () => {
    await queryClient.end({ timeout: 5 })
  })