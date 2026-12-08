import { decodeSignedIntegers, encodeXCTrackTaskQr } from '@flyxc/common';

import { encode, encodeGPXRoute } from './waypoints';

describe('waypoints', () => {
  test.each(['cup', 'gpx', 'gpxRoute', 'kml', 'tsk', 'wpt', 'xctsk'])('exports custom names in %s', (format) => {
    const { file } = encode(
      format,
      [
        { lat: 1.1, lon: 2.2, alt: 100, name: 'South Ridge' },
        { lat: 3.3, lon: 4.4, alt: 200 },
      ],
      'FXC',
    );
    expect(file).toContain(format === 'wpt' ? 'South_Ridge' : 'South Ridge');
    expect(file).toContain('FXC002');
  });

  test('escapes quotes in CUP waypoint names and task references', () => {
    const { file } = encode('cup', [{ lat: 1.1, lon: 2.2, alt: 100, name: 'The "Ridge", South' }], 'FXC');
    expect(file?.match(/"The ""Ridge"", South"/g)).toHaveLength(3);
  });

  test('uses the saved radius for XCTrack and XCSoar tasks', () => {
    const points = [
      { lat: 1.1, lon: 2.2, alt: 100, radiusM: 750 },
      { lat: 3.3, lon: 4.4, alt: 200 },
    ];
    const task = JSON.parse(encode('xctsk', points, 'FXC').file!);
    expect(task.turnpoints.map((turnpoint: { radius: number }) => turnpoint.radius)).toEqual([750, 400]);
    const xcsoar = encode('tsk', points, 'FXC').file;
    expect(xcsoar).toContain('radius="750"');
    expect(xcsoar).toContain('radius="400"');
  });

  test('preserves waypoint names and radii in the XCTrack task QR payload', () => {
    const qr = encodeXCTrackTaskQr([
      { lat: 45.1, lon: 6.2, alt: 1500, name: 'Crête Sud', radiusM: 750 },
      { lat: 45.3, lon: 6.4, alt: 900 },
    ]);
    expect(qr.startsWith('XCTSK:')).toBe(true);
    const task = JSON.parse(qr.slice('XCTSK:'.length));
    expect(task.t.map(({ n, z }: { n: string; z: string }) => [n, decodeSignedIntegers(z)[3]])).toEqual([
      ['Crête Sud', 750],
      ['WPT 2', 400],
    ]);
  });

  test('encodeGPXRoute', () => {
    expect(
      encodeGPXRoute(
        [
          { lat: 1.1, lon: 2.2, alt: 100 },
          { lat: 3.3, lon: 4.4, alt: 200 },
          { lat: 5.5, lon: 6.6, alt: 300 },
        ],

        'pre',
      ),
    ).toMatchInlineSnapshot(`
      {
        "file": "<?xml version="1.0" encoding="UTF-8"?>
      <gpx creator="fabulator:gpx-builder" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 https://www.topografix.com/GPX/1/1/gpx.xsd">
        <rte>
          <rtept lat="1.100000" lon="2.200000">
            <name>pre001</name>
          </rtept>
          <rtept lat="3.300000" lon="4.400000">
            <name>pre002</name>
          </rtept>
          <rtept lat="5.500000" lon="6.600000">
            <name>pre003</name>
          </rtept>
          <name>flyXC route</name>
        </rte>
      </gpx>",
        "filename": "route.gpx",
        "mime": "application/gpx+xml",
      }
    `);
  });

  test('encodeGPXWaypoints', () => {
    const res = encode(
      'gpx',
      [
        { lat: 1.1, lon: 2.2, alt: 100 },
        { lat: 3.3, lon: 4.4, alt: 200 },
      ],
      'wpt',
    );
    expect(res.mime).toBe('application/gpx+xml');
    expect(res.filename).toBe('waypoints.gpx');
    expect(res.file).toMatchInlineSnapshot(`
      "<?xml version="1.0" encoding="UTF-8"?>
      <gpx creator="fabulator:gpx-builder" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 https://www.topografix.com/GPX/1/1/gpx.xsd">
        <wpt lat="1.100000" lon="2.200000">
          <name>wpt001</name>
        </wpt>
        <wpt lat="3.300000" lon="4.400000">
          <name>wpt002</name>
        </wpt>
      </gpx>"
    `);
  });
});
