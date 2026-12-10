import {
  Part1Condition,
  Part2Condition,
  STUDY_PARAMETERS,
  StudyConditionType,
  StudyPartNumber
} from '../config/studyConfig';
import { ProxyTarget } from '../types/threats';

export interface StudyTrialRecord {
  participant_id: string;
  session_seed: number;
  part: StudyPartNumber;
  condition: StudyConditionType;
  condition_order: number;
  trial_index: number;
  target_zone: ProxyTarget;
  threat_azimuth_deg: number;
  onset_timestamp_ms: number;
  first_response_ms: number | null;
  confirmed_rt_ms: number | null;
  response_zone: ProxyTarget | 'TIMEOUT';
  is_correct: boolean;
  is_front_back_reversal: boolean;
  is_left_right_reversal: boolean;
  wrong_attempts_count: number;
  alarm_duration_ms: number;
  wasted_alarm_ms: number;
  beep_pulse_count: number;
  eyes_off_road_ms: number;
  cv_confidence_avg: number;
  timestamp_iso: string;
}

export interface StudySurveyRecord {
  participant_id: string;
  part: StudyPartNumber;
  question_id: string;
  condition: StudyConditionType;
  condition_order: number;
  initial_score: number;
  final_score: number;
  score_delta: number;
  timestamp_iso: string;
}

export interface StudyHardwareInfo {
  audio_output_device: string;
  webcam_label: string;
  webcam_fps_avg: number;
  cv_confidence_avg: number;
  input_mode: 'WEBCAM_MEDIAPIPE' | 'SIMULATION_FALLBACK';
  user_agent: string;
}

export interface ParticipantProfile {
  age_group: '<20' | '20-24' | '25-29' | '30+' | '';
  driving_experience: 'NONE' | 'UNDER_1Y' | '1_TO_3Y' | 'OVER_3Y' | '';
  headphone_type: 'OVER_EAR' | 'IN_EAR' | 'GAMING_OPEN' | '';
  spatial_audio_familiarity: number; // 1 (None) to 5 (Very familiar)
}

export interface StudyWrapUpRecord {
  part1_preferred_condition: Part1Condition | 'NO_PREFERENCE';
  part1_preferred_label: string;
  part2_preferred_condition: Part2Condition | 'NO_PREFERENCE';
  part2_preferred_label: string;
  umux_capabilities: number; // 1..7 Likert
  umux_ease: number; // 1..7 Likert
  umux_lite_score: number; // 0..100
  sus_equivalent_score: number; // 0..100 (Lewis et al. 2013 regression: 0.65 * UMUX-Lite + 22.9)
  webcam_reliability: number; // 1..7 Likert
  overall_comment?: string;
  timestamp_iso: string;
}

export type SyncStatus = 'SYNCED' | 'PENDING' | 'LOCAL_FALLBACK';

export interface StudySessionBundle {
  participant_id: string;
  study_version?: string;
  session_id?: string;
  created_at: string;
  updated_at: string;
  hardware_info: StudyHardwareInfo;
  participant_profile?: ParticipantProfile;
  part1_condition_order: Part1Condition[];
  part2_condition_order: Part2Condition[];
  part1_completed: boolean;
  part2_completed: boolean;
  completed_blocks: string[];
  synced_blocks?: string[];
  last_synced_at?: string;
  notes?: Record<string, string>;
  trials: StudyTrialRecord[];
  surveys: StudySurveyRecord[];
  wrap_up?: StudyWrapUpRecord;
  sync_status: SyncStatus;
  last_sync_error?: string;
  s3_key?: string;
}

const LOCAL_STORAGE_KEY = 'aura_hci_study_sessions_v1';

export function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function isValidParticipantId(pid: string): boolean {
  return /^P_\d{2,3}$/.test(pid.trim());
}

/**
 * Normalizes flexible inputs like "1", "p1", "P_1", "12" into canonical "P_01", "P_12", etc.
 */
export function normalizeParticipantId(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  const match = cleaned.match(/^(?:P_?)?(\d{1,3})$/);
  if (!match) return cleaned;
  const num = parseInt(match[1], 10);
  if (Number.isNaN(num)) return cleaned;
  if (num < 100) {
    return `P_${String(num).padStart(2, '0')}`;
  }
  return `P_${num}`;
}

export function loadAllLocalSessions(): StudySessionBundle[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch {
    return [];
  }
}

export function loadLocalSession(participantId: string): StudySessionBundle | null {
  const all = loadAllLocalSessions();
  return all.find((s) => s.participant_id === participantId) || null;
}

