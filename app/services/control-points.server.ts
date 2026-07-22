export type ControlPoint = { x: number; y: number; v: number }

export function kmDist(ax: number, ay: number, bx: number, by: number): number {
  try {
    const kmLongitudeAtEquator = 111.32;
    const kmLatitude = 110.57;

    const meanLatitudeDegrees = (ay + by) / 2;
    const meanLatitudeRadians = (meanLatitudeDegrees * Math.PI) / 180;

    const deltaLongitudeKm = (bx - ax) * Math.cos(meanLatitudeRadians) * kmLongitudeAtEquator;
    const deltaLatitudeKm = (by - ay) * kmLatitude;

    const calculatedDistanceKm = Math.hypot(deltaLongitudeKm, deltaLatitudeKm);

    return calculatedDistanceKm;
  } catch (error) {
    console.error(`Fehler in kmDist bei der Berechnung zwischen A(${ax}, ${ay}) und B(${bx}, ${by}):`, error);
    throw error;
  }
}


function spatialOutlierFilter(cps: ControlPoint[], k = 5, zThreshold = 2.5): ControlPoint[] {
  try {
    const totalPointsCount = cps.length;
    if (totalPointsCount <= k + 1) {
      return cps;
    }

    return cps.filter((currentControlPoint) => {
      try {
        const nearestNeighbors = cps
          .filter((comparisonPoint) => {
            return comparisonPoint !== currentControlPoint;
          })
          .sort((pointA, pointB) => {
            const distanceToPointA = kmDist(currentControlPoint.x, currentControlPoint.y, pointA.x, pointA.y);
            const distanceToPointB = kmDist(currentControlPoint.x, currentControlPoint.y, pointB.x, pointB.y);
            return distanceToPointA - distanceToPointB;
          })
          .slice(0, k);

        const neighborValues = nearestNeighbors.map((neighbor) => {
          return neighbor.v;
        });

        const totalNeighborsCount = neighborValues.length;
        if (totalNeighborsCount === 0) {
          return true; 
        }


        const neighborMean = neighborValues.reduce((accumulatedSum, value) => {
          return accumulatedSum + value;
        }, 0) / totalNeighborsCount;

        const sumOfSquaredDifferences = neighborValues.reduce((accumulatedSum, value) => {
          return accumulatedSum + Math.pow(value - neighborMean, 2);
        }, 0);
        
        const neighborStandardDeviation = Math.sqrt(sumOfSquaredDifferences / totalNeighborsCount);

        let effectiveStandardDeviation = neighborStandardDeviation;
        if (neighborStandardDeviation < 1e-9) {
          effectiveStandardDeviation = 1e-9;
        }

        const absoluteValueDeviation = Math.abs(currentControlPoint.v - neighborMean);
        const calculatedZScore = absoluteValueDeviation / effectiveStandardDeviation;

        return calculatedZScore < zThreshold;

      } catch (innerError) {
        console.error(`Warnung: Fehler bei Outlier-Prüfung für Punkt bei (${currentControlPoint.x}, ${currentControlPoint.y}):`, innerError);
        return true; 
      }
    });

  } catch (error) {
    console.error(`Kritischer Fehler in spatialOutlierFilter bei der Verarbeitung von ${cps?.length || 0} Punkten:`, error);
    throw error;
  }
}

export function cleanControlPoints(cps: ControlPoint[]): ControlPoint[] {
  try {
    const totalPointsCount = cps.length;

    if (totalPointsCount < 3) {
      return cps;
    }

    const sortedValues = cps.map((point) => point.v).sort((a, b) => a - b);
    const medianValue = sortedValues[Math.floor(sortedValues.length / 2)];

    const absoluteDeviations = cps
      .map((point) => Math.abs(point.v - medianValue))
      .sort((a, b) => a - b);

    const medianAbsoluteDeviation = absoluteDeviations[Math.floor(absoluteDeviations.length / 2)] || 1e-9;

    const mad_scaling = 1.4826;
    const max_zscore = 3.5;
    const outlierThreshold = max_zscore * mad_scaling * medianAbsoluteDeviation;

    let statisticallyFilteredPoints = cps.filter((point) => {
      return Math.abs(point.v - medianValue) <= outlierThreshold;
    });

    if (statisticallyFilteredPoints.length < 3) {
      statisticallyFilteredPoints = cps;
    }

    const spatiallyFilteredPoints = spatialOutlierFilter(statisticallyFilteredPoints);
    let finalFilteredPoints = statisticallyFilteredPoints;

    if (spatiallyFilteredPoints.length >= 3) {
      finalFilteredPoints = spatiallyFilteredPoints;
    }

    const GRID_RESOLUTION_DEGREES = 0.0002; 

    const snapToGridCoordinate = (degrees: number): number => {
      return Math.round(degrees / GRID_RESOLUTION_DEGREES) * GRID_RESOLUTION_DEGREES;
    };

    interface AggregatedGridGroup {
      coordinateX: number;
      coordinateY: number;
      valueSum: number;
      pointCount: number;
    }

    const coordinateGridGroups = new Map<string, AggregatedGridGroup>();

    for (const controlPoint of finalFilteredPoints) {
      try {
        const snappedX = snapToGridCoordinate(controlPoint.x);
        const snappedY = snapToGridCoordinate(controlPoint.y);
        const gridCoordinateKey = `${snappedX},${snappedY}`;

        const aggregatedGroup = coordinateGridGroups.get(gridCoordinateKey) || {
          coordinateX: controlPoint.x,
          coordinateY: controlPoint.y,
          valueSum: 0,
          pointCount: 0,
        };
        aggregatedGroup.valueSum += controlPoint.v;
        aggregatedGroup.pointCount++;
        
        coordinateGridGroups.set(gridCoordinateKey, aggregatedGroup);
      } catch (innerLoopError) {
        console.error(`Warnung: Fehler beim Gruppieren von Punkt bei (${controlPoint.x}, ${controlPoint.y}):`, innerLoopError);
      }
    }

    const cleanedAndAggregatedPoints = [...coordinateGridGroups.values()].map((group) => {
      const averageValue = group.valueSum / group.pointCount;
      return { 
        x: group.coordinateX, 
        y: group.coordinateY, 
        v: averageValue 
      };
    });

    return cleanedAndAggregatedPoints;

  } catch (error) {
    console.error(`Kritischer Fehler in cleanControlPoints bei der Verarbeitung von ${cps?.length || 0} Punkten:`, error);
    throw error;
  }
}
