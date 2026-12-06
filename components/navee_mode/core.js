/* NAVEE Control – core: namespace, event bus, state store, helpers.
 * Inga beroenden. Vanliga <script>-taggar (inte ES-moduler) så att filen
 * även går att öppna direkt från filsystemet på mobilen. */
window.NC = window.NC || {};

NC.bus = (function () {
  const h = {};
  return {
    on(ev, fn) { (h[ev] = h[ev] || []).push(fn); },
    emit(ev, data) { (h[ev] || []).forEach(fn => { try { fn(data); } catch (e) { console.error(e); } }); }
  };
})();

/* Applikationens tillstånd. Uppdateras bara från meddelanden som kommer
 * från transporten (simulerad eller riktig) – vyerna läser bara härifrån. */
NC.state = {
  mode: null,            // "sim" | "hw"
  board: null,
  fw: null,
  ssid: null,            // enhetens Wi-Fi-namn (nycklar localStorage-token per enhet)
  authed: true,          // false = väntar på att telefonen parkopplas (bara i "ws"-läge)
  authError: null,       // "code" | "token" | "forgot" | null
  pairing: true,         // false när enheten (PC-programmet) inte kräver parkoppling
  caps: [],              // vad enheten kan utöver grunderna, t.ex. "cmd"
  link: true,            // false = websocket till enheten nere
  conn: { state: "idle", name: null, addr: null, rssi: null, since: null },
  gatt: null,            // { status, services: [...] }
  values: {},            // key -> { value, unit, src, ts }
  packets: [],           // senaste paketen (ring-buffer)
  lastActivity: null,
  paused: false
};
NC.MAX_PACKETS = 2000;     // loggbuffert i minnet (visas: de senaste 80)
NC.state.filter = { dir: "all", chr: "all", q: "" };

NC.hexToAscii = function (hex) {
  let out = "";
  for (let i = 0; i < hex.length; i += 2) {
    const c = parseInt(hex.substr(i, 2), 16);
    out += (c >= 32 && c < 127) ? String.fromCharCode(c) : ".";
  }
  return out;
};
// "http://192.168.4.1:81/x" -> "192.168.4.1" (användare skriver ofta med http:// eller port)
NC.cleanHost = h => String(h || "").trim().replace(/^[a-z]+:\/\//i, "").replace(/[\/:?#].*$/, "") || "192.168.4.1";
NC.fmtHex = hex => hex.replace(/(..)/g, "$1 ").trim().toUpperCase();
NC.fmtTime = ts => new Date(ts).toLocaleTimeString("sv-SE", { hour12: false }) + "." + String(ts % 1000).padStart(3, "0");
NC.fmtDur = ms => {
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60);
  return (m ? m + " min " : "") + (s % 60) + " s";
};
NC.esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// localStorage-nyckel för den sparade parkopplings-token:en, en per enhet (ssid), så två NAVEE-Control-kort
// (eller det separata hemstyrningsprojektet på samma sorts kort) aldrig blandas ihop.
NC.pairingKey = () => "nc.token." + (NC.state.ssid || "?");

/* Filter: dir "all"|"rx"|"tx", chr "all"|"SVC/CHR", q = hex-fragment (mellanslag/stora bokstäver ignoreras). */
NC.filterPackets = function (pk, f) {
  const q = (f.q || "").replace(/[\s:,-]/g, "").toLowerCase();
  return pk.filter(p => (f.dir === "all" || p.dir === f.dir) &&
    (f.chr === "all" || (p.svc + "/" + p.chr) === f.chr) &&
    (!q || p.hex.toLowerCase().includes(q)));
};
NC.packetsToCsv = pk => "time_iso,dir,service,characteristic,bytes,hex\n" +
  pk.map(p => [new Date(p.ts).toISOString(), p.dir, p.svc, p.chr, p.hex.length / 2, p.hex].join(",")).join("\n") + "\n";
// meta.source = "sim" märker att datan är påhittad så att simulerade loggar aldrig förväxlas med riktiga.
NC.packetsToJson = (pk, meta) => JSON.stringify(Object.assign({
  exported: new Date().toISOString(),
  warning: meta.source === "sim" ? "SIMULATED DATA – random bytes, not from a real scooter" : undefined,
  count: pk.length
}, meta, { packets: pk.map(p => ({ time: new Date(p.ts).toISOString(), dir: p.dir, service: p.svc, characteristic: p.chr, bytes: p.hex.length / 2, hex: p.hex })) }), null, 2);
NC.download = function (name, mime, text) {
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type: mime }));
  a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
};

