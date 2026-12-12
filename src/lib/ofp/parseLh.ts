import { between, cleanPages, coordToDeg, num, orNull, parseFpl, parseNotams, parseTlr, parseWx, trimBlankEdges } from "./parse";
import type { AltRoute, Fuel, FuelRow, Header, LogPoint, OFP, OpImpact, TimeRow, WeightRow, WindStation } from "./types";

/**
 * SimBrief's Lufthansa (non-LIDO) layout. Each section starts a new page with its name in the
 * page's grey title bar ("OFP", "Weather", "NOTAM", "Runway Analysis"…), the OFP itself is a
 * compact block of three-line waypoint rows, and the weather, NOTAM and TLR pages share the LIDO
 * layout's format. Everything is mapped onto the same model as the LIDO plan, so the reader's
 * sections work unchanged; values the layout doesn't print stay empty.
 */

type Lines = string[];

const DASHES = /^-{8,}\s*$/;
/** Page title bar text that opens a section. */
const SECTION_TITLE =
  /^(OFP|ATC Flight Plan|Dispatch Information|Crew Information|Weather|NOTAM|RAIM|CDA|Runway Analysis|Official VAA\/TCA|Additional Docs|Dispatcher Maps|[A-Z][a-z]+(?: [A-Za-z/]+){0,3})\s*$/;

/** Page 1 of the Lufthansa layout: "OFP  LH2479/09  09DEC EGLL/ LHR  EDDM/ MUC". */
const LH_HEAD = /^OFP\s+(\S+?)\/(\d{2})\s+(\d{2}[A-Z]{3})\s+([A-Z]{4})\/\s*([A-Z0-9]{3})?\s+([A-Z]{4})\/\s*([A-Z0-9]{3})?/;

/** True when the pages are SimBrief's Lufthansa layout rather than LIDO. */
export function isLhLayout(pages: { page: number; lines: Lines }[]): boolean {
  const first = pages[0]?.lines ?? [];
  return !first.some((l) => /^\[\s*OFP\s*\]/.test(l.trim())) && first.slice(0, 6).some((l) => LH_HEAD.test(l.trim()));
}

function sections(pages: { page: number; lines: Lines }[]) {
  const out: { name: string; page: number; lines: Lines }[] = [];
  for (const p of pages) {
    const i = p.lines.findIndex((l) => l.trim());
    const t = i >= 0 ? p.lines[i].trim() : "";
    if (i >= 0 && SECTION_TITLE.test(t) && !/^\s/.test(p.lines[i])) {
      out.push({ name: t, page: p.page, lines: p.lines.slice(i + 1) });
    } else if (out.length) out[out.length - 1].lines.push(...p.lines);
  }
  return out;
}

/** "01.22" or "00.05" → "0122". */
const hhmm = (s: string | null | undefined) => {
  const m = s?.match(/^(\d{1,2})[.:](\d{2})$/);
  return m ? m[1].padStart(2, "0") + m[2] : null;
};
const dotted = (s: string | null | undefined) => (s && !/^\.+$/.test(s.trim()) ? s.trim() : null);
const slice = (l: string, a: number, b: number) => orNull(l.slice(a, b));

/* ---------- OFP page 1: header block ---------- */

