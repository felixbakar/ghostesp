/* Transportlager. Gränssnittet (app/views) pratar bara med en "transport"
 * med samma API oavsett om datan kommer från webbläsarens simulator eller
 * från firmware på ESP32 via WebSocket:
 *   transport.start()      – börja leverera meddelanden via NC.apply
 *   transport.send(obj)    – skicka kommando {op:...}
 *   transport.stop()
 */
NC.SimTransport = function () {
  let sim = null;
  return {
    kind: "sim",
    start() {
      sim = NC.SimScooter(m => NC.apply(m));
      sim.hello();
    },
    send(cmd) { if (sim) sim.handle(cmd); },
    stop() { if (sim) sim.handle({ op: "disconnect" }); sim = null; }
  };
};

NC.WsTransport = function (host, port) {
  let ws = null, retry = null, closed = false, attempt = 0, waiting = false;
  const hidden = () => typeof document !== "undefined" && document.hidden === true;

  // Exponentiell backoff 1, 2, 4, 8, max 15 s, ±20 % jitter. Nollställs när ett giltigt meddelande tagits emot.
  function schedule() {
    if (closed) return;
    if (hidden()) { waiting = true; return; }   // pausa medan sidan är dold (sparar batteri); återupptas när den visas
    const base = Math.min(15000, 1000 * Math.pow(2, attempt));
    const d = Math.round(base * (0.8 + Math.random() * 0.4));
    attempt++;
    NC.bus.emit("log", { level: "info", msg: "Reconnecting in " + (d / 1000).toFixed(1) + " s (attempt " + attempt + ")" });
    retry = setTimeout(() => { retry = null; open(); }, d);
  }
  const onVisible = () => {
    if (!hidden() && waiting && !closed) { waiting = false; attempt = 0; open(); }
  };
  function open() {
    const mine = new WebSocket("ws://" + host + ":" + (port || 81) + "/");   // kortet: port 81, PC-programmet: ?wsport=
    ws = mine;
    // Ignorera händelser från en gammal socket (t.ex. efter byte av adress/läge).
    mine.onopen = () => { if (ws === mine) { NC.state.link = true; NC.bus.emit("state", { t: "link" }); } };
    mine.onmessage = ev => {
      if (ws !== mine) return;
      if (typeof ev.data !== "string" || ev.data.length > NC.LIMITS.maxMsgChars) { NC.invalid(null, "too large or not text"); return; }
      let m;
      try { m = JSON.parse(ev.data); }
      catch (e) { NC.bus.emit("log", { level: "err", msg: "Invalid JSON from the device (" + e.message + ")" }); return; }
      if (m && m.t === "pkt" && typeof m.ts === "number") m.ts = Date.now();   // enhetens ts är uptime (ms) – stämpla med telefonens klocka
      if (NC.apply(m)) attempt = 0;   // giltigt svar = anslutningen fungerar
    };
    mine.onclose = () => {
      if (ws !== mine) return;
      // Länken till enheten är nere: scooterns läge är då okänt. Visa det ärligt.
      NC.state.link = false;
      NC.apply({ t: "conn", state: "no link" });
      schedule();
    };
    mine.onerror = () => mine.close();
  }
  return {
    kind: "ws",
    start() {
      closed = false; attempt = 0; waiting = false;
      if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", onVisible);
      open();
    },
    // "Anslut nu"-knappen: hoppa över väntetiden.
    reconnectNow() {
      if (closed || (ws && ws.readyState <= 1)) return;
      clearTimeout(retry); retry = null; attempt = 0; waiting = false; open();
    },
    send(cmd) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(cmd));
      else NC.bus.emit("log", { level: "warn", msg: "No link to the device – the command was not sent. Check that the phone is on the board's Wi-Fi." });
    },
    stop() {
      closed = true; clearTimeout(retry);
      if (typeof document !== "undefined" && document.removeEventListener) document.removeEventListener("visibilitychange", onVisible);
      const w = ws; ws = null; if (w) w.close();
    }
  };
};