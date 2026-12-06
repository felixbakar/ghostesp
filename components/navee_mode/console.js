/* Konsol: textkommandon mot enheten.
 *
 * Säkerhetsmodell (följer docs/ASSUMPTIONS.md och projektets regler):
 *  - Läsning/prenumeration är alltid tillåtet.
 *  - Skrivning är LÅST tills man skriver `expert on` (och bekräftar) och låses igen
 *    automatiskt när anslutningen bryts.
 *  - Skrivning går bara till karakteristik som GATT-discovery rapporterat som skrivbar.
 *  - Varje skrivning kräver bekräftelse, max 20 byte, max 1 per sekund.
 *  - Ingen scripting/loopar: inget kan skicka okända paket i serie utan att du trycker.
 * Det här är ett manuellt verktyg – appen avgör inte vad paketen gör.
 */
NC.console = (function () {
  const st = { lines: [], expert: false, last: 0, watchUntil: 0, hist: [], hi: 0 };
  const MAX_LINES = 200, MAX_BYTES = 20, MIN_GAP = 1000;
  try { st.hist = JSON.parse(localStorage.getItem("navee.hist")) || []; } catch (e) {}
  st.hi = st.hist.length;

  function paint() {
    const o = document.getElementById("conOut");
    if (o) { o.innerHTML = st.lines.map(l => `<div class="cl ${l.cls}">${NC.esc(l.text)}</div>`).join(""); o.scrollTop = o.scrollHeight; }
    const b = document.getElementById("conExpert");
    if (b) { b.textContent = st.expert ? "Write: ON" : "Write: OFF"; b.className = st.expert ? "danger" : ""; }
  }
  function print(cls, text) {
    st.lines.push({ cls, text });
    if (st.lines.length > MAX_LINES) st.lines.shift();
    paint();
  }

  // "B002" eller "D0FF/B002" -> {svc, c}
  function findChr(arg) {
    const g = NC.state.gatt;
    if (!g) { print("err", "No GATT data yet. Connect first."); return null; }
    if (!arg) { print("err", "Specify a characteristic, e.g. B002."); return null; }
    const [a, b] = arg.toUpperCase().split("/");
    const want = b || a, wantSvc = b ? a : null;
    for (const s of g.services) {
      // "D0FF" ska även hitta en lång UUID som 0000D0FF-3C17-… (NAVEE-tjänsten har egen bas)
      if (wantSvc && s.uuid.toUpperCase() !== wantSvc && !(wantSvc.length === 4 && s.uuid.toUpperCase().startsWith("0000" + wantSvc))) continue;
      for (const c of s.chars) if (c.uuid.toUpperCase() === want) return { svc: s.uuid, c };
    }
    print("err", "No characteristic " + arg + " found. Type 'services'.");
    return null;
  }
  function parseHex(s) {
    const h = s.replace(/0x/gi, "").replace(/[\s,:-]/g, "");
    if (!h) { print("err", "Enter data as hex, e.g. 01 02 AB."); return null; }
    if (!/^[0-9a-fA-F]+$/.test(h) || h.length % 2) { print("err", "Invalid hex (an even number of hex digits is required)."); return null; }
    if (h.length / 2 > MAX_BYTES) { print("err", "Max " + MAX_BYTES + " bytes per write."); return null; }
    return h.toLowerCase();
  }
  function setExpert(on) {
    st.expert = on; paint();
  }

  function exec(line) {
    line = line.trim(); if (!line) return;
    st.hist.push(line); st.hist = st.hist.slice(-50); st.hi = st.hist.length;
    try { localStorage.setItem("navee.hist", JSON.stringify(st.hist)); } catch (e) {}
    print("in", "> " + line);
    const parts = line.split(/\s+/), cmd = parts[0].toLowerCase(), a = parts.slice(1);
    const connected = NC.state.conn.state === "connected";
    switch (cmd) {
      case "help":
        print("sys", "help · status · services · scan · connect · disconnect\nread <chr> · sub <chr> · readall\nwrite <chr> <hex> [norsp]   (requires 'expert on')\nexpert on|off · clear · unpair\nExamples: read B001   write D0FF/B002 01 02 03");
        break;
      case "unpair":
        if (!confirm("Forget ALL paired phones (including this one)? Everyone will need the code shown on the board's screen to pair again.")) { print("sys", "Cancelled."); break; }
        NC.send({ op: "forgetAll" });
        print("sys", "Forgetting all paired phones…");
        break;
      case "clear": st.lines = []; paint(); break;
      case "status": {
        const c = NC.state.conn;
        print("sys", `${c.state}${c.name ? " · " + c.name : ""}${c.rssi != null ? " · " + c.rssi + " dBm" : ""} · mode ${NC.state.mode || "?"} · write ${st.expert ? "ON" : "OFF"}`);
        break; }
      case "services": {
        const g = NC.state.gatt;
        if (!g) { print("err", "No GATT data yet."); break; }
        print("sys", "(" + g.status + ")\n" + g.services.map(s => s.uuid + "\n" + s.chars.map(c => "  " + c.uuid + "  [" + c.props.join(",") + "]").join("\n")).join("\n"));
        break; }
      case "scan": case "connect": NC.send({ op: "connect" }); print("sys", "Scanning and connecting…"); break;
      case "readall": NC.send({ op: "readAll" }); print("sys", "Reading every readable characteristic (read-only)…"); break;
      case "disconnect": NC.send({ op: "disconnect" }); break;
      case "expert":
        if (a[0] === "on") {
          if (!connected) { print("err", "Connect first."); break; }
          if (!confirm("Write mode sends raw data to the scooter's controller. Unknown packets can cause unexpected effects.\n\nKeep the scooter parked with the wheels off the ground and no rider.\n\nEnable write mode?")) { print("sys", "Cancelled."); break; }
          setExpert(true); print("sys", "Write mode ON. It locks automatically if the connection drops.");
        } else if (a[0] === "off") { setExpert(false); print("sys", "Write mode OFF."); }
        else print("err", "Usage: expert on | expert off");
        break;
      case "read": case "sub": {
        if (!connected) { print("err", "Not connected."); break; }
        const r = findChr(a[0]); if (!r) break;
        const need = cmd === "read" ? ["read"] : ["notify", "indicate"];
        if (!need.some(p => r.c.props.includes(p))) { print("err", r.c.uuid + " does not support " + (cmd === "read" ? "read" : "notify/indicate") + "."); break; }
        st.watchUntil = Date.now() + 2000;
        NC.send({ op: cmd, svc: r.svc, chr: r.c.uuid });
        print("sys", (cmd === "read" ? "Reading " : "Subscribing to ") + r.svc + "/" + r.c.uuid);
        break; }
      case "write": {
        if (!st.expert) { print("err", "Writing is locked. Type 'expert on' first."); break; }
        if (!connected) { print("err", "Not connected."); break; }
        const r = findChr(a[0]); if (!r) break;
        const canW = r.c.props.includes("write"), canN = r.c.props.includes("writeNoRsp");
        if (!canW && !canN) { print("err", r.c.uuid + " is not writable according to GATT discovery."); break; }
        const noRspFlag = a.slice(1).some(x => x.toLowerCase() === "norsp");
        if (noRspFlag && !canN) { print("err", r.c.uuid + " does not support write without response."); break; }
        const hex = parseHex(a.slice(1).filter(x => x.toLowerCase() !== "norsp").join(" ")); if (!hex) break;
        const gap = Date.now() - st.last;
        if (gap < MIN_GAP) { print("err", "Too fast – wait " + Math.ceil((MIN_GAP - gap) / 1000) + " s."); break; }
        const noRsp = noRspFlag || !canW;
        if (!confirm("Send " + hex.length / 2 + " bytes to " + r.svc + "/" + r.c.uuid + "?\n\n" + NC.fmtHex(hex) + "\n\nThe content is unverified – we do not know what it does.")) { print("sys", "Cancelled."); break; }
        st.last = Date.now(); st.watchUntil = Date.now() + 2000;
        NC.send({ op: "write", svc: r.svc, chr: r.c.uuid, hex, noRsp });
        print("tx", "→ TX " + r.svc + "/" + r.c.uuid + "  " + NC.fmtHex(hex) + "  (" + hex.length / 2 + " B" + (noRsp ? ", no response" : "") + ")");
        break; }
      default: print("err", "Unknown command '" + cmd + "'. Type 'help'.");
    }
  }

  // Visa svar som kommer inom 2 s efter read/sub/write.
  NC.bus.on("state", m => {
    if (m.t === "pkt" && m.dir === "rx" && Date.now() < st.watchUntil)
      print("rx", "← RX " + m.svc + "/" + m.chr + "  " + NC.fmtHex(m.hex) + "  (" + m.hex.length / 2 + " B)");
    if (m.t === "conn" && m.state !== "connected" && st.expert) { setExpert(false); print("sys", "Connection lost – write mode locked."); }
  });
  // Loggrader från firmware/webben: info (grå), warn (gul), err (röd).
  NC.bus.on("log", m => print(m.level === "err" ? "err" : (m.level === "warn" ? "warn" : "sys"),
    (m.level === "err" ? "ERROR: " : (m.level === "warn" ? "WARNING: " : "")) + m.msg));

  function render() {
    const root = document.getElementById("v-console");
    if (!document.getElementById("conOut")) {
      root.innerHTML = `<div class="row" style="margin-bottom:8px">
        <button id="conExpert" data-con="expert">Write: OFF</button>
        <span class="chips row"><button data-con-run="help">help</button><button data-con-run="services">services</button><button data-con-run="status">status</button></span></div>
        <div class="con" id="conOut"></div>
        <div class="row" style="margin-top:8px;flex-wrap:nowrap">
          <input id="conIn" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="help">
          <button class="primary" data-con="send">Run</button></div>
        <div class="note warn">Writing is locked by default. Packets you send are unverified – we do not know what they do. There is deliberately no scripting or looping.</div>`;
      if (!st.lines.length) print("sys", "NAVEE console. Type 'help'.");
    }
    paint();
  }

  document.addEventListener("click", e => {
    const t = e.target.closest("[data-con],[data-con-run]"); if (!t) return;
    const inp = document.getElementById("conIn");
    if (t.dataset.conRun) { exec(t.dataset.conRun); return; }
    if (t.dataset.con === "send") { exec(inp.value); inp.value = ""; inp.focus(); }
    if (t.dataset.con === "expert") exec(st.expert ? "expert off" : "expert on");
  });
  document.addEventListener("keydown", e => {
    if (e.target.id !== "conIn") return;
    if (e.key === "Enter") { exec(e.target.value); e.target.value = ""; }
    else if (e.key === "ArrowUp" && st.hi > 0) { st.hi--; e.target.value = st.hist[st.hi] || ""; e.preventDefault(); }
    else if (e.key === "ArrowDown") { st.hi = Math.min(st.hist.length, st.hi + 1); e.target.value = st.hist[st.hi] || ""; e.preventDefault(); }
  });

  return { render, exec, state: st };
})();