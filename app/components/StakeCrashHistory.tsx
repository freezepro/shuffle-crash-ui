"use client";

import { subscribeCrashHistory } from "../lib/crashHistoryFeed";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { apiUrl } from "../lib/apiBase";

type CrashRow = {
  gameNumber: number; // gameIndex
  timestamp: string;  // ISO
  multiplier: number; // number
};

const PAGE_SIZE_NORMAL = 50;
const COMPACT_COLS = 10;
const RECENT_HOT_WINDOW = 80;
const CLUSTER_MIN_HITS = 3;
const TRIPLE_SPAN_MAX_ROUNDS = 7;
const CONTINUE_10X_MAX_GAP = 4;
const FOLLOWUP_WINDOW = 200;
const PULSE_MS = 800;
const PULSE_COUNT = 3;
const FOLLOWUP_FILL: Keyframe[] = [
  { backgroundColor: "#399494", color: "#04191c", textShadow: "none" },
  { backgroundColor: "#86ffe4", color: "#04191c", textShadow: "none" },
  { backgroundColor: "#399494", color: "#04191c", textShadow: "none" },
];

function followupRing(gameNumber: number) {
  return <span data-crash-followup={gameNumber} aria-hidden="true" style={{
    position: "absolute", inset: 1, borderRadius: 4, pointerEvents: "none",
    border: "2px solid #d8ffff", boxShadow: "inset 0 0 0 1px #00ceec, 0 0 8px #00bfd8",
    opacity: 0.8,
  }} />;
}

function buildUrl(pageIndex: number, limit: number) {
  return `${apiUrl("/api/crash")}?page=${pageIndex}&limit=${limit}`;
}

function normalizeRow(g: any): CrashRow | null {
  const gameNumberRaw = g?.gameIndex ?? g?.gameNumber ?? g?.id ?? g?.game_id;
  const gameNumber = Number(gameNumberRaw);
  const multiplier = Number(g?.multiplier);
  const timestamp = String(g?.timestamp ?? "");

  if (!Number.isFinite(gameNumber)) return null;
  if (!Number.isFinite(multiplier)) return null;
  if (!timestamp) return null;

  return { gameNumber, multiplier, timestamp };
}

function formatDate(ts: string) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString();
}

function multiplierKey(x: number) {
  const scaled = x * 100;
  // Recover floating-point noise (1.15 * 100 < 115) without rounding extra decimals.
  return (Math.floor(scaled + Math.abs(scaled) * Number.EPSILON) / 100).toFixed(2);
}

function compactValue(multiplier: number) {
  const label = multiplierKey(multiplier) + "x";
  // Shrink only labels that do not fit their tile.
  return <span style={{ whiteSpace: "nowrap", fontSize: `min(1em, ${100 / (0.56 * label.length)}cqi)` }}>{label}</span>;
}

function getSimilarRange(anchor: number): { min: number; max: number } {
  const a = anchor;

  if (a < 1.5) return { min: a - 0.01, max: a + 0.01 };
  if (a < 2.0) return { min: a - 0.03, max: a + 0.03 };
  if (a < 3.0) return { min: a - 0.05, max: a + 0.05 };
  if (a < 4.0) return { min: a - 0.15, max: a + 0.15 };
  if (a < 5.0) return { min: a - 0.25, max: a + 0.25 };

  // ✅ 5.00–5.99
  if (a < 6.0) return { min: a - 0.25, max: Math.floor(a) + 0.99 }; // 5.99

  // ✅ 6.00–6.99  (ТВОЄ ПРАВИЛО)
  if (a < 7.0) return { min: a - 0.45, max: Math.floor(a) + 0.99 }; // 6.99

  // ✅ 7.00–7.99
  if (a < 8.0) return { min: a - 0.45, max: Math.floor(a) + 0.99 }; // 7.99

  // ✅ 8.00–8.99
  if (a < 9.0) return { min: a - 0.50, max: Math.floor(a) + 0.99 }; // 8.99

  // ✅ 9.00–9.99
  if (a < 10.0) return { min: a - 0.70, max: Math.floor(a) + 0.99 }; // 9.99

  // ✅ 10.00–11.99
  if (a < 12.0) return { min: a - 1.0, max: 11.99 };

  if (a <= 20.0) return { min: 9.0, max: 22.0 };
  if (a <= 30.0) return { min: 18.0, max: 30.0 };
  if (a <= 50.0) return { min: 20.0, max: 70.0 };
  if (a <= 100.0) return { min: 20.0, max: 150.0 };

  return { min: 50.0, max: Number.POSITIVE_INFINITY };
}

