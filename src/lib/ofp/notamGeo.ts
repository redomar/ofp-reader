/**
 * Shapes a NOTAM's text describes, for drawing on a map:
 * - point: a position on its own (a crane, an obstacle, a navaid)
 * - circle: "WI 0.3NM RADIUS OF 513105N 0003221W", "510620N 0052018E RADIUS 03NM"
 * - polygon: "AREA BOUNDED BY: p1 - p2 - p3 - p1"
 * - line: "BTN PSN p1 - p2", "STRAIGHT LINE BTN p1 AND p2", with a width for "2NM EITHER SIDE"
 * - arrow: a position given as a bearing and distance from a reference ("118 DEG MAG 1916M FM
 *   BIRMINGHAM ARP", "34DEG/1.23NM FM THR06", "(9.9NM N HAMM DVOR/DME HMM)"); the arrow runs
 *   from the reference, worked back from the position, to the position.
 * Bearings are drawn as true (magnetic variation is a few degrees here, under a pixel or two at
 * these distances).
 */

export type LatLon = [number, number];

export type NotamShape =
  | { kind: "point"; at: LatLon }
  | { kind: "circle"; at: LatLon; r: number }
  | { kind: "polygon"; pts: LatLon[] }
  | { kind: "line"; pts: LatLon[]; width: number | null }
  | { kind: "arrow"; from: LatLon; to: LatLon; ref: string; nm: number; brg: number };

const COORD = /(?<![\d.])(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?([NS])\s?(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?([EW])(?![A-Z0-9])/g;

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

function toNm(v: string, unit: string): number {
  const n = Number(v);
  return unit === "NM" ? n : unit === "KM" ? n / 1.852 : n / 1852;
}

/** The point `nm` nautical miles from `p` on true bearing `brg`. */
export function offset([lat, lon]: LatLon, brg: number, nm: number): LatLon {
  const R = Math.PI / 180;
  const d = nm / 3440.065;
  const a = brg * R;
  const la1 = lat * R;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(a));
  const lo2 = lon * R + Math.atan2(Math.sin(a) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [la2 / R, lo2 / R];
}

/** Points along an arc round `c` from `a` to `b` (clockwise = increasing bearing). */
function arcPoints(a: LatLon, b: LatLon, c: LatLon, clockwise: boolean): LatLon[] {
  const k = Math.cos((c[0] * Math.PI) / 180);
  const polar = (p: LatLon) => {
    const dx = (p[1] - c[1]) * k;
    const dy = p[0] - c[0];
    return { brg: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360, nm: Math.hypot(dx, dy) * 60 };
  };
  const pa = polar(a);
  const pb = polar(b);
  let sweep = (pb.brg - pa.brg + 360) % 360;
  if (!clockwise) sweep -= 360;
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / 6));
  const out: LatLon[] = [];
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    out.push(i === n ? b : offset(c, (pa.brg + sweep * f + 360) % 360, pa.nm + (pb.nm - pa.nm) * f));
  }
  return out;
}

const near = (a: LatLon, b: LatLon) => Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3;

