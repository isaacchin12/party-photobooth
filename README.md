# Party Photobooth

A browser photobooth for parties and events. Guests pick a 2-, 3-, or 4-photo strip layout, pose for the camera, and get a branded photo strip plus an animated GIF replay of the session. No app install and no build step are required.

There are two ways to run it:

- **Free on-device public mode** (`public/booth.html`). Plain static files with no server, database, or account. You customise the theme, text, and strip artwork in the browser, and guests save strips and GIFs on the booth device using download or the browser's share sheet (AirDrop or Save to Photos on iPad).
- **Party mode** (`server.js` and `server-pages/party.html`). An optional zero-dependency Node server for running your own event server with QR codes that let guests save files to their own phone over cellular, a live scrolling thumbnail wall, a Gallery tab, and an organiser page for event setup and bulk downloads. With [Google sign-in](#let-organisers-sign-in-with-google) turned on, anyone with a Google account can run their own events on the same server.

## Try it

The fastest way to try the free on-device public mode is to serve `public/` locally (no Node required):

```bash
python3 -m http.server 8080 -d public
```

Open `http://localhost:8080` for the landing page. **Try the booth** (`booth.html?try`) needs no passcode, keeps nothing in the browser and loses its photos on reset, leave or reload unless you save them. It prints the **Plain white** design shown on the landing page, with large photos on white paper and the event name and date underneath. To run a party, open `http://localhost:8080/booth.html`, or choose **Host on this device** on the Try screen before taking photos or after tapping **Done**. Allow camera access. Camera access requires `https://` or `localhost`, so opening `public/booth.html` directly from disk will not work.

1. Before handing the booth to guests, open it on the capture device and set a host passcode of at least six characters. Each browser needs its own setup before it can start a session.
2. Pick a preset theme and edit the event details and strip layout. Under **Customise → Strip & Art → Strip art**, choose **Plain white**, a background and sticker pack, or **No pack** to use your saved artwork or paper tone. With **Plain white** selected, **Show date** still controls whether the date prints. Switch designs to edit text placement, captions, frames or custom artwork. For other designs, use **Customise → Theme & Text → Event text** to add a hashtag and choose where the event name, date and hashtag sit (top band, bottom band or over the photo) and how they align. **Classic** keeps the original title and footer date. Text placement does not apply to an uploaded foreground overlay, which carries its own title. Uploading a background or overlay also turns off the pack. Close **Customise** when you're ready for guests.
3. Pick a 2-, 3-, or 4-photo layout under the strip preview and tap **Take photos**. To reopen **Customise**, tap **Host** in the header and enter the passcode. You can also hold the event title for 1.5 seconds or press `C`.

Choose **Strip resolution** under **Customise → Booth & Saved**. Standard saves a 1080 × 1920 px strip. High saves a 1440 × 2560 px strip. Print saves a 600 × 1800 px JPEG at 300 dpi for 2 × 6 inch paper. Print fits the full design on the paper and adds white margins as needed. Customise warns if the active camera feed is too small for the selected layout and resolution. GIF size has its own control.

Everything saves locally in the browser, including recent sessions under **Booth & Saved**. Reopening **Customise**, viewing saved sessions, and removing them require unlocking the host panel. **Remove** asks for a second tap. Change the passcode in **Booth & Saved**. Clear the site’s browser data only if you can discard its saved photos and settings. The passcode protects the booth interface. Use Guided Access and keep system-level access to the device with the host.

In **Strip & Art → Custom artwork**, choose a JPEG, PNG or WebP background and a transparent PNG or WebP overlay. You can also drop each file onto its row. Both layers appear on the strip; GIF replays stay photo-shaped. If browser storage is unavailable, the art works until you reload. Use 1080 × 1920 px artwork to line up with the strip. Files up to 20 MB and 32 megapixels are accepted, and the booth resizes images whose longest edge exceeds 2048 px. Use **Replace** or **Remove** to change a layer.

<a id="dark-artwork-text"></a>Dark artwork can hide the strip text. With an uploaded background, the booth checks what sits behind each piece of text at its own position. Where the usual colour has less than 3:1 contrast there and white reads better, it prints white. The date and caption are judged separately, with or without an overlay. The name and the lines above and below it change together, and only with no overlay, **Classic** text placement and the name set to print. In on-device mode this needs **Auto text**, so choosing **Light text** or **Dark text** overrides it.

## Self-host on a free static host

Because all asset paths in `public/index.html` and `public/booth.html` are relative, you can publish the `public/` folder directly to any free HTTPS static host (HTTPS is required for camera access). Nothing is uploaded from this mode, and there is no QR code or shared gallery.

- **Cloudflare Pages.** Connect the repository, leave the build command empty, and set the build output directory to `public`.
- **Netlify.** Connect the repository (or drag and drop the `public/` folder in Netlify Drop), leave the build command empty, and set the publish directory to `public`.
- **GitHub Pages.** Deploy the `public/` directory with a Pages workflow, or publish from a branch whose root is `public/`. Subpath URLs such as `https://<user>.github.io/<repo>/` work with no changes.

The event setup links in `public/index.html` and `public/booth.html`, and the code link in `public/index.html`, point to this project's own server and repository. Change them to yours before you publish.

## Features

Both modes include:

- **Live camera capture.** Mirrored preview cropped to the photo shape, a guest-chosen strip layout (2, 3, or 4 photos), and a 3-, 5-, or 7-second countdown.
- **Self-healing camera.** Retries when the camera is busy after a reload and reconnects if iOS drops the camera after backgrounding, auto-lock, or Control Center. If the preview freezes, a watchdog restarts it. When a problem needs manual action, the booth shows instructions and a **Retry camera** button. See the [iPad setup checklist](#ipad-setup-checklist).
- **Two-layer branded strip.** A background image drawn behind the photos and a transparent foreground overlay (stickers, hand-lettered title) drawn on top of them.
- **GIF session replay.** Records the full session or just the capture moments, at three quality levels.
- **Photo filters.** In on-device mode, the host picks **None**, **Black and white**, **Warm film** or **High contrast** under **Customise**. The filter shows in the live camera preview and is applied to the strip photos and the GIF frames.
- **Vendored runtime dependencies.** `gif.js`, `qrcodejs`, and the fonts live in `public/vendor/`. Nothing loads from a CDN after the page opens, so GIF encoding continues if venue internet drops.

Party mode (with `server.js`) adds:

- **Two tabs.** Booth stays on one screen with no scrolling, sized for iPad landscape from the iPad mini up to the 13" Pro. Gallery is a full-width, scrollable board of the booth event's saved photo strips.
- **Browse, replay, and save.** Tap a strip in Gallery to see the full strip and its replay, then use **Previous** and **Next** to browse sessions. Use **Open download page** on the same device or scan the QR code with a phone. Guests can save the files without signing in. Photos without thumbnails or GIFs still appear, and the board refreshes every 30 seconds while visible.
- **Tonight's wall.** Recent thumbnails appear on the left in wide landscape layouts and scroll when they overflow. Taking photos hides the wall and gives the camera the full studio.
- **Early QR handoff.** The strip uploads while its GIF encodes. Its QR code appears as soon as the strip is online, and the guest's phone page adds the GIF when it arrives. Tapping **Done** frees the booth while background delivery continues.
- **Recoverable delivery.** Completed strips and GIFs save to IndexedDB before upload. Failed requests retry automatically, and saved jobs recover after reload. A **Photo delivery** control in the header shows pending sessions with retry and local-save actions.

## iPad setup checklist

The booth is built for iPad Safari. Most "the camera disappeared" problems come from iPadOS settings rather than code:

1. **Allow the camera permanently.** Open the booth URL, tap **aA** in the address bar, open **Website Settings**, tap **Camera**, and choose **Allow**. If left on *Ask*, Safari prompts again on every reload, and a missed prompt looks like a dead camera.
2. **Turn off Auto-Lock.** Open **Settings**, go to **Display & Brightness**, tap **Auto-Lock**, and choose **Never**. A locked screen stops the camera. The booth requests a screen wake lock, but do not rely on that alone.
3. **Use Guided Access.** Enable **Guided Access** under **Settings > Accessibility > Guided Access**, then triple-click the top button on the booth page. Guests cannot leave Safari, switch tabs, or pull to refresh. This is the real protection against accidental reloads.
4. **Close other camera apps.** Close Camera, FaceTime, and other Safari tabs. Only one app can use the camera at a time.
5. **Keep it plugged in and out of Low Power Mode.** Low Power Mode throttles the page and can stall the camera.
6. **Test before guests arrive.** Reload the page, lock and unlock, switch apps, and come back. Each time, the preview should return on its own within a few seconds.

If the camera still does not return, the overlay names the cause (blocked, busy, or not found) with a fix and a **Retry camera** button. If the booth already took some shots, tap **Continue photos** once the camera is ready. Reloading also releases the camera and retries if it is still busy.

## Browser support

- **iPad / iOS Safari.** The booth itself runs here (see the [iPad setup checklist](#ipad-setup-checklist)). On iOS, saving uses the native share sheet ("Save Image"), and press-and-hold works as a fallback.
- **Chrome / Android.** Full support, with native file download on the save controls.

## Run your own event server (party mode)

Set up parties in `/admin`. The server uses `events/example/` for its starting layout and artwork. Set `EVENT` to use another existing folder as the base.

### Running party mode locally

Requires Node.js 20 or newer. There are no npm packages to install.

```bash
export BOOTH_TOKEN="$(openssl rand -hex 24)"
export ADMIN_TOKEN="$(openssl rand -hex 24)"
printf 'Booth token: %s\nAdmin token: %s\n' "$BOOTH_TOKEN" "$ADMIN_TOKEN"
node server.js
```

Open `http://localhost:8000/admin` on the organiser's device and enter the admin token. After [setting up the event](#setting-up-a-new-event), open `/booth/login` on the booth device, enter the booth token and allow camera access. To change the port, set `PORT=8123` when starting the server.

Run the automated test suite (uses isolated temporary storage):

```bash
npm test
```

For browser checks, verify gallery scrolling and viewer navigation, scan a selected photo's QR code with a phone, and run a complete Booth session after returning from Gallery.

### Setting up a new event

These steps are for the server operator. For Google accounts, see [organiser setup](#let-organisers-sign-in-with-google).

In **Event setup**, choose **New event** to start a separate gallery, or edit the active event to keep its photos. Enter the name and date, then choose **Strip art**. **Event artwork** reuses the base folder’s images or built-in pack. Choose **Solid colour** to print on the paper colour. A **Colour style** sets the strip colours and the accent used on booth and guest page buttons. **Booth theme** sets the light or dark look of the booth screens and guest photo pages. **Print event name on the strip** is on by default. Turning it off removes the name from the printed strip and templates while keeping the date. A custom overlay takes over the title and disables the switch while you preview that design.

Choose **Plain white** under **Strip art** to use the [try booth's design](#try-it). It uses its own 1080 × 1920 px layout for each offered photo count. **Booth theme** supplies the background for the booth and guest photo pages. You can still adjust the accent and use **Print event name on the strip**.

Choose **Your own artwork** under **Strip art**. In each size's group, use **Download template** to see where photos and text go. Export at the dimensions shown (1080 × 1920 px for the example event) with the template hidden. Upload a JPEG, PNG or WebP background, a transparent PNG or WebP overlay, or both. The booth centre-crops backgrounds of a different shape and stretches overlays. The live preview renders the selected design with the same code as the exported strip. On a dark background, the [name, date and caption can turn white](#dark-artwork-text). **How layers stack** shows a separate example for the selected size, including the background, photos, overlay and finished strip.

Once a size has artwork, use **Add design** to offer up to four designs. Start each additional design with a background, then add an overlay if you want one. Guests choose among a size's designs using thumbnails in the strip picker.

**All sizes fallback** holds one shared set of layers and includes a template that shows all layouts. It also holds any artwork you uploaded before per-size designs were available. A size uses those layers only if it has no design of its own. If neither has artwork, that size prints on the paper colour.

Each uploaded file can be up to 20 MB. All designs and the fallback count toward the event's [storage quota](#upload-limits) and the organiser's [storage limit](#limits-and-deletion). The server keeps artwork until you replace or remove it. Automatic photo cleanup leaves artwork in place.

Save changes and reload the booth. After creating or switching events, sign in again at `/booth/login`. Wait for uploads to finish before switching. Among the operator's events, only the active event's gallery, QR links and downloads are available. Use **Saved events** and **Switch event** to return to an earlier party.

**Sign out of event setup** asks for a second tap while you have unsaved changes. If you are signed out from another tab, your session expires or the account changes before you save, setup keeps your draft and selected artwork. Sign in to the same account and event in another tab, then select **Check sign-in** and **Retry**. If setup says a different event is open, reopen the original event first. When you were creating an event, check **Saved events** before you retry, because it may already exist.

The server saves settings and the active selection in `DATA_DIR/.events/<EVENT>.json`. Each base folder has its own list of events. Uploaded artwork is saved in `DATA_DIR/<event-slug>/.art/`. Keep the settings file, the session directories and the artwork together when moving the booth. The original files under `events/` stay unchanged.

### Let organisers sign in with Google

With Google sign-in on, anyone with a Google account can choose **Sign in with Google** on the homepage or at `/admin` and create their own events. There is no invite list. Each organiser can list and export their own events' server-stored photos in `/admin`. All their events stay available to booths, and **Saved events** only changes which event the organiser page shows. Organiser events start from the base folder's layout and artwork, the same as events created with the admin token.

The admin token remains the server operator's sign-in. The operator can manage their own events and see the combined account, photo and storage totals for Google organisers.

#### Create the Google OAuth client

Google sign-in is free. Creating the client doesn't deploy anything.

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create or choose a project.
2. Open **Google Auth Platform**. Under **Branding**, enter the app name, support email, your server's address as the homepage and `<BASE_URL>/privacy.html` as the privacy policy. Under **Audience**, choose **External**, then **Publish app** so any Google account can sign in, not only listed test users. The booth asks only for the `openid` and `email` scopes.
3. Under **Clients**, choose **Create client**, then **Web application**. For each server's `BASE_URL`, add the matching callback to **Authorized redirect URIs**. Use the full callback address with no trailing slash.
   - `http://localhost:8000/auth/google/callback` for a local server on the default port
   - `https://<your-app>.up.railway.app/auth/google/callback` for Railway
   - `https://<your-domain>/auth/google/callback` for any custom domain

   The booth needs no **Authorized JavaScript origins**.
4. Copy the client ID and client secret.

#### Turn it on

Set all three variables to enable Google sign-in. Setting either Google credential requires the other credential and a valid `BASE_URL`.

| Environment variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | The client ID from step 4 |
| `GOOGLE_CLIENT_SECRET` | The client secret from step 4 |
| `BASE_URL` | The server's public origin, such as `http://localhost:8000` or `https://<your-app>.up.railway.app`. Use the scheme and host, with the port if needed. The server uses this origin for event links and the Google callback. The callback must match a registered redirect URI. An `https://` origin also marks cookies `Secure`. |

```bash
export GOOGLE_CLIENT_ID="<client id>"
export GOOGLE_CLIENT_SECRET="<client secret>"
export BASE_URL="http://localhost:8000"
node server.js
```

On Railway, set the same variables with `railway variables --set "GOOGLE_CLIENT_ID=..."` and so on, with `BASE_URL` set to the Railway address.

`GOOGLE_DISCOVERY_URL` lets tests use a mock discovery endpoint and only takes effect with `NODE_ENV=test`.

#### Booths for organiser events

Create or select an event in `/admin`. The same [event setup controls](#setting-up-a-new-event) apply to the strip and booth theme. Use **Copy link** to send its event link to guests, or show them the QR code. Anyone with either can take photos and browse that event’s Gallery and wall without a Google account. On a phone, guests can save their strip and GIF from the **Save your photos** result screen.

If setup confirms that the event was created but the artwork failed to upload, you can share the new link and select **Save changes** to retry the artwork.

Share the entire URL, including the part after `#`. The browser removes that part from the address bar and sends the secret in a POST body so it stays out of request URLs and referrers. Keep request bodies out of proxy logs.

**Replace link** invalidates the previous event link and QR code and signs out devices that used them. Once the page confirms the replacement, share the new link with guests. If the page cannot confirm the replacement, reload `/admin` to check the current link before sharing. Individual photo links and downloaded copies remain available. Uploads already authorised for a session can finish.

For a dedicated booth device, enter the event’s 12-character booth code at `/booth/login`. The code gives the same event access and keeps working when the link changes. See [delivery recovery](#delivery-recovery-limits) if the booth asks you to sign in again.

#### Limits and deletion

Each organiser has a photo limit and a storage limit, shared across all their events. A photo is one guest session, including its strip, GIF, thumbnail and any print JPEG. The organiser page shows both totals against the limits, a breakdown per event, and the next expected deletion date for each event when retention is on.

| Environment variable | Default |
| --- | --- |
| `ORGANISER_MAX_PHOTOS` | 300 photos per organiser |
| `ORGANISER_MAX_STORAGE_BYTES` | 1,073,741,824 bytes per organiser (1 GiB) |

The organiser page warns at 90% of either quota. It shows that the limit has been reached when the photo quota is full or the remaining space is less than 4 MiB, the estimated size of one session. If the storage quota is below 4 MiB, the page uses that smaller value. The server returns `507` when a new session would exceed the photo quota or a write would exceed the storage quota. The booth retries after a minute and offers local saves while delivery is blocked.

The server deletes expired sessions at startup and during periodic maintenance. It measures `RETENTION_DAYS` (30 by default) from the session directory's last modification, which can move when files arrive later. The guest photo page shows the expected deletion date for live event sessions, and the Gallery tab states the retention period. The sweep also covers inactive operator events and organiser events when Google sign-in is off. It skips legacy sessions stored directly under `DATA_DIR`.

Deletion is irreversible and runs whether or not anyone has downloaded the photos. Keep retention on when using Google sign-in so expired sessions free up quota. On a server without Google sign-in, set `RETENTION_DAYS=0` before a party if you need to disable automatic deletion.

The server keeps each organiser's email and events in `DATA_DIR/.organisers/<id>.json`, where the ID is derived from the Google account ID. Organiser photos are stored in `DATA_DIR/<event-slug>/` like any other event. `DATA_DIR/.booth-secret` signs the event links, booth codes and organiser booth sign-ins. Keep it with the data. Deleting it changes every event link and booth code and signs out every organiser booth.

### Using custom artwork and layouts

1. Copy an existing event folder: `cp -r events/example events/<new-slug>`. The slug must use lowercase letters, digits, and dashes, and must not be exactly 8 characters (that length is reserved for session IDs).
2. Choose the strip artwork.
   - **Built-in pack.** Add `"preset": "birthday"` to the top-level `art` object in `config.json` or choose another [pack ID](public/js/art-packs.js). A pack replaces both art layers, keeps the event's header text, and sets the strip text colours and scrim tone. The background uses cover fit (`bgZoom: 1`). Use 9:16 layouts like the example to avoid cropping the background.

     Set `styles[].art.preset` to choose a different pack for a layout, or set it to `null` to use the configured artwork. An unknown ID also uses the configured artwork and logs a warning in the browser console.
   - **Custom art.** Add `strip-bg.png` (opaque, drawn behind the photos) and `strip-fg.png` (transparent, drawn on top of the photos). Both files must have the same dimensions. **Measure the artwork instead of guessing.** Scan `strip-bg.png` for its photo-window edges and set these values in `layout`:
     - `W` and `H`
     - `SIDE_PAD`
     - `HEADER_H`, `PHOTO_H`, `PHOTO_GAP`, and `FOOTER_H`, which must sum to `H` (the browser console logs an error if they do not)
     - `captionY` and `dateY` (offsets into the footer) and `footerTextColor`, chosen by sampling the footer brightness where the caption sits

     The live preview CSS computes its geometry from these numbers, so there is only one place to edit.

   To offer multiple layouts, list them under `styles` instead (see `events/example/config.json`). Each style has its own `layout` and optionally its own `art`, with optional `COUNT` (photo count) and `COLS` (set `2` for a grid). The example's styles are 1080x1920 Instagram Stories; `python3 scripts/story-templates.py events/example` generates a Canva guide template per style from the config.
3. Fill in `name`, `date` (stamped on every strip unless `strip.showDate` is `false`), `accent`, `theme` (`"dark"` for a night party, otherwise `"light"`), `filenamePrefix`, and the `page` and `strip` text fields. The booth joins `page.headline` entries with spaces. To use the same event text placement as the on-device booth, add `strip.text` with `hashtag`, `placement` (`top`, `bottom` or `photo`) and `alignment` (`left`, `center` or `right`). Omit it to keep the classic title and date. It has no effect when `art.fg` is a custom overlay.

   Set `strip.resolution` to `"standard"` (the default, at the layout's native dimensions), `"high"` (up to one-third more pixels per side, within the canvas size limit), or `"print"` (600 × 1800 px at 300 dpi). In Print mode, guests receive the Standard strip and the host can download `print.jpg` from `/admin`. Keep `layout.W` and `layout.H` at the artwork's original dimensions.
4. Follow [the local party mode setup](#running-party-mode-locally) with `EVENT` set to your new slug. Complete a test session and verify that the foreground overlay lines up with the photos in both the live preview and the exported strip.
5. If you added custom art, confirm it appears in `git ls-files 'events/<new-slug>/*.png'`. If a file is missing, check whether git ignores it with `git check-ignore -v events/<new-slug>/*.png`.

### Deploying on Railway

`railway.json` configures the server for Railway as a single origin for both the booth and the upload/guest endpoints, so there is no CORS to configure. Attach a Railway Volume mounted at `/data` and set `DATA_DIR=/data` so sessions survive redeploys.

Each event's sessions are stored in `DATA_DIR/<event-slug>/<id>/`. Legacy sessions at `DATA_DIR/<id>/` are still available through read-only guest links. See [limits and deletion](#limits-and-deletion) for retention across events.

#### Pre-party checklist

```bash
railway login                                  # if `railway whoami` says the token expired
railway variables --set "EVENT=<your-slug>"
railway variables --set "DATA_DIR=/data"
railway variables --set "BOOTH_TOKEN=$(openssl rand -hex 24)"
railway variables --set "SECURE_COOKIES=1"
railway variables --set "ADMIN_TOKEN=$(openssl rand -base64 24)"
railway up
curl -fsS https://<your-app>.up.railway.app/healthz                 # expect {"ok":true}
```

Review the [retention settings](#limits-and-deletion) before the party.

#### Booth credentials and HTTPS

Use a different random `BOOTH_TOKEN` and `ADMIN_TOKEN`. Before an operator event, enter `BOOTH_TOKEN` at `/booth/login` on each capture device. Booth sign-in lasts up to seven days and applies to a single event. Keep booth and write tokens on capture devices. With `BOOTH_TOKEN` unset, organiser booths can still [join by event link or code](#booths-for-organiser-events) if Google sign-in is enabled. When `BOOTH_TOKEN` is unset and Google sign-in is off, `/booth/login` returns `404` and uploads are disabled. API clients use the credentials described in the [session API](CLAUDE.md#qr-handoff-flow).

Serve public deployments over HTTPS and set `SECURE_COOKIES=1`. Use plain HTTP on localhost for development. If a reverse proxy overwrites inbound `X-Forwarded-For` with exactly one verified client IP and `X-Forwarded-Proto` with the actual scheme, set `TRUSTED_PROXY_IPS` to its immediate source IP or a comma-separated list of exact proxy IPs. Otherwise keep it unset. The server then attributes requests to the socket peer and uses `SECURE_COOKIES=1` to mark cookies Secure. Restrict direct access to the app server behind the proxy.

#### Upload limits

Run one server process per data volume. The storage quota covers each event separately, including temporary files from active uploads. Google organisers also have [their own limits](#limits-and-deletion) across their events. Size it for the expected number of sessions and the combined size of the strip, thumbnail, and replay. Leave room on the volume for other events, legacy sessions, and filesystem overhead. Maintenance releases pending slots for sessions still waiting for a strip after `PENDING_SESSION_MS`. The regular retention policy governs when their directories are removed. The server returns `507` when a write would exceed the storage, session count, or pending session limit.

New organiser sessions and uploads also return `507` if they would leave less than `ORGANISER_DISK_RESERVE_BYTES` free on the data volume. Operator booths can use the reserved space. Each organiser can hold up to `MAX_ORGANISER_WRITES` concurrent photo or artwork writes across their events. When the server has more than one write slot, a single organiser can use at most `MAX_CONCURRENT_WRITES - 1` slots. Artwork changes are also limited to 2 at once per organiser and 8 across the server, because each image is held in memory.

| Environment variable | Default |
| --- | --- |
| `MAX_UPLOAD_BYTES` | 26,214,400 bytes per file (25 MiB) |
| `MAX_STORAGE_BYTES` | 2,147,483,648 bytes per event (2 GiB) |
| `ORGANISER_DISK_RESERVE_BYTES` | 1,073,741,824 bytes of free space (1 GiB) |
| `MAX_SESSIONS` | 4,096 session directories per event |
| `MAX_PENDING_SESSIONS` | 128 sessions waiting for a strip |
| `PENDING_SESSION_MS` | 86,400,000 ms |
| `MAX_CONCURRENT_WRITES` | 32 active writes |
| `MAX_ORGANISER_WRITES` | 12 active writes per organiser |
| `WRITE_TIMEOUT_MS` | 300,000 ms to send a write request |
| `WRITE_REQUESTS_PER_MINUTE` | 600 authorized writes across the server |
| `IP_WRITE_REQUESTS_PER_MINUTE` | 300 authorized writes per client IP, with a separate allowance for rejected writes of 120, or this value if lower |

### Getting all the photos afterwards

Use these methods to collect photos for the event shown in `/admin` or recover queued prints from the booth device.

#### From the browser

Open `/admin` and sign in with `ADMIN_TOKEN`, or with Google for an organiser's own event. The page lists every session, flags those still waiting for a strip, and includes a **Download all (.tar)** button. The browser uses a separate `HttpOnly` session cookie. The session ends on sign-out, server restart, or after 12 hours by default (`ADMIN_SESSION_SECONDS`). Ten wrong guesses within 15 minutes trigger an IP lockout for the rest of that window.

Enter the token in the sign-in form or use the bearer header shown below. Remove any `?token=` bookmarks from older versions.

If a print upload is stuck, open `/admin` in another tab of the same browser on the booth device. A **Print recovery** section appears there, listing pending print JPEGs saved in that browser for the event selected in `/admin`. Switch to the event that took the photos to see its prints. If local storage failed, keep the booth tab open and use **Retry delivery** in **Photo delivery**. Once storage works again, refresh the admin page to see any prints still queued.

#### From the command line

These commands use the operator's admin token and export the operator's active event.

```bash
mkdir -p "$HOME/Downloads/photobooth-photos"
curl -H "Authorization: Bearer $ADMIN_TOKEN" -o "$HOME/Downloads/photobooth-photos/my-party-photos.tar" \
  https://<your-app>.up.railway.app/admin/archive.tar
tar -xf "$HOME/Downloads/photobooth-photos/my-party-photos.tar" -C "$HOME/Downloads/photobooth-photos"
```

The archive contains `<session-id>/strip.jpg`, `<session-id>/replay.gif` when available, `<session-id>/print.jpg` for Print sessions, and `manifest.csv`. Plain `.tar` is the default because JPEG and GIF files are already compressed, so gzip saves little space while losing the exact `Content-Length` needed to detect a truncated download.

#### If the archive is too big to pull in one go

```bash
ADMIN_TOKEN=... BASE_URL=https://<your-app>.up.railway.app ./scripts/fetch-all.sh
```

`scripts/fetch-all.sh` defaults to `~/Downloads/photobooth-photos/` and accepts an explicit destination directory. It reads `/admin/manifest.json`, downloads one file at a time, and skips any file already on disk at the expected size. Re-run it until it reports no failures.

#### Straight off the volume

A raw volume archive can contain private delivery metadata, including session write credentials. Keep it as a private backup.

```bash
railway ssh --service <service-name> "ls /data"      # one dir per event, plus any legacy session dirs
railway ssh --service <service-name> "tar -czf - -C /data/<your-slug> ." > "$HOME/Downloads/my-party-photos.tar.gz"
```

Keep downloaded photos outside the repository. Git ignores `photos/` and `*-photos/`, plus the old `photos.tar` and event-named `*-photos.tar` archives and their gzip variants.

#### A note on the admin token

Anyone holding `ADMIN_TOKEN` can change events and download every photo from the active event. Treat it like a password, and unset it after collecting the photos. The `/admin` routes return 404 when `ADMIN_TOKEN` is unset and Google sign-in is off.

### Usage on the night

1. Sign in at `/booth/login` on the booth device. On an iPad, also complete the [iPad setup checklist](#ipad-setup-checklist).
2. A guest picks a strip style, taps **Take photos**, and poses for the photos. If the camera drops mid-countdown, the countdown pauses until the camera returns.
3. The strip saves on the booth device and uploads immediately; its QR code appears while the GIF encodes in the background.
4. When **Scan to save** appears, the guest scans the QR code with their phone camera and taps **Save strip** or **Save GIF** as each file becomes available. The phone can use cellular data.
5. The result screen returns to the camera about 90 seconds after the QR code appears, or after an offline result saves locally. Tap **Done** to start the next session while background delivery finishes. Offline guests can find their photos in **Gallery** once the booth reconnects.
6. Open **Photo delivery** in the header to retry pending jobs or save files locally. A local storage failure keeps the current result on screen until upload succeeds or someone confirms they saved the files.

#### Delivery recovery limits

Keep the booth open or return to it to resume uploads; background execution is not guaranteed. Delivery recovery handles reloads after the app has loaded, not offline cold starts. Clearing website data can delete undelivered photos, and persistent browser storage is best effort. Completed GIF files survive reload, while raw replay frames do not, so reloading mid-encode keeps the strip and marks the replay unavailable. Jobs from another event stay local until the booth loads that event again.

If the booth shows **Booth signed out**, guests open their event link again. On the booth device, open the notice and follow **Sign in to the booth**. On a shared server, reopening the homepage after sign-in expires shows instructions for joining a party. Open the original event’s current link or use its booth code or operator token to resume saved jobs. The booth lists only its current event’s pending files. For print files, see [print recovery in the browser](#from-the-browser).

The guest phone page matches the event theme, places save controls above the strip, and polls for a late GIF for up to two minutes. **Check again** resumes polling. Native sharing prepares the file before the tap, and cancelling the share sheet does not trigger a fallback download.

### Privacy note

In party mode, guest photo links are public and read-only. Anyone with the link can view that session's photos without signing in.

The Gallery tab lists saved photo strips for the event the booth is showing, including links to full photos, GIFs and guest download pages. With Google sign-in enabled, the Gallery, wall, and booth configuration and artwork under `/event/` require a booth sign-in for that event. This includes the operator’s event. Without Google sign-in, visitors can browse the operator’s active event without signing in.

Bulk downloads require [organiser access](#getting-all-the-photos-afterwards).

The [privacy policy page](public/privacy.html) describes the author's own deployments. If you run your own copy, replace its operator details and contact address.

Gallery uses `GET /api/gallery`, which returns an uncapped, newest-first `items` list and the configured `retentionDays`. `GET /api/gallery/:id/thumbnail` falls back to the full strip when there is no thumbnail. Opening Gallery releases the camera, and returning to Booth restores it. Finish capture and close the result before switching tabs.

## Project structure

```text
party-photobooth/
├── LICENSE                 # MIT license (the project's own code)
├── THIRD_PARTY_NOTICES.md  # Licences for the vendored gif.js, qrcodejs and fonts
├── server.js               # Party-mode upload, guest handoff, and admin server (node:http only)
├── server-access.js        # Server credentials, trusted proxy handling, and rate counters
├── server-artwork.js       # Organiser strip artwork: type and size checks, stored names
├── server-events.js        # Saved event settings: validation and storage
├── server-google.js        # Google sign-in for organisers (OpenID Connect, no dependencies)
├── server-pages/           # Party, sign-in entry, invitation and setup preview pages
├── public/                 # Static booth app (only directory needed for static hosting)
│   ├── index.html          # Landing page
│   ├── booth.html          # Free on-device public booth (plain static files, no server needed)
│   ├── privacy.html        # Privacy policy for the author's deployments
│   ├── art-packs/          # Shared SVG backgrounds and sticker overlays
│   ├── css/
│   │   ├── theme.css       # Shared fonts, colours and controls
│   │   ├── booth.css       # Booth, capture, results and Gallery
│   │   ├── public.css      # On-device host customisation dialog
│   │   ├── guest.css       # Party-mode guest download page
│   │   └── account.css     # Landing, sign-in, admin and privacy policy pages
│   ├── js/                 # No bundler. Plain <script> files loaded in order, except the two ES modules:
│   │   ├── state.js        #   shared state object and DOM refs
│   │   ├── art-packs.js    #   shared pack catalogue
│   │   ├── branding.js     #   event config loader, strip geometry, branding handlers
│   │   ├── camera.js       #   camera state machine, recovery, watchdog, wake lock
│   │   ├── photo-filters.js #  photo filter definitions and pixel filtering
│   │   ├── replay.js       #   GIF frame recording and encoding
│   │   ├── capture.js      #   session capture loop
│   │   ├── strip.js        #   composeStrip() final image composition
│   │   ├── delivery.js     #   party-mode durable IndexedDB outbox
│   │   ├── admin-prints.js #   /admin only: lists print JPEGs still queued in this browser
│   │   ├── printer.js      #   shared strip print animation and kiosk auto-reset
│   │   ├── public-mode.js  #   on-device presets, host customiser, local saves, Web Share
│   │   ├── handoff.js      #   party-mode upload with retry and QR code
│   │   ├── wall.js         #   party-mode decorative thumbnail wall and focus mode
│   │   ├── gallery.js      #   party-mode tabs, photo board, replay viewer, download QR
│   │   ├── guest.js        #   party-mode mobile guest save page
│   │   ├── admin.js        #   organiser page: event setup form and saved events
│   │   ├── artwork-guide.js #  draws the downloadable artwork templates
│   │   ├── event-config.js #   ES module: saved settings over the base config (the server uses it too)
│   │   ├── strip-preview.js #  ES module: runs inside strip-preview.html
│   │   ├── event-link.js   #   /admin only: copy, replace and QR code for the event link
│   │   └── main.js         #   party-mode listeners and init
│   └── vendor/             # gif.js, gif.worker.js, qrcode.min.js, self-hosted fonts
├── events/
│   └── example/            # placeholder event: config.json plus generated strip-bg.png, strip-fg.png, icon.png
├── scripts/
│   ├── fetch-all.sh        # Resumable bulk download of an event's photos
│   ├── make-example-art.py # Generates the placeholder art for events/example
│   └── story-templates.py  # Generates Canva layout guides from an event config
├── test/                   # Node built-in test runner suite (npm test)
├── package.json
├── railway.json
└── output/                 # Local party-mode sessions (gitignored)
```

## Credits

- GIF encoding via [gif.js](https://github.com/jnordberg/gif.js)
- QR codes via [qrcodejs](https://github.com/davidshimjs/qrcodejs)
- Font credits are in [Third-party notices](THIRD_PARTY_NOTICES.md).
- Photos in the landing page picture (`public/landing-strip.jpg`, cropped) are by [Dwayne joe](https://unsplash.com/@spliff_dj_joe) under the [Unsplash License](https://unsplash.com/license): [first photo](https://unsplash.com/photos/two-stylish-women-smiling-against-a-yellow-wall-tWTsMVAwF0s), [second photo](https://unsplash.com/photos/two-stylish-women-in-colorful-outfits-against-yellow-wall-Ov33m8FKwi4). The project's MIT licence does not apply to them.
- Forked from `photobooth-studio`, which was inspired by the YOASOBI 超現実 Asia Tour photobooth strip

## License

The project's own code and the original SVG packs in `public/art-packs/` are covered by the [MIT licence](LICENSE). The files in `public/vendor/` are third-party and keep their own licences (MIT for gif.js and qrcodejs, SIL OFL 1.1 for the fonts); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The author's private event folders and artwork are all rights reserved. They are excluded from the MIT licence and public releases. `events/example/` contains only original placeholder art generated by `scripts/make-example-art.py`, and neither the public on-device mode nor the example event depends on the author's art.
