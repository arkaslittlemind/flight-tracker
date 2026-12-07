import html
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

IST = timezone(timedelta(hours=5, minutes=30), "IST")

# Active windows cover:
# 1) Dec 7-8 rotation (EY10/ETD76T arriving AUH Dec 7 -> EY220 arriving CCU Dec 8 early morning)
# 2) Dec 11-13 rotation (ORD departure Dec 11 evening IST -> CCU arrival Dec 13 morning IST)
DEFAULT_WINDOW_START = datetime(2026, 12, 11, 20, 0, tzinfo=IST)
DEFAULT_WINDOW_END = datetime(2026, 12, 13, 8, 0, tzinfo=IST)
ACTIVE_WINDOWS = (
    (datetime(2026, 12, 7, 12, 0, tzinfo=IST), datetime(2026, 12, 8, 8, 0, tzinfo=IST)),
    (DEFAULT_WINDOW_START, DEFAULT_WINDOW_END),
)
DEFAULT_STATUS_JSON = Path("docs/data/status.json")

# Expected departure dates (local airport date) per tracking window for Aviationstack selection.
TARGET_FLIGHT_DATES_BY_WINDOW = (
    {"EY10": "2026-12-06", "EY220": "2026-12-07"},
    {"EY10": "2026-12-11", "EY220": "2026-12-12"},
)

ICAO_CALLSIGNS = {
    "EY10": ("ETD76T", "ETD10"),
    "EY220": ("ETD220",),
}

# Fallback fixed offsets if Windows Python lacks the optional tzdata package.
WINTER_TZ_FALLBACK = {
    "America/Chicago": timezone(timedelta(hours=-6), "CST"),
    "Asia/Dubai": timezone(timedelta(hours=4), "GST"),
    "Asia/Kolkata": IST,
    "Asia/Calcutta": IST,
    "UTC": timezone.utc,
}

STATUS_EMOJI = {
    "scheduled": "🕒",
    "active": "✈️",
    "en-route": "✈️",
    "landed": "✅",
    "delayed": "⚠️",
    "cancelled": "❌",
}


def resolve_tz(tz_name: str | None) -> timezone | ZoneInfo:
    """Resolve an IANA timezone name, falling back cleanly if system tzdata is missing."""
    if not tz_name:
        return timezone.utc
    try:
        return ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        return WINTER_TZ_FALLBACK.get(tz_name, timezone.utc)


def parse_utc(utc_str: str | None) -> datetime | None:
    """Parse a true UTC timestamp string into an aware UTC datetime."""
    if not utc_str:
        return None
    cleaned = utc_str.strip().replace("T", " ").rstrip("Z")
    if cleaned.endswith("+00:00"):
        cleaned = cleaned[:-6].strip()
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(cleaned, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def parse_aviationstack_local(ts_str: str | None, tz_name: str | None) -> str | None:
    """Convert an Aviationstack pseudo-UTC local wall-clock timestamp to true UTC string.

    Aviationstack returns airport local time with a dummy '+00:00' suffix.
    We strip the offset, attach the airport's IANA timezone, and convert to UTC.
    """
    if not ts_str:
        return None
    naive_str = ts_str.strip().replace("T", " ")
    for suffix in ("+00:00", "Z"):
        if naive_str.endswith(suffix):
            naive_str = naive_str[: -len(suffix)].strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            local_dt = datetime.strptime(naive_str, fmt).replace(tzinfo=resolve_tz(tz_name))
            return local_dt.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M")
        except ValueError:
            continue
    return ts_str


def to_ist(utc_str: str | None) -> str:
    """Convert a UTC timestamp string to a readable IST string."""
    dt = parse_utc(utc_str)
    if dt is None:
        return utc_str or "—"
    return dt.astimezone(IST).strftime("%d %b, %I:%M %p IST")


def parse_window_bound(env_name: str, default: datetime) -> datetime:
    """Parse an optional ISO-8601 timestamp override for the tracking window."""
    raw = os.getenv(env_name, "").strip()
    if not raw:
        return default
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=IST)
    return dt.astimezone(IST)


def in_active_window(now_ist: datetime, start: datetime, end: datetime) -> bool:
    """Return True when the current IST time falls within the flight window."""
    return start <= now_ist <= end


