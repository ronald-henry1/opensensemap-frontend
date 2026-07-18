/* eslint-disable @typescript-eslint/no-unused-vars */
import { type FeatureCollection, type Point } from 'geojson'
import { useState, useRef, useCallback, useMemo, useEffect } from 'react'
import {
	type MapRef,
	MapProvider,
	Layer,
	Source,
	MapInstance,
} from 'react-map-gl/maplibre'
import {
	Outlet,
	useNavigate,
	useSearchParams,
	useLoaderData,
	useParams,
} from 'react-router'
import { type Route } from './+types/explore'
import Header from '~/components/header'
import Map from '~/components/map'
import { phenomenonLayers, defaultLayer } from '~/components/map/layers'
import Legend, { type LegendValue } from '~/components/map/legend'
import { getDevices, getDevicesWithSensors } from '~/db/models/device.server'
import { getMeasurement } from '~/db/models/measurement.query.server'
import { getProfileByUserId } from '~/db/models/profile.server'
import { getSensors } from '~/db/models/sensor.server'
import { type Device } from '~/db/schema'
import { getCSV, getJSON, getTXT } from '~/lib/file-exports'
import { getLocale } from '~/middleware/i18next'
import { getUser, getUserSession } from '~/services/session-service.server'
import { getFilteredDevices } from '~/utils'
import maplibregl, {
	LngLatLike,
	MapLayerMouseEvent,
	MapLibreEvent,
	type FilterSpecification,
} from 'maplibre-gl'
import BoxMarker from '~/components/map/layers/cluster/box-marker'
import DrawControl from '~/components/map/draw-control'
import InterpolationPanel from '~/components/map/interpolation-panel'


export async function action({ request }: { request: Request }) {
	const deviceLimit = 50
	const sensorIds: Array<string> = []
	const measurements: Array<object> = []
	const formdata = await request.formData()
	const deviceIds = (formdata.get('devices') as string).split(',')
	const format = formdata.get('format') as string
	const aggregate = formdata.get('aggregate') as string
	const includeFields = {
		title: formdata.get('title') === 'on',
		unit: formdata.get('unit') === 'on',
		value: formdata.get('value') === 'on',
		timestamp: formdata.get('timestamp') === 'on',
	}

	if (deviceIds.length >= deviceLimit) {
		return Response.json({
			error: 'error',
			link: 'https://archive.opensensemap.org/',
		})
	}
	for (const device of deviceIds) {
		const sensors = await getSensors(device)
		for (const sensor of sensors) {
			sensorIds.push(sensor.id)
			const measurement = await getMeasurement(sensor.id, aggregate)
			measurement.map((m: any) => {
				m['title'] = sensor.title
				m['unit'] = sensor.unit
			})
			measurements.push(measurement)
		}
	}

	let content = ''
	let contentType = 'text/plain'
	let fileName = ''

	if (format === 'csv') {
		const result = getCSV(measurements, includeFields)
		content = result.content
		fileName = result.fileName
		contentType = result.contentType
	} else if (format === 'json') {
		const result = getJSON(measurements, includeFields)
		content = result.content
		fileName = result.fileName
		contentType = result.contentType
	} else {
		const result = getTXT(measurements, includeFields)
		content = result.content
		fileName = result.fileName
		contentType = result.contentType
	}

	return Response.json({
		href: `data:${contentType};charset=utf-8,${encodeURIComponent(content)}`,
		download: fileName,
	})
}

export async function loader({ context, request }: Route.LoaderArgs) {
	let locale = getLocale(context)
	const url = new URL(request.url)
	const filterParams = url.search
	const urlFilterParams = new URLSearchParams(url.search)

	const devices = !urlFilterParams.get('phenomenon')
		? await getDevices('geojson')
		: await getDevicesWithSensors()

	const session = await getUserSession(request)
	const message = session.get('global_message') || null

	var filteredDevices = getFilteredDevices(devices, urlFilterParams)

	const user = await getUser(request)

	if (user) {
		const profile = await getProfileByUserId(user.id)
		const userLocale = user.language
			? user.language.split(/[_-]/)[0].toLowerCase()
			: 'en'
		return {
			devices,
			user,
			profile,
			filteredDevices,
			filterParams,
			locale: userLocale,
		}
	}
	return {
		devices,
		user,
		profile: null,
		filterParams,
		filteredDevices,
		message,
		locale,
	}
}

