# e-wall local platform

For production packaging, start with [Docker deployment](../docs/DEPLOYMENT.md) and
[release approvals](../docs/RELEASING.md). The Compose file in this directory remains
the legacy development broker; the full deployment is `deploy/edge/compose.yaml`.


Local React/TypeScript operator interface and TypeScript control plane for the
e-bin ESP32 smart bins. SQLite stores bins, parts, observed inventory changes,
commands and firmware releases. MQTT carries live device traffic; the browser
receives changes over server-sent events.

## Services

- React/Vite development UI: `http://127.0.0.1:5173`
- Production UI and operator API: `http://127.0.0.1:8080` (workstation only)
- MQTT broker: LAN port `1883` (open to LAN bins by default)
- e-wall discovery: LAN UDP port `4210`
- Signed OTA downloads: LAN port `8081`
- SQLite database: `data/smartwall.db`
- Uploaded images: `firmware/`

The operator API and UI intentionally bind only to the local computer. Firmware
bytes are exposed to bins through short-lived, HMAC-signed URLs. MQTT accepts
local bins without credentials by default so commissioning only requires Wi-Fi.
**Settings → Bin connection settings** can require credentials when needed.

## Community workflow

On first sign-in, the setup wizard names the Wall, sets the number of standard
rack bays, and walks through discovering, placing and calibrating the first
smart bin. Follow the e-ink Wi-Fi QR code to bring that bin onto the Wall’s LAN.
Choose **Add virtual bin** in setup to reserve a shelf position before
the hardware arrives. Select that position later in Live Wall to link an
unplaced online smart bin. Start setup again from **Settings → Open setup wizard**.

Each bay has eight evenly spaced 700 mm shelves. The Small, Medium and Large
e-bin bodies are 100, 150 and 200 mm and use 110, 160 and 210 mm dock widths.
**Live Wall** offers a rotatable 3D rack and a Front view. Drag to rotate or pan,
and use the zoom controls for a close-up. **Find bin** turns the 3D view toward a
position. **Zoom to bin** zooms in when needed. Clicking a bin opens its controls
alongside the rack.

The rack mirrors live smart-bin counts and shows amber Find, blue Pick and green
Restock lights. Stable changes detected by a smart bin animate the movement of
pieces. A virtual bin can simulate picks and restocks. Simulated quantities
appear alongside physical stock with their own labels and are excluded from
order suggestions.

Use **Take out for use** to reserve a bin's slot while working with its contents.
**Return to rack** puts it back at the same address. **Delete virtual bin** clears
the virtual bin and its simulated contents. Removing a physical bin's rack
position leaves the device and its component in inventory. Vacated positions
leave reusable empty docks. The last segment of a rack address identifies the
10 mm mounting position from the start of the usable shelf.

In **Components**, choose **Assign** on a catalogue entry and select an available
bin. The catalogue supports categories, subcategories and nested subtypes.

In **Stock**, set a reorder threshold and target. **Orders** suggests the
number of pieces needed to reach that target once the combined live count
reaches the threshold. Components with unavailable counts are held out of
automatic suggestions. Review quantities before downloading the order CSV.

Under **Settings → Smart bin AI**, add an OpenAI API key to identify a
component from a photo while assigning it to a bin. The selected photo is sent
only when you choose **Identify**. Edit the suggested details and explicitly
assign the component to save. AI is optional. A station administrator can also
set `OPENAI_API_KEY_FILE` and `PRODUCT_ASSISTANT_MODEL`.

**Settings → Backup and restore** downloads or restores an encrypted local
database with the smart rack, inventory, reorder targets and history. Keep the
recovery key separately. Restore previews the counts before restarting and
keeps the destination sign-in. Files stored outside SQLite, including AI keys
and uploaded firmware binaries, remain on the original machine.

## Local setup

1. Copy `.env.example` to a private `.env` and replace its placeholders.
2. Confirm `PUBLIC_BASE_URL` uses this computer's LAN address and port `8081`.
   `MQTT_URL=mqtt://localhost:1883` is correct for the backend running on this
   computer. ESP32 bins discover its reachable LAN address over UDP; a saved
   manual broker address remains available as a fallback.
3. Start the broker:

   ```sh
   ./scripts/start-mqtt.sh
   ```

   If Docker Compose is available, `docker compose up -d mqtt` is equivalent.

4. Install dependencies and start the API and UI:

   ```sh
   npm install
   npm run dev
   ```

5. Open `http://127.0.0.1:5173`. When an administrator setup code is configured,
   use it once to choose your username and password. The account menu lets you
   change credentials and sign out. Loopback-only development without a configured
   code retains the existing direct-access mode.
6. Scan the e-ink Wi-Fi QR code to join a new bin's setup network, then select
   the workshop Wi-Fi and enter its password. MQTT host and
   credential fields are under Advanced settings for manual fallback or when
   the wall is configured to require credentials.


## Stock measurement

