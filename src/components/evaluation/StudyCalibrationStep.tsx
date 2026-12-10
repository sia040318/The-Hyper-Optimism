import React, { useState } from 'react';
import { motion } from 'framer-motion';
import {
  CONDITION_META,
  Part1Condition,
  Part2Condition,
  STUDY_PARAMETERS
} from '../../config/studyConfig';
import {
  ParticipantProfile,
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
  participantProfile: ParticipantProfile;
  onParticipantProfileChange: (patch: Partial<ParticipantProfile>) => void;
  existingSession: StudySessionBundle | null;
  onResumeExistingSession: () => void;
  onSuggestNextId: () => void;
  studyPasscode: string;
  onStudyPasscodeChange: (token: string) => void;
  part1Order: Part1Condition[];
  part2Order: Part2Condition[];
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
  mirrorCheckOverride: boolean;
  onToggleMirrorCheckOverride: (checked: boolean) => void;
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
  participantProfile,
  onParticipantProfileChange,
  existingSession,
  onResumeExistingSession,
  onSuggestNextId,
  studyPasscode,
  onStudyPasscodeChange,
  part1Order,
  part2Order,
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
  mirrorCheckOverride,
  onToggleMirrorCheckOverride,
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
  const profileComplete = Boolean(
    participantProfile.age_group &&
      participantProfile.driving_experience &&
      participantProfile.headphone_type
  );
  const allMirrorsVerified = (testLeftSeen && testRearSeen && testRightSeen) || mirrorCheckOverride;
  const webcamReady =
    trackingMode === 'SIMULATION' || (isWebcamRunning && isCalibrated && allMirrorsVerified);
  const fpsOk = (visionDiag?.fps ?? 0) >= STUDY_PARAMETERS.minRequiredWebcamFps;
  const cloudConfigured = Boolean(STUDY_PARAMETERS.apiBaseUrl);

  const existingTotalBlocks =
    existingSession?.study_version === 'v2_unified'
      ? Math.max(1, existingSession.part2_condition_order?.length || 3)
      : (existingSession?.part1_condition_order?.length || 3) +
        (existingSession?.part2_condition_order?.length || 2);

  const missingSteps: string[] = [];
  if (!pidValid) missingSteps.push('Participant ID · 참가자 ID');
  if (!profileComplete) missingSteps.push('Quick profile · 참가자 정보');
  if (!stereoVerified) missingSteps.push('L/R stereo test · 좌우 오디오 확인');
  if (!webcamReady) {
    missingSteps.push(
      !isWebcamRunning
        ? 'enable webcam · 웹캠 켜기'
        : !isCalibrated
          ? 'center neutral gaze · 정면 시선 보정'
          : 'verify Left/Rear/Right mirrors · 좌/후/우 미러 확인'
    );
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
            <span>STEP 00 / AUDIO &amp; GAZE CALIBRATION · 오디오 및 시선 설정</span>
            <span>·</span>
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className={`size-1.5 rounded-full ${cloudConfigured ? 'bg-success' : 'bg-warning'}`} />
              {cloudConfigured ? 'AWS Sync Ready · 클라우드 준비됨' : 'Local Only · 로컬 저장'}
            </span>
          </div>
          <h1 className="mt-1 font-heading text-xl font-semibold tracking-[-0.03em] text-foreground">
            Audio &amp; Gaze Setup <span className="font-normal text-muted-foreground">/ 오디오 및 시선 보정</span>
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
                Participant ID · 참가자 ID (e.g. P_11 or type 11)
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
                  Next Free ID · 다음 ID
                </Button>
              </div>
              {!pidValid ? (
                <p className="text-xs text-danger">
                  Format must be P_00 through P_999 (or type a number such as 11). / P_00~P_999 형식 또는 숫자를 입력하세요.
                </p>
              ) : (
                <p className="text-[11px] text-tertiary">
                  Multi-laptop runs: use separate ID blocks per laptop (e.g. P_101+, P_201+, P_301+) · 여러 노트북 동시 진행 시 기기별 ID 대역을 분리하세요.
                </p>
              )}
            </div>

            <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
              Part 1: {part1Order.length}×{STUDY_PARAMETERS.part1TrialsPerCondition} (W/A/S/D) · Part 2: {part2Order.length}×{STUDY_PARAMETERS.part2TrialsPerCondition} (Gaze) · ~5–6 min
            </div>
          </div>

          {existingSession && normalizedPid !== 'P_00' && (
            <div className="mt-3 flex flex-col justify-between gap-2 rounded-md border border-warning/35 bg-warning/10 px-3 py-2 text-xs sm:flex-row sm:items-center">
              <span className="text-foreground">
                Local session exists for <strong className="font-mono">{existingSession.participant_id}</strong>{' '}
                ({existingSession.completed_blocks.length}/{existingTotalBlocks} blocks) · 기존 기록이 있습니다.
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onResumeExistingSession}
                  className="border-warning/40 bg-card text-foreground"
                >
                  Resume · 이어하기
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onSuggestNextId}
                  className="text-muted-foreground"
                >
                  New ID · 새 ID
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Quick Participant Intake (Demographics & Audio Context) */}
        <div className="space-y-3 py-4">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              00 · Quick Profile · 참가자 기본 정보 (15 sec)
            </span>
            {profileComplete && (
              <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-success">
                <span className="size-1.5 rounded-full bg-success" />
                Complete · 입력 완료
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* Age Group */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">Age · 연령대</div>
              <div className="grid grid-cols-2 gap-1">
                {(['<20', '20-24', '25-29', '30+'] as const).map((age) => (
                  <button
                    key={age}
                    type="button"
                    onClick={() => onParticipantProfileChange({ age_group: age })}
                    className={`h-7 cursor-pointer rounded-md border font-mono text-[11px] transition-colors ${
                      participantProfile.age_group === age
                        ? 'border-brand bg-brand-tint font-medium text-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {age}
                  </button>
                ))}
              </div>
            </div>

            {/* Driving Experience */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">Driving · 운전 경력</div>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { id: 'NONE', label: 'None · 없음' },
                    { id: 'UNDER_1Y', label: '<1 yr' },
                    { id: '1_TO_3Y', label: '1–3 yrs' },
                    { id: 'OVER_3Y', label: '3+ yrs' }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onParticipantProfileChange({ driving_experience: item.id })}
                    className={`h-7 cursor-pointer rounded-md border px-1.5 font-mono text-[10.5px] transition-colors ${
                      participantProfile.driving_experience === item.id
                        ? 'border-brand bg-brand-tint font-medium text-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Audio Hardware */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">Headphones · 이어폰/헤드폰</div>
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'OVER_EAR', label: 'Over-ear' },
                    { id: 'IN_EAR', label: 'In-ear' },
                    { id: 'GAMING_OPEN', label: 'Gaming' }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onParticipantProfileChange({ headphone_type: item.id })}
                    className={`h-7 cursor-pointer rounded-md border px-1 font-mono text-[10.5px] transition-colors ${
                      participantProfile.headphone_type === item.id
                        ? 'border-brand bg-brand-tint font-medium text-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 3D Audio Familiarity */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">3D Audio Exp · 공간음향 경험</div>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => onParticipantProfileChange({ spatial_audio_familiarity: lvl })}
                    className={`h-7 cursor-pointer rounded-md border font-mono text-[11px] tabular-nums transition-colors ${
                      participantProfile.spatial_audio_familiarity === lvl
                        ? 'border-brand bg-brand-tint font-medium text-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
              <div className="flex justify-between font-mono text-[9.5px] text-tertiary">
                <span>1 = None · 없음</span>
                <span>5 = Frequent · 익숙</span>
              </div>
            </div>
          </div>
        </div>

        {/* 2-Column Audio & Webcam Gaze Calibration */}
        <div className="grid grid-cols-1 gap-6 py-5 md:grid-cols-12">
          {/* 01 · AUDIO & TASK BRIEF (6 cols) */}
          <div className="flex flex-col justify-between gap-5 md:col-span-6">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  01 · Audio Output · 오디오 출력
                </span>
                {stereoVerified && (
                  <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-success">
                    <span className="size-1.5 rounded-full bg-success" />
                    Verified · 확인됨
                  </span>
                )}
              </div>

              <div className="truncate font-mono text-[11px] text-muted-foreground" title={audioOutputLabel}>
                {audioOutputLabel}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">Comfort Level · 음량 조절</span>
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
                  {leftEarTested ? 'Left OK · 왼쪽 확인' : 'Test Left · 왼쪽'}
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
                  {rightEarTested ? 'Right OK · 오른쪽 확인' : 'Test Right · 오른쪽'}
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
                <span>Stereo L/R verified · 좌우 채널이 선명하게 들립니다</span>
              </button>
            </div>

            {/* 2-Part Study Task Overview */}
            <div className="space-y-2 border-t border-border pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  2-Part Car-Free Task · 2단계 실험 안내
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={onPlaySampleCue}
                  className="h-7 text-[11px]"
                >
                  <Volume2 size={12} /> Sample · 3D 샘플
                </Button>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                <strong className="font-medium text-foreground">Part 1 (4-Zone Localization):</strong> Short warm-up, then listen on a car-free highway and press{' '}
                <strong className="font-medium text-foreground">W (Front), A (Left), S (Rear), D (Right)</strong>.{' '}
                <strong className="font-medium text-foreground">Part 2 (Mirror Gaze):</strong> Short warm-up, then glance directly at Left, Rear, or Right mirror when an alert sounds.
              </p>
              <p className="text-[11.5px] leading-relaxed text-tertiary">
                <strong className="font-medium text-muted-foreground">1단계 (4방향 오디오 인지):</strong> 짧은 연습 후 차량 없는 도로에서 소리를 듣고{' '}
                <strong className="font-medium text-muted-foreground">W(전)·A(좌)·S(후)·D(우)</strong> 키로 응답하세요.{' '}
                <strong className="font-medium text-muted-foreground">2단계 (미러 시선 확인):</strong> 짧은 연습 후 경보 시 눈으로 해당 미러를 바라보세요.
              </p>
            </div>
          </div>

          {/* 02 · WEBCAM GAZE & HEAD TRACKING (6 cols) */}
          <div className="flex flex-col justify-between gap-3.5 md:col-span-6 md:border-l md:border-border md:pl-6">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                  02 · Gaze Tracking · 시선 추적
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
                    <Camera size={11} /> Webcam · 웹캠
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
                        <p className="max-w-xs text-[11px] leading-relaxed text-tertiary">
                          실시간 머리 추적 3D 오디오와 핸즈프리 미러 시선 인식을 활성화합니다. 영상은 브라우저 내에서만 처리됩니다.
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
                          {faceDetectedNow ? 'FACE LOCKED · 얼굴 인식' : 'ALIGN FACE · 얼굴 정렬'}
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
                        {webcamLoading ? 'Starting MediaPipe... · 시작 중...' : 'Enable Webcam · 웹캠 켜기'}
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
                          ? 'Calibrating Center... · 보정 중...'
                          : isCalibrated
                            ? 'Centered (Recenter) · 보정 완료 (재보정)'
                            : 'Center Neutral Gaze · 정면 시선 보정'}
                      </Button>
                    )}
                  </div>

                  {isWebcamRunning && (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-3 gap-2 font-mono text-[10.5px]">
                        {[
                          { zone: 'LEFT_MIRROR' as const, label: 'Left · 좌측', seen: testLeftSeen },
                          { zone: 'REAR_MIRROR' as const, label: 'Rear · 후방', seen: testRearSeen },
                          { zone: 'RIGHT_MIRROR' as const, label: 'Right · 우측', seen: testRightSeen }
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
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-tertiary">
                          Glance at all 3 mirrors after centering — for <strong className="text-muted-foreground">Rear</strong>, glance slightly up toward the top-center bezel. · 보정 후 좌·상단 중앙(후방)·우 미러를 한 번씩 확인해 주세요.
                        </p>
                        {isCalibrated && !(testLeftSeen && testRearSeen && testRightSeen) && (
                          <button
                            type="button"
                            onClick={() => onToggleMirrorCheckOverride(!mirrorCheckOverride)}
                            className="cursor-pointer font-mono text-[10.5px] text-brand underline-offset-2 hover:underline"
                          >
                            {mirrorCheckOverride
                              ? 'Mirror check skipped (click to undo) · 건너뜀'
                              : 'Skip mirror check · 미러 확인 건너뛰기'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col justify-center gap-2 rounded-[10px] border border-border bg-background/40 p-4 text-xs leading-relaxed text-muted-foreground">
                  <div className="font-medium text-foreground">
                    Keyboard / Click Mode · 키보드 / 클릭 모드 활성
                  </div>
                  <p>
                    Mirror verification uses{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">A</kbd> Left,{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">S</kbd> Rear,{' '}
                    <kbd className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[11px] text-foreground">D</kbd> Right (or Arrow keys), or clicking mirrors directly.
                  </p>
                  <p className="text-[11px] text-tertiary">
                    키보드 <span className="font-mono text-foreground">A</span>(좌측), <span className="font-mono text-foreground">S</span>(후방), <span className="font-mono text-foreground">D</span>(우측) 또는 화면의 미러를 직접 클릭하여 응답하세요.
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
                  <div className="space-y-0.5 font-mono text-[11px] text-foreground">
                    <div>P1: {part1Order.map((c) => CONDITION_META[c].shortLabel).join(' → ')}</div>
                    <div>P2: {part2Order.map((c) => CONDITION_META[c].shortLabel).join(' → ')}</div>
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
            ? 'Auto-saved locally after every block with background AWS sync. · 블록마다 자동 저장됩니다.'
            : `Complete · 완료 필요: ${missingSteps.join(', ')}`}
        </span>

        <Button
          type="button"
          variant="default"
          disabled={!canBeginStudy}
          onClick={onBeginStudy}
          className="h-9 px-5 text-sm font-medium"
        >
          <Play size={15} strokeWidth={1.75} />
          Begin Study · 실험 시작
        </Button>
      </div>
    </motion.div>
  );
};
