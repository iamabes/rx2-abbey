"use client";

import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import { LIVE_SECONDS, OFFLINE_SECONDS, type GpsReading, type GpsResponse } from "@/lib/gps";
import { ROUTE, locateOnRoute, type RoutePosition } from "@/lib/raceRoute";

const POLL_MS = 10_000; // same as last year; keeps Upstash's free plan happy
const FOLLOW_ZOOM = 14;

type Feed = { reading: GpsReading | null; receivedAt: number };
type Problem = "not-configured" | "unreachable" | null;
type Tone = "live" | "warn" | "off";

export default function TrackMap({ active }: { active: boolean }) {
  const { feed, problem, now } = useCarGps(active);
  const reading = feed?.reading ?? null;
  const status = describe(feed, problem);
  const lat = reading?.lat ?? null;
  const lng = reading?.lng ?? null;

  const spot = useMemo(
    () => (reading && lat !== null && lng !== null ? locateOnRoute(lat, lng, new Date(reading.updatedAt)) : null),
    [reading, lat, lng],
  );

  // An old speed or heading would look like a live one, so only show them while the car is sending.
  const sending = reading !== null && !problem && reading.packetAgeSeconds < OFFLINE_SECONDS;
  const age = feed && lat !== null ? reading!.gpsAgeSeconds + Math.max(0, now - feed.receivedAt) / 1000 : null;

  return (
    <div className="gps">
      <MapView lat={lat} lng={lng} live={status.tone === "live"} spot={spot} />
      <div className="gps-bar">
        <div className="gps-status">
          <p className={`gps-state is-${status.tone}`} role="status"><i />{status.label}</p>
          <p className="gps-coords">
            {lat !== null && lng !== null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : status.hint}
          </p>
        </div>
        <dl className="gps-stats">
          <Stat label="Speed" value={sending ? unit(reading.speedMph, "mph", 1) : null} />
          <Stat label="Heading" value={sending ? unit(reading.heading, "°") : null} />
          <Stat label="Satellites" value={sending ? unit(reading.satellites, "") : null} />
          <Stat label="Altitude" value={sending ? unit(reading.altitudeFt, "ft") : null} />
          <Stat label="Race mile" value={raceMile(spot)} />
          <Stat label="Last fix" value={age === null ? null : `${ago(age)} ago`} />
        </dl>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value ?? "--"}</dd>
    </div>
  );
}

/* ---------- live data ---------- */

function useCarGps(active: boolean) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [now, setNow] = useState(0);

  // Only asks for data while this panel is on screen and the browser tab is open.
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let busy = false;

    const load = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const res = await fetch("/api/gps", { cache: "no-store", signal: AbortSignal.timeout(9000) });
        if (stopped) return;
        if (res.redirected) return window.location.assign("/"); // login expired
        const data = (await res.json()) as GpsResponse;
        if (stopped) return;
        if (data.ok) {
          setFeed({ reading: data.reading, receivedAt: Date.now() });
          setNow(Date.now());
          setProblem(null);
        } else {
          setProblem(data.error);
        }
      } catch {
        if (!stopped) setProblem("unreachable");
      } finally {
        busy = false;
      }
    };

    void load();
    const poll = setInterval(load, POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    document.addEventListener("visibilitychange", load);
    return () => {
      stopped = true;
      clearInterval(poll);
      clearInterval(clock);
      document.removeEventListener("visibilitychange", load);
    };
  }, [active]);

  return { feed, problem, now };
}

function describe(feed: Feed | null, problem: Problem): { label: string; hint: string; tone: Tone } {
  if (problem === "not-configured")
    return { label: "GPS not set up", hint: "Add the Upstash keys in Vercel", tone: "off" };
  if (problem) return { label: "No connection", hint: "Retrying every 10 seconds", tone: "off" };
  if (!feed) return { label: "Connecting", hint: "Loading the car's position", tone: "warn" };

  const r = feed.reading;
  if (!r) return { label: "No data yet", hint: "The car has not sent anything", tone: "off" };
  if (r.packetAgeSeconds >= OFFLINE_SECONDS)
    return { label: "Car offline", hint: "No position saved", tone: "off" };
  if (!r.fix) return { label: "No GPS fix", hint: "Car is online, waiting for GPS", tone: "warn" };
  if (r.gpsAgeSeconds >= LIVE_SECONDS) return { label: "GPS delayed", hint: "", tone: "warn" };
  return { label: "Live GPS", hint: "", tone: "live" };
}

function raceMile(spot: RoutePosition | null) {
  if (!spot) return null;
  if (!spot.onRoute) return "Off route";
  if (spot.type === "trailer") return `Day ${spot.day} trailer`;
  return `D${spot.day}: ${spot.mile.toFixed(1)} / ${spot.dayMiles.toFixed(0)}`;
}

