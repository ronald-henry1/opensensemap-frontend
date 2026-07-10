import { type FeatureCollection, type Polygon } from 'geojson'
import centroid from '@turf/centroid'
import hexGrid from '@turf/hex-grid'
import squareGrid from '@turf/square-grid'
import triangleGrid from '@turf/triangle-grid'
import { type AggregatedBucket } from '~/db/models/measurement.aggregate.server'
import { quantile } from 'simple-statistics'
import { cleanControlPoints, type ControlPoint, kmDist } from './control-points.server'

const grid_definition = {
  hex: hexGrid,
  square: squareGrid,
  triangle: triangleGrid,
}

type Sensor_meta_data = { lat: number; lon: number }
export type VariogramModel = 'spherical' | 'exponential' | 'gaussian'

type Options_sensors = {
  rows: AggregatedBucket[]
  sensor_maps: Record<string, Sensor_meta_data>
  grid_type: 'hex' | 'square' | 'triangle'
  grid_size: number
  bbox: [number, number, number, number]
  cellWidth: number
  power: number
  numberTimeSteps: number
  numClass: number
  fromDate: Date
  toDate: Date
  variogramModel: VariogramModel
  logTransform: boolean
}

const k_neighbors = 16

function variogramGamma(h: number, nugget: number, sill: number, range: number, model: VariogramModel): number {
  try {
    const lagDistance = h;
    const totalSill = nugget + sill;

    if (lagDistance <= 0) {
      return 0;
    }

    switch (model) {
      case 'spherical': {
        if (lagDistance >= range) {
          return totalSill;
        }
        
        const distanceToRangeRatio = lagDistance / range; 
        const sphericalComponent = 1.5 * distanceToRangeRatio - 0.5 * Math.pow(distanceToRangeRatio, 3);
        
        return nugget + sill * sphericalComponent;
      }

      case 'exponential': {
        const exponentialExponent = (-3 * lagDistance) / range;
        return nugget + sill * (1 - Math.exp(exponentialExponent));
      }

      case 'gaussian': {
        const gaussianExponent = (-3 * Math.pow(lagDistance, 2)) / Math.pow(range, 2);
        return nugget + sill * (1 - Math.exp(gaussianExponent));
      }

      default: {
        throw new Error(`Ununterstütztes Variogramm Modell: "${model}"`);
      }
    }
  } catch (error) {
    console.error(`Fehler in variogramGamma bei Parametern h: ${h}, nugget: ${nugget}, sill: ${sill}, range: ${range}, model: ${model}.`, error);
    throw error; 
  }
}