function within2dp(x: number, min: number, max: number) {
  // порівнюємо “як на екрані” (2 знаки) через floor
  const toCents = (v: number) => Math.floor(v * 100 + 1e-9);
  const v = toCents(x);
  const mn = toCents(min);
  const mx = toCents(max);
  return v >= mn && v <= mx;
}

function buildRecentClusterMaps(entries: CrashRow[]) {
  const hotHitSet = new Set<number>();
  const betweenSet = new Set<number>();
  if (!Array.isArray(entries) || entries.length === 0) return { hotHitSet, betweenSet };

  const limit = Math.min(RECENT_HOT_WINDOW, entries.length);
  const hits9: number[] = [];
  const hits10: number[] = [];
  for (let i = 0; i < limit; i++) {
    const m = entries[i]?.multiplier;
    if (!Number.isFinite(m)) continue;
    if (m >= 9) hits9.push(i);
    if (m >= 10) hits10.push(i);
  }
  if (hits9.length < CLUSTER_MIN_HITS) return { hotHitSet, betweenSet };

  for (let k = 0; k <= hits9.length - CLUSTER_MIN_HITS; k++) {
    let start = hits9[k];
    let end = hits9[k + CLUSTER_MIN_HITS - 1];
    if (end - start > TRIPLE_SPAN_MAX_ROUNDS) continue;
    const seedHits = hits9.slice(k, k + CLUSTER_MIN_HITS);
    let pairwiseGapOk = true;
    for (let t = 1; t < seedHits.length; t++) {
      const misses = seedHits[t] - seedHits[t - 1] - 1;
      if (misses > CONTINUE_10X_MAX_GAP) {
        pairwiseGapOk = false;
        break;
      }
    }
    if (!pairwiseGapOk) continue;

    // If seed contains a long >4-miss break between 10x hits,
    // move block start to the newer dense 10x chain.
    const tenInSeed = hits10.filter((h) => h >= start && h <= end);
    if (tenInSeed.length >= 2) {
      let adjustedStart = start;
      for (let t = 1; t < tenInSeed.length; t++) {
        const misses = tenInSeed[t] - tenInSeed[t - 1] - 1;
        if (misses > CONTINUE_10X_MAX_GAP) adjustedStart = tenInSeed[t];
      }
      start = adjustedStart;
    }

    const tenForExtend = hits10.filter((h) => h >= start && h <= end);
    if (tenForExtend.length > 0) {
      let anchor10 = tenForExtend[tenForExtend.length - 1];
      for (const h of hits10) {
        if (h <= anchor10) continue;
        const misses = h - anchor10 - 1;
        if (misses <= CONTINUE_10X_MAX_GAP) {
          end = h;
          anchor10 = h;
        } else {
          break;
        }
      }
    }

    for (let i = start; i <= end; i++) betweenSet.add(i);
    for (const h of hits9) {
      if (h >= start && h <= end) hotHitSet.add(h);
    }
  }

  return { hotHitSet, betweenSet };
}