def in_any_active_window(
    now_ist: datetime,
    windows: tuple[tuple[datetime, datetime], ...] = ACTIVE_WINDOWS,
) -> bool:
    """Return True when the current IST time falls inside any configured flight window."""
    return any(in_active_window(now_ist, start, end) for start, end in windows)


def _http_get_json(url: str) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "curl/8.5.0",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_adsb_lol(flight_iata: str) -> dict | None:
    """Fetch optional keyless live telemetry from adsb.lol by Etihad ATC callsign."""
    callsigns = ICAO_CALLSIGNS.get(flight_iata)
    if not callsigns:
        return None
    if isinstance(callsigns, str):
        callsigns = (callsigns,)

    for callsign in callsigns:
        url = f"https://api.adsb.lol/v2/callsign/{urllib.parse.quote(callsign)}"
        try:
            data = _http_get_json(url)
        except Exception:
            continue
        aircraft_list = data.get("ac") or []
        if not aircraft_list:
            continue
        ac = aircraft_list[0]
        lat = ac.get("lat")
        lng = ac.get("lon")
        if lat is None or lng is None:
            continue
        alt_ft = ac.get("alt_baro")
        gs_knots = ac.get("gs")
        return {
            "lat": lat,
            "lng": lng,
            "alt": round(alt_ft * 0.3048) if isinstance(alt_ft, (int, float)) else None,
            "speed": round(gs_knots * 1.852) if isinstance(gs_knots, (int, float)) else None,
            "dir": ac.get("track"),
        }
    return None


def _target_flight_dates(now_ist: datetime | None = None) -> dict[str, str]:
    now_ist = now_ist or datetime.now(IST)
    for idx, (start, end) in enumerate(ACTIVE_WINDOWS):
        if start <= now_ist <= end and idx < len(TARGET_FLIGHT_DATES_BY_WINDOW):
            return TARGET_FLIGHT_DATES_BY_WINDOW[idx]
    return TARGET_FLIGHT_DATES_BY_WINDOW[-1]


def _select_aviationstack_flight(items: list[dict], flight_iata: str, now_ist: datetime | None = None) -> dict:
    """Pick the matching rotation date if available, else the active/latest entry."""
    if not items:
        return {}
    target_date = _target_flight_dates(now_ist).get(flight_iata)
    if target_date:
        for item in items:
            if item.get("flight_date") == target_date:
                return item
    for item in items:
        if str(item.get("flight_status") or "").lower() == "active":
            return item
    return items[0]


def normalize_aviationstack_item(flight_iata: str, item: dict) -> dict:
    """Map an Aviationstack flight item to the normalized internal schema."""
    if not item:
        return {}
    dep = item.get("departure") or {}
    arr = item.get("arrival") or {}
    aircraft = item.get("aircraft") or {}
    live = item.get("live") or {}

    dep_tz = dep.get("timezone")
    arr_tz = arr.get("timezone")

    dep_time_utc = parse_aviationstack_local(dep.get("scheduled"), dep_tz)
    dep_est_utc = parse_aviationstack_local(dep.get("estimated"), dep_tz)
    dep_act_utc = parse_aviationstack_local(dep.get("actual"), dep_tz)

    arr_time_utc = parse_aviationstack_local(arr.get("scheduled"), arr_tz)
    arr_est_utc = parse_aviationstack_local(arr.get("estimated"), arr_tz)
    arr_act_utc = parse_aviationstack_local(arr.get("actual"), arr_tz)

    lat = live.get("latitude")
    lng = live.get("longitude")
    alt = round(live["altitude"]) if isinstance(live.get("altitude"), (int, float)) else None
    speed = round(live["speed_horizontal"]) if isinstance(live.get("speed_horizontal"), (int, float)) else None
    direction = live.get("direction")

    if (lat is None or lng is None) and str(item.get("flight_status") or "").lower() == "active":
        adsb = fetch_adsb_lol(flight_iata)
        if adsb:
            lat = adsb["lat"]
            lng = adsb["lng"]
            alt = adsb["alt"]
            speed = adsb["speed"]
            direction = adsb["dir"]

    return {
        "flight_iata": flight_iata,
        "status": item.get("flight_status") or "unknown",
        "dep_iata": dep.get("iata"),
        "arr_iata": arr.get("iata"),
        "dep_time_utc": dep_time_utc,
        "dep_estimated_utc": dep_est_utc,
        "dep_actual_utc": dep_act_utc,
        "arr_time_utc": arr_time_utc,
        "arr_estimated_utc": arr_est_utc,
        "arr_actual_utc": arr_act_utc,
        "dep_terminal": dep.get("terminal"),
        "dep_gate": dep.get("gate"),
        "arr_terminal": arr.get("terminal"),
        "arr_gate": arr.get("gate"),
        "arr_baggage": arr.get("baggage"),
        "dep_delayed": dep.get("delay"),
        "arr_delayed": arr.get("delay"),
        "delayed": dep.get("delay") or arr.get("delay"),
        "lat": lat,
        "lng": lng,
        "alt": alt,
        "speed": speed,
        "dir": direction,
        "aircraft_icao": aircraft.get("icao"),
    }


