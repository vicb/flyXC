import type { protos } from '@flyxc/common';
import IGCParser from 'igc-parser';

/**
 * Parses an IGC file into a (non differential encoded) track.
 *
 * @param content - Raw IGC file text.
 * @returns Array containing the parsed track, or empty if invalid.
 */
export function parse(content: string): protos.Track[] {
  let igc: IGCParser.IGCFile;
  try {
    igc = IGCParser.parse(content, { lenient: true });
  } catch (e) {
    return [];
  }

  const lat: number[] = [];
  const lon: number[] = [];
  const alt: number[] = [];
  const timeSec: number[] = [];

  igc.fixes.forEach((fix) => {
    lat.push(fix.latitude);
    lon.push(fix.longitude);
    alt.push(fix.gpsAltitude || 0);
    timeSec.push(Math.round(fix.timestamp / 1000));
  });

  const pilot = igc.pilot || 'unknown';
  return [{ pilot, lat, lon, alt, timeSec }];
}
