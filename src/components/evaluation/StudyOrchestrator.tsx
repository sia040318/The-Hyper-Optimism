import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  Part1Condition,
  Part2Condition,
  STUDY_PARAMETERS,
  SURVEY_QUESTIONS,
  StudyConditionType,
  StudyPartNumber,
  getBlindedConditionLabel,
  getBlindedConditionLabelKo
} from '../../config/studyConfig';
import { SpatialAudioEngine } from '../../audio/SpatialAudioEngine';
import { GameWindowHandle } from '../../game';
import { inBrowserVision } from '../../services/InBrowserVisionService';
import {
  ScheduledBlockPlan,
  generateBlockSchedule,
  generatePracticeSchedule,
  getPart1ConditionOrder,
  getPart2ConditionOrder
} from '../../services/DeterministicStudyDirector';
import {
  ParticipantProfile,
  StudyHardwareInfo,
  StudySessionBundle,
  StudySurveyRecord,
  StudyTrialRecord,
  StudyWrapUpRecord,
  generateSessionId,
  isValidParticipantId,
  loadLocalSession,
  normalizeParticipantId,
  saveSessionLocally,
  suggestNextParticipantId,
  syncBlockToCloud,
  syncFullSessionToCloud
} from '../../services/StudyTelemetryService';
import { ProgressiveSurveyModal } from './ProgressiveSurveyModal';
import { StudyCalibrationStep } from './StudyCalibrationStep';
import { StudyCompleteView } from './StudyCompleteView';
import { StudyWrapUpModal } from './StudyWrapUpModal';
import { GazeZone, InBrowserVisionDiagnostics } from '../../types/gaze';
import { PersistentFeedbackState, StudyTrialProgress } from '../../types/evaluation';
import { ProxyTarget } from '../../types/threats';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Check, Crosshair, Eye, LogOut, Play, Volume2 } from 'lucide-react';

export type StudyVisualMode =
  | 'OFF'
  | 'PART1_BLIND_AUDIO'
  | 'PART2_PERSISTENT_SILENT_GAZE'
  | 'PART2_MIRROR_HAZARD';

interface StudyOrchestratorProps {
  isOpen: boolean;
  onClose: () => void;
  initialPasscode?: string;
  initialParticipantId?: string;
  audioEngine: SpatialAudioEngine;
  gameWindowRef: React.RefObject<GameWindowHandle | null>;
  currentGaze: GazeZone;
  volume: number;
  onVolumeChange: (vol: number) => void;
  onSimulateGaze: (zone: GazeZone, force?: boolean, overrideMs?: number) => void;
  onAudioActiveChange: (active: boolean) => void;
  onStudyVisualModeChange: (mode: StudyVisualMode) => void;
  onDisableMirrorClicksChange?: (disabled: boolean) => void;
  onPersistentFeedbackChange?: (state: PersistentFeedbackState | null) => void;
  onStudyTrialProgressChange?: (progress: StudyTrialProgress | null) => void;
  onStudyControlsAtBottomChange?: (visible: boolean) => void;
  mirrorInputNonce?: { zone: GazeZone; seq: number } | null;
}

const AlarmCycleCountdownBar: React.FC<{ remainingMs: number; totalMs: number }> = ({
  remainingMs,
  totalMs
}) => {
  const initialPct = Math.max(0, Math.min(100, (remainingMs / Math.max(1, totalMs)) * 100));
  const [widthPct, setWidthPct] = useState(initialPct);

  useEffect(() => {
    setWidthPct(initialPct);
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setWidthPct(0));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [initialPct, remainingMs]);

  return (
    <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-border/50">
      <div
        className="h-full bg-warning/85"
        style={{
          width: `${widthPct}%`,
          transition: `width ${remainingMs}ms linear`
        }}
      />
    </div>
  );
};

type OrchestratorPhase =
  | 'STEP0_GATE'
  | 'BLOCK_READY'
  | 'PART2_TRANSITION'
  | 'TRIAL_RUNNING'
  | 'STUDY_COMPLETE';

type TrialSubState =
  | 'BLOCK_COUNTDOWN'
  | 'INTER_TRIAL'
  | 'WAITING_FOR_CENTER'
  | 'AWAITING_RESPONSE'
  | 'TRIAL_FEEDBACK';

function getStudyResponseZoneFromKeyEvent(
  e: KeyboardEvent,
  allowFront: boolean
): ProxyTarget | null {
  const code = e.code;
  const key = e.key;
  // Use physical key e.code first so macOS/Windows Korean IME (ㅈ/ㅁ/ㄴ/ㅇ) always works identically to English
  if (
    allowFront &&
    (code === 'KeyW' || code === 'ArrowUp' || key === 'w' || key === 'W' || key === 'ArrowUp' || key === 'ㅈ')
  ) {
    return 'FRONT_WINDSHIELD';
  }
  if (code === 'KeyA' || code === 'ArrowLeft' || key === 'a' || key === 'A' || key === 'ArrowLeft' || key === 'ㅁ') {
    return 'LEFT_MIRROR';
  }
  if (code === 'KeyD' || code === 'ArrowRight' || key === 'd' || key === 'D' || key === 'ArrowRight' || key === 'ㅇ') {
    return 'RIGHT_MIRROR';
  }
  if (code === 'KeyS' || code === 'ArrowDown' || key === 's' || key === 'S' || key === 'ArrowDown' || key === 'ㄴ') {
    return 'REAR_MIRROR';
  }
  return null;
}

function getZoneDisplayShort(zone: ProxyTarget): string {
  switch (zone) {
    case 'FRONT_WINDSHIELD':
      return 'Front [W] · 전방';
    case 'LEFT_MIRROR':
      return 'Left [A] · 좌측';
    case 'REAR_MIRROR':
      return 'Rear [S] · 후방';
    case 'RIGHT_MIRROR':
      return 'Right [D] · 우측';
  }
}

const DEFAULT_PARTICIPANT_PROFILE: ParticipantProfile = {
  age_group: '',
  driving_experience: '',
  headphone_type: '',
  spatial_audio_familiarity: 3
};