def fetch_aviationstack_flight(flight_iata: str, api_key: str) -> dict:
    """Fetch flight status from Aviationstack (/v1/flights)."""
    params = urllib.parse.urlencode({"access_key": api_key, "flight_iata": flight_iata})
    url = f"https://api.aviationstack.com/v1/flights?{params}"
    try:
        data = _http_get_json(url)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Aviationstack HTTP {exc.code} for {flight_iata}: {body}") from exc

    if "error" in data:
        raise RuntimeError(f"Aviationstack error for {flight_iata}: {data['error']}")
    item = _select_aviationstack_flight(data.get("data") or [], flight_iata)
    return normalize_aviationstack_item(flight_iata, item)


def fetch_airlabs_flight(flight_iata: str, api_key: str) -> dict:
    """Fetch live and scheduled status for one IATA flight number from AirLabs."""
    params = urllib.parse.urlencode({"flight_iata": flight_iata, "api_key": api_key})
    url = f"https://airlabs.co/api/v9/flight?{params}"
    try:
        data = _http_get_json(url)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"AirLabs HTTP {exc.code} for {flight_iata}: {body}") from exc

    if "error" in data:
        raise RuntimeError(f"AirLabs error for {flight_iata}: {data['error']}")
    resp = data.get("response") or {}
    if resp and (resp.get("lat") is None or resp.get("lng") is None):
        if str(resp.get("status") or "").lower() in {"active", "en-route"}:
            adsb = fetch_adsb_lol(flight_iata)
            if adsb:
                resp.update(adsb)
    return resp


def fetch_flight(flight_iata: str, provider: str, api_key: str) -> dict:
    """Dispatch flight lookup to the active provider."""
    if provider == "aviationstack":
        return fetch_aviationstack_flight(flight_iata, api_key)
    if provider == "airlabs":
        return fetch_airlabs_flight(flight_iata, api_key)
    raise ValueError(f"Unsupported provider: {provider}")


def _format_facility(terminal: str | None, extra_label: str, extra_val: str | None) -> str:
    parts = []
    if terminal:
        parts.append(f"T{terminal}")
    if extra_val:
        parts.append(f"{extra_label} {extra_val}")
    return " ".join(parts)


