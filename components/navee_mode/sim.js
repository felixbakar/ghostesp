/* Simulerad scooter – används när ingen riktig hårdvara är ansluten.
 *
 * VIKTIGT: Detta är INTE NAVEE GT3 Pros verkliga protokoll. Paketen är
 * slumpdata och de avkodade värdena är påhittade, och märks alltid med
 * src:"sim" så att de aldrig kan förväxlas med verkliga mätvärden.
 * UUID:erna D0FF/B001/B002/B003 är de PRELIMINÄRA från tidigare
 * undersökningar och är här bara för att testa gränssnittet.
 */
NC.SIM_CMDS = { unlock: ["Unlock", "55aa0051010051fefd"], lock: ["Lock", "55aa0051010152fefd"],
  cruiseOn: ["Cruise ON", "55aa0052010153fefd"], cruiseOff: ["Cruise OFF", "55aa0052010052fefd"] };
NC.SimScooter = function (emit) {
  let timers = [], connectedAt = 0, speed = 0, on = false;

  const GATT = {
    t: "gatt", status: "preliminary-sim",
    services: [
      { uuid: "D0FF", chars: [
        { uuid: "B001", props: ["read"], descs: [] },
        { uuid: "B002", props: ["write", "writeNoRsp"], descs: [] },
        { uuid: "B003", props: ["notify"], descs: ["2902"] }
      ] },
      { uuid: "1800", chars: [ { uuid: "2A00", props: ["read"], descs: [] } ] }
    ]
  };

  function rndHex(n) {
    let s = ""; for (let i = 0; i < n; i++) s += Math.floor(Math.random() * 256).toString(16).padStart(2, "0");
    return s;
  }
  function stop() { timers.forEach(clearInterval); timers = []; on = false; }

  function startStreams() {
    connectedAt = Date.now(); on = true;
    emit({ t: "conn", state: "connected", name: "SIM-SCOOTER", addr: "00:00:00:00:00:00", rssi: -60, since: connectedAt });
    emit(GATT);
    timers.push(setInterval(() => {
      emit({ t: "pkt", ts: Date.now(), dir: "rx", svc: "D0FF", chr: "B003", hex: rndHex(8 + Math.floor(Math.random() * 8)) });
    }, 700));
    timers.push(setInterval(() => {
      emit({ t: "pkt", ts: Date.now(), dir: "tx", svc: "D0FF", chr: "B002", hex: rndHex(4) });
    }, 3100));
    timers.push(setInterval(() => {
      emit({ t: "conn", state: "connected", rssi: -55 - Math.floor(Math.random() * 15) });
      speed = Math.max(0, Math.min(25, speed + (Math.random() * 6 - 3)));
      emit({ t: "val", key: "speed", value: speed.toFixed(1), unit: "km/h", src: "sim" });
      emit({ t: "val", key: "battery", value: 78, unit: "%", src: "sim" });
      emit({ t: "val", key: "temp", value: (24 + Math.random() * 3).toFixed(1), unit: "°C", src: "sim" });
    }, 1000));
  }

  return {
    hello() { emit({ t: "hello", mode: "sim", board: "simulator", fw: "web-sim 0.1", caps: ["cmd"] }); },
    handle(cmd) {
      if (cmd.op === "connect" || cmd.op === "scan") {
        stop();
        emit({ t: "conn", state: "scanning" });
        timers.push(setTimeout(() => { emit({ t: "conn", state: "connecting", name: "SIM-SCOOTER" }); }, 800));
        timers.push(setTimeout(() => { stop(); startStreams(); }, 1800));
      } else if (cmd.op === "read" && on) {
        emit({ t: "pkt", ts: Date.now(), dir: "rx", svc: cmd.svc, chr: cmd.chr, hex: rndHex(2) });
      } else if (cmd.op === "sub" && on) {
        emit({ t: "log", level: "info", msg: "(sim) notifications are already on" });
      } else if (cmd.op === "write" && on) {
        // Simulatorn gör ingenting med datan; svarar bara med slumpbytes.
        emit({ t: "pkt", ts: Date.now(), dir: "tx", svc: cmd.svc, chr: cmd.chr, hex: cmd.hex });
        timers.push(setTimeout(() => emit({ t: "pkt", ts: Date.now(), dir: "rx", svc: "D0FF", chr: "B003", hex: rndHex(4) }), 300));
      } else if (cmd.op === "readAll") {
        timers.push(setTimeout(() => {
          emit({ t: "log", level: "info", msg: "Bluetooth: read 2A00 = \"NAVEE\" (SIMULATED)" });
          emit({ t: "log", level: "info", msg: "Bluetooth: Read all: done (SIMULATED - made-up values)" });
        }, 700));
      } else if (NC.SIM_CMDS[cmd.op]) {
        // Påhittat svar med samma text som kortet skickar, så att förhandsvisningen ser ut som på riktigt.
        const [label, hex] = NC.SIM_CMDS[cmd.op];
        timers.push(setTimeout(() => {
          emit({ t: "pkt", ts: Date.now(), dir: "tx", svc: "D0FF", chr: "B002", hex: hex });
          // samma sorts kvitto som den riktiga scootern skickar (55 AA 00 <cmd> 01 00 <sum> FE FD)
          const cmdb = hex.slice(6, 8), ck = ((0xAA + parseInt(cmdb, 16) + 1) & 0xFF).toString(16).padStart(2, "0");
          emit({ t: "log", level: "info", msg: "Bluetooth: Command " + label + ": sent (SIMULATED - nothing was sent to a scooter)" });
          setTimeout(() => emit({ t: "pkt", ts: Date.now(), dir: "rx", svc: "D0FF", chr: "B003", hex: "55aa00" + cmdb + "0100" + ck + "fefd" }), 60);
        }, 600));
      } else if (cmd.op === "disconnect") {
        stop(); emit({ t: "conn", state: "disconnected" });
      }
    }
  };
};