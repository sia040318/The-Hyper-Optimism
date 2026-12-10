import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  CONDITION_META,
  Part1Condition,
  Part2Condition,
  STUDY_PARAMETERS,
  StudyConditionType
} from '../../config/studyConfig';
import {
  StudySessionBundle,
  exportAllToSurveysCsv,
  exportAllToTrialsCsv,
  importSessionsFromJson,
  loadAllLocalSessions,
  syncFullSessionToCloud,
  triggerFileDownload,
  updateLocalSessionSyncState
} from '../../services/StudyTelemetryService';
import { exportStudyWorkbookXlsx } from '../../services/StudyExcelExportService';
import {
  ZONES_ORDER,
  aggregateByCondition,
  aggregateSurveys,
  buildConfusionMatrix,
  computePairedComparison
} from '../../utils/studyStats';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import {
  ArrowUpDown,
  Calendar,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  HardDrive,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Upload,
  X
} from 'lucide-react';

interface AdminSessionRecord extends StudySessionBundle {
  presigned_url?: string | null;
  source?: 'AWS_CLOUD' | 'LOCAL_BROWSER' | 'IMPORTED_JSON';
}

interface AdminDashboardProps {
  isOpen: boolean;
  onClose: () => void;
}

const ADMIN_SESSION_KEY = 'aura_admin_session_pwd_v1';

const ZONE_SHORT: Record<string, string> = {
  LEFT_MIRROR: 'LEFT',
  RIGHT_MIRROR: 'RIGHT',
  REAR_MIRROR: 'REAR',
  FRONT_WINDSHIELD: 'FRONT',
  TIMEOUT: 'T/O'
};

const CHART_BAR_COLOR: Record<StudyConditionType, string> = {
  MONO_BASELINE: '#52525b',
  STEREO_BASELINE: '#a1a1aa',
  SPATIAL_3D: '#38bdf8',
  TRADITIONAL_PERSISTENT: '#f87171',
  STEREO_PERSISTENT: '#fbbf24',
  SPATIAL_3D_PERSISTENT: '#38bdf8',
  GAZE_CONTINGENT_3D: '#34d399'
};

const MIRROR_ZONES_ORDER = ['LEFT_MIRROR', 'RIGHT_MIRROR', 'REAR_MIRROR'] as const;

type DatePreset = 'ALL' | 'TODAY' | 'CUSTOM';
type SortField = 'DATE' | 'PID' | 'ACCURACY' | 'RT' | 'TRIALS';

function toLocalDateTimeInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getSessionTimestampMs(s: StudySessionBundle): number {
  const raw = s.updated_at || s.created_at;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseParticipantSortNum(pid: string): number {
  const m = pid.match(/\d+/);
  return m ? parseInt(m[0], 10) : Number.MAX_SAFE_INTEGER;
}

function computeSessionQuickStats(s: StudySessionBundle): {
  accuracyPct: number | null;
  meanRtMs: number | null;
} {
  const trials = s.trials || [];
  if (trials.length === 0) {
    return { accuracyPct: null, meanRtMs: null };
  }
  const firstTryCorrect = trials.filter(
    (t) => t.is_correct && (t.wrong_attempts_count ?? 0) === 0
  ).length;
  const accuracyPct = Math.round((firstTryCorrect / trials.length) * 1000) / 10;
  const rts = trials
    .map((t) => t.confirmed_rt_ms)
    .filter((v): v is number => typeof v === 'number' && v >= 0);
  const meanRtMs =
    rts.length > 0 ? Math.round(rts.reduce((a, b) => a + b, 0) / rts.length) : null;
  return { accuracyPct, meanRtMs };
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ isOpen, onClose }) => {
  const [passwordInput, setPasswordInput] = useState('');
  const [authPassword, setAuthPassword] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(ADMIN_SESSION_KEY);
    } catch {
      return null;
    }
  });
  const [offlineLocalMode, setOfflineLocalMode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [sessions, setSessions] = useState<AdminSessionRecord[]>([]);
  const [importedSessions, setImportedSessions] = useState<AdminSessionRecord[]>([]);
  const [includeLocalFallback, setIncludeLocalFallback] = useState(() => loadAllLocalSessions().length > 0);
  const [excludeTestRuns, setExcludeTestRuns] = useState(true);
  const [cohortFilter, setCohortFilter] = useState<'ALL' | 'V4' | 'V3' | 'V2' | 'V1'>('ALL');
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [fromDateTime, setFromDateTime] = useState('');
  const [toDateTime, setToDateTime] = useState('');
  const [completedOnly, setCompletedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortField>('DATE');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);

  const [isExportingXlsx, setIsExportingXlsx] = useState(false);
  const [isPushingCloud, setIsPushingCloud] = useState(false);
  const [pushingPid, setPushingPid] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'STATS' | 'SURVEYS' | 'SESSIONS'>('OVERVIEW');
  const [inspectedSession, setInspectedSession] = useState<AdminSessionRecord | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const apiBase = STUDY_PARAMETERS.apiBaseUrl.replace(/\/+$/, '');

  const fetchResults = useCallback(
    async (pwd: string) => {
      if (!apiBase) {
        setDataError('VITE_STUDY_API_URL is not configured in this build.');
        return;
      }
      setIsLoadingData(true);
      setDataError(null);
      try {
        const resp = await fetch(`${apiBase}/admin/results`, {
          method: 'GET',
          headers: {
            'x-admin-password': pwd
          }
        });
        if (resp.status === 401) {
          sessionStorage.removeItem(ADMIN_SESSION_KEY);
          setAuthPassword(null);
          setAuthError('Session expired or invalid admin password.');
          return;
        }
        if (!resp.ok) {
          const text = await resp.text();
          throw new Error(`HTTP ${resp.status}: ${text}`);
        }
        const data = (await resp.json()) as { sessions?: AdminSessionRecord[] };
        const cloudSessions = (data.sessions || []).map((s) => ({
          ...s,
          source: 'AWS_CLOUD' as const
        }));
        setSessions(cloudSessions);
      } catch (err) {
        setDataError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLoadingData(false);
      }
    },
    [apiBase]
  );

  useEffect(() => {
    if (isOpen && authPassword && !offlineLocalMode) {
      fetchResults(authPassword);
    }
    if (isOpen) {
      setLocalRefreshTick((t) => t + 1);
      if (loadAllLocalSessions().length > 0) {
        setIncludeLocalFallback(true);
      }
    }
  }, [isOpen, authPassword, offlineLocalMode, fetchResults]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordInput.trim()) return;
    if (!apiBase) {
      setAuthError('API Gateway endpoint is not configured (VITE_STUDY_API_URL). Use Offline Local Mode below.');
      return;
    }

    setIsLoggingIn(true);
    setAuthError(null);
    try {
      const resp = await fetch(`${apiBase}/admin/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-password': passwordInput
        },
        body: JSON.stringify({ password: passwordInput })
      });
      if (!resp.ok) {
        setAuthError('Invalid administrator password.');
        return;
      }
      sessionStorage.setItem(ADMIN_SESSION_KEY, passwordInput);
      setOfflineLocalMode(false);
      setAuthPassword(passwordInput);
      setPasswordInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Login request failed');
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleSignOut = () => {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    setAuthPassword(null);
    setOfflineLocalMode(false);
    setSessions([]);
    setActionNotice(null);
  };

  const mergedAllSessions = useMemo<AdminSessionRecord[]>(() => {
    const locals: AdminSessionRecord[] = loadAllLocalSessions().map((l) => ({
      ...l,
      source: 'LOCAL_BROWSER',
      presigned_url: null
    }));

    const byPid = new Map<string, AdminSessionRecord>();

    if (!offlineLocalMode) {
      sessions.forEach((s) => byPid.set(s.participant_id, s));
    }
    if (offlineLocalMode || includeLocalFallback) {
      locals.forEach((l) => {
        const existing = byPid.get(l.participant_id);
        if (!existing || (l.trials?.length || 0) > (existing.trials?.length || 0)) {
          byPid.set(l.participant_id, l);
        }
      });
    }
    importedSessions.forEach((imp) => {
      const existing = byPid.get(imp.participant_id);
      if (!existing || (imp.trials?.length || 0) >= (existing.trials?.length || 0)) {
        byPid.set(imp.participant_id, imp);
      }
    });

    return Array.from(byPid.values()).sort((a, b) =>
      a.participant_id.localeCompare(b.participant_id)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, includeLocalFallback, offlineLocalMode, importedSessions, localRefreshTick]);

  const hiddenTestCount = useMemo(
    () => mergedAllSessions.filter((s) => s.participant_id === 'P_00').length,
    [mergedAllSessions]
  );

  const hasActiveDatasetFilters =
    datePreset !== 'ALL' || completedOnly || searchQuery.trim() !== '';

  const resetDatasetFilters = () => {
    setDatePreset('ALL');
    setFromDateTime('');
    setToDateTime('');
    setCompletedOnly(false);
    setSearchQuery('');
  };

  const handleToggleColumnSort = (field: SortField) => {
    if (sortBy === field) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(field);
      setSortDir(field === 'PID' || field === 'RT' ? 'asc' : 'desc');
    }
  };

  const baseCohortSessions = useMemo(
    () =>
      mergedAllSessions.filter((s) => {
        if (excludeTestRuns && s.participant_id === 'P_00') return false;
        if (cohortFilter === 'V4') return s.study_version === 'v4_formal';
        if (cohortFilter === 'V3') return s.study_version === 'v3_split';
        if (cohortFilter === 'V1') return !s.study_version || s.study_version === 'v1';
        if (cohortFilter === 'V2') {
          return s.study_version === 'v2' || s.study_version === 'v2_unified';
        }
        return true;
      }),
    [mergedAllSessions, excludeTestRuns, cohortFilter]
  );

  const displaySessions = useMemo(() => {
    const now = new Date();
    const startOfTodayMs = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0,
      0,
      0,
      0
    ).getTime();
    const fromMs = fromDateTime ? new Date(fromDateTime).getTime() : null;
    const toMs = toDateTime ? new Date(toDateTime).getTime() : null;
    const q = searchQuery.trim().toLowerCase();

    const filtered = baseCohortSessions.filter((s) => {
      if (completedOnly) {
        const isDone =
          s.study_version === 'v4_formal' || s.study_version === 'v3_split'
            ? Boolean(s.part1_completed && s.part2_completed)
            : s.study_version === 'v2_unified'
              ? Boolean(s.part2_completed)
              : Boolean(s.part1_completed || s.part2_completed);
        if (!isDone) return false;
      }

      if (q) {
        const pidMatch = s.participant_id.toLowerCase().includes(q);
        const modeMatch = (s.hardware_info?.input_mode || '').toLowerCase().includes(q);
        const sourceMatch = (s.source || '').toLowerCase().includes(q);
        if (!pidMatch && !modeMatch && !sourceMatch) return false;
      }

      if (datePreset === 'TODAY') {
        const ts = getSessionTimestampMs(s);
        if (ts < startOfTodayMs) return false;
      } else if (datePreset === 'CUSTOM') {
        const ts = getSessionTimestampMs(s);
        if (fromMs !== null && Number.isFinite(fromMs) && ts < fromMs) return false;
        if (toMs !== null && Number.isFinite(toMs) && ts > toMs) return false;
      }

      return true;
    });

    const dirMult = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortBy === 'DATE') {
        const diff = getSessionTimestampMs(a) - getSessionTimestampMs(b);
        if (diff !== 0) return diff * dirMult;
      } else if (sortBy === 'PID') {
        const numDiff =
          parseParticipantSortNum(a.participant_id) - parseParticipantSortNum(b.participant_id);
        if (numDiff !== 0) return numDiff * dirMult;
        return a.participant_id.localeCompare(b.participant_id) * dirMult;
      } else if (sortBy === 'ACCURACY') {
        const aAcc = computeSessionQuickStats(a).accuracyPct ?? -1;
        const bAcc = computeSessionQuickStats(b).accuracyPct ?? -1;
        if (aAcc !== bAcc) return (aAcc - bAcc) * dirMult;
      } else if (sortBy === 'RT') {
        const aRt = computeSessionQuickStats(a).meanRtMs ?? Number.POSITIVE_INFINITY;
        const bRt = computeSessionQuickStats(b).meanRtMs ?? Number.POSITIVE_INFINITY;
        if (aRt !== bRt) return (aRt - bRt) * dirMult;
      } else if (sortBy === 'TRIALS') {
        const diff = (a.trials?.length || 0) - (b.trials?.length || 0);
        if (diff !== 0) return diff * dirMult;
      }
      return a.participant_id.localeCompare(b.participant_id) * dirMult;
    });
  }, [
    baseCohortSessions,
    completedOnly,
    searchQuery,
    datePreset,
    fromDateTime,
    toDateTime,
    sortBy,
    sortDir
  ]);

  const filteredByNewFiltersCount = Math.max(
    0,
    baseCohortSessions.length - displaySessions.length
  );

  const unsyncedSessions = useMemo(
    () => displaySessions.filter((s) => s.source !== 'AWS_CLOUD'),
    [displaySessions]
  );

  const handleExportExcel = async (targetSessions: AdminSessionRecord[], customName?: string) => {
    if (targetSessions.length === 0) return;
    setIsExportingXlsx(true);
    setActionNotice(null);
    try {
      await exportStudyWorkbookXlsx(targetSessions, customName);
      setActionNotice({
        type: 'success',
        message: `Exported Excel workbook (${targetSessions.length} participant${targetSessions.length === 1 ? '' : 's'}, 7 sheets).`
      });
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: `Excel export failed: ${err instanceof Error ? err.message : String(err)}`
      });
    } finally {
      setIsExportingXlsx(false);
    }
  };

  const handleImportJsonFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setActionNotice(null);

    const parsedAll: AdminSessionRecord[] = [];
    const errors: string[] = [];

    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        const bundles = importSessionsFromJson(text);
        bundles.forEach((b) => {
          parsedAll.push({ ...b, source: 'IMPORTED_JSON', presigned_url: null });
        });
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    e.target.value = '';

    if (parsedAll.length > 0) {
      setImportedSessions((prev) => {
        const map = new Map(prev.map((p) => [p.participant_id, p]));
        parsedAll.forEach((p) => map.set(p.participant_id, p));
        return Array.from(map.values());
      });
    }

    if (errors.length > 0) {
      setActionNotice({
        type: 'error',
        message: `Imported ${parsedAll.length} session(s) with errors: ${errors.join('; ')}`
      });
    } else if (parsedAll.length > 0) {
      setActionNotice({
        type: 'success',
        message: `Imported ${parsedAll.length} participant session(s) into analytics & Excel export.`
      });
    }
  };

  const handlePushSessionToAws = async (session: AdminSessionRecord) => {
    setPushingPid(session.participant_id);
    setActionNotice(null);
    const res = await syncFullSessionToCloud(session, STUDY_PARAMETERS.defaultStudyPasscode);
    setPushingPid(null);

    if (res.ok) {
      updateLocalSessionSyncState(session.participant_id, {
        sync_status: 'SYNCED',
        s3_key: res.s3Key,
        last_synced_at: res.lastSyncedAt,
        synced_blocks: res.syncedBlocks
      });
      setLocalRefreshTick((t) => t + 1);
      if (authPassword && !offlineLocalMode) {
        await fetchResults(authPassword);
      }
      setActionNotice({
        type: 'success',
        message: `Pushed ${session.participant_id} to AWS S3 & DynamoDB.`
      });
    } else {
      setActionNotice({
        type: 'error',
        message: `Failed to push ${session.participant_id}: ${res.error || 'Unknown error'}`
      });
    }
  };

  const handlePushAllUnsyncedToAws = async () => {
    if (unsyncedSessions.length === 0) return;
    setIsPushingCloud(true);
    setActionNotice(null);
    let okCount = 0;
    const failMessages: string[] = [];

    for (const s of unsyncedSessions) {
      const res = await syncFullSessionToCloud(s, STUDY_PARAMETERS.defaultStudyPasscode);
      if (res.ok) {
        okCount += 1;
      } else {
        failMessages.push(`${s.participant_id}: ${res.error || 'error'}`);
      }
    }

    setIsPushingCloud(false);
    setLocalRefreshTick((t) => t + 1);
    if (authPassword && !offlineLocalMode) {
      await fetchResults(authPassword);
    }

    if (failMessages.length > 0) {
      setActionNotice({
        type: 'error',
        message: `Pushed ${okCount}/${unsyncedSessions.length}. Errors: ${failMessages.join('; ')}`
      });
    } else {
      setActionNotice({
        type: 'success',
        message: `Pushed ${okCount} local/imported session(s) to AWS successfully.`
      });
    }
  };

  const part1Conditions: Part1Condition[] = ['MONO_BASELINE', 'STEREO_BASELINE', 'SPATIAL_3D'];
  const part2Conditions: Part2Condition[] = [
    'TRADITIONAL_PERSISTENT',
    'STEREO_PERSISTENT',
    'SPATIAL_3D_PERSISTENT',
    'GAZE_CONTINGENT_3D'
  ];

  const p1Metrics = useMemo(
    () => part1Conditions.map((c) => aggregateByCondition(displaySessions, 1, c)),
    [displaySessions]
  );
  const p2Metrics = useMemo(
    () => part2Conditions.map((c) => aggregateByCondition(displaySessions, 2, c)),
    [displaySessions]
  );

  const hasPart1Data = p1Metrics.some((m) => m.trialCount > 0);
  const activeP2Metrics = p2Metrics.filter(
    (m) =>
      m.trialCount > 0 ||
      m.condition === 'SPATIAL_3D_PERSISTENT' ||
      m.condition === 'GAZE_CONTINGENT_3D' ||
      (!hasPart1Data && m.condition === 'STEREO_PERSISTENT')
  );
  const activeP2Conditions = activeP2Metrics.map((m) => m.condition as Part2Condition);

  const pairedStats = useMemo(() => {
    const accRatio = (trials: StudySessionBundle['trials']) =>
      trials.length ? (trials.filter((t) => t.is_correct).length / trials.length) * 100 : null;
    const firstGlanceRatio = (trials: StudySessionBundle['trials']) =>
      trials.length
        ? (trials.filter((t) => t.is_correct && (t.wrong_attempts_count ?? 0) === 0).length /
            trials.length) *
          100
        : null;
    const fbRatio = (trials: StudySessionBundle['trials']) =>
      trials.length ? (trials.filter((t) => t.is_front_back_reversal).length / trials.length) * 100 : null;
    const meanRt = (trials: StudySessionBundle['trials']) => {
      const rts = trials.map((t) => t.confirmed_rt_ms).filter((v): v is number => v !== null);
      return rts.length ? rts.reduce((a, b) => a + b, 0) / rts.length : null;
    };
    const meanAlarm = (trials: StudySessionBundle['trials']) =>
      trials.length ? trials.reduce((a, b) => a + b.alarm_duration_ms, 0) / trials.length : null;
    const meanWasted = (trials: StudySessionBundle['trials']) =>
      trials.length ? trials.reduce((a, b) => a + b.wasted_alarm_ms, 0) / trials.length : null;

    const hasStereoPers = p2Metrics[1].trialCount > 0;
    const hasSpatialPers = p2Metrics[2].trialCount > 0;

    const stereoTests = hasStereoPers
      ? [
          computePairedComparison(
            displaySessions,
            'First-Glance Accuracy (%)',
            '1st-Glance %',
            2,
            'TRADITIONAL_PERSISTENT',
            'STEREO_PERSISTENT',
            firstGlanceRatio
          ),
          computePairedComparison(
            displaySessions,
            'Mirror Reaction Time (ms)',
            'Mean RT (ms)',
            2,
            'TRADITIONAL_PERSISTENT',
            'STEREO_PERSISTENT',
            meanRt
          ),
          computePairedComparison(
            displaySessions,
            'Mirror Reaction Time (ms)',
            'Mean RT (ms)',
            2,
            'STEREO_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanRt
          ),
          computePairedComparison(
            displaySessions,
            'Total Alarm Duration (ms)',
            'Alarm ms',
            2,
            'STEREO_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanAlarm
          ),
          computePairedComparison(
            displaySessions,
            'Wasted Post-Glance Alarm (ms)',
            'Wasted ms',
            2,
            'STEREO_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanWasted
          )
        ]
      : [];

    const meanEyesOff = (trials: StudySessionBundle['trials']) =>
      trials.length ? trials.reduce((a, b) => a + b.eyes_off_road_ms, 0) / trials.length : null;

    const spatialPersTests = hasSpatialPers
      ? [
          computePairedComparison(
            displaySessions,
            'Total Alarm Duration (ms)',
            'Alarm ms',
            2,
            'SPATIAL_3D_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanAlarm
          ),
          computePairedComparison(
            displaySessions,
            'Wasted Post-Glance Alarm (ms)',
            'Wasted ms',
            2,
            'SPATIAL_3D_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanWasted
          ),
          computePairedComparison(
            displaySessions,
            'Mirror Reaction Time (ms)',
            'Mean RT (ms)',
            2,
            'SPATIAL_3D_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanRt
          ),
          computePairedComparison(
            displaySessions,
            'Eyes-Off-Road Duration (ms)',
            'Eyes Off ms',
            2,
            'SPATIAL_3D_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            meanEyesOff
          ),
          computePairedComparison(
            displaySessions,
            'First-Glance Accuracy (%)',
            '1st-Glance %',
            2,
            'SPATIAL_3D_PERSISTENT',
            'GAZE_CONTINGENT_3D',
            firstGlanceRatio
          )
        ]
      : [];

    const corePart2Tests = [
      computePairedComparison(
        displaySessions,
        'First-Glance Accuracy (%)',
        '1st-Glance %',
        2,
        'TRADITIONAL_PERSISTENT',
        'GAZE_CONTINGENT_3D',
        firstGlanceRatio
      ),
      computePairedComparison(
        displaySessions,
        'Mirror Reaction Time (ms)',
        'Mean RT (ms)',
        2,
        'TRADITIONAL_PERSISTENT',
        'GAZE_CONTINGENT_3D',
        meanRt
      ),
      computePairedComparison(
        displaySessions,
        'Total Alarm Duration (ms)',
        'Alarm ms',
        2,
        'TRADITIONAL_PERSISTENT',
        'GAZE_CONTINGENT_3D',
        meanAlarm
      ),
      computePairedComparison(
        displaySessions,
        'Wasted Post-Glance Alarm (ms)',
        'Wasted ms',
        2,
        'TRADITIONAL_PERSISTENT',
        'GAZE_CONTINGENT_3D',
        meanWasted
      )
    ];

    const part1Tests = [
      computePairedComparison(
        displaySessions,
        'Part 1 Localization Accuracy (%)',
        'Accuracy %',
        1,
        'STEREO_BASELINE',
        'SPATIAL_3D',
        accRatio
      ),
      computePairedComparison(
        displaySessions,
        'Part 1 Localization Accuracy (%)',
        'Accuracy %',
        1,
        'MONO_BASELINE',
        'SPATIAL_3D',
        accRatio
      ),
      computePairedComparison(
        displaySessions,
        'Front–Back Confusion Rate (%)',
        'Reversal %',
        1,
        'STEREO_BASELINE',
        'SPATIAL_3D',
        fbRatio
      ),
      computePairedComparison(
        displaySessions,
        'Localization Reaction Time (ms)',
        'Mean RT (ms)',
        1,
        'STEREO_BASELINE',
        'SPATIAL_3D',
        meanRt
      )
    ];

    return hasPart1Data
      ? [...stereoTests, ...spatialPersTests, ...corePart2Tests, ...part1Tests]
      : [...stereoTests, ...spatialPersTests, ...corePart2Tests];
  }, [displaySessions, hasPart1Data, p2Metrics]);

  const p1SurveyAgg = useMemo(
    () => aggregateSurveys(displaySessions, 1, part1Conditions),
    [displaySessions]
  );
  const p2SurveyAgg = useMemo(
    () => aggregateSurveys(displaySessions, 2, activeP2Conditions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [displaySessions, activeP2Conditions.join('|')]
  );

  const qualitativeNotes = useMemo(() => {
    const entries: Array<{ pid: string; blockKey: string; note: string }> = [];
    displaySessions.forEach((s) => {
      if (s.notes) {
        Object.entries(s.notes).forEach(([blockKey, note]) => {
          if (note && note.trim()) {
            entries.push({ pid: s.participant_id, blockKey, note: note.trim() });
          }
        });
      }
      if (s.wrap_up?.overall_comment && s.wrap_up.overall_comment.trim()) {
        entries.push({
          pid: s.participant_id,
          blockKey: 'WRAP_UP',
          note: s.wrap_up.overall_comment.trim()
        });
      }
    });
    return entries;
  }, [displaySessions]);

  const wrapUpSummary = useMemo(() => {
    const items = displaySessions
      .map((s) => s.wrap_up)
      .filter((w): w is NonNullable<StudySessionBundle['wrap_up']> => Boolean(w));
    if (items.length === 0) return null;
    const meanSus =
      Math.round((items.reduce((a, w) => a + w.sus_equivalent_score, 0) / items.length) * 10) / 10;
    const meanUmux =
      Math.round((items.reduce((a, w) => a + w.umux_lite_score, 0) / items.length) * 10) / 10;
    const camItems = items.filter((w) => w.webcam_reliability > 0);
    const meanCam =
      camItems.length > 0
        ? Math.round((camItems.reduce((a, w) => a + w.webcam_reliability, 0) / camItems.length) * 10) / 10
        : null;
    const p1Counts: Record<string, number> = {};
    const p2Counts: Record<string, number> = {};
    items.forEach((w) => {
      p1Counts[w.part1_preferred_condition] = (p1Counts[w.part1_preferred_condition] || 0) + 1;
      p2Counts[w.part2_preferred_condition] = (p2Counts[w.part2_preferred_condition] || 0) + 1;
    });
    return { n: items.length, meanSus, meanUmux, meanCam, p1Counts, p2Counts };
  }, [displaySessions]);

  if (!isOpen) return null;

  // --- AUTHENTICATION GATE (+ OFFLINE LOCAL ENTRY) ---
  if (!authPassword && !offlineLocalMode) {
    return (
      <div className="fixed inset-0 z-[11000] flex items-center justify-center bg-background/92 p-4 backdrop-blur-md">
        <motion.div
          initial={{ opacity: 0, y: 8, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
          className="w-full max-w-md space-y-5 rounded-[14px] border border-border bg-card p-6 sm:p-7"
        >
          <div className="flex items-start justify-between">
            <div>
              <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-tertiary">
                RESEARCH ANALYTICS
              </div>
              <h2 className="mt-1 font-heading text-lg font-semibold tracking-[-0.025em] text-foreground">
                Administrator Sign In
              </h2>
            </div>
            <Button type="button" variant="ghost" size="icon-sm" onClick={onClose}>
              <X size={16} />
            </Button>
          </div>

          <p className="text-sm leading-relaxed text-muted-foreground">
            Authenticate against AWS Lambda (<code className="font-mono text-xs text-foreground">POST /admin/login</code>) to inspect S3 &amp; DynamoDB logs, or open local browser and JSON sessions directly.
          </p>

          <form onSubmit={handleLoginSubmit} className="space-y-3">
            <Input
              type="password"
              autoFocus
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="Administrator password"
              className="h-9 font-mono text-sm"
            />

            {authError && (
              <div className="rounded-md border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
                {authError}
              </div>
            )}

            <Button
              type="submit"
              variant="default"
              disabled={isLoggingIn}
              className="h-9 w-full text-sm font-medium"
            >
              {isLoggingIn ? 'Verifying Credentials...' : 'Unlock Cloud Analytics'}
            </Button>
          </form>

          <div className="border-t border-border pt-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOfflineLocalMode(true)}
              className="h-9 w-full text-xs text-muted-foreground hover:text-foreground"
            >
              <HardDrive size={14} strokeWidth={1.75} />
              Inspect Local Browser &amp; JSON Sessions (Offline)
            </Button>
          </div>
        </motion.div>
      </div>
    );
  }

  const totalTrials = displaySessions.reduce((acc, s) => acc + (s.trials?.length || 0), 0);
  const totalSurveys = displaySessions.reduce((acc, s) => acc + (s.surveys?.length || 0), 0);

  const monoM = p1Metrics[0];
  const stereoM = p1Metrics[1];
  const spatialM = p1Metrics[2];
  const tradM = p2Metrics[0];
  const stereoPersM = p2Metrics[1];
  const spatialPersM = p2Metrics[2];
  const gazeM = p2Metrics[3];
  const activePersM = spatialPersM.trialCount > 0 ? spatialPersM : tradM;
  const alarmSavedMs = activePersM.meanAlarmDurationMs - gazeM.meanAlarmDurationMs;
  const alarmSavedPct =
    activePersM.meanAlarmDurationMs > 0
      ? Math.round((alarmSavedMs / activePersM.meanAlarmDurationMs) * 100)
      : 0;

  const tabs: Array<{ id: typeof activeTab; label: string }> = [
    { id: 'OVERVIEW', label: 'Overview' },
    { id: 'STATS', label: 'Statistical Tests' },
    { id: 'SURVEYS', label: 'Survey Shifts' },
    { id: 'SESSIONS', label: `Sessions (${displaySessions.length})` }
  ];

  const emptyAnalyticsCard = (
    <div className="rounded-[10px] border border-border bg-card p-8 text-center">
      <div className="mx-auto max-w-md space-y-3">
        <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-tertiary">
          No Active Participant Dataset
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Run a participant evaluation, toggle <strong className="text-foreground">Include Local</strong>, or import <code className="font-mono text-xs text-foreground">.json</code> backups to compute charts, paired t-tests, and Excel workbooks.
        </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            className="h-8 text-xs"
          >
            <Upload size={13} /> Import JSON Backups
          </Button>
          {hasActiveDatasetFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={resetDatasetFilters}
              className="h-8 border-brand-border text-xs text-brand"
            >
              <RotateCcw size={13} /> Reset Filters ({filteredByNewFiltersCount} hidden)
            </Button>
          )}
          {hiddenTestCount > 0 && excludeTestRuns && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExcludeTestRuns(false)}
              className="h-8 text-xs"
            >
              Show Synthetic P_00 ({hiddenTestCount})
            </Button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[11000] flex flex-col overflow-hidden bg-background">
      {/* Hidden JSON File Importer */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".json,application/json"
        onChange={handleImportJsonFiles}
        className="hidden"
      />

      {/* Tier 1 Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-5 py-3 sm:px-6">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="font-heading text-base font-semibold tracking-[-0.025em] text-foreground">
            Research Analytics
          </h1>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            · {displaySessions.length} participants · {totalTrials} trials · {totalSurveys} reviews
          </span>
          <span className="hidden font-mono text-[10.5px] text-tertiary md:inline">
            ({offlineLocalMode ? 'Local Store' : 'AWS ap-northeast-2'})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!offlineLocalMode && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => authPassword && fetchResults(authPassword)}
              disabled={isLoadingData}
              className="h-8 text-xs"
            >
              <RefreshCw size={13} className={isLoadingData ? 'animate-spin' : ''} />
              {isLoadingData ? 'Syncing' : 'Refresh'}
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            className="h-8 text-xs"
          >
            <Upload size={13} /> Import JSON
          </Button>

          {/* Single Primary CTA */}
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={displaySessions.length === 0 || isExportingXlsx}
            onClick={() => handleExportExcel(displaySessions)}
            className="h-8 px-3.5 text-xs font-medium"
          >
            <FileSpreadsheet size={13} />
            {isExportingXlsx ? 'Exporting...' : 'Export Excel (.xlsx)'}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={handleSignOut}
            title={offlineLocalMode ? 'Back to Cloud Login' : 'Sign Out'}
          >
            <LogOut size={14} />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} title="Close Analytics">
            <X size={15} />
          </Button>
        </div>
      </header>

      {/* Tier 2 Sub-Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card/40 px-5 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-1">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="adminTabIndicator"
                    transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
                    className="absolute inset-0 rounded-md border border-border bg-secondary"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-7 items-center rounded-full border border-border bg-background/60 p-0.5 font-mono text-[10.5px]">
            {(
              [
                { id: 'ALL' as const, label: 'All' },
                { id: 'V4' as const, label: 'v4 Formal' },
                { id: 'V3' as const, label: 'v3 Split' },
                { id: 'V2' as const, label: 'v2 Pilot' },
                { id: 'V1' as const, label: 'v1 Pilot' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCohortFilter(opt.id)}
                className={`cursor-pointer rounded-full px-2 py-0.5 transition-colors ${
                  cohortFilter === opt.id
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={excludeTestRuns}
            onClick={() => setExcludeTestRuns((v) => !v)}
            className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] transition-colors ${
              excludeTestRuns
                ? 'border-border-strong bg-secondary text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <span className={`size-1.5 rounded-full ${excludeTestRuns ? 'bg-brand' : 'bg-tertiary'}`} />
            <span>Exclude P_00{hiddenTestCount > 0 ? ` (${hiddenTestCount})` : ''}</span>
          </button>

          {!offlineLocalMode && (
            <button
              type="button"
              role="switch"
              aria-checked={includeLocalFallback}
              onClick={() => setIncludeLocalFallback((v) => !v)}
              className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] transition-colors ${
                includeLocalFallback
                  ? 'border-border-strong bg-secondary text-foreground'
                  : 'border-border bg-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <span className={`size-1.5 rounded-full ${includeLocalFallback ? 'bg-success' : 'bg-tertiary'}`} />
              <span>Include Local</span>
            </button>
          )}

          {!offlineLocalMode && authPassword && unsyncedSessions.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isPushingCloud}
              onClick={handlePushAllUnsyncedToAws}
              className="h-7 border-brand-border bg-brand-tint text-[11px] text-foreground"
            >
              <CloudUpload size={12} className="text-brand" />
              {isPushingCloud ? 'Pushing...' : `Push Local (${unsyncedSessions.length})`}
            </Button>
          )}

          <span className="hidden h-3.5 w-px bg-border sm:block" />

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={displaySessions.length === 0}
              onClick={() =>
                triggerFileDownload(
                  `aura_master_trials_${new Date().toISOString().slice(0, 10)}.csv`,
                  exportAllToTrialsCsv(displaySessions),
                  'text/csv;charset=utf-8'
                )
              }
              className="h-7 font-mono text-[11px] text-muted-foreground hover:text-foreground"
            >
              Trials CSV
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={displaySessions.length === 0}
              onClick={() =>
                triggerFileDownload(
                  `aura_master_surveys_${new Date().toISOString().slice(0, 10)}.csv`,
                  exportAllToSurveysCsv(displaySessions),
                  'text/csv;charset=utf-8'
                )
              }
              className="h-7 font-mono text-[11px] text-muted-foreground hover:text-foreground"
            >
              Surveys CSV
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={displaySessions.length === 0}
              onClick={() =>
                triggerFileDownload(
                  `aura_master_bundle_${new Date().toISOString().slice(0, 10)}.json`,
                  JSON.stringify(displaySessions, null, 2),
                  'application/json'
                )
              }
              className="h-7 font-mono text-[11px] text-muted-foreground hover:text-foreground"
            >
              JSON
            </Button>
          </div>
        </div>
      </div>

      {/* Tier 3: Global Dataset Date Cutoff, Search & Sorting Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-card/25 px-5 py-2 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Calendar size={13} className="text-tertiary" />
          <div className="inline-flex h-7 items-center rounded-full border border-border bg-background/60 p-0.5 font-mono text-[10.5px]">
            {(
              [
                { id: 'ALL' as const, label: 'All Dates' },
                { id: 'TODAY' as const, label: 'Today' },
                { id: 'CUSTOM' as const, label: 'Custom' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setDatePreset(opt.id);
                  if (opt.id === 'CUSTOM' && !fromDateTime) {
                    const todayStart = new Date();
                    todayStart.setHours(0, 0, 0, 0);
                    setFromDateTime(toLocalDateTimeInputValue(todayStart));
                  }
                }}
                className={`cursor-pointer rounded-full px-2.5 py-0.5 transition-colors ${
                  datePreset === opt.id
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setDatePreset('CUSTOM');
              setFromDateTime(toLocalDateTimeInputValue(new Date()));
              setToDateTime('');
            }}
            title="Hide all pilot/test runs recorded before right now"
            className="h-7 border-border bg-background/60 font-mono text-[10.5px] text-muted-foreground hover:text-foreground"
          >
            Cutoff: Now
          </Button>

          {datePreset === 'CUSTOM' && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
              <span className="text-tertiary">From</span>
              <input
                type="datetime-local"
                aria-label="Filter sessions from date and time"
                value={fromDateTime}
                onChange={(e) => setFromDateTime(e.target.value)}
                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:border-brand focus:outline-none"
              />
              <span className="text-tertiary">To</span>
              <input
                type="datetime-local"
                aria-label="Filter sessions to date and time"
                value={toDateTime}
                onChange={(e) => setToDateTime(e.target.value)}
                className="h-7 rounded-md border border-border bg-background px-2 font-mono text-[11px] text-foreground focus:border-brand focus:outline-none"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={completedOnly}
            onClick={() => setCompletedOnly((v) => !v)}
            className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] transition-colors ${
              completedOnly
                ? 'border-border-strong bg-secondary text-foreground'
                : 'border-border bg-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <span className={`size-1.5 rounded-full ${completedOnly ? 'bg-success' : 'bg-tertiary'}`} />
            <span>Completed Only</span>
          </button>

          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2.5 text-tertiary" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search PID..."
              aria-label="Search participant ID"
              className="h-7 w-28 rounded-md border border-border bg-background pr-2 pl-7 font-mono text-[11px] text-foreground placeholder:text-tertiary focus:border-brand focus:outline-none sm:w-36"
            />
          </div>

          <div className="inline-flex h-7 items-center overflow-hidden rounded-md border border-border bg-background/60">
            <span className="px-2 font-mono text-[10px] uppercase tracking-[0.04em] text-tertiary">
              Sort
            </span>
            <select
              aria-label="Sort sessions by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortField)}
              className="h-full cursor-pointer bg-transparent pr-1 font-mono text-[11px] text-foreground focus:outline-none"
            >
              <option value="DATE" className="bg-popover text-foreground">
                Date
              </option>
              <option value="PID" className="bg-popover text-foreground">
                Participant ID
              </option>
              <option value="ACCURACY" className="bg-popover text-foreground">
                1st-Try %
              </option>
              <option value="RT" className="bg-popover text-foreground">
                Mean RT
              </option>
              <option value="TRIALS" className="bg-popover text-foreground">
                Trials
              </option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              title={`Order: ${sortDir === 'desc' ? 'Descending (Newest/Highest first)' : 'Ascending (Oldest/Lowest first)'}`}
              className="inline-flex h-full cursor-pointer items-center gap-1 border-l border-border px-2 font-mono text-[10.5px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <ArrowUpDown size={11} />
              {sortDir.toUpperCase()}
            </button>
          </div>

          {hasActiveDatasetFilters && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={resetDatasetFilters}
              className="h-7 gap-1 px-2 font-mono text-[10.5px] text-brand hover:text-foreground"
            >
              <RotateCcw size={11} />
              Reset ({displaySessions.length}/{baseCohortSessions.length})
            </Button>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-6">
          {dataError && (
            <div className="rounded-md border border-danger/35 bg-danger/10 px-4 py-2.5 text-xs text-danger">
              AWS Fetch Warning: {dataError}
            </div>
          )}

          {actionNotice && (
            <div
              className={`flex items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-xs ${
                actionNotice.type === 'success'
                  ? 'border-success/35 bg-success/10 text-success'
                  : 'border-danger/35 bg-danger/10 text-danger'
              }`}
            >
              <span>{actionNotice.message}</span>
              <button
                type="button"
                onClick={() => setActionNotice(null)}
                className="cursor-pointer opacity-80 hover:opacity-100"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {displaySessions.length === 0 && filteredByNewFiltersCount > 0 && (
            <div className="flex flex-col justify-between gap-3 rounded-md border border-brand-border bg-brand-tint px-4 py-3 text-xs sm:flex-row sm:items-center">
              <span className="text-foreground">
                No sessions match the active date/search filters (<strong className="font-mono">{filteredByNewFiltersCount}</strong> hidden).
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={resetDatasetFilters}
                className="border-brand-border bg-card text-foreground"
              >
                <RotateCcw size={12} /> Reset Filters
              </Button>
            </div>
          )}

          {displaySessions.length === 0 && filteredByNewFiltersCount === 0 && hiddenTestCount > 0 && (
            <div className="flex flex-col justify-between gap-3 rounded-md border border-warning/35 bg-warning/10 px-4 py-3 text-xs sm:flex-row sm:items-center">
              <span className="text-foreground">
                No live participants shown — <strong className="font-mono">{hiddenTestCount}</strong> synthetic self-test run (<code className="font-mono">P_00</code>) is hidden by <strong className="text-foreground">Exclude P_00</strong>.
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setExcludeTestRuns(false)}
                className="border-warning/40 bg-card text-foreground"
              >
                Show P_00
              </Button>
            </div>
          )}

          {/* Unified 5-Column Hairline KPI Strip */}
          <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-card sm:grid-cols-2 sm:divide-x lg:grid-cols-5 lg:divide-y-0">
            <div className="p-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                Participants
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
                {displaySessions.length}
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                {hasPart1Data
                  ? `P1 ${displaySessions.filter((s) => s.part1_completed).length} · P2 ${displaySessions.filter((s) => s.part2_completed).length}`
                  : `Completed ${displaySessions.filter((s) => s.part2_completed).length}/${displaySessions.length}`}
              </div>
            </div>

            <div className="p-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                {hasPart1Data ? '3D Spatial Accuracy' : '3D 1st-Glance Acc'}
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-brand">
                {hasPart1Data
                  ? spatialM.trialCount > 0
                    ? `${spatialM.accuracyPct}%`
                    : '—'
                  : gazeM.trialCount > 0
                    ? `${gazeM.firstGlanceAccuracyPct}%`
                    : '—'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                {hasPart1Data
                  ? `Mono ${monoM.trialCount > 0 ? `${monoM.accuracyPct}%` : '—'} · Stereo ${stereoM.trialCount > 0 ? `${stereoM.accuracyPct}%` : '—'}`
                  : `Mono ${tradM.trialCount > 0 ? `${tradM.firstGlanceAccuracyPct}%` : '—'} · Stereo ${stereoPersM.trialCount > 0 ? `${stereoPersM.firstGlanceAccuracyPct}%` : '—'}`}
              </div>
            </div>

            <div className="p-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                {hasPart1Data ? 'Front–Back Reversals' : 'Wrong Glances / Trial'}
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-success">
                {hasPart1Data
                  ? spatialM.trialCount > 0
                    ? `${spatialM.frontBackReversalPct}%`
                    : '—'
                  : gazeM.trialCount > 0
                    ? `${gazeM.meanWrongAttempts}`
                    : '—'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                {hasPart1Data
                  ? `Stereo ${stereoM.trialCount > 0 ? `${stereoM.frontBackReversalPct}%` : '—'} · Mono ${monoM.trialCount > 0 ? `${monoM.frontBackReversalPct}%` : '—'}`
                  : `Mono ${tradM.trialCount > 0 ? `${tradM.meanWrongAttempts}` : '—'} · Stereo ${stereoPersM.trialCount > 0 ? `${stereoPersM.meanWrongAttempts}` : '—'}`}
              </div>
            </div>

            <div className="p-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                {hasPart1Data ? '3D Spatial Mean RT' : 'Gaze-3D Mean RT'}
              </div>
              <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-foreground">
                {hasPart1Data
                  ? spatialM.trialCount > 0
                    ? `${spatialM.meanRtMs} ms`
                    : '—'
                  : gazeM.trialCount > 0
                    ? `${gazeM.meanRtMs} ms`
                    : '—'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                {hasPart1Data
                  ? `Med ${spatialM.trialCount > 0 ? `${spatialM.medianRtMs}ms` : '—'} · Stereo ${stereoM.trialCount > 0 ? `${stereoM.meanRtMs}ms` : '—'}`
                  : `Mono ${tradM.trialCount > 0 ? `${tradM.meanRtMs}ms` : '—'} · Stereo ${stereoPersM.trialCount > 0 ? `${stereoPersM.meanRtMs}ms` : '—'}`}
              </div>
            </div>

            <div className="p-4">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                Alarm Duration Delta
              </div>
              <div
                className={`mt-1.5 font-mono text-2xl font-semibold tabular-nums ${
                  activePersM.trialCount > 0 && gazeM.trialCount > 0 && alarmSavedMs < 0
                    ? 'text-danger'
                    : 'text-success'
                }`}
              >
                {activePersM.trialCount > 0 && gazeM.trialCount > 0
                  ? alarmSavedMs >= 0
                    ? `-${alarmSavedPct}%`
                    : `+${Math.abs(alarmSavedPct)}%`
                  : '—'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                {activePersM.trialCount > 0 ? `${activePersM.meanAlarmDurationMs}ms` : '—'} →{' '}
                {gazeM.trialCount > 0 ? `${gazeM.meanAlarmDurationMs}ms` : '—'}
              </div>
            </div>
          </div>

          {/* TAB 1: OVERVIEW CHARTS */}
          {activeTab === 'OVERVIEW' && (
            displaySessions.length === 0 ? (
              emptyAnalyticsCard
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Chart 1: Accuracy (Part 1 or Unified 3-System Mirror First-Glance vs Confirmed) */}
                <div className="rounded-[10px] border border-border bg-card p-5">
                  <div className="mb-3 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    {hasPart1Data
                      ? 'Part 1: Localization Accuracy vs. Front–Back Reversals (%)'
                      : 'Unified Study: Confirmed vs. First-Glance Mirror Accuracy (%)'}
                  </div>
                  <svg viewBox="0 0 500 240" className="h-[220px] w-full">
                    {[0, 25, 50, 75, 100].map((v) => {
                      const y = 195 - (v / 100) * 165;
                      return (
                        <g key={v}>
                          <line
                            x1={48}
                            x2={480}
                            y1={y}
                            y2={y}
                            stroke="rgba(255,255,255,0.06)"
                            strokeDasharray="2 3"
                          />
                          <text x={38} y={y + 4} fill="#71717a" fontSize={10} fontFamily="var(--font-mono)" textAnchor="end">
                            {v}%
                          </text>
                        </g>
                      );
                    })}
                    {(hasPart1Data ? p1Metrics : activeP2Metrics).map((m, idx, arr) => {
                      const step = arr.length === 2 ? 185 : 140;
                      const startX = arr.length === 2 ? 165 : 115;
                      const cx = startX + idx * step;
                      const primaryVal = hasPart1Data ? m.accuracyPct : m.firstGlanceAccuracyPct;
                      const secondaryVal = hasPart1Data ? m.frontBackReversalPct : m.accuracyPct;
                      const h1 = (primaryVal / 100) * 165;
                      const h2 = (secondaryVal / 100) * 165;
                      const color = CHART_BAR_COLOR[m.condition];
                      return (
                        <g key={m.condition}>
                          <rect x={cx - 34} y={195 - h1} width={30} height={h1} rx={3} fill={color} />
                          <text x={cx - 19} y={189 - h1} fill="#fafafa" fontSize={10.5} fontWeight={600} fontFamily="var(--font-mono)" textAnchor="middle">
                            {primaryVal}%
                          </text>
                          <rect
                            x={cx + 4}
                            y={195 - h2}
                            width={30}
                            height={h2}
                            rx={3}
                            fill={hasPart1Data ? '#f87171' : '#52525b'}
                            opacity={0.85}
                          />
                          <text
                            x={cx + 19}
                            y={189 - h2}
                            fill={hasPart1Data ? '#f87171' : '#d4d4d8'}
                            fontSize={10.5}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                            textAnchor="middle"
                          >
                            {secondaryVal}%
                          </text>
                          <text x={cx} y={216} fill="#a1a1aa" fontSize={11} fontWeight={500} textAnchor="middle">
                            {CONDITION_META[m.condition].shortLabel}
                          </text>
                        </g>
                      );
                    })}
                    <rect x={255} y={10} width={10} height={10} rx={2} fill="#38bdf8" />
                    <text x={270} y={19} fill="#a1a1aa" fontSize={10}>
                      {hasPart1Data ? 'Accuracy %' : '1st-Glance %'}
                    </text>
                    <rect x={365} y={10} width={10} height={10} rx={2} fill={hasPart1Data ? '#f87171' : '#52525b'} />
                    <text x={380} y={19} fill="#a1a1aa" fontSize={10}>
                      {hasPart1Data ? 'Front–Back Rev %' : 'Confirmed %'}
                    </text>
                  </svg>
                </div>

                {/* Chart 2: Reaction Time */}
                <div className="rounded-[10px] border border-border bg-card p-5">
                  <div className="mb-3 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    {hasPart1Data
                      ? 'Part 1: Mean & Median Reaction Time (ms)'
                      : 'Unified Study: Mean & Median Mirror RT (ms)'}
                  </div>
                  {(() => {
                    const rtSeries = hasPart1Data ? p1Metrics : activeP2Metrics;
                    const maxRt = Math.max(
                      1500,
                      ...rtSeries.map((m) => Math.max(m.meanRtMs, m.medianRtMs) * 1.15)
                    );
                    return (
                      <svg viewBox="0 0 500 240" className="h-[220px] w-full">
                        {[0, 0.25, 0.5, 0.75, 1].map((r) => {
                          const val = Math.round(r * maxRt);
                          const y = 195 - r * 165;
                          return (
                            <g key={r}>
                              <line
                                x1={55}
                                x2={480}
                                y1={y}
                                y2={y}
                                stroke="rgba(255,255,255,0.06)"
                                strokeDasharray="2 3"
                              />
                              <text x={48} y={y + 4} fill="#71717a" fontSize={10} fontFamily="var(--font-mono)" textAnchor="end">
                                {val}
                              </text>
                            </g>
                          );
                        })}
                        {rtSeries.map((m, idx, arr) => {
                          const step = arr.length === 2 ? 185 : 135;
                          const startX = arr.length === 2 ? 165 : 120;
                          const cx = startX + idx * step;
                          const meanH = (m.meanRtMs / maxRt) * 165;
                          const medH = (m.medianRtMs / maxRt) * 165;
                          const color = CHART_BAR_COLOR[m.condition];
                          return (
                            <g key={m.condition}>
                              <rect x={cx - 34} y={195 - meanH} width={30} height={meanH} rx={3} fill={color} />
                              <text x={cx - 19} y={189 - meanH} fill="#fafafa" fontSize={10} fontWeight={600} fontFamily="var(--font-mono)" textAnchor="middle">
                                {m.meanRtMs}
                              </text>
                              <rect x={cx + 4} y={195 - medH} width={30} height={medH} rx={3} fill="#52525b" />
                              <text x={cx + 19} y={189 - medH} fill="#e4e4e7" fontSize={10} fontWeight={600} fontFamily="var(--font-mono)" textAnchor="middle">
                                {m.medianRtMs}
                              </text>
                              <text x={cx} y={216} fill="#a1a1aa" fontSize={11} fontWeight={500} textAnchor="middle">
                                {CONDITION_META[m.condition].shortLabel}
                              </text>
                            </g>
                          );
                        })}
                        <rect x={300} y={10} width={10} height={10} rx={2} fill="#38bdf8" />
                        <text x={315} y={19} fill="#a1a1aa" fontSize={10}>Mean RT</text>
                        <rect x={385} y={10} width={10} height={10} rx={2} fill="#52525b" />
                        <text x={400} y={19} fill="#a1a1aa" fontSize={10}>Median RT</text>
                      </svg>
                    );
                  })()}
                </div>

                {/* Chart 3: Alarm Fatigue & Wasted Post-Glance Blare */}
                <div className="rounded-[10px] border border-border bg-card p-5 lg:col-span-2">
                  <div className="mb-4 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    {hasPart1Data ? 'Part 2 / Unified: ' : 'Unified Study: '}
                    Alarm Duration &amp; Wasted Post-Glance Blare (ms)
                  </div>
                  {(() => {
                    const maxAlarmAxis = Math.max(
                      3600,
                      Math.ceil(Math.max(...activeP2Metrics.map((m) => m.meanAlarmDurationMs), 3200) / 500) * 500 + 600
                    );
                    const ticks = [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round((r * maxAlarmAxis) / 100) * 100);
                    const chartH = activeP2Metrics.length >= 3 ? 215 : 175;
                    const axisBottom = activeP2Metrics.length >= 3 ? 178 : 135;
                    return (
                      <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                        <svg viewBox={`0 0 640 ${chartH}`} className="h-[195px] w-full lg:col-span-7">
                          {ticks.map((ms) => {
                            const x = 140 + (ms / maxAlarmAxis) * 355;
                            return (
                              <g key={ms}>
                                <line
                                  x1={x}
                                  x2={x}
                                  y1={24}
                                  y2={axisBottom}
                                  stroke="rgba(255,255,255,0.06)"
                                  strokeDasharray="2 3"
                                />
                                <text x={x} y={axisBottom + 17} fill="#71717a" fontSize={10} fontFamily="var(--font-mono)" textAnchor="middle">
                                  {ms} ms
                                </text>
                              </g>
                            );
                          })}
                          {activeP2Metrics.map((m, idx) => {
                            const y = 38 + idx * 46;
                            const usefulMs = Math.max(0, m.meanAlarmDurationMs - m.meanWastedAlarmMs);
                            const usefulW = (usefulMs / maxAlarmAxis) * 355;
                            const wastedW = (m.meanWastedAlarmMs / maxAlarmAxis) * 355;
                            return (
                              <g key={m.condition}>
                                <text x={130} y={y + 17} fill="#e4e4e7" fontSize={11.5} fontWeight={500} textAnchor="end">
                                  {CONDITION_META[m.condition].shortLabel}
                                </text>
                                <rect x={140} y={y} width={usefulW} height={24} rx={3} fill="#34d399" />
                                <rect x={140 + usefulW} y={y} width={wastedW} height={24} rx={3} fill="#f87171" />
                                <text x={148 + usefulW + wastedW} y={y + 16} fill="#fafafa" fontSize={10.5} fontFamily="var(--font-mono)">
                                  {m.meanAlarmDurationMs} ms ({m.meanBeepPulses} pulses)
                                </text>
                              </g>
                            );
                          })}
                          <rect x={140} y={4} width={10} height={10} rx={2} fill="#34d399" />
                          <text x={155} y={13} fill="#a1a1aa" fontSize={10}>Useful alert until gaze check</text>
                          <rect x={340} y={4} width={10} height={10} rx={2} fill="#f87171" />
                          <text x={355} y={13} fill="#a1a1aa" fontSize={10}>Wasted post-glance blare</text>
                        </svg>

                        <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-background/40 lg:col-span-5">
                          <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs">
                            <span className="text-muted-foreground">Mono Persistent</span>
                            <span className="font-mono font-semibold tabular-nums text-danger">
                              {tradM.meanAlarmDurationMs} ms (wasted {tradM.meanWastedAlarmMs} ms)
                            </span>
                          </div>
                          {stereoPersM.trialCount > 0 && (
                            <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs">
                              <span className="text-muted-foreground">Stereo Persistent</span>
                              <span className="font-mono font-semibold tabular-nums text-warning">
                                {stereoPersM.meanAlarmDurationMs} ms (wasted {stereoPersM.meanWastedAlarmMs} ms)
                              </span>
                            </div>
                          )}
                          {spatialPersM.trialCount > 0 && (
                            <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs">
                              <span className="text-muted-foreground">3D Head-Tracked Persistent</span>
                              <span className="font-mono font-semibold tabular-nums text-brand">
                                {spatialPersM.meanAlarmDurationMs} ms (wasted {spatialPersM.meanWastedAlarmMs} ms)
                              </span>
                            </div>
                          )}
                          <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs">
                            <span className="text-muted-foreground">Gaze-Contingent 3D</span>
                            <span className="font-mono font-semibold tabular-nums text-success">
                              {gazeM.meanAlarmDurationMs} ms (0 ms wasted)
                            </span>
                          </div>
                          <div className="flex items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs">
                            <span className="text-muted-foreground">Eyes-Off-Road Mean</span>
                            <span className="font-mono tabular-nums text-foreground">
                              Mono {tradM.meanEyesOffRoadMs}ms
                              {stereoPersM.trialCount > 0 ? ` · Stereo ${stereoPersM.meanEyesOffRoadMs}ms` : ''}
                              {' · '}3D Gaze {gazeM.meanEyesOffRoadMs}ms
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            )
          )}

          {/* TAB 2: CONFUSION MATRICES & PAIRED STATS */}
          {activeTab === 'STATS' && (
            displaySessions.length === 0 ? (
              emptyAnalyticsCard
            ) : (
              <div className="space-y-6">
                <div className={`grid grid-cols-1 gap-4 ${(hasPart1Data ? part1Conditions : activeP2Conditions).length >= 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>
                  {(hasPart1Data ? part1Conditions : activeP2Conditions).map((cond) => {
                    const matrix = buildConfusionMatrix(displaySessions, cond, hasPart1Data ? 1 : 2);
                    const meta = CONDITION_META[cond];
                    const hasFrontTrials =
                      hasPart1Data &&
                      displaySessions.some((s) =>
                        (s.trials || []).some(
                          (t) =>
                            t.part === 1 &&
                            (t.target_zone === 'FRONT_WINDSHIELD' ||
                              t.response_zone === 'FRONT_WINDSHIELD')
                        )
                      );
                    const rowZones = hasFrontTrials ? ZONES_ORDER : MIRROR_ZONES_ORDER;
                    const cols = [...rowZones, 'TIMEOUT'] as const;
                    return (
                      <div key={cond} className="rounded-[10px] border border-border bg-card p-4">
                        <div className="mb-3 border-b border-border pb-2 font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-foreground">
                          {meta.shortLabel} — Confusion Matrix
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                            <thead>
                              <tr className="text-muted-foreground">
                                <th className="p-1.5 text-left font-medium">Tgt \ Resp</th>
                                {cols.map((z) => (
                                  <th key={z} className="p-1.5 text-center font-medium">
                                    {ZONE_SHORT[z]}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {rowZones.map((target) => {
                                const row = matrix[target];
                                const rowSum = cols.reduce((a, z) => a + (row[z] || 0), 0);
                                return (
                                  <tr key={target}>
                                    <td className="p-1.5 font-semibold text-foreground">{ZONE_SHORT[target]}</td>
                                    {cols.map((resp) => {
                                      const count = row[resp] || 0;
                                      const ratio = rowSum > 0 ? count / rowSum : 0;
                                      const isDiag = target === resp;
                                      const bg = isDiag
                                        ? `rgba(52, 211, 153, ${0.12 + ratio * 0.52})`
                                        : count > 0
                                          ? `rgba(248, 113, 113, ${0.12 + ratio * 0.52})`
                                          : 'rgba(255, 255, 255, 0.02)';
                                      return (
                                        <td
                                          key={resp}
                                          className="border border-border p-1.5 text-center"
                                          style={{
                                            backgroundColor: bg,
                                            color: count > 0 ? '#fafafa' : '#71717a',
                                            fontWeight: isDiag ? 600 : 400
                                          }}
                                        >
                                          {count}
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
                    );
                  })}
                </div>

                <div className="rounded-[10px] border border-border bg-card p-5">
                  <div className="mb-3 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    Within-Subjects Paired Statistical Comparisons (Student&apos;s Paired t-Test &amp; Cohen&apos;s d)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-border text-left font-mono text-[10.5px] uppercase tracking-[0.04em] text-muted-foreground">
                          <th className="px-2.5 py-2 font-medium">Comparison</th>
                          <th className="px-2.5 py-2 font-medium">n</th>
                          <th className="px-2.5 py-2 font-medium">Baseline</th>
                          <th className="px-2.5 py-2 font-medium">Proposed</th>
                          <th className="px-2.5 py-2 font-medium">Δ</th>
                          <th className="px-2.5 py-2 font-medium">t (df)</th>
                          <th className="px-2.5 py-2 font-medium">p-value</th>
                          <th className="px-2.5 py-2 font-medium">Cohen&apos;s d</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pairedStats.map((row, idx) => {
                          const sig = row.n >= 2 && row.pValue < 0.05;
                          return (
                            <tr key={idx} className="border-b border-border/60">
                              <td className="px-2.5 py-2.5 font-medium text-foreground">
                                {row.label}:{' '}
                                <span className="text-muted-foreground">
                                  {CONDITION_META[row.condA].shortLabel}
                                </span>{' '}
                                vs{' '}
                                <span className="text-brand">
                                  {CONDITION_META[row.condB].shortLabel}
                                </span>
                              </td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums text-muted-foreground">{row.n}</td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums">{row.meanA}</td>
                              <td className="px-2.5 py-2.5 font-mono font-semibold tabular-nums text-brand">
                                {row.meanB}
                              </td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums">
                                {row.diff > 0 ? `+${row.diff}` : row.diff}
                              </td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums text-muted-foreground">
                                {row.n >= 2 ? `${row.tStat} (${row.df})` : '—'}
                              </td>
                              <td
                                className={`px-2.5 py-2.5 font-mono font-semibold tabular-nums ${
                                  sig ? 'text-success' : 'text-muted-foreground'
                                }`}
                              >
                                {row.n >= 2
                                  ? row.pValue < 0.001
                                    ? '< 0.001 ***'
                                    : `${row.pValue}${sig ? ' *' : ''}`
                                  : 'Need n≥2'}
                              </td>
                              <td className="px-2.5 py-2.5 font-mono tabular-nums text-muted-foreground">
                                {row.n >= 2 ? row.cohensD : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )
          )}

          {/* TAB 3: PROGRESSIVE SURVEYS */}
          {activeTab === 'SURVEYS' && (
            displaySessions.length === 0 ? (
              emptyAnalyticsCard
            ) : (
              <div className="space-y-4">
                <div className={`grid grid-cols-1 gap-4 ${hasPart1Data ? 'lg:grid-cols-2' : ''}`}>
                  {[
                    ...(hasPart1Data
                      ? [
                          {
                            title: 'Part 1 Survey Means (Initial → Final)',
                            conds: part1Conditions as StudyConditionType[],
                            data: p1SurveyAgg
                          }
                        ]
                      : []),
                    {
                      title: hasPart1Data
                        ? 'Part 2 / Unified Survey Means (Initial → Final)'
                        : 'Unified Study Survey Means (Initial → Final)',
                      conds: activeP2Conditions as StudyConditionType[],
                      data: p2SurveyAgg
                    }
                  ].map((block) => (
                    <div key={block.title} className="rounded-[10px] border border-border bg-card p-5">
                      <div className="border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                        {block.title}
                      </div>
                      <div className="divide-y divide-border">
                        {block.data.map((q) => (
                          <div key={q.questionId} className="space-y-2 py-4 first:pt-3 last:pb-1">
                            <div className="font-mono text-[10px] uppercase tracking-[0.06em] text-tertiary">
                              {q.category} · {q.lowerIsBetter ? 'Lower better' : 'Higher better'}
                            </div>
                            <div className="text-xs font-medium text-foreground">{q.prompt}</div>
                            <div className="space-y-1.5 pt-1">
                              {block.conds.map((c) => {
                                const stat = q.byCondition[c];
                                const meta = CONDITION_META[c];
                                const pct = stat.n > 0 ? Math.min(100, (stat.finalMean / 10) * 100) : 0;
                                return (
                                  <div key={c} className="flex items-center gap-2.5 text-[11px]">
                                    <span className="w-28 shrink-0 text-muted-foreground">
                                      {meta.shortLabel}
                                    </span>
                                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.08]">
                                      <div
                                        className="h-full rounded-full"
                                        style={{ width: `${pct}%`, backgroundColor: meta.accentColor }}
                                      />
                                    </div>
                                    <span className="w-36 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
                                      {stat.n > 0
                                        ? `${stat.finalMean.toFixed(1)} (init ${stat.initialMean.toFixed(1)}, Δ ${
                                            stat.meanDelta >= 0 ? `+${stat.meanDelta.toFixed(1)}` : stat.meanDelta.toFixed(1)
                                          })`
                                        : '—'}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                {wrapUpSummary && (
                  <div className="rounded-[10px] border border-border bg-card p-5">
                    <div className="mb-3 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      End-of-Study Wrap-Up · Forced-Choice &amp; UMUX-Lite (n={wrapUpSummary.n})
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div className="space-y-1">
                        <div className="font-mono text-[10px] uppercase text-tertiary">
                          Mean SUS Equivalent (UMUX-Lite)
                        </div>
                        <div className="font-mono text-2xl font-semibold tabular-nums text-success">
                          {wrapUpSummary.meanSus}
                          <span className="ml-1 text-xs font-normal text-muted-foreground">/ 100</span>
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
                          UMUX-Lite: {wrapUpSummary.meanUmux} · Cam Rel:{' '}
                          {wrapUpSummary.meanCam !== null ? `${wrapUpSummary.meanCam}/7` : '—'}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="font-mono text-[10px] uppercase text-tertiary">
                          Part 1 Preferred Audio
                        </div>
                        <div className="space-y-1 font-mono text-xs tabular-nums">
                          {Object.entries(wrapUpSummary.p1Counts).map(([cond, count]) => (
                            <div key={cond} className="flex justify-between">
                              <span className="text-muted-foreground">
                                {cond === 'NO_PREFERENCE'
                                  ? 'No Preference'
                                  : CONDITION_META[cond as StudyConditionType]?.shortLabel || cond}
                              </span>
                              <span className="font-semibold text-foreground">
                                {count}/{wrapUpSummary.n} ({Math.round((count / wrapUpSummary.n) * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <div className="font-mono text-[10px] uppercase text-tertiary">
                          Part 2 Preferred System
                        </div>
                        <div className="space-y-1 font-mono text-xs tabular-nums">
                          {Object.entries(wrapUpSummary.p2Counts).map(([cond, count]) => (
                            <div key={cond} className="flex justify-between">
                              <span className="text-muted-foreground">
                                {cond === 'NO_PREFERENCE'
                                  ? 'No Preference'
                                  : CONDITION_META[cond as StudyConditionType]?.shortLabel || cond}
                              </span>
                              <span className="font-semibold text-foreground">
                                {count}/{wrapUpSummary.n} ({Math.round((count / wrapUpSummary.n) * 100)}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {qualitativeNotes.length > 0 && (
                  <div className="rounded-[10px] border border-border bg-card p-5">
                    <div className="mb-3 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                      Participant Qualitative Observations ({qualitativeNotes.length})
                    </div>
                    <div className="divide-y divide-border">
                      {qualitativeNotes.map((entry, idx) => (
                        <div
                          key={`${entry.pid}-${entry.blockKey}-${idx}`}
                          className="flex flex-col gap-1 py-2.5 text-xs sm:flex-row sm:items-baseline sm:gap-4"
                        >
                          <div className="shrink-0 font-mono text-[10.5px]">
                            <span className="font-semibold text-foreground">{entry.pid}</span>{' '}
                            <span className="text-tertiary">· {entry.blockKey}</span>
                          </div>
                          <p className="leading-relaxed text-muted-foreground">{entry.note}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )
          )}

          {/* TAB 4: PARTICIPANT SESSIONS TABLE */}
          {activeTab === 'SESSIONS' && (
            <div className="rounded-[10px] border border-border bg-card p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5 font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                <span>Recorded Participant Sessions ({displaySessions.length})</span>
                <span className="text-tertiary">
                  Sorted by {sortBy} ({sortDir.toUpperCase()})
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border text-left font-mono text-[10.5px] uppercase tracking-[0.04em] text-muted-foreground">
                      <th className="px-2.5 py-2 font-medium">
                        <button
                          type="button"
                          onClick={() => handleToggleColumnSort('PID')}
                          className={`inline-flex cursor-pointer items-center gap-1 hover:text-foreground ${
                            sortBy === 'PID' ? 'text-brand' : ''
                          }`}
                        >
                          Participant <ArrowUpDown size={10} />
                        </button>
                      </th>
                      <th className="px-2.5 py-2 font-medium">Source</th>
                      <th className="px-2.5 py-2 font-medium">Part 1</th>
                      <th className="px-2.5 py-2 font-medium">Part 2</th>
                      <th className="px-2.5 py-2 font-medium">
                        <button
                          type="button"
                          onClick={() => handleToggleColumnSort('TRIALS')}
                          className={`inline-flex cursor-pointer items-center gap-1 hover:text-foreground ${
                            sortBy === 'TRIALS' ? 'text-brand' : ''
                          }`}
                        >
                          Trials <ArrowUpDown size={10} />
                        </button>
                      </th>
                      <th className="px-2.5 py-2 font-medium">
                        <button
                          type="button"
                          onClick={() => handleToggleColumnSort('ACCURACY')}
                          className={`inline-flex cursor-pointer items-center gap-1 hover:text-foreground ${
                            sortBy === 'ACCURACY' ? 'text-brand' : ''
                          }`}
                        >
                          1st-Try % <ArrowUpDown size={10} />
                        </button>
                      </th>
                      <th className="px-2.5 py-2 font-medium">
                        <button
                          type="button"
                          onClick={() => handleToggleColumnSort('RT')}
                          className={`inline-flex cursor-pointer items-center gap-1 hover:text-foreground ${
                            sortBy === 'RT' ? 'text-brand' : ''
                          }`}
                        >
                          Mean RT <ArrowUpDown size={10} />
                        </button>
                      </th>
                      <th className="px-2.5 py-2 font-medium">Reviews</th>
                      <th className="px-2.5 py-2 font-medium">Tracking Health</th>
                      <th className="px-2.5 py-2 font-medium">
                        <button
                          type="button"
                          onClick={() => handleToggleColumnSort('DATE')}
                          className={`inline-flex cursor-pointer items-center gap-1 hover:text-foreground ${
                            sortBy === 'DATE' ? 'text-brand' : ''
                          }`}
                        >
                          Updated <ArrowUpDown size={10} />
                        </button>
                      </th>
                      <th className="px-2.5 py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displaySessions.length === 0 && (
                      <tr>
                        <td colSpan={11} className="px-4 py-8 text-center text-muted-foreground">
                          {hasActiveDatasetFilters ? (
                            <div className="flex flex-col items-center gap-2">
                              <span>
                                No participant sessions match the active date/search filters ({filteredByNewFiltersCount} hidden).
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={resetDatasetFilters}
                                className="h-7 text-xs"
                              >
                                <RotateCcw size={12} /> Reset Filters
                              </Button>
                            </div>
                          ) : (
                            <>
                              No participant sessions found. Run a study via{' '}
                              <code className="font-mono text-foreground">?study=KNU2026&amp;pid=P_01</code> or import JSON backups above.
                            </>
                          )}
                        </td>
                      </tr>
                    )}
                    {displaySessions.map((s) => {
                      const fps = s.hardware_info?.webcam_fps_avg ?? 0;
                      const mode = s.hardware_info?.input_mode || 'UNKNOWN';
                      const healthy =
                        mode === 'SIMULATION_FALLBACK' || fps >= STUDY_PARAMETERS.minRequiredWebcamFps;
                      const p1Blocks = (s.completed_blocks || []).filter((b) => b.startsWith('PART1#')).length;
                      const p2Blocks = (s.completed_blocks || []).filter((b) => b.startsWith('PART2#')).length;
                      const isUnifiedV2 = s.study_version === 'v2_unified';
                      const isSplitV3 = s.study_version === 'v3_split';
                      const isFormalV4 = s.study_version === 'v4_formal';
                      const expectedP2 = Math.max(
                        isUnifiedV2 ? 3 : 2,
                        s.part2_condition_order?.length || (isUnifiedV2 ? 3 : 2)
                      );
                      const surveysLen = s.surveys?.length || 0;
                      const isCloud = s.source === 'AWS_CLOUD';
                      const quick = computeSessionQuickStats(s);

                      return (
                        <tr
                          key={`${s.participant_id}-${s.source || 'cloud'}`}
                          className="border-b border-border/60"
                        >
                          <td className="px-2.5 py-2.5 font-mono font-semibold text-foreground">
                            <span>{s.participant_id}</span>
                            {s.study_version && (
                              <span className="ml-1.5 rounded border border-border px-1 py-0.5 text-[9px] font-normal text-muted-foreground">
                                {isFormalV4 ? 'v4' : isSplitV3 ? 'v3' : isUnifiedV2 ? 'v2' : s.study_version}
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2.5">
                            <Badge
                              variant="outline"
                              className={`font-mono text-[10px] ${
                                s.source === 'AWS_CLOUD'
                                  ? 'border-success/35 text-success'
                                  : s.source === 'IMPORTED_JSON'
                                    ? 'border-brand-border text-brand'
                                    : 'border-warning/35 text-warning'
                              }`}
                            >
                              {s.source === 'AWS_CLOUD'
                                ? 'AWS S3'
                                : s.source === 'IMPORTED_JSON'
                                  ? 'IMPORTED'
                                  : 'LOCAL'}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-2.5 font-mono text-[11px]">
                            {isUnifiedV2 ? (
                              <span className="text-tertiary">— (Unified)</span>
                            ) : s.part1_completed ? (
                              <span className="inline-flex items-center gap-1 text-success">
                                <CheckCircle2 size={13} /> Done ({p1Blocks}/3)
                              </span>
                            ) : (
                              <span className="text-warning">{p1Blocks}/3</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono text-[11px]">
                            {s.part2_completed ? (
                              <span className="inline-flex items-center gap-1 text-success">
                                <CheckCircle2 size={13} /> Done ({p2Blocks}/{expectedP2})
                              </span>
                            ) : (
                              <span className="text-muted-foreground">
                                {p2Blocks}/{expectedP2}
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono tabular-nums">{s.trials?.length || 0}</td>
                          <td className="px-2.5 py-2.5 font-mono tabular-nums">
                            {quick.accuracyPct !== null ? (
                              <span
                                className={
                                  quick.accuracyPct >= 85
                                    ? 'text-success'
                                    : quick.accuracyPct >= 65
                                      ? 'text-foreground'
                                      : 'text-warning'
                                }
                              >
                                {quick.accuracyPct}%
                              </span>
                            ) : (
                              <span className="text-tertiary">—</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono tabular-nums text-foreground">
                            {quick.meanRtMs !== null ? `${quick.meanRtMs} ms` : '—'}
                          </td>
                          <td className="px-2.5 py-2.5 font-mono tabular-nums">
                            <span className={surveysLen > 0 ? 'text-success' : 'text-muted-foreground'}>
                              {surveysLen}
                            </span>
                          </td>
                          <td className="px-2.5 py-2.5 font-mono text-[11px]">
                            <span
                              className={`inline-flex items-center gap-1.5 ${
                                healthy ? 'text-success' : 'text-danger'
                              }`}
                            >
                              {healthy ? <Eye size={13} /> : <ShieldAlert size={13} />}
                              {mode === 'SIMULATION_FALLBACK'
                                ? 'Key / Click Sim'
                                : `${fps} FPS (${Math.round((s.hardware_info?.cv_confidence_avg || 0) * 100)}%)`}
                            </span>
                          </td>
                          <td className="px-2.5 py-2.5 text-muted-foreground">
                            {s.updated_at ? new Date(s.updated_at).toLocaleString() : '—'}
                          </td>
                          <td className="px-2.5 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() =>
                                  handleExportExcel(
                                    [s],
                                    `aura_study_${s.participant_id}_${new Date().toISOString().slice(0, 10)}.xlsx`
                                  )
                                }
                              >
                                <FileSpreadsheet size={12} /> Excel
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                onClick={() => setInspectedSession(s)}
                              >
                                <FileCode2 size={12} /> JSON
                              </Button>
                              {!isCloud && !offlineLocalMode && authPassword && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  disabled={pushingPid === s.participant_id}
                                  onClick={() => handlePushSessionToAws(s)}
                                  className="border-brand-border text-brand"
                                >
                                  <CloudUpload size={12} />
                                  {pushingPid === s.participant_id ? 'Syncing' : 'Push'}
                                </Button>
                              )}
                              {s.presigned_url && (
                                <a
                                  href={s.presigned_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-foreground hover:bg-secondary"
                                >
                                  <ExternalLink size={11} /> S3
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Raw JSON Inspector Dialog */}
      <Dialog open={Boolean(inspectedSession)} onOpenChange={(open) => !open && setInspectedSession(null)}>
        <DialogContent className="max-h-[85vh] overflow-hidden sm:max-w-3xl">
          <DialogHeader className="flex flex-row items-center justify-between gap-4 pr-8">
            <DialogTitle>Raw Telemetry — {inspectedSession?.participant_id}</DialogTitle>
            {inspectedSession && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  triggerFileDownload(
                    `aura_${inspectedSession.participant_id}.json`,
                    JSON.stringify(inspectedSession, null, 2),
                    'application/json'
                  )
                }
                className="h-7 text-xs"
              >
                <Download size={12} /> Download JSON
              </Button>
            )}
          </DialogHeader>
          <pre className="max-h-[64vh] overflow-auto rounded-lg border border-border bg-background p-4 font-mono text-[11px] leading-relaxed text-foreground">
            {inspectedSession ? JSON.stringify(inspectedSession, null, 2) : ''}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
};
