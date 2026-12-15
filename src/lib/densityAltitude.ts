// Density altitude: the altitude the airplane "feels" like it's at.
// Hot, high and low-pressure days make it higher, which hurts takeoff
// and climb performance.
//
//   1. pressure altitude = elevation + (29.92 − altimeter) × 1,000
//   2. standard temp     = 15°C − 2°C per 1,000 ft of pressure altitude
//   3. density altitude  = pressure altitude + 120 × (actual temp − standard temp)

/** Highlight density altitude when it's at least this far above the field. */
export const DA_HIGHLIGHT_FT = 2000;

export interface DensityAltitude {
  pressureAltitude: number;
  standardTemp: number;
  densityAltitude: number;
}

export function densityAltitude(elevationFt: number, tempC: number, altimeterInHg: number): DensityAltitude {
  const pressureAltitude = elevationFt + (29.92 - altimeterInHg) * 1000;
  const standardTemp = 15 - 2 * (pressureAltitude / 1000);
  const densityAltitude = pressureAltitude + 120 * (tempC - standardTemp);
  return { pressureAltitude, standardTemp, densityAltitude };
}
