import legs from "@/data/raceRoute.json";

// The 2026 Solar Car Challenge course (Fort Worth to Fort Stockton), from last year's dashboard.
// For a new race, replace src/data/raceRoute.json and the dates below.
// Each point is [latitude, longitude, driven miles since the start of that day].
export type RoutePoint = [number, number, number];
export type RouteLeg = { day: number; type: "driving" | "trailer"; points: RoutePoint[] };

export const ROUTE = legs as unknown as RouteLeg[];

const RACE_DATES = ["2026-07-19", "2026-07-20", "2026-07-21", "2026-07-22", "2026-07-23"];

export type RoutePosition = {
  leg: number; // index in ROUTE
  after: number; // the car is between points[after] and points[after + 1]
  day: number;
  type: RouteLeg["type"];
  mile: number;
  dayMiles: number;
  metersOff: number;
  onRoute: boolean;
};

const M_PER_DEG = 111_320;
const OFF_ROUTE_METERS = 1000; // same limit as last year's dashboard
const TRAILER_PENALTY = 50; // where the two overlap, assume the car is driving

/** Finds the closest spot on the course to the car. */
export function locateOnRoute(lat: number, lng: number, at: Date): RoutePosition {
  // Day 2 starts by going back along the end of Day 1, so on a race date only look at that day.
  const raceDay = RACE_DATES.indexOf(at.toLocaleDateString("en-CA", { timeZone: "America/Chicago" })) + 1;
  const kx = M_PER_DEG * Math.cos((lat * Math.PI) / 180);
  let best: (RoutePosition & { score: number }) | null = null;

  ROUTE.forEach((leg, li) => {
    if (raceDay && leg.day !== raceDay) return;
    for (let i = 0; i < leg.points.length - 1; i++) {
      const [aLat, aLng, aMile] = leg.points[i];
      const [bLat, bLng, bMile] = leg.points[i + 1];
      const ax = (aLng - lng) * kx, ay = (aLat - lat) * M_PER_DEG;
      const dx = (bLng - aLng) * kx, dy = (bLat - aLat) * M_PER_DEG;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
      const metersOff = Math.hypot(ax + t * dx, ay + t * dy);
      const score = metersOff + (leg.type === "trailer" ? TRAILER_PENALTY : 0);
      if (!best || score < best.score) {
        best = {
          score, leg: li, after: i, day: leg.day, type: leg.type, metersOff,
          mile: aMile + (bMile - aMile) * t,
          dayMiles: 0,
          onRoute: metersOff <= OFF_ROUTE_METERS,
        };
      }
    }
  });

  const found = best!;
  found.dayMiles = Math.max(...ROUTE.filter((l) => l.day === found.day).map((l) => l.points[l.points.length - 1][2]));
  return found;
}