export function hasLocalSession(participantId: string): boolean {
  return loadLocalSession(participantId) !== null;
}

/**
 * Suggests the next unused Participant ID (P_01..P_999) based on local browser sessions
 * and an optional current Participant ID so multi-laptop blocks (e.g. P_101+, P_201+)
 * keep incrementing within their assigned range instead of resetting to P_01.
 */
export function suggestNextParticipantId(currentPid?: string): string {
  const usedNums = new Set<number>();
  let maxLocalNum = 0;
  loadAllLocalSessions().forEach((s) => {
    const m = s.participant_id.match(/^P_(\d{2,3})$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1) {
        usedNums.add(n);
        if (n > maxLocalNum) maxLocalNum = n;
      }
    }
  });

  let currentNum = 0;
  if (currentPid) {
    const cm = currentPid.trim().toUpperCase().match(/^P_(\d{2,3})$/);
    if (cm) {
      const parsed = parseInt(cm[1], 10);
      if (parsed >= 1) currentNum = parsed;
    }
  }

  let candidate =
    currentNum >= 1
      ? Math.max(maxLocalNum, currentNum) + 1
      : maxLocalNum > 0
        ? maxLocalNum + 1
        : 1;

  while (usedNums.has(candidate) && candidate < 999) {
    candidate += 1;
  }
  if (candidate > 999) candidate = 999;
  return candidate < 100 ? `P_${String(candidate).padStart(2, '0')}` : `P_${candidate}`;
}

export function saveSessionLocally(bundle: StudySessionBundle): void {
  try {
    const all = loadAllLocalSessions();
    const idx = all.findIndex((s) => s.participant_id === bundle.participant_id);
    const updated: StudySessionBundle = {
      ...bundle,
      updated_at: new Date().toISOString()
    };
    if (idx >= 0) {
      all[idx] = updated;
    } else {
      all.push(updated);
    }
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(all));
  } catch (err) {
    console.warn('[StudyTelemetry] Failed to write localStorage:', err);
  }
}

/**
 * Updates ONLY sync metadata on the freshest local session copy so background cloud requests
 * never clobber trials or surveys recorded while the request was in flight.
 */
