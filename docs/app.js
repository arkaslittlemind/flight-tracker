const AIRPORTS = {
  ORD: { city: "Chicago", lat: 41.9742, lng: -87.9073, cls: "ord" },
  AUH: { city: "Abu Dhabi", lat: 24.433, lng: 54.6511, cls: "auh" },
  CCU: { city: "Kolkata", lat: 22.6547, lng: 88.4467, cls: "ccu" },
};

const AIRCRAFT_SPECS = {
  B789: {
    name: "Boeing 787-9 Dreamliner",
    role: "Long-Haul Widebody",
    cruise: "903 km/h · Mach 0.85",
    ceiling: "43,100 ft (13,100 m)",
    range: "14,010 km",
    engines: "2 × GEnx-1B",
    shape: "widebody",
  },
  A21N: {
    name: "Airbus A321LR",
    role: "Long-Range Narrowbody",
    cruise: "833 km/h · Mach 0.78",
    ceiling: "39,800 ft (12,130 m)",
    range: "7,400 km",
    engines: "2 × CFM LEAP-1A",
    shape: "narrowbody",
  },
  A321: {
    name: "Airbus A321LR",
    role: "Long-Range Narrowbody",
    cruise: "833 km/h · Mach 0.78",
    ceiling: "39,800 ft (12,130 m)",
    range: "7,400 km",
    engines: "2 × CFM LEAP-1A",
    shape: "narrowbody",
  },
};

const DEFAULT_AIRCRAFT_BY_FLIGHT = {
  EY10: "B789",
  EY220: "A21N",
};

const radarStageEl = document.getElementById("radarStage");
const expandMapBtn = document.getElementById("expandMapBtn");
const refreshBtn = document.getElementById("refreshBtn");
const installBtn = document.getElementById("installBtn");
const sourceBanner = document.getElementById("sourceBanner");
const hudStatusText = document.getElementById("hudStatusText");
const liveDot = document.getElementById("liveDot");
const kolkataEtaEl = document.getElementById("kolkataEta");
const countdownChipEl = document.getElementById("countdownChip");
const progressPctEl = document.getElementById("progressPct");
const progressFillEl = document.getElementById("progressFill");
const progressPlaneEl = document.getElementById("progressPlane");
const lastUpdatedEl = document.getElementById("lastUpdated");
const layoverBadgeEl = document.getElementById("layoverBadge");
const flightCardsEl = document.getElementById("flightCards");
const aircraftCardsEl = document.getElementById("aircraftCards");
const itineraryPanelEl = document.getElementById("itineraryPanel");
const aircraftPanelEl = document.getElementById("aircraftPanel");
const iosHintEl = document.getElementById("iosHint");
const segButtons = Array.from(document.querySelectorAll(".seg-btn"));
const viewTabs = Array.from(document.querySelectorAll(".view-tab"));

let deferredInstallPrompt = null;
let leafletMap = null;
let radarLayers = null;
let currentFocus = "all";
let lastData = null;