/* ---- Validering av inkommande meddelanden ----
 * Allt som kommer från enheten (eller simulatorn) kontrolleras mot ett strikt schema innan det
 * rör state eller sidan. Ogiltigt släpps och loggas. Detta skyddar mot felaktig firmware, en
 * falsk enhet på samma Wi-Fi och HTML-/objektinjektion (alla fält är begränsade till kända tecken). */
NC.LIMITS = { maxMsgChars: 16384 };
(function () {
  const isStr = (v, max) => typeof v === "string" && v.length <= max;
  const isNum = (v, lo, hi) => typeof v === "number" && isFinite(v) && v >= lo && v <= hi;
  const UUID = /^[0-9A-Fa-f-]{4,36}$/, HEX = /^(?:[0-9a-fA-F]{2})*$/, KEY = /^[A-Za-z0-9_]{1,24}$/;
  const PROPS = ["read", "write", "writeNoRsp", "notify", "indicate"];
  const BADKEYS = ["__proto__", "constructor", "prototype"];
  const opt = (m, k, f) => (m[k] === undefined || f(m[k]));

  // Returnerar null om ok, annars en kort orsak.
  NC.validate = function (m) {
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.t !== "string") return "missing type (t)";
    switch (m.t) {
      case "hello":
        if (m.mode !== "sim" && m.mode !== "hw") return "hello.mode";
        if (!isStr(m.board, 64) || !isStr(m.fw, 64)) return "hello.board/fw";
        if (!opt(m, "ssid", v => isStr(v, 64))) return "hello.ssid";
        if (!opt(m, "pairing", v => typeof v === "boolean")) return "hello.pairing";
        if (!opt(m, "caps", v => Array.isArray(v) && v.length <= 8 && v.every(c => typeof c === "string" && /^[A-Za-z]{1,16}$/.test(c)))) return "hello.caps";
        return null;
      case "auth":
        if (typeof m.ok !== "boolean") return "auth.ok";
        if (!opt(m, "token", v => isStr(v, 64))) return "auth.token";
        if (!opt(m, "reason", v => v === "code" || v === "token" || v === "forgot")) return "auth.reason";
        return null;
      case "conn":
        if (!isStr(m.state, 20) || !m.state) return "conn.state";
        if (!opt(m, "name", v => isStr(v, 64)) || !opt(m, "addr", v => isStr(v, 64))) return "conn.name/addr";
        if (!opt(m, "rssi", v => isNum(v, -127, 0))) return "conn.rssi";
        if (!opt(m, "since", v => isNum(v, 0, 1e15)) || !opt(m, "sinceAgoMs", v => isNum(v, 0, 1e12))) return "conn.since";
        return null;
      case "gatt":
        if (!isStr(m.status, 40)) return "gatt.status";
        if (!Array.isArray(m.services) || m.services.length > 32) return "gatt.services";
        for (const sv of m.services) {
          if (!sv || !isStr(sv.uuid, 36) || !UUID.test(sv.uuid)) return "gatt.service.uuid";
          if (!Array.isArray(sv.chars) || sv.chars.length > 64) return "gatt.chars";
          for (const c of sv.chars) {
            if (!c || !isStr(c.uuid, 36) || !UUID.test(c.uuid)) return "gatt.char.uuid";
            if (!Array.isArray(c.props) || c.props.length > 8 || !c.props.every(p => PROPS.includes(p))) return "gatt.char.props";
            if (!Array.isArray(c.descs) || c.descs.length > 16 || !c.descs.every(d => isStr(d, 36) && UUID.test(d))) return "gatt.char.descs";
          }
        }
        return null;
      case "val":
        if (!isStr(m.key, 24) || !KEY.test(m.key) || BADKEYS.includes(m.key)) return "val.key";
        if (!(isStr(m.value, 64) || isNum(m.value, -1e12, 1e12))) return "val.value";
        if (!opt(m, "unit", v => isStr(v, 12)) || !opt(m, "src", v => isStr(v, 12))) return "val.unit/src";
        return null;
      case "pkt":
        if (!isNum(m.ts, 0, 1e15)) return "pkt.ts";
        if (m.dir !== "rx" && m.dir !== "tx") return "pkt.dir";
        if (!isStr(m.svc, 36) || !UUID.test(m.svc) || !isStr(m.chr, 36) || !UUID.test(m.chr)) return "pkt.uuid";
        if (!isStr(m.hex, 1024) || !HEX.test(m.hex)) return "pkt.hex";
        return null;
      case "log":
        if (m.level !== "info" && m.level !== "warn" && m.level !== "err") return "log.level";
        if (!isStr(m.msg, 400)) return "log.msg";
        return null;
      default:
        return null;   // okänd typ hanteras av apply (loggas en gång)
    }
  };
})();

