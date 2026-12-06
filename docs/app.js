const AIRPORTS = {
  ORD: { name: "Chicago", lat: 41.9742, lng: -87.9073, x: 96, y: 104, cls: "ord" },
  AUH: { name: "Abu Dhabi", lat: 24.433, lng: 54.6511, x: 432, y: 158, cls: "auh" },
  CCU: { name: "Kolkata", lat: 22.6547, lng: 88.4467, x: 616, y: 168, cls: "ccu" },
};

const AIRCRAFT_NAMES = {
  B789: "Boeing 787-9 Dreamliner",
  A21N: "Airbus A321LR",
  A321: "Airbus A321LR",
};

const refreshBtn = document.getElementById("refreshBtn");
const installBtn = document.getElementById("installBtn");
const sourceBanner = document.getElementById("sourceBanner");
const overallStatusEl = document.getElementById("overallStatus");
const kolkataEtaEl = document.getElementById("kolkataEta");
const countdownLabelEl = document.getElementById("countdownLabel");
const progressPctEl = document.getElementById("progressPct");
const progressFillEl = document.getElementById("progressFill");
const lastUpdatedEl = document.getElementById("lastUpdated");
const layoverBadgeEl = document.getElementById("layoverBadge");
const flightCardsEl = document.getElementById("flightCards");
const iosHintEl = document.getElementById("iosHint");

let deferredInstallPrompt = null;

function parseUtc(str) {
  if (!str) return null;
  const iso = str.includes("T") ? str : `${str.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatIst(dateOrStr) {
  const d = dateOrStr instanceof Date ? dateOrStr : parseUtc(dateOrStr);
  if (!d) return "—";
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(d) + " IST"
  );
}

function formatDuration(ms) {
  const mins = Math.max(0, Math.round(ms / 60000));
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return hrs > 0 ? `${hrs}h ${rem}m` : `${rem}m`;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function quadPoint(p0, p1, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

function projectLatLng(lat, lng) {
  // Simple linear map calibrated between ORD (-87.9, 42.0) and CCU (88.4, 22.6)
  const x = 96 + ((lng - -87.9073) / (88.4467 - -87.9073)) * (616 - 96);
  const y = 104 + ((41.9742 - lat) / (41.9742 - 22.6547)) * (168 - 104);
  return { x: clamp(x, 24, 696), y: clamp(y, 24, 236) };
}

function legProgress(flight, now) {
  const status = (flight?.status || "scheduled").toLowerCase();
  if (status === "landed") return 1;
  if (status === "scheduled" || status === "cancelled" || status === "error") return 0;
  const dep = parseUtc(flight.dep_actual_utc || flight.dep_estimated_utc || flight.dep_time_utc);
  const arr = parseUtc(flight.arr_actual_utc || flight.arr_estimated_utc || flight.arr_time_utc);
  if (!dep || !arr || arr <= dep) return status === "active" || status === "en-route" ? 0.5 : 0;
  return clamp((now - dep) / (arr - dep), 0.03, 0.98);
}

function renderMap(ey10, ey220, now) {
  const ord = AIRPORTS.ORD;
  const auh = AIRPORTS.AUH;
  const ccu = AIRPORTS.CCU;

  const c1 = { x: (ord.x + auh.x) / 2, y: 42 };
  const c2 = { x: (auh.x + ccu.x) / 2, y: 112 };

  const leg1D = `M ${ord.x} ${ord.y} Q ${c1.x} ${c1.y} ${auh.x} ${auh.y}`;
  const leg2D = `M ${auh.x} ${auh.y} Q ${c2.x} ${c2.y} ${ccu.x} ${ccu.y}`;

  document.getElementById("leg1PathBg").setAttribute("d", leg1D);
  document.getElementById("leg2PathBg").setAttribute("d", leg2D);

  const p1 = legProgress(ey10, now);
  const p2 = legProgress(ey220, now);

  document.getElementById("leg1Path").setAttribute("d", p1 > 0 ? leg1D : "");
  document.getElementById("leg1Path").style.opacity = p1 > 0 ? "1" : "0.15";
  document.getElementById("leg2Path").setAttribute("d", p2 > 0 ? leg2D : "");
  document.getElementById("leg2Path").style.opacity = p2 > 0 ? "1" : "0.15";

  const pins = document.getElementById("airportPins");
  pins.innerHTML = Object.entries(AIRPORTS)
    .map(
      ([code, ap]) => `
        <g transform="translate(${ap.x}, ${ap.y})">
          <circle r="7" class="pin-dot ${ap.cls}" />
          <text y="24" class="pin-code">${code}</text>
          <text y="38" class="pin-city">${ap.name}</text>
        </g>
      `
    )
    .join("");

  const marker = document.getElementById("planeMarker");
  const activeLeg = p2 > 0 && p2 < 1 ? { flight: ey220, p: p2, a: auh, c: c2, b: ccu }
    : p1 > 0 && p1 < 1 ? { flight: ey10, p: p1, a: ord, c: c1, b: auh }
    : null;

  if (!activeLeg) {
    marker.classList.add("hidden");
    return;
  }

  let pt;
  if (activeLeg.flight.lat != null && activeLeg.flight.lng != null) {
    pt = projectLatLng(activeLeg.flight.lat, activeLeg.flight.lng);
  } else {
    pt = quadPoint(activeLeg.a, activeLeg.c, activeLeg.b, activeLeg.p);
  }
  marker.setAttribute("transform", `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
  marker.classList.remove("hidden");
}

