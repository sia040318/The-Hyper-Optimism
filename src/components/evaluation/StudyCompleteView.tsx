import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  CONDITION_META,
  Part1Condition,
  Part2Condition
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
  Cloud,
  CloudOff,
  Download,
  FileSpreadsheet,
  RefreshCw,
  UserPlus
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
      className="mx-auto my-auto flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-[14px] border border-border bg-card"
    >
      {/* Editorial Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-border px-6 py-5 sm:flex-row sm:items-end">
        <div>
          <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-success">
            SESSION COMPLETE · 실험 완료 · {sessionBundle.participant_id}
          </div>
          <h2 className="mt-1 font-heading text-xl font-semibold tracking-[-0.03em] text-foreground">
            Thank You for Participating <span className="font-normal text-muted-foreground">/ 참여해 주셔서 감사합니다</span>
          </h2>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
            isSynced
              ? 'text-success'
              : isSyncing
                ? 'text-brand'
                : 'text-warning'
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

        {/* Legacy Part 1 Debrief (only shown if session includes Part 1 trials) */}
        {hasPart1Trials && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              Part 1 Debrief · Directional Localization Accuracy
            </div>
            <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              {part1Order.map((cond) => {
                const trials = sessionBundle.trials.filter((t) => t.part === 1 && t.condition === cond);
                const acc = trials.length
                  ? Math.round((trials.filter((t) => t.is_correct).length / trials.length) * 100)
                  : 0;
                const fb = trials.filter((t) => t.is_front_back_reversal).length;
                const meta = CONDITION_META[cond];
                return (
                  <div key={cond} className="p-4">
                    <div className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      {meta.shortLabel}
                    </div>
                    <div
                      className="mt-1 font-mono text-2xl font-semibold tabular-nums"
                      style={{ color: meta.accentColor }}
                    >
                      {acc}%
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-tertiary">
                      {fb} front–back reversal{fb === 1 ? '' : 's'}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Unified Closed-Loop Systems Debrief */}
        <div className="space-y-2">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
            {hasPart1Trials
              ? 'Part 2 Debrief · Alarm Duration & Wasted Post-Glance Blare'
              : 'Session Debrief · 결과 요약 (공간 정확도 · 반응시간 · 경보 지속시간)'}
          </div>
          <div
            className={`grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-background/50 sm:divide-x sm:divide-y-0 ${
              part2Order.length >= 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
            }`}
          >
            {part2Order.map((cond) => {
              const trials = sessionBundle.trials.filter((t) => t.part === 2 && t.condition === cond);
              const firstGlanceAcc = trials.length
                ? Math.round(
                    (trials.filter((t) => t.is_correct && t.wrong_attempts_count === 0).length /
                      trials.length) *
                      100
                  )
                : 0;
              const rts = trials
                .map((t) => t.confirmed_rt_ms)
                .filter((v): v is number => typeof v === 'number');
              const avgRt = rts.length
                ? Math.round(rts.reduce((a, b) => a + b, 0) / rts.length)
                : 0;
              const avgDur = trials.length
                ? Math.round(trials.reduce((a, b) => a + b.alarm_duration_ms, 0) / trials.length)
                : 0;
              const avgWasted = trials.length
                ? Math.round(trials.reduce((a, b) => a + b.wasted_alarm_ms, 0) / trials.length)
                : 0;
              const meta = CONDITION_META[cond];
              return (
                <div key={cond} className="p-4">
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    {meta.shortLabel} · {meta.shortLabelKo}
                  </div>
                  <div
                    className="mt-1 font-mono text-2xl font-semibold tabular-nums"
                    style={{ color: meta.accentColor }}
                  >
                    {avgDur} ms
                  </div>
                  <div className="mt-1 font-mono text-[11px] tabular-nums text-tertiary">
                    Wasted · 잔여: {avgWasted} ms · RT · 반응: {avgRt > 0 ? `${avgRt} ms` : '—'}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                    1st-glance accuracy · 첫 시선 정확도: {firstGlanceAcc}%
                  </div>
                </div>
              );
            })}
          </div>
        </div>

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