export function updateLocalSessionSyncState(
  participantId: string,
  patch: Partial<
    Pick<
      StudySessionBundle,
      'sync_status' | 's3_key' | 'last_sync_error' | 'last_synced_at' | 'synced_blocks'
    >
  >
): StudySessionBundle | null {
  const existing = loadLocalSession(participantId);
  if (!existing) return null;
  const mergedSyncedBlocks = patch.synced_blocks
    ? Array.from(new Set([...(existing.synced_blocks || []), ...patch.synced_blocks]))
    : existing.synced_blocks;
  const updated: StudySessionBundle = {
    ...existing,
    ...patch,
    synced_blocks: mergedSyncedBlocks
  };
  saveSessionLocally(updated);
  return updated;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CloudSyncResult {
  ok: boolean;
  s3Key?: string;
  syncedBlocks?: string[];
  lastSyncedAt?: string;
  error?: string;
}

/**
 * Incrementally POSTs completed block telemetry & surveys to AWS API Gateway (`POST /ingest`)
 * with 2 automatic retries before falling back to local backup mode.
 */
export async function syncBlockToCloud(
  bundle: StudySessionBundle,
  part: StudyPartNumber,
  blockCondition: StudyConditionType,
  studyPasscode: string
): Promise<CloudSyncResult> {
  const blockKey = `PART${part}#${blockCondition}`;
  if (loadLocalSession(bundle.participant_id)) {
    updateLocalSessionSyncState(bundle.participant_id, {
      sync_status: 'PENDING',
      last_sync_error: undefined
    });
  }

  const baseUrl = STUDY_PARAMETERS.apiBaseUrl.replace(/\/+$/, '');
  if (!baseUrl) {
    const errMsg = 'Study API endpoint (VITE_STUDY_API_URL) is not configured in this build.';
    updateLocalSessionSyncState(bundle.participant_id, {
      sync_status: 'LOCAL_FALLBACK',
      last_sync_error: errMsg
    });
    return { ok: false, error: errMsg };
  }

  const blockTrials = bundle.trials.filter((t) => t.part === part && t.condition === blockCondition);
  const blockSurveys = bundle.surveys.filter((s) => s.part === part && s.condition === blockCondition);

  const correctCount = blockTrials.filter((t) => t.is_correct).length;
  const accuracyPct = blockTrials.length > 0 ? (correctCount / blockTrials.length) * 100 : 0;
  const rts = blockTrials
    .map((t) => t.confirmed_rt_ms)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const meanRtMs = rts.length > 0 ? Math.round(rts.reduce((a, b) => a + b, 0) / rts.length) : 0;
  const meanAlarmMs =
    blockTrials.length > 0
      ? Math.round(blockTrials.reduce((a, b) => a + b.alarm_duration_ms, 0) / blockTrials.length)
      : 0;
  const meanWastedMs =
    blockTrials.length > 0
      ? Math.round(blockTrials.reduce((a, b) => a + b.wasted_alarm_ms, 0) / blockTrials.length)
      : 0;

  const syncTimestamp = new Date().toISOString();
  const nextSyncedBlocks = Array.from(new Set([...(bundle.synced_blocks || []), blockKey]));
  const outboundBundle: StudySessionBundle = {
    ...bundle,
    sync_status: 'SYNCED',
    last_sync_error: undefined,
    last_synced_at: syncTimestamp,
    synced_blocks: nextSyncedBlocks
  };

  const payload = {
    participant_id: bundle.participant_id,
    part,
    condition: blockCondition,
    block_key: blockKey,
    summary: {
      total_trials: blockTrials.length,
      correct_trials: correctCount,
      accuracy_pct: Math.round(accuracyPct * 10) / 10,
      mean_rt_ms: meanRtMs,
      mean_alarm_duration_ms: meanAlarmMs,
      mean_wasted_alarm_ms: meanWastedMs,
      webcam_fps_avg: bundle.hardware_info.webcam_fps_avg,
      cv_confidence_avg: bundle.hardware_info.cv_confidence_avg,
      survey_count: blockSurveys.length
    },
    session_bundle: outboundBundle
  };

  let lastError = 'Unknown network error';
  const retryDelays = [600, 1400];

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetch(`${baseUrl}/ingest`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-study-token': studyPasscode
        },
        body: JSON.stringify(payload)
      });

      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`HTTP ${resp.status}: ${errBody || resp.statusText}`);
      }

      const data = (await resp.json()) as { ok?: boolean; s3_key?: string };
      const updatedLocal = updateLocalSessionSyncState(bundle.participant_id, {
        sync_status: 'SYNCED',
        last_sync_error: undefined,
        last_synced_at: syncTimestamp,
        synced_blocks: [blockKey],
        s3_key: data.s3_key || bundle.s3_key
      });
      return {
        ok: true,
        s3Key: data.s3_key,
        syncedBlocks: updatedLocal?.synced_blocks || nextSyncedBlocks,
        lastSyncedAt: syncTimestamp
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < retryDelays.length) {
        await delay(retryDelays[attempt]);
      }
    }
  }

  updateLocalSessionSyncState(bundle.participant_id, {
    sync_status: 'LOCAL_FALLBACK',
    last_sync_error: lastError
  });
  return { ok: false, error: lastError };
}

/**
 * Pushes a full local or imported StudySessionBundle to AWS using its latest completed block.
 */
export async function syncFullSessionToCloud(
  bundle: StudySessionBundle,
  studyPasscode: string
): Promise<CloudSyncResult> {
  const lastBlock = bundle.completed_blocks?.[bundle.completed_blocks.length - 1];
  if (lastBlock && lastBlock.includes('#')) {
    const [partStr, condStr] = lastBlock.split('#');
    const pNum: StudyPartNumber = partStr === 'PART1' ? 1 : 2;
    if (condStr) {
      return syncBlockToCloud(bundle, pNum, condStr as StudyConditionType, studyPasscode);
    }
  }
  const fallbackPart: StudyPartNumber =
    bundle.trials?.some((t) => t.part === 2) || bundle.part2_completed ? 2 : 1;
  const fallbackCond: StudyConditionType =
    bundle.trials?.[bundle.trials.length - 1]?.condition ||
    (fallbackPart === 2 ? 'GAZE_CONTINGENT_3D' : 'MONO_BASELINE');
  return syncBlockToCloud(bundle, fallbackPart, fallbackCond, studyPasscode);
}

/**
 * Parses an exported single-session or multi-session JSON backup into validated StudySessionBundle objects.
 */