function fitVariogram(pts: ControlPoint[], model: VariogramModel) {
  try {
    const variogramPairs: { h: number; g: number }[] = [];
    let maximumLagDistance = 0;

    for (let i = 0; i < pts.length; i++) {
      const pointA = pts[i];

      for (let j = i + 1; j < pts.length; j++) {
        const pointB = pts[j];
        const lagDistance = kmDist(pointA.x, pointA.y, pointB.x, pointB.y);
        const semivariance = 0.5 * Math.pow(pointA.v - pointB.v, 2);
        
        variogramPairs.push({ h: lagDistance, g: semivariance });

        if (lagDistance > maximumLagDistance) {
          maximumLagDistance = lagDistance;
        }
      }
    }

    const totalPointsCount = pts.length;
    if (totalPointsCount === 0) {
      throw new Error("Berechnung nicht möglich: Die Liste der Kontrollpunkte ist leer.");
    }

    const meanValue = pts.reduce((sum, point) => sum + point.v, 0) / totalPointsCount;
    const varianceValue = pts.reduce((sum, point) => sum + Math.pow(point.v - meanValue, 2), 0) / totalPointsCount;
    const initialSillEstimate = varianceValue > 0 ? varianceValue : 1;

    const numberOfBins = 12;
    const binWidth = (maximumLagDistance / numberOfBins) || 1;
    const binSemivarianceSums = new Array(numberOfBins).fill(0);
    const binPairCounts = new Array(numberOfBins).fill(0);

    for (const pair of variogramPairs) {
      let binIndex = Math.floor(pair.h / binWidth);
      
      if (binIndex >= numberOfBins) {
        binIndex = numberOfBins - 1;
      }
      
      binSemivarianceSums[binIndex] += pair.g;
      binPairCounts[binIndex]++;
    }

    const empiricalPoints: { h: number; g: number }[] = [];
    for (let binIndex = 0; binIndex < numberOfBins; binIndex++) {
      if (binPairCounts[binIndex] > 0) {
        const middleOfBinDistance = (binIndex + 0.5) * binWidth;
        const averageSemivariance = binSemivarianceSums[binIndex] / binPairCounts[binIndex];
        
        empiricalPoints.push({ 
          h: middleOfBinDistance, 
          g: averageSemivariance 
        });
      }
    }
    
    const filteredEmpiricalPoints = empiricalPoints.length > 3 
      ? empiricalPoints.slice(1) 
      : empiricalPoints;

    let bestFitParameters = { 
      nugget: 0, 
      sill: initialSillEstimate, 
      range: maximumLagDistance || 1, 
      err: Infinity 
    };

    const candidateRanges = [0.8, 1.0, 1.25, 1.5].map((scaleFactor) => {
      return Math.max(scaleFactor * maximumLagDistance, 1e-6);
    });
    const candidateNuggets = [0, 0.1 * initialSillEstimate, 0.2 * initialSillEstimate, 0.3 * initialSillEstimate];

    for (const currentRange of candidateRanges) {
      for (const currentNugget of candidateNuggets) {
        const currentSill = Math.max(initialSillEstimate - currentNugget, 1e-6);
        let totalSquaredError = 0;

        for (const empiricalPoint of filteredEmpiricalPoints) {
          const estimatedGamma = variogramGamma(
            empiricalPoint.h, 
            currentNugget, 
            currentSill, 
            currentRange, 
            model
          );
          totalSquaredError += Math.pow(estimatedGamma - empiricalPoint.g, 2);
        }

        if (totalSquaredError < bestFitParameters.err) {
          bestFitParameters = { 
            nugget: currentNugget, 
            sill: currentSill, 
            range: currentRange, 
            err: totalSquaredError 
          };
        }
      }
    }

    return bestFitParameters;

  } catch (error) {
    console.error(`Fehler in fitVariogram bei der Verarbeitung von ${pts?.length || 0} Punkten für das Modell "${model}":`, error);
    throw error;
  }
}

function invert(A: number[][]): number[][] | null {
  try {
    const matrixSize = A.length;

    if (matrixSize === 0) {
      return null;
    }

    const augmentedMatrix = A.map((row, rowIndex) => {
      const identityRow = Array.from({ length: matrixSize }, (_, k) => {
        return k === rowIndex ? 1 : 0;
      });
      return [...row, ...identityRow];
    });

    const totalColumns = 2 * matrixSize;

    for (let currentColumn = 0; currentColumn < matrixSize; currentColumn++) {
      let pivotRowIndex = currentColumn;

      for (let rowIndex = currentColumn + 1; rowIndex < matrixSize; rowIndex++) {
        const currentElementMagnitude = Math.abs(augmentedMatrix[rowIndex][currentColumn]);
        const pivotElementMagnitude = Math.abs(augmentedMatrix[pivotRowIndex][currentColumn]);

        if (currentElementMagnitude > pivotElementMagnitude) {
          pivotRowIndex = rowIndex;
        }
      }

      if (Math.abs(augmentedMatrix[pivotRowIndex][currentColumn]) < 1e-12) {
        return null;
      }

      if (currentColumn !== pivotRowIndex) {
        const tempRow = augmentedMatrix[currentColumn];
        augmentedMatrix[currentColumn] = augmentedMatrix[pivotRowIndex];
        augmentedMatrix[pivotRowIndex] = tempRow;
      }

      const diagonalValue = augmentedMatrix[currentColumn][currentColumn];
      for (let columnIndex = 0; columnIndex < totalColumns; columnIndex++) {
        augmentedMatrix[currentColumn][columnIndex] /= diagonalValue;
      }

      for (let rowIndex = 0; rowIndex < matrixSize; rowIndex++) {
        if (rowIndex === currentColumn) {
          continue;
        }

        const eliminationFactor = augmentedMatrix[rowIndex][currentColumn];
        for (let columnIndex = 0; columnIndex < totalColumns; columnIndex++) {
          augmentedMatrix[rowIndex][columnIndex] -= eliminationFactor * augmentedMatrix[currentColumn][columnIndex];
        }
      }
    }

    const invertedMatrix = augmentedMatrix.map((row) => {
      return row.slice(matrixSize);
    });

    return invertedMatrix;

  } catch (error) {
    console.error("Kritischer Fehler bei der Matrix-Invertierung im Gauss-Jordan-Verfahren:", error);
    throw error;
  }
}

