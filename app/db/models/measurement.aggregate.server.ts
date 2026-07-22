import { pg } from '~/db.server'

export type AggregatedBucket = {
  sensor_id: string, bucket: number, avg: number
}

export async function aggregateMeasurements(
  sensorIds: string[],
  fromDate: Date,
  toDate: Date,
  numTimeSteps: number,
  hourFrom: number = 0,
  hourTo: number = 24,
): Promise<AggregatedBucket[]> {
  const applyHourFilter = !(hourFrom === 0 && hourTo === 24);

  console.log('[aggregateMeasurements] params:', {
    sensorCount: sensorIds.length,
    fromDate: fromDate.toISOString(),
    toDate: toDate.toISOString(),
    numTimeSteps,
    hourFrom,
    hourTo,
    applyHourFilter,
  });

  const hourFilterClause = applyHourFilter
    ? `AND extract(hour from measure.time) >= $5
       AND extract(hour from measure.time) <  $6`
    : '';

  const params: (string[] | string | number)[] = [
    sensorIds,
    fromDate.toISOString(),
    toDate.toISOString(),
    numTimeSteps,
  ];

  if (applyHourFilter) {
    params.push(hourFrom, hourTo);
  }

  const perRows = await pg.unsafe(
    `SELECT measure.sensor_id,
            width_bucket(
              extract(epoch from measure.time),
              extract(epoch from $2::timestamptz),
              extract(epoch from $3::timestamptz),
              $4::int
            ) AS bucket,
            avg(measure.value) AS avg
     FROM measurement measure
     WHERE measure.sensor_id = ANY($1::text[])
       AND measure.time >= $2 AND measure.time < $3
       ${hourFilterClause}
     GROUP BY measure.sensor_id, bucket
     ORDER BY bucket, measure.sensor_id`,
    params,
  );

  const result = perRows as unknown as AggregatedBucket[];
  console.log('[aggregateMeasurements] sensors with data:', new Set(result.map(r => r.sensor_id)).size, '/', sensorIds.length);
  return result;
}