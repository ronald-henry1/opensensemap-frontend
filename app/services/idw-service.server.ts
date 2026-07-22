import { type FeatureCollection, type Polygon } from 'geojson'
import { point } from '@turf/helpers'
import centroid from '@turf/centroid'
import distance from '@turf/distance'
import hexGrid from '@turf/hex-grid'
import squareGrid from '@turf/square-grid'
import triangleGrid from '@turf/triangle-grid'
import { type AggregatedBucket } from '~/db/models/measurement.aggregate.server'
import { quantile } from 'simple-statistics'
import { cleanControlPoints, type ControlPoint } from './control-points.server'

const grid_definition = {
    hex: hexGrid,
    square: squareGrid,
    triangle: triangleGrid
}

type Sensor_meta_data = {
  lat: number
  lon: number
}

type Options_sensors = {
    rows: AggregatedBucket[],
    sensor_maps: Record<string, Sensor_meta_data>,
    grid_type: 'hex' | 'square' | 'triangle',
    grid_size: number,
    bbox: [number, number, number, number],
    cellWidth: number,
    power: number,
    numberTimeSteps: number,
    numClass: number,
    fromDate: Date,
    toDate: Date
}

export function idw_compute(options: Options_sensors) {
  try {
    const gridFeatureCollection = grid_definition[options.grid_type](
      options.bbox,
      options.cellWidth,
      { units: 'kilometers' },
    );

    const gridCentroids = gridFeatureCollection.features.map((feature) => {
      return centroid(feature);
    });

    for (const gridFeature of gridFeatureCollection.features) {
      const propertyContainer = gridFeature.properties as any;
      propertyContainer.idwValues = [];
    }

    const rowsByBucketMap = new Map<number, AggregatedBucket[]>();
    for (const sensorDataRow of options.rows) {
      const bucketRowsList = rowsByBucketMap.get(sensorDataRow.bucket) || [];
      bucketRowsList.push(sensorDataRow);
      rowsByBucketMap.set(sensorDataRow.bucket, bucketRowsList);
    }

    const collectedObservationValues: number[] = [];
    const timeStepDurationInMs = (options.toDate.getTime() - options.fromDate.getTime()) / options.numberTimeSteps;
    const formattedTimeSteps: string[] = [];

    for (let timeStepIndex = 0; timeStepIndex < options.numberTimeSteps; timeStepIndex++) {
      const currentBucketIndex = timeStepIndex + 1;
      const rowsInCurrentBucket = rowsByBucketMap.get(currentBucketIndex) ?? [];

      const unfilteredControlPoints: ControlPoint[] = [];
      for (const row of rowsInCurrentBucket) {
        const sensorMetadata = options.sensor_maps[row.sensor_id];
        
        if (!sensorMetadata) {
          continue;
        }

        const sensorValue = Number(row.avg);
        
        if (isNaN(sensorValue)) {
          continue;
        }

        unfilteredControlPoints.push({ 
          x: sensorMetadata.lon, 
          y: sensorMetadata.lat, 
          v: sensorValue 
        });
      }

      const cleanedControlPoints = cleanControlPoints(unfilteredControlPoints);
      for (const controlPoint of cleanedControlPoints) {
        collectedObservationValues.push(controlPoint.v);
      }

      const turfControlPoints = cleanedControlPoints.map((pointData) => {
        return point([pointData.x, pointData.y], { value: pointData.v });
      });

      for (let centroidIndex = 0; centroidIndex < gridCentroids.length; centroidIndex++) {
        try {
          let weightedValueSum = 0;
          let weightSum = 0;
          let exactMatchValue: number | null = null;

          for (const controlPoint of turfControlPoints) {
            const distanceToControlPoint = distance(gridCentroids[centroidIndex], controlPoint, { units: 'kilometers' });
            
            if (distanceToControlPoint === 0) {
              exactMatchValue = controlPoint.properties!.value;
              break;
            }

            const inverseDistanceWeight = 1 / Math.pow(distanceToControlPoint, options.power);
            weightSum = weightSum + inverseDistanceWeight;
            weightedValueSum = weightedValueSum + inverseDistanceWeight * controlPoint.properties!.value;
          }

          let interpolatedValue: number;
          if (exactMatchValue !== null) {
            interpolatedValue = exactMatchValue;
          } else if (turfControlPoints.length > 0) {
            interpolatedValue = weightedValueSum / weightSum;
          } else {
            interpolatedValue = NaN;
          }

          const targetFeatureProperties = gridFeatureCollection.features[centroidIndex].properties as any;
          targetFeatureProperties.idwValues.push(interpolatedValue);

        } catch (innerIdwError) {
          console.error(`Warnung: Fehler bei IDW-Berechnung für Grid Zentrum ${centroidIndex} in Zeitschritt ${timeStepIndex}:`, innerIdwError);
          const targetFeatureProperties = gridFeatureCollection.features[centroidIndex].properties as any;
          targetFeatureProperties.idwValues.push(NaN);
        }
      }

      const currentStepMiddleMs = options.fromDate.getTime() + (timeStepDurationInMs * timeStepIndex) + (timeStepDurationInMs / 2);
      formattedTimeSteps.push(new Date(currentStepMiddleMs).toISOString());
    }

    const classificationBreaks: number[] = [];
    if (collectedObservationValues.length > 0) {
      for (let classIndex = 0; classIndex < options.numClass; classIndex++) {
        classificationBreaks.push(quantile(collectedObservationValues, classIndex / (options.numClass - 1)));
      }
    }

    return {
      breaks: classificationBreaks,
      feature_collection: gridFeatureCollection as FeatureCollection<Polygon, { idwValues: number[] }>,
      time_steps: formattedTimeSteps
    };

  } catch (error) {
    console.error("Kritischer Abbruch bei der Ausführung von idw_compute:", error);
    throw error;
  }
}