function localKriging(cx: number, cy: number, cps: ControlPoint[], vgm: { nugget: number; sill: number; range: number }, model: VariogramModel): { est: number; variance: number } {
  try {
    const totalControlPoints = cps.length;
    
    const distancesToTarget = cps.map((point, index) => {
      return { 
        controlPointIndex: index, 
        distance: kmDist(cx, cy, point.x, point.y) 
      };
    });

    for (const distanceInfo of distancesToTarget) {
      if (distanceInfo.distance === 0) {
        return { 
          est: cps[distanceInfo.controlPointIndex].v, 
          variance: 0 
        };
      }
    }

    distancesToTarget.sort((a, b) => {
      return a.distance - b.distance;
    });

    const neighborCount = Math.min(k_neighbors, totalControlPoints);
    const nearestNeighbors = distancesToTarget.slice(0, neighborCount);

    const krigingMatrix: number[][] = [];
    for (let rowIndex = 0; rowIndex < neighborCount; rowIndex++) {
      const matrixRow: number[] = [];
      
      for (let colIndex = 0; colIndex < neighborCount; colIndex++) {
        let lagDistance = 0;
        
        if (rowIndex !== colIndex) {
          const pointA = cps[nearestNeighbors[rowIndex].controlPointIndex];
          const pointB = cps[nearestNeighbors[colIndex].controlPointIndex];
          lagDistance = kmDist(pointA.x, pointA.y, pointB.x, pointB.y);
        }
        
        matrixRow.push(variogramGamma(lagDistance, vgm.nugget, vgm.sill, vgm.range, model));
      }
      
      matrixRow.push(1);
      krigingMatrix.push(matrixRow);
    }

    const lagrangeConstraintRow = new Array(neighborCount).fill(1);
    lagrangeConstraintRow.push(0);
    krigingMatrix.push(lagrangeConstraintRow);

    const invertedKrigingMatrix = invert(krigingMatrix);

    if (!invertedKrigingMatrix) {
      let weightedValueSum = 0;
      let weightSum = 0;
      
      for (let index = 0; index < neighborCount; index++) {
        const neighborDistance = nearestNeighbors[index].distance;
        const inverseDistanceWeight = 1 / (neighborDistance * neighborDistance);
        
        weightedValueSum += inverseDistanceWeight * cps[nearestNeighbors[index].controlPointIndex].v;
        weightSum += inverseDistanceWeight;
      }
      
      let fallbackEstimation = NaN;
      if (weightSum > 0) {
        fallbackEstimation = weightedValueSum / weightSum;
      }
      
      return { 
        est: fallbackEstimation, 
        variance: NaN 
      };
    }

    const rightHandSideVector: number[] = nearestNeighbors.map((neighbor) => {
      return variogramGamma(neighbor.distance, vgm.nugget, vgm.sill, vgm.range, model);
    });
    rightHandSideVector.push(1);

    const krigingWeights: number[] = new Array(neighborCount);
    for (let rowIndex = 0; rowIndex < neighborCount; rowIndex++) {
      let accumulatedWeight = 0;
      
      for (let colIndex = 0; colIndex <= neighborCount; colIndex++) {
        accumulatedWeight += invertedKrigingMatrix[rowIndex][colIndex] * rightHandSideVector[colIndex];
      }
      
      krigingWeights[rowIndex] = accumulatedWeight;
    }

    let estimatedValue = 0;
    for (let index = 0; index < neighborCount; index++) {
      estimatedValue += krigingWeights[index] * cps[nearestNeighbors[index].controlPointIndex].v;
    }

    let lagrangeMultiplier = 0;
    for (let colIndex = 0; colIndex <= neighborCount; colIndex++) {
      lagrangeMultiplier += invertedKrigingMatrix[neighborCount][colIndex] * rightHandSideVector[colIndex];
    }

    let calculatedVariance = lagrangeMultiplier;
    for (let index = 0; index < neighborCount; index++) {
      calculatedVariance += krigingWeights[index] * rightHandSideVector[index];
    }

    return { 
      est: estimatedValue, 
      variance: Math.max(0, calculatedVariance) 
    };

  } catch (error) {
    console.error(`Kritischer Fehler in localKriging bei Position (${cx}, ${cy}) mit ${cps?.length || 0} Kontrollpunkten.`, error);
    throw error;
  }
}




