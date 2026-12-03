"use client";

import { Volume2, VolumeX } from "lucide-react";
import { hitRateColor, rowColor } from "./crashPrediction";
import { useCrashPrediction } from "./useCrashPrediction";
import { useCrashAlertSound } from "./useCrashAlertSound";
import styles from "./CrashPredictionTile.module.css";

export default function CrashPredictionTile({ hitRate2, statsStale }: { hitRate2: number | null; statsStale: boolean }) {
  const { estimate, status, alertUntil } = useCrashPrediction();
  const rowAlert = status === "live" && estimate !== null && estimate.rowMatches >= 3;
  const rowPulse = rowAlert && alertUntil > Date.now();
  const sound = useCrashAlertSound(rowAlert ? String(estimate.gameIndex) : null, alertUntil, "row20");
  const soundTitle = `${sound.muted ? "Unmute" : sound.ready ? "Mute" : "Enable"} 20R alerts: three-note chime for 3 or more matches. One chime per live round. Keep this tab visible.`;
  const feedTitle = status === "live" ? `Live, after round ${estimate?.gameIndex}. 20R counts completed rounds.`
    : `${estimate ? `Showing last known values after round ${estimate.gameIndex}. ` : ""}${status === "syncing" ? "Synchronizing 300 consecutive rounds" : "Connecting to live rounds"}; alerts paused.`;
  const rowTitle = "20-round alignment for the NEXT round: results 20, 40, ... 200 rounds before it. On the latest page with Rows:20, the preview shows 20R through 180R; the tenth counted position, 200R, is the bottom-right grid value. Count >=9x for pattern observation only; a 9x result does not win a 10x bet.";
  return <div className={styles.tile} data-testid="crash-prediction" data-status={status}
    data-round={estimate?.gameIndex ?? ""} title={feedTitle}>
    <span className={`${styles.status} ${status === "live" ? styles.live : ""}`} role="img" aria-label={feedTitle} />
    <button type="button" className={styles.sound} data-crash-sound title={soundTitle} aria-label={soundTitle}
      aria-pressed={!sound.muted && sound.ready} onClick={sound.toggle}>
      {sound.muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
    </button>
    <div key={estimate?.gameIndex ?? "pending"} className={`${styles.reading}${rowPulse ? ` ${styles.rowAlert}` : ""}`}
      data-row20-alert={rowPulse} title={rowTitle}>
      <span className={styles.label}>20R<sup>1</sup></span>
      <strong data-testid="crash-row20" style={{ color: rowColor(estimate?.rowMatches ?? null) }}>
        {estimate ? <>{estimate.rowMatches}<small>/10</small></> : "--"}
      </strong>
    </div>
    <div className={styles.reading} title={statsStale ? "Updating stats; showing the last known ≥2x rate over 50 rounds" : "Percentage of the last 50 completed rounds at or above 2x"}>
      <span className={styles.label}>≥2x</span>
      <strong data-testid="crash-hit-rate-2x" style={{ color: hitRateColor(hitRate2, statsStale) }}>
        {hitRate2 === null ? "--" : `${(hitRate2 * 100).toFixed(1)}%`}
      </strong>
    </div>
  </div>;
}
