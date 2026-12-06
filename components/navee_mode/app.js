/* App-start: konfiguration, flikar, händelser. */
(function () {
  const $ = id => document.getElementById(id);
  const load = () => { try { return JSON.parse(localStorage.getItem("navee.cfg")) || {}; } catch (e) { return {}; } };
  // Öppnad från ESP32 (http://…) -> använd den enheten som standard; öppnad som fil -> simulator.
  const fromDevice = location.protocol === "http:" && location.hostname;
  NC.cfg = Object.assign({ mode: fromDevice ? "ws" : "sim", host: fromDevice ? location.hostname : "192.168.4.1" }, load());
  // Förhandsvisningen (dist/navee-preview.html) kör alltid den påhittade scootern, oavsett hur sidan öppnas.
  if (window.NC_PREVIEW) NC.cfg.mode = "sim";
  // PC-programmet öppnar sidan med ?wsport=8765 (kortet använder 81). Bara siffror godtas.
  const wp = parseInt(new URLSearchParams(location.search).get("wsport") || "", 10);
  NC.cfg.wsPort = (wp >= 1 && wp <= 65535) ? wp : 81;
  let transport = null, current = "home";

  // ---- dev-läge: allt utom första sidan syns bara efter knappen "dev" uppe till höger (sparas i telefonen) ----
  let dev = false;
  try { dev = localStorage.getItem("nc.dev") === "1"; } catch (e) {}
  function showView(v) {
    current = v;
    document.querySelectorAll("nav button").forEach(x => x.classList.toggle("active", x.dataset.v === v));
    document.querySelectorAll("section.view").forEach(x => x.classList.toggle("active", x.id === "v-" + v));
    renderCurrent(); window.scrollTo(0, 0);
  }
  function setDev(on) {
    dev = on;
    try { localStorage.setItem("nc.dev", on ? "1" : "0"); } catch (e) {}
    document.body.classList.toggle("dev", on);
    const b = $("devBtn"); if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    showView(on ? "dashboard" : "home");
  }
  if ($("devBtn")) $("devBtn").addEventListener("click", () => setDev(!dev));
  NC.send = cmd => { if (transport) transport.send(cmd); };

  function startTransport() {
    if (transport) transport.stop();
    NC.state.packets = []; NC.state.values = {}; NC.state.gatt = null; NC.state.mode = null; NC.state.link = true; NC.state.lastActivity = null;
    NC.state.conn = { state: "idle", name: null, addr: null, rssi: null, since: null };
    NC.state.ssid = null; NC.state.authed = true; NC.state.authError = null; NC.state.pairing = true; NC.state.caps = []; hideGate();
    transport = NC.cfg.mode === "ws" ? NC.WsTransport(NC.cfg.host, NC.cfg.wsPort) : NC.SimTransport();
    transport.start();
    paintHeader(); renderCurrent();
  }

  // ---- parkoppling: ny telefon måste skriva in koden från skärmen innan den ser BLE-status/kommandon ----
  function showGate(msg) {
    const g = $("authGate"); if (!g) return;
    g.classList.remove("hidden");
    const m = $("authMsg"); if (m) m.textContent = msg || "";
  }
  function hideGate() {
    const g = $("authGate"); if (!g) return;
    g.classList.add("hidden");
    const m = $("authMsg"); if (m) m.textContent = "";
    const i = $("authCode"); if (i) i.value = "";
  }
  function submitCode() {
    const i = $("authCode"); const code = i ? i.value.trim() : "";
    if (!code) return;
    NC.send({ op: "pair", code: code });
  }
  const authEl = $("authCode");
  if (authEl) authEl.addEventListener("keydown", e => { if (e.key === "Enter") submitCode(); });
  const authBtn = $("authSubmit");
  if (authBtn) authBtn.addEventListener("click", submitCode);

  NC.bus.on("state", m => {
    if (!transport || transport.kind !== "ws") { hideGate(); return; }   // parkoppling gäller bara riktigt kort, inte simulatorn
    if (m.t === "hello") {
      if (NC.state.pairing === false) { NC.state.authed = true; hideGate(); return; }   // PC-programmet: ingen parkoppling
      let saved = null;
      try { saved = localStorage.getItem(NC.pairingKey()); } catch (e) {}
      if (saved) NC.send({ op: "auth", token: saved });
      else showGate("");
    } else if (m.t === "auth") {
      if (NC.state.authed) hideGate();
      else showGate(NC.state.authError === "code" ? "Wrong code - try again." : "This phone needs to be paired again.");
    }
  });

  function paintHeader() {
    const m = $("modePill"), c = $("connPill"), st = NC.state;
    const sim = (st.mode || NC.cfg.mode) === "sim";
    m.textContent = sim ? "SIM" : "HW"; m.className = "pill" + (sim ? " sim" : "");
    c.textContent = st.conn.state;
    c.className = "pill" + (st.conn.state === "connected" ? " ok" : (st.conn.state === "disconnected" || !st.link ? " bad" : ""));
  }
  function renderCurrent() { if (NC.views[current]) NC.views[current](); }

  document.getElementById("tabs").addEventListener("click", e => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    showView(b.dataset.v);
  });

  document.addEventListener("click", e => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    switch (b.dataset.act) {
      case "connect": transport.send({ op: "connect" }); break;
      case "reconnect": if (transport.reconnectNow) transport.reconnectNow(); break;
      case "disconnect": transport.send({ op: "disconnect" }); break;
      case "pause": NC.state.paused = !NC.state.paused; renderCurrent(); break;
      case "expJson": case "expCsv": case "copyCsv": exportLog(b.dataset.act); break;
      case "clear": NC.state.packets = []; renderCurrent(); break;
      case "saveCfg":
        NC.cfg.mode = $("cfgMode").value; NC.cfg.host = NC.cleanHost($("cfgHost").value);
        try { localStorage.setItem("navee.cfg", JSON.stringify(NC.cfg)); } catch (err) {}
        startTransport(); break;
    }
  });

  // Rita om aktiv vy när data kommer (max ~4 ggr/s för att spara batteri).
  // ---- fel i sidans egen kod: visa dem i Konsol-fliken + en röd rad överst (telefonen har ingen DevTools) ----
  function showJsError(text) {
    NC.bus.emit("log", { level: "err", msg: "JS error: " + text });
    let bar = $("errBar");
    if (!bar) {
      bar = document.createElement("div"); bar.id = "errBar";
      bar.style.cssText = "background:#5a2020;color:#ffd0d0;padding:8px 16px;font-size:13px";
      bar.onclick = () => bar.remove();
      document.body.insertBefore(bar, document.body.firstChild);
    }
    bar.textContent = "Error in page – see the Console tab. (tap to dismiss) " + text.slice(0, 120);
  }
  window.addEventListener("error", e => showJsError((e.message || "unknown") + (e.lineno ? " (line " + e.lineno + ")" : "")));
  window.addEventListener("unhandledrejection", e => showJsError(String(e.reason && e.reason.message || e.reason)));

  // ---- filter i Paket-vyn ----
  document.addEventListener("input", e => {
    const f = NC.state.filter;
    if (e.target.id === "pfQ") f.q = e.target.value;
    else if (e.target.id === "pfDir") f.dir = e.target.value;
    else if (e.target.id === "pfChr") f.chr = e.target.value;
    else return;
    renderCurrent();
  });

  // ---- export ----
  function exportLog(kind) {
    const st = NC.state, pk = NC.filterPackets(st.packets, st.filter), msg = $("pfMsg");
    const say = t => { if (msg) { msg.textContent = t; setTimeout(() => { msg.textContent = ""; }, 2500); } };
    if (!pk.length) { say("No packets to export"); return; }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const tag = (st.mode === "sim" ? "SIM-" : "") + "navee-log-" + stamp;
    if (kind === "expJson") NC.download(tag + ".json", "application/json", NC.packetsToJson(pk, { source: st.mode || "?", board: st.board, firmware: st.fw, device: st.conn.name, filter: st.filter }));
    else if (kind === "expCsv") NC.download(tag + ".csv", "text/csv", NC.packetsToCsv(pk));
    else if (navigator.clipboard) navigator.clipboard.writeText(NC.packetsToCsv(pk)).then(() => say("Copied ✓"), () => say("Could not copy"));
    else say("Copying is not supported here");
  }

  // ---- håll skärmen tänd medan scootern är ansluten (annars pausar telefonen loggningen) ----
  let wl = null;
  async function keepAwake(on) {
    try {
      if (on && !wl && navigator.wakeLock) { wl = await navigator.wakeLock.request("screen"); wl.addEventListener("release", () => { wl = null; }); }
      else if (!on && wl) { await wl.release(); wl = null; }
    } catch (e) { /* stöds inte / nekades – inte kritiskt */ }
  }
  NC.bus.on("state", m => { if (m.t === "conn") keepAwake(NC.state.conn.state === "connected"); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(NC.state.conn.state === "connected"); });

  // Varje vy ritas bara om när något som rör den ändrats. (Annars stängs t.ex. uppfällda
  // tjänster i Explorer och scrollpositionen nollas flera gånger i sekunden.)
  const RELEVANT = { home: ["hello", "conn", "link"], dashboard: ["hello", "conn", "val", "pkt", "link"], explorer: ["gatt"], packets: ["pkt"] };
  const kinds = {};
  NC.bus.on("state", m => { kinds[m.t] = true; });
  setInterval(() => {
    const had = Object.keys(kinds).length > 0;
    if (had) paintHeader();
    const rel = RELEVANT[current];
    const need = rel && (rel.some(k => kinds[k]) || (current === "dashboard" && NC.state.conn.since));   // dashboard: räkna upp "Ansluten i"
    for (const k in kinds) delete kinds[k];
    if (need && !NC.static[current]) renderCurrent();
  }, 250);

  startTransport();
  setDev(dev);
})();