function parseUtc(str) {
  if (!str) return null;
  const iso = str.includes("T") ? str : `${str.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatIstParts(dateOrStr) {
  const d = dateOrStr instanceof Date ? dateOrStr : parseUtc(dateOrStr);
  if (!d) return { time: "—", date: "—" };
  const date = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
  return { date, time };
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

function escapeHtml(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function haversineKm(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(s)));
}

function greatCirclePoints(a, b, steps = 48) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const lat1 = toRad(a.lat);
  const lon1 = toRad(a.lng);
  const lat2 = toRad(b.lat);
  const lon2 = toRad(b.lng);

  const d =
    2 *
    Math.asin(
      Math.sqrt(
        Math.sin((lat2 - lat1) / 2) ** 2 +
          Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2
      )
    );
  if (d === 0) return [[a.lat, a.lng], [b.lat, b.lng]];

  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
    const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
    const z = A * Math.sin(lat1) + B * Math.sin(lat2);
    pts.push([toDeg(Math.atan2(z, Math.sqrt(x * x + y * y))), toDeg(Math.atan2(y, x))]);
  }
  return pts;
}

function bearingDeg(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const dLon = toRad(b[1] - a[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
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

function initLeafletMap() {
  if (typeof window.L === "undefined") {
    document.getElementById("leafletMap").classList.add("hidden");
    document.getElementById("fallbackRadar").classList.remove("hidden");
    return;
  }

  leafletMap = L.map("leafletMap", {
    zoomControl: false,
    worldCopyJump: false,
    minZoom: 2,
    maxZoom: 12,
  });

  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 16,
      attribution: "Tiles &copy; Esri",
    }
  ).addTo(leafletMap);

  radarLayers = L.layerGroup().addTo(leafletMap);
}

function focusMap(focusKey, ey10, ey220) {
  if (!leafletMap) return;
  const ord = [AIRPORTS.ORD.lat, AIRPORTS.ORD.lng];
  const auh = [AIRPORTS.AUH.lat, AIRPORTS.AUH.lng];
  const ccu = [AIRPORTS.CCU.lat, AIRPORTS.CCU.lng];

  let bounds;
  if (focusKey === "EY10") {
    const pts = [ord, auh];
    if (ey10?.lat != null && ey10?.lng != null) pts.push([ey10.lat, ey10.lng]);
    bounds = L.latLngBounds(pts);
  } else if (focusKey === "EY220") {
    const pts = [auh, ccu];
    if (ey220?.lat != null && ey220?.lng != null) pts.push([ey220.lat, ey220.lng]);
    bounds = L.latLngBounds(pts);
  } else {
    bounds = L.latLngBounds([ord, auh, ccu]);
  }
  leafletMap.fitBounds(bounds, { padding: [42, 42], maxZoom: 6 });
}

function renderRadarMap(ey10, ey220, now) {
  if (!leafletMap || !radarLayers) return;
  radarLayers.clearLayers();

  const leg1Pts = greatCirclePoints(AIRPORTS.ORD, AIRPORTS.AUH);
  const leg2Pts = greatCirclePoints(AIRPORTS.AUH, AIRPORTS.CCU);

  const p1 = legProgress(ey10, now);
  const p2 = legProgress(ey220, now);

  const drawLeg = (pts, progress, activeColor) => {
    L.polyline(pts, {
      color: "#52525b",
      weight: 1.8,
      opacity: 0.5,
      dashArray: "4 7",
    }).addTo(radarLayers);

    if (progress > 0) {
      const splitIdx = Math.max(2, Math.round((pts.length - 1) * progress) + 1);
      const completed = pts.slice(0, splitIdx);
      L.polyline(completed, {
        color: activeColor,
        weight: 6,
        opacity: 0.16,
      }).addTo(radarLayers);
      L.polyline(completed, {
        color: activeColor,
        weight: 2.5,
        opacity: 0.95,
      }).addTo(radarLayers);
    }
  };

  drawLeg(leg1Pts, p1, "#e2b857");
  drawLeg(leg2Pts, p2, "#e2b857");

  Object.entries(AIRPORTS).forEach(([code, ap]) => {
    const icon = L.divIcon({
      className: "",
      iconSize: [0, 0],
      html: `<div class="ap-marker"><span class="ap-dot ${ap.cls}"></span><span class="ap-tag">${code}</span></div>`,
    });
    L.marker([ap.lat, ap.lng], { icon, interactive: true })
      .bindPopup(`<strong>${code}</strong> · ${ap.city}`)
      .addTo(radarLayers);
  });

  const activeCandidate =
    ey220?.lat != null && ey220?.lng != null && ["active", "en-route"].includes((ey220.status || "").toLowerCase())
      ? { flight: ey220, pts: leg2Pts, p: p2 }
      : ey10?.lat != null && ey10?.lng != null && ["active", "en-route"].includes((ey10.status || "").toLowerCase())
        ? { flight: ey10, pts: leg1Pts, p: p1 }
        : p2 > 0 && p2 < 1
          ? { flight: ey220, pts: leg2Pts, p: p2 }
          : p1 > 0 && p1 < 1
            ? { flight: ey10, pts: leg1Pts, p: p1 }
            : null;

  if (activeCandidate) {
    const { flight, pts, p } = activeCandidate;
    const idx = clamp(Math.round((pts.length - 1) * p), 0, pts.length - 2);
    const pos = flight.lat != null && flight.lng != null ? [flight.lat, flight.lng] : pts[idx];
    const heading = flight.dir != null ? flight.dir : bearingDeg(pts[idx], pts[idx + 1]);

    const planeIcon = L.divIcon({
      className: "",
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      html: `
        <div class="plane-icon-wrap">
          <span class="plane-halo"></span>
          <svg width="22" height="22" viewBox="0 0 24 24" style="transform: rotate(${heading}deg); position: relative;">
            <path d="M12 2l2.2 6.8L21 11v2l-6.8-1.3V17l2.3 1.7V20L12 18.8 7.5 20v-1.3L9.8 17v-5.3L3 13v-2l6.8-2.2z" fill="#e2b857" stroke="#09090b" stroke-width="0.9"/>
          </svg>
        </div>
      `,
    });
    L.marker(pos, { icon: planeIcon })
      .bindPopup(`<strong>${flight.flight_iata}</strong> · ${flight.alt != null ? `${flight.alt}m` : "Live"}`)
      .addTo(radarLayers);
  }

  focusMap(currentFocus, ey10, ey220);
}

function renderFlightCard(f, legNumber) {
  const status = (f.status || "scheduled").toLowerCase();
  const depSched = parseUtc(f.dep_time_utc);
  const depBest = parseUtc(f.dep_actual_utc || f.dep_estimated_utc || f.dep_time_utc);
  const arrSched = parseUtc(f.arr_time_utc);
  const arrBest = parseUtc(f.arr_actual_utc || f.arr_estimated_utc || f.arr_time_utc);

  const depShifted = depSched && depBest && Math.abs(depBest - depSched) >= 60000;
  const arrShifted = arrSched && arrBest && Math.abs(arrBest - arrSched) >= 60000;
  const duration = depBest && arrBest && arrBest > depBest ? formatDuration(arrBest - depBest) : "—";

  const aircraftCode = f.aircraft_icao || DEFAULT_AIRCRAFT_BY_FLIGHT[f.flight_iata] || "";
  const aircraft = AIRCRAFT_SPECS[aircraftCode]?.name || aircraftCode || "Etihad Airways";
  const depCity = AIRPORTS[f.dep_iata]?.city || f.dep_iata || "Origin";
  const arrCity = AIRPORTS[f.arr_iata]?.city || f.arr_iata || "Destination";

  const depGateStr = [f.dep_terminal ? `T${f.dep_terminal}` : "", f.dep_gate ? `Gate ${f.dep_gate}` : ""]
    .filter(Boolean)
    .join(" · ");
  const arrFacilityStr = [
    f.arr_terminal ? `T${f.arr_terminal}` : "",
    f.arr_gate ? `Gate ${f.arr_gate}` : "",
    f.arr_baggage ? `Belt ${f.arr_baggage}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const delayParts = [];
  if (f.dep_delayed) delayParts.push(`Dep +${f.dep_delayed}m`);
  if (f.arr_delayed) delayParts.push(`Arr +${f.arr_delayed}m`);
  if (!delayParts.length && f.delayed) delayParts.push(`+${f.delayed}m`);

  const hasLivePos = f.lat != null && f.lng != null;
  const telemetry = hasLivePos
    ? `${f.alt != null ? `${f.alt} m` : "Ground"}${f.speed != null ? ` · ${f.speed} km/h` : ""}${f.dir != null ? ` · ${f.dir}°` : ""}`
    : status === "landed"
      ? "At gate"
      : "Pre-flight";

  const mapUrl = hasLivePos ? `https://maps.google.com/?q=${encodeURIComponent(`${f.lat},${f.lng}`)}` : null;
  const fr24Url = `https://www.flightradar24.com/data/flights/${encodeURIComponent((f.flight_iata || "").toLowerCase())}`;

  const depBestParts = formatIstParts(depBest);
  const depSchedParts = formatIstParts(depSched);
  const arrBestParts = formatIstParts(arrBest);
  const arrSchedParts = formatIstParts(arrSched);

  return `
    <article class="leg-card">
      <div class="leg-head">
        <div>
          <div class="leg-title-row">
            <span class="ey-badge">${escapeHtml(f.flight_iata)}</span>
            <span class="leg-id">Leg ${legNumber}</span>
          </div>
          <div class="leg-aircraft">${escapeHtml(aircraft)}</div>
        </div>
        <span class="pill pill-${escapeHtml(status)}">${escapeHtml(status)}</span>
      </div>

      <div class="bp-route">
        <div>
          <div class="bp-code">${escapeHtml(f.dep_iata || "—")}</div>
          <div class="bp-city">${escapeHtml(depCity)}</div>
          <div class="bp-time">${escapeHtml(depBestParts.time)}<span class="bp-tz">IST</span></div>
          <div class="bp-sched">${escapeHtml(depBestParts.date)} · ${
            depShifted
              ? `<span class="bp-sched-strike">${escapeHtml(depSchedParts.time)}</span>`
              : f.dep_actual_utc
                ? "Actual"
                : "Scheduled"
          }</div>
          ${depGateStr ? `<span class="bp-facility">${escapeHtml(depGateStr)}</span>` : ""}
        </div>

        <div class="bp-center">
          <div class="bp-line-wrap">
            <span class="bp-line"></span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" transform="rotate(90 12 12)" />
            </svg>
            <span class="bp-line"></span>
          </div>
          <div class="bp-arc">${escapeHtml(duration)}</div>
        </div>

        <div class="right-align">
          <div class="bp-code">${escapeHtml(f.arr_iata || "—")}</div>
          <div class="bp-city">${escapeHtml(arrCity)}</div>
          <div class="bp-time">${escapeHtml(arrBestParts.time)}<span class="bp-tz">IST</span></div>
          <div class="bp-sched">${escapeHtml(arrBestParts.date)} · ${
            arrShifted
              ? `<span class="bp-sched-strike">${escapeHtml(arrSchedParts.time)}</span>`
              : f.arr_actual_utc
                ? "Actual"
                : "Scheduled"
          }</div>
          ${arrFacilityStr ? `<span class="bp-facility">${escapeHtml(arrFacilityStr)}</span>` : ""}
        </div>
      </div>

      <div class="leg-meta-bar">
        <div class="meta-items">
          <span class="meta-status ${delayParts.length ? "delay" : ""}">${escapeHtml(delayParts.length ? delayParts.join(" · ") : "On Schedule")}</span>
          <span class="meta-dot">·</span>
          <span class="telemetry-pill">${escapeHtml(telemetry)}</span>
        </div>
        <div class="leg-links">
          ${mapUrl ? `<a class="map-link" href="${mapUrl}" target="_blank" rel="noopener">Pin ↗</a>` : ""}
          <a class="map-link" href="${fr24Url}" target="_blank" rel="noopener">FR24 ↗</a>
        </div>
      </div>
    </article>
  `;
}

