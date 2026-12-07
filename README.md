# Music Assistant Queue Art Card

A Home Assistant Lovelace card that shows a **Music Assistant** player's queue (previous song, the current song, and what's up next) **with album art**, including art from Plex and local files.

The standard `mass_queue.get_queue_items` service leaves out any image that is not "remotely accessible," so Plex and local-file queues show up with no artwork. This card reads the queue directly from the Music Assistant server and loads the artwork through MA's own `/imageproxy` endpoint, the same one the media player card uses.

## Requirements

- Home Assistant with a working **Music Assistant** server (the add-on, or a standalone server) and the Music Assistant integration set up.
- The **Music Assistant Queue Actions** integration (`mass_queue`), installed through the Marketplace and configured.
- The browser or tablet showing the dashboard must be able to reach the Music Assistant server directly (port `8095` by default), because the album art is loaded from there.

## Installation

1. **Copy the card file.** Place `ma-queue-art-card.js` in the `config/www/` folder on your Home Assistant server (create `www` if it doesn't exist). You can use the File Editor, Studio Code Server or Samba add-on. Files in `config/www/` are served at `/local/`.
   - If you just created the `www` folder, restart Home Assistant once so it starts serving `/local/`.
2. **Register it as a dashboard resource.**
   - Go to **Settings → Dashboards**, open the **⋮** menu (top right), and choose **Resources**.
     (If you don't see Resources, turn on **Advanced mode** in your user profile.)
   - Click **Add resource**:
     - URL: `/local/ma-queue-art-card.js?v=1`
     - Resource type: **JavaScript module**
   - If your dashboards are in YAML mode, add this to `configuration.yaml` instead:
     ```yaml
     lovelace:
       resources:
         - url: /local/ma-queue-art-card.js?v=1
           type: module
     ```
3. **Refresh the browser** (a hard refresh, Ctrl+F5, is best). To check that the card loaded, open the browser console (F12). You should see `MA-QUEUE-ART-CARD 2.2.0`.

## Adding the card to a dashboard

1. Open a dashboard, click **Edit dashboard → Add card**, and search for **MA Queue Art Card**. You can also choose **Manual** and paste YAML.
2. The card has no visual editor, so set it up in YAML. A minimal setup:
   ```yaml
   type: custom:ma-queue-art-card
   entity: media_player.kitchen
   ```
3. A fuller example:
   ```yaml
   type: custom:ma-queue-art-card
   entity: media_player.living_room
   title: Up Next
   before: 2
   after: 10
   art_size: 56
   current_art_size: 96
   refresh_seconds: 20
   tap_to_play: true
   ```
4. Use a **Music Assistant player entity** for `entity` (one created by the Music Assistant integration; syncgroups work too), not the underlying Sonos, Cast or other native entity.

## Using the card

- The **current song** is highlighted, with larger art and a speaker icon.
- **Previous songs** (`before`) are shown dimmed above it, and **"Up next"** songs (`after`) are listed below it.
- **Tap any row** to jump to that song in the queue. Set `tap_to_play: false` to turn this off.
- The list updates right away when the track changes. It also checks the queue every `refresh_seconds` to pick up edits such as songs being added, removed or reordered.
- If an image can't be loaded, the row shows a ♫ placeholder.

## Updating the card

1. Replace `config/www/ma-queue-art-card.js` with the new version.
2. In **Settings → Dashboards → Resources**, increase the version number in the URL (for example, change `?v=1` to `?v=2`). This makes browsers download the new file instead of using their cached copy.
3. Refresh the browser. On wall tablets running Fully Kiosk Browser or the Companion app, you may also need to clear the app's cache.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| "Custom element doesn't exist: ma-queue-art-card" | The resource isn't loaded. Check the resource URL and type (**JavaScript module**), then do a hard refresh. |
| "Entity not found" | There's a typo in `entity`, or the entity isn't an existing `media_player`. |
| "No mass_queue config entry found" | The Music Assistant Queue Actions integration isn't installed or configured. |
| Queue fetch fails for **non-admin** users | Detecting the integration automatically requires admin rights. Set `config_entry_id` (see below). |
| Song titles show up but the art is all ♫ placeholders | The browser can't reach the MA server. Set `ma_url` to the server's address, for example `http://<your-ma-server-ip>:8095`. |
| No art when using HTTPS / remote access (e.g. Nabu Casa) | The browser blocks `http://` images on an `https://` page (mixed content). You need an `https` address for the MA server, set in `ma_url`, or you need to view the dashboard over local http. |
| Anything else | Set `debug: true`. The card then shows where the data came from, the MA address it's using, and each image URL, marking any image that fails to load. |

**Finding `config_entry_id`:** go to **Settings → Devices & services → Music Assistant Queue Actions**, and open the entry's devices or entities. The browser's address bar will contain `config_entry=<id>`. That `<id>` is the value to use.

## Card options

| Option | Type | Default | Description |
|---|---|---|---|
| `entity` | string | **required** | The Music Assistant media player whose queue is shown. |
| `title` | string | `Queue` | The card's header text. Use `""` to hide the header. |
| `before` | number | `1` | How many previously played songs to show above the current one. |
| `after` | number | `8` | How many upcoming songs to show below the current one. |
| `refresh_seconds` | number | `30` | How often (in seconds) to check the queue for edits. `0` means the card only updates on track changes. Changes take effect after a page reload. |
| `tap_to_play` | boolean | `true` | Tap a row to jump to that song. |
| `art_size` | number (px) | `64` | Album art size for the queue rows. |
| `current_art_size` | number (px) | `80` | Album art size for the song that's playing. |
| `ma_url` | string | auto | The Music Assistant server's base URL, for example `http://<your-ma-server-ip>:8095`. Normally detected from the player's picture URL (and remembered by the browser), with `<dashboard host>:8095` as the fallback. Set it if the art doesn't load. |
| `config_entry_id` | string | auto | The config entry ID of the Music Assistant Queue Actions integration. Only needed if automatic detection fails, which usually happens with non-admin users. |
| `debug` | boolean | `false` | Shows diagnostic information (data source, MA address, image URLs and failures) on the card. |

## License

MIT. See [LICENSE](LICENSE).