export function kriging_compute(options: Options_sensors) {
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
    const collectedKrigingVariances: number[] = [];
    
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

      const transformedControlPoints = options.logTransform
        ? cleanedControlPoints.map((point) => {
            const transformedValue = point.v > 0 ? Math.log(point.v) : 0;
            return { ...point, v: transformedValue };
          })
        : cleanedControlPoints;

      const controlPointsCount = transformedControlPoints.length;
      
      const fittedVariogramModel = controlPointsCount >= 2 
        ? fitVariogram(transformedControlPoints, options.variogramModel) 
        : null;

      for (let centroidIndex = 0; centroidIndex < gridCentroids.length; centroidIndex++) {
        const coordinates = gridCentroids[centroidIndex].geometry.coordinates as number[];
        let estimatedValue: number;

        if (controlPointsCount === 0) {
          estimatedValue = NaN;
        } else if (controlPointsCount === 1) {
          if (options.logTransform) {
            estimatedValue = Math.exp(transformedControlPoints[0].v);
          } else {
            estimatedValue = transformedControlPoints[0].v;
          }
        } else {
          const krigingResult = localKriging(
            coordinates[0], 
            coordinates[1], 
            transformedControlPoints, 
            fittedVariogramModel!, 
            options.variogramModel
          );
          
          if (options.logTransform) {
            estimatedValue = Math.exp(krigingResult.est);
          } else {
            estimatedValue = krigingResult.est;
          }

          if (Number.isFinite(krigingResult.variance)) {
            collectedKrigingVariances.push(krigingResult.variance);
          }
        }

        const targetFeatureProperties = gridFeatureCollection.features[centroidIndex].properties as any;
        targetFeatureProperties.idwValues.push(estimatedValue);
      }

      const currentStepMiddleMs = options.fromDate.getTime() + (timeStepDurationInMs * timeStepIndex) + (timeStepDurationInMs / 2);
      formattedTimeSteps.push(new Date(currentStepMiddleMs).toISOString());
    }

    const classificationBreaks: number[] = [];
    if (collectedObservationValues.length > 0) {
      for (let classIndex = 0; classIndex < options.numClass; classIndex++) {
        const quantileRatio = classIndex / (options.numClass - 1);
        classificationBreaks.push(quantile(collectedObservationValues, quantileRatio));
      }
    }

    let confidenceLevel: 'high' | 'medium' | 'low' | null = null;
    
    if (collectedKrigingVariances.length > 0 && classificationBreaks.length >= 2) {
      const meanVariance = collectedKrigingVariances.reduce((sum, variance) => sum + variance, 0) / collectedKrigingVariances.length;
      const totalValueRange = (classificationBreaks[classificationBreaks.length - 1] - classificationBreaks[0]) || 1;
      
      const coefficientOfVariation = Math.sqrt(meanVariance) / totalValueRange;
      
      if (coefficientOfVariation < 0.1) {
        confidenceLevel = 'high';
      } else if (coefficientOfVariation < 0.3) {
        confidenceLevel = 'medium';
      } else {
        confidenceLevel = 'low';
      }
    }

    return {
      breaks: classificationBreaks,
      feature_collection: gridFeatureCollection as FeatureCollection<Polygon, { idwValues: number[] }>,
      time_steps: formattedTimeSteps,
      confidenceLevel,
    };

  } catch (error) {
    console.error("Kritischer Abbruch beim Ausführen des Kriging-Compute-Prozesses:", error);
    throw error;
  }
}  