function parseHead(ofp: Lines, title: string | null, extra: { fplType: string | null; route: string | null }): Header {
  const g = (re: RegExp) => ofp.map((l) => l.match(re)).find(Boolean) ?? null;
  const head = g(LH_HEAD);
  const atc = g(/^(\S+)\s+ATC\s+(\S+)\s+(\d{4})\/(\d{4})\s+(\d{4})\/(\d{4})\s+COST INDEX\s+(\S+)/);
  const reg = g(/^([A-Z0-9-]+)\s+PERF\s+(\S+)\s+CTOT\s+(\S+)/);
  const ac = ofp.find((l, i) => i > 0 && /AVGE FF/.test(l));
  const est = g(/^EST\s+(\d+)\s+(\d+)\s+(\S+)\s+MAL\s+(\d+)\s+(\d+)/);
  const pln = g(/^PLN\s+(\d+)\s+(\d+)\s+(\S+)\s+PLN\s+(\d+)\s+(\d+)/);
  // Year from the title bar ("LH 2479/09Dec26/EGLL-EDDM …").
  const yr = title?.match(/\/\d{2}[A-Za-z]{3}(\d{2})\//)?.[1];
  const date = head && yr ? `${head[3]}20${yr}` : (head?.[3] ?? null);
  const unit: "KGS" | "LBS" = ofp.some((l) => /\bLBS\b/.test(l)) ? "LBS" : "KGS";
  // Cruise levels from the filed route: the first speed/level group, then any changes en route.
  const flSteps: Header["flSteps"] = [];
  const route = extra.route ?? "";
  const first = route.match(/^[NMK]\d{3,4}([FA])(\d{3})/);
  if (first && head) flSteps.push({ fix: head[4], fl: first[2].padStart(4, "0") });
  for (const m of route.matchAll(/\s([A-Z0-9]{2,5})\/[NMK]\d{3,4}F(\d{3})/g)) flSteps.push({ fix: m[1], fl: m[2].padStart(4, "0") });
  return {
    title,
    flightNo: head?.[1] ?? null,
    date,
    dep: head?.[4] ?? null,
    arr: head?.[6] ?? null,
    acType: extra.fplType,
    reg: reg?.[1] ?? null,
    releaseTime: null,
    releaseDate: null,
    ofpNo: atc?.[1] ?? null,
    routeName: null,
    wxProg: [],
    wxObs: [],
    atcCallsign: atc?.[2] ?? null,
    depIata: head?.[5] ?? null,
    arrIata: head?.[7] ?? null,
    crzSys: g(/SPEED\s+(\S+)\s*$/)?.[1] ?? null,
    costIndex: atc?.[7] ?? null,
    flightDate: date,
    outTime: atc?.[3] ?? null,
    offTime: atc?.[4] ?? null,
    onTime: atc?.[5] ?? null,
    inTime: atc?.[6] ?? null,
    sta: null,
    ctot: reg?.[3] ?? null,
    aircraft: ac ? ac.replace(/\s{2,}AVGE FF.*$/, "").trim() || null : null,
    gndDist: null,
    airDist: null,
    gcDist: null,
    avgWind: null,
    avgWc: g(/AVGE WC\s+([PM]\d+)/)?.[1] ?? null,
    avgIsa: null,
    avgFf: num(g(/AVGE FF\s+(\d+)/)?.[1]),
    unit,
    fuelBias: null,
    maxTow: num(est?.[5]),
    maxLaw: num(est?.[4]),
    maxZfw: null,
    estTow: num(pln?.[5]),
    estLaw: num(pln?.[4]),
    estZfw: num(pln?.[2]),
    altn: null,
    tkofAltn: g(/TKOF ALTN\s+(\S+)/)?.[1] ?? null,
    flSteps,
    dispRmks: [],
  };
}

/* ---------- Flight log: three lines per waypoint ---------- */

/**
 * TIME  AWY         TRK   DIS       MORA           TAS  G/S  PRC  REFU
 * TTL   POSITION         RDIS             TP  T    W/V             PLN
 * PTO   ETO  ATO               LVL                                 ACT
 */
function parseLhLog(lines: Lines, coords: Map<string, [number, number]>, tof: number | null, block: number | null): LogPoint[] {
  const start = lines.findIndex((l) => /^PTO\s+ETO\s+ATO/.test(l));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^(ARRIVAL ATIS|DESTINATION ALTERNATE)/.test(l));
  const body = lines.slice(start + 1, end < 0 ? undefined : end);
  // Rows are separated by dashed lines.
  const rows: Lines[] = [];
  let cur: Lines = [];
  for (const l of body) {
    if (DASHES.test(l)) {
      if (cur.length) rows.push(cur);
      cur = [];
    } else if (l.trim()) cur.push(l);
  }
  if (cur.length) rows.push(cur);
  const pts: LogPoint[] = [];
  let level: string | null = null;
  rows.forEach((r, k) => {
    // The departure row is a single line: "....  EGLL/27L   550   43 M05  289/016  .... ....".
    const l2 = r.length === 1 ? r[0] : (r.find((l) => /^(\d{4}|\.{4})\s/.test(l) && !/^\s/.test(l) && l !== r[0]) ?? r[1] ?? "");
    const l1 = r.length === 1 ? "" : r[0];
    const l3 = r.length >= 3 ? r[2] : "";
    const pos = (slice(l2, 6, 22) ?? "").replace(/^([A-Z])\s([A-Z])\s([A-Z])$/, "$1$2$3");
    const phase = slice(l1, 28, 33);
    const lvl = slice(l3, 26, 34);
    if (lvl && /^\d{3}$/.test(lvl)) level = lvl;
    const t = slice(l2, 42, 46);
    const remain = num(slice(l2, 62, 68)) ?? (k === 0 && tof != null ? Math.round(tof / 100) / 10 : null);
    const name = pos.split("/")[0];
    const c = coords.get(name);
    const time = slice(l1, 0, 4);
    const trk = slice(l1, 17, 22);
    const prc = slice(l1, 57, 62);
    const last = k === rows.length - 1;
    pts.push({
      kind: "wpt",
      awy: slice(l1, 6, 17),
      fl: k === 0 || last || phase === "CLB" || phase === "DES" ? (lvl && /^\d{3}$/.test(lvl) ? lvl : null) : level,
      imt: null,
      mn: prc && /^\d{3}$/.test(prc) && Number(prc) < 1000 && Number(prc) > 300 && !l1.includes("CLB") && !l1.includes("DES") ? `.${prc.slice(0, 2)}` : null,
      wind: slice(l2, 46, 56),
      oat: t && /^-\d+$/.test(t) ? t.replace("-", "M") : null,
      efob: remain != null ? remain.toFixed(1) : null,
      pbrn: remain != null && block != null ? (block / 1000 - remain).toFixed(1) : null,
      position: pos || null,
      lat: null,
      eet: time && /^\d+$/.test(time) ? time.padStart(4, "0") : null,
      eto: null,
      mora: slice(l1, 33, 38) ?? (k === 0 ? slice(l2, 38, 42) : null),
      itt: trk ? trk.replace(/^T/, "").padStart(3, "0") : null,
      tas: dotted(slice(l1, 46, 52)),
      comp: null,
      tdv: t && /^[PM]\d+$/.test(t) ? t : null,
      ident: name || null,
      long: null,
      ttlt: dotted(slice(l2, 0, 4)) ?? (k === 0 ? "0000" : null),
      ato: null,
      dis: slice(l1, 22, 27),
      rdis: slice(l2, 22, 27),
      gs: slice(l1, 52, 57),
      shr: null,
      trp: null,
      afob: null,
      abrn: null,
      freq: null,
      firName: null,
      latDeg: c?.[0] ?? null,
      lonDeg: c?.[1] ?? null,
    });
  });
  return pts;
}