export const StudyOrchestrator: React.FC<StudyOrchestratorProps> = ({
  isOpen,
  onClose,
  initialPasscode,
  initialParticipantId,
  audioEngine,
  gameWindowRef,
  currentGaze,
  volume,
  onVolumeChange,
  onSimulateGaze,
  onAudioActiveChange,
  onStudyVisualModeChange,
  onDisableMirrorClicksChange,
  onPersistentFeedbackChange,
  onStudyTrialProgressChange,
  onStudyControlsAtBottomChange,
  mirrorInputNonce
}) => {
  // Participant & Passcode State
  const [participantId, setParticipantId] = useState(() => {
    if (initialParticipantId) {
      const normalized = normalizeParticipantId(initialParticipantId);
      if (isValidParticipantId(normalized)) return normalized;
    }
    return suggestNextParticipantId();
  });
  const [studyPasscode, setStudyPasscode] = useState(
    initialPasscode || STUDY_PARAMETERS.defaultStudyPasscode
  );
  const [participantProfile, setParticipantProfile] = useState<ParticipantProfile>(
    DEFAULT_PARTICIPANT_PROFILE
  );
  const [phase, setPhase] = useState<OrchestratorPhase>('STEP0_GATE');

  // Step 0 Calibration State
  const [audioOutputLabel, setAudioOutputLabel] = useState('Default Stereo Output');
  const [leftEarTested, setLeftEarTested] = useState(false);
  const [rightEarTested, setRightEarTested] = useState(false);
  const [stereoOverride, setStereoOverride] = useState(false);

  const [trackingMode, setTrackingMode] = useState<'WEBCAM' | 'SIMULATION'>('WEBCAM');
  const [isWebcamRunning, setIsWebcamRunning] = useState(() => inBrowserVision.getIsRunning());
  const [webcamLoading, setWebcamLoading] = useState(false);
  const [webcamLabel, setWebcamLabel] = useState('In-Browser Webcam (MediaPipe)');
  const [webcamError, setWebcamError] = useState<string | null>(null);
  const [visionDiag, setVisionDiag] = useState<InBrowserVisionDiagnostics | null>(null);
  const [faceDetectedNow, setFaceDetectedNow] = useState(false);
  const [isCalibrated, setIsCalibrated] = useState(() => inBrowserVision.getCalibrationState().isCalibrated);
  const [isCalibratingCrosshair, setIsCalibratingCrosshair] = useState(false);
  const calibratedForPidRef = useRef<string | null>(null);

  const [testLeftSeen, setTestLeftSeen] = useState(false);
  const [testRearSeen, setTestRearSeen] = useState(false);
  const [testRightSeen, setTestRightSeen] = useState(false);
  const [mirrorCheckOverride, setMirrorCheckOverride] = useState(false);

  // 2-Part Split Schedule & Block State (v3_split)
  const [activePart, setActivePart] = useState<StudyPartNumber>(1);
  const [part1Order, setPart1Order] = useState<Part1Condition[]>(() =>
    getPart1ConditionOrder(participantId)
  );
  const [part2Order, setPart2Order] = useState<Part2Condition[]>(() =>
    getPart2ConditionOrder(participantId)
  );
  const [blockIdx, setBlockIdx] = useState(0);

  const [activePlan, setActivePlan] = useState<ScheduledBlockPlan | null>(null);
  const [isPracticeRun, setIsPracticeRun] = useState(false);
  const [currentTrialIdx, setCurrentTrialIdx] = useState(0);
  const [trialSubState, setTrialSubState] = useState<TrialSubState>('INTER_TRIAL');
  const [showGazeFallbackPrompt, setShowGazeFallbackPrompt] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string>('Stand by... · 대기 중...');
  const [lastTrialRtMs, setLastTrialRtMs] = useState<number | null>(null);
  const [isExitConfirmOpen, setIsExitConfirmOpen] = useState(false);
  const [persistentFeedback, setPersistentFeedback] = useState<PersistentFeedbackState | null>(null);
  const [pressHighlightZone, setPressHighlightZone] = useState<ProxyTarget | null>(null);
  const pressHighlightTimerRef = useRef<number | null>(null);
  const lastProcessedExplicitRef = useRef<{ zone: ProxyTarget; at: number } | null>(null);
  const lastHandledMirrorSeqRef = useRef<number>(0);

  // Progressive Survey & End-of-Study Wrap-Up State
  const [surveyModalOpen, setSurveyModalOpen] = useState(false);
  const [wrapUpModalOpen, setWrapUpModalOpen] = useState(false);
  const [surveyCompletedConds, setSurveyCompletedConds] = useState<StudyConditionType[]>([]);
  const [initialScoresMap, setInitialScoresMap] = useState<Record<string, Record<string, number>>>({});
  const [currentScoresMap, setCurrentScoresMap] = useState<Record<string, Record<string, number>>>({});

  // Session & Background Sync Telemetry
  const [sessionBundle, setSessionBundle] = useState<StudySessionBundle | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Video & Overlay Refs (Step 0 Setup vs Highway PIP)
  const setupVideoRef = useRef<HTMLVideoElement | null>(null);
  const setupCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Trial Timing & Cumulative CV Sampling Refs
  const timerIdsRef = useRef<number[]>([]);
  const trialTokenRef = useRef<number>(0);
  const trialOnsetPerfRef = useRef<number>(0);
  const trialOnsetWallMsRef = useRef<number>(Date.now());
  const trialFirstRespMsRef = useRef<number | null>(null);
  const trialFirstWrongZoneRef = useRef<ProxyTarget | null>(null);
  const trialWrongAttemptsRef = useRef<number>(0);
  const trialConfidenceSamplesRef = useRef<number[]>([]);
  const trialFpsSamplesRef = useRef<number[]>([]);
  const trialEyesOffRoadMsRef = useRef<number>(0);
  const lastSamplePerfRef = useRef<number>(0);
  const trialResolvedRef = useRef<boolean>(false);
  const confirmedRtRef = useRef<number | null>(null);

  const sessionFpsSumRef = useRef<number>(0);
  const sessionFpsCountRef = useRef<number>(0);
  const sessionConfSumRef = useRef<number>(0);
  const sessionConfCountRef = useRef<number>(0);

  const currentGazeRef = useRef<GazeZone>(currentGaze);
  const activePlanRef = useRef<ScheduledBlockPlan | null>(null);
  const isPracticeRunRef = useRef<boolean>(false);
  const currentTrialIdxRef = useRef<number>(0);
  const trialSubStateRef = useRef<TrialSubState>('INTER_TRIAL');
  const sessionBundleRef = useRef<StudySessionBundle | null>(null);
  const phaseRef = useRef<OrchestratorPhase>(phase);
  const activePartRef = useRef<StudyPartNumber>(activePart);
  const part1OrderRef = useRef<Part1Condition[]>(part1Order);
  const part2OrderRef = useRef<Part2Condition[]>(part2Order);
  const blockIdxRef = useRef<number>(blockIdx);
  const isWebcamRunningRef = useRef<boolean>(isWebcamRunning);
  const useSimFallbackRef = useRef<boolean>(trackingMode === 'SIMULATION');

  const runTrialRef = useRef<(plan: ScheduledBlockPlan, idx: number) => void>(() => {});
  const finalizeTrialRef = useRef<
    (
      plan: ScheduledBlockPlan,
      idx: number,
      confirmedRtMs: number | null,
      alarmDurationMs: number,
      respondedZone: ProxyTarget | 'TIMEOUT'
    ) => void
  >(() => {});

  useEffect(() => { currentGazeRef.current = currentGaze; }, [currentGaze]);
  useEffect(() => { activePlanRef.current = activePlan; }, [activePlan]);
  useEffect(() => { isPracticeRunRef.current = isPracticeRun; }, [isPracticeRun]);
  useEffect(() => { currentTrialIdxRef.current = currentTrialIdx; }, [currentTrialIdx]);
  useEffect(() => { trialSubStateRef.current = trialSubState; }, [trialSubState]);
  useEffect(() => { sessionBundleRef.current = sessionBundle; }, [sessionBundle]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { activePartRef.current = activePart; }, [activePart]);
  useEffect(() => { part1OrderRef.current = part1Order; }, [part1Order]);
  useEffect(() => { part2OrderRef.current = part2Order; }, [part2Order]);
  useEffect(() => { blockIdxRef.current = blockIdx; }, [blockIdx]);
  useEffect(() => { isWebcamRunningRef.current = isWebcamRunning; }, [isWebcamRunning]);
  useEffect(() => { useSimFallbackRef.current = trackingMode === 'SIMULATION'; }, [trackingMode]);

  const normalizedPid = useMemo(() => normalizeParticipantId(participantId), [participantId]);
  const stereoConfirmed = (leftEarTested && rightEarTested) || stereoOverride;
  const useSimFallback = trackingMode === 'SIMULATION';
  const isRunningOnHighway = phase === 'TRIAL_RUNNING';
  const isPart1ActiveBlock = Boolean(activePlan && activePlan.part === 1);
  const isHighwayCanvasInteractive =
    isRunningOnHighway && !surveyModalOpen && !wrapUpModalOpen && !isExitConfirmOpen;

  // Keep Latin Square orders synced with participantId in Step 0; invalidate prior participant calibration
  useEffect(() => {
    const idForOrder = isValidParticipantId(normalizedPid) ? normalizedPid : participantId;
    setPart1Order(getPart1ConditionOrder(idForOrder));
    setPart2Order(getPart2ConditionOrder(idForOrder));

    if (
      phase === 'STEP0_GATE' &&
      calibratedForPidRef.current &&
      calibratedForPidRef.current !== normalizedPid
    ) {
      inBrowserVision.resetCalibration();
      setIsCalibrated(false);
      setTestLeftSeen(false);
      setTestRearSeen(false);
      setTestRightSeen(false);
      setMirrorCheckOverride(false);
      calibratedForPidRef.current = null;
    }
  }, [normalizedPid, participantId, phase]);

  const existingLocalSession = useMemo(() => {
    if (!isValidParticipantId(normalizedPid) || normalizedPid === 'P_00') return null;
    if (sessionBundle && sessionBundle.participant_id === normalizedPid) return null;
    return loadLocalSession(normalizedPid);
  }, [normalizedPid, sessionBundle]);

  const clearAllTimers = useCallback(() => {
    timerIdsRef.current.forEach((id) => {
      clearTimeout(id);
      clearInterval(id);
    });
    timerIdsRef.current = [];
  }, []);

  const scheduleTimeout = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(fn, ms);
    timerIdsRef.current.push(id);
    return id;
  }, []);

  // Re-attach existing MediaStream to active <video> preview whenever phase or webcam state changes
  useEffect(() => {
    if (!isOpen || !isWebcamRunning || surveyModalOpen) return;
    const attach = () => {
      const targetVideo =
        phase === 'STEP0_GATE'
          ? setupVideoRef.current
          : phase === 'TRIAL_RUNNING'
            ? pipVideoRef.current
            : null;
      if (targetVideo) {
        inBrowserVision.attachVideoElement(targetVideo);
      }
    };
    attach();
    const rafId = requestAnimationFrame(attach);
    return () => cancelAnimationFrame(rafId);
  }, [isOpen, isWebcamRunning, phase, activePlan, trackingMode, surveyModalOpen]);

  useEffect(() => {
    onPersistentFeedbackChange?.(persistentFeedback);
  }, [persistentFeedback, onPersistentFeedbackChange]);

  useEffect(() => {
    if (!isOpen || !isRunningOnHighway || !activePlan || surveyModalOpen || wrapUpModalOpen) {
      onStudyTrialProgressChange?.(null);
      onStudyControlsAtBottomChange?.(false);
      return;
    }
    onStudyTrialProgressChange?.({
      current: currentTrialIdx + 1,
      total: activePlan.trials.length,
      part: activePlan.part,
      conditionLabel: isPracticeRun
        ? `Part ${activePlan.part} Warm-Up`
        : getBlindedConditionLabel(activePlan.part, activePlan.conditionOrder),
      conditionLabelKo: isPracticeRun
        ? `${activePlan.part}단계 연습`
        : getBlindedConditionLabelKo(activePlan.part, activePlan.conditionOrder),
      gazeMuteEnabled: false // Strictly blinded during active trials
    });
    onStudyControlsAtBottomChange?.(
      isPart1ActiveBlock || useSimFallback || showGazeFallbackPrompt || !isWebcamRunning
    );
  }, [
    isOpen,
    isRunningOnHighway,
    activePlan,
    isPracticeRun,
    surveyModalOpen,
    wrapUpModalOpen,
    currentTrialIdx,
    isPart1ActiveBlock,
    useSimFallback,
    showGazeFallbackPrompt,
    isWebcamRunning,
    onStudyTrialProgressChange,
    onStudyControlsAtBottomChange
  ]);

  // Sync mirror click lock with App -> GameWindow (disable accidental clicks during Part 2 webcam gaze until fallback)
  useEffect(() => {
    const shouldDisable =
      isOpen &&
      phase === 'TRIAL_RUNNING' &&
      !isPart1ActiveBlock &&
      isWebcamRunning &&
      trackingMode === 'WEBCAM' &&
      !showGazeFallbackPrompt;
    onDisableMirrorClicksChange?.(shouldDisable);
  }, [
    isOpen,
    phase,
    isPart1ActiveBlock,
    isWebcamRunning,
    trackingMode,
    showGazeFallbackPrompt,
    onDisableMirrorClicksChange
  ]);

  // Ambient engine audio ONLY during active highway driving trials
  useEffect(() => {
    if (!isOpen) return;
    const activeDriving =
      isRunningOnHighway && !surveyModalOpen && !wrapUpModalOpen && !isExitConfirmOpen;
    audioEngine.setAmbientEnabled(activeDriving);
  }, [isOpen, isRunningOnHighway, surveyModalOpen, wrapUpModalOpen, isExitConfirmOpen, audioEngine]);

  // Detect Audio Output & Video Devices on open
  useEffect(() => {
    if (!isOpen) return;
    setIsWebcamRunning(inBrowserVision.getIsRunning());
    if (navigator.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          const audioOut = devices.find((d) => d.kind === 'audiooutput' && d.label);
          if (audioOut?.label) setAudioOutputLabel(audioOut.label);
          const videoIn = devices.find((d) => d.kind === 'videoinput' && d.label);
          if (videoIn?.label) setWebcamLabel(videoIn.label);
        })
        .catch(() => {});
    }
  }, [isOpen]);

  // Subscribe to InBrowserVision telemetry when orchestrator is open
  useEffect(() => {
    if (!isOpen) return;

    const unsub = inBrowserVision.subscribe((msg) => {
      setFaceDetectedNow(msg.face_detected);
      if (msg.diagnostics) {
        setVisionDiag(msg.diagnostics);
      }

      if (
        phaseRef.current === 'TRIAL_RUNNING' &&
        trialSubStateRef.current === 'AWAITING_RESPONSE'
      ) {
        const now = performance.now();
        const dt = lastSamplePerfRef.current > 0 ? Math.min(120, now - lastSamplePerfRef.current) : 0;
        lastSamplePerfRef.current = now;

        const conf = msg.face_detected ? msg.confidence : 0;
        trialConfidenceSamplesRef.current.push(conf);
        sessionConfSumRef.current += conf;
        sessionConfCountRef.current += 1;

        if (msg.diagnostics?.fps) {
          trialFpsSamplesRef.current.push(msg.diagnostics.fps);
          sessionFpsSumRef.current += msg.diagnostics.fps;
          sessionFpsCountRef.current += 1;
        }

        const rawZone = msg.diagnostics?.rawZone ?? msg.gaze_zone;
        if (msg.face_detected && rawZone !== 'CENTER' && dt > 0) {
          trialEyesOffRoadMsRef.current += dt;
        }
      }
    });

    let rafId: number;
    const drawOverlay = () => {
      const isSetupPhase = phaseRef.current === 'STEP0_GATE';
      const v = isSetupPhase ? setupVideoRef.current : pipVideoRef.current;
      const c = isSetupPhase ? setupCanvasRef.current : pipCanvasRef.current;
      if (inBrowserVision.getIsRunning() && c && v && v.videoWidth > 0 && v.videoHeight > 0) {
        if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
          c.width = v.videoWidth;
          c.height = v.videoHeight;
        }
        inBrowserVision.drawDebugOverlay(c);
      }
      rafId = requestAnimationFrame(drawOverlay);
    };
    rafId = requestAnimationFrame(drawOverlay);

    return () => {
      unsub();
      cancelAnimationFrame(rafId);
    };
  }, [isOpen]);

  // Suspend simulator alerts when Study opens; clean up when Orchestrator closes
  useEffect(() => {
    if (isOpen) {
      audioEngine.setThreatAlertsSuspended(true);
      audioEngine.stopStudyTrialAlert();
      audioEngine.setAmbientEnabled(false);
      return;
    }

    clearAllTimers();
    setIsCalibratingCrosshair(false);
    setPersistentFeedback(null);
    setPressHighlightZone(null);
    if (pressHighlightTimerRef.current !== null) {
      clearTimeout(pressHighlightTimerRef.current);
      pressHighlightTimerRef.current = null;
    }
    audioEngine.stopStudyTrialAlert();
    audioEngine.setAmbientEnabled(false);
    audioEngine.setStudyAudioMode(null);
    audioEngine.setThreatAlertsSuspended(false);
    onStudyVisualModeChange('OFF');
    onPersistentFeedbackChange?.(null);
    onStudyTrialProgressChange?.(null);
    onStudyControlsAtBottomChange?.(false);
    gameWindowRef.current?.setStudyAutopilotMode(false, false);
  }, [
    isOpen,
    clearAllTimers,
    audioEngine,
    onStudyVisualModeChange,
    onPersistentFeedbackChange,
    onStudyTrialProgressChange,
    onStudyControlsAtBottomChange,
    gameWindowRef
  ]);

  const handleStartWebcam = async () => {
    setWebcamError(null);
    if (inBrowserVision.getIsRunning()) {
      if (setupVideoRef.current) {
        inBrowserVision.attachVideoElement(setupVideoRef.current);
      }
      setIsWebcamRunning(true);
      setTrackingMode('WEBCAM');
      return;
    }
    setWebcamLoading(true);
    const ok = await inBrowserVision.start(setupVideoRef.current || undefined);
    setWebcamLoading(false);
    if (ok) {
      setIsWebcamRunning(true);
      setTrackingMode('WEBCAM');
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((devices) => {
          const v = devices.find((d) => d.kind === 'videoinput' && d.label);
          if (v?.label) setWebcamLabel(v.label);
          const a = devices.find((d) => d.kind === 'audiooutput' && d.label);
          if (a?.label) setAudioOutputLabel(a.label);
        })
        .catch(() => {});
    } else {
      setWebcamError(
        inBrowserVision.getLastError() ||
          'Webcam access denied or unavailable. Switch to Key / Click mode above to continue.'
      );
    }
  };

  const handleCalibrateCenter = () => {
    inBrowserVision.calibrateCenter();
    onSimulateGaze('CENTER', true, 0);
    setIsCalibrated(true);
    calibratedForPidRef.current = normalizedPid;
    setTestLeftSeen(false);
    setTestRearSeen(false);
    setTestRightSeen(false);
    setMirrorCheckOverride(false);
    audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
  };

  const handleTriggerCrosshairCalibration = () => {
    if (!isWebcamRunning || !faceDetectedNow || isCalibratingCrosshair) return;
    setIsCalibratingCrosshair(true);
    scheduleTimeout(() => {
      if (inBrowserVision.getIsRunning()) {
        inBrowserVision.calibrateCenter();
        onSimulateGaze('CENTER', true, 0);
        setIsCalibrated(true);
        calibratedForPidRef.current = normalizedPid;
        setTestLeftSeen(false);
        setTestRearSeen(false);
        setTestRightSeen(false);
        setMirrorCheckOverride(false);
        audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
      }
      setIsCalibratingCrosshair(false);
    }, 600);
  };

  // Step 0 live Left / Rear / Right mirror tracking verification feedback
  useEffect(() => {
    if (!isOpen || phase !== 'STEP0_GATE') return;
    if (currentGaze === 'LEFT_MIRROR' && !testLeftSeen) {
      setTestLeftSeen(true);
      audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
    } else if (currentGaze === 'REAR_MIRROR' && !testRearSeen) {
      setTestRearSeen(true);
      audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
    } else if (currentGaze === 'RIGHT_MIRROR' && !testRightSeen) {
      setTestRightSeen(true);
      audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
    }
  }, [isOpen, phase, currentGaze, testLeftSeen, testRearSeen, testRightSeen, audioEngine]);

  // --- BLOCK COMPLETION & PROGRESSIVE SURVEY HANDLER ---
  const finishBlockAndOpenSurvey = useCallback(
    (plan: ScheduledBlockPlan) => {
      clearAllTimers();
      audioEngine.stopStudyTrialAlert();
      audioEngine.setAmbientEnabled(false);
      gameWindowRef.current?.clearStudyHazards(false);

      const ord = plan.part === 1 ? part1OrderRef.current : part2OrderRef.current;
      const completed = ord.slice(0, plan.conditionOrder);
      setSurveyCompletedConds(completed);
      setSurveyModalOpen(true);
    },
    [audioEngine, clearAllTimers, gameWindowRef]
  );

  // --- SPLIT 2-PART TRIAL EXECUTION ---
  const triggerTrialOnset = useCallback(
    (plan: ScheduledBlockPlan, idx: number) => {
      if (phaseRef.current !== 'TRIAL_RUNNING') return;
      const trial = plan.trials[idx];
      if (!trial) return;

      clearAllTimers();
      const myToken = ++trialTokenRef.current;
      trialOnsetPerfRef.current = performance.now();
      trialOnsetWallMsRef.current = Date.now();
      lastSamplePerfRef.current = trialOnsetPerfRef.current;
      setPersistentFeedback(null);
      setTrialSubState('AWAITING_RESPONSE');
      trialSubStateRef.current = 'AWAITING_RESPONSE';

      // Car-free highway: do NOT spawn study hazard vehicles so audio localization is never visually spoiled
      gameWindowRef.current?.clearStudyHazards(false);
      audioEngine.triggerStudyTrialAlert(trial.targetZone, 7.5).then((onsetPerf) => {
        if (onsetPerf > 0 && trialTokenRef.current === myToken && !trialResolvedRef.current) {
          trialOnsetPerfRef.current = onsetPerf;
          lastSamplePerfRef.current = onsetPerf;
        }
      });

      const isPart1 = plan.part === 1;
      const webcamActive = isWebcamRunningRef.current && !useSimFallbackRef.current;
      if (!isPart1 && webcamActive) {
        inBrowserVision.resetStabilizer('CENTER');
      }

      // Strictly neutral banners across Part 2 conditions (zero blinding leak)
      setStatusBanner(
        isPart1
          ? isPracticeRunRef.current
            ? 'Warm-up — press W (Front), A (Left), S (Rear), D (Right) · 연습 — W/A/S/D 키 선택'
            : 'Alert active — press W (Front), A (Left), S (Rear), D (Right) · 경보 발생 — W/A/S/D 키 선택'
          : webcamActive
            ? isPracticeRunRef.current
              ? 'Warm-up — look at the matching Left, Rear, or Right mirror · 연습 — 해당 미러를 바라보세요'
              : 'Alert active — look at the matching mirror with your eyes · 경보 발생 — 해당 미러를 눈으로 확인하세요'
            : 'Alert active — press A (Left), S (Rear), D (Right) or click mirror · 경보 발생 — A/S/D 또는 미러 클릭'
      );

      // Fallback unlock only for Part 2 webcam gaze blocks (Part 1 already accepts A/S/D & clicks from 0 ms)
      if (!isPart1) {
        scheduleTimeout(() => {
          if (
            trialTokenRef.current === myToken &&
            !trialResolvedRef.current &&
            confirmedRtRef.current === null
          ) {
            setShowGazeFallbackPrompt(true);
          }
        }, STUDY_PARAMETERS.gazeFallbackTimeoutMs);
      }

      const responseTimeoutMs = isPart1
        ? STUDY_PARAMETERS.part1ResponseTimeoutMs
        : STUDY_PARAMETERS.part2ResponseTimeoutMs;

      // Symmetric max response timeout within each part (eliminates censoring bias)
      scheduleTimeout(() => {
        if (
          trialTokenRef.current === myToken &&
          !trialResolvedRef.current &&
          confirmedRtRef.current === null
        ) {
          finalizeTrialRef.current(plan, idx, null, responseTimeoutMs, 'TIMEOUT');
        }
      }, responseTimeoutMs);
    },
    [audioEngine, clearAllTimers, gameWindowRef, scheduleTimeout]
  );

  const finalizeTrial = useCallback(
    (
      plan: ScheduledBlockPlan,
      idx: number,
      confirmedRtMs: number | null,
      alarmDurationMs: number,
      respondedZone: ProxyTarget | 'TIMEOUT'
    ) => {
      if (trialResolvedRef.current) return;
      trialResolvedRef.current = true;
      clearAllTimers();
      audioEngine.stopStudyTrialAlert();
      gameWindowRef.current?.clearStudyHazards(false);

      const trial = plan.trials[idx];
      const isPersistent = plan.part === 2 && plan.condition !== 'GAZE_CONTINGENT_3D';
      const wastedAlarmMs =
        isPersistent && confirmedRtMs !== null
          ? Math.max(0, alarmDurationMs - confirmedRtMs)
          : 0;

      const evalZone =
        trialFirstWrongZoneRef.current ?? (respondedZone !== 'TIMEOUT' ? respondedZone : null);
      const isFrontBackRev =
        (trial.targetZone === 'FRONT_WINDSHIELD' && evalZone === 'REAR_MIRROR') ||
        (trial.targetZone === 'REAR_MIRROR' && evalZone === 'FRONT_WINDSHIELD');
      const isLeftRightRev =
        (trial.targetZone === 'LEFT_MIRROR' && evalZone === 'RIGHT_MIRROR') ||
        (trial.targetZone === 'RIGHT_MIRROR' && evalZone === 'LEFT_MIRROR');

      const confSamples = trialConfidenceSamplesRef.current;
      const cvAvg =
        confSamples.length > 0
          ? Math.round((confSamples.reduce((a, b) => a + b, 0) / confSamples.length) * 100) / 100
          : isWebcamRunningRef.current
            ? 0.95
            : 1.0;

      // Practice warm-up trials are NEVER logged to telemetry or AWS
      if (!isPracticeRunRef.current) {
        const record: StudyTrialRecord = {
          participant_id: plan.participantId,
          session_seed: plan.sessionSeed,
          part: plan.part,
          condition: plan.condition,
          condition_order: plan.conditionOrder,
          trial_index: trial.trialIndex,
          target_zone: trial.targetZone,
          threat_azimuth_deg: trial.threatAzimuthDeg,
          onset_timestamp_ms: trialOnsetWallMsRef.current,
          first_response_ms: trialFirstRespMsRef.current ?? confirmedRtMs,
          confirmed_rt_ms: confirmedRtMs,
          response_zone: respondedZone,
          is_correct: respondedZone === trial.targetZone,
          is_front_back_reversal: isFrontBackRev,
          is_left_right_reversal: isLeftRightRev,
          wrong_attempts_count: trialWrongAttemptsRef.current,
          alarm_duration_ms: Math.round(alarmDurationMs),
          wasted_alarm_ms: Math.round(wastedAlarmMs),
          beep_pulse_count: audioEngine.getBeepPulseCount(),
          eyes_off_road_ms: Math.round(trialEyesOffRoadMsRef.current),
          cv_confidence_avg: cvAvg,
          timestamp_iso: new Date().toISOString()
        };

        setSessionBundle((prev) => {
          if (!prev) return prev;
          const avgFps =
            sessionFpsCountRef.current > 0
              ? Math.round(sessionFpsSumRef.current / sessionFpsCountRef.current)
              : prev.hardware_info.webcam_fps_avg;
          const avgConf =
            sessionConfCountRef.current > 0
              ? Math.round((sessionConfSumRef.current / sessionConfCountRef.current) * 100) / 100
              : prev.hardware_info.cv_confidence_avg;
          const updated: StudySessionBundle = {
            ...prev,
            hardware_info: {
              ...prev.hardware_info,
              webcam_fps_avg: avgFps,
              cv_confidence_avg: avgConf
            },
            trials: [...prev.trials, record]
          };
          saveSessionLocally(updated);
          sessionBundleRef.current = updated;
          return updated;
        });
      }

      setTrialSubState('TRIAL_FEEDBACK');
      trialSubStateRef.current = 'TRIAL_FEEDBACK';
      setShowGazeFallbackPrompt(false);
      setPersistentFeedback(null);
      if (isPracticeRunRef.current) {
        if (respondedZone === trial.targetZone) {
          setStatusBanner(
            `Warm-up correct: ${getZoneDisplayShort(trial.targetZone)} · 연습 정답`
          );
        } else {
          setStatusBanner(
            `Warm-up cue was ${getZoneDisplayShort(trial.targetZone)} · 연습 정답 방향 안내`
          );
        }
      } else if (respondedZone === 'TIMEOUT') {
        setStatusBanner('Response window elapsed — advancing · 응답 시간 초과 — 다음 시행으로');
      }
      onSimulateGaze('CENTER', true, 0);

      scheduleTimeout(() => {
        runTrialRef.current(plan, idx + 1);
      }, isPracticeRunRef.current ? 750 : 360);
    },
    [audioEngine, clearAllTimers, gameWindowRef, onSimulateGaze, scheduleTimeout]
  );

  finalizeTrialRef.current = finalizeTrial;

  const startBlockRef = useRef<
    (
      targetPart: StudyPartNumber,
      targetBlockIdx: number,
      withCountdown?: boolean,
      overridePart1?: Part1Condition[],
      overridePart2?: Part2Condition[],
      overridePid?: string
    ) => void
  >(() => {});

  const runTrial = useCallback(
    (plan: ScheduledBlockPlan, idx: number) => {
      if (idx >= plan.trials.length) {
        if (isPracticeRunRef.current) {
          setIsPracticeRun(false);
          isPracticeRunRef.current = false;
          startBlockRef.current(plan.part, 0, true);
          return;
        }
        finishBlockAndOpenSurvey(plan);
        return;
      }

      clearAllTimers();
      const myToken = ++trialTokenRef.current;
      const trial = plan.trials[idx];
      setCurrentTrialIdx(idx);
      currentTrialIdxRef.current = idx;
      setTrialSubState('INTER_TRIAL');
      trialSubStateRef.current = 'INTER_TRIAL';
      setShowGazeFallbackPrompt(false);
      setPersistentFeedback(null);
      trialResolvedRef.current = false;
      trialFirstRespMsRef.current = null;
      trialFirstWrongZoneRef.current = null;
      confirmedRtRef.current = null;
      trialWrongAttemptsRef.current = 0;
      trialConfidenceSamplesRef.current = [];
      trialFpsSamplesRef.current = [];
      trialEyesOffRoadMsRef.current = 0;
      lastSamplePerfRef.current = 0;

      audioEngine.stopStudyTrialAlert();
      gameWindowRef.current?.clearStudyHazards(false);
      onSimulateGaze('CENTER', true, 0);
      setStatusBanner(
        `Eyes forward on highway · Trial ${idx + 1}/${plan.trials.length} · 정면 주시`
      );

      scheduleTimeout(() => {
        if (phaseRef.current !== 'TRIAL_RUNNING' || trialTokenRef.current !== myToken) return;
        if (
          plan.part === 2 &&
          isWebcamRunningRef.current &&
          !useSimFallbackRef.current &&
          currentGazeRef.current !== 'CENTER'
        ) {
          setTrialSubState('WAITING_FOR_CENTER');
          trialSubStateRef.current = 'WAITING_FOR_CENTER';
          setStatusBanner('Look forward at highway (or press R) · 정면을 바라보세요 (R 재보정)');

          // Escape timeout recenter baseline if posture shifted so drifted raw gaze does not misfire at onset
          scheduleTimeout(() => {
            if (
              phaseRef.current === 'TRIAL_RUNNING' &&
              trialTokenRef.current === myToken &&
              trialSubStateRef.current === 'WAITING_FOR_CENTER'
            ) {
              inBrowserVision.calibrateCenter();
              onSimulateGaze('CENTER', true, 0);
              triggerTrialOnset(plan, idx);
            }
          }, STUDY_PARAMETERS.waitingForCenterTimeoutMs);
          return;
        }
        triggerTrialOnset(plan, idx);
      }, trial.interTrialDelayMs);
    },
    [audioEngine, clearAllTimers, finishBlockAndOpenSurvey, gameWindowRef, onSimulateGaze, scheduleTimeout, triggerTrialOnset]
  );

  runTrialRef.current = runTrial;

  // Resume onset as soon as gaze returns to CENTER
  useEffect(() => {
    if (phase === 'TRIAL_RUNNING' && trialSubState === 'WAITING_FOR_CENTER' && currentGaze === 'CENTER') {
      const plan = activePlanRef.current;
      if (plan) {
        triggerTrialOnset(plan, currentTrialIdxRef.current);
      }
    }
  }, [phase, trialSubState, currentGaze, triggerTrialOnset]);

  const startPracticeBlock = (
    targetPart: StudyPartNumber,
    overridePid?: string
  ) => {
    const pid = overridePid || sessionBundleRef.current?.participant_id || normalizedPid;
    const plan = generatePracticeSchedule(pid, targetPart);
    clearAllTimers();
    trialTokenRef.current += 1;
    setIsPracticeRun(true);
    isPracticeRunRef.current = true;
    setActivePart(targetPart);
    activePartRef.current = targetPart;
    setActivePlan(plan);
    activePlanRef.current = plan;
    setCurrentTrialIdx(0);
    currentTrialIdxRef.current = 0;
    setLastTrialRtMs(null);
    setPersistentFeedback(null);

    audioEngine.setStudyAudioMode(plan.condition);
    onStudyVisualModeChange(targetPart === 1 ? 'PART1_BLIND_AUDIO' : 'PART2_MIRROR_HAZARD');
    gameWindowRef.current?.setStudyAutopilotMode(true, true);
    gameWindowRef.current?.clearStudyHazards(false);
    onSimulateGaze('CENTER', true, 0);

    setPhase('TRIAL_RUNNING');
    phaseRef.current = 'TRIAL_RUNNING';
    setTrialSubState('BLOCK_COUNTDOWN');
    trialSubStateRef.current = 'BLOCK_COUNTDOWN';
    setStatusBanner(
      targetPart === 1
        ? 'Part 1 Warm-Up (4 unlogged trials) · 1단계 짧은 연습 (미기록)'
        : 'Part 2 Warm-Up (3 unlogged gaze trials) · 2단계 시선 연습 (미기록)'
    );
    scheduleTimeout(() => {
      if (phaseRef.current === 'TRIAL_RUNNING') {
        runTrial(plan, 0);
      }
    }, 2200);
  };

  const startBlock = (
    targetPart: StudyPartNumber,
    targetBlockIdx: number,
    withCountdown = true,
    overridePart1?: Part1Condition[],
    overridePart2?: Part2Condition[],
    overridePid?: string
  ) => {
    const ord =
      targetPart === 1
        ? overridePart1 || part1OrderRef.current
        : overridePart2 || part2OrderRef.current;
    const cond = ord[targetBlockIdx];
    const pid = overridePid || sessionBundleRef.current?.participant_id || normalizedPid;
    const plan = generateBlockSchedule(pid, targetPart, cond, targetBlockIdx + 1);
    clearAllTimers();
    trialTokenRef.current += 1;
    setIsPracticeRun(false);
    isPracticeRunRef.current = false;
    setActivePart(targetPart);
    activePartRef.current = targetPart;
    setBlockIdx(targetBlockIdx);
    blockIdxRef.current = targetBlockIdx;
    setActivePlan(plan);
    activePlanRef.current = plan;
    setCurrentTrialIdx(0);
    currentTrialIdxRef.current = 0;
    setLastTrialRtMs(null);
    setPersistentFeedback(null);

    audioEngine.setStudyAudioMode(cond);
    onStudyVisualModeChange(
      targetPart === 1
        ? 'PART1_BLIND_AUDIO'
        : cond === 'GAZE_CONTINGENT_3D'
          ? 'PART2_MIRROR_HAZARD'
          : 'PART2_PERSISTENT_SILENT_GAZE'
    );
    gameWindowRef.current?.setStudyAutopilotMode(true, true);
    gameWindowRef.current?.clearStudyHazards(false);
    onSimulateGaze('CENTER', true, 0);

    setPhase('TRIAL_RUNNING');
    phaseRef.current = 'TRIAL_RUNNING';

    if (withCountdown) {
      const label = getBlindedConditionLabel(targetPart, targetBlockIdx + 1);
      const labelKo = getBlindedConditionLabelKo(targetPart, targetBlockIdx + 1);
      setTrialSubState('BLOCK_COUNTDOWN');
      trialSubStateRef.current = 'BLOCK_COUNTDOWN';
      setStatusBanner(
        `Part ${targetPart} · ${label} · ${labelKo} (${targetBlockIdx + 1}/${ord.length}) · Starting...`
      );
      scheduleTimeout(() => {
        if (phaseRef.current === 'TRIAL_RUNNING') {
          runTrial(plan, 0);
        }
      }, STUDY_PARAMETERS.blockIntroCountdownMs);
    } else {
      runTrial(plan, 0);
    }
  };

  startBlockRef.current = startBlock;

  // --- INITIALIZE 2-PART SPLIT SESSION (v3_split) ---
  const handleBeginEmpiricalStudy = async () => {
    const cleanPid = normalizeParticipantId(participantId);
    setParticipantId(cleanPid);
    if (!isValidParticipantId(cleanPid)) return;

    await audioEngine.ensureReadyWithoutAmbient();
    onAudioActiveChange(true);
    audioEngine.stopStudyTrialAlert();
    onSimulateGaze('CENTER', true, 0);

    const p1Ord = getPart1ConditionOrder(cleanPid);
    const p2Ord = getPart2ConditionOrder(cleanPid);
    setPart1Order(p1Ord);
    part1OrderRef.current = p1Ord;
    setPart2Order(p2Ord);
    part2OrderRef.current = p2Ord;

    sessionFpsSumRef.current = 0;
    sessionFpsCountRef.current = 0;
    sessionConfSumRef.current = 0;
    sessionConfCountRef.current = 0;

    const hardwareInfo: StudyHardwareInfo = {
      audio_output_device: audioOutputLabel,
      webcam_label: isWebcamRunning && trackingMode === 'WEBCAM' ? webcamLabel : 'Simulation Fallback',
      webcam_fps_avg: visionDiag?.fps || 0,
      cv_confidence_avg: isWebcamRunning && trackingMode === 'WEBCAM' ? 0.95 : 1.0,
      input_mode: isWebcamRunning && trackingMode === 'WEBCAM' ? 'WEBCAM_MEDIAPIPE' : 'SIMULATION_FALLBACK',
      user_agent: navigator.userAgent
    };

    const initialBundle: StudySessionBundle = {
      participant_id: cleanPid,
      study_version: 'v4_formal',
      session_id: generateSessionId(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      hardware_info: hardwareInfo,
      participant_profile: { ...participantProfile },
      part1_condition_order: p1Ord,
      part2_condition_order: p2Ord,
      part1_completed: false,
      part2_completed: false,
      completed_blocks: [],
      synced_blocks: [],
      notes: {},
      trials: [],
      surveys: [],
      sync_status: 'PENDING'
    };

    saveSessionLocally(initialBundle);
    setSessionBundle(initialBundle);
    sessionBundleRef.current = initialBundle;
    setActivePart(1);
    activePartRef.current = 1;
    setBlockIdx(0);
    blockIdxRef.current = 0;
    setSurveyCompletedConds([]);
    setInitialScoresMap({});
    setCurrentScoresMap({});
    setSyncError(null);

    // Start short 4-trial unlogged Part 1 warm-up before Block 1
    startPracticeBlock(1, cleanPid);
  };

  // --- RESUME EXISTING LOCAL SESSION ---
  const handleResumeExistingSession = async () => {
    if (!existingLocalSession) return;
    await audioEngine.ensureReadyWithoutAmbient();
    onAudioActiveChange(true);
    audioEngine.stopStudyTrialAlert();
    onSimulateGaze('CENTER', true, 0);

    const doneBlocks = new Set(existingLocalSession.completed_blocks || []);
    const deduplicatedTrials = (existingLocalSession.trials || []).filter((t) =>
      doneBlocks.has(`PART${t.part}#${t.condition}`)
    );

    const bundle: StudySessionBundle = {
      ...existingLocalSession,
      trials: deduplicatedTrials,
      session_id: existingLocalSession.session_id || generateSessionId()
    };
    saveSessionLocally(bundle);

    const p1Ord = bundle.part1_condition_order?.length
      ? bundle.part1_condition_order
      : getPart1ConditionOrder(bundle.participant_id);
    const p2Ord = bundle.part2_condition_order?.length
      ? bundle.part2_condition_order
      : getPart2ConditionOrder(bundle.participant_id);

    setParticipantId(bundle.participant_id);
    setPart1Order(p1Ord);
    part1OrderRef.current = p1Ord;
    setPart2Order(p2Ord);
    part2OrderRef.current = p2Ord;
    setSessionBundle(bundle);
    sessionBundleRef.current = bundle;

    const isSplitSession =
      bundle.study_version === 'v4_formal' ||
      bundle.study_version === 'v3_split' ||
      (!bundle.part1_completed && p1Ord.length > 0 && bundle.study_version !== 'v2_unified');
    const nextP1Idx = isSplitSession ? p1Ord.findIndex((c) => !doneBlocks.has(`PART1#${c}`)) : -1;
    const nextP2Idx = p2Ord.findIndex((c) => !doneBlocks.has(`PART2#${c}`));

    const targetPart: StudyPartNumber = nextP1Idx !== -1 ? 1 : 2;
    const nextIdx = targetPart === 1 ? nextP1Idx : nextP2Idx;

    const initMap: Record<string, Record<string, number>> = {};
    const currMap: Record<string, Record<string, number>> = {};
    (bundle.surveys || [])
      .filter((s) => s.part === targetPart)
      .forEach((s) => {
        if (!initMap[s.condition]) initMap[s.condition] = {};
        if (!currMap[s.condition]) currMap[s.condition] = {};
        initMap[s.condition][s.question_id] = s.initial_score;
        currMap[s.condition][s.question_id] = s.final_score;
      });
    setInitialScoresMap(initMap);
    setCurrentScoresMap(currMap);
    setActivePart(targetPart);
    activePartRef.current = targetPart;

    if (nextIdx !== -1) {
      setBlockIdx(nextIdx);
      blockIdxRef.current = nextIdx;
      onStudyVisualModeChange(targetPart === 1 ? 'PART1_BLIND_AUDIO' : 'PART2_MIRROR_HAZARD');
      gameWindowRef.current?.setStudyAutopilotMode(true, true);
      setPhase(targetPart === 2 && nextIdx === 0 && isSplitSession ? 'PART2_TRANSITION' : 'BLOCK_READY');
      return;
    }

    setPhase('STUDY_COMPLETE');
  };

  const triggerPressHighlight = useCallback((zone: ProxyTarget) => {
    setPressHighlightZone(zone);
    if (pressHighlightTimerRef.current !== null) {
      clearTimeout(pressHighlightTimerRef.current);
    }
    pressHighlightTimerRef.current = window.setTimeout(() => {
      setPressHighlightZone(null);
      pressHighlightTimerRef.current = null;
    }, 180);
  }, []);

  // Unified mirror/direction response handler for both webcam gaze transitions and explicit key/click inputs
  const processMirrorResponse = useCallback(
    (zone: ProxyTarget | GazeZone, fromExplicitInput: boolean) => {
      if (
        phaseRef.current !== 'TRIAL_RUNNING' ||
        trialSubStateRef.current !== 'AWAITING_RESPONSE' ||
        surveyModalOpen ||
        wrapUpModalOpen ||
        isExitConfirmOpen
      ) {
        return;
      }

      const plan = activePlanRef.current;
      if (!plan || trialResolvedRef.current) return;
      const isPart1 = plan.part === 1;

      const validProxyZone: ProxyTarget | null =
        zone === 'LEFT_MIRROR' ||
        zone === 'RIGHT_MIRROR' ||
        zone === 'REAR_MIRROR' ||
        (isPart1 && zone === 'FRONT_WINDSHIELD')
          ? zone
          : null;
      if (!validProxyZone) {
        return;
      }

      const now = performance.now();
      if (fromExplicitInput) {
        lastProcessedExplicitRef.current = { zone: validProxyZone, at: now };
      } else if (
        lastProcessedExplicitRef.current &&
        lastProcessedExplicitRef.current.zone === validProxyZone &&
        now - lastProcessedExplicitRef.current.at < 150
      ) {
        return;
      }

      const trial = plan.trials[currentTrialIdxRef.current];
      if (!trial) return;

      const isPersistent = plan.part === 2 && plan.condition !== 'GAZE_CONTINGENT_3D';
      const rawElapsedMs = now - trialOnsetPerfRef.current;

      // Part 1 accepts only explicit W/A/S/D or click; Part 2 ignores <180ms pre-onset stale webcam frames
      if (isPart1 && !fromExplicitInput) return;
      if (!isPart1 && !fromExplicitInput && rawElapsedMs < 180) return;

      const elapsedMs = Math.max(50, Math.round(rawElapsedMs));
      if (trialFirstRespMsRef.current === null) {
        trialFirstRespMsRef.current = elapsedMs;
      }

      if (isPart1) {
        // Part 1 Symmetric W/A/S/D Localization: 1-shot lock on first keypress/click, stop audio, advance
        if (confirmedRtRef.current !== null) return;
        confirmedRtRef.current = elapsedMs;
        setLastTrialRtMs(elapsedMs);
        if (validProxyZone !== trial.targetZone) {
          trialFirstWrongZoneRef.current = validProxyZone;
          trialWrongAttemptsRef.current = 1;
        }
        triggerPressHighlight(validProxyZone);
        clearAllTimers();
        audioEngine.stopStudyTrialAlert();
        audioEngine.playInputAckTick();
        const feedbackGazeZone: GazeZone =
          validProxyZone === 'FRONT_WINDSHIELD' ? 'CENTER' : validProxyZone;
        setPersistentFeedback({
          lastInputZone: feedbackGazeZone,
          lastInputAt: now,
          acceptedZone: feedbackGazeZone,
          acceptedRtMs: elapsedMs,
          alarmEndPerfMs: now + 220,
          alarmRemainingMs: 220,
          alarmTotalMs: 220
        });
        setStatusBanner(`Answer recorded (${elapsedMs} ms) · Advancing / 응답 기록됨 · 다음 시행으로`);
        scheduleTimeout(() => {
          finalizeTrialRef.current(
            plan,
            currentTrialIdxRef.current,
            elapsedMs,
            elapsedMs,
            validProxyZone
          );
        }, 220);
        return;
      }

      // Part 2 Closed-Loop Gaze Evaluation (both conditions use symmetric gaze/fallback input)
      if (validProxyZone === trial.targetZone) {
        if (confirmedRtRef.current !== null) return;
        confirmedRtRef.current = elapsedMs;
        setLastTrialRtMs(elapsedMs);
        setShowGazeFallbackPrompt(false);
        clearAllTimers();

        const mirrorGazeZone: GazeZone =
          validProxyZone === 'FRONT_WINDSHIELD' ? 'CENTER' : validProxyZone;

        if (!isPersistent) {
          // GAZE_CONTINGENT_3D: immediately silence alert upon mirror verification
          audioEngine.stopStudyTrialAlert();
          gameWindowRef.current?.clearStudyHazards(true);
          setTrialSubState('TRIAL_FEEDBACK');
          trialSubStateRef.current = 'TRIAL_FEEDBACK';
          setStatusBanner(`Mirror verified (${elapsedMs} ms) · 시선 확인됨`);
          scheduleTimeout(() => {
            finalizeTrialRef.current(
              plan,
              currentTrialIdxRef.current,
              elapsedMs,
              elapsedMs,
              trial.targetZone
            );
          }, 260);
        } else {
          // SPATIAL_3D_PERSISTENT (or legacy persistent): log check with tactile tick, keep 3.0s fixed alarm sounding
          audioEngine.playInputAckTick();
          const persistentFloor = STUDY_PARAMETERS.traditionalAlarmMaxDurationMs;
          if (elapsedMs < persistentFloor) {
            const remaining = persistentFloor - elapsedMs;
            setPersistentFeedback({
              lastInputZone: mirrorGazeZone,
              lastInputAt: now,
              acceptedZone: mirrorGazeZone,
              acceptedRtMs: elapsedMs,
              alarmEndPerfMs: now + remaining,
              alarmRemainingMs: remaining,
              alarmTotalMs: persistentFloor
            });
            setStatusBanner(`Mirror verified (${elapsedMs} ms) · 시선 확인됨`);
            scheduleTimeout(() => {
              finalizeTrialRef.current(
                plan,
                currentTrialIdxRef.current,
                elapsedMs,
                persistentFloor,
                trial.targetZone
              );
            }, remaining);
          } else {
            setPersistentFeedback({
              lastInputZone: mirrorGazeZone,
              lastInputAt: now,
              acceptedZone: mirrorGazeZone,
              acceptedRtMs: elapsedMs,
              alarmEndPerfMs: now + 260,
              alarmRemainingMs: 260,
              alarmTotalMs: persistentFloor
            });
            setStatusBanner(`Mirror verified (${elapsedMs} ms) · 시선 확인됨`);
            scheduleTimeout(() => {
              finalizeTrialRef.current(
                plan,
                currentTrialIdxRef.current,
                elapsedMs,
                elapsedMs,
                trial.targetZone
              );
            }, 260);
          }
        }
      } else if (confirmedRtRef.current === null) {
        if (trialFirstWrongZoneRef.current === null) {
          trialFirstWrongZoneRef.current = validProxyZone;
        }
        trialWrongAttemptsRef.current += 1;
      }
    },
    [
      audioEngine,
      clearAllTimers,
      gameWindowRef,
      isExitConfirmOpen,
      scheduleTimeout,
      surveyModalOpen,
      wrapUpModalOpen,
      triggerPressHighlight
    ]
  );

  // Monitor webcam mirror gaze transitions ONLY during Part 2 (both conditions symmetric)
  useEffect(() => {
    if (
      phase !== 'TRIAL_RUNNING' ||
      trialSubState !== 'AWAITING_RESPONSE' ||
      surveyModalOpen ||
      isExitConfirmOpen ||
      activePlanRef.current?.part !== 2
    ) {
      return;
    }
    if (
      currentGaze === 'LEFT_MIRROR' ||
      currentGaze === 'RIGHT_MIRROR' ||
      currentGaze === 'REAR_MIRROR'
    ) {
      processMirrorResponse(currentGaze, false);
    }
  }, [phase, trialSubState, surveyModalOpen, isExitConfirmOpen, currentGaze, processMirrorResponse]);

  // Process direct mirror bezel clicks forwarded from GameWindow even if zone matches currentGaze
  useEffect(() => {
    if (!mirrorInputNonce || mirrorInputNonce.seq === lastHandledMirrorSeqRef.current) return;
    lastHandledMirrorSeqRef.current = mirrorInputNonce.seq;
    processMirrorResponse(mirrorInputNonce.zone, true);
  }, [mirrorInputNonce, processMirrorResponse]);

  // Quick [R] recenter hotkey during active study trials
  useEffect(() => {
    if (!isOpen || !isRunningOnHighway || surveyModalOpen || isExitConfirmOpen) return;
    const onRecenterKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (
        (e.code === 'KeyR' || e.key === 'r' || e.key === 'R' || e.key === 'ㄱ') &&
        isWebcamRunning &&
        trackingMode === 'WEBCAM'
      ) {
        e.preventDefault();
        inBrowserVision.calibrateCenter();
        onSimulateGaze('CENTER', true, 0);
        setIsCalibrated(true);
        audioEngine.ensureReadyWithoutAmbient().then(() => audioEngine.playAcknowledgeEarcon());
      }
    };
    window.addEventListener('keydown', onRecenterKey);
    return () => window.removeEventListener('keydown', onRecenterKey);
  }, [isOpen, isRunningOnHighway, surveyModalOpen, isExitConfirmOpen, isWebcamRunning, trackingMode, audioEngine, onSimulateGaze]);

  // Part 1: W/A/S/D always active. Part 2: A/S/D active only in Simulation Mode or after fallback timeout.
  useEffect(() => {
    if (
      phase !== 'TRIAL_RUNNING' ||
      trialSubState !== 'AWAITING_RESPONSE' ||
      surveyModalOpen ||
      wrapUpModalOpen ||
      isExitConfirmOpen
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      const plan = activePlanRef.current;
      const isPart1 = Boolean(plan && plan.part === 1);
      if (!isPart1 && !useSimFallback && !showGazeFallbackPrompt && isWebcamRunning) return;
      if (confirmedRtRef.current !== null) return;
      const zone = getStudyResponseZoneFromKeyEvent(e, isPart1);
      if (zone) {
        e.preventDefault();
        if (zone !== 'FRONT_WINDSHIELD') {
          onSimulateGaze(zone, true);
        }
        processMirrorResponse(zone, true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    phase,
    trialSubState,
    surveyModalOpen,
    wrapUpModalOpen,
    isExitConfirmOpen,
    useSimFallback,
    showGazeFallbackPrompt,
    isWebcamRunning,
    onSimulateGaze,
    processMirrorResponse
  ]);

  // --- SURVEY SUBMIT WITH NON-BLOCKING BACKGROUND AWS SYNC ---
  const handleSurveySubmit = (
    updatedScoresByCond: Record<string, Record<string, number>>,
    blockComment?: string
  ) => {
    const currentPart = activePartRef.current;
    const applicableQs = SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(currentPart));
    const latestCond = surveyCompletedConds[surveyCompletedConds.length - 1];

    const nextInitial = { ...initialScoresMap };
    if (latestCond && !nextInitial[latestCond]) {
      nextInitial[latestCond] = { ...(updatedScoresByCond[latestCond] || {}) };
    }
    const nextCurrent = { ...currentScoresMap, ...updatedScoresByCond };

    setInitialScoresMap(nextInitial);
    setCurrentScoresMap(nextCurrent);

    const nowIso = new Date().toISOString();
    const orderList =
      currentPart === 1 ? part1OrderRef.current : part2OrderRef.current;
    const updatedSurveys: StudySurveyRecord[] = [];
    surveyCompletedConds.forEach((cond) => {
      const condOrder =
        currentPart === 1
          ? (orderList as Part1Condition[]).indexOf(cond as Part1Condition) + 1
          : (orderList as Part2Condition[]).indexOf(cond as Part2Condition) + 1;
      applicableQs.forEach((q) => {
        const initScore = nextInitial[cond]?.[q.id] ?? 5.0;
        const finalScore = nextCurrent[cond]?.[q.id] ?? 5.0;
        updatedSurveys.push({
          participant_id: sessionBundleRef.current?.participant_id || normalizedPid,
          part: currentPart,
          question_id: q.id,
          condition: cond,
          condition_order: condOrder,
          initial_score: initScore,
          final_score: finalScore,
          score_delta: Math.round((finalScore - initScore) * 10) / 10,
          timestamp_iso: nowIso
        });
      });
    });

    const isLastBlockInPart = blockIdxRef.current >= orderList.length - 1;

    const prevBundle = sessionBundleRef.current;
    if (prevBundle && latestCond) {
      const otherSurveys = prevBundle.surveys.filter((s) => s.part !== currentPart);
      const blockTag = `PART${currentPart}#${latestCond}`;
      const completedBlocks = prevBundle.completed_blocks.includes(blockTag)
        ? prevBundle.completed_blocks
        : [...prevBundle.completed_blocks, blockTag];
      const nextNotes = { ...(prevBundle.notes || {}) };
      if (blockComment && blockComment.trim()) {
        nextNotes[blockTag] = blockComment.trim();
      }

      const nextBundle: StudySessionBundle = {
        ...prevBundle,
        part1_completed: prevBundle.part1_completed || (currentPart === 1 && isLastBlockInPart),
        part2_completed: prevBundle.part2_completed || (currentPart === 2 && isLastBlockInPart),
        completed_blocks: completedBlocks,
        notes: nextNotes,
        surveys: [...otherSurveys, ...updatedSurveys],
        updated_at: nowIso,
        sync_status: 'PENDING'
      };

      setSessionBundle(nextBundle);
      sessionBundleRef.current = nextBundle;
      saveSessionLocally(nextBundle);

      setIsSyncing(true);
      syncBlockToCloud(nextBundle, currentPart, latestCond, studyPasscode).then((res) => {
        setIsSyncing(false);
        if (res.ok) {
          setSyncError(null);
          setSessionBundle((b) => {
            if (!b) return b;
            const synced: StudySessionBundle = {
              ...b,
              sync_status: 'SYNCED',
              last_sync_error: undefined,
              last_synced_at: res.lastSyncedAt || new Date().toISOString(),
              synced_blocks: res.syncedBlocks || b.synced_blocks,
              s3_key: res.s3Key || b.s3_key
            };
            sessionBundleRef.current = synced;
            return synced;
          });
        } else {
          setSyncError(res.error || 'Cloud sync failed.');
          setSessionBundle((b) => {
            if (!b) return b;
            const fallback: StudySessionBundle = {
              ...b,
              sync_status: 'LOCAL_FALLBACK',
              last_sync_error: res.error
            };
            sessionBundleRef.current = fallback;
            return fallback;
          });
        }
      });
    }

    setSurveyModalOpen(false);

    if (!isLastBlockInPart) {
      const nextIdx = blockIdxRef.current + 1;
      setBlockIdx(nextIdx);
      blockIdxRef.current = nextIdx;
      startBlock(currentPart, nextIdx, true);
    } else if (currentPart === 1) {
      // Transition cleanly from Part 1 (A/S/D localization) to Part 2 (Webcam Gaze Closed-Loop)
      audioEngine.setStudyAudioMode(null);
      audioEngine.setAmbientEnabled(false);
      onStudyVisualModeChange('PART2_MIRROR_HAZARD');
      gameWindowRef.current?.setStudyAutopilotMode(true, true);
      setActivePart(2);
      activePartRef.current = 2;
      setBlockIdx(0);
      blockIdxRef.current = 0;
      setSurveyCompletedConds([]);
      setInitialScoresMap({});
      setCurrentScoresMap({});
      setPhase('PART2_TRANSITION');
    } else {
      // Open blinded End-of-Study Wrap-Up modal BEFORE showing scores & condition debrief
      audioEngine.setStudyAudioMode(null);
      audioEngine.setAmbientEnabled(false);
      setWrapUpModalOpen(true);
    }
  };

  const handleWrapUpSubmit = (wrapUpRecord: StudyWrapUpRecord) => {
    const prevBundle = sessionBundleRef.current;
    if (prevBundle) {
      const nextBundle: StudySessionBundle = {
        ...prevBundle,
        wrap_up: wrapUpRecord,
        updated_at: new Date().toISOString(),
        sync_status: 'PENDING'
      };
      setSessionBundle(nextBundle);
      sessionBundleRef.current = nextBundle;
      saveSessionLocally(nextBundle);

      setIsSyncing(true);
      syncFullSessionToCloud(nextBundle, studyPasscode).then((res) => {
        setIsSyncing(false);
        if (res.ok) {
          setSyncError(null);
          setSessionBundle((b) => {
            if (!b) return b;
            const synced: StudySessionBundle = {
              ...b,
              sync_status: 'SYNCED',
              last_sync_error: undefined,
              last_synced_at: res.lastSyncedAt || new Date().toISOString(),
              synced_blocks: res.syncedBlocks || b.synced_blocks,
              s3_key: res.s3Key || b.s3_key
            };
            sessionBundleRef.current = synced;
            return synced;
          });
        } else {
          setSyncError(res.error || 'Cloud sync failed.');
          setSessionBundle((b) => {
            if (!b) return b;
            const fallback: StudySessionBundle = {
              ...b,
              sync_status: 'LOCAL_FALLBACK',
              last_sync_error: res.error
            };
            sessionBundleRef.current = fallback;
            return fallback;
          });
        }
      });
    }

    setWrapUpModalOpen(false);
    onStudyVisualModeChange('OFF');
    gameWindowRef.current?.setStudyAutopilotMode(false, false);
    setPhase('STUDY_COMPLETE');
  };

  // --- PAUSE / EXIT CONFIRMATION HANDLERS ---
  const handleRequestPauseExit = () => {
    clearAllTimers();
    setIsCalibratingCrosshair(false);
    setPersistentFeedback(null);
    audioEngine.stopStudyTrialAlert();
    audioEngine.setAmbientEnabled(false);
    gameWindowRef.current?.clearStudyHazards(false);
    setIsExitConfirmOpen(true);
  };

  const handleRestartCurrentBlock = () => {
    setIsExitConfirmOpen(false);
    const plan = activePlanRef.current;
    if (!plan) return;
    setSessionBundle((prev) => {
      if (!prev) return prev;
      const cleaned: StudySessionBundle = {
        ...prev,
        trials: prev.trials.filter((t) => !(t.part === plan.part && t.condition === plan.condition))
      };
      saveSessionLocally(cleaned);
      sessionBundleRef.current = cleaned;
      return cleaned;
    });
    startBlock(plan.part, blockIdxRef.current, true);
  };

  const handleSaveCompletedAndExit = () => {
    setIsExitConfirmOpen(false);
    const plan = activePlanRef.current;
    if (plan) {
      setSessionBundle((prev) => {
        if (!prev) return prev;
        const cleaned: StudySessionBundle = {
          ...prev,
          trials: prev.trials.filter((t) => !(t.part === plan.part && t.condition === plan.condition))
        };
        saveSessionLocally(cleaned);
        sessionBundleRef.current = cleaned;
        return cleaned;
      });
    }
    onClose();
  };

  // --- START NEXT PARTICIPANT RESET ---
  const handleStartNextParticipant = () => {
    clearAllTimers();
    trialTokenRef.current += 1;
    setPersistentFeedback(null);
    audioEngine.stopStudyTrialAlert();
    audioEngine.setAmbientEnabled(false);
    audioEngine.setStudyAudioMode(null);
    onStudyVisualModeChange('OFF');
    gameWindowRef.current?.setStudyAutopilotMode(false, false);

    // Force-reset gaze calibration so participant B never inherits participant A's baseline
    inBrowserVision.resetCalibration();
    setIsCalibrated(false);
    calibratedForPidRef.current = null;
    setIsCalibratingCrosshair(false);

    const nextPid = suggestNextParticipantId(
      sessionBundleRef.current?.participant_id || normalizedPid
    );
    setParticipantId(nextPid);
    setParticipantProfile(DEFAULT_PARTICIPANT_PROFILE);
    setSessionBundle(null);
    sessionBundleRef.current = null;
    setActivePlan(null);
    activePlanRef.current = null;
    setIsPracticeRun(false);
    isPracticeRunRef.current = false;
    setWrapUpModalOpen(false);
    setActivePart(1);
    activePartRef.current = 1;
    setPart1Order(getPart1ConditionOrder(nextPid));
    setPart2Order(getPart2ConditionOrder(nextPid));
    setBlockIdx(0);
    blockIdxRef.current = 0;
    setSurveyCompletedConds([]);
    setInitialScoresMap({});
    setCurrentScoresMap({});
    setLastTrialRtMs(null);
    setSyncError(null);
    setTestLeftSeen(false);
    setTestRearSeen(false);
    setTestRightSeen(false);
    setMirrorCheckOverride(false);
    setLeftEarTested(false);
    setRightEarTested(false);
    setStereoOverride(false);
    setPhase('STEP0_GATE');
  };

  const handleRetrySync = async () => {
    if (!sessionBundleRef.current) return;
    setIsSyncing(true);
    const res = await syncFullSessionToCloud(sessionBundleRef.current, studyPasscode);
    setIsSyncing(false);
    if (res.ok) {
      setSyncError(null);
      setSessionBundle((b) => {
        if (!b) return b;
        const synced: StudySessionBundle = {
          ...b,
          sync_status: 'SYNCED',
          last_sync_error: undefined,
          last_synced_at: res.lastSyncedAt || new Date().toISOString(),
          synced_blocks: res.syncedBlocks || b.synced_blocks,
          s3_key: res.s3Key || b.s3_key
        };
        sessionBundleRef.current = synced;
        return synced;
      });
    } else {
      setSyncError(res.error || 'Cloud retry failed.');
      setSessionBundle((b) => {
        if (!b) return b;
        const fallback: StudySessionBundle = {
          ...b,
          sync_status: 'LOCAL_FALLBACK',
          last_sync_error: res.error
        };
        sessionBundleRef.current = fallback;
        return fallback;
      });
    }
  };

  /**
   * Researcher E2E Verification Runner (P_00 only — complete 2-part v3_split session)
   */
  const handleRunAutomatedP00Test = async () => {
    const pid = 'P_00';
    const p1Ord = getPart1ConditionOrder(pid);
    const p2Ord = getPart2ConditionOrder(pid);
    const nowIso = new Date().toISOString();

    const trials: StudyTrialRecord[] = [];
    const surveys: StudySurveyRecord[] = [];
    const completedBlocks: string[] = [];

    p1Ord.forEach((cond, cIdx) => {
      const plan = generateBlockSchedule(pid, 1, cond, cIdx + 1);
      completedBlocks.push(`PART1#${cond}`);
      plan.trials.forEach((t, tIdx) => {
        const isMono = cond === 'MONO_BASELINE';
        const isStereo = cond === 'STEREO_BASELINE';
        const isOk = isMono ? tIdx % 4 === 0 : isStereo ? t.targetZone !== 'FRONT_WINDSHIELD' && t.targetZone !== 'REAR_MIRROR' : true;
        const respZone: ProxyTarget = isOk
          ? t.targetZone
          : t.targetZone === 'FRONT_WINDSHIELD'
            ? 'REAR_MIRROR'
            : t.targetZone === 'REAR_MIRROR'
              ? 'FRONT_WINDSHIELD'
              : t.targetZone === 'LEFT_MIRROR'
                ? 'RIGHT_MIRROR'
                : 'LEFT_MIRROR';
        const isFbRev =
          !isOk &&
          ((t.targetZone === 'FRONT_WINDSHIELD' && respZone === 'REAR_MIRROR') ||
            (t.targetZone === 'REAR_MIRROR' && respZone === 'FRONT_WINDSHIELD'));
        const rt = isMono ? 1640 + tIdx * 40 : isStereo ? 1280 + tIdx * 35 : 940 + tIdx * 28;
        trials.push({
          participant_id: pid,
          session_seed: plan.sessionSeed,
          part: 1,
          condition: cond,
          condition_order: cIdx + 1,
          trial_index: t.trialIndex,
          target_zone: t.targetZone,
          threat_azimuth_deg: t.threatAzimuthDeg,
          onset_timestamp_ms: Date.now() - 90000 + cIdx * 15000 + tIdx * 2000,
          first_response_ms: rt,
          confirmed_rt_ms: rt,
          response_zone: respZone,
          is_correct: isOk,
          is_front_back_reversal: isFbRev,
          is_left_right_reversal: !isOk && !isFbRev && (t.targetZone === 'LEFT_MIRROR' || t.targetZone === 'RIGHT_MIRROR'),
          wrong_attempts_count: isOk ? 0 : 1,
          alarm_duration_ms: rt,
          wasted_alarm_ms: 0,
          beep_pulse_count: Math.max(1, Math.round(rt / 360)),
          eyes_off_road_ms: 0,
          cv_confidence_avg: 0.95,
          timestamp_iso: nowIso
        });
      });

      SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(1)).forEach((q) => {
        const init =
          cond === 'SPATIAL_3D'
            ? q.lowerIsBetter
              ? 2.0
              : 8.5
            : cond === 'STEREO_BASELINE'
              ? q.lowerIsBetter
                ? 5.0
                : 6.0
              : q.lowerIsBetter
                ? 7.5
                : 3.5;
        surveys.push({
          participant_id: pid,
          part: 1,
          question_id: q.id,
          condition: cond,
          condition_order: cIdx + 1,
          initial_score: init,
          final_score: init,
          score_delta: 0,
          timestamp_iso: nowIso
        });
      });
    });

    p2Ord.forEach((cond, cIdx) => {
      const plan = generateBlockSchedule(pid, 2, cond, cIdx + 1);
      completedBlocks.push(`PART2#${cond}`);
      plan.trials.forEach((t, tIdx) => {
        const isGaze = cond === 'GAZE_CONTINGENT_3D';
        const isPersistent = !isGaze;
        const rt = isGaze ? 640 + tIdx * 28 : 980 + tIdx * 35;
        const wrongAttempts = isPersistent && tIdx % 3 === 0 ? 1 : 0;
        const alarmDur = isGaze ? rt : STUDY_PARAMETERS.traditionalAlarmMaxDurationMs;
        const wasted = isGaze ? 0 : Math.max(0, alarmDur - rt);
        trials.push({
          participant_id: pid,
          session_seed: plan.sessionSeed,
          part: 2,
          condition: cond,
          condition_order: cIdx + 1,
          trial_index: t.trialIndex,
          target_zone: t.targetZone,
          threat_azimuth_deg: t.threatAzimuthDeg,
          onset_timestamp_ms: Date.now() - 45000 + cIdx * 15000 + tIdx * 2200,
          first_response_ms: wrongAttempts > 0 ? rt - 420 : rt - 180,
          confirmed_rt_ms: rt,
          response_zone: t.targetZone,
          is_correct: true,
          is_front_back_reversal: false,
          is_left_right_reversal: wrongAttempts > 0 && t.targetZone !== 'REAR_MIRROR',
          wrong_attempts_count: wrongAttempts,
          alarm_duration_ms: alarmDur,
          wasted_alarm_ms: wasted,
          beep_pulse_count: isGaze ? 2 : 9,
          eyes_off_road_ms: isPersistent ? 890 : 410,
          cv_confidence_avg: 0.95,
          timestamp_iso: nowIso
        });
      });

      SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(2)).forEach((q) => {
        const init =
          cond === 'GAZE_CONTINGENT_3D'
            ? q.lowerIsBetter
              ? 1.5
              : 9.0
            : q.lowerIsBetter
              ? 8.0
              : 3.5;
        surveys.push({
          participant_id: pid,
          part: 2,
          question_id: q.id,
          condition: cond,
          condition_order: cIdx + 1,
          initial_score: init,
          final_score: init,
          score_delta: 0,
          timestamp_iso: nowIso
        });
      });
    });

    const bundle: StudySessionBundle = {
      participant_id: pid,
      study_version: 'v4_formal',
      session_id: generateSessionId(),
      created_at: nowIso,
      updated_at: nowIso,
      hardware_info: {
        audio_output_device: audioOutputLabel,
        webcam_label: isWebcamRunning ? webcamLabel : 'E2E Calibration Self-Test',
        webcam_fps_avg: visionDiag?.fps || 30,
        cv_confidence_avg: 0.95,
        input_mode: isWebcamRunning ? 'WEBCAM_MEDIAPIPE' : 'SIMULATION_FALLBACK',
        user_agent: navigator.userAgent
      },
      participant_profile: {
        age_group: '20-24',
        driving_experience: '1_TO_3Y',
        headphone_type: 'OVER_EAR',
        spatial_audio_familiarity: 4
      },
      part1_condition_order: p1Ord,
      part2_condition_order: p2Ord,
      part1_completed: true,
      part2_completed: true,
      completed_blocks: completedBlocks,
      synced_blocks: [],
      trials,
      surveys,
      wrap_up: {
        part1_preferred_condition: 'SPATIAL_3D',
        part1_preferred_label: getBlindedConditionLabel(1, p1Ord.indexOf('SPATIAL_3D') + 1),
        part2_preferred_condition: 'GAZE_CONTINGENT_3D',
        part2_preferred_label: getBlindedConditionLabel(2, p2Ord.indexOf('GAZE_CONTINGENT_3D') + 1),
        umux_capabilities: 6,
        umux_ease: 6,
        umux_lite_score: 83.3,
        sus_equivalent_score: 77.0,
        webcam_reliability: 6,
        overall_comment: 'Synthetic v4_formal E2E verification run',
        timestamp_iso: nowIso
      },
      sync_status: 'PENDING'
    };

    setPart1Order(p1Ord);
    setPart2Order(p2Ord);
    setSessionBundle(bundle);
    sessionBundleRef.current = bundle;
    saveSessionLocally(bundle);
    setIsSyncing(true);
    setPhase('STUDY_COMPLETE');
    const res = await syncBlockToCloud(bundle, 2, p2Ord[p2Ord.length - 1], studyPasscode);
    setIsSyncing(false);
    if (res.ok) {
      setSyncError(null);
      setSessionBundle((b) => {
        if (!b) return b;
        const synced: StudySessionBundle = {
          ...b,
          sync_status: 'SYNCED',
          last_sync_error: undefined,
          last_synced_at: res.lastSyncedAt || new Date().toISOString(),
          synced_blocks: res.syncedBlocks || b.synced_blocks,
          s3_key: res.s3Key || b.s3_key
        };
        sessionBundleRef.current = synced;
        return synced;
      });
    } else {
      setSyncError(res.error || 'Cloud sync failed.');
      setSessionBundle((b) => {
        if (!b) return b;
        const fallback: StudySessionBundle = {
          ...b,
          sync_status: 'LOCAL_FALLBACK',
          last_sync_error: res.error
        };
        sessionBundleRef.current = fallback;
        return fallback;
      });
    }
  };

  // Build blinded condition label maps (EN + KO) for progressive surveys
  const activeOrder = activePart === 1 ? part1Order : part2Order;
  const blindedLabelsMap = useMemo(() => {
    const map: Record<string, string> = {};
    activeOrder.forEach((cond, i) => {
      map[cond] = getBlindedConditionLabel(activePart, i + 1);
    });
    return map;
  }, [activePart, activeOrder]);

  const blindedLabelsKoMap = useMemo(() => {
    const map: Record<string, string> = {};
    activeOrder.forEach((cond, i) => {
      map[cond] = getBlindedConditionLabelKo(activePart, i + 1);
    });
    return map;
  }, [activePart, activeOrder]);

  if (!isOpen) return null;

  const pidValid = isValidParticipantId(normalizedPid);
  const profileComplete = Boolean(
    participantProfile.age_group &&
      participantProfile.driving_experience &&
      participantProfile.headphone_type
  );
  const allMirrorsVerified = (testLeftSeen && testRearSeen && testRightSeen) || mirrorCheckOverride;
  const webcamSetupOk =
    trackingMode === 'SIMULATION' || (isWebcamRunning && isCalibrated && allMirrorsVerified);
  const canBeginStudy = pidValid && profileComplete && stereoConfirmed && webcamSetupOk;
  const fpsOk = (visionDiag?.fps ?? 0) >= STUDY_PARAMETERS.minRequiredWebcamFps;

  return (
    <div
      className={`fixed inset-0 z-[10000] flex flex-col p-4 sm:p-6 ${
        isHighwayCanvasInteractive
          ? 'pointer-events-none bg-transparent'
          : 'pointer-events-auto bg-background/90 backdrop-blur-md'
      }`}
    >
      {/* STEP 0: UNIFIED AUDIO & GAZE CALIBRATION GATE */}
      {phase === 'STEP0_GATE' && (
        <StudyCalibrationStep
          participantId={participantId}
          onParticipantIdChange={(raw) => setParticipantId(raw.toUpperCase())}
          onNormalizeParticipantId={() => setParticipantId((p) => normalizeParticipantId(p))}
          participantProfile={participantProfile}
          onParticipantProfileChange={(patch) =>
            setParticipantProfile((prev) => ({ ...prev, ...patch }))
          }
          existingSession={existingLocalSession}
          onResumeExistingSession={handleResumeExistingSession}
          onSuggestNextId={() => setParticipantId(suggestNextParticipantId(normalizedPid))}
          studyPasscode={studyPasscode}
          onStudyPasscodeChange={setStudyPasscode}
          part1Order={part1Order}
          part2Order={part2Order}
          audioOutputLabel={audioOutputLabel}
          volume={volume}
          onVolumeChange={onVolumeChange}
          leftEarTested={leftEarTested}
          rightEarTested={rightEarTested}
          stereoVerified={stereoConfirmed}
          onTestEar={(ch) => {
            audioEngine.playStereoChannelTest(ch);
            if (ch === 'LEFT') setLeftEarTested(true);
            else setRightEarTested(true);
          }}
          onToggleStereoOverride={setStereoOverride}
          onPlaySampleCue={() => {
            audioEngine.ensureReadyWithoutAmbient().then(() => {
              onSimulateGaze('CENTER', true, 0);
              audioEngine.setStudyAudioMode('SPATIAL_3D');
              audioEngine.testDirection('LEFT_MIRROR');
            });
          }}
          trackingMode={trackingMode}
          onTrackingModeChange={(mode) => {
            setTrackingMode(mode);
            setWebcamError(null);
            if (mode === 'SIMULATION') {
              if (inBrowserVision.getIsRunning()) {
                inBrowserVision.stop();
              }
              setIsWebcamRunning(false);
              setFaceDetectedNow(false);
              setVisionDiag(null);
              setIsCalibrated(false);
              calibratedForPidRef.current = null;
            }
          }}
          isWebcamRunning={isWebcamRunning}
          webcamLoading={webcamLoading}
          webcamError={webcamError}
          faceDetectedNow={faceDetectedNow}
          isCalibrated={isCalibrated}
          isCalibratingCrosshair={isCalibratingCrosshair}
          currentGaze={currentGaze}
          visionDiag={visionDiag}
          testLeftSeen={testLeftSeen}
          testRearSeen={testRearSeen}
          testRightSeen={testRightSeen}
          mirrorCheckOverride={mirrorCheckOverride}
          onToggleMirrorCheckOverride={setMirrorCheckOverride}
          videoRef={setupVideoRef}
          canvasRef={setupCanvasRef}
          onStartWebcam={handleStartWebcam}
          onTriggerCrosshairCalibration={handleTriggerCrosshairCalibration}
          onRunAutomatedP00Test={handleRunAutomatedP00Test}
          isSyncing={isSyncing}
          canBeginStudy={canBeginStudy}
          onBeginStudy={handleBeginEmpiricalStudy}
          onClose={onClose}
        />
      )}

      {/* RESUME BLOCK READY CARD (Only shown when resuming an interrupted local session) */}
      {phase === 'BLOCK_READY' && (
        <motion.div
          initial={{ opacity: 0, y: 8, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
          className="mx-auto my-auto flex w-full max-w-xl flex-col gap-5 rounded-[14px] border border-border bg-card p-6 sm:p-8"
        >
          {(() => {
            const blockNum = blockIdx + 1;
            const totalBlocks = activePart === 1 ? part1Order.length : part2Order.length;
            const blindedLabel = getBlindedConditionLabel(activePart, blockNum);
            const blindedLabelKo = getBlindedConditionLabelKo(activePart, blockNum);
            const trialCount =
              activePart === 1
                ? STUDY_PARAMETERS.part1TrialsPerCondition
                : STUDY_PARAMETERS.part2TrialsPerCondition;
            return (
              <>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-brand">
                    Resume Part {activePart} · 이어하기 · Block {blockNum} of {totalBlocks}
                  </div>
                  <h2 className="mt-1.5 font-heading text-2xl font-semibold tracking-[-0.03em] text-foreground">
                    {blindedLabel}{' '}
                    <span className="font-normal text-muted-foreground">/ {blindedLabelKo}</span>
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    {activePart === 1
                      ? 'Listen carefully to each directional warning on the car-free highway and press A (Left), S (Rear), or D (Right).'
                      : 'Keep your eyes ahead on the highway. When an audio alert sounds, glance at the Left, Rear, or Right mirror with your eyes.'}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-tertiary">
                    {activePart === 1
                      ? '차량 없는 도로에서 방향별 경보음을 듣고 A(좌)·S(후)·D(우) 키 또는 미러를 클릭하세요.'
                      : '도로 정면을 주시하다가 경보음이 울리면 해당 방향의 좌측·후방·우측 미러를 눈으로 바라보세요.'}
                  </p>
                </div>

                <div className="space-y-2 rounded-[10px] border border-border bg-background/60 p-4 text-[13px] leading-relaxed text-muted-foreground">
                  <div className="font-medium text-foreground">
                    Instructions · 안내 ({trialCount} trials · 회)
                  </div>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>Maintain forward focus between trials. · 시행 사이에는 정면을 주시하세요.</li>
                    <li>
                      {activePart === 1
                        ? 'Press A (Left), S (Rear), D (Right) or click a mirror. · A/S/D 키 또는 미러를 클릭하세요.'
                        : 'Glance at Left, Right, or Rear mirror on alert onset. · 경보 시 해당 미러를 눈으로 확인하세요.'}
                    </li>
                  </ul>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <Button type="button" variant="outline" onClick={onClose} className="h-9 text-sm">
                    Exit Study · 나가기
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    onClick={() => startBlock(activePart, blockIdx, true)}
                    className="h-9 px-5 text-sm font-medium"
                  >
                    <Play size={15} strokeWidth={1.75} />
                    Start {blindedLabel} · 시작
                  </Button>
                </div>
              </>
            );
          })()}
        </motion.div>
      )}

      {/* PART 1 -> PART 2 TRANSITION BRIEFING */}
      {phase === 'PART2_TRANSITION' && (
        <motion.div
          initial={{ opacity: 0, y: 8, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
          className="mx-auto my-auto flex w-full max-w-xl flex-col gap-5 rounded-[14px] border border-border bg-card p-6 sm:p-8"
        >
          <div>
            <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-success">
              Part 1 Complete · 1단계 완료 · Starting Part 2 of 2
            </div>
            <h2 className="mt-1.5 font-heading text-2xl font-semibold tracking-[-0.03em] text-foreground">
              Closed-Loop Mirror Gaze Evaluation{' '}
              <span className="font-normal text-muted-foreground">/ 시선 연동 경보 평가</span>
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Next, after a quick <strong className="font-medium text-foreground">3-trial warm-up</strong>, compare{' '}
              <strong className="font-medium text-foreground">{part2Order.length} alert systems</strong> ({STUDY_PARAMETERS.part2TrialsPerCondition} trials each) using{' '}
              <strong className="font-medium text-foreground">
                {isWebcamRunning && !useSimFallback ? 'your eyes (webcam gaze)' : 'mirror selection'}
              </strong>. Pay attention to how each alert behaves once you check the matching mirror.
            </p>
            <p className="mt-1 text-xs leading-relaxed text-tertiary">
              짧은 3회 시선 연습 후, 2가지 경보 시스템(각 {STUDY_PARAMETERS.part2TrialsPerCondition}회)을 비교합니다. 해당 미러를 눈으로 확인했을 때 각 시스템이 어떻게 반응하는지 주의 깊게 경험해 보세요.
            </p>
          </div>

          <div className="space-y-2 rounded-[10px] border border-border bg-background/60 p-4 text-[13px] leading-relaxed text-muted-foreground">
            <div className="font-medium text-foreground">Quick Check · 진행 안내</div>
            <ul className="list-disc space-y-1 pl-4">
              <li>Keep looking straight ahead between trials. · 시행 사이에는 정면을 주시하세요.</li>
              <li>For Rear-View mirror, glance slightly up toward the top-center bezel. · 후방 미러는 상단 중앙을 살짝 올려다보세요.</li>
              <li>Press <span className="font-mono text-foreground">R</span> anytime if you shift posture to recenter gaze. · 자세가 바뀌면 R 키로 재보정하세요.</li>
            </ul>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {isWebcamRunning && !useSimFallback ? (
              <Button
                type="button"
                variant="outline"
                onClick={handleCalibrateCenter}
                className="h-9 gap-1.5 text-sm"
              >
                <Crosshair size={14} /> Recenter Gaze · 정면 재보정
              </Button>
            ) : (
              <div />
            )}
            <Button
              type="button"
              variant="default"
              onClick={() => startPracticeBlock(2)}
              className="h-9 px-5 text-sm font-medium"
            >
              <Play size={15} strokeWidth={1.75} />
              Start Part 2 Warm-Up · 2단계 연습 시작
            </Button>
          </div>
        </motion.div>
      )}

      {/* ACTIVE HIGHWAY TRIAL HUD (Hidden whenever survey or wrap-up modal is open) */}
      {isRunningOnHighway && activePlan && !surveyModalOpen && !wrapUpModalOpen && (
        <div className="pointer-events-none fixed inset-0 flex flex-col justify-between px-4 pt-2.5 pb-4">
          {/* Compact Top Status Bar (Strictly Blinded — Identical Styling Across Part 2 Systems) */}
          <div className="pointer-events-auto relative mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-3 overflow-hidden rounded-lg border border-border-strong bg-card/92 px-3.5 py-1.5 backdrop-blur-md">
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
              <span className="font-semibold text-foreground">{activePlan.participantId}</span>
              <span className="opacity-30">|</span>
              <span className="text-brand">
                {isPracticeRun
                  ? `Part ${activePlan.part} · Warm-Up (Unlogged)`
                  : `Part ${activePlan.part} · ${getBlindedConditionLabel(activePlan.part, activePlan.conditionOrder)} (${activePlan.conditionOrder}/${activePlan.part === 1 ? part1Order.length : part2Order.length})`}
              </span>
              {activePlan.part === 1 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-secondary px-2 py-0.5 font-mono text-[10px] font-medium text-foreground">
                  <Volume2 size={11} />
                  Keys W/A/S/D · 4방향 청취
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-secondary px-2 py-0.5 font-mono text-[10px] font-medium text-foreground">
                  <Eye size={11} />
                  {isWebcamRunning && !useSimFallback
                    ? 'Mirror Gaze · 미러 시선 확인'
                    : 'Mirror Select · 미러 선택'}
                </span>
              )}
              <span className="opacity-30">|</span>
              <span>
                {isPracticeRun ? 'Practice · 연습' : 'Trial · 시행'}{' '}
                <strong className="text-foreground">{currentTrialIdx + 1}</strong>/{activePlan.trials.length}
              </span>
            </div>

            <div className="hidden h-3.5 w-px bg-border sm:block" />

            <div
              className={`text-xs font-medium ${
                persistentFeedback?.acceptedZone
                  ? 'text-foreground'
                  : trialSubState === 'AWAITING_RESPONSE' || trialSubState === 'WAITING_FOR_CENTER'
                    ? 'text-warning'
                    : trialSubState === 'TRIAL_FEEDBACK'
                      ? 'text-success'
                      : trialSubState === 'BLOCK_COUNTDOWN'
                        ? 'text-brand'
                        : 'text-foreground'
              }`}
            >
              {statusBanner}
            </div>

            {lastTrialRtMs !== null && (
              <span className="hidden rounded border border-border bg-secondary/70 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-success md:inline-block">
                Last · 최근 {lastTrialRtMs} ms
              </span>
            )}

            {isWebcamRunning && trackingMode === 'WEBCAM' && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={handleCalibrateCenter}
                title="Recenter neutral gaze baseline (R) / 정면 시선 재보정"
                className="h-6 gap-1 px-2 font-mono text-[10.5px] text-muted-foreground hover:text-foreground"
              >
                <Crosshair size={11} /> Recenter [R] · 재보정
              </Button>
            )}

            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleRequestPauseExit}
              className="ml-1 h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <LogOut size={12} /> Exit · 종료
            </Button>

            {persistentFeedback?.acceptedZone && persistentFeedback.alarmRemainingMs > 0 && (
              <AlarmCycleCountdownBar
                remainingMs={persistentFeedback.alarmRemainingMs}
                totalMs={persistentFeedback.alarmTotalMs}
              />
            )}
          </div>

          {/* Centered Block-Start Mode Intro Card (Strictly Blinded & Neutral) */}
          {trialSubState === 'BLOCK_COUNTDOWN' && (
            <div className="pointer-events-none fixed inset-x-0 top-[30%] z-[15] flex justify-center px-4">
              <div className="w-full max-w-md space-y-2.5 rounded-[12px] border border-border-strong bg-card/95 px-5 py-4 text-center backdrop-blur-md">
                <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
                  {isPracticeRun
                    ? `PART ${activePlan.part} · SHORT WARM-UP · 짧은 연습 (UNLOGGED)`
                    : `PART ${activePlan.part} · BLOCK ${activePlan.conditionOrder}/${activePlan.part === 1 ? part1Order.length : part2Order.length} · ${getBlindedConditionLabel(activePlan.part, activePlan.conditionOrder)} · ${getBlindedConditionLabelKo(activePlan.part, activePlan.conditionOrder)}`}
                </div>

                {activePlan.part === 1 ? (
                  <>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-tint px-3 py-1 font-mono text-xs font-semibold text-brand">
                      <Volume2 size={13} />
                      {isPracticeRun
                        ? 'WARM-UP · KEYS W / A / S / D'
                        : '4-ZONE AUDIO LOCALIZATION · KEYS W / A / S / D'}
                    </div>
                    <p className="text-xs leading-relaxed text-foreground">
                      Listen carefully to the alert direction and press{' '}
                      <strong className="font-mono">W</strong> (Front),{' '}
                      <strong className="font-mono">A</strong> (Left),{' '}
                      <strong className="font-mono">S</strong> (Rear), or{' '}
                      <strong className="font-mono">D</strong> (Right).
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                      경보음의 방향을 듣고 <strong className="font-mono text-foreground">W</strong>(전방)·
                      <strong className="font-mono text-foreground">A</strong>(좌)·
                      <strong className="font-mono text-foreground">S</strong>(후방)·
                      <strong className="font-mono text-foreground">D</strong>(우) 키를 누르세요.
                    </p>
                  </>
                ) : (
                  <>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-tint px-3 py-1 font-mono text-xs font-semibold text-brand">
                      <Eye size={13} />
                      {isPracticeRun
                        ? 'MIRROR GAZE WARM-UP · 시선 확인 연습'
                        : 'CLOSED-LOOP MIRROR EVALUATION · 미러 시선 평가'}
                    </div>
                    <p className="text-xs leading-relaxed text-foreground">
                      {isWebcamRunning && !useSimFallback
                        ? 'Keep looking forward on the highway. When an alert sounds, glance directly at the Left, Rear, or Right mirror.'
                        : 'Press A (Left), S (Rear), or D (Right) — or click the matching mirror when an alert sounds.'}
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                      {isWebcamRunning && !useSimFallback
                        ? '평소에는 정면을 주시하다가 경보음이 울리면 좌·후·우 해당 미러를 눈으로 확인하세요.'
                        : '경보음이 울리면 A(좌)·S(후)·D(우) 키 또는 해당 미러를 클릭해 확인하세요.'}
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Compact Highway Webcam PIP (positioned upper-right clear of mirrors) */}
          {isWebcamRunning && trackingMode === 'WEBCAM' && (
            <div
              className={`pointer-events-none fixed top-14 right-4 z-[20] w-[164px] overflow-hidden rounded-[10px] border bg-background ${
                faceDetectedNow ? 'border-success/60' : 'border-warning/60'
              }`}
            >
              <div className="relative aspect-[4/3] w-full">
                <video
                  ref={pipVideoRef}
                  autoPlay
                  playsInline
                  muted
                  className="absolute inset-0 h-full w-full -scale-x-100 object-cover"
                />
                <canvas ref={pipCanvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
                {visionDiag && (
                  <div
                    className={`absolute top-1 left-1 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[9px] tabular-nums ${
                      fpsOk ? 'text-success' : 'text-warning'
                    }`}
                  >
                    {visionDiag.fps} FPS ·{' '}
                    {activePlan.part === 2 ? currentGaze : 'GAZE OFF'}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Direction / Mirror Controls (Part 1: W/A/S/D; Part 2 Simulation or Gaze Fallback: A/S/D) */}
          {(isPart1ActiveBlock || useSimFallback || showGazeFallbackPrompt || !isWebcamRunning) && (
            <div className="pointer-events-auto mx-auto flex flex-wrap items-center justify-center gap-2 rounded-[10px] border border-border-strong bg-card/92 px-3 py-2 backdrop-blur-md">
              <span className="font-mono text-[11px] text-muted-foreground">
                {isPart1ActiveBlock
                  ? 'Select Direction (W/A/S/D) · 방향 선택:'
                  : showGazeFallbackPrompt
                    ? 'Fallback (A/S/D) · 대체 입력:'
                    : 'Mirror Check (A/S/D) · 미러 확인:'}
              </span>
              {(isPart1ActiveBlock
                ? ([
                    { zone: 'FRONT_WINDSHIELD' as ProxyTarget, label: '[W] Front · 전방' },
                    { zone: 'LEFT_MIRROR' as ProxyTarget, label: '[A] Left · 좌' },
                    { zone: 'REAR_MIRROR' as ProxyTarget, label: '[S] Rear · 후방' },
                    { zone: 'RIGHT_MIRROR' as ProxyTarget, label: '[D] Right · 우' }
                  ] as const)
                : ([
                    { zone: 'LEFT_MIRROR' as ProxyTarget, label: '[A] Left · 좌' },
                    { zone: 'REAR_MIRROR' as ProxyTarget, label: '[S] Rear · 후방' },
                    { zone: 'RIGHT_MIRROR' as ProxyTarget, label: '[D] Right · 우' }
                  ] as const)
              ).map((item) => {
                const isAccepted =
                  item.zone !== 'FRONT_WINDSHIELD' &&
                  persistentFeedback?.acceptedZone === item.zone;
                const isFlashing = pressHighlightZone === item.zone;
                return (
                  <Button
                    key={item.zone}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={
                      trialSubState !== 'AWAITING_RESPONSE' ||
                      Boolean(persistentFeedback?.acceptedZone)
                    }
                    onClick={() => {
                      if (item.zone !== 'FRONT_WINDSHIELD') {
                        onSimulateGaze(item.zone, true);
                      }
                      processMirrorResponse(item.zone, true);
                    }}
                    className={`h-8 font-mono text-xs transition-colors ${
                      isAccepted
                        ? 'border-foreground/65 bg-secondary text-foreground opacity-100!'
                        : isFlashing
                          ? 'border-brand/60 bg-brand-tint text-foreground'
                          : ''
                    }`}
                  >
                    {isAccepted && <Check size={12} strokeWidth={2.2} />}
                    {item.label}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* CENTER-SCREEN CROSSHAIR CALIBRATION OVERLAY */}
      {isCalibratingCrosshair && (
        <div className="pointer-events-auto fixed inset-0 z-[10900] flex items-center justify-center bg-background/95 backdrop-blur-md">
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="flex size-16 items-center justify-center rounded-full border border-brand-border bg-brand-tint text-brand">
              <Crosshair size={28} strokeWidth={1.75} />
            </div>
            <div className="space-y-1">
              <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-brand">
                NEUTRAL GAZE CALIBRATION · 정면 시선 보정
              </div>
              <p className="text-sm font-medium text-foreground">
                Look straight at the crosshair...
              </p>
              <p className="text-xs text-muted-foreground">
                화면 중앙의 십자선(+)을 정면으로 바라봐 주세요...
              </p>
            </div>
          </div>
        </div>
      )}

      {/* STUDY COMPLETE & EXPORT VIEW */}
      {phase === 'STUDY_COMPLETE' && sessionBundle && (
        <StudyCompleteView
          sessionBundle={sessionBundle}
          part1Order={part1Order}
          part2Order={part2Order}
          isSyncing={isSyncing}
          syncError={syncError}
          onRetrySync={handleRetrySync}
          onStartNextParticipant={handleStartNextParticipant}
          onReturnToCockpit={onClose}
        />
      )}

      {/* PROGRESSIVE MULTI-BUBBLE 0-10 SURVEY MODAL */}
      <ProgressiveSurveyModal
        isOpen={surveyModalOpen}
        part={activePart}
        completedConditions={surveyCompletedConds}
        initialScoresByCondition={initialScoresMap}
        currentScoresByCondition={currentScoresMap}
        blindedLabels={blindedLabelsMap}
        blindedLabelsKo={blindedLabelsKoMap}
        stepContextLabel={`Part ${activePart} · ${activePart === 1 ? 'Audio Profile' : 'Alert System'} ${surveyCompletedConds.length} of ${activePart === 1 ? part1Order.length : part2Order.length}`}
        isSubmitting={false}
        onSubmit={handleSurveySubmit}
      />

      {/* BLINDED END-OF-STUDY WRAP-UP MODAL (Forced-Choice + UMUX-Lite + Tracker Check) */}
      <StudyWrapUpModal
        isOpen={wrapUpModalOpen}
        part1Order={part1Order}
        part2Order={part2Order}
        isWebcamActive={isWebcamRunning && !useSimFallback}
        isSubmitting={isSyncing}
        onSubmit={handleWrapUpSubmit}
      />

      {/* PAUSE / EXIT CONFIRMATION DIALOG */}
      <Dialog open={isExitConfirmOpen} onOpenChange={setIsExitConfirmOpen}>
        <DialogContent className="z-[10800] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Study Block Paused · 실험 일시 정지</DialogTitle>
            <DialogDescription>
              Completed blocks and surveys remain saved locally. Choose whether to restart this block or exit back to the cockpit. (완료된 블록과 설문은 저장되어 있습니다. 현재 블록을 다시 시작하거나 종료할 수 있습니다.)
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              variant="outline"
              onClick={handleSaveCompletedAndExit}
            >
              Save &amp; Exit · 저장 후 종료
            </Button>
            <Button
              type="button"
              variant="default"
              onClick={handleRestartCurrentBlock}
            >
              Restart Block · 블록 재시작
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