function renderAircraftSvg(shape) {
  if (shape === "widebody") {
    return `
      <svg width="168" height="64" viewBox="0 0 220 80" fill="none" aria-hidden="true">
        <path d="M18 44h158c16 0 28-4 32-8-6-5-18-8-34-8H116L84 6H70l14 22H36L20 14H10l8 16-8 14h8z" fill="rgba(226,184,87,0.16)" stroke="#e2b857" stroke-width="1.4" stroke-linejoin="round"/>
        <ellipse cx="96" cy="48" rx="12" ry="4" fill="#181a20" stroke="#e2b857" stroke-width="1.2"/>
        <path d="M174 32h14c4 0 7 2 8 4h-22v-4z" fill="#e2b857" opacity="0.65"/>
      </svg>
    `;
  }
  return `
    <svg width="156" height="64" viewBox="0 0 220 80" fill="none" aria-hidden="true">
      <path d="M24 44h144c14 0 24-3 28-7-5-4-15-7-29-7H114L88 11H76l12 19H42L28 17H18l7 14-7 13h6z" fill="rgba(226,184,87,0.14)" stroke="#e2b857" stroke-width="1.4" stroke-linejoin="round"/>
      <ellipse cx="98" cy="47" rx="9" ry="3.2" fill="#181a20" stroke="#e2b857" stroke-width="1.2"/>
      <path d="M166 33h12c3 0 5 1.5 6 3h-18v-3z" fill="#e2b857" opacity="0.65"/>
    </svg>
  `;
}