/* ---------- Dispatch information: waypoint list with positions and winds ---------- */

function parseWaypointList(lines: Lines): { winds: WindStation[]; coords: Map<string, [number, number]> } {
  const coords = new Map<string, [number, number]>();
  const winds: WindStation[] = [];
  const s = lines.findIndex((l) => /^WAYPOINT-LIST/.test(l));
  if (s < 0) return { winds, coords };
  const re = /(\d{3})\s(\d{3})\/(\d{3})\s([+-]?\d{2})/g;
  let group: { st: WindStation; col: number }[] = [];
  const nearest = (col: number) => group.reduce((b, g, k) => (Math.abs(g.col - col) < Math.abs(group[b].col - col) ? k : b), 0);
  for (const l of lines.slice(s + 1)) {
    if (!l.trim() || /^-+$/.test(l.trim())) continue;
    // A line can mix columns: wind levels under one name, a latitude or longitude under the next.
    const data = [...l.matchAll(re)];
    const pos = [...l.matchAll(/\b([NS]\d{4}\.\d|[EW]\d{5}\.\d)\b/g)];
    if (data.length || pos.length) {
      for (const m of data) group[nearest(m.index)]?.st.levels.push({ fl: m[1], dir: Number(m[2]), spd: Number(m[3]), temp: Number(m[4]) });
      for (const m of pos) {
        const g = group[nearest(m.index)];
        if (!g) continue;
        const v = coordToDeg(m[1]) ?? NaN;
        const key = g.st.name.replace(/[.\s]/g, "");
        const prev = coords.get(key) ?? [NaN, NaN];
        coords.set(key, /^[NS]/.test(m[1]) ? [v, prev[1]] : [prev[0], v]);
      }
      continue;
    }
    // A row of names, in columns 17 characters apart.
    group = [...l.matchAll(/\S+/g)].map((m) => ({ st: { name: m[0].replace(/^T\.O\.C$/, "T O C").replace(/^T\.O\.D$/, "T O D"), levels: [] }, col: m.index }));
    winds.push(...group.map((g) => g.st));
  }
  for (const [k, v] of coords) if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) coords.delete(k);
  return { winds, coords };
}