export function importSessionsFromJson(rawText: string): StudySessionBundle[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Selected file is not valid JSON.');
  }

  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { sessions?: unknown[] }).sessions)
      ? (parsed as { sessions: unknown[] }).sessions
      : [parsed];

  const validSessions: StudySessionBundle[] = [];
  rawList.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    const obj = entry as Partial<StudySessionBundle>;
    if (typeof obj.participant_id !== 'string' || !obj.participant_id.trim()) return;
    const pid = normalizeParticipantId(obj.participant_id);
    if (!isValidParticipantId(pid)) return;
    if (!Array.isArray(obj.trials) && !Array.isArray(obj.surveys)) return;

    const nowIso = new Date().toISOString();
    validSessions.push({
      participant_id: pid,
      study_version: typeof obj.study_version === 'string' ? obj.study_version : undefined,
      session_id: obj.session_id || generateSessionId(),
      created_at: obj.created_at || nowIso,
      updated_at: obj.updated_at || nowIso,
      hardware_info: {
        audio_output_device: obj.hardware_info?.audio_output_device || 'Imported Backup',
        webcam_label: obj.hardware_info?.webcam_label || 'Imported Backup',
        webcam_fps_avg: Number(obj.hardware_info?.webcam_fps_avg || 0),
        cv_confidence_avg: Number(obj.hardware_info?.cv_confidence_avg || 0),
        input_mode:
          obj.hardware_info?.input_mode === 'WEBCAM_MEDIAPIPE'
            ? 'WEBCAM_MEDIAPIPE'
            : 'SIMULATION_FALLBACK',
        user_agent: obj.hardware_info?.user_agent || 'Imported JSON'
      },
      part1_condition_order: Array.isArray(obj.part1_condition_order)
        ? obj.part1_condition_order
        : ['MONO_BASELINE', 'STEREO_BASELINE', 'SPATIAL_3D'],
      part2_condition_order: Array.isArray(obj.part2_condition_order)
        ? obj.part2_condition_order
        : ['SPATIAL_3D_PERSISTENT', 'GAZE_CONTINGENT_3D'],
      participant_profile: obj.participant_profile,
      part1_completed: Boolean(obj.part1_completed),
      part2_completed: Boolean(obj.part2_completed),
      completed_blocks: Array.isArray(obj.completed_blocks) ? obj.completed_blocks : [],
      synced_blocks: Array.isArray(obj.synced_blocks) ? obj.synced_blocks : undefined,
      last_synced_at: obj.last_synced_at,
      notes: obj.notes && typeof obj.notes === 'object' ? obj.notes : undefined,
      trials: Array.isArray(obj.trials) ? obj.trials : [],
      surveys: Array.isArray(obj.surveys) ? obj.surveys : [],
      wrap_up: obj.wrap_up,
      sync_status: obj.sync_status || 'LOCAL_FALLBACK',
      last_sync_error: obj.last_sync_error,
      s3_key: obj.s3_key
    });
  });

  if (validSessions.length === 0) {
    throw new Error('No valid study participant sessions found in the JSON file.');
  }

  return validSessions;
}

export function triggerFileDownload(filename: string, content: BlobPart, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadSessionJson(bundle: StudySessionBundle) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  triggerFileDownload(
    `aura_study_${bundle.participant_id}_${stamp}.json`,
    JSON.stringify(bundle, null, 2),
    'application/json'
  );
}

function escapeCsv(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportAllToTrialsCsv(sessions: StudySessionBundle[]): string {
  const headers = [
    'participant_id',
    'study_version',
    'session_seed',
    'part',
    'condition',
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
    'audio_output_device',
    'webcam_fps_avg',
    'timestamp_iso'
  ];

  const rows: string[] = [headers.join(',')];
  sessions.forEach((s) => {
    const dev = s.hardware_info?.audio_output_device || '';
    const fps = s.hardware_info?.webcam_fps_avg ?? '';
    (s.trials || []).forEach((t) => {
      rows.push(
        [
          t.participant_id,
          s.study_version || 'v1',
          t.session_seed,
          t.part,
          t.condition,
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
          dev,
          fps,
          t.timestamp_iso
        ]
          .map(escapeCsv)
          .join(',')
      );
    });
  });

  return '\uFEFF' + rows.join('\n');
}

export function exportAllToSurveysCsv(sessions: StudySessionBundle[]): string {
  const headers = [
    'participant_id',
    'study_version',
    'part',
    'question_id',
    'condition',
    'condition_order',
    'initial_score',
    'final_score',
    'score_delta',
    'timestamp_iso'
  ];

  const rows: string[] = [headers.join(',')];
  sessions.forEach((s) => {
    (s.surveys || []).forEach((q) => {
      rows.push(
        [
          q.participant_id,
          s.study_version || 'v1',
          q.part,
          q.question_id,
          q.condition,
          q.condition_order,
          q.initial_score,
          q.final_score,
          q.score_delta,
          q.timestamp_iso
        ]
          .map(escapeCsv)
          .join(',')
      );
    });
  });

  return '\uFEFF' + rows.join('\n');
}
