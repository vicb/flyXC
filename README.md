[![Tests](https://github.com/vicb/flyxc/actions/workflows/node.js.yml/badge.svg)](https://github.com/vicb/flyxc/actions/workflows/node.js.yml)

## flyXC.app

- Visualize your flights
- Plan your flights
- Add your live trackers (inreach, spot, skylines, flyme, flymaster, ogn, zoleo) to the map.

See the [README](https://github.com/vicb/flyxc/blob/master/apps/fxc-front/README.md) for details.

## flyXC Soundings

flyXC sounding is a plugin to display soundings customized for paraglider pilots in windy.com.

See the [README](https://github.com/vicb/flyxc/blob/master/libs/windy-sounding/README.md) for details.

## Support flyXC

You can support the development of flyXC via the Buy me a Coffee platform

<a href="https://www.buymeacoffee.com/vic.b" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/default-orange.png" alt="Buy Me A Coffee" height="41" width="174"></a>

Any contribution is greatly appreciated!

## Development

This is an Nx monorepo. Use the Node.js version in `.node-version` and the pnpm version pinned in `package.json`.

Install pnpm at [pnpm.io/installation](https://pnpm.io/installation)

### Run the frontend locally

Install dependencies from the repository root.

```sh
pnpm install --frozen-lockfile
```

On a fresh checkout, copy the existing frontend development file to the Git-ignored local file.

```sh
cp apps/fxc-front/.env.development apps/fxc-front/.env.development.local
```

The shared file contains encrypted values. For the first run, replace the contents of the local copy with these settings, which leave the key maps empty.

```dotenv
VITE_APP_SERVER=http://localhost:8080
VITE_API_SERVER=http://localhost:8080
VITE_GMAPS_API_KEY='{}'
VITE_ARCGIS_API_KEY='{}'
VITE_IGNFR_API_KEY='{}'
```

Start the frontend from the repository root. Restart it after editing the local environment file.



```sh
pnpm frontend
```

FlyXC is now available at [localhost:8080](http://localhost:8080)

### Features Requiring More Configuration

OpenTopoMap, Plan IGN, and basic XC route editing work without API credentials.  
In the XC planner, **Share** can copy a route link, show a QR code, or download an XCTrack task (`.xctsk`). 

- **Waypoint name suggestions** use public OpenStreetMap services.  
You can configure a different Overpass server or add ArcGIS as a fallback. [Waypoint naming setup](#enable-the-arcgis-fallback-for-waypoint-names)
- **Google terrain and satellite maps** use a Google Maps JavaScript API key. [Google Maps setup](#enable-google-maps-tiles)
- **Waypoint downloads in GPX, CUP, KML, and other formats** use the FlyXC backend. [Waypoint download setup](#download-waypoint-files-in-gpx-cup-and-other-formats)
- **Live tracker settings** use Google sign-in, Redis for sessions, and Datastore for saved settings. [Google sign-in setup](#enable-google-sign-in-for-live-tracker-settings)
- **Local flight uploads** use the Datastore and Pub/Sub emulators to store uploaded tracks and queue background processing. [Track upload setup](#add-datastore-and-pubsub-for-local-track-uploads)
- **Local airspace overlays** use PMTiles archives served by the local tile server. [Airspace tile setup](#add-local-airspace-tiles)

### Enable Google Maps Tiles

1. **Select or create a Google Cloud project.** [Google Cloud project selector](https://console.cloud.google.com/projectselector2/home/dashboard)
2. Link a billing account.
3. **Enable Maps JavaScript API.** Open the API’s page in the Google Cloud console, confirm the selected project, and click **Enable**. If the page shows **Manage**, the API is already enabled. [Maps JavaScript API](https://console.cloud.google.com/apis/library/maps-backend.googleapis.com)
4. **Create the API key.** In **Google Maps Platform → Keys & Credentials**, choose **Create credentials → API key**. In the creation panel, select **Maps JavaScript API** as the only API restriction. Click **Create** and copy the key shown in the panel. [Keys & Credentials](https://console.cloud.google.com/projectselector/google/maps-apis/credentials)
5. **Restrict the key to your local site.** Open the new key’s settings. Under **Application restrictions**, select **Websites**. Add `http://localhost:8080` and `http://localhost:8080/*` to cover the origin and its paths. Confirm that **API restrictions** lists only **Maps JavaScript API**, then click **Save**. [Google Cloud key restrictions](https://docs.cloud.google.com/docs/authentication/api-keys#websites)
6. Update `VITE_GMAPS_API_KEY` in `apps/fxc-front/.env.development.local` as shown below. Restart the frontend and open the local home page.

```dotenv
VITE_GMAPS_API_KEY='{"localhost":"YOUR_GOOGLE_MAPS_KEY"}'
```

### Download waypoint files in GPX, CUP, and other formats

The planner’s **Download** button opens a separate format picker. It sends the route points to the FlyXC backend, which generates the chosen file. The backend starts a Redis client for sessions and live tracker data.

Put these backend values in `secrets.env.local` at the repository root. This file is ignored by Git. Choose private local values where indicated. The integration placeholders let the backend start for waypoint export.

```dotenv
REDIS_URL_DEV=redis://127.0.0.1:6379
SESSION_SECRET=YOUR_PRIVATE_LOCAL_SESSION_SECRET
ADMINS=''
GOOGLE_OAUTH_ID=local-placeholder
GOOGLE_OAUTH_SECRET=local-placeholder
ZOLEO_PUSH_USER=local-placeholder
ZOLEO_PUSH_PWD=YOUR_PRIVATE_LOCAL_ZOLEO_PASSWORD
```

Start Redis with `redis-server --bind 127.0.0.1 --port 6379`. Stop the standalone frontend and start the frontend and API together from the repository root.

```sh
pnpm nx run-many --target=serve --projects=fxc-front,fxc-server --configuration=development
```

Vite forwards `/api` and `/oauth` to the Express server on port `8082`.

### Enable Google sign-in for live tracker settings

Start the backend and Redis as described above. Set `GOOGLE_OAUTH_ID` and `GOOGLE_OAUTH_SECRET` in `secrets.env.local` to your Google OAuth client ID and secret, then restart the backend. In FlyXC, open **Settings** under **Live tracks** to sign in. Loading and saving tracker settings also uses Datastore. [Local tracker settings](http://localhost:8080/devices)

### Add Datastore and Pub/Sub for local track uploads

The API uses Datastore for saved tracks and publishes new tracks to the `track.upload` Pub/Sub topic. Install both emulators with the Google Cloud CLI. [Datastore emulator](https://cloud.google.com/datastore/docs/tools/datastore-emulator) · [Pub/Sub emulator](https://cloud.google.com/pubsub/docs/emulator)

```sh
gcloud components install cloud-datastore-emulator pubsub-emulator
```

Start Datastore from the repository root in one terminal.

```sh
mkdir -p tmp/datastore
gcloud beta emulators datastore start --project=fly-xc --host-port=127.0.0.1:8081 --data-dir="$PWD/tmp/datastore"
```

Start Pub/Sub in a second terminal.

```sh
gcloud beta emulators pubsub start --project=fly-xc --host-port=127.0.0.1:8085
```

In the terminal you use to run the API, load the emulator settings and create the topic once per Pub/Sub session. Then start the frontend and API from that terminal.

```sh
eval "$(gcloud beta emulators datastore env-init --data-dir="$PWD/tmp/datastore")"
export PUBSUB_EMULATOR_HOST=127.0.0.1:8085
export GOOGLE_CLOUD_PROJECT=fly-xc
pnpm --dir libs/common-node exec node -e '
  const { PubSub } = require("@google-cloud/pubsub");
  new PubSub().createTopic("track.upload").then(([topic]) => console.log(topic.name));
'
```

The `run` app handles background enrichment such as ground elevation and airspace intersections.

### Add local airspace tiles

Generate the PMTiles archives in `apps/fxc-tiles/assets/tiles/` and set `VITE_AIRSPACE_SERVER=local` in `apps/fxc-front/.env.development.local`. Use `pnpm dev` to start the full stack with the local tile server. [Airspace tile generation guide](apps/fxc-tiles/README.md)

### Development Commands

- `pnpm frontend` starts the frontend dev server on port `8080`.
- `pnpm dev` starts the frontend (`fxc-front`), backend (`fxc-server`), and local airspace tile server (`fxc-tiles`). Use it when you need all three services, after configuring the backend and starting Redis.
- `pnpm check` checks dependency versions, applies lint and formatting fixes, then runs type checks, tests, lint, and builds across the workspace. It can modify files.
- `pnpm run fixlint` applies automatic ESLint fixes across the workspace. Review its changes with `git diff`.

### Building

```bash
pnpm nx run-many --target=build --all
```

### Testing

```bash
pnpm nx run-many --target=test --all
```

✨ _This workspace has been generated by [Nx, a Smart, fast and extensible build system.](https://nx.dev)_ ✨