/* ---------- Fuel ---------- */

function parseLhFuel(
  lines: Lines,
  h: { arrIata: string | null; depIata: string | null; altnIata: string | null },
): { fuel: Fuel; tof: number | null; block: number | null } {
  const row = (label: string) => lines.map((l) => l.match(new RegExp(`^${label}\\s+(\\d+|\\.+)\\s+(\\d{2}\\.\\d{2}|\\.+)?`))).find(Boolean) ?? null;
  const rows: FuelRow[] = [];
  const trip = row("TRIP");
  const cont = row("MINCONT") ?? row("CONT\\S*");
  const altn = row("ALTN");
  const fin = row("FINAL RES");
  const add = row("ADD(?:ITIONAL)?") ?? row("EXTRA");
  const tofRow = lines.map((l) => l.match(/^PLNTOF\s+(\d+)\s+(\d{2}\.\d{2})/)).find(Boolean) ?? null;
  const taxi = lines.map((l) => l.match(/^TAXI\s+\S+\s+(\d+)\/(\d{2}\.\d{2})/)).find(Boolean) ?? null;
  const v = (m: RegExpMatchArray | null) => num(m?.[1]);
  if (trip) rows.push({ label: "TRIP", arpt: h.arrIata, fuel: v(trip), time: hhmm(trip[2]) });
  if (cont) rows.push({ label: "CONT MIN", arpt: null, fuel: v(cont), time: hhmm(cont[2]) });
  if (altn) rows.push({ label: "ALTN", arpt: h.altnIata, fuel: v(altn), time: hhmm(altn[2]) });
  if (fin) rows.push({ label: "FINRES", arpt: null, fuel: v(fin), time: hhmm(fin[2]) });
  const tof = num(tofRow?.[1]);
  const minTof = [trip, cont, altn, fin].every((m) => v(m) != null) ? [trip, cont, altn, fin].reduce((s, m) => s + v(m)!, 0) : null;
  if (minTof != null) rows.push({ label: "MINIMUM T/OFF FUEL", arpt: null, fuel: minTof, time: null });
  const extra = v(add) ?? (tof != null && minTof != null ? tof - minTof : null);
  if (extra != null) rows.push({ label: "EXTRA", arpt: null, fuel: extra, time: add ? hhmm(add[2]) : extra === 0 ? "0000" : null });
  if (tof != null) rows.push({ label: "T/OFF FUEL", arpt: null, fuel: tof, time: hhmm(tofRow?.[2]) });
  const taxiF = num(taxi?.[1]);
  if (taxi) rows.push({ label: "TAXI", arpt: h.depIata, fuel: taxiF, time: hhmm(taxi[2]) });
  const block = tof != null && taxiF != null ? tof + taxiF : null;
  if (block != null) rows.push({ label: "BLOCK FUEL", arpt: h.depIata, fuel: block, time: null });
  const tank = lines.find((l) => /TANKERING/.test(l))?.trim() ?? null;
  const prep = lines.map((l) => l.match(/^PREP BY\s+(.+?)\s{2,}COMMANDER/)).find(Boolean);
  const tel = lines.map((l) => l.match(/^\(TEL\.NR\.\s*(.+?)\)/)).find(Boolean);
  return {
    fuel: {
      rows,
      picExtra: null,
      totalFuel: null,
      reasonPicExtra: null,
      fmc: [
        ...(altn && fin ? [{ label: "FINRES+ALTN", value: v(altn)! + v(fin)! }] : []),
        ...(trip && taxiF != null ? [{ label: "TRIP+TAXI", value: v(trip)! + taxiF }] : []),
      ],
      tankering: tank,
      confirmation: null,
      dispatcher: prep?.[1]?.trim() ?? null,
      picName: null,
      tel: tel?.[1]?.trim() ?? null,
      picSignature: null,
    },
    tof,
    block,
  };
}

