import { useState, useEffect } from 'react'

interface InterpolationPanelProps {
  polygon: GeoJSON.Feature | null
  onClose: () => void
  onRunInterpolation: (params: {
    polygon: GeoJSON.Feature
    phenomenon: string
    fromDate: string
    toDate: string
    method: 'idw' | 'kriging'
    hourFrom: number
    hourTo: number
  }) => void
}

export default function InterpolationPanel({
  polygon,
  onClose,
  onRunInterpolation,
}: InterpolationPanelProps) {
  const [phenomenon, setPhenomenon] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [hourFrom, setHourFrom] = useState(0)
  const [hourTo, setHourTo] = useState(24)
  const [method, setMethod] = useState<'idw' | 'kriging'>('idw')
  const [phenomena, setPhenomena] = useState<{ title: string; count: number }[]>([])
  const [deviceCount, setDeviceCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [showKrigingInfo, setShowKrigingInfo] = useState(false)
  const [showIdwInfo, setShowIdwInfo] = useState(false)
  const [showPhenomenaChart, setShowPhenomenaChart] = useState(false)

  const today = new Date().toISOString().slice(0, 10)

  useEffect(() => {
    if (!polygon) return
    setLoading(true)
    const polygonParam = encodeURIComponent(JSON.stringify(polygon))
    fetch(`/api/interpolation?polygon=${polygonParam}`)
      .then((res) => res.json())
      .then((data) => {
        setPhenomena(data.phenomena ?? [])
        setDeviceCount(data.deviceCount ?? 0)
        if (data.phenomena?.length > 0) {
          setPhenomenon(data.phenomena[0].title)
        }
      })
      .catch(() => {
        setPhenomena([])
        setDeviceCount(0)
      })
      .finally(() => setLoading(false))
  }, [polygon])

  if (!polygon) return null

  const handleRun = () => {
    if (!fromDate || !toDate) {
      alert('Please select a date range')
      return
    }
    if (!phenomenon) {
      alert('Please select a phenomenon')
      return
    }
    onRunInterpolation({
      polygon,
      phenomenon,
      fromDate,
      toDate,
      method,
      hourFrom,
      hourTo,
    })
  }

  const maxCount = phenomena.length > 0 ? phenomena[0].count : 1
  const pad = (h: number) => String(h).padStart(2, '0')

  return (
    <div
      className="absolute top-20 right-4 z-50 rounded-xl bg-white shadow-xl border border-gray-200 p-5 overflow-y-auto"
      style={{ width: '320px', maxHeight: 'calc(100vh - 120px)' }}
    >
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-800">Interpolation</h2>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl font-bold">x</button>
      </div>

      {loading ? (
        <div className="text-sm text-gray-500 mb-3">🔍 Scanning area for sensors...</div>
      ) : (
        <div className={`text-sm mb-3 px-3 py-2 rounded-lg ${deviceCount === 0 ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}>
          {deviceCount === 0
            ? '⚠️ No sensors found in this area. Try drawing a larger area.'
            : `✅ Found ${deviceCount} sensor station${deviceCount === 1 ? '' : 's'} in this area`}
        </div>
      )}

      <div className="space-y-4">

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-sm font-medium text-gray-700">Phenomenon</label>
            {phenomena.length > 0 && (
              <button
                onClick={() => setShowPhenomenaChart(!showPhenomenaChart)}
                className="text-xs text-blue-500 hover:underline"
              >
                {showPhenomenaChart ? 'Hide chart' : '📊 Show sensor counts'}
              </button>
            )}
          </div>

          {loading ? (
            <div className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-400">
              Loading phenomena...
            </div>
          ) : phenomena.length === 0 ? (
            <div className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-400">
              No phenomena available
            </div>
          ) : (
            <select
              value={phenomenon}
              onChange={(e) => setPhenomenon(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
            >
              {phenomena.map((p) => (
                <option key={p.title} value={p.title}>
                  {p.title} ({p.count} sensors)
                </option>
              ))}
            </select>
          )}

          {showPhenomenaChart && phenomena.length > 0 && (
            <div className="mt-3 space-y-1 bg-gray-50 rounded-lg p-3">
              <p className="text-xs font-medium text-gray-500 mb-2">Sensors per phenomenon</p>
              {phenomena.slice(0, 8).map((p) => (
                <div
                  key={p.title}
                  className="cursor-pointer group"
                  onClick={() => setPhenomenon(p.title)}
                >
                  <div className="flex items-center justify-between text-xs mb-0.5">
                    <span className={`truncate max-w-[180px] ${phenomenon === p.title ? 'font-bold text-green-700' : 'text-gray-600'}`}>
                      {p.title}
                    </span>
                    <span className="text-gray-400 ml-1">{p.count}</span>
                  </div>
                  <div className="w-full bg-gray-200 rounded-full h-1.5">
                    <div
                      className={`h-1.5 rounded-full transition-all ${phenomenon === p.title ? 'bg-green-500' : 'bg-blue-300 group-hover:bg-blue-400'}`}
                      style={{ width: `${(p.count / maxCount) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
              {phenomena.length > 8 && (
                <p className="text-xs text-gray-400 mt-1">
                  +{phenomena.length - 8} more in the dropdown above
                </p>
              )}
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">From</label>
          <input
            type="date"
            value={fromDate}
            max={today}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">To</label>
          <input
            type="date"
            value={toDate}
            max={today}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
          />
        </div>

        {/* ── Tageszeit-Filter ── */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="block text-sm font-medium text-gray-700">Time of day</label>
            <span className="text-xs font-medium text-gray-600">
              {pad(hourFrom)}:00 – {pad(hourTo)}:00
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={24}
            value={hourFrom}
            onChange={(e) => setHourFrom(Math.min(Number(e.target.value), hourTo - 1))}
            className="w-full accent-green-600"
          />
          <input
            type="range"
            min={0}
            max={24}
            value={hourTo}
            onChange={(e) => setHourTo(Math.max(Number(e.target.value), hourFrom + 1))}
            className="w-full accent-green-600"
          />
          <p className="text-xs text-gray-400 mt-1">
            Only measurements within this daily window are used (00–24 = whole day).
          </p>
        </div>

        {/* ── Methode wählen (Dropdown statt Checkbox) ── */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Method</label>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as 'idw' | 'kriging')}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
          >
            <option value="idw">IDW (Inverse Distance Weighting)</option>
            <option value="kriging">Kriging (Ordinary)</option>
          </select>

          <div className="mt-2">
            <button
              onClick={() => setShowIdwInfo(!showIdwInfo)}
              className="text-xs text-blue-500 hover:underline flex items-center gap-1"
            >
              ℹ️ What is IDW?
            </button>
            {showIdwInfo && (
              <div className="mt-1 text-xs text-gray-600 bg-blue-50 p-2 rounded">
                <strong>IDW (Inverse Distance Weighting)</strong> estimates
                values at unknown locations by averaging nearby sensor
                readings — closer sensors have more influence. Fast and
                simple, but does not model spatial structure.
              </div>
            )}
          </div>

          <div className="mt-2">
            <button
              onClick={() => setShowKrigingInfo(!showKrigingInfo)}
              className="text-xs text-blue-500 hover:underline flex items-center gap-1"
            >
              ℹ️ What is Kriging?
            </button>
            {showKrigingInfo && (
              <div className="mt-1 text-xs text-gray-600 bg-green-50 p-2 rounded">
                <strong>Kriging</strong> fits a spatial model (variogram) to
                the sensor readings before interpolating, so it accounts for
                how values correlate over distance. Usually smoother and more
                statistically grounded than IDW, but heavier to compute.
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-2 pt-2">
          <button
            onClick={handleRun}
            disabled={loading || deviceCount === 0}
            className="flex-1 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white font-medium py-2 px-4 rounded-lg text-sm transition-colors"
          >
            Run Interpolation
          </button>
          <button
            onClick={onClose}
            className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-2 px-4 rounded-lg text-sm transition-colors"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}