function renderAircraftCard(f, legNumber) {
  const icao = f.aircraft_icao || DEFAULT_AIRCRAFT_BY_FLIGHT[f.flight_iata] || "B789";
  const spec = AIRCRAFT_SPECS[icao] || AIRCRAFT_SPECS.B789;
  const depAp = AIRPORTS[f.dep_iata];
  const arrAp = AIRPORTS[f.arr_iata];
  const distKm = depAp && arrAp ? haversineKm(depAp, arrAp) : null;
  const distStr = distKm ? `${distKm.toLocaleString("en-IN")} km` : "—";
  const coordsStr = f.lat != null && f.lng != null ? `${Number(f.lat).toFixed(2)}°, ${Number(f.lng).toFixed(2)}°` : "Not transmitting";

  return `
    <article class="aircraft-card">
      <div class="aircraft-card-head">
        <div>
          <div class="leg-title-row">
            <span class="ey-badge">${escapeHtml(f.flight_iata)}</span>
            <span class="aircraft-title">${escapeHtml(spec.name)}</span>
          </div>
          <div class="aircraft-subtitle">Leg ${legNumber} · ${escapeHtml(f.dep_iata)} → ${escapeHtml(f.arr_iata)} · ${escapeHtml(spec.role)}</div>
        </div>
      </div>

      <div class="aircraft-visual">
        ${renderAircraftSvg(spec.shape)}
        <span class="aircraft-icao-watermark">ICAO · ${escapeHtml(icao)}</span>
      </div>

      <div class="spec-list">
        <div class="spec-row">
          <span class="spec-label">Great-Circle Route</span>
          <span class="spec-val">${escapeHtml(distStr)}</span>
        </div>
        <div class="spec-row">
          <span class="spec-label">Cruise Speed</span>
          <span class="spec-val">${escapeHtml(spec.cruise)}</span>
        </div>
        <div class="spec-row">
          <span class="spec-label">Powerplant</span>
          <span class="spec-val">${escapeHtml(spec.engines)}</span>
        </div>
        <div class="spec-row">
          <span class="spec-label">Max Range</span>
          <span class="spec-val">${escapeHtml(spec.range)}</span>
        </div>
        <div class="spec-row">
          <span class="spec-label">Last Position</span>
          <span class="spec-val">${escapeHtml(coordsStr)}</span>
        </div>
        <div class="spec-row">
          <span class="spec-label">Heading / Alt</span>
          <span class="spec-val">${f.dir != null ? `${f.dir}°` : "—"}${f.alt != null ? ` · ${f.alt} m` : ""}</span>
        </div>
      </div>
    </article>
  `;
}

