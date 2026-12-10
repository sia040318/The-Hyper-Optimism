import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  CONDITION_META,
  Part1Condition,
  Part2Condition,
  SURVEY_QUESTIONS
} from '../../config/studyConfig';
import {
  StudySessionBundle,
  downloadSessionJson,
  exportAllToSurveysCsv,
  exportAllToTrialsCsv,
  triggerFileDownload
} from '../../services/StudyTelemetryService';
import { exportStudyWorkbookXlsx } from '../../services/StudyExcelExportService';
import { Button } from '@/components/ui/button';
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Download,
  FileSpreadsheet,
  RefreshCw,
  RotateCcw,
  UserPlus,
  X
} from 'lucide-react';

interface StudyCompleteViewProps {
  sessionBundle: StudySessionBundle;
  part1Order?: Part1Condition[];
  part2Order: Part2Condition[];
  isSyncing: boolean;
  syncError: string | null;
  onRetrySync: () => void;
  onStartNextParticipant: () => void;
  onReturnToCockpit: () => void;
}

export const StudyCompleteView: React.FC<StudyCompleteViewProps> = ({
  sessionBundle,
  part1Order = [],
  part2Order,
  isSyncing,
  syncError,
  onRetrySync,
  onStartNextParticipant,
  onReturnToCockpit
}) => {
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);

  const isSynced = sessionBundle.sync_status === 'SYNCED';
  const hasPart1Trials =
    part1Order.length > 0 && sessionBundle.trials.some((t) => t.part === 1);
  const expectedBlocks = hasPart1Trials
    ? part1Order.length + part2Order.length
    : Math.max(1, part2Order.length);
  const totalBlocks = sessionBundle.completed_blocks?.length || expectedBlocks;
  const syncedBlocksCount = sessionBundle.synced_blocks?.length ?? (isSynced ? totalBlocks : 0);

  // Part 1 & Part 2 Trial Slices
  const part1Trials = sessionBundle.trials.filter((t) => t.part === 1);
  const part2Trials = sessionBundle.trials.filter((t) => t.part === 2);

  // Part 2 Alarm & Gaze KPIs
  const totalP2Trials = part2Trials.length;
  const p2Rts = part2Trials
    .map((t) => t.confirmed_rt_ms)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const p2MeanRt = p2Rts.length > 0 ? Math.round(p2Rts.reduce((a, b) => a + b, 0) / p2Rts.length) : 0;
  const p2AvgAlarm =
    totalP2Trials > 0
      ? Math.round(part2Trials.reduce((sum, t) => sum + t.alarm_duration_ms, 0) / totalP2Trials)
      : 0;
  const p2AvgWasted =
    totalP2Trials > 0
      ? Math.round(part2Trials.reduce((sum, t) => sum + t.wasted_alarm_ms, 0) / totalP2Trials)
      : 0;

  // Alarm savings vs persistent baseline (3D Persistent preferred in v4_formal, fallback Mono/Stereo)
  const gazeTrials = part2Trials.filter((t) => t.condition === 'GAZE_CONTINGENT_3D');
  const spatialPersTrials = part2Trials.filter((t) => t.condition === 'SPATIAL_3D_PERSISTENT');
  const monoTrials = part2Trials.filter((t) => t.condition === 'TRADITIONAL_PERSISTENT');
  const stereoTrials = part2Trials.filter((t) => t.condition === 'STEREO_PERSISTENT');
  const baselineTrials =
    spatialPersTrials.length > 0
      ? spatialPersTrials
      : monoTrials.length > 0
        ? monoTrials
        : stereoTrials;
  const hasAlarmComparison = gazeTrials.length > 0 && baselineTrials.length > 0;
  const gazeAvgDur = hasAlarmComparison
    ? Math.round(gazeTrials.reduce((sum, t) => sum + t.alarm_duration_ms, 0) / gazeTrials.length)
    : 0;
  const baselineAvgDur = hasAlarmComparison
    ? Math.round(baselineTrials.reduce((sum, t) => sum + t.alarm_duration_ms, 0) / baselineTrials.length)
    : 0;
  const baselineAvgWasted =
    baselineTrials.length > 0
      ? Math.round(baselineTrials.reduce((sum, t) => sum + t.wasted_alarm_ms, 0) / baselineTrials.length)
      : p2AvgWasted;
  const alarmSavedMs =
    hasAlarmComparison && baselineAvgDur > 0 ? Math.round(baselineAvgDur - gazeAvgDur) : 0;
  const alarmSavedPct =
    hasAlarmComparison && baselineAvgDur > 0
      ? Math.round(((baselineAvgDur - gazeAvgDur) / baselineAvgDur) * 100)
      : 0;

  // Survey Slices
  const part1Surveys = (sessionBundle.surveys || []).filter((s) => s.part === 1);
  const part1Questions = SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(1));
  const part2Surveys = (sessionBundle.surveys || []).filter((s) => s.part === 2);
  const part2Questions = SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(2));

  const handleDownloadXlsx = async () => {
    setIsExportingXlsx(true);
    try {
      await exportStudyWorkbookXlsx(
        [sessionBundle],
        `aura_study_${sessionBundle.participant_id}_${new Date().toISOString().slice(0, 10)}.xlsx`
      );
    } finally {
      setIsExportingXlsx(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
      className="mx-auto my-auto flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[14px] border border-border bg-card"
    >
      {/* Editorial Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-border px-6 py-5 sm:flex-row sm:items-end">
        <div>
          <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-success">
            SESSION COMPLETE · 실험 완료 · {sessionBundle.participant_id}
          </div>
          <h2 className="mt-1 font-heading text-xl font-semibold tracking-[-0.03em] text-foreground">
            Thank You for Participating{' '}
            <span className="font-normal text-muted-foreground">/ 참여해 주셔서 감사합니다</span>
          </h2>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
            isSynced ? 'text-success' : isSyncing ? 'text-brand' : 'text-warning'
          }`}
        >
          {isSynced ? (
            <Cloud size={13} />
          ) : isSyncing ? (
            <RefreshCw size={13} className="animate-spin" />
          ) : (
            <CloudOff size={13} />
          )}
          <span>
            {isSynced
              ? `Synced (${syncedBlocksCount}/${totalBlocks}) · 동기화 완료`
              : isSyncing
                ? 'Syncing... · 동기화 중...'
                : `Local Backup (${syncedBlocksCount}/${totalBlocks} synced) · 로컬 백업`}
          </span>
        </span>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        {!isSynced && !isSyncing && (
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-danger/35 bg-danger/10 p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-xs text-foreground">
              <AlertTriangle size={16} className="mt-0.5 shrink-0 text-danger" />
              <div>
                <div className="font-medium">Cloud upload unavailable — local backup intact.</div>
                <div className="mt-0.5 text-muted-foreground">
                  {syncError || sessionBundle.last_sync_error || 'Retry upload or download the backup files below.'}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onRetrySync} className="h-8 text-xs">
                <RefreshCw size={13} /> Retry Sync
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => downloadSessionJson(sessionBundle)}
                className="h-8 text-xs"
              >
                <Download size={13} /> Backup JSON
              </Button>
            </div>
          </div>
        )}

        {/* PART 1 DEBRIEF: SYMMETRIC A/S/D AUDIO LOCALIZATION */}
        {hasPart1Trials && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                Part 1 Debrief · Symmetric 4-Zone W/A/S/D Audio Localization ({part1Trials.length} trials)
              </div>
              <div className="font-mono text-[10px] text-tertiary">
                ✓ Correct · ✕ Wrong / Unanswered
              </div>
            </div>

            <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              {part1Order.map((cond, idx) => {
                const trials = part1Trials.filter((t) => t.condition === cond);
                const ordered = [...trials].sort((a, b) => a.trial_index - b.trial_index);
                const correctCount = trials.filter((t) => t.is_correct).length;
                const wrongCount = trials.filter(
                  (t) => !t.is_correct && t.response_zone !== 'TIMEOUT'
                ).length;
                const fbRevCount = trials.filter((t) => t.is_front_back_reversal).length;
                const timeoutCount = trials.filter((t) => t.response_zone === 'TIMEOUT').length;
                const accPct = trials.length ? Math.round((correctCount / trials.length) * 1000) / 10 : 0;
                const rts = trials
                  .map((t) => t.confirmed_rt_ms)
                  .filter((v): v is number => typeof v === 'number' && v >= 0);
                const meanRt = rts.length ? Math.round(rts.reduce((a, b) => a + b, 0) / rts.length) : 0;
                const condOrder = trials[0]?.condition_order ?? idx + 1;
                const meta = CONDITION_META[cond];

                return (
                  <div key={cond} className="flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground">
                          {meta.shortLabel}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{meta.shortLabelKo}</div>
                      </div>
                      <span className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        #{condOrder}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="font-mono text-[9.5px] uppercase text-tertiary">
                          Accuracy · 정답률
                        </div>
                        <div
                          className="mt-0.5 font-mono text-2xl font-semibold tabular-nums"
                          style={{ color: meta.accentColor }}
                        >
                          {accPct}%
                        </div>
                        <div className="font-mono text-[10.5px] tabular-nums text-tertiary">
                          {correctCount}/{trials.length} correct
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-[9.5px] uppercase text-tertiary">
                          Mean RT · 평균 반응
                        </div>
                        <div className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
                          {meanRt > 0 ? `${meanRt}` : '—'}
                          {meanRt > 0 && <span className="ml-0.5 text-xs font-normal text-muted-foreground">ms</span>}
                        </div>
                        <div className="font-mono text-[10.5px] tabular-nums text-tertiary">
                          {wrongCount} wrong · {fbRevCount} F↔R rev · {timeoutCount} T/O
                        </div>
                      </div>
                    </div>

                    <div className="h-[3px] w-full overflow-hidden rounded-full bg-border">
                      <div
                        className="h-full"
                        style={{ width: `${accPct}%`, backgroundColor: meta.accentColor }}
                      />
                    </div>

                    {ordered.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {ordered.map((t) => {
                          const badgeClass = t.is_correct
                            ? 'border-success/40 bg-success/10 text-success'
                            : 'border-danger/40 bg-danger/10 text-danger';
                          const tooltip = `T${t.trial_index}: Target ${t.target_zone} → ${t.response_zone}${
                            t.confirmed_rt_ms !== null ? ` (${t.confirmed_rt_ms} ms)` : ''
                          }`;
                          return (
                            <span
                              key={t.trial_index}
                              title={tooltip}
                              className={`inline-flex items-center gap-0.5 rounded border px-1 py-0.5 font-mono text-[9.5px] tabular-nums ${badgeClass}`}
                            >
                              <span>T{t.trial_index}</span>
                              {t.is_correct ? <Check size={9} strokeWidth={2.2} /> : <X size={9} strokeWidth={2.2} />}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* PART 2 DEBRIEF: CLOSED-LOOP ALARM & GAZE AUTO-MUTE */}
        {totalP2Trials > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                Part 2 Debrief · Closed-Loop Alarm &amp; Gaze Auto-Mute ({totalP2Trials} trials)
              </div>
              <div className="font-mono text-[10px] text-tertiary">
                ✓ 1st-Glance · ↻ Retried · ✕ Timeout
              </div>
            </div>

            {/* Part 2 Alarm Efficiency Overview */}
            <div className="grid grid-cols-2 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Alarm Saved · 경보 단축
                </div>
                <div
                  className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                    hasAlarmComparison && alarmSavedPct > 0 ? 'text-success' : 'text-foreground'
                  }`}
                >
                  {hasAlarmComparison
                    ? alarmSavedPct >= 0
                      ? `-${alarmSavedPct}%`
                      : `+${Math.abs(alarmSavedPct)}%`
                    : `${p2AvgAlarm} ms`}
                </div>
                <div className="mt-1 font-mono text-[11px] tabular-nums text-tertiary">
                  {hasAlarmComparison ? `${alarmSavedMs} ms saved/trial` : 'Avg alarm duration'}
                </div>
              </div>

              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Gaze vs Persistent · 경보 비교
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {hasAlarmComparison ? `${gazeAvgDur} ms` : `${p2AvgAlarm} ms`}
                </div>
                <div className="mt-1 font-mono text-[11px] tabular-nums text-tertiary">
                  {hasAlarmComparison ? `vs ${baselineAvgDur} ms persistent` : 'Across Part 2 blocks'}
                </div>
              </div>

              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Wasted Blare · 잔여 경보
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-warning">
                  {baselineAvgWasted} ms
                </div>
                <div className="mt-1 font-mono text-[11px] tabular-nums text-tertiary">
                  {hasAlarmComparison ? 'Persistent (0 ms in Gaze-3D)' : 'Post-verification mean'}
                </div>
              </div>

              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Mean Gaze RT · 평균 반응
                </div>
                <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-brand">
                  {p2MeanRt > 0 ? `${p2MeanRt} ms` : '—'}
                </div>
                <div className="mt-1 font-mono text-[11px] tabular-nums text-tertiary">
                  Verified mirror check
                </div>
              </div>
            </div>

            {/* Per-System Part 2 Breakdown */}
            <div
              className={`grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:divide-x sm:divide-y-0 ${
                part2Order.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
              }`}
            >
              {part2Order.map((cond, idx) => {
                const trials = part2Trials.filter((t) => t.condition === cond);
                const correctCount = trials.filter((t) => t.is_correct).length;
                const resolvedPct = trials.length ? Math.round((correctCount / trials.length) * 1000) / 10 : 0;
                const firstGlanceOk = trials.filter(
                  (t) => t.is_correct && (t.wrong_attempts_count ?? 0) === 0
                ).length;
                const firstGlanceAcc = trials.length
                  ? Math.round((firstGlanceOk / trials.length) * 1000) / 10
                  : 0;
                const rts = trials
                  .map((t) => t.confirmed_rt_ms)
                  .filter((v): v is number => typeof v === 'number' && v >= 0);
                const avgRt = rts.length ? Math.round(rts.reduce((a, b) => a + b, 0) / rts.length) : 0;
                const avgDur = trials.length
                  ? Math.round(trials.reduce((a, b) => a + b.alarm_duration_ms, 0) / trials.length)
                  : 0;
                const avgWasted = trials.length
                  ? Math.round(trials.reduce((a, b) => a + b.wasted_alarm_ms, 0) / trials.length)
                  : 0;
                const avgBeeps = trials.length
                  ? (trials.reduce((a, b) => a + b.beep_pulse_count, 0) / trials.length).toFixed(1)
                  : '0.0';
                const avgEyesOff = trials.length
                  ? Math.round(trials.reduce((a, b) => a + b.eyes_off_road_ms, 0) / trials.length)
                  : 0;
                const wrongGlances = trials.reduce((sum, t) => sum + (t.wrong_attempts_count ?? 0), 0);
                const timeouts = trials.filter((t) => t.response_zone === 'TIMEOUT').length;
                const orderedTrials = [...trials].sort((a, b) => a.trial_index - b.trial_index);
                const condOrder = trials[0]?.condition_order ?? idx + 1;
                const meta = CONDITION_META[cond];

                return (
                  <div key={cond} className="flex flex-col gap-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground">
                          {meta.shortLabel}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{meta.shortLabelKo}</div>
                      </div>
                      <span className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                        #{condOrder}
                      </span>
                    </div>

                    {/* Primary Alarm & 1st-Glance Row */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="font-mono text-[9.5px] uppercase text-tertiary">
                          Alarm Dur · 경보 지속
                        </div>
                        <div
                          className="mt-0.5 font-mono text-2xl font-semibold tabular-nums"
                          style={{ color: meta.accentColor }}
                        >
                          {avgDur}
                          <span className="ml-0.5 text-xs font-normal text-muted-foreground">ms</span>
                        </div>
                        <div className="font-mono text-[10.5px] tabular-nums text-tertiary">
                          {avgWasted} ms wasted
                        </div>
                      </div>
                      <div>
                        <div className="font-mono text-[9.5px] uppercase text-tertiary">
                          1st-Glance / Resolved
                        </div>
                        <div className="mt-0.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
                          {firstGlanceOk}/{trials.length}
                        </div>
                        <div className="font-mono text-[10.5px] tabular-nums text-tertiary">
                          {firstGlanceAcc}% clean · {resolvedPct}% resolved
                        </div>
                      </div>
                    </div>

                    <div className="h-[3px] w-full overflow-hidden rounded-full bg-border">
                      <div
                        className="h-full"
                        style={{ width: `${resolvedPct}%`, backgroundColor: meta.accentColor }}
                      />
                    </div>

                    {/* Per-Trial Outcome Strip */}
                    {orderedTrials.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {orderedTrials.map((t) => {
                          const isClean = t.is_correct && (t.wrong_attempts_count ?? 0) === 0;
                          const isRetried = t.is_correct && (t.wrong_attempts_count ?? 0) > 0;
                          const badgeClass = isClean
                            ? 'border-success/40 bg-success/10 text-success'
                            : isRetried
                              ? 'border-warning/40 bg-warning/10 text-warning'
                              : 'border-danger/40 bg-danger/10 text-danger';
                          const tooltip = `T${t.trial_index}: Target ${t.target_zone} → ${t.response_zone}${
                            t.confirmed_rt_ms !== null ? ` (${t.confirmed_rt_ms} ms)` : ''
                          }${t.wrong_attempts_count ? ` · ${t.wrong_attempts_count} wrong glance(s)` : ''}`;
                          return (
                            <span
                              key={t.trial_index}
                              title={tooltip}
                              className={`inline-flex items-center gap-0.5 rounded border px-1 py-0.5 font-mono text-[9.5px] tabular-nums ${badgeClass}`}
                            >
                              <span>T{t.trial_index}</span>
                              {isClean ? (
                                <Check size={9} strokeWidth={2.2} />
                              ) : isRetried ? (
                                <RotateCcw size={9} strokeWidth={2.2} />
                              ) : (
                                <X size={9} strokeWidth={2.2} />
                              )}
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {/* Tabular Breakdown Rows */}
                    <div className="divide-y divide-border border-t border-border pt-1 font-mono text-[11px] tabular-nums">
                      <div className="flex items-center justify-between py-1.5">
                        <span className="text-muted-foreground">Avg Gaze RT · 평균 반응</span>
                        <span className="text-foreground">{avgRt > 0 ? `${avgRt} ms` : '—'}</span>
                      </div>
                      <div className="flex items-center justify-between py-1.5">
                        <span className="text-muted-foreground">Beeps · 경보음 횟수</span>
                        <span className="text-foreground">{avgBeeps} / trial</span>
                      </div>
                      <div className="flex items-center justify-between py-1.5">
                        <span className="text-muted-foreground">Glance Retries / T/O</span>
                        <span className={wrongGlances + timeouts === 0 ? 'text-success' : 'text-foreground'}>
                          {wrongGlances} wrong glances · {timeouts} unanswered
                        </span>
                      </div>
                      <div className="flex items-center justify-between py-1.5">
                        <span className="text-muted-foreground">Eyes Off · 전방 이탈</span>
                        <span className="text-foreground">{avgEyesOff} ms</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Part 1 Subjective Ratings Summary (0-10) */}
        {part1Surveys.length > 0 && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              Part 1 Ratings · 1단계 오디오 평가 (0–10)
            </div>
            <div className="overflow-x-auto rounded-[10px] border border-border bg-background/50">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-popover/40">
                    <th className="px-4 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
                      Dimension · 평가 항목
                    </th>
                    {part1Order.map((cond) => {
                      const meta = CONDITION_META[cond];
                      return (
                        <th
                          key={cond}
                          className="px-3 py-2.5 text-right font-mono text-[10px] font-medium uppercase tracking-[0.06em]"
                          style={{ color: meta.accentColor }}
                        >
                          <div>{meta.shortLabel}</div>
                          <div className="text-[9.5px] font-normal text-tertiary">
                            {meta.shortLabelKo}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {part1Questions.map((q) => {
                    const rowScores = part1Order.map((cond) => {
                      const match = part1Surveys.find(
                        (s) => s.condition === cond && s.question_id === q.id
                      );
                      return match ? match.final_score : null;
                    });
                    const numericScores = rowScores.filter((v): v is number => v !== null);
                    const bestScore =
                      numericScores.length > 1
                        ? q.lowerIsBetter
                          ? Math.min(...numericScores)
                          : Math.max(...numericScores)
                        : null;

                    return (
                      <tr key={q.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-foreground">
                            {q.category} · {q.categoryKo}
                          </div>
                          <div className="text-[10.5px] text-tertiary">
                            {q.lowerIsBetter
                              ? 'Lower is better · 낮을수록 좋음'
                              : 'Higher is better · 높을수록 좋음'}
                          </div>
                        </td>
                        {part1Order.map((cond, cIdx) => {
                          const score = rowScores[cIdx];
                          const isBest =
                            score !== null && bestScore !== null && Math.abs(score - bestScore) < 0.05;
                          return (
                            <td
                              key={cond}
                              className={`px-3 py-2.5 text-right font-mono text-sm tabular-nums ${
                                isBest ? 'font-semibold text-success' : 'text-foreground'
                              }`}
                            >
                              {score !== null ? score.toFixed(1) : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Part 2 Subjective Ratings Summary (0-10) */}
        {part2Surveys.length > 0 && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              Part 2 Ratings · 2단계 경보 시스템 평가 (0–10)
            </div>
            <div className="overflow-x-auto rounded-[10px] border border-border bg-background/50">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-popover/40">
                    <th className="px-4 py-2.5 font-mono text-[10px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
                      Dimension · 평가 항목
                    </th>
                    {part2Order.map((cond) => {
                      const meta = CONDITION_META[cond];
                      return (
                        <th
                          key={cond}
                          className="px-3 py-2.5 text-right font-mono text-[10px] font-medium uppercase tracking-[0.06em]"
                          style={{ color: meta.accentColor }}
                        >
                          <div>{meta.shortLabel}</div>
                          <div className="text-[9.5px] font-normal text-tertiary">
                            {meta.shortLabelKo}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {part2Questions.map((q) => {
                    const rowScores = part2Order.map((cond) => {
                      const match = part2Surveys.find(
                        (s) => s.condition === cond && s.question_id === q.id
                      );
                      return match ? match.final_score : null;
                    });
                    const numericScores = rowScores.filter((v): v is number => v !== null);
                    const bestScore =
                      numericScores.length > 1
                        ? q.lowerIsBetter
                          ? Math.min(...numericScores)
                          : Math.max(...numericScores)
                        : null;

                    return (
                      <tr key={q.id}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-foreground">
                            {q.category} · {q.categoryKo}
                          </div>
                          <div className="text-[10.5px] text-tertiary">
                            {q.lowerIsBetter
                              ? 'Lower is better · 낮을수록 좋음'
                              : 'Higher is better · 높을수록 좋음'}
                          </div>
                        </td>
                        {part2Order.map((cond, cIdx) => {
                          const score = rowScores[cIdx];
                          const isBest =
                            score !== null && bestScore !== null && Math.abs(score - bestScore) < 0.05;
                          return (
                            <td
                              key={cond}
                              className={`px-3 py-2.5 text-right font-mono text-sm tabular-nums ${
                                isBest ? 'font-semibold text-success' : 'text-foreground'
                              }`}
                            >
                              {score !== null ? score.toFixed(1) : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* End-of-Study Wrap-Up Summary (Forced-Choice & UMUX-Lite / SUS Equivalent) */}
        {sessionBundle.wrap_up && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              Wrap-Up Summary · 최종 선호도 및 사용성 (UMUX-Lite)
            </div>
            <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Part 1 Choice · 1단계 선호
                </div>
                <div className="mt-1 font-mono text-sm font-semibold text-foreground">
                  {sessionBundle.wrap_up.part1_preferred_condition === 'NO_PREFERENCE'
                    ? 'No Preference'
                    : CONDITION_META[sessionBundle.wrap_up.part1_preferred_condition]?.shortLabel ||
                      sessionBundle.wrap_up.part1_preferred_condition}
                </div>
                <div className="mt-0.5 font-mono text-[10.5px] text-tertiary">
                  Blinded as {sessionBundle.wrap_up.part1_preferred_label}
                </div>
              </div>
              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  Part 2 Choice · 2단계 선호
                </div>
                <div className="mt-1 font-mono text-sm font-semibold text-foreground">
                  {sessionBundle.wrap_up.part2_preferred_condition === 'NO_PREFERENCE'
                    ? 'No Preference'
                    : CONDITION_META[sessionBundle.wrap_up.part2_preferred_condition]?.shortLabel ||
                      sessionBundle.wrap_up.part2_preferred_condition}
                </div>
                <div className="mt-0.5 font-mono text-[10.5px] text-tertiary">
                  Blinded as {sessionBundle.wrap_up.part2_preferred_label}
                </div>
              </div>
              <div className="p-4">
                <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
                  SUS Estimate (UMUX-Lite)
                </div>
                <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-success">
                  {sessionBundle.wrap_up.sus_equivalent_score.toFixed(1)}
                  <span className="ml-1 text-xs font-normal text-muted-foreground">/ 100</span>
                </div>
                <div className="mt-0.5 font-mono text-[10.5px] tabular-nums text-tertiary">
                  UMUX {sessionBundle.wrap_up.umux_lite_score.toFixed(1)} · Cam Rel{' '}
                  {sessionBundle.wrap_up.webcam_reliability || '—'}/7
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Dataset Exports */}
        <div className="space-y-2">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
            Session Exports ({sessionBundle.trials.length} trials · {sessionBundle.surveys.length} review scores)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isExportingXlsx}
              onClick={handleDownloadXlsx}
              className="h-8 text-xs"
            >
              <FileSpreadsheet size={13} className="text-success" />
              {isExportingXlsx ? 'Building Workbook...' : 'Excel Workbook (.xlsx)'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => downloadSessionJson(sessionBundle)}
              className="h-8 text-xs"
            >
              <Download size={13} /> Session (.json)
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                triggerFileDownload(
                  `aura_trials_${sessionBundle.participant_id}.csv`,
                  exportAllToTrialsCsv([sessionBundle]),
                  'text/csv;charset=utf-8'
                )
              }
              className="h-8 text-xs"
            >
              <Download size={13} /> Trials (.csv)
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                triggerFileDownload(
                  `aura_surveys_${sessionBundle.participant_id}.csv`,
                  exportAllToSurveysCsv([sessionBundle]),
                  'text/csv;charset=utf-8'
                )
              }
              className="h-8 text-xs"
            >
              <Download size={13} /> Surveys (.csv)
            </Button>
          </div>
        </div>
      </div>

      {/* Footer Actions */}
      <div className="flex flex-col justify-between gap-3 border-t border-border bg-popover/40 px-6 py-4 sm:flex-row sm:items-center">
        <Button
          type="button"
          variant="outline"
          onClick={onReturnToCockpit}
          className="h-9 text-sm"
        >
          Return to Simulator · 시뮬레이터로
        </Button>

        <Button
          type="button"
          variant="default"
          onClick={onStartNextParticipant}
          className="h-9 px-5 text-sm font-medium"
        >
          <UserPlus size={15} strokeWidth={1.75} />
          Start Next Participant · 다음 참가자
        </Button>
      </div>
    </motion.div>
  );
};
