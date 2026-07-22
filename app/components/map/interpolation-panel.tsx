import { useState, useEffect } from 'react'

type VariogramModel = 'spherical' | 'exponential' | 'gaussian'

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
    variogramModel: VariogramModel
    logTransform: boolean
  }) => void
  usedSensorCount?: number | null
}


export default function InterpolationPanel({
  polygon,
  onClose,
  onRunInterpolation,
  usedSensorCount,
}: InterpolationPanelProps) {
  const [phenomenon, setPhenomenon] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [hourFrom, setHourFrom] = useState(0)
  const [hourTo, setHourTo] = useState(24)
  const [method, setMethod] = useState<'idw' | 'kriging'>('idw')
  const [variogramModel, setVariogramModel] = useState<VariogramModel>('spherical')
  const [logTransform, setLogTransform] = useState(false)
  const [phenomena, setPhenomena] = useState<{ title: string; count: number }[]>([])
  const [deviceCount, setDeviceCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [showKrigingInfo, setShowKrigingInfo] = useState(false)
  const [showIdwInfo, setShowIdwInfo] = useState(false)
  const [showPhenomenaChart, setShowPhenomenaChart] = useState(false)
  const [showKrigingAdvanced, setShowKrigingAdvanced] = useState(false)

  const currentDateIsoString = new Date().toISOString().slice(0, 10)

  useEffect(() => {
    if (!polygon) {
      return;
    }

    const fetchSensorDataForPolygon = async () => {
      try {
        setLoading(true);
        const encodedPolygonString = encodeURIComponent(JSON.stringify(polygon));
        const apiResponse = await fetch(`/api/interpolation?polygon=${encodedPolygonString}`);
        
        if (!apiResponse.ok) {
          throw new Error(`API lieferte Statuscode ${apiResponse.status}`);
        }

        const fetchedInterpolationData = await apiResponse.json();

        setPhenomena(fetchedInterpolationData.phenomena ?? []);
        setDeviceCount(fetchedInterpolationData.deviceCount ?? 0);

        if (fetchedInterpolationData.phenomena?.length > 0) {
          setPhenomenon(fetchedInterpolationData.phenomena[0].title);
        }
      } catch (error) {
        console.error("Fehler beim Abrufen der Sensordaten für das ausgewählte Polygon:", error);
        setPhenomena([]);
        setDeviceCount(0);
      } finally {
        setLoading(false);
      }
    };

    fetchSensorDataForPolygon();
  }, [polygon])

  if (!polygon) {
    return null;
  }

  const handleRun = () => {
    try {
      if (!fromDate || !toDate) {
        alert('Please select a date range');
        return;
      }
      if (!phenomenon) {
        alert('Please select a phenomenon');
        return;
      }
      
      onRunInterpolation({
        polygon,
        phenomenon,
        fromDate,
        toDate,
        method,
        hourFrom,
        hourTo,
        variogramModel,
        logTransform,
      });
    } catch (error) {
      console.error("Fehler beim Ausführen der Interpolation im Panel-Handler:", error);
      alert("An unexpected error occurred while processing the interpolation request.");
    }
  }

  const maximumSensorCount = phenomena.length > 0 ? phenomena[0].count : 1;
  
  const formatHourPadding = (hourValue: number) => {
    try {
      return String(hourValue).padStart(2, '0');
    } catch (error) {
      console.error("Fehler beim Formatieren der Stunden-Anzeige:", error);
      return "00";
    }
  }

  return (
    <div
      className="absolute top-20 right-4 z-50 rounded-xl bg-white shadow-xl border border-gray-200 flex flex-col"
      style={{ width: '320px', maxHeight: 'calc(100vh - 120px)' }}
    >
      <div className="flex items-center justify-between px-5 pt-5 pb-4">
        <h2 className="text-lg font-semibold text-gray-800">Interpolation</h2>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl font-bold">x</button>
      </div>

      <div className="overflow-y-auto flex-1 px-5">
        {loading ? (
          <div className="text-sm text-gray-500 mb-3">Scanning area for sensors...</div>
        ) : (
          <div className={`text-sm mb-3 px-3 py-2 rounded-lg ${deviceCount === 0 ? 'bg-red-50 text-red-600' : 'bg-green-50 text-green-700'}`}>
            {deviceCount === 0
              ? 'No sensors found in this area. Try drawing a larger area.'
              : `Found ${deviceCount} sensor station${deviceCount === 1 ? '' : 's'} in this area`}
          </div>
        )}

        <div className="space-y-4 pb-2">

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-sm font-medium text-gray-700">Phenomenon</label>
              {phenomena.length > 0 && (
                <button
                  onClick={() => setShowPhenomenaChart(!showPhenomenaChart)}
                  className="text-xs text-blue-500 hover:underline"
                >
                  {showPhenomenaChart ? 'Hide chart' : 'Show sensor counts'}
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
                {phenomena.map((phenomenonItem) => (
                  <option key={phenomenonItem.title} value={phenomenonItem.title}>
                    {phenomenonItem.title} ({phenomenonItem.count} sensors)
                  </option>
                ))}
              </select>
            )}

            {showPhenomenaChart && phenomena.length > 0 && (
              <div className="mt-3 space-y-1 bg-gray-50 rounded-lg p-3">
                <p className="text-xs font-medium text-gray-500 mb-2">Sensors per phenomenon</p>
                {phenomena.slice(0, 8).map((phenomenonItem) => (
                  <div
                    key={phenomenonItem.title}
                    className="cursor-pointer group"
                    onClick={() => setPhenomenon(phenomenonItem.title)}
                  >
                    <div className="flex items-center justify-between text-xs mb-0.5">
                      <span className={`truncate max-w-[180px] ${phenomenon === phenomenonItem.title ? 'font-bold text-green-700' : 'text-gray-600'}`}>
                        {phenomenonItem.title}
                      </span>
                      <span className="text-gray-400 ml-1">{phenomenonItem.count}</span>
                    </div>
                    <div className="w-full bg-gray-200 rounded-full h-1.5">
                      <div
                        className={`h-1.5 rounded-full transition-all ${phenomenon === phenomenonItem.title ? 'bg-green-500' : 'bg-blue-300 group-hover:bg-blue-400'}`}
                        style={{ width: `${(phenomenonItem.count / maximumSensorCount) * 100}%` }}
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
              max={currentDateIsoString}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">To</label>
            <input
              type="date"
              value={toDate}
              max={currentDateIsoString}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Time of day</label>
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <div className="text-xs text-gray-500 mb-1">From</div>
                <select
                  value={hourFrom}
                  onChange={(e) => setHourFrom(Math.min(Number(e.target.value), hourTo - 1))}
                  className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {Array.from({ length: 24 }, (_, hourIndex) => (
                    <option key={hourIndex} value={hourIndex}>{formatHourPadding(hourIndex)}:00</option>
                  ))}
                </select>
              </div>
              <div className="text-gray-400 mt-4">-</div>
              <div className="flex-1">
                <div className="text-xs text-gray-500 mb-1">To</div>
                <select
                  value={hourTo}
                  onChange={(e) => setHourTo(Math.max(Number(e.target.value), hourFrom + 1))}
                  className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {Array.from({ length: 24 }, (_, hourIndex) => hourIndex + 1).map((hourValue) => (
                    <option key={hourValue} value={hourValue}>{formatHourPadding(hourValue)}:00</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="mt-2 relative h-2 bg-gray-200 rounded-full overflow-hidden">
              <div
                className="absolute h-full bg-blue-400 rounded-full"
                style={{
                  left: `${(hourFrom / 24) * 100}%`,
                  width: `${((hourTo - hourFrom) / 24) * 100}%`,
                }}
              />
            </div>
            <div className="flex justify-between text-xs text-gray-400 mt-0.5">
              <span>00:00</span>
              <span>06:00</span>
              <span>12:00</span>
              <span>18:00</span>
              <span>24:00</span>
            </div>
            {hourFrom === 0 && hourTo === 24 && (
              <p className="text-xs text-gray-400 mt-1">Whole day (no filter)</p>
            )}
          </div>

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
                What is IDW?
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
                What is Kriging?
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

            {method === 'kriging' && (
              <div className="mt-3">
                <button
                  onClick={() => setShowKrigingAdvanced(!showKrigingAdvanced)}
                  className="flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"
                >
                  <span>{showKrigingAdvanced ? 'v' : '>'}</span>
                  Advanced options
                </button>

                {showKrigingAdvanced && (
                  <div className="mt-2 border border-indigo-100 rounded-lg p-3 bg-indigo-50 space-y-4">

                    <div>
                      <p className="text-xs font-semibold text-gray-600 mb-2">Variogram model</p>
                      <div className="space-y-1.5">
                        {[
                          { value: 'spherical', label: 'Spherical', hint: 'Default. Reaches sill at finite range.' },
                          { value: 'exponential', label: 'Exponential', hint: 'Approaches sill asymptotically. Good for irregular sensor data.' },
                          { value: 'gaussian', label: 'Gaussian', hint: 'Very smooth transitions. Use for highly continuous fields.' },
                        ].map((variogramOption) => (
                          <label key={variogramOption.value} className="flex items-start gap-2 cursor-pointer">
                            <input
                              type="radio"
                              name="variogramModel"
                              value={variogramOption.value}
                              checked={variogramModel === variogramOption.value}
                              onChange={() => setVariogramModel(variogramOption.value as VariogramModel)}
                              className="mt-0.5 accent-indigo-600"
                            />
                            <div>
                              <span className="text-xs font-medium text-gray-700">{variogramOption.label}</span>
                              <span className="text-xs text-gray-400"> - {variogramOption.hint}</span>
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        id="logTransform"
                        checked={logTransform}
                        onChange={(e) => setLogTransform(e.target.checked)}
                        className="mt-0.5 accent-indigo-600"
                      />
                      <label htmlFor="logTransform" className="cursor-pointer">
                        <span className="text-xs font-medium text-gray-700">Log-normal transform</span>
                        <p className="text-xs text-gray-400 mt-0.5">
                          Recommended for right-skewed data (PM2.5, NO2, precipitation). Values must be &gt; 0.
                        </p>
                      </label>
                    </div>

                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="px-5 pb-5 pt-3 border-t border-gray-100 space-y-2">
        {usedSensorCount != null && (
          <div className="text-xs px-3 py-2 rounded-lg bg-blue-50 text-blue-700">
            <strong>{usedSensorCount}</strong> sensor{usedSensorCount === 1 ? '' : 's'} provided data for this interpolation
          </div>
        )}
        <div className="flex gap-2">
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