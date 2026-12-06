/* Vyer. Varje vy har render() som bygger om sin sektion från NC.state. */
NC.views = {};
(function () {
  const $ = id => document.getElementById(id);
  const S = () => NC.state;
  const esc = NC.esc;

  const PROP_LABEL = { read: "Read", write: "Write", writeNoRsp: "Write w/o response", notify: "Notify", indicate: "Indicate" };

  NC.views.dashboard = function () {
    const c = S().conn, v = S().values;
    const connected = c.state === "connected";
    const kv = (k, val) => `<div class="kv"><div class="k">${k}</div><div class="v">${val}</div></div>`;
    let html = `<div class="card"><div class="row">
      <button class="primary" data-act="connect" ${connected || c.state === "scanning" || c.state === "connecting" ? "disabled" : ""}>Scan &amp; connect</button>
      <button data-act="disconnect" ${connected ? "" : "disabled"}>Disconnect</button>
      ${!S().link && NC.cfg.mode === "ws" ? `<button class="danger" data-act="reconnect">Connect to the board now</button>` : ""}</div></div>`;
    html += `<h2>Connection</h2><div class="grid">
      ${kv("Status", esc(c.state))}
      ${kv("Name", c.name ? esc(c.name) : "–")}
      ${kv("Address", c.addr ? esc(c.addr) : "–")}
      ${kv("RSSI", c.rssi != null ? c.rssi + " <small>dBm</small>" : "–")}
      ${kv("Connected for", c.since ? NC.fmtDur(Date.now() - c.since) : "–")}
      ${kv("Last activity", S().lastActivity ? NC.fmtTime(S().lastActivity) : "–")}
    </div>`;
    html += `<h2>Vehicle data</h2>`;
    const keys = Object.keys(v);
    if (!keys.length) {
      html += `<div class="note">No values have been identified and decoded yet. Only decoded values are shown here – never guesses.</div>`;
    } else {
      const names = { speed: "Speed", battery: "Battery", temp: "Temperature" };
      html += `<div class="grid">` + keys.map(k => kv(
        (names[k] || esc(k)) + (v[k].src === "sim" ? ` <span class="tag prelim">SIM</span>` : ""),
        `${esc(v[k].value)} <small>${esc(v[k].unit)}</small>`)).join("") + `</div>`;
      if (keys.some(k => v[k].src === "sim"))
        html += `<div class="note warn">Values marked SIM are made-up test data from the simulator, not from the scooter.</div>`;
    }
    $("v-dashboard").innerHTML = html;
  };

  NC.views.explorer = function () {
    const g = S().gatt;
    // "Läs allt": bara GATT-läsning. Kortet ansluter själv om det behövs och läser allt inom scooterns 10 s.
    let html = (S().caps || []).includes("cmd") ? `<div class="card"><div class="row" style="justify-content:space-between">
        <div><b>Read everything</b><div class="muted" style="font-size:13px">Read-only. Looks for battery level and other values. Results in Console and Packets.</div></div>
        <button class="primary" data-readall>Read all</button></div></div>` : "";
    if (!g) {
      html += `<div class="note">No service list yet. Press "Scan & connect" first.</div>`;
    } else {
      html += g.status === "discovered"
        ? `<div class="note">Read from the connected device. Read or subscribe in the Console, e.g. <b>read B001</b> or <b>sub B003</b>.</div>`
        : `<div class="note warn">Status: <b>${esc(g.status)}</b>. Simulated list – not from a real scooter.</div>`;
      // NAVEE-tjänsten (lång UUID som börjar med 0000D0FF) öppnas direkt
      html += g.services.map(s => `<details class="svc"${/^0000D0FF/i.test(s.uuid) ? " open" : ""}><summary>Service ${esc(s.uuid)} <span class="muted">(${s.chars.length} chars)</span></summary>` +
        s.chars.map(ch => `<div class="chr"><div class="u">${esc(ch.uuid)}</div><div>` +
          ch.props.map(p => `<span class="tag">${esc(PROP_LABEL[p] || p)}</span>`).join("") + `</div>` +
          (ch.descs.length ? `<div class="muted" style="font-size:12px;margin-top:4px">Descriptors: ${ch.descs.map(esc).join(", ")}</div>` : "") +
          `</div>`).join("") + `</details>`).join("");
    }
    $("v-explorer").innerHTML = html;
  };

  // Paketvyn bygger sitt skelett EN gång (så att filterfälten behåller fokus/text) och
  // uppdaterar sedan bara listan.
  NC.views.packets = function () {
    const root = $("v-packets"), st = S();
    if (!$("pktList")) {
      root.innerHTML = `<div class="row" style="margin-bottom:8px">
        <button id="pfPause" data-act="pause">Pause</button><button data-act="clear">Clear</button>
        <span class="muted" id="pfCount"></span></div>
        <div class="row" style="margin-bottom:8px;flex-wrap:nowrap">
          <select id="pfDir"><option value="all">RX + TX</option><option value="rx">RX only ↓</option><option value="tx">TX only ↑</option></select>
          <select id="pfChr"><option value="all">All UUIDs</option></select></div>
        <input id="pfQ" placeholder="Hex filter, e.g. a4 d7" autocomplete="off" autocapitalize="off" spellcheck="false">
        <div class="row" style="margin:8px 0">
          <button data-act="expJson">Export JSON</button><button data-act="expCsv">Export CSV</button><button data-act="copyCsv">Copy CSV</button>
          <span class="muted" id="pfMsg"></span></div>
        <div class="note" id="pfNote"></div><div class="pkts" id="pktList"></div>`;
    }
    // Karakteristik-listan byggs om bara när nya dyker upp (annars stängs rullgardinen).
    const seen = [...new Set(st.packets.map(p => p.svc + "/" + p.chr))].sort();
    const sel = $("pfChr"), have = [...sel.options].slice(1).map(o => o.value);
    if (seen.join() !== have.join()) {
      sel.innerHTML = `<option value="all">All UUIDs</option>` + seen.map(x => `<option>${esc(x)}</option>`).join("");
    }
    if (st.filter.chr !== "all" && !seen.includes(st.filter.chr)) st.filter.chr = "all";
    sel.value = st.filter.chr; $("pfDir").value = st.filter.dir;
    $("pfPause").textContent = st.paused ? "Resume" : "Pause";
    const shown = NC.filterPackets(st.packets, st.filter);
    $("pfCount").textContent = shown.length + " of " + st.packets.length + " packets";
    $("pfNote").textContent = st.paused ? "Logging is paused – new packets are not saved." : "Export applies to the filtered packets" + (st.mode === "sim" ? ". NOTE: simulated data, the export is marked as SIM." : ".");
    $("pktList").innerHTML = shown.slice(-80).reverse().map(k => `<div class="pkt ${k.dir === "tx" ? "tx" : "rx"}">
      <div class="m"><span class="d">${k.dir === "rx" ? "↓ RX" : "↑ TX"}</span>${NC.fmtTime(k.ts)} · ${esc(k.svc)}/${esc(k.chr)} · ${k.hex.length / 2} B</div>
      <div>${esc(NC.fmtHex(k.hex))}</div><div class="muted">${esc(NC.hexToAscii(k.hex))}</div></div>`).join("");
  };

  const placeholder = (id, title, phase, text) => {
    $(id).innerHTML = `<div class="card"><h2 style="margin-top:0">${title}</h2>
      <div class="note">Planned for <b>${phase}</b>. ${text}</div></div>`;
  };
  NC.views.protocol = () => placeholder("v-protocol", "Protocol Explorer", "phase 4",
    "Stores packet formats, message types and relations between sent and received. Everything is marked verified/unknown; unknown messages are never automatically classified as commands.");
  // Kommandon: bara de fyra namngivna (enheten bygger själv de exakta ramarna – webben skickar aldrig bytes här).
  // Visas bara om enheten säger att den kan ("cmd" i hello.caps): kortet med riktig Bluetooth, eller PC-programmet.
  // ask = fråga innan det skickas. Upplåsning frågar inte (ofarligt); lås och cruise frågar (farligt under färd).
  NC.COMMANDS = [
    { op: "unlock", label: "Unlock", hex: "55 AA 00 51 01 00 51 FE FD", ok: true, ask: null },
    { op: "lock", label: "Lock", hex: "55 AA 00 51 01 01 52 FE FD", ok: true, ask: "Lock the scooter?\n\nNobody riding it?" },
    { op: "cruiseOn", label: "Cruise ON", hex: "55 AA 00 52 01 01 53 FE FD", ok: false,
      ask: "Cruise control ON?\n\nThe scooter beeps when it receives this, but what it does is not verified yet. Test only on an empty, open area at low speed, ready to brake." },
    { op: "cruiseOff", label: "Cruise OFF", hex: "55 AA 00 52 01 00 52 FE FD", ok: false, ask: "Cruise control OFF?" }
  ];
  NC.cmdLog = [];
  const canCmd = () => (S().caps || []).includes("cmd");
  const btnFor = (c, cls) => `<button class="${cls}" data-ncmd="${c.op}">${esc(c.label)}</button>`;

  // ---- Första sidan ("fjärrkontrollen"): det enda som syns utan dev-läge ----
  // Tillståndet är det SENASTE KOMMANDOT (kortet kan inte läsa av låset). "Confirmed" = scootern svarade på B003
  // med samma kommandobyte (55 AA 00 51 …) – det kvittot ser vi i loggarna efter varje lås/upplåsning.
  const LOCK_SVG = (open) => `<svg class="lk" viewBox="0 0 24 24" width="30" height="30" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/>${open ? `<path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.8"/>` : `<path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>`}<circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"/></svg>`;
  NC.home = (function () {
    let h = { last: null, at: 0, confirmed: false, cruise: null };
    try { Object.assign(h, JSON.parse(localStorage.getItem("nc.home") || "{}")); } catch (e) {}
    return h;
  })();
  NC.pending = null;      // { op, at }
  function saveHome() { try { localStorage.setItem("nc.home", JSON.stringify(NC.home)); } catch (e) {} }
  const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

  NC.views.home = function () {
    const el = $("v-home"); if (!el) return;
    const c = S().conn, st = c.state, H = NC.home, P = NC.pending;
    const noBoard = S().link === false && NC.cfg.mode === "ws";
    const can = (S().caps || []).includes("cmd") && !noBoard;
    let word = "Ready", tone = "idle";
    if (P && (P.op === "lock" || P.op === "unlock")) { word = P.op === "lock" ? "Locking" : "Unlocking"; tone = "busy " + (P.op === "lock" ? "locked" : "unlocked"); }
    else if (H.last === "unlock") { word = "Unlocked"; tone = "unlocked"; }
    else if (H.last === "lock") { word = "Locked"; tone = "locked"; }
    let hint;
    if (noBoard) hint = `<span class="warn">No contact with the board. Is the phone on its Wi-Fi?</span>`;
    else if (H.failed) hint = `<span class="warn">${esc(H.failed)}</span>`;
    else if (P) hint = st === "scanning" ? "Looking for the scooter" : st === "connecting" ? "Connecting to the scooter" : "Sending to the scooter";
    else if (!can) hint = "Commands need the board with real Bluetooth";
    else hint = "";
    const when = (H.last && !P) ? `<p class="when">${hhmm(H.at)}${H.confirmed ? ", confirmed by the scooter" : ", sent"}</p>` : `<p class="when">&nbsp;</p>`;
    const dis = can && !P ? "" : "disabled";
    const cruiseOn = H.cruise === "cruiseOn";
    el.innerHTML = `<div class="remote ${tone}">
      <p class="name">${esc(c.name && c.name !== "(no name)" ? "NAVEE GT3 Pro" : "NAVEE GT3 Pro")}</p>
      <h1 class="state" aria-live="polite">${word}</h1>
      ${when}
      <div class="orb" aria-hidden="true"><span class="glow"></span>${LOCK_SVG(H.last === "unlock")}</div>
      <p class="hint">${hint}</p>
      <div class="pair">
        <button class="act unlock" data-ncmd="unlock" ${dis}>${LOCK_SVG(true)}<span>${P && P.op === "unlock" ? "Unlocking…" : "Unlock"}</span></button>
        <button class="act lock" data-ncmd="lock" ${dis}>${LOCK_SVG(false)}<span>${P && P.op === "lock" ? "Locking…" : "Lock"}</span></button>
      </div>
      <div class="cruise">
        <div><div class="ct">Cruise control</div><div class="cs">${cruiseOn ? "On. " : ""}Not verified yet</div></div>
        <button class="switch ${cruiseOn ? "on" : ""}" role="switch" aria-checked="${cruiseOn}" aria-label="Cruise control"
          data-ncmd="${cruiseOn ? "cruiseOff" : "cruiseOn"}" ${dis}><span></span></button>
      </div>
    </div>`;
  };

  // Kvitto från scootern: RX-paket på B003 som börjar 55 AA 00 51 (lås) eller 55 AA 00 52 (cruise).
  NC.bus.on("state", m => {
    if (m.t !== "pkt" || m.dir !== "rx" || !NC.pending) return;
    const want = (NC.pending.op === "lock" || NC.pending.op === "unlock") ? "55aa0051" : "55aa0052";
    if (m.hex.toLowerCase().startsWith(want)) { NC.pending.confirmed = true; }
  });
  // Resultatet från enheten ("Command X: sent …" / "NOT sent" …) avslutar väntan.
  NC.bus.on("log", m => {
    const P = NC.pending; if (!P) return;
    const label = (NC.COMMANDS.find(x => x.op === P.op) || {}).label;
    if (!label || m.msg.indexOf("Command " + label + ":") < 0) return;
    if (/: sent/.test(m.msg)) {
      setTimeout(() => {      // kvittot kommer 10–90 ms efter skrivningen - vänta in det
        const H = NC.home;
        if (P.op === "lock" || P.op === "unlock") { H.last = P.op; H.at = Date.now(); H.confirmed = !!P.confirmed; }
        else H.cruise = P.op;
        H.failed = null; NC.pending = null; saveHome(); NC.views.home();
      }, 1500);
    } else if (/NOT sent|write failed|too fast|busy/.test(m.msg)) {
      NC.home.failed = label + " was not sent. " + (/scooter not found/.test(m.msg) ? "Is the scooter on and close to the board?" : "Try again.");
      NC.pending = null; NC.views.home();
    }
  });

  NC.views.commands = function () {
    const el = $("v-commands");
    if (!canCmd()) {
      el.innerHTML = `<div class="card"><h2 style="margin-top:0">Commands</h2>
        <div class="note">Commands need real Bluetooth. The simulator cannot send them (board: NC_USE_REAL_BLE 1, or the PC program).</div></div>`;
      return;
    }
    el.innerHTML = `<div class="card"><h2 style="margin-top:0">Lock / unlock <span class="tag">CONFIRMED</span></h2>
        <div class="row">${NC.COMMANDS.filter(c => c.ok).map(c => btnFor(c, "primary")).join("")}</div>
        <div class="note">Frames: unlock <b>${NC.COMMANDS[0].hex}</b>, lock <b>${NC.COMMANDS[1].hex}</b>. Confirmed working from the board 2026-12-01.</div></div>
      <div class="card"><h2 style="margin-top:0">Cruise control <span class="tag prelim">UNVERIFIED</span></h2>
        <div class="row">${NC.COMMANDS.filter(c => !c.ok).map(c => btnFor(c, "danger")).join("")}</div>
        <div class="note warn">The scooter beeps on Cruise ON (received), but the effect is not verified. Probably enables cruise control, which engages at a steady speed. Test only on an empty, open area at low speed.</div></div>
      <div class="card"><h2 style="margin-top:0">How it is sent</h2>
        <div class="note">If the scooter is connected, the command is sent right away. If not, it connects, sends the command,
        listens for 2 seconds and disconnects (the scooter drops every connection after ~10 s).
        Max one command per 2 seconds. Results also appear in Console and Packets.</div>
        <div class="con" id="cmdOut" style="height:auto;max-height:30vh"></div></div>`;
    paintCmdLog();
  };
  function paintCmdLog() {
    const html = NC.cmdLog.map(l => `<div class="cl ${l.cls}">${esc(l.text)}</div>`).join("") || `<div class="cl sys">No commands sent yet.</div>`;
    const o = $("cmdOut"); if (o) o.innerHTML = html;
    const h = $("homeLog");      // första sidan: bara resultatet ("Unlock sent" / fel), nyast överst. Detaljer finns i dev-läget.
    if (h) {
      const short = NC.cmdLog.map(l => {
        const m = l.text.match(/^(\S+)\s+Command ([^:]+): (sent|NOT sent|write failed|too fast|Bluetooth is busy)(.*)$/);
        if (!m) return null;
        if (m[3] === "sent") return { cls: "ok", text: m[1] + "  " + m[2] + " sent \u2713" };
        return { cls: "warn", text: m[1] + "  " + m[2] + ": " + m[3] + m[4].replace(/ at \d+ ms.*$/, "") };
      }).filter(Boolean).slice(-5).reverse();
      h.innerHTML = short.map(l => `<div class="cl ${l.cls}">${esc(l.text)}</div>`).join("") || `<div class="cl sys">No commands sent yet.</div>`;
    }
  }
  NC.bus.on("log", m => {
    if (!/Command/.test(m.msg)) return;
    NC.cmdLog.push({ cls: m.level === "info" ? "sys" : "warn", text: NC.fmtTime(Date.now()).slice(0, 8) + "  " + m.msg.replace(/^Bluetooth: /, "") });
    if (NC.cmdLog.length > 30) NC.cmdLog.shift();
    paintCmdLog();
  });
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-readall]"); if (!b) return;
    b.disabled = true; setTimeout(() => { b.disabled = false; }, 4000);
    NC.send({ op: "readAll" });
    NC.bus.emit("log", { level: "info", msg: "Read all requested – see Console" });
  });
  let lastCmd = 0;
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-ncmd]"); if (!b) return;
    const c = NC.COMMANDS.find(x => x.op === b.dataset.ncmd); if (!c) return;
    if (Date.now() - lastCmd < 2000) { NC.bus.emit("log", { level: "warn", msg: "Command: too fast – wait 2 seconds" }); return; }
    // Förhandsvisningen kan visas där bekräftelserutor är blockerade (de svarar då "nej" direkt) – där frågar vi inte.
    if (c.ask && !window.NC_PREVIEW && !confirm(c.ask)) return;
    lastCmd = Date.now();
    NC.home.failed = null;
    const p = NC.pending = { op: c.op, at: Date.now(), confirmed: false };
    setTimeout(() => { if (NC.pending === p) { NC.pending = null; NC.home.failed = c.label + ": no answer from the board. Try again."; if (NC.views.home) NC.views.home(); } }, 45000);
    if (NC.views.home) NC.views.home();
    document.querySelectorAll("[data-ncmd]").forEach(x => { x.disabled = true; });
    setTimeout(() => document.querySelectorAll("#v-commands [data-ncmd]").forEach(x => { x.disabled = false; }), 2000);
    NC.bus.emit("log", { level: "info", msg: "Command " + c.label + ": sending…" });
    NC.send({ op: c.op });
  });

  NC.views.settings = function () {
    const cfg = NC.cfg;
    $("v-settings").innerHTML = `<div class="card">
      <label>Data source</label>
      <select id="cfgMode"><option value="sim" ${cfg.mode === "sim" ? "selected" : ""}>Simulator (no hardware)</option>
      <option value="ws" ${cfg.mode === "ws" ? "selected" : ""}>ESP32 via WebSocket</option></select>
      <label>ESP32 address (when WebSocket is selected)</label>
      <input id="cfgHost" value="${esc(cfg.host)}" placeholder="192.168.4.1">
      <div class="row" style="margin-top:12px"><button class="primary" data-act="saveCfg">Save &amp; reload connection</button></div>
      <div class="note">192.168.4.1 is normally the address when the phone is connected to the ESP32's own Wi-Fi (AP mode). This is an assumption that still needs to be verified.</div>
      <div class="note">Firmware: ${esc(S().fw || "–")} · Board: ${esc(S().board || "–")}</div></div>`;
  };

  NC.views.console = () => NC.console.render();
  NC.static = { console: 1, settings: 1, protocol: 1, commands: 1 };   // byggs inte om av timern (annars försvinner tangentbordsfokus). home byggs om – den har inga inmatningsfält

  NC.views.renderAll = function () {
    Object.keys(NC.views).forEach(k => { if (k !== "renderAll" && typeof NC.views[k] === "function") NC.views[k](); });
  };
})();