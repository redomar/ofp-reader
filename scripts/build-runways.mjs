// Builds data/runways/<letter>.json (ICAO → runways) for the NOTAM map's aerodrome sketch, from
// OurAirports (public domain): https://ourairports.com/data/ (airports.csv and runways.csv).
//   node scripts/build-runways.mjs path/to/airports.csv path/to/runways.csv
// Only airports in data/airports.json (large and medium) and open runways with both ends placed.
// Each runway: [le ident, he ident, le lat, le lon, he lat, he lon, length ft, width ft,
//               le displaced threshold ft, he displaced threshold ft].
// One file per first letter, so a map loads only its region's few tens of KB.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const [airportsCsv, runwaysCsv] = process.argv.slice(2);
if (!airportsCsv || !runwaysCsv) throw new Error("usage: node scripts/build-runways.mjs airports.csv runways.csv");

function csv(text) {
  const rows = [];
  let row = [];
  let f = "";
  let q = false;
  const endField = () => {
    row.push(f);
    f = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        f += '"';
        i++;
      } else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ",") endField();
    else if (c === "\n") {
      endField();
      rows.push(row);
      row = [];
    } else if (c !== "\r") f += c;
  }
  if (f || row.length) {
    endField();
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const wanted = new Set(Object.keys(JSON.parse(readFileSync("data/airports.json", "utf8"))));
// OurAirports' ident is usually the ICAO code; where it isn't, the ICAO or GPS code is.
const icaoOf = new Map();
for (const a of csv(readFileSync(airportsCsv, "utf8"))) {
  const k = [a.icao_code, a.gps_code, a.ident].find((c) => wanted.has(c));
  if (k) icaoOf.set(a.id, k);
}

const r5 = (v) => Math.round(Number(v) * 1e5) / 1e5;
const out = {};
for (const r of csv(readFileSync(runwaysCsv, "utf8"))) {
  const icao = icaoOf.get(r.airport_ref);
  if (!icao || r.closed === "1") continue;
  if (![r.le_latitude_deg, r.le_longitude_deg, r.he_latitude_deg, r.he_longitude_deg].every((v) => v !== "" && Number.isFinite(Number(v)))) continue;
  if (/^H/.test(r.le_ident)) continue; // helipads
  (out[icao] ??= []).push([
    r.le_ident,
    r.he_ident,
    r5(r.le_latitude_deg),
    r5(r.le_longitude_deg),
    r5(r.he_latitude_deg),
    r5(r.he_longitude_deg),
    Number(r.length_ft) || 0,
    Number(r.width_ft) || 0,
    Number(r.le_displaced_threshold_ft) || 0,
    Number(r.he_displaced_threshold_ft) || 0,
  ]);
}

rmSync("data/runways", { recursive: true, force: true });
mkdirSync("data/runways", { recursive: true });
const byLetter = {};
for (const [k, v] of Object.entries(out).sort()) (byLetter[k[0]] ??= {})[k] = v;
for (const [l, m] of Object.entries(byLetter)) writeFileSync(`data/runways/${l}.json`, JSON.stringify(m));
console.log(`${Object.keys(out).length} airports, ${Object.values(out).flat().length} runways, ${Object.keys(byLetter).length} files`);
