/* eslint-disable @typescript-eslint/no-unused-vars */
import { type FeatureCollection, type Point } from 'geojson'
import { useState, useRef, useCallback, useMemo } from 'react'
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

// ─── Types ────────────────────────────────────────────────────────────────────

interface InterpolationGrid {
	type: 'FeatureCollection'
	features: Array<{
		type: 'Feature'
		geometry: { type: 'Point'; coordinates: [number, number] }
		properties: { value: number }
	}>
	meta: { min: number; max: number; phenomenon: string; method: string }
}

// ─── Helper: value → colour (blue → green → yellow → red) ────────────────────

function valueToColor(value: number, min: number, max: number): string {
	const ratio = max === min ? 0.5 : (value - min) / (max - min)
	const r = Math.round(ratio < 0.5 ? ratio * 2 * 255 : 255)
	const g = Math.round(ratio < 0.5 ? 255 : (1 - ratio) * 2 * 255)
	const b = Math.round((1 - ratio) * 80)
	return `rgb(${r},${g},${b})`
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

	// ─── Interpolation state ───────────────────────────────────────────────────
	const [interpolationGrid, setInterpolationGrid] = useState<InterpolationGrid | null>(null)
	const [interpolationLoading, setInterpolationLoading] = useState(false)
	const [interpolationError, setInterpolationError] = useState<string | null>(null)

	const handleDrawClick = () => {
		setDrawingActive(!drawingActive)
		if (drawingActive) {
			setShowPanel(false)
			setDrawnPolygon(null)
			setInterpolationGrid(null)
			setInterpolationError(null)
		}
	}

	// ─── Run interpolation ─────────────────────────────────────────────────────
	const handleRunInterpolation = useCallback(
		async (params: {
			polygon: GeoJSON.Feature
			phenomenon: string
			fromDate: string
			toDate: string
			method: 'idw' | 'kriging'
		}) => {
			setInterpolationLoading(true)
			setInterpolationError(null)
			setInterpolationGrid(null)

			try {
				const res = await fetch('/api/interpolation', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(params),
				})

				if (!res.ok) {
					const err = await res.json().catch(() => ({ error: 'Unknown error' }))
					throw new Error(err.error ?? `HTTP ${res.status}`)
				}

				const grid = (await res.json()) as InterpolationGrid
				setInterpolationGrid(grid)

				// Fly map to polygon bounds
				if (params.polygon.geometry.type === 'Polygon') {
					const coords = params.polygon.geometry.coordinates[0]
					const lngs = coords.map((c) => c[0])
					const lats = coords.map((c) => c[1])
					mapRef.current?.fitBounds(
						[
							[Math.min(...lngs), Math.min(...lats)],
							[Math.max(...lngs), Math.max(...lats)],
						],
						{ padding: 60, duration: 800 },
					)
				}
			} catch (e: any) {
				setInterpolationError(e.message ?? 'Interpolation failed')
			} finally {
				setInterpolationLoading(false)
			}
		},
		[],
	)

	// ─── Build heatmap GeoJSON from grid ──────────────────────────────────────
	const heatmapGeoJSON = useMemo<GeoJSON.FeatureCollection<Point> | null>(() => {
		if (!interpolationGrid) return null
		return {
			type: 'FeatureCollection',
			features: interpolationGrid.features.map((f) => ({
				type: 'Feature',
				geometry: f.geometry,
				properties: {
					value: f.properties.value,
					// normalised 0–1 for MapLibre interpolation expressions
					norm:
						interpolationGrid.meta.max === interpolationGrid.meta.min
							? 0.5
							: (f.properties.value - interpolationGrid.meta.min) /
								(interpolationGrid.meta.max - interpolationGrid.meta.min),
				},
			})),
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
			const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
				cleanTranscript,
			)}&format=json&limit=1`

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
				if (
					feature.layer.id !== 'devices-symbol-layer' ||
					feature.id === undefined
				)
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

	// ─── Interpolation legend values ──────────────────────────────────────────
	const interpolationLegend = useMemo(() => {
		if (!interpolationGrid) return null
		const { min, max } = interpolationGrid.meta
		const steps = 5
		return Array.from({ length: steps }, (_, i) => {
			const value = min + (i / (steps - 1)) * (max - min)
			return { value: Math.round(value * 10) / 10, color: valueToColor(value, min, max) }
		})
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

				{/* ── Interpolation colour legend ── */}
				{interpolationGrid && interpolationLegend && (
					<div
						style={{
							position: 'absolute',
							bottom: 40,
							left: 16,
							zIndex: 20,
							background: 'rgba(255,255,255,0.92)',
							borderRadius: 10,
							padding: '10px 14px',
							boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
							minWidth: 160,
						}}
					>
						<div style={{ fontWeight: 600, fontSize: 12, marginBottom: 6 }}>
							{interpolationGrid.meta.phenomenon} ({interpolationGrid.meta.method.toUpperCase()})
						</div>
						{[...interpolationLegend].reverse().map((item, i) => (
							<div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
								<div
									style={{
										width: 18,
										height: 18,
										borderRadius: 3,
										background: item.color,
										flexShrink: 0,
									}}
								/>
								<span style={{ fontSize: 12 }}>{item.value} °C</span>
							</div>
						))}
					</div>
				)}

				{/* ── Loading / error overlay ── */}
				{interpolationLoading && (
					<div
						style={{
							position: 'absolute',
							top: '50%',
							left: '50%',
							transform: 'translate(-50%, -50%)',
							zIndex: 30,
							background: 'rgba(255,255,255,0.95)',
							borderRadius: 12,
							padding: '18px 28px',
							boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
							fontSize: 15,
							fontWeight: 500,
						}}
					>
						⏳ Running interpolation…
					</div>
				)}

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
										['>=', ['get', 'point_count'], 1000],
										25,
										['>=', ['get', 'point_count'], 100],
										14,
										10,
									],
									'circle-color': 'transparent',
									'circle-stroke-width': [
										'case',
										['>=', ['get', 'point_count'], 1000],
										12,
										['>=', ['get', 'point_count'], 100],
										6,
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
										['>=', ['get', 'point_count'], 1000],
										14,
										['>=', ['get', 'point_count'], 100],
										12,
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
										[
											'case',
											['==', ['get', 'exposure'], 'mobile'],
											'osem-mobile-active',
											'osem-device-active',
										],
										['==', ['get', 'status'], 'inactive'],
										[
											'case',
											['==', ['get', 'exposure'], 'mobile'],
											'osem-mobile-inactive',
											'osem-device-inactive',
										],
										[
											'case',
											['==', ['get', 'exposure'], 'mobile'],
											'osem-mobile-old',
											'osem-device-old',
										],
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

					{/* ── Interpolation heatmap layer ── */}
					{heatmapGeoJSON && (
						<Source id="interpolation-grid" type="geojson" data={heatmapGeoJSON}>
							<Layer
								id="interpolation-heatmap"
								type="heatmap"
								paint={{
									'heatmap-weight': ['get', 'norm'],
									'heatmap-intensity': 1.5,
									'heatmap-radius': 30,
									'heatmap-opacity': 0.75,
									'heatmap-color': [
										'interpolate',
										['linear'],
										['heatmap-density'],
										0, 'rgba(0,0,255,0)',
										0.2, 'rgb(0,100,255)',
										0.4, 'rgb(0,220,100)',
										0.6, 'rgb(255,220,0)',
										0.8, 'rgb(255,120,0)',
										1, 'rgb(220,0,0)',
									],
								}}
							/>
							{/* Dot layer so individual sensor points are visible on zoom */}
							<Layer
								id="interpolation-points"
								type="circle"
								paint={{
									'circle-radius': 4,
									'circle-color': [
										'interpolate',
										['linear'],
										['get', 'norm'],
										0, 'rgb(0,100,255)',
										0.5, 'rgb(0,220,100)',
										1, 'rgb(220,0,0)',
									],
									'circle-stroke-width': 1,
									'circle-stroke-color': '#fff',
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
							}}
							onRunInterpolation={handleRunInterpolation}
							isLoading={interpolationLoading}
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