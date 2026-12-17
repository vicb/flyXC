import {
  getFixMessage,
  getTrackerDisplayName,
  isEmergencyFix,
  isGroundAltitudeValid,
  isLowBatFix,
  isValidFix,
} from '@flyxc/common';

import arrowsAltVIcon from '~icons/la/arrows-alt-v';
import batteryEmptyIcon from '~icons/la/battery-empty';
import clockIcon from '~icons/la/clock';
import exclamationCircleIcon from '~icons/la/exclamation-circle';
import firstAidIcon from '~icons/la/first-aid';
import mapMarkedIcon from '~icons/la/map-marked';
import satelliteDishIcon from '~icons/la/satellite-dish';
import smsIcon from '~icons/la/sms';
import tachometerAltIcon from '~icons/la/tachometer-alt';

import { liveTrackSelectors } from '../redux/live-track-slice';
import { store } from '../redux/store';
import type { Units } from './units';
import { formatUnit } from './units';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Generates the HTML title and body content for a live tracking fix popup.
 *
 * @param trackId - Live track identifier.
 * @param index - Zero-based fix index within the track arrays.
 * @param units - User display units for altitude and speed.
 * @returns Popup `{ title, content }` or `undefined` if the track is missing.
 */
export function popupContent(
  trackId: string,
  index: number,
  units: Units,
): { title: string; content: string } | undefined {
  const track = liveTrackSelectors.selectById(store.getState(), trackId);
  if (!track) {
    return undefined;
  }
  const message = getFixMessage(track, index);
  const flags = track.flags[index];
  const alt = track.alt[index];
  const speed = track.extra[index]?.speed;
  const rawGndAlt = track.gndAlt?.[index];
  const gndAlt = isGroundAltitudeValid(rawGndAlt) ? rawGndAlt : undefined;
  const date = new Date(track.timeSec[index] * 1000);

  const content: string[] = [
    `${clockIcon} ${date.toLocaleDateString()} ${date.toLocaleTimeString()}`,
    `${arrowsAltVIcon} ${formatUnit(alt, units.altitude)} ${
      gndAlt == null ? '' : `(${formatUnit(Math.max(0, alt - gndAlt), units.altitude)} AGL)`
    }`,
  ];
  if (speed != null) {
    content.push(`${tachometerAltIcon} ${formatUnit(speed, units.speed)}`);
  }
  content.push(
    `${mapMarkedIcon} <a href=${`https://www.google.com/maps/search/?api=1&query=${track.lat[index]},${track.lon[index]}`} target="_blank">Directions</a> to ${
      track.lat[index]
    }, ${track.lon[index]}`,
  );
  if (message != null) {
    content.push(`${smsIcon} “${escapeHtml(message)}”`);
  }
  if (isEmergencyFix(flags)) {
    content.push(`${firstAidIcon} <strong>Emergency</strong>`);
  }
  if (isLowBatFix(flags)) {
    content.push(`${batteryEmptyIcon} Low Battery.`);
  }
  if (!isValidFix(flags)) {
    content.push(
      `${exclamationCircleIcon} <strong>Warning</strong>`,
      'The GPS fix is reported as invalid.',
      'The actual location might be different.',
    );
  }
  content.push(`${satelliteDishIcon} ${getTrackerDisplayName(flags)}`);

  return {
    title: track.name || 'unknown',
    content: content.join('<br>'),
  };
}
