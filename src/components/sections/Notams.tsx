"use client";

import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { useOfp } from "../context";
import { Badge, Section, Tip, V, cx } from "../ui";
import { NOTAM_PREFIX } from "@/lib/ofp/glossary";
import { pageOf } from "@/lib/ofp/format";
import type { Notam, NotamBulletin } from "@/lib/ofp/types";
import { notamShapes, type LatLon, type NotamShape } from "@/lib/ofp/notamGeo";
import { NotamMap, type MapItem } from "../NotamMap";

const CRIT = /\b(CLSD|CLOSED|U\/S|NOT AVBL|SUSPENDED|UNSERVICEABLE|JAMMING|SPOOFING|PROHIBITED)\b/;
const WARN = /\b(CRANE|OBST|OBSTACLE|WIP|GNSS|LTD|RESTRICTED|DRONE|UAS)\b/;
const KW =
  /(\bCLSD\b|\bCLOSED\b|\bU\/S\b|\bNOT AVBL\b|\bSUSPENDED\b|\bJAMMING\b|\bSPOOFING\b|\bPROHIBITED\b|\bRWY\s*\d{2}[LRC]?(?:\/\d{2}[LRC]?)?|\bILS\b|\bCRANE\b|\bOBST\b|\bGNSS\b)/g;

function highlight(text: string, q: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const qre = q ? new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi") : null;
  const segs = text.split(KW);
  segs.forEach((s, i) => {
    const isKw = i % 2 === 1;
    const inner: ReactNode[] = qre ? s.split(qre).map((x, j) => (j % 2 ? <mark key={j}>{x}</mark> : x)) : [s];
    if (isKw) {
      const key = Object.keys(NOTAM_PREFIX).find((k) => s.startsWith(k));
      parts.push(
        <mark key={i} className={CRIT.test(s) ? "kw-red" : undefined} title={key ? NOTAM_PREFIX[key] : undefined}>
          {inner}
        </mark>,
      );
    } else parts.push(<span key={i}>{inner}</span>);
  });
  return parts;
}

function runwaysIn(text: string): string[] {
  const out: string[] = [];
  const list = /\bRWYS?\s*(\d{2}[LRC]?(?:\/\d{2}[LRC]?)*(?:\s*(?:,|AND)\s*\d{2}[LRC]?(?:\/\d{2}[LRC]?)*)*)/g;
  for (const m of text.matchAll(list)) out.push(...m[1].split(/\s*(?:\/|,|AND)\s*/).filter(Boolean));
  return out;
}

function severity(n: Notam) {
  const t = n.lines.join(" ");
  if (CRIT.test(t)) return "crit";
  if (WARN.test(t)) return "warn";
  return "";
}