let currentDate = new Date('2023-06-21T14:13:11.024Z')
if (process.env.NODE_ENV === 'production') {
	currentDate = new Date(Date.now() - 1000 * 600)
}

// ─── Interpolation types (Jonas's choropleth grid shape) ─────────────────────

type VariogramModel = 'spherical' | 'exponential' | 'gaussian'

interface InterpolationGrid {
	type: 'FeatureCollection'
	features: Array<{
		type: 'Feature'
		geometry: { type: 'Polygon'; coordinates: number[][][] }
		properties: { idwValues: number[] }
	}>
	breaks: number[]
	time_steps: string[]
	sensorCount: number
	confidenceLevel?: 'high' | 'medium' | 'low' | null
	meta: {
		method: 'idw' | 'kriging'
		phenomenon: string
	}
}

interface InterpolationResult {
	method: string
	phenomenon: string
	sensorCount: number
	min: number
	max: number
	dataSource: string
	confidenceLevel?: 'high' | 'medium' | 'low' | null
	sensors: Array<{ name: string; lat: number; lng: number; value: number }>
}

// ─── Live openSenseMap sensor overlay (base map display only) ────────────────
// This is fetched client-side from the public API purely to show live sensor
// positions/values on the base map. It is NEVER used for interpolation math —
// interpolation always runs server-side against the local DB (see
// api.statistics.idw.ts / api.statistics.kriging.ts).

interface LiveSensorFeature {
	type: 'Feature'
	geometry: { type: 'Point'; coordinates: [number, number] }
	properties: { id: string; name: string; value: number | null; unit: string | null }
}

function useLiveSensorOverlay(bbox: [number, number, number, number] | null, phenomenon: string) {
	const [data, setData] = useState<FeatureCollection<Point> | null>(null)
	const [loading, setLoading] = useState(false)

	useEffect(() => {
		if (!bbox) {
			setData(null)
			return
		}
		let cancelled = false
		setLoading(true)

		const [minLng, minLat, maxLng, maxLat] = bbox
		const url = `https://api.opensensemap.org/boxes?bbox=${minLng},${minLat},${maxLng},${maxLat}&phenomenon=${encodeURIComponent(phenomenon)}&exposure=outdoor`

		fetch(url)
			.then((res) => res.json())
			.then((boxes: any[]) => {
				if (cancelled) return
				const features: LiveSensorFeature[] = []
				for (const box of boxes ?? []) {
					const coords = box.currentLocation?.coordinates
					if (!coords) continue
					const matchingSensor = (box.sensors ?? []).find(
						(s: any) => s.title?.toLowerCase() === phenomenon.toLowerCase(),
					)
					features.push({
						type: 'Feature',
						geometry: { type: 'Point', coordinates: [coords[0], coords[1]] },
						properties: {
							id: box._id,
							name: box.name ?? 'Unnamed box',
							value: matchingSensor?.lastMeasurement?.value
								? Number(matchingSensor.lastMeasurement.value)
								: null,
							unit: matchingSensor?.unit ?? null,
						},
					})
				}
				setData({ type: 'FeatureCollection', features: features as any })
			})
			.catch(() => {
				if (!cancelled) setData(null)
			})
			.finally(() => {
				if (!cancelled) setLoading(false)
			})

		return () => {
			cancelled = true
		}
	}, [bbox?.join(','), phenomenon])

	return { data, loading }
}

