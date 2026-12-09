import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  Part1Condition,
  Part2Condition,
  STUDY_PARAMETERS,
  SURVEY_QUESTIONS,
  StudyConditionType,
  getBlindedConditionLabel,
  getBlindedConditionLabelKo
} from '../../config/studyConfig';
import { SpatialAudioEngine } from '../../audio/SpatialAudioEngine';
import { GameWindowHandle } from '../../game';
import { inBrowserVision } from '../../services/InBrowserVisionService';
import {
  ScheduledBlockPlan,
  generateBlockSchedule,
  getUnifiedConditionOrder
} from '../../services/DeterministicStudyDirector';
import {
  StudyHardwareInfo,
  StudySessionBundle,
  StudySurveyRecord,
  StudyTrialRecord,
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
import { Check, Crosshair, Eye, EyeOff, LogOut, Play } from 'lucide-react';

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
  | 'TRIAL_RUNNING'
  | 'STUDY_COMPLETE';

type TrialSubState =
  | 'BLOCK_COUNTDOWN'
  | 'INTER_TRIAL'
  | 'WAITING_FOR_CENTER'
  | 'AWAITING_RESPONSE'
  | 'TRIAL_FEEDBACK';

function getMirrorKeyGaze(key: string): GazeZone | null {
  if (key === '1' || key === 'a' || key === 'A' || key === 'ArrowLeft') return 'LEFT_MIRROR';
  if (key === '3' || key === 'd' || key === 'D' || key === 'ArrowRight') return 'RIGHT_MIRROR';
  if (key === '4' || key === 's' || key === 'S' || key === 'ArrowDown') return 'REAR_MIRROR';
  if (key === '2' || key === '0') return 'CENTER';
  return null;
}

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

  // Unified 3-Block Schedule & Block State
  const [conditionOrder, setConditionOrder] = useState<Part2Condition[]>(() =>
    getUnifiedConditionOrder(participantId)
  );
  const [legacyPart1Order, setLegacyPart1Order] = useState<Part1Condition[]>([]);
  const [blockIdx, setBlockIdx] = useState(0);

  const [activePlan, setActivePlan] = useState<ScheduledBlockPlan | null>(null);
  const [currentTrialIdx, setCurrentTrialIdx] = useState(0);
  const [trialSubState, setTrialSubState] = useState<TrialSubState>('INTER_TRIAL');
  const [showGazeFallbackPrompt, setShowGazeFallbackPrompt] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string>('Stand by... · 대기 중...');
  const [lastTrialRtMs, setLastTrialRtMs] = useState<number | null>(null);
  const [isExitConfirmOpen, setIsExitConfirmOpen] = useState(false);
  const [persistentFeedback, setPersistentFeedback] = useState<PersistentFeedbackState | null>(null);
  const [pressHighlightZone, setPressHighlightZone] = useState<GazeZone | null>(null);
  const pressHighlightTimerRef = useRef<number | null>(null);
  const lastProcessedExplicitRef = useRef<{ zone: GazeZone; at: number } | null>(null);
  const lastHandledMirrorSeqRef = useRef<number>(0);

  // Progressive Survey State (kept 100% compatible with existing questionnaire schema)
  const [surveyModalOpen, setSurveyModalOpen] = useState(false);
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
  const currentTrialIdxRef = useRef<number>(0);
  const trialSubStateRef = useRef<TrialSubState>('INTER_TRIAL');
  const sessionBundleRef = useRef<StudySessionBundle | null>(null);
  const phaseRef = useRef<OrchestratorPhase>(phase);
  const conditionOrderRef = useRef<Part2Condition[]>(conditionOrder);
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
  useEffect(() => { currentTrialIdxRef.current = currentTrialIdx; }, [currentTrialIdx]);
  useEffect(() => { trialSubStateRef.current = trialSubState; }, [trialSubState]);
  useEffect(() => { sessionBundleRef.current = sessionBundle; }, [sessionBundle]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { conditionOrderRef.current = conditionOrder; }, [conditionOrder]);
  useEffect(() => { blockIdxRef.current = blockIdx; }, [blockIdx]);
  useEffect(() => { isWebcamRunningRef.current = isWebcamRunning; }, [isWebcamRunning]);
  useEffect(() => { useSimFallbackRef.current = trackingMode === 'SIMULATION'; }, [trackingMode]);

  const normalizedPid = useMemo(() => normalizeParticipantId(participantId), [participantId]);
  const stereoConfirmed = (leftEarTested && rightEarTested) || stereoOverride;
  const useSimFallback = trackingMode === 'SIMULATION';
  const isRunningOnHighway = phase === 'TRIAL_RUNNING';
  const isPersistentActiveBlock = Boolean(
    activePlan && activePlan.condition !== 'GAZE_CONTINGENT_3D'
  );
  const isHighwayCanvasInteractive = isRunningOnHighway && !surveyModalOpen && !isExitConfirmOpen;

  // Keep Latin Square order synced with participantId in Step 0; invalidate prior participant calibration
  useEffect(() => {
    const idForOrder = isValidParticipantId(normalizedPid) ? normalizedPid : participantId;
    setConditionOrder(getUnifiedConditionOrder(idForOrder));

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
    if (!isOpen || !isRunningOnHighway || !activePlan || surveyModalOpen) {
      onStudyTrialProgressChange?.(null);
      onStudyControlsAtBottomChange?.(false);
      return;
    }
    onStudyTrialProgressChange?.({
      current: currentTrialIdx + 1,
      total: activePlan.trials.length,
      conditionLabel: getBlindedConditionLabel(2, activePlan.conditionOrder),
      conditionLabelKo: getBlindedConditionLabelKo(2, activePlan.conditionOrder),
      gazeMuteEnabled: activePlan.condition === 'GAZE_CONTINGENT_3D'
    });
    onStudyControlsAtBottomChange?.(
      isPersistentActiveBlock || useSimFallback || showGazeFallbackPrompt || !isWebcamRunning
    );
  }, [
    isOpen,
    isRunningOnHighway,
    activePlan,
    surveyModalOpen,
    currentTrialIdx,
    isPersistentActiveBlock,
    useSimFallback,
    showGazeFallbackPrompt,
    isWebcamRunning,
    onStudyTrialProgressChange,
    onStudyControlsAtBottomChange
  ]);

  // Sync mirror click lock with App -> GameWindow (disable accidental clicks during webcam gaze-lock trials until fallback)
  useEffect(() => {
    const shouldDisable =
      isOpen &&
      phase === 'TRIAL_RUNNING' &&
      !isPersistentActiveBlock &&
      isWebcamRunning &&
      trackingMode === 'WEBCAM' &&
      !showGazeFallbackPrompt;
    onDisableMirrorClicksChange?.(shouldDisable);
  }, [
    isOpen,
    phase,
    isPersistentActiveBlock,
    isWebcamRunning,
    trackingMode,
    showGazeFallbackPrompt,
    onDisableMirrorClicksChange
  ]);

  // Ambient engine audio ONLY during active highway driving trials
  useEffect(() => {
    if (!isOpen) return;
    const activeDriving = isRunningOnHighway && !surveyModalOpen && !isExitConfirmOpen;
    audioEngine.setAmbientEnabled(activeDriving);
  }, [isOpen, isRunningOnHighway, surveyModalOpen, isExitConfirmOpen, audioEngine]);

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
      setWebcamError('Webcam access denied or unavailable. Switch to Key / Click mode above to continue.');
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

      const completed = conditionOrderRef.current.slice(0, plan.conditionOrder);
      setSurveyCompletedConds(completed);
      setSurveyModalOpen(true);
    },
    [audioEngine, clearAllTimers, gameWindowRef]
  );

  // --- UNIFIED CLOSED-LOOP TRIAL EXECUTION ---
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

      gameWindowRef.current?.spawnStudyHazardCar(trial.targetZone, trial.trialIndex);
      audioEngine.triggerStudyTrialAlert(trial.targetZone, 7.5).then((onsetPerf) => {
        if (onsetPerf > 0 && trialTokenRef.current === myToken && !trialResolvedRef.current) {
          trialOnsetPerfRef.current = onsetPerf;
          lastSamplePerfRef.current = onsetPerf;
        }
      });

      const isGazeLockBlock = plan.condition === 'GAZE_CONTINGENT_3D';
      const webcamActive = isWebcamRunningRef.current && !useSimFallbackRef.current;
      if (isGazeLockBlock && webcamActive) {
        inBrowserVision.resetStabilizer('CENTER');
      }

      setStatusBanner(
        isGazeLockBlock
          ? webcamActive
            ? 'Alert active — look at mirror to lock & silence · 경보 발생 — 미러를 바라보아 해제'
            : 'Alert active — select matching mirror to silence · 경보 발생 — 해당 미러를 선택해 해제'
          : 'Alert active — press 1/4/3 or click mirror (3s fixed) · 경보 발생 — 1/4/3 키 또는 미러 클릭 (3초 고정)'
      );

      // Fallback unlock only for gaze-lock blocks (Mono/Stereo already have keys & clicks open from 0 ms)
      if (isGazeLockBlock) {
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

      // Symmetric max response timeout across all 3 conditions (eliminates censoring bias)
      scheduleTimeout(() => {
        if (
          trialTokenRef.current === myToken &&
          !trialResolvedRef.current &&
          confirmedRtRef.current === null
        ) {
          finalizeTrialRef.current(
            plan,
            idx,
            null,
            STUDY_PARAMETERS.part2ResponseTimeoutMs,
            'TIMEOUT'
          );
        }
      }, STUDY_PARAMETERS.part2ResponseTimeoutMs);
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
      const isPersistent = plan.condition !== 'GAZE_CONTINGENT_3D';
      const wastedAlarmMs =
        isPersistent && confirmedRtMs !== null
          ? Math.max(0, alarmDurationMs - confirmedRtMs)
          : 0;

      const evalZone =
        trialFirstWrongZoneRef.current ?? (respondedZone !== 'TIMEOUT' ? respondedZone : null);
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

      const record: StudyTrialRecord = {
        participant_id: plan.participantId,
        session_seed: plan.sessionSeed,
        part: 2,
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
        is_front_back_reversal: false,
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

      setTrialSubState('TRIAL_FEEDBACK');
      trialSubStateRef.current = 'TRIAL_FEEDBACK';
      setShowGazeFallbackPrompt(false);
      setPersistentFeedback(null);
      if (respondedZone === 'TIMEOUT') {
        setStatusBanner('Response window elapsed — advancing · 응답 시간 초과 — 다음 시행으로');
      }
      onSimulateGaze('CENTER', true, 0);

      scheduleTimeout(() => {
        runTrialRef.current(plan, idx + 1);
      }, 360);
    },
    [audioEngine, clearAllTimers, gameWindowRef, onSimulateGaze, scheduleTimeout]
  );

  finalizeTrialRef.current = finalizeTrial;

  const runTrial = useCallback(
    (plan: ScheduledBlockPlan, idx: number) => {
      if (idx >= plan.trials.length) {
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
          plan.condition === 'GAZE_CONTINGENT_3D' &&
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

  const startBlock = (
    targetBlockIdx: number,
    withCountdown = true,
    overrideOrder?: Part2Condition[],
    overridePid?: string
  ) => {
    const ord = overrideOrder || conditionOrderRef.current;
    const cond = ord[targetBlockIdx];
    const pid = overridePid || sessionBundleRef.current?.participant_id || normalizedPid;
    const plan = generateBlockSchedule(pid, 2, cond, targetBlockIdx + 1);
    clearAllTimers();
    trialTokenRef.current += 1;
    setActivePlan(plan);
    activePlanRef.current = plan;
    setCurrentTrialIdx(0);
    currentTrialIdxRef.current = 0;
    setLastTrialRtMs(null);
    setPersistentFeedback(null);

    audioEngine.setStudyAudioMode(cond);
    onStudyVisualModeChange(
      cond === 'GAZE_CONTINGENT_3D' ? 'PART2_MIRROR_HAZARD' : 'PART2_PERSISTENT_SILENT_GAZE'
    );
    gameWindowRef.current?.setStudyAutopilotMode(true, true);
    gameWindowRef.current?.clearStudyHazards(false);
    onSimulateGaze('CENTER', true, 0);

    setPhase('TRIAL_RUNNING');
    phaseRef.current = 'TRIAL_RUNNING';

    if (withCountdown) {
      const label = getBlindedConditionLabel(2, targetBlockIdx + 1);
      const labelKo = getBlindedConditionLabelKo(2, targetBlockIdx + 1);
      setTrialSubState('BLOCK_COUNTDOWN');
      trialSubStateRef.current = 'BLOCK_COUNTDOWN';
      setStatusBanner(
        `${label} · ${labelKo} (${targetBlockIdx + 1}/${ord.length}) · Eyes forward — starting...`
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

  // --- INITIALIZE UNIFIED 3-BLOCK SESSION ---
  const handleBeginEmpiricalStudy = async () => {
    const cleanPid = normalizeParticipantId(participantId);
    setParticipantId(cleanPid);
    if (!isValidParticipantId(cleanPid)) return;

    await audioEngine.ensureReadyWithoutAmbient();
    onAudioActiveChange(true);
    audioEngine.stopStudyTrialAlert();
    onSimulateGaze('CENTER', true, 0);

    const unifiedOrder = getUnifiedConditionOrder(cleanPid);
    setConditionOrder(unifiedOrder);
    conditionOrderRef.current = unifiedOrder;
    setLegacyPart1Order([]);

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
      study_version: 'v2_unified',
      session_id: generateSessionId(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      hardware_info: hardwareInfo,
      part1_condition_order: [],
      part2_condition_order: unifiedOrder,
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
    setBlockIdx(0);
    blockIdxRef.current = 0;
    setInitialScoresMap({});
    setCurrentScoresMap({});
    setSyncError(null);

    startBlock(0, true, unifiedOrder, cleanPid);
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

    const ord = bundle.part2_condition_order?.length
      ? bundle.part2_condition_order
      : getUnifiedConditionOrder(bundle.participant_id);

    setParticipantId(bundle.participant_id);
    setConditionOrder(ord);
    conditionOrderRef.current = ord;
    setLegacyPart1Order(bundle.part1_condition_order || []);

    const initMap: Record<string, Record<string, number>> = {};
    const currMap: Record<string, Record<string, number>> = {};
    (bundle.surveys || [])
      .filter((s) => s.part === 2)
      .forEach((s) => {
        if (!initMap[s.condition]) initMap[s.condition] = {};
        if (!currMap[s.condition]) currMap[s.condition] = {};
        initMap[s.condition][s.question_id] = s.initial_score;
        currMap[s.condition][s.question_id] = s.final_score;
      });
    setInitialScoresMap(initMap);
    setCurrentScoresMap(currMap);
    setSessionBundle(bundle);
    sessionBundleRef.current = bundle;

    const nextIdx = ord.findIndex((c) => !doneBlocks.has(`PART2#${c}`));
    if (nextIdx !== -1) {
      setBlockIdx(nextIdx);
      blockIdxRef.current = nextIdx;
      onStudyVisualModeChange('PART2_MIRROR_HAZARD');
      gameWindowRef.current?.setStudyAutopilotMode(true, true);
      setPhase('BLOCK_READY');
      return;
    }

    setPhase('STUDY_COMPLETE');
  };

  const triggerPressHighlight = useCallback((zone: GazeZone) => {
    setPressHighlightZone(zone);
    if (pressHighlightTimerRef.current !== null) {
      clearTimeout(pressHighlightTimerRef.current);
    }
    pressHighlightTimerRef.current = window.setTimeout(() => {
      setPressHighlightZone(null);
      pressHighlightTimerRef.current = null;
    }, 180);
  }, []);

  // Unified mirror-response handler for both webcam gaze transitions and explicit key/click inputs
  const processMirrorResponse = useCallback(
    (zone: GazeZone, fromExplicitInput: boolean) => {
      if (
        phaseRef.current !== 'TRIAL_RUNNING' ||
        trialSubStateRef.current !== 'AWAITING_RESPONSE' ||
        surveyModalOpen ||
        isExitConfirmOpen
      ) {
        return;
      }
      if (zone !== 'LEFT_MIRROR' && zone !== 'RIGHT_MIRROR' && zone !== 'REAR_MIRROR') {
        return;
      }

      const now = performance.now();
      if (fromExplicitInput) {
        lastProcessedExplicitRef.current = { zone, at: now };
      } else if (
        lastProcessedExplicitRef.current &&
        lastProcessedExplicitRef.current.zone === zone &&
        now - lastProcessedExplicitRef.current.at < 150
      ) {
        return;
      }

      const plan = activePlanRef.current;
      if (!plan || trialResolvedRef.current) return;
      const trial = plan.trials[currentTrialIdxRef.current];
      if (!trial) return;

      const isPersistent = plan.condition !== 'GAZE_CONTINGENT_3D';
      const rawElapsedMs = now - trialOnsetPerfRef.current;
      if (!fromExplicitInput && (isPersistent || rawElapsedMs < 180)) {
        return;
      }

      const elapsedMs = Math.max(50, Math.round(rawElapsedMs));
      if (trialFirstRespMsRef.current === null) {
        trialFirstRespMsRef.current = elapsedMs;
      }

      if (isPersistent) {
        // Mono & Stereo persistent blocks: lock immediately on 1st explicit press (right OR wrong),
        // play non-tonal tactile tick, keep 3.0s fixed alarm cycle, and record real chosen mirror.
        if (confirmedRtRef.current !== null) return;
        confirmedRtRef.current = elapsedMs;
        setLastTrialRtMs(elapsedMs);
        if (zone !== trial.targetZone) {
          trialFirstWrongZoneRef.current = zone;
          trialWrongAttemptsRef.current = 1;
        }
        triggerPressHighlight(zone);
        setShowGazeFallbackPrompt(false);
        clearAllTimers();
        audioEngine.playInputAckTick();

        const persistentFloor = STUDY_PARAMETERS.traditionalAlarmMaxDurationMs;
        if (elapsedMs < persistentFloor) {
          const remaining = persistentFloor - elapsedMs;
          setPersistentFeedback({
            lastInputZone: zone,
            lastInputAt: now,
            acceptedZone: zone,
            acceptedRtMs: elapsedMs,
            alarmEndPerfMs: now + remaining,
            alarmRemainingMs: remaining,
            alarmTotalMs: persistentFloor
          });
          setStatusBanner(
            `Locked (${elapsedMs} ms) · Alert cycle completing (3s fixed) / 응답 잠금됨 · 3초 경보 종료 대기`
          );
          scheduleTimeout(() => {
            finalizeTrialRef.current(
              plan,
              currentTrialIdxRef.current,
              elapsedMs,
              persistentFloor,
              zone
            );
          }, remaining);
        } else {
          setPersistentFeedback({
            lastInputZone: zone,
            lastInputAt: now,
            acceptedZone: zone,
            acceptedRtMs: elapsedMs,
            alarmEndPerfMs: now + 260,
            alarmRemainingMs: 260,
            alarmTotalMs: persistentFloor
          });
          setStatusBanner(`Locked (${elapsedMs} ms) · Advancing / 응답 잠금됨 · 다음 시행으로`);
          scheduleTimeout(() => {
            finalizeTrialRef.current(
              plan,
              currentTrialIdxRef.current,
              elapsedMs,
              elapsedMs,
              zone
            );
          }, 260);
        }
        return;
      }

      if (zone === trial.targetZone) {
        if (confirmedRtRef.current === null) {
          confirmedRtRef.current = elapsedMs;
          setShowGazeFallbackPrompt(false);
          clearAllTimers();
          setLastTrialRtMs(elapsedMs);
          gameWindowRef.current?.clearStudyHazards(true);
          setTrialSubState('TRIAL_FEEDBACK');
          trialSubStateRef.current = 'TRIAL_FEEDBACK';
          setStatusBanner(
            `Gaze verified (${elapsedMs} ms) · Alert silenced / 시선 확인됨 · 경보 종료`
          );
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
      } else if (confirmedRtRef.current === null) {
        if (trialFirstWrongZoneRef.current === null) {
          trialFirstWrongZoneRef.current = zone;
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
      triggerPressHighlight
    ]
  );

  // Monitor webcam mirror gaze transitions ONLY during GAZE_CONTINGENT_3D trials
  useEffect(() => {
    if (
      phase !== 'TRIAL_RUNNING' ||
      trialSubState !== 'AWAITING_RESPONSE' ||
      surveyModalOpen ||
      isExitConfirmOpen ||
      activePlanRef.current?.condition !== 'GAZE_CONTINGENT_3D'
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
      if ((e.key === 'r' || e.key === 'R') && isWebcamRunning && trackingMode === 'WEBCAM') {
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

  // Allow keyboard 1/3/4 (or A/D/S) immediately on Mono/Stereo blocks, or in simulation / fallback timeout
  useEffect(() => {
    if (
      phase !== 'TRIAL_RUNNING' ||
      trialSubState !== 'AWAITING_RESPONSE' ||
      surveyModalOpen ||
      isExitConfirmOpen
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      const plan = activePlanRef.current;
      const isPersistentBlock = Boolean(plan && plan.condition !== 'GAZE_CONTINGENT_3D');
      if (!isPersistentBlock && !useSimFallback && !showGazeFallbackPrompt && isWebcamRunning) return;
      if (confirmedRtRef.current !== null) return;
      const gaze = getMirrorKeyGaze(e.key);
      if (gaze) {
        e.preventDefault();
        onSimulateGaze(gaze, true);
        processMirrorResponse(gaze, true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    phase,
    trialSubState,
    surveyModalOpen,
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
    const applicableQs = SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(2));
    const latestCond = surveyCompletedConds[surveyCompletedConds.length - 1];

    const nextInitial = { ...initialScoresMap };
    if (latestCond && !nextInitial[latestCond]) {
      nextInitial[latestCond] = { ...(updatedScoresByCond[latestCond] || {}) };
    }
    const nextCurrent = { ...currentScoresMap, ...updatedScoresByCond };

    setInitialScoresMap(nextInitial);
    setCurrentScoresMap(nextCurrent);

    const nowIso = new Date().toISOString();
    const orderList = conditionOrderRef.current;
    const updatedSurveys: StudySurveyRecord[] = [];
    surveyCompletedConds.forEach((cond) => {
      const condOrder = orderList.indexOf(cond as Part2Condition) + 1;
      applicableQs.forEach((q) => {
        const initScore = nextInitial[cond]?.[q.id] ?? 5.0;
        const finalScore = nextCurrent[cond]?.[q.id] ?? 5.0;
        updatedSurveys.push({
          participant_id: sessionBundleRef.current?.participant_id || normalizedPid,
          part: 2,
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

    const isLastBlock = blockIdxRef.current >= orderList.length - 1;

    const prevBundle = sessionBundleRef.current;
    if (prevBundle && latestCond) {
      const otherSurveys = prevBundle.surveys.filter((s) => s.part !== 2);
      const blockTag = `PART2#${latestCond}`;
      const completedBlocks = prevBundle.completed_blocks.includes(blockTag)
        ? prevBundle.completed_blocks
        : [...prevBundle.completed_blocks, blockTag];
      const nextNotes = { ...(prevBundle.notes || {}) };
      if (blockComment && blockComment.trim()) {
        nextNotes[blockTag] = blockComment.trim();
      }

      const nextBundle: StudySessionBundle = {
        ...prevBundle,
        part2_completed: prevBundle.part2_completed || isLastBlock,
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
      syncBlockToCloud(nextBundle, 2, latestCond, studyPasscode).then((res) => {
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

    if (blockIdxRef.current + 1 < orderList.length) {
      const nextIdx = blockIdxRef.current + 1;
      setBlockIdx(nextIdx);
      blockIdxRef.current = nextIdx;
      startBlock(nextIdx, true);
    } else {
      audioEngine.setStudyAudioMode(null);
      audioEngine.setAmbientEnabled(false);
      onStudyVisualModeChange('OFF');
      gameWindowRef.current?.setStudyAutopilotMode(false, false);
      setPhase('STUDY_COMPLETE');
    }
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
        trials: prev.trials.filter((t) => !(t.part === 2 && t.condition === plan.condition))
      };
      saveSessionLocally(cleaned);
      sessionBundleRef.current = cleaned;
      return cleaned;
    });
    startBlock(blockIdxRef.current, true);
  };

  const handleSaveCompletedAndExit = () => {
    setIsExitConfirmOpen(false);
    const plan = activePlanRef.current;
    if (plan) {
      setSessionBundle((prev) => {
        if (!prev) return prev;
        const cleaned: StudySessionBundle = {
          ...prev,
          trials: prev.trials.filter((t) => !(t.part === 2 && t.condition === plan.condition))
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
    setSessionBundle(null);
    sessionBundleRef.current = null;
    setActivePlan(null);
    activePlanRef.current = null;
    setLegacyPart1Order([]);
    setBlockIdx(0);
    blockIdxRef.current = 0;
    setInitialScoresMap({});
    setCurrentScoresMap({});
    setLastTrialRtMs(null);
    setSyncError(null);
    setTestLeftSeen(false);
    setTestRearSeen(false);
    setTestRightSeen(false);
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
   * Researcher E2E Verification Runner (P_00 only — unified 3-block v2_unified session)
   */
  const handleRunAutomatedP00Test = async () => {
    const pid = 'P_00';
    const ord = getUnifiedConditionOrder(pid);
    const nowIso = new Date().toISOString();

    const trials: StudyTrialRecord[] = [];
    const surveys: StudySurveyRecord[] = [];
    const completedBlocks: string[] = [];

    ord.forEach((cond, cIdx) => {
      const plan = generateBlockSchedule(pid, 2, cond, cIdx + 1);
      completedBlocks.push(`PART2#${cond}`);
      plan.trials.forEach((t, tIdx) => {
        const isMono = cond === 'TRADITIONAL_PERSISTENT';
        const isStereo = cond === 'STEREO_PERSISTENT';
        const isGaze = cond === 'GAZE_CONTINGENT_3D';
        const rt = isGaze
          ? 640 + tIdx * 28
          : isStereo
            ? 880 + tIdx * 35
            : isMono
              ? 1320 + tIdx * 45
              : 740 + tIdx * 30;
        const wrongAttempts = isMono && tIdx % 2 === 0 ? 1 : isStereo && t.targetZone === 'REAR_MIRROR' && tIdx % 2 === 1 ? 1 : 0;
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
          first_response_ms: wrongAttempts > 0 ? rt - 520 : rt - 180,
          confirmed_rt_ms: rt,
          response_zone: t.targetZone,
          is_correct: true,
          is_front_back_reversal: false,
          is_left_right_reversal: wrongAttempts > 0 && t.targetZone !== 'REAR_MIRROR',
          wrong_attempts_count: wrongAttempts,
          alarm_duration_ms: alarmDur,
          wasted_alarm_ms: wasted,
          beep_pulse_count: isGaze ? 2 : 9,
          eyes_off_road_ms: isMono ? 920 : isStereo ? 620 : 410,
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
            : cond === 'STEREO_PERSISTENT' || cond === 'SPATIAL_3D_PERSISTENT'
              ? q.id === 'directional_clarity'
                ? 6.5
                : q.lowerIsBetter
                  ? 6.0
                  : 5.5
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
      study_version: 'v2_unified',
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
      part1_condition_order: [],
      part2_condition_order: ord,
      part1_completed: false,
      part2_completed: true,
      completed_blocks: completedBlocks,
      synced_blocks: [],
      trials,
      surveys,
      sync_status: 'PENDING'
    };

    setConditionOrder(ord);
    setLegacyPart1Order([]);
    setSessionBundle(bundle);
    sessionBundleRef.current = bundle;
    saveSessionLocally(bundle);
    setIsSyncing(true);
    setPhase('STUDY_COMPLETE');
    const res = await syncBlockToCloud(bundle, 2, ord[ord.length - 1], studyPasscode);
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
  const blindedLabelsMap = useMemo(() => {
    const map: Record<string, string> = {};
    conditionOrder.forEach((cond, i) => {
      map[cond] = getBlindedConditionLabel(2, i + 1);
    });
    return map;
  }, [conditionOrder]);

  const blindedLabelsKoMap = useMemo(() => {
    const map: Record<string, string> = {};
    conditionOrder.forEach((cond, i) => {
      map[cond] = getBlindedConditionLabelKo(2, i + 1);
    });
    return map;
  }, [conditionOrder]);

  if (!isOpen) return null;

  const pidValid = isValidParticipantId(normalizedPid);
  const webcamSetupOk = trackingMode === 'SIMULATION' || (isWebcamRunning && isCalibrated);
  const canBeginStudy = pidValid && stereoConfirmed && webcamSetupOk;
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
          existingSession={existingLocalSession}
          onResumeExistingSession={handleResumeExistingSession}
          onSuggestNextId={() => setParticipantId(suggestNextParticipantId(normalizedPid))}
          studyPasscode={studyPasscode}
          onStudyPasscodeChange={setStudyPasscode}
          conditionOrder={conditionOrder}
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
            const totalBlocks = conditionOrder.length;
            const blindedLabel = getBlindedConditionLabel(2, blockNum);
            const blindedLabelKo = getBlindedConditionLabelKo(2, blockNum);
            return (
              <>
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-brand">
                    Resume Study · 이어하기 · System {blockNum} of {totalBlocks}
                  </div>
                  <h2 className="mt-1.5 font-heading text-2xl font-semibold tracking-[-0.03em] text-foreground">
                    {blindedLabel}{' '}
                    <span className="font-normal text-muted-foreground">/ {blindedLabelKo}</span>
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    Keep your eyes ahead on the highway. When an audio alert sounds, glance at the Left, Rear, or Right mirror to verify the vehicle.
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-tertiary">
                    도로 정면을 주시하다가 경보음이 울리면 해당 방향의 좌측·후방·우측 미러를 바라보아 차량을 확인하세요.
                  </p>
                </div>

                <div className="space-y-2 rounded-[10px] border border-border bg-background/60 p-4 text-[13px] leading-relaxed text-muted-foreground">
                  <div className="font-medium text-foreground">
                    Instructions · 안내 ({STUDY_PARAMETERS.part2TrialsPerCondition} trials · 회)
                  </div>
                  <ul className="list-disc space-y-1 pl-4">
                    <li>Maintain forward focus between trials. · 시행 사이에는 정면을 주시하세요.</li>
                    <li>Glance at Left, Right, or Rear mirror on alert onset. · 경보 시 해당 미러를 확인하세요.</li>
                    {(useSimFallback || !isWebcamRunning) && (
                      <li>
                        Fallback keys · 대체 키:{' '}
                        <span className="font-mono text-foreground">1</span> Left(좌) ·{' '}
                        <span className="font-mono text-foreground">4</span> Rear(후) ·{' '}
                        <span className="font-mono text-foreground">3</span> Right(우)
                      </li>
                    )}
                  </ul>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <Button type="button" variant="outline" onClick={onClose} className="h-9 text-sm">
                    Exit Study · 나가기
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    onClick={() => startBlock(blockIdx, true)}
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

      {/* ACTIVE HIGHWAY TRIAL HUD (Hidden whenever survey modal is open) */}
      {isRunningOnHighway && activePlan && !surveyModalOpen && (
        <div className="pointer-events-none fixed inset-0 flex flex-col justify-between px-4 pt-2.5 pb-4">
          {/* Compact Top Status Bar */}
          <div className="pointer-events-auto relative mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-3 overflow-hidden rounded-lg border border-border-strong bg-card/92 px-3.5 py-1.5 backdrop-blur-md">
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
              <span className="font-semibold text-foreground">{activePlan.participantId}</span>
              <span className="opacity-30">|</span>
              <span className="text-brand">
                {getBlindedConditionLabel(2, activePlan.conditionOrder)} ·{' '}
                {getBlindedConditionLabelKo(2, activePlan.conditionOrder)} ({activePlan.conditionOrder}/{conditionOrder.length})
              </span>
              {activePlan.condition === 'GAZE_CONTINGENT_3D' ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-[10px] font-medium text-success">
                  <Eye size={11} />
                  {isWebcamRunning && !useSimFallback
                    ? 'Gaze Lock ON · 시선 해제'
                    : 'Auto-Mute ON · 즉시 해제'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-secondary px-2 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                  <EyeOff size={11} />
                  Keys 1/4/3 · 고정 3초 경보
                </span>
              )}
              <span className="opacity-30">|</span>
              <span>
                Trial · 시행 <strong className="text-foreground">{currentTrialIdx + 1}</strong>/{activePlan.trials.length}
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

          {/* Centered Block-Start Mode Intro Card (tells participant if Gaze Lock Auto-Mute is ON or OFF) */}
          {trialSubState === 'BLOCK_COUNTDOWN' && (
            <div className="pointer-events-none fixed inset-x-0 top-[30%] z-[15] flex justify-center px-4">
              <div className="w-full max-w-md space-y-2.5 rounded-[12px] border border-border-strong bg-card/95 px-5 py-4 text-center backdrop-blur-md">
                <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-muted-foreground">
                  SYSTEM {activePlan.conditionOrder}/{conditionOrder.length} ·{' '}
                  {getBlindedConditionLabel(2, activePlan.conditionOrder)} ·{' '}
                  {getBlindedConditionLabelKo(2, activePlan.conditionOrder)}
                </div>

                {activePlan.condition === 'GAZE_CONTINGENT_3D' ? (
                  <>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-success/40 bg-success/10 px-3 py-1 font-mono text-xs font-semibold text-success">
                      <Eye size={13} />
                      {isWebcamRunning && !useSimFallback
                        ? 'GAZE LOCK AUTO-MUTE ON · 시선 잠금 자동 해제'
                        : 'AUTO-MUTE ON · 즉시 경보 해제'}
                    </div>
                    <p className="text-xs leading-relaxed text-foreground">
                      {isWebcamRunning && !useSimFallback
                        ? 'Look at the matching mirror with your eyes to lock & silence the alert immediately.'
                        : 'Press 1/4/3 or click the matching mirror to silence the alert immediately.'}
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                      {isWebcamRunning && !useSimFallback
                        ? '경보가 울리면 해당 미러를 눈으로 바라보아 잠금(해제)하면 경보음이 즉시 멈춥니다.'
                        : '경보가 울리면 1/4/3 키 또는 해당 미러를 클릭해 경보음을 즉시 해제하세요.'}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-border-strong bg-secondary px-3 py-1 font-mono text-xs font-semibold text-foreground">
                      <EyeOff size={13} />
                      GAZE OFF · KEYS 1/4/3 · 고정 3초 경보
                    </div>
                    <p className="text-xs leading-relaxed text-foreground">
                      Gaze lock is OFF. Press keys 1 (Left), 4 (Rear), 3 (Right) or click a mirror to lock your answer — alert stays on for 3.0s.
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                      시선 잠금이 꺼져 있습니다. 1(좌)·4(후)·3(우) 키를 누르거나 미러를 클릭해 응답을 잠그세요 — 경보음은 3초 동안 유지됩니다.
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
                    {activePlan.condition === 'GAZE_CONTINGENT_3D' ? currentGaze : 'GAZE OFF'}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Mirror Controls (Always active on Mono/Stereo, or in Simulation / Gaze Fallback timeout) */}
          {(isPersistentActiveBlock || useSimFallback || showGazeFallbackPrompt || !isWebcamRunning) && (
            <div className="pointer-events-auto mx-auto flex flex-wrap items-center justify-center gap-2 rounded-[10px] border border-border-strong bg-card/92 px-3 py-2 backdrop-blur-md">
              <span className="font-mono text-[11px] text-muted-foreground">
                {isPersistentActiveBlock
                  ? 'Select Mirror (Keys 1/4/3 or Click) · 미러 선택:'
                  : showGazeFallbackPrompt
                    ? 'Fallback · 대체 입력:'
                    : 'Mirror Check · 미러 확인:'}
              </span>
              {(
                [
                  { zone: 'LEFT_MIRROR' as const, label: '[1] Left · 좌' },
                  { zone: 'REAR_MIRROR' as const, label: '[4] Rear · 후' },
                  { zone: 'RIGHT_MIRROR' as const, label: '[3] Right · 우' }
                ] as const
              ).map((item) => {
                const isAccepted = persistentFeedback?.acceptedZone === item.zone;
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
                      onSimulateGaze(item.zone, true);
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
          part1Order={legacyPart1Order}
          part2Order={conditionOrder}
          isSyncing={isSyncing}
          syncError={syncError}
          onRetrySync={handleRetrySync}
          onStartNextParticipant={handleStartNextParticipant}
          onReturnToCockpit={onClose}
        />
      )}

      {/* PROGRESSIVE MULTI-BUBBLE 0-10 SURVEY MODAL (Preserved 100% intact for backwards compatibility) */}
      <ProgressiveSurveyModal
        isOpen={surveyModalOpen}
        part={2}
        completedConditions={surveyCompletedConds}
        initialScoresByCondition={initialScoresMap}
        currentScoresByCondition={currentScoresMap}
        blindedLabels={blindedLabelsMap}
        blindedLabelsKo={blindedLabelsKoMap}
        stepContextLabel={`System ${surveyCompletedConds.length} of ${conditionOrder.length}`}
        isSubmitting={false}
        onSubmit={handleSurveySubmit}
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
