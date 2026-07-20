import { drizzleClient } from '~/db.server'
import { device, sensor} from '~/db/schema'
import { sql } from 'drizzle-orm'

export const loader = async ({ request }: { request: Request }) => {
  const requestUrl = new URL(request.url)
  const polygonJsonParameter = requestUrl.searchParams.get('polygon')

  if (!polygonJsonParameter) {
    return Response.json({ error: 'Polygon ist erforderlich' }, { status: 400 })
  }

  let minimumLongitude: number
  let maximumLongitude: number
  let minimumLatitude: number
  let maximumLatitude: number

  try {
    const parsedPolygonGeoJson = JSON.parse(polygonJsonParameter)
    const polygonCoordinates = parsedPolygonGeoJson.geometry.coordinates[0]

    const longitudeArray = polygonCoordinates.map((coordinatePair: number[]) => coordinatePair[0])
    const latitudeArray = polygonCoordinates.map((coordinatePair: number[]) => coordinatePair[1])

    minimumLongitude = Math.min(...longitudeArray)
    maximumLongitude = Math.max(...longitudeArray)
    minimumLatitude = Math.min(...latitudeArray)
    maximumLatitude = Math.max(...latitudeArray)


  } catch (error) {
    console.error('Fehler beim Parsen von GeoJSON und bei der Berechnung der Begrenzungsbox:', error)
    return Response.json({ error: 'Ungültige Polygonstruktur bereitgestellt' }, { status: 400 })
  }

  let activeDevicesInBoundingBox: any[] = []
  let sensorsAssociatedWithDevices: any[] = []


  try {
    activeDevicesInBoundingBox = await drizzleClient
      .select({
        id: device.id,
        name: device.name,
        latitude: device.latitude,
        longitude: device.longitude,
      })
      .from(device)
      .where(
        sql`${device.latitude} BETWEEN ${minimumLatitude} AND ${maximumLatitude}
        AND ${device.longitude} BETWEEN ${minimumLongitude} AND ${maximumLongitude}
        AND ${device.archivedAt} IS NULL`
      )

    const activeDeviceIdentifierList = activeDevicesInBoundingBox.map((currentDevice) => currentDevice.id)

    if (activeDeviceIdentifierList.length > 0) {
      sensorsAssociatedWithDevices = await drizzleClient
        .select({ title: sensor.title, deviceId: sensor.deviceId })
        .from(sensor)
        .where(sql`${sensor.deviceId} = ANY(${sql.raw(`ARRAY[${activeDeviceIdentifierList.map(id => `'${id}'`).join(',')}]`)})`)
    }
  } catch (error) {
    console.error('Datenbankabfragefehler:', error)
    return Response.json({ error: 'Datenbankabfrage fehlgeschlagen' }, { status: 500 })
  }

  try {
    const sensorTitleOccurrenceCountMap = new Map<string, number>()
    const normalizedSensorTitleToOriginalMap = new Map<string, string>()

    for (const currentSensor of sensorsAssociatedWithDevices) {
      if (currentSensor.title) {
        const normalizedSensorTitle = currentSensor.title.toLowerCase().trim()
        
        if (!normalizedSensorTitleToOriginalMap.has(normalizedSensorTitle)) {
          normalizedSensorTitleToOriginalMap.set(normalizedSensorTitle, currentSensor.title)
          sensorTitleOccurrenceCountMap.set(currentSensor.title, 1)
        } else {
          const originalSensorTitle = normalizedSensorTitleToOriginalMap.get(normalizedSensorTitle)!
          const currentCount = sensorTitleOccurrenceCountMap.get(originalSensorTitle) ?? 0
          sensorTitleOccurrenceCountMap.set(originalSensorTitle, currentCount + 1)
        }
      }
    }

    const sortedPhenomenaSummaryList = Array.from(sensorTitleOccurrenceCountMap.entries())
      .sort((firstEntry, secondEntry) => secondEntry[1] - firstEntry[1])
      .map(([title, count]) => ({ title, count }))

    return Response.json({
      deviceCount: activeDevicesInBoundingBox.length,
      devices: activeDevicesInBoundingBox,
      phenomena: sortedPhenomenaSummaryList,
      bbox: { 
        minLng: minimumLongitude, 
        maxLng: maximumLongitude, 
        minLat: minimumLatitude, 
        maxLat: maximumLatitude 
      },
    })
  } catch (error) {
    console.error('Fehler bei der Datenaggregation:', error)
    return Response.json({ error: 'Fehler bei der Verarbeitung der Phänomendaten' }, { status: 500 })
  }
}

