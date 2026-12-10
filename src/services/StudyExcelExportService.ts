import type * as XLSXType from 'xlsx';
import {
  CONDITION_META,
  Part1Condition,
  Part2Condition,
  SURVEY_QUESTIONS,
  StudyConditionType,
  StudyPartNumber
} from '../config/studyConfig';
import {
  StudySessionBundle,
  StudyTrialRecord,
  triggerFileDownload
} from './StudyTelemetryService';
import {
  ZONES_ORDER,
  aggregateByCondition,
  aggregateSurveys,
  buildConfusionMatrix,
  computePairedComparison,
  meanOf
} from '../utils/studyStats';

export type ExportableSession = StudySessionBundle & {
  source?: string;
};

type SheetCell = string | number | boolean | null | undefined;
type SheetRows = SheetCell[][];

const PART1_CONDITIONS: Part1Condition[] = ['MONO_BASELINE', 'STEREO_BASELINE', 'SPATIAL_3D'];
const PART2_CONDITIONS: Part2Condition[] = [
  'TRADITIONAL_PERSISTENT',
  'STEREO_PERSISTENT',
  'SPATIAL_3D_PERSISTENT',
  'GAZE_CONTINGENT_3D'
];

const ZONE_SHORT: Record<string, string> = {
  LEFT_MIRROR: 'LEFT',
  RIGHT_MIRROR: 'RIGHT',
  REAR_MIRROR: 'REAR',
  FRONT_WINDSHIELD: 'FRONT',
  TIMEOUT: 'TIMEOUT'
};