function buildShort910GapMaps(entries: CrashRow[]) {
  const betweenSet = new Set<number>();
  const startSet = new Set<number>();
  const endSet = new Set<number>();
  const zeroSet = new Set<number>();
  const labelMap = new Map<number, number>();
  if (!Array.isArray(entries) || entries.length === 0) return { betweenSet, startSet, endSet, zeroSet, labelMap };

  const hits: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const m = entries[i]?.multiplier;
    if (Number.isFinite(m) && m >= 9) hits.push(i);
  }
  if (hits.length < 2) return { betweenSet, startSet, endSet, zeroSet, labelMap };

  for (let i = 0; i < hits.length - 1; i++) {
    const newer = hits[i];
    const older = hits[i + 1];
    const misses = older - newer - 1;
    if (misses < 0 || misses > 4) continue;

    if (misses === 0) {
      zeroSet.add(older);
      labelMap.set(older, 0);
      continue;
    }

    const start = newer + 1;
    const end = older - 1;
    startSet.add(start);
    endSet.add(end);
    for (let j = start; j <= end; j++) betweenSet.add(j);
    const labelIdx = Math.floor((start + end) / 2);
    labelMap.set(labelIdx, misses);
  }

  return { betweenSet, startSet, endSet, zeroSet, labelMap };
}



function isSameMultiplier(a: number, b: number) {
  return multiplierKey(a) === multiplierKey(b);
}

