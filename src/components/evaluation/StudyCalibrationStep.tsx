import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  CONDITION_META,
  Part2Condition,
  STUDY_PARAMETERS
} from '../../config/studyConfig';
import {
  StudySessionBundle,
  isValidParticipantId,
  normalizeParticipantId
} from '../../services/StudyTelemetryService';
import { GazeZone, InBrowserVisionDiagnostics } from '../../types/gaze';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Crosshair,
  Keyboard,
  Play,
  RotateCcw,
  Volume2,
  X
} from 'lucide-react';

interface StudyCalibrationStepProps {
  participantId: string;
  onParticipantIdChange: (raw: string) => void;
  onNormalizeParticipantId: () => void;
  existingSession: StudySessionBundle | null;
  onResumeExistingSession: () => void;
  onSuggestNextId: () => void;
  studyPasscode: string;
  onStudyPasscodeChange: (token: string) => void;
  conditionOrder: Part2Condition[];
  audioOutputLabel: string;
  volume: number;
  onVolumeChange: (vol: number) => void;
  leftEarTested: boolean;
  rightEarTested: boolean;
  stereoVerified: boolean;
  onTestEar: (channel: 'LEFT' | 'RIGHT') => void;
  onToggleStereoOverride: (checked: boolean) => void;
  onPlaySampleCue: () => void;
  trackingMode: 'WEBCAM' | 'SIMULATION';
  onTrackingModeChange: (mode: 'WEBCAM' | 'SIMULATION') => void;
  isWebcamRunning: boolean;
  webcamLoading: boolean;
  webcamError: string | null;
  faceDetectedNow: boolean;
  isCalibrated: boolean;
  isCalibratingCrosshair: boolean;
  currentGaze: GazeZone;
  visionDiag: InBrowserVisionDiagnostics | null;
  testLeftSeen: boolean;
  testRearSeen: boolean;
  testRightSeen: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  onStartWebcam: () => void;
  onTriggerCrosshairCalibration: () => void;
  onRunAutomatedP00Test: () => void;
  isSyncing: boolean;
  canBeginStudy: boolean;
  onBeginStudy: () => void;
  onClose: () => void;
}

