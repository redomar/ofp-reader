"use client";

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { outlinePath, ringsPath, useOutlines } from "@/lib/outlines";
import { shapeExtent, type LatLon, type NotamShape } from "@/lib/ofp/notamGeo";
import { useAirportCoord } from "@/lib/ofp/era";
import { sameEnd, useRunways, type Runway } from "@/lib/ofp/runways";
import { cx } from "./ui";

export interface MapItem {
  /** Unique within the map (the NOTAM's id, plus an index when ids repeat). */
  key: string;
  id: string;
  sev: string;
  text: string;
  shapes: NotamShape[];
}

const H = 440;
const MAX_ZOOM = 40;
/** Extended centrelines run this far out from each runway end: about an ILS's coverage. */
const CL_NM = 10;
const FT_NM = 1 / 6076.12;

/**
 * NOTAMs of one airport or FIR on a small map: areas, circles, lines and corridors as drawn
 * shapes, positions as obstacle marks, and positions given from a reference as an arrow from
 * that reference. Pointing at a shape names it and lights its card; the card lights the shape.
 * An airport's runways are sketched to scale under the NOTAMs, with their extended centrelines
 * dashed out to 10 NM, so a position reads against the field.
 */
export function NotamMap({
  items,
  label,
  icao,
  airport: given,
  planned,
  active,
  focus,
  onActive,
  onPick,
  detail,
  domId,
}: {
  items: MapItem[];
  label: string;
  /** The aerodrome's ICAO code (null for a FIR), for its runways and position. */
  icao: string | null;
  /** The airport's own position, when the plan gives it. */
  airport: { icao: string; at: LatLon } | null;
  /** The planned take-off or landing runway here, e.g. "27R"; its climb-out or approach side is marked. */
  planned?: { rwy: string; dep: boolean }[];
  /** The NOTAM lit (pointed at or picked): the others are dimmed, the runways aren't. */
  active: string | null;
  /** The NOTAM picked: brought into view when it changes. */
  focus: string | null;
  onActive: (key: string | null) => void;
  /** A shape clicked (or the empty map, with null). */
  onPick: (key: string | null) => void;
  /** The picked NOTAM's details, shown under the map. */
  detail: ReactNode;
  domId?: string;
}) {
  const outlines = useOutlines();
  const runways = useRunways(icao);
  const known = useAirportCoord(given ? null : icao);
  // The plan's own position first, then the airport table's, then the middle of its runways.
  const airport = useMemo(() => {
    if (given) return given;
    if (!icao) return null;
    if (known) return { icao, at: known };
    const e = (runways ?? []).flatMap((r) => r.ends);
    return e.length ? { icao, at: [e.reduce((a, p) => a + p[0], 0) / e.length, e.reduce((a, p) => a + p[1], 0) / e.length] as LatLon } : null;
  }, [given, icao, known, runways]);
  // Runways near the airport only (a table entry for a different field of the same code is ignored).
  const rwys = useMemo(() => {
    if (!airport) return [];
    const k = Math.cos((airport.at[0] * Math.PI) / 180);
    const nm = (p: LatLon) => Math.hypot(p[0] - airport.at[0], (p[1] - airport.at[1]) * k) * 60;
    return (runways ?? []).filter((r) => r.ends.every((p) => nm(p) < 8));
  }, [runways, airport]);
  const [zoom, setZoom] = useState(1);
  const [centre, setCentre] = useState<LatLon | null>(null);
  const drag = useRef<{ x: number; y: number; c: LatLon; moved: boolean } | null>(null);
  const moved = useRef(false);
  // The drawing is as wide as its frame (at a height of 300–460 px), so the whole frame is map.
  const [frameW, setFrameW] = useState<number | null>(null);
  const ro = useRef<ResizeObserver | null>(null);
  const svgRef = useCallback((el: SVGSVGElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    ro.current = new ResizeObserver(([e]) => setFrameW(Math.round(e.contentRect.width)));
    ro.current.observe(el);
  }, []);
  const shownH = frameW ? Math.min(460, Math.max(300, frameW * 0.5)) : null;
  const W = frameW && shownH ? Math.round((H * frameW) / shownH) : 800;

  // Frame the main cluster (and the airport), at least a few miles across. A NOTAM whose position
  // is far from the rest (a FIR's security warning for the other side of the world) would shrink
  // everything else to a dot, so it's left out of the frame unless "Show all" is on.
  const [all, setAll] = useState(false);
  const { box, far } = useMemo(() => {
    const centre = (it: MapItem): LatLon => {
      const e = it.shapes.flatMap(shapeExtent);
      return [e.reduce((a, p) => a + p[0], 0) / e.length, e.reduce((a, p) => a + p[1], 0) / e.length];
    };
    const mid = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
    const cs = items.map(centre);
    const m: LatLon = airport?.at ?? [mid(cs.map((c) => c[0])), mid(cs.map((c) => c[1]))];
    const nm = (c: LatLon) => Math.hypot(c[0] - m[0], (c[1] - m[1]) * Math.cos((m[0] * Math.PI) / 180)) * 60;
    const d = cs.map(nm);
    const limit = Math.max(150, 4 * mid(d));
    const far = all ? [] : items.filter((_, i) => d[i] > limit);
    const kept = items.filter((it) => !far.includes(it));
    const pts = kept.flatMap((it) => it.shapes.flatMap(shapeExtent));
    if (airport) pts.push(airport.at);
    for (const r of rwys) pts.push(...r.ends);
    const lats = pts.map((p) => p[0]);
    const lons = pts.map((p) => p[1]);
    let [la0, la1, lo0, lo1] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    const k = Math.cos((((la0 + la1) / 2) * Math.PI) / 180) || 1;
    const minDeg = 3 / 60; // 3 NM
    if (la1 - la0 < minDeg) [la0, la1] = [(la0 + la1) / 2 - minDeg / 2, (la0 + la1) / 2 + minDeg / 2];
    if ((lo1 - lo0) * k < minDeg) [lo0, lo1] = [(lo0 + lo1) / 2 - minDeg / 2 / k, (lo0 + lo1) / 2 + minDeg / 2 / k];
    return { box: { la0, la1, lo0, lo1, k }, far: far.map((it, j) => ({ it, nm: Math.round(d[items.indexOf(it)]) || j })) };
  }, [items, airport, rwys, all]);

  // A new airport or filter: back to the whole picture.
  const [framed, setFramed] = useState(box);
  if (framed !== box) {
    setFramed(box);
    setZoom(1);
    setCentre(null);
  }

  const { la0, la1, lo0, lo1, k } = box;
  const s0 = Math.min((W * 0.88) / ((lo1 - lo0) * k), (H * 0.84) / (la1 - la0));

  // A NOTAM picked from its card is brought into view: the whole frame if it was left out as
  // far away, else the view moves to it when it's off the edge (at the same zoom).
  const [seen, setSeen] = useState<string | null>(null);
  if (focus !== seen) {
    setSeen(focus);
    const it = focus ? items.find((x) => x.key === focus) : null;
    if (it && far.some((f) => f.it === it)) setAll(true);
    else if (it && zoom > 1) {
      const e = it.shapes.flatMap(shapeExtent);
      const [c0, c1] = centre ?? [(la0 + la1) / 2, (lo0 + lo1) / 2];
      const sz = s0 * zoom;
      const inView = e.some((p) => Math.abs((p[1] - c1) * k * sz) < W / 2 - 20 && Math.abs((p[0] - c0) * sz) < H / 2 - 20);
      if (!inView) setCentre([e.reduce((a, p) => a + p[0], 0) / e.length, e.reduce((a, p) => a + p[1], 0) / e.length]);
    }
  }

  const s = Math.min((W * 0.88) / ((lo1 - lo0) * k), (H * 0.84) / (la1 - la0)) * zoom;
  const [cLat, cLon] = centre ?? [(la0 + la1) / 2, (lo0 + lo1) / 2];
  const px = (lon: number) => W / 2 + (lon - cLon) * k * s;
  const py = (lat: number) => H / 2 - (lat - cLat) * s;
  const xy = (p: LatLon): [number, number] => [px(p[1]), py(p[0])];
  const view = { lon0: cLon - W / 2 / (k * s), lon1: cLon + W / 2 / (k * s), lat0: cLat - H / 2 / s, lat1: cLat + H / 2 / s };
  const clip = { lon0: view.lon0 - 0.5, lon1: view.lon1 + 0.5, lat0: view.lat0 - 0.5, lat1: view.lat1 + 0.5 };
  const nmPx = s / 60;

  // Coastlines and borders are 1:50m: too coarse for an airport's few miles, so they're shown
  // only once the view is wider than about 25 NM. Closer in, the map is a plain sheet with a grid.
  const wideNm = (view.lon1 - view.lon0) * k * 60;
  const geo = wideNm > 25 ? outlines : null;
  const coast = geo ? outlinePath(geo.coast, clip, px, py) : "";
  const borders = geo ? outlinePath(geo.borders, clip, px, py) : "";
  const land = (geo?.countries ?? [])
    .filter((c) => c.bounds[2] >= clip.lon0 && c.bounds[0] <= clip.lon1 && c.bounds[3] >= clip.lat0 && c.bounds[1] <= clip.lat1)
    .map((c) => ({ c, d: ringsPath(c.rings, px, py) }));

  // Grid every 1, 2, 5, 10 or 30 minutes (or degrees), about four to eight lines across.
  const steps = [1 / 60, 2 / 60, 5 / 60, 10 / 60, 0.5, 1, 2, 5, 10];
  const ticks = (a: number, b: number, most: number) => {
    const step = steps.find((v) => (b - a) / v <= most) ?? 20;
    const out: number[] = [];
    for (let v = Math.ceil(a / step) * step; v <= b && out.length < 40; v += step) out.push(Math.round(v * 6000) / 6000);
    return out;
  };
  const dm = (v: number, pos: string, neg: string, w: number) => {
    const a = Math.abs(v);
    const d = Math.floor(a + 1e-9);
    const m = Math.round((a - d) * 60);
    return `${v < 0 ? neg : pos}${String(d).padStart(w, "0")}°${m ? `${String(m).padStart(2, "0")}′` : ""}`;
  };
  const scaleNm = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].reduce((b, n) => (Math.abs(n * nmPx - 90) < Math.abs(b * nmPx - 90) ? n : b), 1);

  const poly = (pts: LatLon[], close: boolean) =>
    pts
      .map((p, i) => {
        const [x, y] = xy(p);
        return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ") + (close ? " Z" : "");

  // One name per NOTAM, at its first shape, kept clear of names already placed.
  const placed: [number, number, number][] = [];
  const labelAt = (sh: NotamShape): [number, number] => {
    if (sh.kind === "point" || sh.kind === "circle") return xy(sh.at);
    if (sh.kind === "arrow") return xy(sh.to);
    const c = sh.pts.reduce((a, p) => [a[0] + p[0] / sh.pts.length, a[1] + p[1] / sh.pts.length], [0, 0]);
    return xy(c as LatLon);
  };

  const zoomBy = (f: number) => {
    const nz = Math.max(1, Math.min(MAX_ZOOM, zoom * f));
    setZoom(nz);
    if (nz === 1) setCentre(null);
    else if (!centre) setCentre([cLat, cLon]);
  };

  // Runway sketch, in px: the strip to scale (at least 3 px wide), a bar at each displaced
  // threshold, and each end's extended centreline dashed out to CL_NM with a tick every mile
  // (longer at 5 and 10) when the miles are far enough apart to tell.
  const sketch = (r: Runway, i: number) => {
    const [ax, ay] = xy(r.ends[0]);
    const [bx, by] = xy(r.ends[1]);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const [ux, uy] = [(bx - ax) / len, (by - ay) / len];
    const [nx, ny] = [-uy, ux];
    const w = Math.max(4, r.widthFt * FT_NM * nmPx);
    const out = CL_NM * nmPx;
    const ends = [
      { x: ax, y: ay, dx: -ux, dy: -uy, id: r.ids[0], other: r.ids[1], disp: r.displacedFt[0] },
      { x: bx, y: by, dx: ux, dy: uy, id: r.ids[1], other: r.ids[0], disp: r.displacedFt[1] },
    ];
    // The side flown: an arrival comes in over the planned end's own centreline, a departure
    // climbs out over the far end's.
    const flown = (e: (typeof ends)[number]) => planned?.find((p) => (p.dep ? sameEnd(e.other, p.rwy) : sameEnd(e.id, p.rwy)));
    const isPlan = (id: string) => !!planned?.some((p) => sameEnd(id, p.rwy));
    const f = (v: number) => v.toFixed(1);
    return (
      <g key={i} className="nt-rwy">
        {ends.map((e) => {
          const plan = flown(e);
          // its label part-way out, but on screen when zoomed in
          const lab = Math.min(out * 0.55, W * 0.22);
          const ticks = nmPx >= 5 ? Array.from({ length: CL_NM }, (_, j) => j + 1) : [];
          return (
            <g key={e.id} className={cx("nt-cl", plan && "plan")}>
              <line x1={f(e.x)} y1={f(e.y)} x2={f(e.x + e.dx * out)} y2={f(e.y + e.dy * out)} />
              {ticks.map((m) => {
                const t = m % 5 ? 3 : 6;
                const [cx0, cy0] = [e.x + e.dx * m * nmPx, e.y + e.dy * m * nmPx];
                return <line key={m} className="nt-tick" x1={f(cx0 - nx * t)} y1={f(cy0 - ny * t)} x2={f(cx0 + nx * t)} y2={f(cy0 + ny * t)} />;
              })}
              {plan && (
                <text className="nt-rwy-id plan" x={f(e.x + e.dx * lab + nx * 14)} y={f(e.y + e.dy * lab + ny * 14 + 4)} textAnchor="middle">
                  {plan.dep ? `Climb-out ${plan.rwy}` : `Approach ${plan.rwy}`}
                </text>
              )}
            </g>
          );
        })}
        <path
          className="nt-strip"
          d={`M${f(ax + (nx * w) / 2)} ${f(ay + (ny * w) / 2)} L${f(bx + (nx * w) / 2)} ${f(by + (ny * w) / 2)} L${f(bx - (nx * w) / 2)} ${f(by - (ny * w) / 2)} L${f(ax - (nx * w) / 2)} ${f(ay - (ny * w) / 2)} Z`}
        />
        {w >= 5 &&
          ends
            .filter((e) => e.disp > 0)
            .map((e) => {
              const d = e.disp * FT_NM * nmPx;
              const [tx, ty] = [e.x - e.dx * d, e.y - e.dy * d];
              return (
                <line key={e.id} className="nt-thr" x1={f(tx - (nx * w) / 2)} y1={f(ty - (ny * w) / 2)} x2={f(tx + (nx * w) / 2)} y2={f(ty + (ny * w) / 2)} />
              );
            })}
        {len >= 24 &&
          ends.map((e) => (
            <text key={e.id} className={cx("nt-rwy-id", isPlan(e.id) && "plan")} x={f(e.x + e.dx * 13)} y={f(e.y + e.dy * 13 + 4)} textAnchor="middle">
              {e.id}
            </text>
          ))}
      </g>
    );
  };
  // With the runways drawn big enough to see, the airport's name sits above them, not on a dot.
  const fieldPx = rwys.length ? Math.max(...rwys.map((r) => Math.hypot(...([0, 1] as const).map((j) => xy(r.ends[0])[j] - xy(r.ends[1])[j])))) : 0;
  const fieldTop = rwys.length ? Math.min(...rwys.flatMap((r) => r.ends.map((p) => xy(p)[1]))) : 0;

  // One NOTAM's shapes. The lit one is drawn again on top (`top`, not interactive): moving its own
  // group to the end instead would move it under the pointer mid-click and lose the click.
  const drawItem = (it: MapItem, top: boolean) => {
    const on = it.key === active;
    return (
      <g
        key={top ? "top" : it.key}
        className={cx("nt-shape", it.sev, on && "on", active && !on && "dim", top && "nt-top")}
        aria-hidden={top || undefined}
        data-tip={it.text.length > 220 ? `${it.text.slice(0, 220)}…` : it.text}
        data-tip-title={it.id}
        onPointerEnter={() => onActive(it.key)}
        onClick={(e) => {
          e.stopPropagation();
          if (!moved.current) onPick(it.key);
        }}
      >
        {it.shapes.map((sh, i) => {
          switch (sh.kind) {
            case "polygon":
              return <path key={i} className="nt-area" d={poly(sh.pts, true)} />;
            case "line":
              return (
                <g key={i}>
                  {sh.width ? <path className="nt-corridor" d={poly(sh.pts, false)} style={{ strokeWidth: Math.max(4, sh.width * 2 * nmPx) }} /> : null}
                  <path className="nt-line" d={poly(sh.pts, false)} />
                </g>
              );
            case "circle": {
              const [x, y] = xy(sh.at);
              return (
                <g key={i}>
                  <ellipse className="nt-area" cx={x} cy={y} rx={Math.max(3, sh.r * nmPx)} ry={Math.max(3, sh.r * nmPx)} />
                  <circle className="nt-dot" cx={x} cy={y} r={2.5} />
                </g>
              );
            }
            case "point": {
              const [x, y] = xy(sh.at);
              return <path key={i} className="nt-obst" d={`M${x} ${y - 7} L${x + 6} ${y + 4} L${x - 6} ${y + 4} Z`} />;
            }
            case "arrow": {
              const [x0, y0] = xy(sh.from);
              const [x1, y1] = xy(sh.to);
              // stop short of the position so the head doesn't cover its mark
              const l = Math.hypot(x1 - x0, y1 - y0) || 1;
              const back = Math.min(8, l / 3);
              // the reference is the airport's mark when that's where the position came from
              const isApt = !!airport && Math.hypot(x0 - xy(airport.at)[0], y0 - xy(airport.at)[1]) < 2;
              return (
                <g key={i}>
                  {!isApt && <circle className="nt-ref" cx={x0} cy={y0} r={3.5} />}
                  <line
                    className="nt-vec"
                    x1={x0}
                    y1={y0}
                    x2={x1 - ((x1 - x0) / l) * back}
                    y2={y1 - ((y1 - y0) / l) * back}
                    markerEnd={`url(#nt-arrow-${on ? "on" : it.sev || "info"})`}
                  />
                  {!isApt && (
                    <text className="nt-ref-label" x={x0 + 6} y={y0 - 6}>
                      {sh.ref}
                    </text>
                  )}
                </g>
              );
            }
          }
        })}
      </g>
    );
  };

  const ordered = [...items].sort((a, b) => Number(a.key === active) - Number(b.key === active));

  return (
    <div id={domId} className={cx("map-wrap nt-map", zoom > 1 && "zoomed")}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="chart route-map"
        style={{ height: shownH ?? undefined }}
        role="group"
        aria-label={`Map of the NOTAMs for ${label} that give a position: ${items.length} item${items.length === 1 ? "" : "s"}.${rwys.length ? ` Runways ${rwys.map((r) => r.ids.join("/")).join(", ")}, with extended centrelines to ${CL_NM} NM.` : ""} Use the buttons to zoom; drag to move when zoomed in.`}
        onDoubleClick={() => zoomBy(1.8)}
        onPointerDown={(e) => {
          moved.current = false;
          if (zoom <= 1 || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, c: [cLat, cLon], moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const r = e.currentTarget.getBoundingClientRect();
          const f = W / r.width;
          const dx = (e.clientX - d.x) * f;
          const dy = (e.clientY - d.y) * f;
          if (!d.moved && Math.hypot(dx, dy) > 3) {
            // a drag, not a click: hold the pointer from here (capturing at once would take clicks from the shapes)
            d.moved = moved.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          if (!d.moved) return;
          setCentre([d.c[0] + dy / s, d.c[1] - dx / (k * s)]);
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        // a click (not the end of a drag) on the empty map lets the picked NOTAM go
        onClick={() => !moved.current && onPick(null)}
        onPointerLeave={() => onActive(null)}
      >
        <defs>
          {(["crit", "warn", "info", "on"] as const).map((t) => (
            <marker key={t} id={`nt-arrow-${t}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path className={`nt-head ${t}`} d="M0 0 L10 5 L0 10 z" />
            </marker>
          ))}
        </defs>
        <rect className={geo ? "map-sea" : "nt-sheet"} x={0} y={0} width={W} height={H} />
        {land.map(({ c, d }) => (
          <path key={c.name} className="map-land" d={d} />
        ))}
        {ticks(view.lat0, view.lat1, 6).map((v) => (
          <g key={`la${v}`}>
            <line className="map-grid" x1={0} x2={W} y1={py(v)} y2={py(v)} />
            <text className="map-grid-label" x={4} y={py(v) - 3}>
              {dm(v, "N", "S", 2)}
            </text>
          </g>
        ))}
        {ticks(view.lon0, view.lon1, Math.max(3, Math.floor(W / 130))).map((v) => (
          <g key={`lo${v}`}>
            <line className="map-grid" y1={0} y2={H} x1={px(v)} x2={px(v)} />
            <text className="map-grid-label" x={px(v) + 3} y={H - 4}>
              {dm(v, "E", "W", 3)}
            </text>
          </g>
        ))}
        {borders && <path d={borders} fill="none" stroke="var(--map-border)" strokeWidth={1} strokeDasharray="5 3" />}
        {coast && <path d={coast} fill="none" stroke="var(--map-coast)" strokeWidth={1} />}
        {rwys.map(sketch)}

        {items.map((it) => drawItem(it, false))}
        {active &&
          items.some((it) => it.key === active) &&
          drawItem(
            items.find((it) => it.key === active)!,
            true,
          )}

        {airport && fieldPx >= 24 ? (
          <g className="nt-apt">
            <text x={xy(airport.at)[0]} y={fieldTop - 18} textAnchor="middle">
              {airport.icao}
            </text>
          </g>
        ) : airport ? (
          <g className="nt-apt">
            <circle cx={xy(airport.at)[0]} cy={xy(airport.at)[1]} r={6} />
            <text x={xy(airport.at)[0] + 9} y={xy(airport.at)[1] + 4}>
              {airport.icao}
            </text>
          </g>
        ) : null}

        {ordered.map((it) => {
          const [x, y] = labelAt(it.shapes[0]);
          const on = it.key === active;
          const w = it.id.length * 7.2 + 6;
          const ly = y + 18;
          if (!on && (x < 0 || x > W || y < 0 || y > H || placed.some(([a, b, c]) => Math.abs(a - x) < (c + w) / 2 + 2 && Math.abs(b - ly) < 13))) return null;
          placed.push([x, ly, w]);
          return (
            <text key={it.key} className={cx("nt-label", on && "on")} x={x} y={ly} textAnchor="middle">
              {it.id}
            </text>
          );
        })}

        <g transform={`translate(${W - 20 - scaleNm * nmPx} ${H - 26})`}>
          <rect className="map-scale-bg" x={-6} y={-16} width={scaleNm * nmPx + 12} height={24} rx={2} />
          <path className="map-scale-bar" d={`M0 -4 V2 H${(scaleNm * nmPx).toFixed(1)} V-4`} />
          <text className="map-scale-label" x={(scaleNm * nmPx) / 2} y={-5} textAnchor="middle">
            {scaleNm} NM
          </text>
        </g>
      </svg>
      <div className="map-zoom" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= MAX_ZOOM} onClick={() => zoomBy(1.8)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 1} onClick={() => zoomBy(1 / 1.8)}>
          −
        </button>
        <button type="button" aria-label="Fit all" title="Fit all" disabled={zoom === 1} onClick={() => zoomBy(0)}>
          ⤢
        </button>
      </div>
      {detail && (
        <div className="nt-detail" aria-live="polite">
          {detail}
        </div>
      )}
      {(far.length > 0 || all) && (
        <p className="nt-far small">
          {far.length > 0 ? (
            <>
              Not in view, far from the rest:{" "}
              {far.map(({ it, nm }, i) => (
                <span key={it.key}>
                  {i ? ", " : ""}
                  <button type="button" className="linkish" onClick={() => onPick(it.key)}>
                    {it.id}
                  </button>{" "}
                  ({nm.toLocaleString("en-GB")} NM)
                </span>
              ))}
              .{" "}
            </>
          ) : null}
          <button type="button" className="linkish" onClick={() => setAll(!all)}>
            {all ? "Frame the main group" : "Show all"}
          </button>
        </p>
      )}
      <span className="map-hint">{zoom > 1 ? "Drag to move · double-click to zoom" : "Double-click to zoom · click a shape for its NOTAM"}</span>
    </div>
  );
}
