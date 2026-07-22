import { type LoaderFunctionArgs } from 'react-router'
import area from '@turf/area'
import bboxPolygon from '@turf/bbox-polygon'
import { findMatchingSensors } from '~/db/models/sensor.server'
import { aggregateMeasurements } from '~/db/models/measurement.aggregate.server'
import { kriging_compute } from '~/services/kriging-service.server'
import { parseIdwQuery } from '~/lib/api-schemas/idw-query-schema'
import { StandardResponse } from '~/lib/responses'
import { type BoxesDataQueryParams } from '~/lib/api-schemas/boxes-data-query-schema'



export async function loader({ request }: LoaderFunctionArgs) {
  try {
    const validatedParameters = await parseIdwQuery(request);
    const boundingBoxCoordinates = validatedParameters.bbox as [number, number, number, number];
    const boundingBoxPolygon = bboxPolygon(boundingBoxCoordinates);
    const requestedAreaSquareKm = area(boundingBoxPolygon) / 1e6;
    const gridDensityRatio = requestedAreaSquareKm / validatedParameters.cellWidth;

    if (gridDensityRatio > 2500) {
      return StandardResponse.unprocessableContent(
        'Der angeforderte Bereich ist für die angegebene Zellenbreite zu groß. Bitte verkleinern Sie den Bereich oder vergrößern Sie die Zellenbreite.',
      );
    }

    let sensorFetchResult;
    try {
      const sensorQueryParams = {
        phenomenon: validatedParameters.phenomenon,
        exposure: validatedParameters.exposure,
      } as BoxesDataQueryParams;
      
      sensorFetchResult = await findMatchingSensors(
        sensorQueryParams,
        boundingBoxCoordinates,
      );
    } catch (sensorFetchError) {
      if (sensorFetchError instanceof Response) {
        return sensorFetchError;
      }
      throw sensorFetchError;
    }

    const sensorMetadataMap = sensorFetchResult.sensorsMap;
    const activeSensorIds = sensorFetchResult.sensorIds;

    console.log('[kriging] findMatchingSensors returned', activeSensorIds.length, 'sensor IDs for phenomenon:', validatedParameters.phenomenon);

    const aggregatedMeasurementRows = await aggregateMeasurements(
      activeSensorIds,
      validatedParameters.fromDate,
      validatedParameters.toDate,
      validatedParameters.numberTimeSteps,
      validatedParameters.hourFrom,
      validatedParameters.hourTo,
    );

    if (aggregatedMeasurementRows.length === 0) {
      return StandardResponse.notFound('Für die angegebenen Parameter wurden keine Messwerte gefunden.');
    }

    const uniqueSensorCountWithData = new Set(
      aggregatedMeasurementRows.map((row) => row.sensor_id)
    ).size;

    const computedGridData = kriging_compute({
      rows: aggregatedMeasurementRows,
      sensor_maps: sensorMetadataMap,
      grid_type: validatedParameters.gridType,
      grid_size: validatedParameters.cellWidth,
      bbox: boundingBoxCoordinates,
      cellWidth: validatedParameters.cellWidth,
      power: validatedParameters.power,
      numberTimeSteps: validatedParameters.numberTimeSteps,
      fromDate: validatedParameters.fromDate,
      toDate: validatedParameters.toDate,
      numClass: validatedParameters.numClasses,
      variogramModel: validatedParameters.variogramModel,
      logTransform: validatedParameters.logTransform,
    });

    const phenomenonUnit = Object.values(sensorMetadataMap)[0]?.unit ?? '';

    return Response.json({
      code: 'success',
      data: {
        ...computedGridData,
        sensorCount: uniqueSensorCountWithData,
        unit: phenomenonUnit,
      }
    });

  } catch (globalLoaderError) {
    console.error("Kritischer Fehler im Loader bei der Vorbereitung der Kriging-Interpolation:", globalLoaderError);
    throw globalLoaderError;
  }
}