export const StudyCalibrationStep: React.FC<StudyCalibrationStepProps> = ({
  participantId,
  onParticipantIdChange,
  onNormalizeParticipantId,
  existingSession,
  onResumeExistingSession,
  onSuggestNextId,
  studyPasscode,
  onStudyPasscodeChange,
  conditionOrder,
  audioOutputLabel,
  volume,
  onVolumeChange,
  leftEarTested,
  rightEarTested,
  stereoVerified,
  onTestEar,
  onToggleStereoOverride,
  onPlaySampleCue,
  trackingMode,
  onTrackingModeChange,
  isWebcamRunning,
  webcamLoading,
  webcamError,
  faceDetectedNow,
  isCalibrated,
  isCalibratingCrosshair,
  currentGaze,
  visionDiag,
  testLeftSeen,
  testRearSeen,
  testRightSeen,
  videoRef,
  canvasRef,
  onStartWebcam,
  onTriggerCrosshairCalibration,
  onRunAutomatedP00Test,
  isSyncing,
  canBeginStudy,
  onBeginStudy,
  onClose
}) => {
  const [showResearcherOptions, setShowResearcherOptions] = useState(false);

  const normalizedPid = normalizeParticipantId(participantId);
  const pidValid = isValidParticipantId(normalizedPid);
  const showNormalizedHint = pidValid && participantId.trim().toUpperCase() !== normalizedPid;
  const webcamReady = trackingMode === 'SIMULATION' || (isWebcamRunning && isCalibrated);
  const fpsOk = (visionDiag?.fps ?? 0) >= STUDY_PARAMETERS.minRequiredWebcamFps;
  const cloudConfigured = Boolean(STUDY_PARAMETERS.apiBaseUrl);

  const existingTotalBlocks =
    existingSession?.study_version === 'v2_unified'
      ? Math.max(1, existingSession.part2_condition_order?.length || 3)
      : (existingSession?.part1_condition_order?.length || 3) +
        (existingSession?.part2_condition_order?.length || 2);

  const missingSteps: string[] = [];
  if (!pidValid) missingSteps.push('valid Participant ID');
  if (!stereoVerified) missingSteps.push('L/R stereo test');
  if (!webcamReady) {
    missingSteps.push(!isWebcamRunning ? 'enable webcam' : 'center neutral gaze');
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
      className="mx-auto my-auto flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-[14px] border border-border bg-card"
    >
      {/* Clean Editorial Header */}
      <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-5">
        <div>
          <div className="flex items-center gap-2.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-tertiary">
            <span>STEP 00 / AUDIO &amp; GAZE CALIBRATION</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className={`size-1.5 rounded-full ${cloudConfigured ? 'bg-success' : 'bg-warning'}`} />
              {cloudConfigured ? 'AWS Sync Ready' : 'Local Only'}
            </span>
          </div>
          <h1 className="mt-1 font-heading text-xl font-semibold tracking-[-0.03em] text-foreground">
            Audio &amp; Gaze Setup
          </h1>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          title="Return to Simulator"
        >
          <X size={16} strokeWidth={1.75} />
        </Button>
      </div>

      {/* Hairline-Divided Scrollable Body */}
      <div className="flex-1 divide-y divide-border overflow-y-auto px-6">
        {/* Participant Row */}
        <div className="py-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1.5">
              <label
                htmlFor="study-participant-id"
                className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary"
              >
                Participant ID (e.g. P_11 or type 11)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="study-participant-id"
                  type="text"
                  value={participantId}
                  onChange={(e) => onParticipantIdChange(e.target.value)}
                  onBlur={onNormalizeParticipantId}
                  placeholder="P_11"
                  className={`h-9 max-w-[170px] font-mono text-sm font-semibold ${
                    !pidValid ? 'border-danger/60' : ''
                  }`}
                />
                {showNormalizedHint && (
                  <span className="font-mono text-xs text-brand">→ {normalizedPid}</span>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onSuggestNextId}
                  className="h-9 text-xs text-muted-foreground"
                >
                  Next Free ID
                </Button>
              </div>
              {!pidValid && (
                <p className="text-xs text-danger">
                  Format must be P_00 through P_999 (or type a number such as 11).
                </p>
              )}
            </div>

            <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {conditionOrder.length} Systems × {STUDY_PARAMETERS.part2TrialsPerCondition} Trials · ~2.5 min
            </div>
          </div>

          {existingSession && normalizedPid !== 'P_00' && (
            <div className="mt-3 flex flex-col justify-between gap-2 rounded-md border border-warning/35 bg-warning/10 px-3 py-2 text-xs sm:flex-row sm:items-center">
              <span className="text-foreground">
                Local session exists for <strong className="font-mono">{existingSession.participant_id}</strong>{' '}
                ({existingSession.completed_blocks.length}/{existingTotalBlocks} blocks).
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onResumeExistingSession}
                  className="border-warning/40 bg-card text-foreground"
                >
                  Resume Progress
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onSuggestNextId}
                  className="text-muted-foreground"
                >
                  Use Next ID
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* 2-Column Audio & Webcam Gaze Calibration */}
        <div className="grid grid-cols-1 gap-6 py-5 md:grid-cols-12">
          {/* 01 · AUDIO & TASK BRIEF (6 cols) */}
          <div className="flex flex-col justify-between gap-5 md:col-span-6">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  01 · Audio Output
                </span>
                {stereoVerified && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-success">
                    <span className="size-1.5 rounded-full bg-success" />
                    Verified
                  </span>
                )}
              </div>

              <div className="truncate font-mono text-[11px] text-muted-foreground" title={audioOutputLabel}>
                {audioOutputLabel}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Comfort Level</span>
                  <span className="font-mono text-[11px] tabular-nums text-foreground">
                    {Math.round(volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Study Master Volume"
                  min={10}
                  max={100}
                  value={Math.round(volume * 100)}
                  onChange={(e) => onVolumeChange(parseInt(e.target.value, 10) / 100)}
                  className="aura-range w-full"
                />
              </div>

              <div className="grid grid-cols-2 divide-x divide-border overflow-hidden rounded-md border border-border bg-background/50">
                <button
                  type="button"
                  onClick={() => onTestEar('LEFT')}
                  className={`inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 text-xs transition-colors ${
                    leftEarTested
                      ? 'bg-secondary font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                  }`}
                >
                  <Volume2 size={13} strokeWidth={1.75} className={leftEarTested ? 'text-success' : ''} />
                  {leftEarTested ? 'Left OK' : 'Test Left'}
                </button>
                <button
                  type="button"
                  onClick={() => onTestEar('RIGHT')}
                  className={`inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 text-xs transition-colors ${
                    rightEarTested
                      ? 'bg-secondary font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                  }`}
                >
                  <Volume2 size={13} strokeWidth={1.75} className={rightEarTested ? 'text-success' : ''} />
                  {rightEarTested ? 'Right OK' : 'Test Right'}
                </button>
              </div>

              <button
                type="button"
                onClick={() => onToggleStereoOverride(!stereoVerified)}
                aria-pressed={stereoVerified}
                className="flex cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
              >
                <span
                  className={`flex size-4 shrink-0 items-center justify-center rounded border transition-colors ${
                    stereoVerified
                      ? 'border-success/50 bg-success/15 text-success'
                      : 'border-border-strong bg-background text-transparent'
                  }`}
                >
                  <Check size={11} strokeWidth={2.2} />
                </span>
                <span>Stereo L/R channels verified clearly</span>
              </button>
            </div>

            {/* Unified Task Overview */}
            <div className="space-y-2.5 border-t border-border pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  Unified Highway Task
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onPlaySampleCue}
                  className="h-7 text-[11px]"
                >
                  <Volume2 size={12} /> Sample 3D Cue
                </Button>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Cruise on highway autopilot at 100 km/h across <strong className="font-medium text-foreground">3 short alert systems</strong> ({STUDY_PARAMETERS.part2TrialsPerCondition} hazards each). When an alert sounds, glance at the <strong className="font-medium text-foreground">Left, Rear, or Right mirror</strong> to verify the hazard vehicle, then rate the system.
              </p>
            </div>
          </div>

          {/* 02 · WEBCAM GAZE & HEAD TRACKING (6 cols) */}
          <div className="flex flex-col justify-between gap-3.5 md:col-span-6 md:border-l md:border-border md:pl-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  02 · Gaze &amp; Head Tracking
                </span>

                <div className="inline-flex rounded-md border border-border bg-background/60 p-0.5">
                  <button
                    type="button"
                    onClick={() => onTrackingModeChange('WEBCAM')}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      trackingMode === 'WEBCAM'
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Camera size={11} /> Webcam
                  </button>
                  <button
                    type="button"
                    onClick={() => onTrackingModeChange('SIMULATION')}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      trackingMode === 'SIMULATION'
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Keyboard size={11} /> Key / Click
                  </button>
                </div>
              </div>

              {trackingMode === 'WEBCAM' ? (
                <div className="space-y-2.5">
                  <div className="relative aspect-[16/10] w-full overflow-hidden rounded-[10px] border border-border bg-black">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`absolute inset-0 h-full w-full -scale-x-100 object-cover ${
                        isWebcamRunning ? 'opacity-100' : 'pointer-events-none opacity-0'
                      }`}
                    />
                    <canvas
                      ref={canvasRef}
                      className={`pointer-events-none absolute inset-0 h-full w-full ${
                        isWebcamRunning ? 'opacity-100' : 'opacity-0'
                      }`}
                    />

                    {!isWebcamRunning && (
                      <div className="absolute inset-0 flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
                        <Camera size={20} strokeWidth={1.5} className="text-tertiary" />
                        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
                          Enables live 3D head-tracked spatial audio and hands-free mirror gaze right from Trial 1. Runs locally in browser.
                        </p>
                      </div>
                    )}

                    {isWebcamRunning && (
                      <>
                        <div className="absolute top-2 left-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] tabular-nums text-foreground">
                          <span className={fpsOk ? 'text-success' : 'text-warning'}>
                            {visionDiag?.fps ?? 0} FPS
                          </span>
                          {' · '}
                          {currentGaze}
                        </div>
                        <div
                          className={`absolute top-2 right-2 rounded px-2 py-0.5 font-mono text-[10px] ${
                            faceDetectedNow
                              ? 'bg-success/15 text-success'
                              : 'bg-warning/15 text-warning'
                          }`}
                        >
                          {faceDetectedNow ? 'FACE LOCKED' : 'ALIGN FACE'}
                        </div>
                      </>
                    )}
                  </div>

                  {webcamError && <p className="text-xs text-danger">{webcamError}</p>}

                  <div className="flex items-center gap-2">
                    {!isWebcamRunning ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={onStartWebcam}
                        disabled={webcamLoading}
                        className="h-8 flex-1 text-xs"
                      >
                        <Camera size={13} strokeWidth={1.75} />
                        {webcamLoading ? 'Starting MediaPipe...' : 'Enable Webcam'}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={onTriggerCrosshairCalibration}
                        disabled={!faceDetectedNow || isCalibratingCrosshair}
                        className={`h-8 flex-1 text-xs ${
                          isCalibrated ? 'border-success/40 bg-success/10 text-success' : ''
                        }`}
                      >
                        <Crosshair size={13} strokeWidth={1.75} />
                        {isCalibratingCrosshair
                          ? 'Calibrating Center...'
                          : isCalibrated
                            ? 'Neutral Gaze Centered (Recenter)'
                            : 'Center Neutral Gaze'}
                      </Button>
                    )}
                  </div>

                  {isWebcamRunning && (
                    <div className="grid grid-cols-3 gap-2 font-mono text-[10.5px]">
                      {[
                        { zone: 'LEFT_MIRROR' as const, label: 'Left', seen: testLeftSeen },
                        { zone: 'REAR_MIRROR' as const, label: 'Rear (Up)', seen: testRearSeen },
                        { zone: 'RIGHT_MIRROR' as const, label: 'Right', seen: testRightSeen }
                      ].map((item) => {
                        const active = currentGaze === item.zone;
                        return (
                          <div
                            key={item.zone}
                            className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1 transition-colors ${
                              active
                                ? 'border-brand/50 bg-brand/10 text-brand'
                                : item.seen
                                  ? 'border-success/35 bg-success/10 text-success'
                                  : 'border-border bg-background/50 text-muted-foreground'
                            }`}
                          >
                            {item.seen ? <CheckCircle2 size={11} /> : <Circle size={11} />}
                            <span>{item.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col justify-center gap-2 rounded-[10px] border border-border bg-background/40 p-4 text-xs leading-relaxed text-muted-foreground">
                  <div className="font-medium text-foreground">Keyboard / Click Mode Active</div>
                  <p>
                    Mirror verification uses{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">1</kbd> /{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">A</kbd> Left,{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">4</kbd> /{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">S</kbd> Rear,{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">3</kbd> /{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">D</kbd> Right, or clicking mirrors directly.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Researcher Options */}
        <div className="py-3">
          <button
            type="button"
            onClick={() => setShowResearcherOptions((v) => !v)}
            className="flex w-full cursor-pointer items-center justify-between py-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <span>Researcher Options (Token, Latin Square &amp; Self-Test)</span>
            {showResearcherOptions ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          {showResearcherOptions && (
            <div className="mt-3 space-y-3 border-t border-border pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="study-access-token"
                    className="block font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground"
                  >
                    Study Access Token
                  </label>
                  <Input
                    id="study-access-token"
                    type="password"
                    value={studyPasscode}
                    onChange={(e) => onStudyPasscodeChange(e.target.value)}
                    className="h-8 font-mono text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
                    Latin Square Order ({normalizedPid || participantId})
                  </div>
                  <div className="font-mono text-[11px] text-foreground">
                    {conditionOrder.map((c) => CONDITION_META[c].shortLabel).join(' → ')}
                  </div>
                </div>
              </div>

              {normalizedPid === 'P_00' && (
                <div className="flex items-center justify-between border-t border-border pt-2.5">
                  <span className="text-xs text-muted-foreground">
                    Synthetic E2E Pipeline Verification (P_00)
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSyncing}
                    onClick={onRunAutomatedP00Test}
                    className="h-8 text-xs"
                  >
                    <RotateCcw size={13} />
                    {isSyncing ? 'Syncing P_00...' : 'Run P_00 Self-Test'}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer Launch */}
      <div className="flex flex-col justify-between gap-3 border-t border-border bg-popover/40 px-6 py-4 sm:flex-row sm:items-center">
        <span className="text-xs text-muted-foreground">
          {canBeginStudy
            ? 'Auto-saved locally after every block with background AWS sync.'
            : `Complete: ${missingSteps.join(', ')}`}
        </span>

        <Button
          type="button"
          variant="default"
          disabled={!canBeginStudy}
          onClick={onBeginStudy}
          className="h-9 px-5 text-sm font-medium"
        >
          <Play size={15} strokeWidth={1.75} />
          Begin Study
        </Button>
      </div>
    </motion.div>
  );
};