function escapeHtml(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderFlightCard(f, legNumber) {
  const status = (f.status || "scheduled").toLowerCase();
  const depUtc = f.dep_actual_utc || f.dep_estimated_utc || f.dep_time_utc;
  const arrUtc = f.arr_actual_utc || f.arr_estimated_utc || f.arr_time_utc;
  const depNote = f.dep_actual_utc ? "Actual" : f.dep_estimated_utc !== f.dep_time_utc ? "Estimated" : "Scheduled";
  const arrNote = f.arr_actual_utc ? "Actual" : f.arr_estimated_utc !== f.arr_time_utc ? "Estimated" : "Scheduled";
  const aircraft = AIRCRAFT_NAMES[f.aircraft_icao] || f.aircraft_icao || "Etihad Airways";

  const delayParts = [];
  if (f.dep_delayed) delayParts.push(`Dep +${f.dep_delayed}m`);
  if (f.arr_delayed) delayParts.push(`Arr +${f.arr_delayed}m`);
  if (!delayParts.length && f.delayed) delayParts.push(`+${f.delayed}m`);

  const hasLivePos = f.lat != null && f.lng != null;
  const mapUrl = hasLivePos ? `https://maps.google.com/?q=${encodeURIComponent(`${f.lat},${f.lng}`)}` : null;

  return `
    <article class="card">
      <div class="flight-head">
        <div>
          <div class="flight-title">Leg ${legNumber} · ${escapeHtml(f.flight_iata)}</div>
          <div class="flight-sub">${escapeHtml(aircraft)}</div>
        </div>
        <span class="pill pill-${escapeHtml(status)}">${escapeHtml(status)}</span>
      </div>

      <div class="route-times">
        <div>
          <div class="airport-code">${escapeHtml(f.dep_iata || "—")}</div>
          <div class="time-ist">${escapeHtml(formatIst(depUtc))}</div>
          <div class="time-note">${depNote}${f.dep_terminal ? ` · T${escapeHtml(f.dep_terminal)}` : ""}${f.dep_gate ? ` Gate ${escapeHtml(f.dep_gate)}` : ""}</div>
        </div>
        <div class="arrow">✈</div>
        <div class="right-align">
          <div class="airport-code">${escapeHtml(f.arr_iata || "—")}</div>
          <div class="time-ist">${escapeHtml(formatIst(arrUtc))}</div>
          <div class="time-note">${arrNote}${f.arr_terminal ? ` · T${escapeHtml(f.arr_terminal)}` : ""}${f.arr_baggage ? ` Belt ${escapeHtml(f.arr_baggage)}` : ""}</div>
        </div>
      </div>

      <div class="details-list">
        ${delayParts.length ? `<div class="detail-row"><span>Delay</span><strong>${escapeHtml(delayParts.join(", "))}</strong></div>` : ""}
        ${hasLivePos ? `<div class="detail-row"><span>Telemetry</span><span>${f.alt ?? "—"} m · ${f.speed ?? "—"} km/h · <a class="map-link" href="${mapUrl}" target="_blank" rel="noopener">Live Map</a></span></div>` : ""}
        ${f.error ? `<div class="detail-row"><span>Note</span><span>${escapeHtml(f.error)}</span></div>` : ""}
      </div>
    </article>
  `;
}

function renderSummary(data) {
  const flights = data.flights || [];
  const ey10 = flights[0] || { flight_iata: "EY10", dep_iata: "ORD", arr_iata: "AUH", status: "scheduled" };
  const ey220 = flights[1] || { flight_iata: "EY220", dep_iata: "AUH", arr_iata: "CCU", status: "scheduled" };
  const now = new Date();

  if (data.source === "seed-schedule") {
    sourceBanner.textContent = "Showing scheduled preview. Live updates begin once GitHub Actions runs.";
    sourceBanner.classList.remove("hidden");
  } else {
    sourceBanner.classList.add("hidden");
  }

  const s1 = (ey10.status || "").toLowerCase();
  const s2 = (ey220.status || "").toLowerCase();
  if (s2 === "landed") {
    overallStatusEl.textContent = "Landed in Kolkata ✅";
  } else if (s2 === "active" || s2 === "en-route") {
    overallStatusEl.textContent = "Final Leg to Kolkata ✈️";
  } else if (s1 === "landed") {
    overallStatusEl.textContent = "Layover in Abu Dhabi 🕒";
  } else if (s1 === "active" || s1 === "en-route") {
    overallStatusEl.textContent = "In Flight to Abu Dhabi ✈️";
  } else {
    overallStatusEl.textContent = "Scheduled · Ready for Departure 🕒";
  }

  const finalArr = parseUtc(ey220.arr_actual_utc || ey220.arr_estimated_utc || ey220.arr_time_utc);
  kolkataEtaEl.textContent = finalArr ? formatIst(finalArr) : "—";

  const firstDep = parseUtc(ey10.dep_actual_utc || ey10.dep_estimated_utc || ey10.dep_time_utc);
  let pct = 0;
  if (firstDep && finalArr && finalArr > firstDep) {
    pct = Math.round(clamp((now - firstDep) / (finalArr - firstDep), 0, 1) * 100);
  }
  if (s2 === "landed") pct = 100;

  progressPctEl.textContent = `${pct}%`;
  progressFillEl.style.width = `${pct}%`;

  if (finalArr) {
    const diff = finalArr - now;
    countdownLabelEl.textContent = diff > 0 ? `Lands in Kolkata in ${formatDuration(diff)}` : "Arrived in Kolkata";
  } else {
    countdownLabelEl.textContent = "Kolkata ETA pending";
  }

  const auhArr = parseUtc(ey10.arr_actual_utc || ey10.arr_estimated_utc || ey10.arr_time_utc);
  const auhDep = parseUtc(ey220.dep_actual_utc || ey220.dep_estimated_utc || ey220.dep_time_utc);
  layoverBadgeEl.textContent = auhArr && auhDep && auhDep > auhArr
    ? `AUH Layover: ${formatDuration(auhDep - auhArr)}`
    : "AUH Layover: —";

  const updatedUtc = parseUtc(data.updated_at_utc);
  lastUpdatedEl.textContent = updatedUtc
    ? `Updated: ${formatIst(updatedUtc)}`
    : `Updated: ${data.updated_at_ist || "—"}`;

  renderMap(ey10, ey220, now);
  flightCardsEl.innerHTML = [renderFlightCard(ey10, 1), renderFlightCard(ey220, 2)].join("");
}

async function loadStatus() {
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Refreshing…";
  try {
    const resp = await fetch(`./data/status.json?t=${Date.now()}`, { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    renderSummary(data);
  } catch (err) {
    sourceBanner.textContent = `Could not load status.json (${err.message}).`;
    sourceBanner.classList.remove("hidden");
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.textContent = "Refresh";
  }
}

refreshBtn.addEventListener("click", loadStatus);

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installBtn.classList.remove("hidden");
});

installBtn.addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installBtn.classList.add("hidden");
});

const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
if (isIos && !isStandalone) {
  iosHintEl.classList.remove("hidden");
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

loadStatus();
setInterval(loadStatus, 5 * 60 * 1000);