def format_flight(flight_iata: str, info: dict) -> str:
    """Format one normalized flight response into an HTML-safe Telegram block."""
    if not info:
        return f"ℹ️ <b>{html.escape(flight_iata)}</b>: No data returned yet."

    status = str(info.get("status") or "unknown").lower()
    icon = STATUS_EMOJI.get(status, "ℹ️")
    dep = str(info.get("dep_iata") or "?")
    arr = str(info.get("arr_iata") or "?")

    dep_sched = to_ist(info.get("dep_time_utc"))
    dep_est = to_ist(info.get("dep_actual_utc") or info.get("dep_estimated_utc") or info.get("dep_time_utc"))
    arr_sched = to_ist(info.get("arr_time_utc"))
    arr_est = to_ist(info.get("arr_actual_utc") or info.get("arr_estimated_utc") or info.get("arr_time_utc"))

    dep_label = "Actual" if info.get("dep_actual_utc") else "Est"
    arr_label = "Actual" if info.get("arr_actual_utc") else "Est"

    dep_facility = _format_facility(info.get("dep_terminal"), "Gate", info.get("dep_gate"))
    arr_facility = _format_facility(info.get("arr_terminal"), "Belt", info.get("arr_baggage"))

    lines = [
        f"{icon} <b>{html.escape(flight_iata)} ({html.escape(dep)} → {html.escape(arr)})</b> — <code>{html.escape(status.upper())}</code>",
        f"• Dep: {html.escape(dep_sched)} | {dep_label}: <b>{html.escape(dep_est)}</b>"
        + (f" ({html.escape(dep_facility)})" if dep_facility else ""),
        f"• Arr: {html.escape(arr_sched)} | {arr_label}: <b>{html.escape(arr_est)}</b>"
        + (f" ({html.escape(arr_facility)})" if arr_facility else ""),
    ]

    delays = []
    if info.get("dep_delayed"):
        delays.append(f"Dep +{info['dep_delayed']}m")
    if info.get("arr_delayed"):
        delays.append(f"Arr +{info['arr_delayed']}m")
    if not delays and info.get("delayed"):
        delays.append(f"+{info['delayed']}m")
    if delays:
        lines.append(f"• Delay: <b>{html.escape(', '.join(delays))}</b>")

    lat, lng = info.get("lat"), info.get("lng")
    if lat is not None and lng is not None:
        telem_parts = []
        if info.get("alt") is not None:
            telem_parts.append(f"Alt {info['alt']}m")
        if info.get("speed") is not None:
            telem_parts.append(f"{info['speed']} km/h")
        telem = ", ".join(telem_parts) if telem_parts else "Airborne"
        map_url = f"https://maps.google.com/?q={urllib.parse.quote(f'{lat},{lng}')}"
        lines.append(f'• Live: {html.escape(telem)} (<a href="{map_url}">Map</a>)')

    return "\n".join(lines)


def serialize_flight(flight_iata: str, info: dict | None, error: str | None = None) -> dict:
    """Normalize a flight payload into a clean JSON object for the PWA."""
    info = info or {}
    dep_utc = info.get("dep_time_utc")
    dep_best_utc = info.get("dep_actual_utc") or info.get("dep_estimated_utc") or dep_utc
    arr_utc = info.get("arr_time_utc")
    arr_best_utc = info.get("arr_actual_utc") or info.get("arr_estimated_utc") or arr_utc

    return {
        "flight_iata": flight_iata,
        "status": str(info.get("status") or ("error" if error else "unknown")).lower(),
        "dep_iata": info.get("dep_iata"),
        "arr_iata": info.get("arr_iata"),
        "dep_time_utc": dep_utc,
        "dep_estimated_utc": info.get("dep_estimated_utc"),
        "dep_actual_utc": info.get("dep_actual_utc"),
        "dep_best_ist": to_ist(dep_best_utc) if dep_best_utc else None,
        "dep_scheduled_ist": to_ist(dep_utc) if dep_utc else None,
        "arr_time_utc": arr_utc,
        "arr_estimated_utc": info.get("arr_estimated_utc"),
        "arr_actual_utc": info.get("arr_actual_utc"),
        "arr_best_ist": to_ist(arr_best_utc) if arr_best_utc else None,
        "arr_scheduled_ist": to_ist(arr_utc) if arr_utc else None,
        "dep_terminal": info.get("dep_terminal"),
        "dep_gate": info.get("dep_gate"),
        "arr_terminal": info.get("arr_terminal"),
        "arr_gate": info.get("arr_gate"),
        "arr_baggage": info.get("arr_baggage"),
        "dep_delayed": info.get("dep_delayed"),
        "arr_delayed": info.get("arr_delayed"),
        "delayed": info.get("delayed"),
        "lat": info.get("lat"),
        "lng": info.get("lng"),
        "alt": info.get("alt"),
        "speed": info.get("speed"),
        "dir": info.get("dir"),
        "aircraft_icao": info.get("aircraft_icao"),
        "error": error,
    }