function renderSummary(data) {
  lastData = data;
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
  const isAirborne = ["active", "en-route"].includes(s1) || ["active", "en-route"].includes(s2);
  liveDot.classList.toggle("active", isAirborne);

  if (s2 === "landed") {
    hudStatusText.textContent = "Landed in Kolkata";
  } else if (s2 === "active" || s2 === "en-route") {
    hudStatusText.textContent = "EY 220 En Route to Kolkata";
  } else if (s1 === "landed") {
    hudStatusText.textContent = "Layover at Abu Dhabi";
  } else if (s1 === "active" || s1 === "en-route") {
    hudStatusText.textContent = "EY 10 En Route to Abu Dhabi";
  } else {
    hudStatusText.textContent = "Scheduled · ORD → CCU";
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
  progressPlaneEl.style.left = `${clamp(pct, 3, 97)}%`;

  if (finalArr) {
    const diff = finalArr - now;
    const isArrived = s2 === "landed" || diff <= 0;
    countdownChipEl.classList.toggle("arrived", s2 === "landed");
    countdownChipEl.textContent = diff > 0 ? `In ${formatDuration(diff)}` : isArrived ? "Arrived" : "Completed";
  } else {
    countdownChipEl.classList.remove("arrived");
    countdownChipEl.textContent = "Pending";
  }

  const auhArr = parseUtc(ey10.arr_actual_utc || ey10.arr_estimated_utc || ey10.arr_time_utc);
  const auhDep = parseUtc(ey220.dep_actual_utc || ey220.dep_estimated_utc || ey220.dep_time_utc);
  layoverBadgeEl.textContent =
    auhArr && auhDep && auhDep > auhArr
      ? `AUH Layover · ${formatDuration(auhDep - auhArr)}`
      : "AUH Layover · —";

  const updatedUtc = parseUtc(data.updated_at_utc);
  lastUpdatedEl.textContent = updatedUtc
    ? `Synced ${formatIst(updatedUtc)}`
    : `Synced ${data.updated_at_ist || "—"}`;

  renderRadarMap(ey10, ey220, now);
  flightCardsEl.innerHTML = [renderFlightCard(ey10, 1), renderFlightCard(ey220, 2)].join("");
  aircraftCardsEl.innerHTML = [renderAircraftCard(ey10, 1), renderAircraftCard(ey220, 2)].join("");
}

async function loadStatus() {
  refreshBtn.disabled = true;
  refreshBtn.classList.add("spinning");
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
    refreshBtn.classList.remove("spinning");
  }
}

segButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    currentFocus = btn.dataset.focus || "all";
    segButtons.forEach((b) => b.classList.toggle("active", b === btn));
    if (lastData?.flights) {
      focusMap(currentFocus, lastData.flights[0], lastData.flights[1]);
    }
  });
});

viewTabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    const view = tab.dataset.view;
    viewTabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    itineraryPanelEl.classList.toggle("hidden", view !== "itinerary");
    aircraftPanelEl.classList.toggle("hidden", view !== "aircraft");
  });
});

if (expandMapBtn) {
  expandMapBtn.addEventListener("click", () => {
    radarStageEl.classList.toggle("expanded");
    setTimeout(() => {
      if (leafletMap) {
        leafletMap.invalidateSize();
        if (lastData?.flights) {
          focusMap(currentFocus, lastData.flights[0], lastData.flights[1]);
        }
      }
    }, 300);
  });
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

initLeafletMap();
loadStatus();
setInterval(loadStatus, 5 * 60 * 1000);