export function notamShapes(text: string): NotamShape[] {
  const t = text.replace(/\s+/g, " ").toUpperCase();
  const cs: { at: LatLon; s: number; e: number }[] = [];
  for (const m of t.matchAll(COORD)) {
    const lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3] ?? 0) / 3600;
    const lon = Number(m[5]) + Number(m[6]) / 60 + Number(m[7] ?? 0) / 3600;
    if (lat > 90 || lon > 180 || Number(m[2]) >= 60 || Number(m[6]) >= 60) continue;
    cs.push({ at: [m[4] === "S" ? -lat : lat, m[8] === "W" ? -lon : lon], s: m.index, e: m.index + m[0].length });
  }
  if (!cs.length) return [];
  const out: NotamShape[] = [];
  const used = new Set<number>();
  const gap = (i: number) => t.slice(cs[i].e, cs[i + 1]?.s ?? cs[i].e);
  const before = (i: number) => t.slice(Math.max(i ? cs[i - 1].e : 0, cs[i].s - 60), cs[i].s);
  const after = (i: number) => t.slice(cs[i].e, Math.min(cs[i + 1]?.s ?? t.length, cs[i].e + 90));

  // Chains of positions joined by dashes (or "THEN … ARC OF A CIRCLE … CENTRED c TO"): areas and lines.
  const ARC = /^\s*(?:THEN\s+)?(ANTI-?\s?CLOCKWISE|CLOCKWISE) ARC OF A CIRCLE (?:OF )?RADIUS (?:OF )?(\d+(?:\.\d+)?)\s?(NM|KM|M) CENTRED (?:ON |AT )?$/;
  for (let i = 0; i < cs.length; i++) {
    let j = i;
    const pts: LatLon[] = [cs[i].at];
    for (;;) {
      if (j + 1 < cs.length && /^\s*-\s*$/.test(gap(j))) {
        pts.push(cs[++j].at);
        continue;
      }
      const arc = j + 2 < cs.length ? gap(j).match(ARC) : null;
      if (arc && /^\s*TO\s*$/.test(gap(j + 1))) {
        used.add(j + 1);
        pts.push(...arcPoints(cs[j].at, cs[j + 2].at, cs[j + 1].at, !/ANTI/.test(arc[1])));
        j += 2;
        continue;
      }
      break;
    }
    const and = j === i && i + 1 < cs.length && /^\s*AND\s*$/.test(gap(i)) && /\b(BTN|BETWEEN|LINE)\b/.test(before(i));
    if (and) pts.push(cs[++j].at);
    if (j === i) continue;
    const lead = t.slice(Math.max(0, cs[i].s - 120), cs[i].s);
    const side = lead.match(/(\d+(?:\.\d+)?)\s?(NM|KM|M) EITHER SIDE/);
    if (pts.length >= 3 && (near(pts[0], pts.at(-1)!) || /BOUNDED|AREA|POLYGON|ZONE|WI FLW/.test(lead))) out.push({ kind: "polygon", pts });
    else out.push({ kind: "line", pts, width: side ? toNm(side[1], side[2]) : null });
    for (let k = i; k <= j; k++) used.add(k);
    i = j;
  }

  for (let i = 0; i < cs.length; i++) {
    if (used.has(i)) continue;
    const at = cs[i].at;
    const b = before(i);
    const a = after(i);
    // Circles: radius written before or after the centre.
    const rb =
      b.match(/(\d+(?:\.\d+)?)\s?(NM|KM|M) RADIUS (?:OF |CENTRED ON |CENTERED ON |AROUND )?(?:PSN )?$/) ??
      b.match(/RADIUS (?:OF )?(\d+(?:\.\d+)?)\s?(NM|KM|M) (?:OF |CENTRED ON |CENTERED ON |AROUND )?(?:PSN )?$/) ??
      b.match(/\bWI (\d+(?:\.\d+)?)\s?(NM|KM|M) (?:OF )?(?:PSN )?$/);
    const ra = a.match(/^\s*(?:\([^)]*\)\s*)?,?\s*(?:WITH )?RADIUS (?:OF )?(\d+(?:\.\d+)?)\s?(NM|KM|M)\b/);
    const r = rb ?? ra;
    out.push(r ? { kind: "circle", at, r: toNm(r[1], r[2]) } : { kind: "point", at });

    // Arrows: the position as a bearing and distance from a reference.
    let brg: number | null = null;
    let nm: number | null = null;
    let ref: string | null = null;
    const ab = a.match(
      /(\d{1,3}(?:\.\d+)?)\s?DEG(?:\.)?(?: ?(?:MAG|TRUE|T))?\s*[/,]?\s*(\d+(?:\.\d+)?)\s?(NM|KM|M) FM ([A-Z0-9][A-Z0-9 /-]*?)(?=[).,;]|$| MAX| ALT| ELEV| HGT)/,
    );
    const ad = a.match(
      /(\d+(?:\.\d+)?)\s?(NM|KM|M)\s*,?\s*(\d{1,3}(?:\.\d+)?)\s?DEG(?: ?(?:MAG|TRUE|T))?\s+FM ([A-Z0-9][A-Z0-9 /-]*?)(?=[).,;]|$| MAX| ALT| ELEV| HGT)/,
    );
    const ac = a.match(/^[^()]{0,40}?\((\d+(?:\.\d+)?)\s?(NM|KM) (N|NNE|NE|ENE|E|ESE|SE|SSE|S|SSW|SW|WSW|W|WNW|NW|NNW) (?:OF )?([A-Z][A-Z0-9 /-]*?)\)/);
    if (ab) [brg, nm, ref] = [Number(ab[1]), toNm(ab[2], ab[3]), ab[4]];
    else if (ad) [brg, nm, ref] = [Number(ad[3]), toNm(ad[1], ad[2]), ad[4]];
    else if (ac) [brg, nm, ref] = [COMPASS.indexOf(ac[3]) * 22.5, toNm(ac[1], ac[2]), ac[4]];
    if (brg != null && nm != null && ref && nm > 0 && brg <= 360) {
      out.push({ kind: "arrow", from: offset(at, (brg + 180) % 360, nm), to: at, ref: ref.trim(), nm, brg });
    }
  }
  return out;
}

/** Every position a shape covers (circle edges included), for framing a map. */
export function shapeExtent(s: NotamShape): LatLon[] {
  switch (s.kind) {
    case "point":
      return [s.at];
    case "circle":
      return [0, 90, 180, 270].map((b) => offset(s.at, b, s.r));
    case "polygon":
      return s.pts;
    case "line":
      return s.width ? s.pts.flatMap((p) => [0, 90, 180, 270].map((b) => offset(p, b, s.width!))) : s.pts;
    case "arrow":
      return [s.from, s.to];
  }
}
