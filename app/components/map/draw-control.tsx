import { useEffect, useRef } from 'react'
import { useMap } from 'react-map-gl/maplibre'
import MapboxDraw from '@mapbox/mapbox-gl-draw'
import '@mapbox/mapbox-gl-draw/dist/mapbox-gl-draw.css'

interface DrawControlProps {
  onPolygonComplete: (polygon: GeoJSON.Feature) => void
  onPolygonDelete: () => void
}

export default function DrawControl({ onPolygonComplete, onPolygonDelete }: DrawControlProps) {
  const { current: map } = useMap()
  const drawRef = useRef<MapboxDraw | null>(null)

  useEffect(() => {
    if (!map) return

    const draw = new MapboxDraw({
      displayControlsDefault: false,
      controls: {
        polygon: true,
        trash: true,
      },
      defaultMode: 'draw_polygon',
    })

    drawRef.current = draw
    map.getMap().addControl(draw as any)

    const onCreate = (e: any) => {
      if (e.features.length > 0) {
        onPolygonComplete(e.features[0])
      }
    }

    const onDelete = () => {
      onPolygonDelete()
    }

    map.getMap().on('draw.create', onCreate)
    map.getMap().on('draw.update', onCreate)
    map.getMap().on('draw.delete', onDelete)

    return () => {
      map.getMap().off('draw.create', onCreate)
      map.getMap().off('draw.update', onCreate)
      map.getMap().off('draw.delete', onDelete)
      map.getMap().removeControl(draw as any)
    }
  }, [map])

  return null
} 