def write_status_snapshot(path: Path, snapshots: list[dict], now_ist: datetime, source: str) -> None:
    """Write the normalized flight snapshot JSON for the static PWA."""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "source": source,
        "updated_at_utc": now_ist.astimezone(timezone.utc).isoformat(),
        "updated_at_ist": now_ist.strftime("%d %b %Y, %I:%M %p IST"),
        "flights": snapshots,
    }
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def send_telegram(token: str, chat_id: str, text: str) -> None:
    """Send an HTML-formatted message to the configured Telegram chat."""
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload = json.dumps(
        {
            "chat_id": chat_id,
            "text": text,
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Telegram HTTP {exc.code}: {body}") from exc


def resolve_providers() -> list[tuple[str, str]]:
    """Return configured providers ordered by priority: AirLabs primary, Aviationstack backup."""
    providers: list[tuple[str, str]] = []
    al_key = os.getenv("AIRLABS_API_KEY", "").strip()
    if al_key:
        providers.append(("airlabs", al_key))
    av_key = os.getenv("AVIATIONSTACK_API_KEY", "").strip()
    if av_key:
        providers.append(("aviationstack", av_key))
    if not providers:
        raise RuntimeError("Missing AIRLABS_API_KEY (or AVIATIONSTACK_API_KEY) environment variable.")
    return providers


def fetch_flight_with_fallback(
    flight_iata: str,
    providers: list[tuple[str, str]],
) -> tuple[dict, str]:
    """Try each configured provider in order until one returns non-empty flight data."""
    last_error: Exception | None = None
    for provider, api_key in providers:
        try:
            info = fetch_flight(flight_iata, provider, api_key)
            if info:
                return info, provider
        except Exception as exc:
            last_error = exc
    if last_error is not None:
        raise last_error
    return {}, providers[0][0]


def collect_flights(
    flights: list[str],
    providers: list[tuple[str, str]],
    now_ist: datetime,
) -> tuple[str, list[dict], str]:
    """Query all configured flights and build both Telegram text and PWA JSON entries."""
    sections = [f"<b>Flight Update</b> — {now_ist.strftime('%d %b, %I:%M %p IST')}"]
    snapshots: list[dict] = []
    used_sources: list[str] = []

    for flight in flights:
        try:
            info, used_provider = fetch_flight_with_fallback(flight, providers)
            if used_provider not in used_sources:
                used_sources.append(used_provider)
            sections.append(format_flight(flight, info))
            snapshots.append(serialize_flight(flight, info))
        except Exception as exc:
            err = str(exc)
            sections.append(f"⚠️ <b>{html.escape(flight)}</b>: {html.escape(err)}")
            snapshots.append(serialize_flight(flight, None, error=err))

    source_label = "+".join(used_sources) if used_sources else providers[0][0]
    return "\n\n".join(sections), snapshots, source_label


def main() -> int:
    now_ist = datetime.now(IST)
    force = os.getenv("FORCE_SEND", "").strip().lower() in {"1", "true", "yes"}
    has_custom_window = bool(os.getenv("WINDOW_START", "").strip() or os.getenv("WINDOW_END", "").strip())

    if has_custom_window:
        window_start = parse_window_bound("WINDOW_START", DEFAULT_WINDOW_START)
        window_end = parse_window_bound("WINDOW_END", DEFAULT_WINDOW_END)
        active = in_active_window(now_ist, window_start, window_end)
        window_desc = f"[{window_start.isoformat()}, {window_end.isoformat()}]"
    else:
        active = in_any_active_window(now_ist, ACTIVE_WINDOWS)
        window_desc = ", ".join(f"[{s.isoformat()} .. {e.isoformat()}]" for s, e in ACTIVE_WINDOWS)

    if not force and not active:
        print(f"Outside travel window ({now_ist.isoformat()} not in {window_desc}); skipping.")
        return 0

    providers = resolve_providers()
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    status_json_path = Path(os.getenv("STATUS_JSON_PATH", str(DEFAULT_STATUS_JSON)))
    flights = [
        f.strip().upper()
        for f in os.getenv("FLIGHTS", "EY10,EY220").split(",")
        if f.strip()
    ]

    message, snapshots, source_label = collect_flights(flights, providers, now_ist)
    write_status_snapshot(status_json_path, snapshots, now_ist, source=source_label)
    print(f"Wrote PWA snapshot ({source_label}) to {status_json_path}.")

    if bot_token and chat_id:
        send_telegram(bot_token, chat_id, message)
        print(f"Telegram update sent for {', '.join(flights)}.")
    else:
        print("Telegram credentials not set; skipping Telegram notification.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