export default function Explore() {
	const { devices, filteredDevices } = useLoaderData<typeof loader>()
	const mapRef = useRef<MapRef | null>(null)
	const navigate = useNavigate()
	const [selectedPheno, setSelectedPheno] = useState<any | undefined>(undefined)
	const [searchParams] = useSearchParams()
	const [filteredData, setFilteredData] = useState<GeoJSON.FeatureCollection<Point, any>>({
		type: 'FeatureCollection',
		features: [],
	})
	const [drawingActive, setDrawingActive] = useState(false)
	const [drawnPolygon, setDrawnPolygon] = useState<GeoJSON.Feature | null>(null)
	const [showPanel, setShowPanel] = useState(false)
	const [hoveredFeatureId, setHoveredFeatureId] = useState<string | number | null>(null)
	const [isListening, setIsListening] = useState(false)

	// Interpolation state
	const [interpolationGrid, setInterpolationGrid] = useState<InterpolationGrid | null>(null)
	const [interpolationLoading, setInterpolationLoading] = useState(false)
	const [interpolationError, setInterpolationError] = useState<string | null>(null)
	const [interpolationResult, setInterpolationResult] = useState<InterpolationResult | null>(null)
	const [lastRunBbox, setLastRunBbox] = useState<[number, number, number, number] | null>(null)
	const [lastRunPhenomenon, setLastRunPhenomenon] = useState<string>('')
	const [showLiveOverlay, setShowLiveOverlay] = useState(false)

	const { data: liveSensorData, loading: liveSensorLoading } = useLiveSensorOverlay(
		showLiveOverlay ? lastRunBbox : null,
		lastRunPhenomenon,
	)

	const handleDrawClick = () => {
		setDrawingActive(!drawingActive)
		if (drawingActive) {
			setShowPanel(false)
			setDrawnPolygon(null)
			setInterpolationGrid(null)
			setInterpolationError(null)
			setInterpolationResult(null)
		}
	}

	const handleRunInterpolation = useCallback(
		async (params: {
			polygon: GeoJSON.Feature
			phenomenon: string
			fromDate: string
			toDate: string
			method: 'idw' | 'kriging'
			hourFrom: number
			hourTo: number
			variogramModel: VariogramModel
			logTransform: boolean
		}) => {
			setInterpolationLoading(true)
			setInterpolationError(null)
			setInterpolationGrid(null)
			setInterpolationResult(null)

			try {
				const coords = (params.polygon.geometry as GeoJSON.Polygon).coordinates[0]
				const lngs = coords.map((c) => c[0])
				const lats = coords.map((c) => c[1])
				const minLng = Math.min(...lngs)
				const maxLng = Math.max(...lngs)
				const minLat = Math.min(...lats)
				const maxLat = Math.max(...lats)
				const bbox: [number, number, number, number] = [minLng, minLat, maxLng, maxLat]

				const query = new URLSearchParams({
					phenomenon: params.phenomenon,
					bbox: bbox.join(','),
					exposure: 'outdoor',
					fromDate: new Date(params.fromDate).toISOString(),
					toDate: new Date(params.toDate + 'T23:59:59').toISOString(),
					hourFrom: String(params.hourFrom),
					hourTo: String(params.hourTo),
					numberTimeSteps: '1',
					numClasses: '6',
					gridType: 'hex',
					cellWidth: '1',
					power: '3',
				})

				if (params.method === 'kriging') {
					query.set('variogramModel', params.variogramModel)
					query.set('logTransform', String(params.logTransform))
				}

				const endpoint =
					params.method === 'kriging' ? '/api/statistics/kriging' : '/api/statistics/idw'

				const res = await fetch(`${endpoint}?${query.toString()}`)

				if (!res.ok) {
					const err = await res.json().catch(() => ({ message: 'Unknown error' }))
					throw new Error(err.message ?? `HTTP ${res.status}`)
				}

				const json = await res.json()
				const data = json.data

				const grid: InterpolationGrid = {
					type: 'FeatureCollection',
					features: data.feature_collection.features,
					breaks: data.breaks,
					time_steps: data.time_steps,
					sensorCount: data.sensorCount,
					confidenceLevel: data.confidenceLevel,
					meta: { method: params.method, phenomenon: params.phenomenon },
				}
				setInterpolationGrid(grid)

				const allValues = data.feature_collection.features
					.map((f: any) => f.properties.idwValues?.[0])
					.filter((v: number) => Number.isFinite(v))

				setInterpolationResult({
					method: params.method,
					phenomenon: params.phenomenon,
					sensorCount: data.sensorCount,
					min: data.breaks?.[0] ?? Math.min(...allValues),
					max: data.breaks?.[data.breaks.length - 1] ?? Math.max(...allValues),
					dataSource: 'database',
					confidenceLevel: data.confidenceLevel,
					sensors: [],
				})

				setLastRunBbox(bbox)
				setLastRunPhenomenon(params.phenomenon)

				mapRef.current?.fitBounds(
					[
						[minLng, minLat],
						[maxLng, maxLat],
					],
					{ padding: 60, duration: 800 },
				)
			} catch (e: any) {
				setInterpolationError(e.message ?? 'Interpolation failed')
			} finally {
				setInterpolationLoading(false)
			}
		},
		[],
	)

	const heatmapGeoJSON = useMemo<GeoJSON.FeatureCollection | null>(() => {
		if (!interpolationGrid) return null
		const breaks = interpolationGrid.breaks
		const classify = (value: number) => {
			if (!Number.isFinite(value) || breaks.length < 2) return 0
			for (let i = 0; i < breaks.length - 1; i++) {
				if (value <= breaks[i + 1]) return i / (breaks.length - 2)
			}
			return 1
		}
		return {
			type: 'FeatureCollection',
			features: interpolationGrid.features
				.map((f) => {
					const value = f.properties.idwValues?.[0]
					if (!Number.isFinite(value)) return null
					return {
						type: 'Feature' as const,
						geometry: f.geometry,
						properties: { value, norm: classify(value) },
					}
				})
				.filter(Boolean) as GeoJSON.Feature[],
		}
	}, [interpolationGrid])

	const handleVoiceSearch = () => {
		const SpeechRecognition =
			(window as any).SpeechRecognition || (window as any).webkitSpeechRecognition

		if (!SpeechRecognition) {
			alert('Voice search not supported in this browser. Please use Chrome or Edge.')
			return
		}

		const recognition = new SpeechRecognition()
		recognition.lang = 'en-US'
		recognition.continuous = false
		recognition.interimResults = false

		recognition.onstart = () => setIsListening(true)
		recognition.onend = () => setIsListening(false)
		recognition.onerror = (e: any) => {
			setIsListening(false)
			alert('Voice error: ' + e.error)
		}

		recognition.onresult = async (event: any) => {
			const transcript = event.results[0][0].transcript
			const cleanTranscript = transcript.replace(/[.!?,]$/g, '').trim()
			const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(cleanTranscript)}&format=json&limit=1`

			try {
				const res = await fetch(url, { headers: { 'Accept-Language': 'en' } })
				const data = await res.json()

				if (data && data.length > 0) {
					const lng = parseFloat(data[0].lon)
					const lat = parseFloat(data[0].lat)
					const placeName = data[0].display_name

					mapRef.current?.flyTo({ center: [lng, lat], zoom: 11, duration: 2000 })

					const offset = 0.05
					const polygon: GeoJSON.Feature = {
						type: 'Feature',
						properties: { name: placeName },
						geometry: {
							type: 'Polygon',
							coordinates: [
								[
									[lng - offset, lat - offset],
									[lng + offset, lat - offset],
									[lng + offset, lat + offset],
									[lng - offset, lat + offset],
									[lng - offset, lat - offset],
								],
							],
						},
					}

					setDrawnPolygon(polygon)
					setShowPanel(true)
					alert(`Found: ${placeName}\nDrawing area around it...`)
				} else {
					alert(`Could not find location: "${cleanTranscript}"`)
				}
			} catch (err) {
				alert('Error searching for location: ' + err)
			}
		}

		recognition.start()
	}

	const deviceNamePopup = useMemo(
		() =>
			new maplibregl.Popup({
				closeButton: false,
				closeOnClick: false,
				closeOnMove: true,
				anchor: 'left',
				offset: [15, 0],
			}),
		[],
	)

	function calculateLabelPositions(length: number): string[] {
		const positions: string[] = []
		for (let i = length - 1; i >= 0; i--) {
			const position =
				i === length - 1 ? '95%' : `${((i / (length - 1)) * 100).toFixed(0)}%`
			positions.push(position)
		}
		return positions
	}

	const legendLabels = () => {
		const values =
			//@ts-ignore
			phenomenonLayers[selectedPheno.slug].paint['circle-color'].slice(3)
		const numbers = values.filter((v: number | string) => typeof v === 'number')
		const colors = values.filter((v: number | string) => typeof v === 'string')
		const positions = calculateLabelPositions(numbers.length)
		const legend: LegendValue[] = []
		const length = numbers.length
		for (let i = 0; i < length; i++) {
			const legendObj: LegendValue = {
				value: numbers[i],
				color: colors[i],
				position: positions[i],
			}
			legend.push(legendObj)
		}
		return legend
	}

	const onMapClick = async (e: MapLayerMouseEvent) => {
		if (drawingActive) return
		if (e.features && e.features.length > 0) {
			const feature = e.features[0]
			const map = e.target
			const coordinates = (feature.geometry as Point).coordinates as [number, number]

			if (
				feature.layer?.id === 'phenomenon-layer' ||
				feature.layer?.id === 'devices-symbol-layer'
			) {
				map.flyTo({
					center: coordinates,
					zoom: Math.max(map.getZoom(), 14),
					animate: true,
					speed: 1.6,
					essential: true,
				})
				void navigate(`/explore/${feature.properties?.id}?${searchParams.toString()}`)
			}

			if (feature.layer?.id === 'devices-clusters-layer') {
				const zoom = await (
					map.getSource(feature.source) as maplibregl.GeoJSONSource
				).getClusterExpansionZoom(feature.properties?.cluster_id)
				map.easeTo({ center: coordinates, zoom: zoom, duration: 200, essential: true })
			}
		}
	}

	const handleMouseMove = useCallback(
		(e: MapLayerMouseEvent) => {
			if (drawingActive) return
			if (e.features && e.features.length > 0) {
				e.target.getCanvas().style.cursor = 'pointer'
				const feature = e.features[0]
				if (feature.layer.id !== 'devices-symbol-layer' || feature.id === undefined)
					return
				if (hoveredFeatureId)
					e.target.setFeatureState(
						{ source: 'osem-devices', id: hoveredFeatureId },
						{ hover: false },
					)
				setHoveredFeatureId(feature.id)
				e.target.setFeatureState(
					{ source: 'osem-devices', id: feature.id },
					{ hover: true },
				)
				const coordinates = (feature.geometry as Point).coordinates.slice()
				while (Math.abs(e.lngLat.lng - coordinates[0]) > 180) {
					coordinates[0] += e.lngLat.lng > coordinates[0] ? 360 : -360
				}
				deviceNamePopup
					.setLngLat(coordinates as LngLatLike)
					.setHTML(feature.properties.name)
					.addTo(e.target)
			} else {
				e.target.getCanvas().style.cursor = ''
			}
		},
		[hoveredFeatureId, drawingActive],
	)

	const handleMouseLeave = useCallback(
		(e: MapLayerMouseEvent) => {
			deviceNamePopup.remove()
			if (hoveredFeatureId) {
				e.target.setFeatureState(
					{ source: 'osem-devices', id: hoveredFeatureId },
					{ hover: false },
				)
			}
			setHoveredFeatureId(null)
		},
		[hoveredFeatureId],
	)

	const { deviceId } = useParams()
	var deviceLoc: any
	let selectedDevice: any
	if (deviceId) {
		selectedDevice = (devices as any).features.find(
			(device: any) => device.properties.id === deviceId,
		)
		deviceLoc = [selectedDevice?.properties.latitude, selectedDevice?.properties.longitude]
	}

	const selectedDeviceId = selectedDevice?.properties.id

	const deviceLayerFilter: FilterSpecification = selectedDeviceId
		? ['all', ['!', ['has', 'point_count']], ['!=', ['get', 'id'], selectedDeviceId]]
		: ['!', ['has', 'point_count']]

	const buildLayerFromPheno = () => defaultLayer

	const loadImageIfNotExists = async (map: MapInstance, id: string, url: string) => {
		if (!map.getImage(id)) {
			const imgResponse = await map.loadImage(url)
			map.addImage(id, imgResponse.data)
		}
	}

	const handleMapLoad = async (e: MapLibreEvent) => {
		const map = e.target
		await Promise.allSettled([
			loadImageIfNotExists(map, 'osem-device-active', '/img/device_marker_active.png'),
			loadImageIfNotExists(map, 'osem-device-inactive', '/img/device_marker_inactive.png'),
			loadImageIfNotExists(map, 'osem-device-old', '/img/device_marker_old.png'),
			loadImageIfNotExists(map, 'osem-mobile-active', '/img/mobile_marker_active.png'),
			loadImageIfNotExists(map, 'osem-mobile-inactive', '/img/mobile_marker_inactive.png'),
			loadImageIfNotExists(map, 'osem-mobile-old', '/img/mobile_marker_old.png'),
		])
	}

	const interpolationLegend = useMemo(() => {
		if (!interpolationGrid) return null
		const breaks = interpolationGrid.breaks
		if (!breaks || breaks.length < 2) return null
		return breaks.map((value) => ({
			value: Math.round(value * 10) / 10,
		}))
	}, [interpolationGrid])

	return (
		<div className="h-full w-full">
			<MapProvider>
				<Header
					devices={devices}
					drawingActive={drawingActive}
					onDrawClick={handleDrawClick}
					onVoiceClick={handleVoiceSearch}
					isListening={isListening}
				/>

				{selectedPheno && (
					<Legend title={selectedPheno.label.item[0].text} values={legendLabels()} />
				)}

				{/* Interpolation colour legend (choropleth breaks) */}
				{interpolationGrid && interpolationLegend && (
					<div
						style={{
							position: 'absolute',
							bottom: 40,
							left: 16,
							zIndex: 20,
							background: 'rgba(255,255,255,0.95)',
							borderRadius: 12,
							padding: '12px 16px',
							boxShadow: '0 2px 12px rgba(0,0,0,0.15)',
							minWidth: 190,
						}}
					>
						<div style={{ fontWeight: 700, fontSize: 12, marginBottom: 8, color: '#374151', display: 'flex', justifyContent: 'space-between', gap: 8 }}>
							<span>{interpolationGrid.meta.phenomenon} ({interpolationGrid.meta.method.toUpperCase()})</span>
						</div>
						<div style={{
							width: '100%',
							height: 12,
							borderRadius: 6,
							background: 'linear-gradient(to right, rgb(0,0,255), rgb(0,180,255), rgb(0,220,100), rgb(255,200,0), rgb(255,0,0))',
							marginBottom: 4,
						}} />
						<div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#6B7280' }}>
							<span>{interpolationLegend[0]?.value}</span>
							<span>{interpolationLegend[Math.floor(interpolationLegend.length / 2)]?.value}</span>
							<span>{interpolationLegend[interpolationLegend.length - 1]?.value}</span>
						</div>
						{interpolationGrid.meta.method === 'kriging' && interpolationGrid.confidenceLevel && (
							<div style={{ marginTop: 8, fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
								<span style={{
									display: 'inline-block',
									width: 8,
									height: 8,
									borderRadius: '50%',
									background: interpolationGrid.confidenceLevel === 'high' ? '#22c55e' : interpolationGrid.confidenceLevel === 'medium' ? '#f59e0b' : '#ef4444',
								}} />
								<span style={{ color: '#6B7280' }}>
									Confidence: <strong style={{ textTransform: 'capitalize' }}>{interpolationGrid.confidenceLevel}</strong>
								</span>
							</div>
						)}
						<label style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#6B7280', cursor: 'pointer' }}>
							<input
								type="checkbox"
								checked={showLiveOverlay}
								onChange={(e) => setShowLiveOverlay(e.target.checked)}
							/>
							Show live sensors on map
							{liveSensorLoading && showLiveOverlay ? ' (loading…)' : ''}
						</label>
					</div>
				)}

				{/* Error banner */}
				{interpolationError && (
					<div
						style={{
							position: 'absolute',
							top: 80,
							left: '50%',
							transform: 'translateX(-50%)',
							zIndex: 30,
							background: '#fee2e2',
							border: '1px solid #f87171',
							borderRadius: 8,
							padding: '10px 18px',
							fontSize: 13,
							color: '#b91c1c',
						}}
					>
						⚠️ {interpolationError}
					</div>
				)}

				<Map
					interactiveLayerIds={
						selectedPheno
							? ['phenomenon-layer']
							: ['devices-symbol-layer', 'devices-clusters-layer']
					}
					onClick={onMapClick}
					onMouseMove={handleMouseMove}
					onMouseLeave={handleMouseLeave}
					onLoad={handleMapLoad}
					ref={mapRef}
					initialViewState={
						deviceId
							? { latitude: deviceLoc[0], longitude: deviceLoc[1], zoom: 10 }
							: { latitude: 7, longitude: 52, zoom: 2 }
					}
				>
					{!selectedPheno && (
						<Source
							id="osem-devices"
							type="geojson"
							data={filteredDevices as FeatureCollection<Point, Device>}
							promoteId="id"
							cluster={true}
							clusterRadius={64}
							clusterProperties={{
								active: ['+', ['case', ['==', ['get', 'status'], 'active'], 1, 0]],
								inactive: ['+', ['case', ['==', ['get', 'status'], 'inactive'], 1, 0]],
								old: ['+', ['case', ['==', ['get', 'status'], 'old'], 1, 0]],
							}}
							clusterMinPoints={5}
						>
							<Layer
								type="circle"
								id="devices-clusters-layer"
								source="osem-clusters"
								filter={['has', 'point_count']}
								paint={{
									'circle-radius': [
										'case',
										['>=', ['get', 'point_count'], 1000], 25,
										['>=', ['get', 'point_count'], 100], 14,
										10,
									],
									'circle-color': 'transparent',
									'circle-stroke-width': [
										'case',
										['>=', ['get', 'point_count'], 1000], 12,
										['>=', ['get', 'point_count'], 100], 6,
										4,
									],
									'circle-stroke-color': '#4EAF47',
								}}
							/>
							<Layer
								type="symbol"
								id="cluster-count-layer"
								source="osem-devices"
								filter={['has', 'point_count']}
								layout={{
									'text-field': ['get', 'point_count'],
									'text-size': [
										'case',
										['>=', ['get', 'point_count'], 1000], 14,
										['>=', ['get', 'point_count'], 100], 12,
										10,
									],
								}}
								paint={{ 'text-color': '#000' }}
							/>
							<Layer
								type="symbol"
								id="devices-symbol-layer"
								source="osem-devices"
								filter={deviceLayerFilter}
								layout={{
									'icon-image': [
										'case',
										['==', ['get', 'status'], 'active'],
										['case', ['==', ['get', 'exposure'], 'mobile'], 'osem-mobile-active', 'osem-device-active'],
										['==', ['get', 'status'], 'inactive'],
										['case', ['==', ['get', 'exposure'], 'mobile'], 'osem-mobile-inactive', 'osem-device-inactive'],
										['case', ['==', ['get', 'exposure'], 'mobile'], 'osem-mobile-old', 'osem-device-old'],
									],
									'icon-size': 1,
									'icon-allow-overlap': true,
								}}
								paint={{
									'icon-opacity': [
										'case',
										['boolean', ['feature-state', 'hover'], false],
										1,
										0.9,
									],
								}}
							/>
						</Source>
					)}

					{selectedPheno && (
						<Source
							id="osem-data"
							type="geojson"
							data={filteredData as FeatureCollection<Point, Device>}
							cluster={false}
						>
							<Layer {...(phenomenonLayers[selectedPheno.slug] ?? buildLayerFromPheno())} />
						</Source>
					)}

					{selectedDevice && deviceId && (
						<BoxMarker
							key={`device-${selectedDevice.properties.id}`}
							longitude={selectedDevice.geometry.coordinates[0]}
							latitude={selectedDevice.geometry.coordinates[1]}
							device={selectedDevice.properties as Device}
						/>
					)}

					{drawingActive && (
						<DrawControl
							onPolygonComplete={(polygon) => {
								setDrawnPolygon(polygon)
								setShowPanel(true)
							}}
							onPolygonDelete={() => {
								setDrawnPolygon(null)
								setShowPanel(false)
								setInterpolationGrid(null)
								setInterpolationResult(null)
							}}
						/>
					)}

					{drawnPolygon && !drawingActive && (
						<Source id="voice-polygon" type="geojson" data={drawnPolygon as any}>
							<Layer
								id="voice-polygon-fill"
								type="fill"
								paint={{ 'fill-color': '#4EAF47', 'fill-opacity': 0.2 }}
							/>
							<Layer
								id="voice-polygon-line"
								type="line"
								paint={{ 'line-color': '#4EAF47', 'line-width': 2 }}
							/>
						</Source>
					)}

					{/* Interpolation visualization - Jonas's choropleth grid cells */}
					{heatmapGeoJSON && (
						<Source id="interpolation-grid" type="geojson" data={heatmapGeoJSON}>
							<Layer
								id="interpolation-fill"
								type="fill"
								paint={{
									'fill-color': [
										'interpolate',
										['linear'],
										['get', 'norm'],
										0,    'rgb(0,0,255)',
										0.25, 'rgb(0,180,255)',
										0.5,  'rgb(0,220,100)',
										0.75, 'rgb(255,200,0)',
										1,    'rgb(255,0,0)',
									],
									'fill-opacity': interpolationGrid?.confidenceLevel === 'low' ? 0.35 : 0.6,
								}}
							/>
							<Layer
								id="interpolation-outline"
								type="line"
								paint={{ 'line-color': '#ffffff', 'line-width': 0.5, 'line-opacity': 0.4 }}
							/>
						</Source>
					)}

					{/* Live openSenseMap sensor overlay - display only, never used in calculation */}
					{showLiveOverlay && liveSensorData && (
						<Source id="live-sensor-overlay" type="geojson" data={liveSensorData}>
							<Layer
								id="live-sensor-points"
								type="circle"
								paint={{
									'circle-radius': 6,
									'circle-color': '#111827',
									'circle-stroke-width': 2,
									'circle-stroke-color': '#ffffff',
									'circle-opacity': 0.9,
								}}
							/>
						</Source>
					)}

					{showPanel && (
						<InterpolationPanel
							polygon={drawnPolygon}
							onClose={() => {
								setShowPanel(false)
								setDrawingActive(false)
								setDrawnPolygon(null)
								setInterpolationGrid(null)
								setInterpolationError(null)
								setInterpolationResult(null)
							}}
							onRunInterpolation={handleRunInterpolation}
							isLoading={interpolationLoading}
							interpolationResult={interpolationResult}
							onRunAgain={() => setInterpolationResult(null)}
						/>
					)}

					<div className="pointer-events-none absolute inset-0 z-10">
						<div className="pointer-events-auto">
							<Outlet />
						</div>
					</div>
				</Map>
			</MapProvider>
		</div>
	)
}