function unit(v: number | null, suffix: string, digits = 0) {
  if (v === null) return null;
  return `${v.toFixed(digits)}${suffix.length > 1 ? " " : ""}${suffix}`;
}

function ago(s: number) {
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 172_800) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

/* ---------- map ---------- */

type MapParts = { L: typeof Leaflet; map: Leaflet.Map; car: Leaflet.Marker; done: Leaflet.Polyline };

function MapView({ lat, lng, live, spot }: {
  lat: number | null; lng: number | null; live: boolean; spot: RoutePosition | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [parts, setParts] = useState<MapParts | null>(null);
  const [follow, setFollow] = useState(true);
  const located = lat !== null && lng !== null;

  useEffect(() => {
    let map: Leaflet.Map | null = null;
    let resize: ResizeObserver | null = null;
    let cancelled = false;

    // Leaflet needs a browser, so it is loaded here instead of on the server.
    void import("leaflet").then((mod) => {
      if (cancelled || !box.current) return;
      const L = (mod.default ?? mod) as typeof Leaflet;
      // The mouse wheel already switches between the two center panels, so it does not zoom the map.
      const m = L.map(box.current, { scrollWheelZoom: false, zoomControl: false });
      map = m;
      m.attributionControl.setPrefix(false);
      L.control.zoom({ position: "bottomright" }).addTo(m);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(m);

      for (const leg of ROUTE) {
        const trailer = leg.type === "trailer";
        L.polyline(latLngs(leg.points), {
          color: trailer ? "#7a5a00" : "#3b3541",
          weight: trailer ? 3 : 5,
          dashArray: trailer ? "6 7" : undefined,
          interactive: false,
        }).addTo(m);
      }
      const done = L.polyline([], { color: "#ff47a8", weight: 6, interactive: false }).addTo(m);

      for (let day = 1; day <= 5; day++) {
        const [a, b] = ROUTE.find((l) => l.day === day)!.points[0];
        L.marker([a, b], { icon: icon(L, "gps-pin", String(day), 26), title: `Day ${day} start` }).addTo(m);
      }
      const [a, b] = ROUTE[ROUTE.length - 1].points.slice(-1)[0];
      L.marker([a, b], { icon: icon(L, "gps-pin", "F", 26), title: "Finish" }).addTo(m);

      const car = L.marker([0, 0], { icon: icon(L, "gps-car", "RX2", 44), zIndexOffset: 1000, title: "RX2" });
      m.fitBounds(routeBounds(L), { padding: [24, 24] });
      m.on("dragstart", () => setFollow(false));
      resize = new ResizeObserver(() => m.invalidateSize());
      resize.observe(box.current);
      setParts({ L, map: m, car, done });
    });

    return () => {
      cancelled = true;
      resize?.disconnect();
      map?.remove();
      setParts(null);
    };
  }, []);

  // Move the car, and paint the part of the course behind it.
  useEffect(() => {
    if (!parts) return;
    const { map, car, done } = parts;
    if (lat === null || lng === null) {
      car.remove();
      done.setLatLngs([]);
      return;
    }
    car.setLatLng([lat, lng]).addTo(map);
    car.getElement()?.classList.toggle("is-old", !live);
    done.setLatLngs(spot?.onRoute ? drivenSoFar(spot, lat, lng) : []);
  }, [parts, lat, lng, live, spot]);

  useEffect(() => {
    if (!parts || !follow || lat === null || lng === null) return;
    parts.map.setView([lat, lng], Math.max(parts.map.getZoom(), FOLLOW_ZOOM), { animate: false });
  }, [parts, follow, lat, lng]);

  const showRoute = () => {
    setFollow(false);
    parts?.map.fitBounds(routeBounds(parts.L), { padding: [24, 24] });
  };

  return (
    <div className="gps-map">
      <div ref={box} className="gps-canvas" />
      <div className="gps-views">
        <button aria-pressed={follow && located} disabled={!located} onClick={() => setFollow(true)}>Follow car</button>
        <button onClick={showRoute}>Full route</button>
      </div>
    </div>
  );
}

type LatLng = [number, number];
const latLngs = (points: readonly (readonly number[])[]) => points.map((p) => [p[0], p[1]] as LatLng);
const routeBounds = (L: typeof Leaflet) => L.latLngBounds(ROUTE.flatMap((l) => latLngs(l.points)));

function icon(L: typeof Leaflet, className: string, text: string, size: number) {
  return L.divIcon({ className, html: `<span>${text}</span>`, iconSize: [size, size] });
}

function drivenSoFar(spot: RoutePosition, lat: number, lng: number): LatLng[][] {
  return ROUTE.slice(0, spot.leg + 1).flatMap((leg, i) => {
    if (leg.type === "trailer") return [];
    if (i < spot.leg) return [latLngs(leg.points)];
    return [[...latLngs(leg.points.slice(0, spot.after + 1)), [lat, lng] as LatLng]];
  });
}
