// Units for distance, altitude, speed and vario.

export interface Units {
  distance: DistanceUnit;
  altitude: DistanceUnit;
  speed: SpeedUnit;
  vario: SpeedUnit;
}

export enum DistanceUnit {
  Kilometers = 'km',
  Miles = 'mi',
  Meters = 'm',
  Feet = 'ft',
}

export enum SpeedUnit {
  KilometersPerHour = 'km/h',
  MilesPerHour = 'mi/h',
  MetersPerSecond = 'm/s',
  FeetPerMinute = 'ft/min',
}

export function formatUnit(value: number, unit: DistanceUnit | SpeedUnit, fixed?: number, classname?: string): string {
  let str = '';

  switch (unit) {
    case DistanceUnit.Kilometers:
    case SpeedUnit.KilometersPerHour:
    case SpeedUnit.MetersPerSecond:
      str = value.toFixed(fixed ?? 1);
      break;
    case DistanceUnit.Miles:
      str = (value / 1.60934).toFixed(fixed ?? 1);
      break;
    case DistanceUnit.Meters:
      str = value.toFixed(fixed ?? 0);
      break;
    case DistanceUnit.Feet:
      str = (value * 3.28084).toFixed(fixed ?? 0);
      break;
    case SpeedUnit.MilesPerHour:
      str = (value / 1.60934).toFixed(fixed ?? 1);
      break;
    case SpeedUnit.FeetPerMinute:
      str = (value * 3.28084 * 60).toFixed(fixed ?? 0);
      break;
  }

  return str + (classname ? `<span class="${classname}">${unit}</span>` : unit);
}

/**
 * Formats a glide ratio as `N:1`, prefixed with an arrow instead of the sign: `↓` when losing altitude (positive),
 * `↑` when gaining altitude (negative). A glide ratio that is not finite (no glide ratio) is formatted as `∞`.
 *
 * @param gr - The glide ratio.
 * @param fractionDigits - Digits after the decimal point, the number is not rounded when undefined.
 */
export function formatGlideRatio(gr: number, fractionDigits?: number): string {
  if (!Number.isFinite(gr)) {
    return '∞';
  }
  const abs = Math.abs(gr);
  return `${gr > 0 ? '↓' : gr < 0 ? '↑' : ''}${fractionDigits == null ? abs : abs.toFixed(fractionDigits)}:1`;
}

// Return the number of minutes or hours.
export function formatDurationMin(minutes: number): string {
  minutes = Math.round(minutes);
  return minutes < 60 ? `${minutes}min` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
}

// Return distance in (m/km) or (ft/mi).
export function formatDistance(meters: number, unit: DistanceUnit): string {
  if (unit == DistanceUnit.Kilometers) {
    return meters < 1000
      ? formatUnit(meters, DistanceUnit.Meters)
      : formatUnit(meters / 1000, DistanceUnit.Kilometers, 0);
  }

  return meters < 1610 ? formatUnit(meters, DistanceUnit.Feet) : formatUnit(meters / 1000, DistanceUnit.Miles, 0);
}
