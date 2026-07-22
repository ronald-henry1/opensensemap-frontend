/* eslint-disable @typescript-eslint/no-unused-vars */
import { type FeatureCollection, type Point, type Polygon } from 'geojson'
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
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import centroid from '@turf/centroid'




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





interface IdwResult {
	breaks: number[]
	feature_collection: GeoJSON.FeatureCollection<GeoJSON.Polygon, { idwValues: number[] }>
	time_steps: string[]
	confidenceLevel?: 'high' | 'medium' | 'low' | null
	sensorCount?: number
	unit?: string
}


function valueToColor(value: number, min: number, max: number): string {
  try {
    let normalizedRatio = 0.5;

    if (max !== min) {
      const rawRatio = (value - min) / (max - min);
      normalizedRatio = Math.max(0, Math.min(1, rawRatio));
    }

    const colorStops = [
      [0, 0, 200],
      [0, 200, 255],
      [255, 160, 0],
      [220, 0, 0]
    ] as const;

    const totalSegments = colorStops.length - 1;
    const segmentPosition = normalizedRatio * totalSegments;
    const currentSegmentIndex = Math.min(Math.floor(segmentPosition), colorStops.length - 2);
    const segmentInterpolationFactor = segmentPosition - currentSegmentIndex;

    const startColor = colorStops[currentSegmentIndex];
    const endColor = colorStops[currentSegmentIndex + 1];

    const redComponent = Math.round(startColor[0] + segmentInterpolationFactor * (endColor[0] - startColor[0]));
    const greenComponent = Math.round(startColor[1] + segmentInterpolationFactor * (endColor[1] - startColor[1]));
    const blueComponent = Math.round(startColor[2] + segmentInterpolationFactor * (endColor[2] - startColor[2]));

    return `rgb(${redComponent},${greenComponent},${blueComponent})`;
  } catch (error) {
    console.error("Fehler bei der Farbberechnung für den Wert:", value, error);
    return "rgb(0,0,0)";
  }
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

	const [interpolationResult, setInterpolationResult] = useState<IdwResult | null>(null)
	const [interpolationMeta, setInterpolationMeta] = useState<{ phenomenon: string; method: string; unit: string } | null>(null)
	const [interpolationLoading, setInterpolationLoading] = useState(false)
	const [interpolationError, setInterpolationError] = useState<string | null>(null)
	const [interpolationSensorCount, setInterpolationSensorCount] = useState<number | null>(null)
	const selectedStep = 0 

	const handleDrawClick = () => {
		setDrawingActive(!drawingActive)
		if (drawingActive) {
			setShowPanel(false)
			setDrawnPolygon(null)
			setInterpolationResult(null)
			setInterpolationError(null)
			setInterpolationSensorCount(null)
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
			variogramModel: 'spherical' | 'exponential' | 'gaussian'
			logTransform: boolean
		}) => {
			setInterpolationLoading(true);
			setInterpolationError(null);
			setInterpolationResult(null);

			try {
				if (!params.polygon || !params.polygon.geometry) {
					throw new Error("Invalid polygon geometry provided.");
				}

				const polygonGeometry = params.polygon.geometry as GeoJSON.Polygon;
				const outerRingCoordinates = polygonGeometry.coordinates[0];
				
				const longitudeValues = outerRingCoordinates.map((coordinate) => coordinate[0]);
				const latitudeValues = outerRingCoordinates.map((coordinate) => coordinate[1]);
				
				const minimumLongitude = Math.min(...longitudeValues);
				const minimumLatitude = Math.min(...latitudeValues);
				const maximumLongitude = Math.max(...longitudeValues);
				const maximumLatitude = Math.max(...latitudeValues);

				const meanLatitudeRadians = ((minimumLatitude + maximumLatitude) / 2) * (Math.PI / 180);
				const boundingBoxWidthKm = (maximumLongitude - minimumLongitude) * Math.cos(meanLatitudeRadians) * 111.32;
				const boundingBoxHeightKm = (maximumLatitude - minimumLatitude) * 110.57;
				const boundingBoxAreaKm2 = boundingBoxWidthKm * boundingBoxHeightKm;
				
				const calculatedCellWidth = Math.max(0.1, Math.min(20, Math.sqrt(boundingBoxAreaKm2 / (400 * 0.866))));

				const fromDateIsoString = new Date(params.fromDate).toISOString();
				const toDatePlusOneDay = new Date(new Date(params.toDate).getTime() + 24 * 60 * 60 * 1000);
				const currentDateTime = new Date();
				
				let targetToDate = toDatePlusOneDay;
				if (toDatePlusOneDay > currentDateTime) {
					targetToDate = currentDateTime;
				}
				const toDateIsoString = targetToDate.toISOString();

				const urlSearchParameters = new URLSearchParams({
					phenomenon: params.phenomenon,
					bbox: [minimumLongitude, minimumLatitude, maximumLongitude, maximumLatitude].join(','),
					fromDate: fromDateIsoString,
					toDate: toDateIsoString,
					cellWidth: calculatedCellWidth.toFixed(4),
					hourFrom: String(params.hourFrom),
					hourTo: String(params.hourTo),
					variogramModel: params.variogramModel,
					logTransform: String(params.logTransform),
				});

				let apiEndpointPath = 'idw';
				if (params.method === 'kriging') {
					apiEndpointPath = 'kriging';
				}

				let apiResponse;
				try {
					apiResponse = await fetch(`/api/statistics/${apiEndpointPath}?${urlSearchParameters.toString()}`);
				} catch (networkError: any) {
					throw new Error(`Network request failed: ${networkError.message}`);
				}

				if (!apiResponse.ok) {
					let errorResponseData;
					try {
						errorResponseData = await apiResponse.json();
					} catch (jsonParseError) {
						errorResponseData = { error: 'Unknown error' };
					}
					
					const errorMessage = errorResponseData.error ?? errorResponseData.message ?? `HTTP ${apiResponse.status}`;
					throw new Error(errorMessage);
				}

				const responseData = await apiResponse.json();
				setInterpolationResult(responseData.data as IdwResult);
				setInterpolationMeta({ phenomenon: params.phenomenon, method: params.method, unit: responseData.data.unit ?? '' });
				setInterpolationSensorCount(responseData.data.sensorCount ?? null);

				if (mapRef.current) {
					mapRef.current.fitBounds(
						[
							[minimumLongitude, minimumLatitude],
							[maximumLongitude, maximumLatitude],
						],
						{ padding: 60, duration: 800 },
					);
				}
			} catch (interpolationError: any) {
				const finalErrorMessage = interpolationError.message ?? 'Interpolation failed';
				setInterpolationError(finalErrorMessage);
			} finally {
				setInterpolationLoading(false);
			}
		},
		[],
	)

	const interpolationGeoJSON = useMemo<FeatureCollection<Polygon> | null>(() => {
	try {
		if (!interpolationResult) {
		return null;
		}

		const { breaks, feature_collection } = interpolationResult;
		const minimumBreakValue = breaks[0];
		const maximumBreakValue = breaks[breaks.length - 1];

		const featuresWithStepValue = feature_collection.features.map((gridFeature) => {
		const stepValue = gridFeature.properties.idwValues?.[selectedStep];
		return { gridFeature, stepValue };
		});

		const featuresWithFiniteValues = featuresWithStepValue.filter((item) => {
		return Number.isFinite(item.stepValue);
		});

		const spatiallyFilteredFeatures = featuresWithFiniteValues.filter(({ gridFeature }) => {
		if (!drawnPolygon) {
			return true;
		}
		if (drawnPolygon.geometry.type !== 'Polygon') {
			return true;
		}
		
		const featureCentroid = centroid(gridFeature as any);
		return booleanPointInPolygon(featureCentroid, drawnPolygon as any);
		});

		const styledGeoJsonFeatures = spatiallyFilteredFeatures.map(({ gridFeature, stepValue }) => {
		const calculatedFillColor = valueToColor(stepValue!, minimumBreakValue, maximumBreakValue);
		
		return {
			type: 'Feature' as const,
			geometry: gridFeature.geometry,
			properties: { 
			value: stepValue, 
			fillColor: calculatedFillColor 
			},
		};
		});

		return {
		type: 'FeatureCollection',
		features: styledGeoJsonFeatures,
		};
		
	} catch (error) {
		console.error("Fehler bei der Berechnung des Interpolation-GeoJSONs:", error);
		return null;
	}
	}, [interpolationResult, selectedStep, drawnPolygon])

	const handleVoiceSearch = () => {
	try {
		const SpeechRecognition =
		(window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

		if (!SpeechRecognition) {
		alert('Die Sprachsuche wird in diesem Browser nicht unterstützt. Bitte verwenden Sie Chrome oder Edge.');
		return;
		}

		const speechRecognitionInstance = new SpeechRecognition();
		speechRecognitionInstance.lang = 'en-US';
		speechRecognitionInstance.continuous = false;
		speechRecognitionInstance.interimResults = false;

		speechRecognitionInstance.onstart = () => {
		setIsListening(true);
		};

		speechRecognitionInstance.onend = () => {
		setIsListening(false);
		};

		speechRecognitionInstance.onerror = (speechRecognitionError: any) => {
		setIsListening(false);
		alert('Voice error: ' + speechRecognitionError.error);
		};

		speechRecognitionInstance.onresult = async (recognitionEvent: any) => {
		try {
			const spokenTranscript = recognitionEvent.results[0][0].transcript;
			const cleanedTranscript = spokenTranscript.replace(/[.!?,]$/g, '').trim();
			const nominatimSearchUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
			cleanedTranscript,
			)}&format=json&limit=1`;

			const apiResponse = await fetch(nominatimSearchUrl, {
			headers: { 'Accept-Language': 'en' },
			});

			if (!apiResponse.ok) {
			throw new Error(`HTTP status error: ${apiResponse.status}`);
			}

			const locationSearchResults = await apiResponse.json();

			if (locationSearchResults && locationSearchResults.length > 0) {
			const matchedLocationData = locationSearchResults[0];
			const targetLongitude = parseFloat(matchedLocationData.lon);
			const targetLatitude = parseFloat(matchedLocationData.lat);
			const locationDisplayName = matchedLocationData.display_name;

			mapRef.current?.flyTo({
				center: [targetLongitude, targetLatitude],
				zoom: 11,
				duration: 2000,
			});

			const boundingBoxOffset = 0.05;
			const generatedBoundingPolygon: GeoJSON.Feature = {
				type: 'Feature',
				properties: { name: locationDisplayName },
				geometry: {
				type: 'Polygon',
				coordinates: [
					[
					[targetLongitude - boundingBoxOffset, targetLatitude - boundingBoxOffset],
					[targetLongitude + boundingBoxOffset, targetLatitude - boundingBoxOffset],
					[targetLongitude + boundingBoxOffset, targetLatitude + boundingBoxOffset],
					[targetLongitude - boundingBoxOffset, targetLatitude + boundingBoxOffset],
					[targetLongitude - boundingBoxOffset, targetLatitude - boundingBoxOffset],
					],
				],
				},
			};

			setDrawnPolygon(generatedBoundingPolygon);
			setShowPanel(true);
			alert(`Found: ${locationDisplayName}\nDrawing area around it...`);
			} else {
			alert(`Konnte den Ort nicht finden "${cleanedTranscript}"`);
			}
		} catch (locationSearchError: any) {
			console.error("Fehler bei der Geolokalisierung über Spracheingabe:", locationSearchError);
			alert('Fehler bei der Suche nach dem Standort: ' + locationSearchError.message);
		}
		};

		speechRecognitionInstance.start();
	} catch (initializationError) {
		console.error("Kritischer Fehler bei der Initialisierung der Spracherkennung:", initializationError);
	}
	};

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

	const interpolationLegend = useMemo(() => {
	try {
		if (!interpolationResult) {
		return null;
		}

		const { breaks } = interpolationResult;
		const minimumBreakValue = breaks[0];
		const maximumBreakValue = breaks[breaks.length - 1];

		const formattedLegendItems = breaks.map((breakpointValue) => {
		const roundedValue = Math.round(breakpointValue * 10) / 10;
		const assignedColor = valueToColor(breakpointValue, minimumBreakValue, maximumBreakValue);
	
		return {
			value: roundedValue,
			color: assignedColor,
		};
		});

		return formattedLegendItems;
	} catch (error) {
		console.error("Fehler bei der Generierung der Interpolations-Legende:", error);
		return null;
	}
	}, [interpolationResult])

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

				{interpolationResult && interpolationLegend && (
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
						<div style={{ fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
							{interpolationMeta?.phenomenon} ({interpolationMeta?.method.toUpperCase()})
						</div>
						{interpolationResult?.confidenceLevel && (
							<div style={{ marginBottom: 6 }}>
								{{
									high:   <span style={{ fontSize: 11, background: '#dcfce7', color: '#166534', borderRadius: 4, padding: '1px 6px' }}>Confidence: High</span>,
									medium: <span style={{ fontSize: 11, background: '#fef9c3', color: '#854d0e', borderRadius: 4, padding: '1px 6px' }}>Confidence: Medium</span>,
									low:    <span style={{ fontSize: 11, background: '#fee2e2', color: '#991b1b', borderRadius: 4, padding: '1px 6px' }}>Confidence: Low — sparse data</span>,
								}[interpolationResult.confidenceLevel]}
							</div>
						)}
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
								<span style={{ fontSize: 12 }}>{item.value} {interpolationMeta?.unit ?? ''}</span>
							</div>
						))}
					</div>
				)}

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
						 Running interpolation…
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
						 {interpolationError}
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

					{interpolationGeoJSON && (
						<Source id="interpolation-grid" type="geojson" data={interpolationGeoJSON}>
							<Layer
								id="interpolation-fill"
								type="fill"
								paint={{
									'fill-color': ['get', 'fillColor'],
									'fill-opacity': 0.7,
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
								setInterpolationResult(null)
								setInterpolationError(null)
								setInterpolationSensorCount(null)
							}}
							onRunInterpolation={handleRunInterpolation}
							usedSensorCount={interpolationSensorCount}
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