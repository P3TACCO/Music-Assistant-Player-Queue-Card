/*
 * MA Queue Art Card - Music Assistant queue list WITH album art.
 * Needs the "Music Assistant Queue Actions" integration (mass_queue).
 *
 * The queue is read straight from the Music Assistant server (player_queues/items via
 * mass_queue.send_command), because mass_queue.get_queue_items drops every image that is
 * not "remotely accessible" (Plex/local files). Images are shown through MA's own
 * /imageproxy/<id> endpoint, the same one the media player card uses.
 *
 * type: custom:ma-queue-art-card
 * entity: media_player.kitchen     # required, the MA player
 * title: Queue                     # optional ("" hides the header)
 * before: 1                        # previous songs to show
 * after: 8                         # upcoming songs to show
 * refresh_seconds: 30              # poll for queue edits (0 = only on track change)
 * tap_to_play: true                # tap a row to jump to that song
 * art_size: 64                     # album art size (px) for queue rows
 * current_art_size: 80             # album art size (px) for the playing song
 * config_entry_id: abc123...       # optional; only needed if auto-detect fails (non-admin user)
 * ma_url: http://<xxx.xxx.xxx.xxx>:8095 # optional; normally taken from the player's picture URL
 * debug: false                     # will provide debug tracing info in the card if there are errors
 */
const CARD_VERSION = "2.2.0";

class MaQueueArtCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._items = [];
    this._currentIdx = -1;
    this._lastKey = null;
    this._error = null;
    this._timer = null;
    this._source = "";
  }

  setConfig(config) {
    if (!config.entity) throw new Error("ma-queue-art-card: 'entity' is required");
    this._config = {
      title: "Queue",
      before: 1,
      after: 8,
      refresh_seconds: 30,
      tap_to_play: true,
      debug: false,
      ...config,
    };
    this._lastKey = null;
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    const st = hass.states[this._config.entity];
    if (!st) {
      this._error = `Entity not found: ${this._config.entity}`;
      this._render();
      return;
    }
    const a = st.attributes;
    const key = [st.state, a.media_title, a.media_artist, a.media_content_id, a.active_queue].join("|");
    if (key !== this._lastKey) {
      this._lastKey = key;
      this._fetch();
    }
  }

  connectedCallback() {
    const secs = this._config ? Number(this._config.refresh_seconds) : 30;
    if (secs > 0 && !this._timer) this._timer = setInterval(() => this._fetch(), secs * 1000);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._timer = null;
  }

  getCardSize() {
    return 1 + Number(this._config?.before ?? 1) + Number(this._config?.after ?? 8);
  }

  static getStubConfig(hass) {
    const mp = Object.keys(hass.states).find((e) => e.startsWith("media_player."));
    return { entity: mp || "media_player.example", before: 1, after: 8 };
  }

  // ---------------- data ----------------
  async _entryId() {
    if (this._config.config_entry_id) return this._config.config_entry_id;
    if (this._cachedEntryId) return this._cachedEntryId;
    const entries = await this._hass.callWS({ type: "config_entries/get", domain: "mass_queue" });
    const e = (entries || []).find((x) => x.state === "loaded") || (entries || [])[0];
    if (!e) throw new Error("No mass_queue config entry found");
    return (this._cachedEntryId = e.entry_id);
  }

  async _queueId() {
    const a = this._hass.states[this._config.entity]?.attributes || {};
    if (a.active_queue) return (this._lastQueueId = a.active_queue);
    try {
      const info = await this._hass.callWS({ type: "mass_queue/get_info", entity_id: this._config.entity });
      if (info?.queue_id) return (this._lastQueueId = info.queue_id);
    } catch (e) {
      /* fall through */
    }
    if (this._lastQueueId) return this._lastQueueId; // attribute can vanish briefly while stopping
    throw new Error("Could not determine MA queue id");
  }

  async _maCommand(command, data) {
    const res = await this._hass.callWS({
      type: "call_service",
      domain: "mass_queue",
      service: "send_command",
      service_data: { command, data, config_entry_id: await this._entryId() },
      return_response: true,
    });
    const r = res?.response ?? res;
    return r && "response" in r ? r.response : r;
  }

  async _fetch() {
    if (!this._hass) return;
    // A change that arrives while a fetch is running must not be dropped: remember it and re-run.
    if (this._fetching) {
      this._pending = true;
      return;
    }
    this._fetching = true;
    this._pending = false;
    try {
      await this._fetchDirect();
      this._source = "MA direct";
      this._error = null;
      this._retries = 0;
    } catch (e) {
      // Keep showing the last good list; retry a few times before showing the error.
      this._lastErr = e?.message || String(e);
      this._source = `MA direct FAILED: ${this._lastErr}`;
      this._retries = (this._retries || 0) + 1;
      if (this._retries <= 3) this._pending = true;
      else if (!this._items.length) this._error = `Queue fetch failed: ${this._lastErr}`;
    }
    this._fetching = false;
    const sig = JSON.stringify([this._items.map((i) => i.queue_item_id), this._currentIdx, this._error, this._source]);
    if (sig !== this._renderSig) {
      this._renderSig = sig;
      this._render();
    }
    if (this._pending) setTimeout(() => this._fetch(), this._retries ? 2000 : 500);
  }

  async _fetchDirect() {
    const before = Number(this._config.before);
    const after = Number(this._config.after);
    const queueId = await this._queueId();
    const queue = await this._maCommand("player_queues/get", { queue_id: queueId });
    let ci = queue?.current_index == null ? 0 : Number(queue.current_index);
    if (!Number.isFinite(ci) || ci < 0) ci = 0;
    let offset = Math.max(0, ci - before);
    let raw = await this._maCommand("player_queues/items", {
      queue_id: queueId,
      offset,
      limit: before + after + 1,
    });
    if (!Array.isArray(raw)) throw new Error("player_queues/items returned no list");
    if (!raw.length && offset > 0) {
      // stale index past the end of a new queue -> show the start of the queue
      ci = 0;
      offset = 0;
      raw = await this._maCommand("player_queues/items", { queue_id: queueId, offset: 0, limit: before + after + 1 });
    }
    if (!raw.length && (queue?.items || 0) > 0) throw new Error(`queue has ${queue.items} items but none returned`);
    this._items = raw.map((q) => this._normalize(q));
    this._currentIdx = raw.length ? Math.min(ci - offset, raw.length - 1) : -1;
  }

  _normalize(q) {
    const mi = q.media_item || {};
    const artists = (mi.artists || []).map((x) => x.name).filter(Boolean).join(", ");
    const img = q.image || mi.image || (mi.metadata?.images || [])[0] || mi.album?.image ||
      (mi.album?.metadata?.images || [])[0] || null;
    return {
      queue_item_id: q.queue_item_id,
      media_title: mi.name || q.name,
      media_artist: artists,
      media_album_name: mi.album?.name || "",
      image: img,
    };
  }

  // ---------------- images ----------------
  _maBase() {
    if (this._config.ma_url) return this._config.ma_url.replace(/\/$/, "");
    // The player's picture disappears when stopped, so remember the server address across reloads.
    const pic = this._hass?.states[this._config.entity]?.attributes?.entity_picture || "";
    const m = pic.match(/^(https?:\/\/[^/]+)\/imageproxy/);
    if (m) {
      this._knownBase = m[1];
      try { localStorage.setItem("ma-queue-art-card-base", m[1]); } catch (e) {}
    }
    if (!this._knownBase) {
      try { this._knownBase = localStorage.getItem("ma-queue-art-card-base"); } catch (e) {}
    }
    // MA add-on runs on the HA host, port 8095
    return this._knownBase || `${location.protocol}//${location.hostname}:8095`;
  }

  async _imageSrc(item, isCurrent) {
    if (item.local_image_encoded) return item.local_image_encoded;
    const img = item.image;
    if (img && img.path) {
      if (img.remotely_accessible && /^https?:/.test(img.path)) return img.path;
      const base = this._maBase();
      if (base) {
        const id = img.proxy_id || (await sha256Hex(`${img.provider}/${img.path}`));
        return `${base}/imageproxy/${id}?size=256&fmt=jpg`;
      }
    }
    if (item.media_image && /^https?:/.test(item.media_image)) return item.media_image;
    if (isCurrent) return this._hass?.states[this._config.entity]?.attributes?.entity_picture || null;
    return null;
  }

  // ---------------- rendering ----------------
  _render() {
    if (!this._config) return;
    const root = this.shadowRoot;
    root.innerHTML = `<style>${MaQueueArtCard.styles}</style>`;
    const card = document.createElement("ha-card");
    if (this._config.title) card.header = this._config.title;
    const list = document.createElement("div");
    list.className = "list";
    list.style.setProperty("--art", `${Number(this._config.art_size) || 64}px`);
    list.style.setProperty("--art-current", `${Number(this._config.current_art_size) || 80}px`);

    if (this._error) list.innerHTML = `<div class="msg">${esc(this._error)}</div>`;
    else if (!this._items.length) list.innerHTML = `<div class="msg">Queue is empty</div>`;
    if (this._config.debug) {
      const d = document.createElement("div");
      d.className = "dbg";
      d.textContent = `source: ${this._source} | MA base: ${this._maBase() || "(unknown)"} | page: ${location.protocol}`;
      list.appendChild(d);
    }

    this._items.forEach((item, i) => {
      const isCurrent = i === this._currentIdx;
      if (i === this._currentIdx + 1) {
        const lbl = document.createElement("div");
        lbl.className = "label";
        lbl.textContent = "Up next";
        list.appendChild(lbl);
      }
      const row = document.createElement("div");
      row.className = "row" + (isCurrent ? " current" : i < this._currentIdx ? " past" : "");

      const art = document.createElement("div");
      art.className = "art ph";
      art.innerHTML = "&#9835;";
      const dbg = document.createElement("div");
      dbg.className = "dbg";
      this._imageSrc(item, isCurrent).then((src) => {
        if (this._config.debug) {
          dbg.textContent = `img: ${src || "(none)"}` +
            (item.image ? ` | provider: ${item.image.provider} | path: ${item.image.path}` : "");
        }
        if (!src) return;
        const im = new Image();
        im.className = "art";
        im.onload = () => art.replaceWith(im);
        im.onerror = () => {
          if (this._config.debug) dbg.textContent += " | LOAD FAILED";
          // last resort for the playing song: HA's own picture of the player
          const pic = this._hass.states[this._config.entity]?.attributes?.entity_picture;
          if (isCurrent && pic && im.src.indexOf(pic) < 0) im.src = pic;
        };
        im.src = src;
      });

      const text = document.createElement("div");
      text.className = "text";
      text.innerHTML =
        `<div class="title">${esc(item.media_title || "Unknown")}</div>` +
        `<div class="sub">${esc([item.media_artist, item.media_album_name].filter(Boolean).join(" • "))}</div>`;
      if (this._config.debug) text.appendChild(dbg);

      row.append(art, text);
      if (isCurrent) {
        const eq = document.createElement("ha-icon");
        eq.setAttribute("icon", "mdi:volume-high");
        eq.className = "now";
        row.appendChild(eq);
      }
      if (this._config.tap_to_play && !isCurrent && item.queue_item_id) {
        row.classList.add("clickable");
        row.addEventListener("click", () => this._play(item));
      }
      list.appendChild(row);
    });

    card.appendChild(list);
    root.appendChild(card);
  }

  async _play(item) {
    try {
      await this._hass.callService("mass_queue", "play_queue_item", {
        entity: this._config.entity,
        queue_item_id: item.queue_item_id,
      });
    } catch (e) {
      this._error = `play_queue_item failed: ${e?.message || e}`;
      this._render();
    }
  }

  static get styles() {
    return `
      .list { padding: 0 8px 8px; }
      .row { display:flex; align-items:center; gap:12px; padding:6px 8px; border-radius:10px; }
      .row.clickable { cursor:pointer; }
      .row.clickable:hover { background: var(--secondary-background-color); }
      .row.past { opacity: .55; }
      .row.current { background: rgba(var(--rgb-primary-color, 3,169,244), .15); }
      .row.current .title { color: var(--primary-color); font-weight: 600; }
      .art { width:var(--art); height:var(--art); flex:0 0 var(--art); border-radius:6px; object-fit:cover;
             background: var(--secondary-background-color); }
      .row.current .art { width:var(--art-current); height:var(--art-current); flex-basis:var(--art-current); }
      .art.ph { display:flex; align-items:center; justify-content:center; font-size:22px;
                color: var(--secondary-text-color); }
      .text { flex:1; min-width:0; }
      .title, .sub { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .title { font-size: 15px; color: var(--primary-text-color); }
      .sub { font-size: 12.5px; color: var(--secondary-text-color); margin-top:2px; }
      .now { color: var(--primary-color); --mdc-icon-size: 20px; }
      .label { font-size: 12px; text-transform: uppercase; letter-spacing: .06em;
               color: var(--secondary-text-color); padding: 10px 8px 2px; }
      .msg { padding: 12px 8px; color: var(--secondary-text-color); }
      .dbg { font: 11px monospace; color: var(--error-color, #db4437); word-break: break-all; white-space: normal; }
    `;
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// SHA-256 hex. crypto.subtle only exists on https/localhost, so plain-http dashboards need the JS version.
async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  if (window.crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return sha256Js(bytes);
}

function sha256Js(bytes) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[len] = 0x80;
  const bits = len * 8;
  m[total - 4] = (bits >>> 24) & 255;
  m[total - 3] = (bits >>> 16) & 255;
  m[total - 2] = (bits >>> 8) & 255;
  m[total - 1] = bits & 255;
  m[total - 5] = Math.floor(bits / 2 ** 32) & 255;
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = (m[j] << 24) | (m[j + 1] << 16) | (m[j + 2] << 8) | m[j + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

customElements.define("ma-queue-art-card", MaQueueArtCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "ma-queue-art-card",
  name: "MA Queue Art Card",
  description: "Music Assistant queue (previous, current, next N) with album art",
});
console.info(`%c MA-QUEUE-ART-CARD %c ${CARD_VERSION} `, "background:#03a9f4;color:#fff", "");