export function NotamSection({ no, id, title, which }: { no: number; id: string; title: string; which: "notams" | "companyNotams" }) {
  const { ofp } = useOfp();
  const b: NotamBulletin | undefined = ofp?.[which];
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const [cat, setCat] = useState<string | null>(null);
  const [onlyCrit, setOnlyCrit] = useState(false);
  const [onlyRwy, setOnlyRwy] = useState(false);
  // One map open at a time ("section|location"), and the NOTAM lit on it / in the list.
  const [mapAt, setMapAt] = useState<string | null>(null);
  // `lit` follows the pointer; `sel` is the NOTAM picked (on the map or by its card) and stays
  // lit, with the others dimmed, until another is picked or it's closed.
  const [lit, setLit] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const shownKey = lit ?? sel;

  // Shapes each NOTAM's text gives, worked out once per plan.
  const shapes = useMemo(() => {
    const m = new Map<Notam, NotamShape[]>();
    for (const g of b?.groups ?? []) for (const n of g.notams) m.set(n, notamShapes(n.lines.join(" ")));
    return m;
  }, [b]);

  // Airport positions the plan gives: departure and destination are the flight log's first and last points.
  const aptAt = useMemo(() => {
    const m = new Map<string, LatLon>();
    const log = ofp?.log ?? [];
    for (const [icao, p] of [
      [ofp?.header.dep, log[0]],
      [ofp?.header.arr, log.at(-1)],
    ] as const) {
      if (icao && p?.latDeg != null && p.lonDeg != null) m.set(icao, [p.latDeg, p.lonDeg]);
    }
    return m;
  }, [ofp]);

  const planned = useMemo(() => {
    const m = new Map<string, string>();
    if (ofp?.tlr.takeoff.planned?.APT && ofp.tlr.takeoff.planned.PRWY) m.set(ofp.tlr.takeoff.planned.APT, ofp.tlr.takeoff.planned.PRWY);
    if (ofp?.tlr.landing.planned?.APT && ofp.tlr.landing.planned.PRWY) m.set(ofp.tlr.landing.planned.APT, ofp.tlr.landing.planned.PRWY);
    return m;
  }, [ofp]);

  const cats = useMemo(() => [...new Set((b?.groups ?? []).map((g) => g.category).filter(Boolean) as string[])], [b]);
  const total = b?.groups.reduce((s, g) => s + g.notams.length, 0) ?? 0;

  const sections = useMemo(() => {
    const out: {
      name: string;
      locs: {
        loc: string | null;
        name: string | null;
        groups: { cat: string | null; notams: (Notam & { sev: string; hitsRwy: boolean; shapes: NotamShape[] })[]; notes: string[] }[];
      }[];
    }[] = [];
    for (const g of b?.groups ?? []) {
      let s = out.find((x) => x.name === g.section);
      if (!s) out.push((s = { name: g.section, locs: [] }));
      let l = s.locs.find((x) => x.loc === g.location);
      if (!l) s.locs.push((l = { loc: g.location, name: g.locationName, groups: [] }));
      const prwy = g.location ? planned.get(g.location.slice(0, 4)) : undefined;
      const notams = g.notams
        .map((n) => {
          const text = n.lines.join(" ");
          return { ...n, sev: severity(n), hitsRwy: !!prwy && runwaysIn(text).includes(prwy), shapes: shapes.get(n) ?? [] };
        })
        .filter((n) => (!cat || g.category === cat) && (!onlyCrit || n.sev === "crit") && (!onlyRwy || n.hitsRwy))
        .filter((n) => !dq || `${n.id} ${n.valid ?? ""} ${n.lines.join(" ")}`.toLowerCase().includes(dq.toLowerCase()));
      if (notams.length || (!cat && !onlyCrit && !onlyRwy && !dq && g.notes.length)) l.groups.push({ cat: g.category, notams, notes: g.notes });
    }
    return out;
  }, [b, cat, onlyCrit, onlyRwy, dq, planned, shapes]);

  const shown = sections.reduce((s, x) => s + x.locs.reduce((a, l) => a + l.groups.reduce((c, g) => c + g.notams.length, 0), 0), 0);
  const rwyHits = (b?.groups ?? []).reduce((s, g) => {
    const prwy = g.location ? planned.get(g.location.slice(0, 4)) : undefined;
    return s + (prwy ? g.notams.filter((n) => runwaysIn(n.lines.join(" ")).includes(prwy)).length : 0);
  }, 0);

  return (
    <Section
      id={id}
      no={no}
      title={title}
      meta={
        <span>
          {ofp
            ? `${total} items · PDF p.${pageOf(ofp.pages, which === "notams" ? /^\[ NOTAM \]|^NOTAM$/ : /^\[ Company NOTAM \]|^Crew Information$/) ?? "?"}`
            : "—"}
        </span>
      }
    >
      {b?.header.length ? (
        <div className="stack small mono" style={{ gap: 2, marginBottom: 12 }}>
          {b.header.map((h, i) => (
            <span key={i}>{h}</span>
          ))}
        </div>
      ) : !ofp ? (
        <div className="stack" style={{ gap: 4, marginBottom: 12 }}>
          <V v={null} w={50} />
          <V v={null} w={40} />
        </div>
      ) : null}

      {which === "notams" && (
        <div className="nt-filters" role="search">
          <label htmlFor={`${id}-q`} className="sr-only">
            Search NOTAMs
          </label>
          <input
            id={`${id}-q`}
            type="search"
            placeholder="Search NOTAMs (e.g. ILS, RWY 06R, crane)…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            disabled={!ofp}
          />
          <button type="button" className="toggle" aria-pressed={cat === null} onClick={() => setCat(null)}>
            All
          </button>
          {cats.map((c) => (
            <button key={c} type="button" className="toggle" aria-pressed={cat === c} onClick={() => setCat(cat === c ? null : c)}>
              {c}
            </button>
          ))}
          <button type="button" className="toggle" aria-pressed={onlyCrit} onClick={() => setOnlyCrit(!onlyCrit)} disabled={!ofp}>
            <Tip tip="Only items that close, suspend or disable something (CLSD, U/S, NOT AVBL…)" plain>
              Critical
            </Tip>
          </button>
          <button type="button" className="toggle" aria-pressed={onlyRwy} onClick={() => setOnlyRwy(!onlyRwy)} disabled={!ofp}>
            <Tip tip="Only items that mention your planned take-off or landing runway" plain>
              Planned RWY ({rwyHits})
            </Tip>
          </button>
          <span className="small muted" aria-live="polite">
            {ofp ? `${shown} of ${total} shown` : ""}
          </span>
        </div>
      )}

      {!ofp &&
        ["Departure airport", "Destination airport", "Alternate", "En-route"].map((s) => (
          <details className="nt-sec" key={s}>
            <summary>
              {s}
              <span className="count">
                <V v={null} w={3} />
              </span>
            </summary>
          </details>
        ))}

      {sections.map((s, si) => {
        const count = s.locs.reduce((a, l) => a + l.groups.reduce((c, g) => c + g.notams.length, 0), 0);
        const crit = s.locs.reduce((a, l) => a + l.groups.reduce((c, g) => c + g.notams.filter((n) => n.sev === "crit").length, 0), 0);
        return (
          <details className="nt-sec" key={s.name} open={si < 2 || !!dq || onlyCrit || onlyRwy || which === "companyNotams"}>
            <summary>
              {s.name}
              {crit > 0 && <Badge tone="red">{crit} critical</Badge>}
              <span className="count">{count}</span>
            </summary>
            <div className="nt-loc">
              {s.locs.map((l) => {
                const mapKey = `${s.name}|${l.loc ?? ""}`;
                const items: MapItem[] = l.groups.flatMap((g, gi) =>
                  g.notams
                    .map((n, k) => ({ key: `${n.id}-${gi}-${k}`, id: n.id, sev: n.sev, text: n.lines.join(" "), shapes: n.shapes }))
                    .filter((it) => it.shapes.length),
                );
                const open = mapAt === mapKey && items.length > 0;
                const icao = l.loc?.slice(0, 4) ?? "";
                // An airport's position: from the flight log, else from a NOTAM giving a bearing from its ARP.
                const arp = items.flatMap((it) => it.shapes).find((sh) => sh.kind === "arrow" && /\bARP$/.test(sh.ref));
                const at = aptAt.get(icao) ?? (arp?.kind === "arrow" && !/\bFIR\b/.test(l.name ?? "") ? arp.from : null);
                return (
                  <div key={l.loc ?? "x"}>
                    {l.loc && (
                      <h4>
                        {l.loc} <span>{l.name}</span>
                        {planned.get(l.loc.slice(0, 4)) && <Badge tone="blue">planned RWY {planned.get(l.loc.slice(0, 4))}</Badge>}
                        {items.length > 0 && (
                          <button
                            type="button"
                            className="toggle nt-map-btn"
                            aria-pressed={open}
                            aria-expanded={open}
                            onClick={() => {
                              setMapAt(open ? null : mapKey);
                              setLit(null);
                              setSel(null);
                            }}
                          >
                            <Tip tip={`${items.length} of these NOTAMs give a position. Show them on a map (one map at a time).`} plain>
                              {open ? "Hide map" : `Map · ${items.length}`}
                            </Tip>
                          </button>
                        )}
                      </h4>
                    )}
                    {open && (
                      <NotamMap
                        domId={`nt-map-${id}`}
                        items={items}
                        label={`${l.loc} ${l.name ?? ""}`.trim()}
                        icao={/^[A-Z]{4}$/.test(icao) && !/\bFIR\b|\bUIR\b/.test(l.name ?? "") ? icao : null}
                        airport={at ? { icao, at } : null}
                        planned={[
                          ...(ofp?.tlr.takeoff.planned?.APT === icao && ofp.tlr.takeoff.planned.PRWY ? [{ rwy: ofp.tlr.takeoff.planned.PRWY, dep: true }] : []),
                          ...(ofp?.tlr.landing.planned?.APT === icao && ofp.tlr.landing.planned.PRWY
                            ? [{ rwy: ofp.tlr.landing.planned.PRWY, dep: false }]
                            : []),
                        ]}
                        active={shownKey}
                        focus={sel}
                        onActive={setLit}
                        onPick={setSel}
                        detail={(() => {
                          const n = l.groups.flatMap((g, gi) => g.notams.map((n, k) => ({ n, key: `${n.id}-${gi}-${k}` }))).find((x) => x.key === sel);
                          if (!n) return null;
                          return (
                            <>
                              <div className="nt-id">
                                <span>{n.n.id}</span>
                                {n.n.valid && <span className="small muted">{n.n.valid}</span>}
                                {n.n.hitsRwy && <Badge tone="mag">Planned RWY</Badge>}
                                {n.n.sev === "crit" && <Badge tone="red">Critical</Badge>}
                                <span className="nt-detail-acts">
                                  <button
                                    type="button"
                                    className="linkish"
                                    onClick={() => document.getElementById(`nt-${id}-${n.key}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
                                  >
                                    Show in list
                                  </button>
                                  <button type="button" className="nt-detail-x" aria-label="Close these details" title="Close" onClick={() => setSel(null)}>
                                    ×
                                  </button>
                                </span>
                              </div>
                              <div className="nt-body">{highlight(n.n.lines.join("\n"), dq)}</div>
                            </>
                          );
                        })()}
                      />
                    )}
                    {l.groups.map((g, gi) => (
                      <div key={gi}>
                        {g.cat && <p className="nt-cat">{g.cat}</p>}
                        {g.notes.map((n, k) => (
                          <p key={k} className="small muted" style={{ margin: "2px 0" }}>
                            {n}
                          </p>
                        ))}
                        {g.notams.length > 0 && (
                          <div className="nt-list">
                            {g.notams.map((n, k) => {
                              const key = `${n.id}-${gi}-${k}`;
                              return (
                                <article
                                  key={n.id + k}
                                  id={`nt-${id}-${key}`}
                                  className={cx("nt", n.sev, open && shownKey === key && "on", n.shapes.length > 0 && "placed")}
                                  aria-label={`NOTAM ${n.id}`}
                                  aria-current={open && sel === key ? "true" : undefined}
                                  onPointerEnter={open && n.shapes.length ? () => setLit(key) : undefined}
                                  onPointerLeave={open && n.shapes.length ? () => setLit(null) : undefined}
                                  // Clicking a card that gives a position picks it on its map (opening that map);
                                  // a click that ends a text selection doesn't.
                                  onClick={
                                    n.shapes.length
                                      ? (e) => {
                                          if ((e.target as HTMLElement).closest("button,a") || window.getSelection()?.toString()) return;
                                          setMapAt(mapKey);
                                          setSel(sel === key && open ? null : key);
                                        }
                                      : undefined
                                  }
                                >
                                  <div className="nt-id">
                                    <span>{n.id}</span>
                                    {n.shapes.length > 0 && (
                                      <button
                                        type="button"
                                        className="nt-pin"
                                        aria-label={`Show NOTAM ${n.id} on the map`}
                                        title="Show on the map"
                                        onClick={() => {
                                          setMapAt(mapKey);
                                          setSel(key);
                                          // the map sits above this location's cards
                                          requestAnimationFrame(() =>
                                            document.getElementById(`nt-map-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
                                          );
                                        }}
                                      >
                                        <svg width="12" height="14" viewBox="0 0 12 14" aria-hidden="true">
                                          <path
                                            d="M6 13.5S1 8.6 1 5.2a5 5 0 0 1 10 0C11 8.6 6 13.5 6 13.5Z"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="1.4"
                                          />
                                          <circle cx="6" cy="5.2" r="1.8" fill="currentColor" />
                                        </svg>
                                      </button>
                                    )}
                                    {n.valid && <span className="small muted">{n.valid}</span>}
                                    {n.hitsRwy && <Badge tone="mag">Planned RWY</Badge>}
                                    {n.sev === "crit" && <Badge tone="red">Critical</Badge>}
                                  </div>
                                  <div className="nt-body">{highlight(n.lines.join("\n"), dq)}</div>
                                </article>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </details>
        );
      })}
      {ofp && shown === 0 && (dq || cat || onlyCrit || onlyRwy) && <p className="muted">No items match these filters.</p>}
      {b?.footer && <p className="note">{b.footer}</p>}
    </Section>
  );
}
