export const PREDICTION_HISTORY = 300;
export type CrashRound = { gameIndex: number; multiplier: number; timestamp: string };
export type CrashEstimate = { rowMatches: number; gameIndex: number };

export function readCrashRound(raw: unknown): CrashRound | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(value.gameIndex) || (value.gameIndex as number) < 0 ||
      typeof value.multiplier !== "number" || !Number.isFinite(value.multiplier) || value.multiplier < 1 ||
      typeof value.timestamp !== "string" || !Number.isFinite(Date.parse(value.timestamp))) return null;
  return { gameIndex: value.gameIndex as number, multiplier: value.multiplier, timestamp: value.timestamp };
}

export function mergeCrashHistory(snapshot: unknown, pending: CrashRound[] = []): CrashRound[] | null {
  if (!Array.isArray(snapshot) || snapshot.length !== PREDICTION_HISTORY) return null;
  const rounds = snapshot.map(readCrashRound);
  if (rounds.some((round) => !round)) return null;
  const sorted = (rounds as CrashRound[]).sort((a, b) => a.gameIndex - b.gameIndex);
  if (sorted.some((round, i) => i > 0 && round.gameIndex !== sorted[i - 1].gameIndex + 1)) return null;
  const byIndex = new Map(sorted.map((round) => [round.gameIndex, round]));
  for (const round of pending) {
    const previous = byIndex.get(round.gameIndex);
    if (previous && previous.multiplier !== round.multiplier) return null;
    if (round.gameIndex >= sorted[0].gameIndex) byIndex.set(round.gameIndex, round);
  }
  const merged = [...byIndex.values()].sort((a, b) => a.gameIndex - b.gameIndex);
  if (merged.some((round, i) => i > 0 && round.gameIndex !== merged[i - 1].gameIndex + 1)) return null;
  return merged.slice(-PREDICTION_HISTORY);
}

export function estimateCrash(values: number[]): Omit<CrashEstimate, "gameIndex"> {
  if (values.length !== PREDICTION_HISTORY || values.some((v) => !Number.isFinite(v) || v < 1)) {
    throw new Error("Prediction requires 300 valid chronological rounds");
  }
  let rowMatches = 0;
  for (let age = 20; age <= 200; age += 20) {
    if (values[values.length - age] >= 9) rowMatches++;
  }
  return { rowMatches };
}

export function rowColor(matches: number | null) {
  if (matches === null || matches < 2) return "#d1d5db";
  if (matches >= 5) return "#c4a1ff";
  return matches >= 3 ? "#22c55e" : "#fbbf24";
}

export function hitRateColor(rate: number | null, stale: boolean) {
  if (rate === null || stale) return "#b8c1ca";
  return rate >= .55 ? "#22c55e" : rate >= .45 ? "#f59e0b" : "#ff4d4f";
}