function autoFitColumns(ws: XLSXType.WorkSheet, rows: SheetRows, minWidth = 10, maxWidth = 52) {
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  const widths = new Array<number>(colCount).fill(minWidth);
  rows.forEach((row) => {
    row.forEach((cell, idx) => {
      if (cell === null || cell === undefined) return;
      const len = String(cell).length;
      if (len + 3 > widths[idx]) {
        widths[idx] = Math.min(maxWidth, len + 3);
      }
    });
  });
  ws['!cols'] = widths.map((wch) => ({ wch }));
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function summarizeParticipantTrials(
  trials: StudyTrialRecord[],
  part: StudyPartNumber,
  condition: StudyConditionType
) {
  const sub = trials.filter((t) => t.part === part && t.condition === condition);
  if (sub.length === 0) {
    return {
      accPct: null,
      firstGlanceAccPct: null,
      fbRevPct: null,
      meanRtMs: null,
      meanWrongAttempts: null,
      meanAlarmMs: null,
      meanWastedMs: null,
      meanEyesOffRoadMs: null
    };
  }
  const accPct = round1((sub.filter((t) => t.is_correct).length / sub.length) * 100);
  const firstGlanceAccPct = round1(
    (sub.filter((t) => t.is_correct && (t.wrong_attempts_count ?? 0) === 0).length / sub.length) * 100
  );
  const fbRevPct = round1((sub.filter((t) => t.is_front_back_reversal).length / sub.length) * 100);
  const rts = sub.map((t) => t.confirmed_rt_ms).filter((v): v is number => v !== null);
  const meanRtMs = rts.length > 0 ? Math.round(meanOf(rts)) : null;
  const meanWrongAttempts = Math.round(meanOf(sub.map((t) => t.wrong_attempts_count ?? 0)) * 100) / 100;
  const meanAlarmMs = Math.round(meanOf(sub.map((t) => t.alarm_duration_ms)));
  const meanWastedMs = Math.round(meanOf(sub.map((t) => t.wasted_alarm_ms)));
  const meanEyesOffRoadMs = Math.round(meanOf(sub.map((t) => t.eyes_off_road_ms)));
  return {
    accPct,
    firstGlanceAccPct,
    fbRevPct,
    meanRtMs,
    meanWrongAttempts,
    meanAlarmMs,
    meanWastedMs,
    meanEyesOffRoadMs
  };
}

function buildOverviewSheet(sessions: ExportableSession[]): SheetRows {
  const p1Metrics = PART1_CONDITIONS.map((c) => aggregateByCondition(sessions, 1, c));
  const p2Metrics = PART2_CONDITIONS.map((c) => aggregateByCondition(sessions, 2, c));
  const spatialPers = p2Metrics[2];
  const trad = p2Metrics[0];
  const gaze = p2Metrics[3];
  const activePers = spatialPers.trialCount > 0 ? spatialPers : trad;
  const alarmSavedMs = activePers.meanAlarmDurationMs - gaze.meanAlarmDurationMs;
  const alarmSavedPct =
    activePers.meanAlarmDurationMs > 0
      ? round1((alarmSavedMs / activePers.meanAlarmDurationMs) * 100)
      : 0;

  const totalTrials = sessions.reduce((acc, s) => acc + (s.trials?.length || 0), 0);
  const totalSurveys = sessions.reduce((acc, s) => acc + (s.surveys?.length || 0), 0);

  const rows: SheetRows = [
    ['AURA Drive — Empirical Study Analytics Workbook'],
    ['Generated At (ISO)', new Date().toISOString()],
    ['Total Participants', sessions.length],
    ['Part 1 Completed', sessions.filter((s) => s.part1_completed).length],
    ['Part 2 Completed', sessions.filter((s) => s.part2_completed).length],
    ['Total Trial Records', totalTrials],
    ['Total Survey Records', totalSurveys],
    [],
    ['PART 1: SPATIAL LOCALIZATION BY CONDITION'],
    [
      'Condition Label',
      'Condition Code',
      'Participants (n)',
      'Total Trials',
      'Accuracy (%)',
      'Front-Back Reversals (%)',
      'Left-Right Reversals (%)',
      'Mean RT (ms)',
      'Median RT (ms)'
    ]
  ];

  p1Metrics.forEach((m) => {
    rows.push([
      CONDITION_META[m.condition].label,
      m.condition,
      m.participantCount,
      m.trialCount,
      m.accuracyPct,
      m.frontBackReversalPct,
      m.leftRightReversalPct,
      m.meanRtMs,
      m.medianRtMs
    ]);
  });

  rows.push([]);
  rows.push(['UNIFIED / PART 2: CLOSED-LOOP SPATIAL & GAZE-CONTINGENT EVALUATION']);
  rows.push([
    'Condition Label',
    'Condition Code',
    'Participants (n)',
    'Total Trials',
    'Confirmed Accuracy (%)',
    'First-Glance Accuracy (%)',
    'Mean Wrong Glances',
    'Mean RT (ms)',
    'Mean Alarm Duration (ms)',
    'Mean Wasted Post-Glance Blare (ms)',
    'Mean Beep Pulses',
    'Mean Eyes-Off-Road (ms)'
  ]);

  p2Metrics.forEach((m) => {
    rows.push([
      CONDITION_META[m.condition].label,
      m.condition,
      m.participantCount,
      m.trialCount,
      m.accuracyPct,
      m.firstGlanceAccuracyPct,
      m.meanWrongAttempts,
      m.meanRtMs,
      m.meanAlarmDurationMs,
      m.meanWastedAlarmMs,
      m.meanBeepPulses,
      m.meanEyesOffRoadMs
    ]);
  });

  rows.push([]);
  rows.push([
    `ALARM DURATION REDUCTION (${CONDITION_META[activePers.condition].shortLabel.toUpperCase()} vs GAZE-CONTINGENT 3D)`
  ]);
  rows.push(['Alarm Duration Saved (ms)', alarmSavedMs]);
  rows.push(['Alarm Duration Saved (%)', alarmSavedPct]);

  return rows;
}

function buildParticipantSummarySheet(sessions: ExportableSession[]): SheetRows {
  const rows: SheetRows = [
    [
      'participant_id',
      'study_version',
      'session_id',
      'source',
      'sync_status',
      'created_at',
      'updated_at',
      'input_mode',
      'audio_output_device',
      'webcam_label',
      'webcam_fps_avg',
      'cv_confidence_avg',
      'part1_condition_order',
      'part2_condition_order',
      'part1_completed',
      'part2_completed',
      'completed_blocks_count',
      'completed_blocks',
      'trials_count',
      'surveys_count',
      'mono_acc_pct',
      'mono_fb_rev_pct',
      'mono_mean_rt_ms',
      'stereo_acc_pct',
      'stereo_fb_rev_pct',
      'stereo_mean_rt_ms',
      'spatial3d_acc_pct',
      'spatial3d_fb_rev_pct',
      'spatial3d_mean_rt_ms',
      'trad_first_glance_acc_pct',
      'trad_alarm_ms',
      'trad_wasted_ms',
      'trad_confirmed_rt_ms',
      'trad_eyes_off_road_ms',
      'stereo_pers_first_glance_acc_pct',
      'stereo_pers_alarm_ms',
      'stereo_pers_wasted_ms',
      'stereo_pers_confirmed_rt_ms',
      'stereo_pers_eyes_off_road_ms',
      'spatial3d_pers_first_glance_acc_pct',
      'spatial3d_pers_alarm_ms',
      'spatial3d_pers_wasted_ms',
      'spatial3d_pers_confirmed_rt_ms',
      'spatial3d_pers_eyes_off_road_ms',
      'gaze3d_first_glance_acc_pct',
      'gaze3d_alarm_ms',
      'gaze3d_wasted_ms',
      'gaze3d_confirmed_rt_ms',
      'gaze3d_eyes_off_road_ms',
      'age_group',
      'driving_experience',
      'headphone_type',
      'spatial_audio_familiarity',
      'p1_preferred_condition',
      'p2_preferred_condition',
      'umux_capabilities',
      'umux_ease',
      'umux_lite_score',
      'sus_equivalent_score',
      'webcam_reliability',
      'wrap_up_comment',
      'notes'
    ]
  ];

  sessions.forEach((s) => {
    const trials = s.trials || [];
    const mono = summarizeParticipantTrials(trials, 1, 'MONO_BASELINE');
    const stereo = summarizeParticipantTrials(trials, 1, 'STEREO_BASELINE');
    const spatial = summarizeParticipantTrials(trials, 1, 'SPATIAL_3D');
    const trad = summarizeParticipantTrials(trials, 2, 'TRADITIONAL_PERSISTENT');
    const stereoPers = summarizeParticipantTrials(trials, 2, 'STEREO_PERSISTENT');
    const spatialPers = summarizeParticipantTrials(trials, 2, 'SPATIAL_3D_PERSISTENT');
    const gaze = summarizeParticipantTrials(trials, 2, 'GAZE_CONTINGENT_3D');

    const notesText = s.notes
      ? Object.entries(s.notes)
          .filter(([, text]) => Boolean(text && text.trim()))
          .map(([k, text]) => `${k}: ${text.trim()}`)
          .join(' | ')
      : '';

    rows.push([
      s.participant_id,
      s.study_version || 'v1',
      s.session_id || '',
      s.source || 'LOCAL_BROWSER',
      s.sync_status || 'PENDING',
      s.created_at || '',
      s.updated_at || '',
      s.hardware_info?.input_mode || '',
      s.hardware_info?.audio_output_device || '',
      s.hardware_info?.webcam_label || '',
      s.hardware_info?.webcam_fps_avg ?? null,
      s.hardware_info?.cv_confidence_avg ?? null,
      (s.part1_condition_order || []).join(' > '),
      (s.part2_condition_order || []).join(' > '),
      s.part1_completed ? 1 : 0,
      s.part2_completed ? 1 : 0,
      (s.completed_blocks || []).length,
      (s.completed_blocks || []).join(', '),
      trials.length,
      (s.surveys || []).length,
      mono.accPct,
      mono.fbRevPct,
      mono.meanRtMs,
      stereo.accPct,
      stereo.fbRevPct,
      stereo.meanRtMs,
      spatial.accPct,
      spatial.fbRevPct,
      spatial.meanRtMs,
      trad.firstGlanceAccPct,
      trad.meanAlarmMs,
      trad.meanWastedMs,
      trad.meanRtMs,
      trad.meanEyesOffRoadMs,
      stereoPers.firstGlanceAccPct,
      stereoPers.meanAlarmMs,
      stereoPers.meanWastedMs,
      stereoPers.meanRtMs,
      stereoPers.meanEyesOffRoadMs,
      spatialPers.firstGlanceAccPct,
      spatialPers.meanAlarmMs,
      spatialPers.meanWastedMs,
      spatialPers.meanRtMs,
      spatialPers.meanEyesOffRoadMs,
      gaze.firstGlanceAccPct,
      gaze.meanAlarmMs,
      gaze.meanWastedMs,
      gaze.meanRtMs,
      gaze.meanEyesOffRoadMs,
      s.participant_profile?.age_group || '',
      s.participant_profile?.driving_experience || '',
      s.participant_profile?.headphone_type || '',
      s.participant_profile?.spatial_audio_familiarity ?? null,
      s.wrap_up?.part1_preferred_condition || '',
      s.wrap_up?.part2_preferred_condition || '',
      s.wrap_up?.umux_capabilities ?? null,
      s.wrap_up?.umux_ease ?? null,
      s.wrap_up?.umux_lite_score ?? null,
      s.wrap_up?.sus_equivalent_score ?? null,
      s.wrap_up?.webcam_reliability ?? null,
      s.wrap_up?.overall_comment || '',
      notesText
    ]);
  });

  return rows;
}

function buildRawTrialsSheet(sessions: ExportableSession[]): SheetRows {
  const rows: SheetRows = [
    [
      'participant_id',
      'session_id',
      'session_seed',
      'part',
      'condition',
      'condition_label',
      'condition_order',
      'trial_index',
      'target_zone',
      'threat_azimuth_deg',
      'onset_timestamp_ms',
      'first_response_ms',
      'confirmed_rt_ms',
      'response_zone',
      'is_correct',
      'is_front_back_reversal',
      'is_left_right_reversal',
      'wrong_attempts_count',
      'alarm_duration_ms',
      'wasted_alarm_ms',
      'beep_pulse_count',
      'eyes_off_road_ms',
      'cv_confidence_avg',
      'input_mode',
      'audio_output_device',
      'webcam_fps_avg',
      'timestamp_iso'
    ]
  ];

  sessions.forEach((s) => {
    const dev = s.hardware_info?.audio_output_device || '';
    const fps = s.hardware_info?.webcam_fps_avg ?? null;
    const mode = s.hardware_info?.input_mode || '';
    (s.trials || []).forEach((t) => {
      rows.push([
        t.participant_id,
        s.session_id || '',
        t.session_seed,
        t.part,
        t.condition,
        CONDITION_META[t.condition]?.shortLabel || t.condition,
        t.condition_order,
        t.trial_index,
        t.target_zone,
        t.threat_azimuth_deg,
        t.onset_timestamp_ms,
        t.first_response_ms,
        t.confirmed_rt_ms,
        t.response_zone,
        t.is_correct ? 1 : 0,
        t.is_front_back_reversal ? 1 : 0,
        t.is_left_right_reversal ? 1 : 0,
        t.wrong_attempts_count,
        t.alarm_duration_ms,
        t.wasted_alarm_ms,
        t.beep_pulse_count,
        t.eyes_off_road_ms,
        t.cv_confidence_avg,
        mode,
        dev,
        fps,
        t.timestamp_iso
      ]);
    });
  });

  return rows;
}

function buildSurveyResponsesSheet(sessions: ExportableSession[]): SheetRows {
  const questionById = new Map(SURVEY_QUESTIONS.map((q) => [q.id, q]));
  const rows: SheetRows = [
    [
      'participant_id',
      'part',
      'condition',
      'condition_label',
      'condition_order',
      'question_id',
      'category',
      'prompt',
      'lower_is_better',
      'initial_score',
      'final_score',
      'score_delta',
      'block_note',
      'timestamp_iso'
    ]
  ];

  sessions.forEach((s) => {
    (s.surveys || []).forEach((sr) => {
      const qMeta = questionById.get(sr.question_id);
      const note = s.notes?.[`PART${sr.part}#${sr.condition}`] || '';
      rows.push([
        sr.participant_id,
        sr.part,
        sr.condition,
        CONDITION_META[sr.condition]?.shortLabel || sr.condition,
        sr.condition_order,
        sr.question_id,
        qMeta?.category || sr.question_id,
        qMeta?.prompt || '',
        qMeta?.lowerIsBetter ? 1 : 0,
        sr.initial_score,
        sr.final_score,
        sr.score_delta,
        note,
        sr.timestamp_iso
      ]);
    });
  });

  return rows;
}

function buildSurveySummarySheet(sessions: ExportableSession[]): SheetRows {
  const rows: SheetRows = [
    [
      'part',
      'question_id',
      'category',
      'prompt',
      'interpretation',
      'condition',
      'condition_label',
      'n',
      'initial_mean',
      'final_mean',
      'mean_delta'
    ]
  ];

  const p1Agg = aggregateSurveys(sessions, 1, PART1_CONDITIONS);
  const p2Agg = aggregateSurveys(sessions, 2, PART2_CONDITIONS);

  [
    { part: 1, conds: PART1_CONDITIONS as StudyConditionType[], data: p1Agg },
    { part: 2, conds: PART2_CONDITIONS as StudyConditionType[], data: p2Agg }
  ].forEach(({ part, conds, data }) => {
    data.forEach((q) => {
      conds.forEach((cond) => {
        const stat = q.byCondition[cond];
        rows.push([
          part,
          q.questionId,
          q.category,
          q.prompt,
          q.lowerIsBetter ? 'Lower better' : 'Higher better',
          cond,
          CONDITION_META[cond].shortLabel,
          stat?.n ?? 0,
          stat && stat.n > 0 ? stat.initialMean : null,
          stat && stat.n > 0 ? stat.finalMean : null,
          stat && stat.n > 0 ? stat.meanDelta : null
        ]);
      });
    });
  });

  return rows;
}

function buildPairedStatsSheet(sessions: ExportableSession[]): SheetRows {
  const accRatio = (trials: StudyTrialRecord[]) =>
    trials.length ? (trials.filter((t) => t.is_correct).length / trials.length) * 100 : null;
  const firstGlanceRatio = (trials: StudyTrialRecord[]) =>
    trials.length
      ? (trials.filter((t) => t.is_correct && (t.wrong_attempts_count ?? 0) === 0).length /
          trials.length) *
        100
      : null;
  const fbRatio = (trials: StudyTrialRecord[]) =>
    trials.length ? (trials.filter((t) => t.is_front_back_reversal).length / trials.length) * 100 : null;
  const meanRt = (trials: StudyTrialRecord[]) => {
    const rts = trials.map((t) => t.confirmed_rt_ms).filter((v): v is number => v !== null);
    return rts.length ? rts.reduce((a, b) => a + b, 0) / rts.length : null;
  };
  const meanAlarm = (trials: StudyTrialRecord[]) =>
    trials.length ? trials.reduce((a, b) => a + b.alarm_duration_ms, 0) / trials.length : null;
  const meanWasted = (trials: StudyTrialRecord[]) =>
    trials.length ? trials.reduce((a, b) => a + b.wasted_alarm_ms, 0) / trials.length : null;
  const meanEyesOff = (trials: StudyTrialRecord[]) =>
    trials.length ? trials.reduce((a, b) => a + b.eyes_off_road_ms, 0) / trials.length : null;

  const comparisons = [
    computePairedComparison(
      sessions,
      'Part 2 Total Alarm Duration (ms)',
      'Alarm ms',
      2,
      'SPATIAL_3D_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanAlarm
    ),
    computePairedComparison(
      sessions,
      'Part 2 Wasted Post-Glance Alarm (ms)',
      'Wasted ms',
      2,
      'SPATIAL_3D_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanWasted
    ),
    computePairedComparison(
      sessions,
      'Part 2 Mirror Reaction Time (ms)',
      'Mean RT (ms)',
      2,
      'SPATIAL_3D_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanRt
    ),
    computePairedComparison(
      sessions,
      'Part 2 Eyes-Off-Road Duration (ms)',
      'Eyes Off ms',
      2,
      'SPATIAL_3D_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanEyesOff
    ),
    computePairedComparison(
      sessions,
      'Part 2 First-Glance Accuracy (%)',
      '1st-Glance %',
      2,
      'SPATIAL_3D_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      firstGlanceRatio
    ),
    computePairedComparison(
      sessions,
      'Unified First-Glance Accuracy (%)',
      '1st-Glance %',
      2,
      'TRADITIONAL_PERSISTENT',
      'STEREO_PERSISTENT',
      firstGlanceRatio
    ),
    computePairedComparison(
      sessions,
      'Unified Mirror Reaction Time (ms)',
      'Mean RT (ms)',
      2,
      'TRADITIONAL_PERSISTENT',
      'STEREO_PERSISTENT',
      meanRt
    ),
    computePairedComparison(
      sessions,
      'Unified Mirror Reaction Time (ms)',
      'Mean RT (ms)',
      2,
      'STEREO_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanRt
    ),
    computePairedComparison(
      sessions,
      'Unified Total Alarm Duration (ms)',
      'Alarm ms',
      2,
      'STEREO_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanAlarm
    ),
    computePairedComparison(
      sessions,
      'Unified Wasted Post-Glance Alarm (ms)',
      'Wasted ms',
      2,
      'STEREO_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanWasted
    ),
    computePairedComparison(
      sessions,
      'Unified First-Glance Accuracy (%)',
      '1st-Glance %',
      2,
      'TRADITIONAL_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      firstGlanceRatio
    ),
    computePairedComparison(
      sessions,
      'Unified Mirror Reaction Time (ms)',
      'Mean RT (ms)',
      2,
      'TRADITIONAL_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanRt
    ),
    computePairedComparison(
      sessions,
      'Total Alarm Duration (ms)',
      'Alarm ms',
      2,
      'TRADITIONAL_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanAlarm
    ),
    computePairedComparison(
      sessions,
      'Wasted Post-Glance Alarm (ms)',
      'Wasted ms',
      2,
      'TRADITIONAL_PERSISTENT',
      'GAZE_CONTINGENT_3D',
      meanWasted
    ),
    computePairedComparison(
      sessions,
      'Part 1 Localization Accuracy (%)',
      'Accuracy %',
      1,
      'STEREO_BASELINE',
      'SPATIAL_3D',
      accRatio
    ),
    computePairedComparison(
      sessions,
      'Part 1 Localization Accuracy (%)',
      'Accuracy %',
      1,
      'MONO_BASELINE',
      'SPATIAL_3D',
      accRatio
    ),
    computePairedComparison(
      sessions,
      'Front-Back Confusion Rate (%)',
      'Reversal %',
      1,
      'STEREO_BASELINE',
      'SPATIAL_3D',
      fbRatio
    ),
    computePairedComparison(
      sessions,
      'Localization Reaction Time (ms)',
      'Mean RT (ms)',
      1,
      'STEREO_BASELINE',
      'SPATIAL_3D',
      meanRt
    )
  ];

  const rows: SheetRows = [
    [
      'comparison',
      'metric',
      'baseline_condition',
      'proposed_condition',
      'n',
      'mean_baseline',
      'mean_proposed',
      'delta',
      't_stat',
      'df',
      'p_value',
      'significant_p05',
      'cohens_d'
    ]
  ];

  comparisons.forEach((r) => {
    rows.push([
      r.label,
      r.metricName,
      CONDITION_META[r.condA].shortLabel,
      CONDITION_META[r.condB].shortLabel,
      r.n,
      r.meanA,
      r.meanB,
      r.diff,
      r.n >= 2 ? r.tStat : null,
      r.n >= 2 ? r.df : null,
      r.n >= 2 ? r.pValue : null,
      r.n >= 2 ? (r.pValue < 0.05 ? 1 : 0) : null,
      r.n >= 2 ? r.cohensD : null
    ]);
  });

  return rows;
}

function buildConfusionMatricesSheet(sessions: ExportableSession[]): SheetRows {
  const cols = [...ZONES_ORDER, 'TIMEOUT'] as const;
  const rows: SheetRows = [];

  PART1_CONDITIONS.forEach((cond, idx) => {
    if (idx > 0) rows.push([]);
    rows.push([`${CONDITION_META[cond].label} (${cond}) — Confusion Matrix`]);
    rows.push(['Target \\ Response', ...cols.map((c) => ZONE_SHORT[c]), 'Row Total', 'Row Accuracy (%)']);
    const matrix = buildConfusionMatrix(sessions, cond);
    ZONES_ORDER.forEach((target) => {
      const rowMap = matrix[target];
      const counts = cols.map((c) => rowMap[c] || 0);
      const total = counts.reduce((a, b) => a + b, 0);
      const diag = rowMap[target] || 0;
      const acc = total > 0 ? round1((diag / total) * 100) : null;
      rows.push([ZONE_SHORT[target], ...counts, total, acc]);
    });
  });

  return rows;
}

export async function buildStudyWorkbook(
  sessions: ExportableSession[]
): Promise<XLSXType.WorkBook> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();

  const sheetSpecs: Array<{ name: string; rows: SheetRows }> = [
    { name: 'Overview_KPIs', rows: buildOverviewSheet(sessions) },
    { name: 'Participant_Summary', rows: buildParticipantSummarySheet(sessions) },
    { name: 'Raw_Trials', rows: buildRawTrialsSheet(sessions) },
    { name: 'Survey_Responses', rows: buildSurveyResponsesSheet(sessions) },
    { name: 'Survey_Summary', rows: buildSurveySummarySheet(sessions) },
    { name: 'Paired_Stats', rows: buildPairedStatsSheet(sessions) },
    { name: 'Confusion_Matrices', rows: buildConfusionMatricesSheet(sessions) }
  ];

  sheetSpecs.forEach(({ name, rows }) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    autoFitColumns(ws, rows);
    XLSX.utils.book_append_sheet(wb, ws, name);
  });

  return wb;
}

export async function buildStudyWorkbookBuffer(
  sessions: ExportableSession[]
): Promise<Uint8Array> {
  const XLSX = await import('xlsx');
  const wb = await buildStudyWorkbook(sessions);
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
  return out instanceof Uint8Array ? out : new Uint8Array(out);
}

export async function exportStudyWorkbookXlsx(
  sessions: ExportableSession[],
  filename?: string
): Promise<void> {
  const buffer = await buildStudyWorkbookBuffer(sessions);
  const stamp = new Date().toISOString().slice(0, 10);
  const finalName = filename || `aura_study_report_${stamp}.xlsx`;
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  triggerFileDownload(
    finalName,
    copy.buffer,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}