export default function StakeCrashHistory() {
  const [rows, setRows] = useState<CrashRow[]>([]);
  const [pageIndex, setPageIndex] = useState(0); // 0 = latest
  const [isLoading, setIsLoading] = useState(false);
  const [compact, setCompact] = useState(true);
  const [compactRows, setCompactRows] = useState(20);

  const pageSize = compact ? COMPACT_COLS * compactRows : PAGE_SIZE_NORMAL;
  const isLatestPage = pageIndex === 0;

  const latestMultiplierRef = useRef<number | null>(null);
  const [latestMultiplier, setLatestMultiplier] = useState<number | null>(null);
  const loadedOffset = useRef(0);


  const fetchPage = useCallback(async (page: number, limit: number, signal?: AbortSignal) => {
    const url = buildUrl(page, limit);
    const res = await fetch(url, { signal, cache: "no-store" });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const json = await res.json();

    if (!Array.isArray(json?.data)) {
      throw new Error(`Bad shape: ${JSON.stringify(json).slice(0, 200)}`);
    }

    // UI wants newest on top (as backend usually returns newest -> oldest)
    return (json.data as any[])
      .map(normalizeRow)
      .filter(Boolean) as CrashRow[];
  }, []);

  // Listen before the first fetch, and reconcile missed rounds on reconnect/resume.
  useEffect(() => {
    if (pageIndex === 0) {
      return subscribeCrashHistory({
        limit: pageSize,
        load: signal => fetchPage(0, pageSize, signal),
        parse: normalizeRow,
        onRows: (data, liveEvent) => {
          const updateGrid = () => {
            loadedOffset.current = 0;
            setRows(data);
            if (data.length) {
              latestMultiplierRef.current = data[0].multiplier;
              setLatestMultiplier(data[0].multiplier);
            }
          };
          // Commit live numbers before any deferred predictor/chart work begins.
          if (liveEvent) flushSync(updateGrid);
          else updateGrid();
        },
        onLoading: setIsLoading,
        onError: error => console.error("Crash history refresh failed", error),
      });
    }
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        setIsLoading(true);

        const data = await fetchPage(pageIndex, pageSize, controller.signal);
        if (cancelled) return;

        loadedOffset.current = pageIndex * pageSize;
        setRows(data);
      } catch (e) {
        if (!cancelled) console.error("❌ fetch history error", e);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [pageIndex, pageSize, fetchPage]);

  const first = rows[rows.length - 1]?.gameNumber ?? "-"; // oldest on page
  const last = rows[0]?.gameNumber ?? "-";               // newest on page

  const gridCols = useMemo(
    () => `repeat(${COMPACT_COLS}, minmax(0, 1fr))`,
    []
  );

  const columns = useMemo(() => {
    if (!compact) return [];

    const cols: CrashRow[][] = Array.from(
      { length: COMPACT_COLS },
      () => []
    );

    rows.forEach((row, idx) => {
      const colIdx = Math.floor(idx / compactRows);
      if (colIdx < COMPACT_COLS) {
        cols[colIdx].push(row);
      }
    });

    return cols;
  }, [rows, compact, compactRows]);

  const bottomRow = useMemo(() => {
    if (!compact) return [];
    return columns.map((c) => c[compactRows - 1]);
  }, [columns, compact, compactRows]);

  const ghostRowRight = useMemo(() => {
    return bottomRow.slice(0, 9);
  }, [bottomRow]);
  const clusterMaps = useMemo(() => buildRecentClusterMaps(rows), [rows]);
  const shortGapMaps = useMemo(() => buildShort910GapMaps(rows), [rows]);


  const latestKey = useMemo(() => {
    if (!rows.length) return null;
    return multiplierKey(rows[0].multiplier); // newest on page
  }, [rows]);

  const pageCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const k = multiplierKey(r.multiplier);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [rows]);

  const shouldHighlight = useCallback(
    (r: CrashRow) => {
      if (!latestKey) return false;

      const k = multiplierKey(r.multiplier);

      // ✅ Підсвічувати тільки якщо є повтори (щоб не світити лише останній)
      return k === latestKey && (pageCounts.get(latestKey) ?? 0) > 1;

      // Якщо хочеш підсвічувати ВСІ, навіть коли повторів нема (лише останній) —
      // заміни рядок вище на: return k === latestKey;
    },
    [latestKey, pageCounts]
  );

  const shouldHighlightSimilar = useCallback(
    (r: CrashRow) => {
      const anchor = latestMultiplierRef.current ?? latestMultiplier;
      if (anchor == null) return false;

      const { min, max } = getSimilarRange(anchor);
      return within2dp(r.multiplier, min, max);
    },
    [latestMultiplier]
  );

  const highlights = useMemo(() => rows.map((r, i) => {
    if (shouldHighlight(r)) return "green";
    if (!clusterMaps.betweenSet.has(i) && !clusterMaps.hotHitSet.has(i) && shouldHighlightSimilar(r)) return "yellow";
    return null;
  }), [rows, clusterMaps, shouldHighlight, shouldHighlightSimilar]);

  const followups = useMemo(() => {
    const hits = new Set<number>();
    const offset = pageIndex * pageSize;
    if (offset !== loadedOffset.current) return hits;
    const end = Math.min(rows.length, FOLLOWUP_WINDOW - offset);
    for (let older = 1; older < end; older++) {
      const newer = rows[older - 1];
      if (highlights[older] && newer.multiplier >= 10 && newer.gameNumber === rows[older].gameNumber + 1) {
        hits.add(newer.gameNumber);
      }
    }
    return hits;
  }, [rows, highlights, pageIndex, pageSize]);

  const historyRef = useRef<HTMLDivElement>(null);
  const pulses = useRef(new Map<string, { node: HTMLElement; start: number; fill?: Animation }>());
  useEffect(() => {
    if (!historyRef.current) return;
    const next: typeof pulses.current = new Map();
    const now = performance.now();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const node of Array.from(historyRef.current.querySelectorAll<HTMLElement>("[data-crash-followup]"))) {
      const id = node.dataset.crashFollowup!;
      const prior = pulses.current.get(id);
      const start = prior?.start ?? now;
      let fill = prior?.node === node ? prior.fill : undefined;
      // Reparenting at a column boundary must not restart a round's pulse.
      if (!reduced && node.animate && prior?.node !== node && now - start < PULSE_MS * PULSE_COUNT) {
        const timing = {
          duration: PULSE_MS, iterations: PULSE_COUNT, easing: "ease-in-out",
        };
        const pulse = node.animate([{ opacity: 0.24 }, { opacity: 1 }, { opacity: 0.24 }], timing);
        pulse.currentTime = now - start;
        fill = node.parentElement?.animate(FOLLOWUP_FILL, timing);
        if (fill) fill.currentTime = now - start;
      }
      next.set(id, { node, start, fill });
    }
    // The tile can stay mounted after its qualifying marker disappears.
    for (const [id, prior] of Array.from(pulses.current)) {
      if (next.get(id)?.node !== prior.node) prior.fill?.cancel();
    }
    pulses.current = next;
  }, [followups, compact]);

  return (
    <div
      ref={historyRef}
      style={{
        background: "#020617",
        borderRadius: 14,
        border: "1px solid #1f2937",
        padding: 15,
        marginTop: 10,
        color: "#e5e7eb",
        fontFamily: "system-ui",


      }}
    >

      {/* HEADER */}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
      </div>

      {/* CONTENT */}
      <div style={{ marginTop: 10 }}>
        {!compact ? (
          // TABLE MODE
          <div style={{ borderTop: "1px solid #1f2937" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "70px 1fr 140px",
                padding: "10px 8px",
                color: "#cbd5e1",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <div>#</div>
              <div style={{ textAlign: "center" }}>Time</div>
              <div style={{ textAlign: "right" }}>Multiplier</div>
            </div>

            {rows.map((r, i) => {
              const highlightGreen = highlights[i] === "green";
              const inClusterBetween = !highlightGreen && clusterMaps.betweenSet.has(i);
              const isClusterHit = !highlightGreen && clusterMaps.hotHitSet.has(i);
              const highlightYellow = highlights[i] === "yellow";

              return (
                <div
                  key={r.gameNumber}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "70px 1fr 140px",
                    padding: "10px 8px",
                    borderTop: "1px solid #0f172a",
                    alignItems: "center",
                    fontSize: 13,

                    // ✅ highlight row
                    background: highlightGreen
                      ? "rgba(34, 197, 94, 0.10)"
                      : highlightYellow
                        ? "rgba(234, 179, 8, 0.12)"
                        : isClusterHit
                          ? "rgba(56, 189, 248, 0.24)"
                          : inClusterBetween
                            ? "rgba(148, 163, 184, 0.24)"
                        : "transparent",

                    outline: highlightGreen
                      ? "1px solid rgba(34, 197, 94, 0.35)"
                      : highlightYellow
                        ? "1px solid rgba(234, 179, 8, 0.45)"
                        : "none",

                    borderRadius: (highlightGreen || highlightYellow) ? 8 : 0,

                  }}
                >
                  <div style={{ color: "#cbd5e1" }}>{i + 1}</div>
                  <div style={{ textAlign: "center", color: "#e2e8f0" }}>{formatDate(r.timestamp)}</div>

                  <div
                    style={{
                      textAlign: "right",
                      position: "relative",
                      paddingRight: followups.has(r.gameNumber) ? 8 : undefined,
                      fontWeight: 700,
                      color: r.multiplier >= 2 ? "#22c55e" : "#e5e7eb",

                      // ✅ optional accent
                      textShadow: highlightGreen
                        ? "0 0 10px rgba(34,197,94,0.55)"
                        : highlightYellow
                          ? "0 0 10px rgba(234,179,8,0.45)"
                          : "none",
                    }}
                  >
                    {multiplierKey(r.multiplier)}x
                    {followups.has(r.gameNumber) && followupRing(r.gameNumber)}
                  </div>
                </div>
              );
            })}

          </div>
        ) : (
          <div style={{ position: "relative", overflow: "visible" }}>
            {ghostRowRight.length > 0 && (
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: -39,
                  opacity: 0.8,
                  display: "grid",
                  gridTemplateColumns: gridCols,
                  gap: 9,
                  filter: "blur(0.2px)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <button type="button" onClick={() => setCompactRows((r) => (r === 20 ? 10 : 20))}
                    style={rowsBtnStyle} title="Toggle compact rows (20/10)">
                    Rows:{compactRows}
                  </button>
                </div>
                {ghostRowRight.map((r, i) => (
                  (() => {
                    const age = (i + 1) * compactRows;
                    if (!r) return <div key={`ghost-empty-${i}`} data-testid="compact-preview" data-age={age} />;
                    const ghostIdx = age - 1;
                    const inClusterBetween = clusterMaps.betweenSet.has(ghostIdx);
                    const isClusterHit = clusterMaps.hotHitSet.has(ghostIdx);
                    return (
                  <div
                    key={`ghost-${r.gameNumber}`}
                    data-testid="compact-preview"
                    data-age={age}
                    data-pattern-hit={r.multiplier >= 9}
                    style={{
                      gridColumn: i + 2,
                      background: isClusterHit
                        ? "rgba(56, 189, 248, 0.18)"
                        : inClusterBetween
                          ? "rgba(148, 163, 184, 0.16)"
                          : "rgba(17, 24, 39, 0.35)",
                      border: "1px dashed rgba(148, 163, 184, 0.18)",
                      boxShadow: "none",
                      ...styles.compactCell,
                      height: 37,
                      fontWeight: 500,
                      borderRadius: 5,
                      color:
                        r.multiplier >= 2
                            ? "rgba(34,197,94,0.85)"
                            : "rgba(229,231,235,0.85)",
                      backdropFilter: "blur(6px)",
                    }}
                    title={`${age}R before the next round on this page: ${multiplierKey(r.multiplier)}x. ${formatDate(r.timestamp)}`}
                  >
                    {compactValue(r.multiplier)}
                  </div>
                    );
                  })()
                ))}
              </div>
            )}


            {/* MAIN GRID */}
            <div style={{
              display: "grid", gridTemplateColumns: gridCols, gridAutoFlow: "column",
              gridTemplateRows: `repeat(${compactRows}, 2.125rem)`, gap: "4px 9px",
            }}>
              {columns.map((col, i) => (
                <React.Fragment key={i}>
                  {Array.from({ length: compactRows }, (_, j) => {
                    const r = col[j];
                    if (!r) {
                      return (
                        <div key={`empty-${i}-${j}`} aria-hidden="true" style={{ visibility: "hidden" }} />
                      );
                    }
                    const globalIdx = compactRows > 0 ? (i * compactRows + j) : Number.POSITIVE_INFINITY;
                    const highlightGreen = highlights[globalIdx] === "green";
                    const inClusterBetween = !highlightGreen && clusterMaps.betweenSet.has(globalIdx);
                    const isClusterHit = !highlightGreen && clusterMaps.hotHitSet.has(globalIdx);
                    const highlightYellow = highlights[globalIdx] === "yellow";
                    const inShortGap = shortGapMaps.betweenSet.has(globalIdx);
                    const isZeroGapMarker = shortGapMaps.zeroSet.has(globalIdx);
                    const shortGapStart = shortGapMaps.startSet.has(globalIdx);
                    const shortGapEnd = shortGapMaps.endSet.has(globalIdx);
                    const shortGapLabel = shortGapMaps.labelMap.get(globalIdx);

                    return (
                      <div
                        key={r.gameNumber}
                        data-testid="crash-history-tile"
                        style={{
                          ...styles.compactCell,
                          background: highlightGreen
                            ? "rgba(34, 197, 94, 0.14)"
                            : highlightYellow
                              ? "rgba(234, 179, 8, 0.14)"
                              : isClusterHit
                                ? "rgba(56, 189, 248, 0.28)"
                                : inClusterBetween
                                  ? "rgba(148, 163, 184, 0.24)"
                              : "#111827",

                          border: highlightGreen
                            ? "1px solid rgba(34,197,94,0.55)"
                            : highlightYellow
                              ? "1px solid rgba(234,179,8,0.55)"
                              : "1px solid #1f2937",

                          boxShadow: highlightGreen
                            ? "0 0 0 2px rgba(34,197,94,0.10), 0 0 18px rgba(34,197,94,0.22)"
                            : highlightYellow
                              ? "0 0 0 2px rgba(234,179,8,0.10), 0 0 18px rgba(234,179,8,0.20)"
                              : "none",

                          fontWeight: 500,
                          color:
                            r.multiplier >= 2
                                ? "#22c55e"
                                : "#e5e7eb",
                          borderRadius: 5,
                          position: "relative",
                          ...(j === 0 ? styles.firstRowDivider : null),
                        }}
                        title={formatDate(r.timestamp)}
                      >
                        {followups.has(r.gameNumber) && followupRing(r.gameNumber)}
                        {(inShortGap || isZeroGapMarker) ? (
                          <div
                            style={{
                              ...styles.shortGapRail,
                              ...(isZeroGapMarker ? styles.shortGapRailZero : null),
                              ...(shortGapStart ? styles.shortGapRailStart : null),
                              ...(shortGapEnd ? styles.shortGapRailEnd : null),
                            }}
                          />
                        ) : null}
                        {(inShortGap || isZeroGapMarker) && Number.isFinite(shortGapLabel) ? (
                          <div style={isZeroGapMarker ? styles.shortGapLabelZero : styles.shortGapLabel}>
                            {shortGapLabel}
                          </div>
                        ) : null}
                        {compactValue(r.multiplier)}
                      </div>
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* PAGINATION */}
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 14, alignItems: "center" }}>
        <div style={{ fontSize: 12, color: "#94a3b8" }}>
          Page {pageIndex} {isLatestPage ? "(latest)" : ""}
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => !isLoading && setPageIndex((p) => p + 1)}
            disabled={isLoading}
            style={btnStyle(isLoading)}
          >
            ← Older
          </button>

          <button
            onClick={() => !isLoading && setPageIndex((p) => Math.max(0, p - 1))}
            disabled={isLoading || pageIndex === 0}
            style={btnStyle(isLoading || pageIndex === 0)}
          >
            Newer →
          </button>
        </div>
      </div>
    </div>
  );
}

function btnStyle(disabled?: boolean): React.CSSProperties {
  return {
    padding: "7px 12px",
    borderRadius: 8,
    border: "1px solid #374151",
    background: disabled ? "#0b1220" : "#111827",
    color: disabled ? "#475569" : "#e5e7eb",
    cursor: disabled ? "not-allowed" : "pointer",
    fontSize: 12,
  };
}

const rowsBtnStyle: React.CSSProperties = {
  background: "#2a2d35",
  border: "1px solid #3f4654",
  color: "#e5e7eb",
  borderRadius: 5,
  padding: "2px 6px",
  fontSize: 10,
  lineHeight: 1,
  fontWeight: 700,
  cursor: "pointer",
  width: "auto",
  whiteSpace: "nowrap",
};

const styles: Record<string, React.CSSProperties> = {
  compactCell: {
    display: "grid",
    placeItems: "center",
    containerType: "inline-size",
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: 0,
    padding: "0 2px",
    fontFamily: "Arial, sans-serif",
  },
  firstRowDivider: {
    borderTop: "1px solid rgba(148, 163, 184, 0.35)",
    boxShadow: "inset 0 1px 0 rgba(2, 6, 23, 0.55)",
  },
  shortGapRail: {
    position: "absolute",
    left: -6,
    top: -2,
    bottom: -2,
    width: 1,
    background: "rgba(248, 56, 56, 0.95)",
    boxShadow: "0 0 6px rgba(248, 56, 56, 0.45)",
  },
  shortGapRailStart: {
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  shortGapRailEnd: {
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
  },
  shortGapRailZero: {
    left: -3,
    top: -13,
    bottom: "auto",
    height: 24,
  },
  shortGapLabel: {
    position: "absolute",
    left: -6,
    top: "50%",
    transform: "translate(-50%, -50%)",
    width: 14,
    height: 16,
    background: "rgba(18, 4, 4, 0.92)",
    border: "1px solid rgba(248, 56, 56, 0.95)",
    borderRadius: 2,
    color: "rgba(255, 122, 122, 1)",
    fontSize: 11,
    fontWeight: 800,
    lineHeight: "14px",
    textAlign: "center",
    pointerEvents: "none",
  },
  shortGapLabelZero: {
    position: "absolute",
    left: -3,
    top: -2,
    transform: "translate(-50%, -50%)",
    width: 14,
    height: 16,
    background: "rgba(18, 4, 4, 0.92)",
    border: "1px solid rgba(248, 56, 56, 0.95)",
    borderRadius: 2,
    color: "rgba(255, 122, 122, 1)",
    fontSize: 11,
    fontWeight: 800,
    lineHeight: "14px",
    textAlign: "center",
    pointerEvents: "none",
  },
};