- In Live Wall, select a discovered bin. Under **Bin contents**, choose an
  existing component or enter a new name and category. For a new component,
  add a counted sample after taring the empty bin and wait for the reading to
  settle. The Wall learns the unit weight from the sample.
- When you choose an existing component, the bin reuses its learned unit
  weight. Choose **Relearn piece weight** for the current component if it
  needs a new sample.
- Use **Flash bin light** to locate the physical bin.
- **Settings → Software updates** can import approved signed firmware and
  install it on compatible online bins. The firmware API also accepts signed
  imports by manifest. See the deployment and API guides.

## OTA safety

Firmware imports verify a publisher RSA/SHA-256 signature and embedded hardware/version
markers before storage. Devices verify the signed metadata and downloaded digest before
activation. Download URLs additionally expire after 15 minutes. Firmware records support
multiple hardware builds of one version. Legacy records are preserved but cannot deploy.

Automatic updates default to off. With explicit opt-in, signed stable manifests in the
inbox select a release per target, with at most three attempts per bin. See the deployment
guide for public-key provisioning, manual updates and current rollback validation limits.

## Optional local-first cloud mirror

e-wall remains fully operational on the local workstation. SQLite is the
authoritative database, MQTT and OTA stay on the LAN, and no ESP32 depends on an
internet connection. An optional worker mirrors business records to E-Nano's
commercial hosted service whenever internet access is available.

Every mirrored SQLite mutation creates an immutable outbox event in the same
database transaction. The worker sends ordered batches over HTTPS, and the
cloud API uses the event ID as an idempotency key. Failed events remain in
SQLite and retry with exponential backoff. High-frequency raw measurements and
last-seen heartbeats are deliberately excluded; parts, meaningful bin state,
stable inventory events and firmware metadata are mirrored.

The local health and dashboard APIs expose cloud synchronization state. A
direct status response is available from `/api/sync/status`.

In **Settings → Cloud sync**, **Register for cloud sync** opens the e-wall Online
registration page. Cloud sync is a paid service. The hosted workspace requires
activation, and new Community stations can pair when the hosted portal exposes
the paid-access gate. Advanced installations can configure the client through
the deployment environment or API.

The worker can also create a consistent SQLite snapshot with `VACUUM INTO`,
encrypt it locally with AES-256-GCM, and upload only the encrypted bytes to a
private hosted backup storage. The cloud service never receives the decryption
key. Keep a recovery copy of `CLOUD_BACKUP_ENCRYPTION_KEY` outside the local
computer.

Advanced installations can still configure these private values in `platform/.env`:

```dotenv
CLOUD_SYNC_ENABLED=true
CLOUD_SYNC_API_URL=https://smartwall.e-nano.io
CLOUD_SYNC_SITE_ID=smartwall-main
CLOUD_SYNC_API_TOKEN=YOUR_PRIVATE_WALL_VALUE
CLOUD_BACKUP_ENCRYPTION_KEY=YOUR_PRIVATE_WALL_VALUE
```

The first enabled start queues the existing parts, bins, inventory history and
firmware metadata before sending new changes. The online service is operated by
E-Nano; it is not part of the community deployment.

To recover an encrypted `SWDB1` backup downloaded from the hosted service:

```sh
cd platform
CLOUD_BACKUP_ENCRYPTION_KEY='your-recovery-key' \
  node scripts/decrypt-backup.mjs backup.sqlite.aes256gcm recovered-smartwall.db
```

The recovery command refuses to overwrite an existing output file. Stop the
local backend before replacing its SQLite database, and retain the original
database until the recovered copy has passed `PRAGMA integrity_check`.

For local startup at boot, copy
`deploy/systemd/smartwall-platform.service.example` to
`/etc/systemd/system/smartwall-platform.service`, review the paths and user, then
enable it with systemd. The MQTT container already uses `restart: unless-stopped`.

## Optional e-wall Online service

E-Nano operates [e-wall Online](https://smartwall.e-nano.io) as a commercial
hosted service for company accounts, multiple walls, remote inventory and AI
integration. Its frontend, server and infrastructure remain private. This package
contains the local software and the integration client only. Developers may build
a compatible alternative and configure its HTTPS endpoint in the local station.

## Goods in

In **Goods in**, scan a product label or select a catalogue component. The
station recommends a suitable empty bin when available. For a smart bin, follow
the guided light and check the receipt once the weight settles. For the first
fill, start with an empty, tared bin and confirm how many pieces you added.
For a virtual bin, enter a piece count and record a simulated receipt.

## Optional integration APIs

External clients can use the [barcode intake API](GOODS_IN.md).
Compatible hosted integrations can use the authenticated remote
catalogue and guidance APIs when enabled. The Community setup wizard and
smart-bin photo identification run without a hosted Wall account.

Open [Connect with AI](https://smartwall.e-nano.io/mcp-connect.html) in the hosted
portal for ChatGPT connection instructions. The service endpoint is
`https://smartwall.e-nano.io/mcp`; OAuth grants are bound to the connecting user.
The client connection metadata is in `plugins/smartwall/`. The hosted MCP server
and account-management implementation are not included in the public project.
