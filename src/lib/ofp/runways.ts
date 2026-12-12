import { useEffect, useState } from "react";
import type { LatLon } from "./notamGeo";

/** One runway, both ends placed (OurAirports, public domain; large and medium airports). */
export interface Runway {
  /** Designators of the low and high end, e.g. "09L" and "27R". */
  ids: [string, string];
  /** The runway's physical ends, matching ids. */
  ends: [LatLon, LatLon];
  lengthFt: number;
  widthFt: number;
  /** Displaced threshold at each end, ft (0 when none). */
  displacedFt: [number, number];
}

type Raw = [string, string, number, number, number, number, number, number, number, number];

// One file per first letter of the ICAO code, loaded the first time a map there needs it.
const files = new Map<string, Promise<Record<string, Raw[]>>>();

export function runwaysOf(icao: string): Promise<Runway[]> {
  const l = icao[0];
  if (!/^[A-Z]$/.test(l ?? "")) return Promise.resolve([]);
  if (!files.has(l))
    files.set(
      l,
      fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/geo/runways/${l}.json`)
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
    );
  return files.get(l)!.then((m) =>
    (m[icao] ?? []).map((r) => ({
      ids: [r[0], r[1]],
      ends: [
        [r[2], r[3]],
        [r[4], r[5]],
      ],
      lengthFt: r[6],
      widthFt: r[7],
      displacedFt: [r[8], r[9]],
    })),
  );
}

/** The airport's runways, [] when it has none on file, or null until loaded. */
export function useRunways(icao: string | null | undefined): Runway[] | null {
  const [got, setGot] = useState<{ icao: string; r: Runway[] } | null>(null);
  useEffect(() => {
    if (!icao) return;
    let live = true;
    void runwaysOf(icao).then((r) => live && setGot({ icao, r }));
    return () => {
      live = false;
    };
  }, [icao]);
  if (!icao) return [];
  return got && got.icao === icao ? got.r : null;
}

/** Same runway end? "9L" and "09L" are the same. */
export const sameEnd = (a: string, b: string) => a.replace(/^0/, "") === b.replace(/^0/, "");
