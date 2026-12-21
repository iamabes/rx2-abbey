import { NextResponse } from "next/server";
import { readGps, type GpsResponse } from "@/lib/gps";

export const dynamic = "force-dynamic";

// Reads the car's latest packet from the Upstash database. The token stays on the server,
// and middleware.ts means only people who entered the site password can call this.
export async function GET() {
  const url = env("UPSTASH_REDIS_REST_URL")?.replace(/\/+$/, "");
  const token = env("UPSTASH_REDIS_REST_TOKEN");
  if (!url || !token) return reply({ ok: false, error: "not-configured" }, 503);

  try {
    const res = await fetch(`${url}/get/latest:vehicle`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`Upstash answered HTTP ${res.status}`);
    const { result } = (await res.json()) as { result: unknown };
    const row = typeof result === "string" ? JSON.parse(result) : result;
    return reply({ ok: true, reading: readGps(row) });
  } catch (err) {
    console.error("[gps]", err instanceof Error ? err.message : err);
    return reply({ ok: false, error: "unreachable" }, 502);
  }
}

function reply(body: GpsResponse, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// Forgives quotes pasted along with the value in Vercel.
function env(name: string) {
  return process.env[name]?.trim().replace(/^"(.*)"$/, "$1");
}