/* ---------- Alternates ---------- */

function parseLhAlternates(lines: Lines): AltRoute[] {
  const out: AltRoute[] = [];
  let open = false;
  for (const l of lines) {
    if (/^\s+ALTN\s+DIST\s+LVL/.test(l) || /^INFO ALTERNATE INFORMATION/.test(l)) {
      open = true;
      continue;
    }
    if (/^(DETAILED ROUTE|REMARKS)/.test(l)) {
      open = false;
      continue;
    }
    if (!open || DASHES.test(l) || !l.trim()) continue;
    const m = l.match(/^\s+(?:INFO - )?([A-Z]{4})\/(\S*)\s+(\d+)\s+(\d{3})\s+([PM]\d{3})\s+(\d{4})\s+(\d+)\s*(.*)$/);
    if (m) {
      out.push({ apt: m[1], rwy: orNull(m[2]), trk: null, dst: num(m[3]), via: m[8].trim(), fl: m[4], wc: m[5], time: m[6], fuel: num(m[7]) });
    } else if (out.length && /^\s{20,}[A-Z]/.test(l) && !/^\s+[PM]\d{4}\s+[PM]\d+\s*$/.test(l)) {
      out[out.length - 1].via = `${out[out.length - 1].via} ${l.trim()}`.trim();
    }
  }
  return out;
}

/* ---------- Operational impacts ---------- */

function parseLhImpacts(lines: Lines, unit: string): OpImpact[] {
  const out: OpImpact[] = [];
  const sgn = (s: string) => (s === "PS" ? "P" : "M");
  const time = (s: string) => hhmm(s) ?? s;
  for (const l of lines) {
    const z = l.match(/^ZFW CORR PS (\d+) PLNTOF PS (\d+)\s+\/ MS (\d+) PLNTOF MS (\d+)/);
    if (z) {
      out.push({
        kind: "WEIGHT CHANGE",
        change: `UP ${(Number(z[1]) / 1000).toFixed(1)}`,
        tripSign: "P",
        trip: num(z[2]),
        tripUnit: unit,
        timeSign: "P",
        time: "0000",
      });
      out.push({
        kind: "WEIGHT CHANGE",
        change: `DN ${(Number(z[3]) / 1000).toFixed(1)}`,
        tripSign: "M",
        trip: num(z[4]),
        tripUnit: unit,
        timeSign: "P",
        time: "0000",
      });
      continue;
    }
    const f = l.match(/^(\d+) FT (BELOW|ABOVE)\s+TRIP (PS|MS) (\d+)\s+\/ TIME (PS|MS) (\d+\.\d{2})/);
    if (f) {
      out.push({
        kind: "FL CHANGE",
        change: `${f[2] === "ABOVE" ? "UP" : "DN"} FL${Number(f[1]) / 1000}`,
        tripSign: sgn(f[3]),
        trip: num(f[4]),
        tripUnit: unit,
        timeSign: sgn(f[5]),
        time: time(f[6]),
      });
      continue;
    }
    const c = l.match(/^ECON CI\s*(\d+)\s+TRIP (PS|MS) (\d+)\s+\/ TIME (PS|MS) (\d+\.\d{2})/);
    if (c) out.push({ kind: "SPD CHANGE", change: `CI ${c[1]}`, tripSign: sgn(c[2]), trip: num(c[3]), tripUnit: unit, timeSign: sgn(c[4]), time: time(c[5]) });
  }
  return out;
}

