/**
 * fetch-measurements.ts
 * 
 * Fetches real measurements from openSenseMap API and saves them to your local DB.
 * Run with: npx tsx scripts/db/fetch-measurements.ts
 */

import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { device, sensor, measurement } from '~/db/schema'
import { envDBSchema } from './env-schema'

const OSEM_API = 'https://api.opensensemap.org'
const BATCH_SIZE = 20      // fetch 20 devices at a time (avoid rate limiting)
const DEVICE_LIMIT = 300   // total devices to process
const DELAY_MS = 500       // wait 500ms between batches

console.log(`🔌 Connecting to ${envDBSchema.DATABASE_URL}`)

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

async function fetchMeasurementsForDevice(deviceId: string): Promise<{
  sensorId: string
  value: number
  time: Date
}[]> {
  try {
    const res = await fetch(
      `${OSEM_API}/boxes/${deviceId}/sensors`,
      { headers: { 'Accept': 'application/json' } }
    )
    if (!res.ok) return []
    const data = await res.json() as any

    const results: { sensorId: string; value: number; time: Date }[] = []

    const sensors = data.sensors ?? data
    if (!Array.isArray(sensors)) return []

    for (const s of sensors) {
      const last = s.lastMeasurement
      if (!last || last.value === undefined || last.value === null) continue
      const value = Number(last.value)
      if (isNaN(value)) continue
      results.push({
        sensorId: s._id,
        value,
        time: new Date(last.createdAt ?? Date.now()),
      })
    }

    return results
  } catch {
    return []
  }
}

async function main() {
  // 1. Get devices with valid coordinates from local DB
  console.log('📦 Loading devices from local DB...')
  const devices = await client
    .select({ id: device.id, name: device.name })
    .from(device)
    .where(sql`${device.latitude} IS NOT NULL AND ${device.longitude} IS NOT NULL`)
    .limit(DEVICE_LIMIT)

  console.log(`✅ Found ${devices.length} devices to process\n`)

  let totalMeasurements = 0
  let totalSensorsUpdated = 0
  let devicesProcessed = 0
  let devicesFailed = 0

  // 2. Process in batches
  for (let i = 0; i < devices.length; i += BATCH_SIZE) {
    const batch = devices.slice(i, i + BATCH_SIZE)

    await Promise.all(
      batch.map(async (dev) => {
        const measurements = await fetchMeasurementsForDevice(dev.id)

        if (measurements.length === 0) {
          devicesFailed++
          return
        }

        devicesProcessed++

        for (const m of measurements) {
          try {
            // Insert into measurements table (ignore duplicates)
            await client
              .insert(measurement)
              .values({
                sensorId: m.sensorId,
                value: m.value,
                time: m.time,
              })
              .onConflictDoNothing()

            // Update lastMeasurement on sensor row
            await client
              .update(sensor)
              .set({
                lastMeasurement: {
                  value: m.value,
                  createdAt: m.time.toISOString(),
                  sensorId: m.sensorId,
                },
                updatedAt: new Date(),
              })
              .where(sql`${sensor.id} = ${m.sensorId}`)

            totalMeasurements++
            totalSensorsUpdated++
          } catch {
            // skip individual failures silently
          }
        }
      })
    )

    printProgress(
      `⏳ Processed ${Math.min(i + BATCH_SIZE, devices.length)}/${devices.length} devices | ` +
      `✅ ${devicesProcessed} with data | ❌ ${devicesFailed} no data | 📊 ${totalMeasurements} measurements inserted`
    )

    // Delay between batches to be kind to the API
    if (i + BATCH_SIZE < devices.length) {
      await sleep(DELAY_MS)
    }
  }

  process.stdout.write('\n\n')
  console.log('═══════════════════════════════════════')
  console.log(`✅ Done!`)
  console.log(`📦 Devices processed:     ${devicesProcessed}`)
  console.log(`❌ Devices with no data:  ${devicesFailed}`)
  console.log(`📊 Measurements inserted: ${totalMeasurements}`)
  console.log(`🔬 Sensors updated:       ${totalSensorsUpdated}`)
  console.log('═══════════════════════════════════════')
}

main()
  .catch((e) => {
    console.error('Fatal error:', e)
    process.exit(1)
  })
  .finally(async () => {
    await queryClient.end({ timeout: 5 })
  })