// Räknar och loggar ogiltiga meddelanden (max 5 rader, sedan en sammanfattning).
NC.invalid = function (m, why) {
  const s = NC.state; s.invalid = (s.invalid || 0) + 1;
  if (s.invalid <= 5) NC.bus.emit("log", { level: "warn", msg: "Invalid message ignored (" + (m && typeof m.t === "string" ? m.t.slice(0, 12) : "?") + ": " + why + ")" });
  else if (s.invalid === 6) NC.bus.emit("log", { level: "warn", msg: "Further invalid messages are ignored without logging." });
};

/* Tar emot ett meddelande från transporten, validerar det och uppdaterar state.
 * Returnerar true om meddelandet godtogs. Protokollet står i docs/WS_PROTOCOL.md. */
NC.apply = function (m) {
  const bad = NC.validate(m);
  if (bad) { NC.invalid(m, bad); return false; }
  const s = NC.state;
  switch (m.t) {
    case "hello":
      s.mode = m.mode; s.board = m.board; s.fw = m.fw; s.ssid = m.ssid || null;
      s.pairing = m.pairing !== false;                 // false = datorprogrammet (ingen parkoppling behövs)
      s.caps = Array.isArray(m.caps) ? m.caps.slice() : [];   // t.ex. ["cmd"] = kan skicka lås/upplås/cruise
      break;
    case "auth":
      s.authed = m.ok; s.authError = m.ok ? null : (m.reason || null);
      try {
        if (m.ok && m.token) localStorage.setItem(NC.pairingKey(), m.token);
        else if (!m.ok) localStorage.removeItem(NC.pairingKey());
      } catch (e) {}
      break;
    case "conn": {
      // Vid annat läge än "connected" börjar vi från ett rent tillstånd så att gammalt
      // namn/adress/RSSI inte ligger kvar. (Meddelanden med bara rssi har state "connected" och slås ihop.)
      const base = (m.state !== "connected") ? { state: "idle", name: null, addr: null, rssi: null, since: null } : s.conn;
      const patch = { state: m.state };                       // bara kända fält kopieras (aldrig m rakt av)
      for (const k of ["name", "addr", "rssi", "since"]) if (m[k] !== undefined) patch[k] = m[k];
      s.conn = Object.assign({}, base, patch);
      if (m.sinceAgoMs != null) s.conn.since = Date.now() - m.sinceAgoMs;   // firmware skickar relativ tid
      else if (m.state === "connected" && !s.conn.since) s.conn.since = Date.now();
      if (m.state !== "connected") s.conn.since = null;
      if (m.state === "idle" || m.state === "disconnected") { s.values = {}; }
      break; }
    case "gatt":
      s.gatt = { status: m.status, services: m.services.map(sv => ({ uuid: sv.uuid, chars: sv.chars.map(c => ({ uuid: c.uuid, props: c.props.slice(), descs: c.descs.slice() })) })) };
      break;
    case "val":
      s.values[m.key] = { value: m.value, unit: m.unit || "", src: m.src || "?", ts: Date.now() };
      break;
    case "pkt": {
      const p = { ts: m.ts, dir: m.dir, svc: m.svc, chr: m.chr, hex: m.hex };
      s.lastActivity = p.ts;
      if (!s.paused) {
        s.packets.push(p);
        if (s.packets.length > NC.MAX_PACKETS) s.packets.shift();
      }
      break; }
    case "log":
      NC.bus.emit("log", { level: m.level, msg: m.msg }); return true;
    default:
      // Okänd meddelandetyp: logga en gång per typ så att det syns utan att översvämma konsolen.
      NC._unk = NC._unk || {};
      if (!NC._unk[m.t]) { NC._unk[m.t] = 1; NC.bus.emit("log", { level: "warn", msg: "unknown message type from the device: " + String(m.t).slice(0, 24) }); }
      return false;
  }
  NC.bus.emit("state", m);
  return true;
};