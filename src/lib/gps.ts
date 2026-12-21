// Turns the car's telemetry packet into a GPS reading. Shared by the API route and the map.
// Field names match every spelling the ESP32 has used, so the car's firmware does not need to change.

export type GpsReading = {
  lat: number | null;
  lng: number | null;
  fix: boolean;
  speedMph: number | null;
  heading: number | null;
  satellites: number | null;
  altitudeFt: number | null;
  /** Seconds since the car's GPS last got a position, measured when this was sent. */
  gpsAgeSeconds: number;
  /** Seconds since the car last sent anything, measured when this was sent. */
  packetAgeSeconds: number;
  updatedAt: string;
};

export type GpsResponse =
  | { ok: true; reading: GpsReading | null } // null = the car has never sent a packet
  | { ok: false; error: "not-configured" | "unreachable" };

// Same limits as last year's dashboard.
export const LIVE_SECONDS = 10;
export const OFFLINE_SECONDS = 60;

export function readGps(row: unknown, now = Date.now()): GpsReading | null {
  if (!isObject(row) || typeof row.updated_at !== "string") return null;
  const sentAt = Date.parse(row.updated_at);
  if (!Number.isFinite(sentAt)) return null;

  const p = isObject(row.payload) ? row.payload : {};
  const lat = num(p, "gpsLat", "lat", "latitude");
  const lng = num(p, "gpsLng", "lng", "lon", "longitude");
  // GPS modules report 0,0 before they have a fix.
  const valid =
    lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  const fixFlag = ["gpsFix", "gpsValid", "locationValid", "gpsLocationValid", "hasGpsFix"]
    .map((k) => p[k])
    .find((v) => typeof v === "boolean");
  const meters = num(p, "gpsAltitudeM");
  const packetAgeSeconds = Math.max(0, (now - sentAt) / 1000);
  const fixAgeMs = num(p, "gpsAgeMs", "lastGpsAgeMs", "gpsLastUpdateAgeMs") ?? 0;

  return {
    lat: valid ? lat : null,
    lng: valid ? lng : null,
    fix: valid && fixFlag !== false,
    speedMph: num(p, "gpsSpeedMph", "speedMph"),
    heading: num(p, "gpsHeading", "heading", "courseDeg", "gpsCourseDeg"),
    satellites: num(p, "gpsSatellites", "satellites"),
    altitudeFt:
      num(p, "gpsElevationFt", "gpsAltitudeFt", "altitudeFt", "elevationFt") ??
      (meters === null ? null : meters * 3.28084),
    gpsAgeSeconds: packetAgeSeconds + Math.max(0, fixAgeMs) / 1000,
    packetAgeSeconds,
    updatedAt: row.updated_at,
  };
}

function num(p: Record<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const v = p[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