/** Text of a titled block: the lines after its heading (and the dashed rule under it) up to `stop` or the next rule. */
function blockAfter(lines: Lines, head: RegExp, stop: RegExp): string[] {
  const i = lines.findIndex((l) => head.test(l));
  if (i < 0) return [];
  const out: string[] = [];
  for (let k = i + 1; k < lines.length; k++) {
    const l = lines[k];
    if (k === i + 1 && DASHES.test(l)) continue;
    if (DASHES.test(l) || stop.test(l) || /^-{4,}(\s+-{4,})+\s*$/.test(l)) break;
    if (l.trim()) out.push(l.trim());
  }
  return out;
}

/* ---------- top level ---------- */

export function parseLhOfp(source: string, pages: { page: number; lines: Lines }[]): OFP {
  const { title, cleaned, chartPages } = cleanPages(pages);
  const secs = sections(cleaned);
  const sec = (re: RegExp) => secs.find((s) => re.test(s.name))?.lines ?? [];
  const ofpLines = sec(/^OFP$/);
  const fplLines = sec(/^ATC Flight Plan$/);
  const fpl = parseFpl(["ICAO FLIGHT PLAN", ...fplLines]);
  const fplType = fpl.items.find((i) => i.item === "9")?.value.split("/")[0] ?? null;

  const clr = ofpLines.findIndex((l) => /-CLEARANCES-/.test(l));
  const filed =
    clr >= 0
      ? trimBlankEdges(between(ofpLines.slice(clr + 1), DASHES, DASHES))
          .map((l) => l.trim())
          .join(" ") || null
      : null;

  const header = parseHead(ofpLines, title, { fplType, route: filed });
  const wx = parseWx(sec(/^Weather$/));
  const iata = (icao: string | null) => (icao ? (wx.airports.find((a) => a.icao === icao)?.iata ?? icao) : null);

  const alternates = parseLhAlternates(ofpLines);
  const destAltn = alternates[0]?.apt ?? null;
  header.altn = destAltn;
  const depName = wx.airports.find((a) => a.icao === header.dep)?.name;
  const arrName = wx.airports.find((a) => a.icao === header.arr)?.name;
  header.routeName = depName && arrName ? `${depName}-${arrName}` : null;
  const svc = wx.header.map((l) => l.match(/DATE\s*:\s*(\d{2})([A-Za-z]{3})\d{2}(\d{2})\s+TIME\s*:\s*(\d{2}):(\d{2})/)).find(Boolean);
  if (svc) {
    header.releaseDate = `${svc[1]}${svc[2].toUpperCase()}${svc[3]}`;
    header.releaseTime = `${svc[4]}${svc[5]}`;
  }
  header.dispRmks = blockAfter(ofpLines, /^REMARKS\s*$/, /^TRIP\s+\d/);
  if (header.dispRmks.length) header.dispRmks = [header.dispRmks.join(" ")];

  const { fuel, tof, block } = parseLhFuel(ofpLines, { arrIata: header.arrIata, depIata: header.depIata, altnIata: iata(destAltn) });
  const dispatch = sec(/^Dispatch Information$/);
  const { winds, coords } = parseWaypointList(dispatch);
  const log = parseLhLog(ofpLines, coords, tof, block);
  header.gndDist = num(log[0]?.rdis);

  const ends = [log[0]?.position, log.at(-1)?.position].map((p) => (p && /^[A-Z]{4}\//.test(p) ? p : null));
  const routeBody = (filed ?? "")
    .split(/\s+/)
    .filter((t) => t && !/^[NMK]\d{3,4}[FA]\d{3}$/.test(t))
    .map((t) => t.replace(/\/[NMK]\d{3,4}[FA]\d{3}$/, ""))
    .join(" ");
  const route = [ends[0] ?? header.dep, routeBody, ends[1] ?? header.arr].filter(Boolean).join(" ") || null;

  const times: TimeRow[] = [
    ["OUT", header.outTime],
    ["OFF", header.offTime],
    ["ON", header.onTime],
    ["IN", header.inTime],
  ].map(([label, t]) => ({ label: label!, est: t ? `${t}Z` : null, sked: null, actual: null }));
  const blockMin =
    header.outTime && header.inTime
      ? (((+header.inTime.slice(0, 2) * 60 + +header.inTime.slice(2) - (+header.outTime.slice(0, 2) * 60 + +header.outTime.slice(2))) % 1440) + 1440) % 1440
      : null;
  times.push({
    label: "BLOCK TIME",
    est: blockMin != null ? `${String(Math.floor(blockMin / 60)).padStart(2, "0")}${String(blockMin % 60).padStart(2, "0")}` : null,
    sked: null,
    actual: null,
  });

  const t = (v: number | null) => (v != null ? (v / 1000).toFixed(1) : null);
  const load = num(ofpLines.map((l) => l.match(/^EST\s+(\d+)/)).find(Boolean)?.[1]);
  const weights: WeightRow[] = [
    { label: "PAYLOAD", est: t(load), max: null, actual: null, note: null },
    { label: "ZFW", est: t(header.estZfw), max: null, actual: null, note: null },
    { label: "FUEL", est: t(block), max: null, actual: null, note: null },
    { label: "TOW", est: t(header.estTow), max: t(header.maxTow), actual: null, note: null },
    { label: "LAW", est: t(header.estLaw), max: t(header.maxLaw), actual: null, note: null },
  ];

  // Take-off and landing dispatch conditions (page 3–4) and the RAIM briefing.
  const lidoDisp: Lines = [];
  let inDisp = false;
  for (const l of ofpLines) {
    if (/^LIDO (TAKE-OFF|LANDING) DISPATCH/.test(l)) inDisp = true;
    if (/^PREP BY/.test(l)) inDisp = false;
    if (inDisp && !/^-{4,}/.test(l)) lidoDisp.push(l.replace(/\s+$/, ""));
  }
  const raim = sec(/^RAIM$/)
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l && !/^-+$/.test(l.trim()));
  const brief = dispatch.find((l) => /^D\s?I\s?S\s?P\s?A\s?T\s?C\s?H/.test(l))?.trim();
  const additionalInfo = [...(brief ? [brief] : []), ...lidoDisp, ...(raim.length ? ["", "RAIM", ...raim] : [])];

  const atis = blockAfter(ofpLines, /^ARRIVAL ATIS/, /^[A-Z ]+ INFORMATION\s*$/).filter((l) => l !== ".");

  return {
    source,
    layout: "lh",
    pageCount: pages.length,
    pages: cleaned,
    chartPages,
    header,
    fuel,
    alternates,
    finresAltn: null,
    mel: [],
    routeId: ofpLines.map((l) => l.match(/ROUTE\s+(\S+)\s*$/)).find(Boolean)?.[1] ?? null,
    route,
    atcClearance: [],
    opImpacts: parseLhImpacts(ofpLines, header.unit),
    atis,
    rvsm: null,
    times,
    weights,
    terrain: [],
    criticalMora: null,
    log,
    winds,
    fpl,
    additionalInfo,
    tlr: parseTlr(sec(/^Runway Analysis$/)),
    wx,
    notams: parseNotams(sec(/^NOTAM$/)),
    companyNotams: parseNotams(sec(/^Crew Information$/)),
    endNote: null,
  };
}
