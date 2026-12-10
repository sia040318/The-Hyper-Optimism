import React, { useEffect, useRef, useState, forwardRef, useImperativeHandle } from 'react';
import {
  GameEngine,
  GameEngineOptions,
  MirrorSide,
  CameraMode,
  TrafficEvent,
  CollisionEvent,
  HUDStats
} from './GameEngine';
import { ScenarioType } from '../types/threats';
import { GazeZone } from '../types/gaze';
import { PersistentFeedbackState, StudyTrialProgress } from '../types/evaluation';
import {
  Minimize2,
  AlertTriangle,
  CheckCircle2,
  Check,
  Camera,
  Zap,
  Navigation,
  Eye,
  EyeOff,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  ArrowUp
} from 'lucide-react';

export type {
  TrafficEvent,
  CollisionEvent,
  HUDStats,
  CameraMode,
  PersistentFeedbackState,
  StudyTrialProgress
};

export interface GameWindowHandle {
  start: () => void;
  pause: () => void;
  reset: () => void;
  toggleCameraMode: () => CameraMode;
  toggleAutoPilot: () => boolean;
  setStudyAutopilotMode: (enabled: boolean, suppressVisualAlerts?: boolean) => void;
  spawnStudyHazardCar: (target: import('../types/threats').ProxyTarget, seedIndex?: number) => void;
  clearStudyHazards: (acknowledgeOnly?: boolean) => void;
  triggerScenario: (scenario: ScenarioType) => void;
  notifyMirrorCheck: (side: MirrorSide) => void;
  updateDriverHeadPose: (yawDeg: number, pitchDeg: number) => void;
  getMirrorRegions: () => Record<MirrorSide, { x: number; y: number; width: number; height: number }>;
}

export interface GameWindowProps extends GameEngineOptions {
  className?: string;
  style?: React.CSSProperties;
  driverGaze?: GazeZone;
  isSilenced?: boolean;
  isFullscreenMode?: boolean;
  isStudyMode?: boolean;
  hideStudySpoilers?: boolean;
  hideGazeHighlights?: boolean;
  gazeCandidateZone?: GazeZone;
  gazeDwellProgress?: number;
  disableMirrorClicks?: boolean;
  persistentFeedback?: PersistentFeedbackState | null;
  studyTrialProgress?: StudyTrialProgress | null;
  studyControlsAtBottom?: boolean;
  onToggleFullscreen?: () => void;
  onSelectGaze?: (zone: GazeZone) => void;
}

export const GameWindow = forwardRef<GameWindowHandle, GameWindowProps>(
  (
    {
      onTrafficEvent,
      onCollisionEvent,
      onHUDUpdate,
      onThreatsUpdate,
      className,
      style,
      driverGaze = 'CENTER',
      isSilenced = false,
      isFullscreenMode = false,
      isStudyMode = false,
      hideStudySpoilers = false,
      hideGazeHighlights = false,
      gazeCandidateZone,
      gazeDwellProgress = 0,
      disableMirrorClicks = false,
      persistentFeedback = null,
      studyTrialProgress = null,
      studyControlsAtBottom = false,
      onToggleFullscreen,
      onSelectGaze
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const engineRef = useRef<GameEngine | null>(null);

    const [hud, setHud] = useState<HUDStats>({
      speedKmh: 100,
      rpm: 2700,
      score: 0,
      streak: 0,
      distanceM: 0,
      gear: 'D5',
      activeAlert: null,
      activeFrontWarning: false,
      lastReactionMs: null,
      collisionWarning: false,
      damage: 0,
      cameraMode: 'cockpit',
      autoPilot: false,
      currentLane: 2,
      threatDistanceM: null,
      threatClosingKmh: null,
      turnSignal: null,
      isBraking: false,
      isAccelerating: false,
      laneOffsetNormalized: 0,
      lateralG: 0,
      nearbyBlips: [],
      reactionGrade: null,
      nearMissCount: 0
    });

    const [clearedNotice, setClearedNotice] = useState<string | null>(null);
    const [collisionNotice, setCollisionNotice] = useState<string | null>(null);
    const [cleanPassNotice, setCleanPassNotice] = useState<string | null>(null);
    const [inputPulseZone, setInputPulseZone] = useState<GazeZone | null>(null);

    useImperativeHandle(ref, () => ({
      start: () => engineRef.current?.start(),
      pause: () => engineRef.current?.pause(),
      reset: () => {
        engineRef.current?.reset();
        setClearedNotice(null);
        setCollisionNotice(null);
        setCleanPassNotice(null);
        lastNearMissRef.current = 0;
        lastReactionShownRef.current = null;
      },
      toggleCameraMode: () => {
        if (engineRef.current) {
          const mode = engineRef.current.toggleCameraMode();
          setHud((prev) => ({ ...prev, cameraMode: mode }));
          return mode;
        }
        return 'cockpit';
      },
      toggleAutoPilot: () => {
        if (engineRef.current) {
          const ap = engineRef.current.toggleAutoPilot();
          setHud((prev) => ({ ...prev, autoPilot: ap }));
          return ap;
        }
        return false;
      },
      setStudyAutopilotMode: (enabled: boolean, suppressVisualAlerts = false) => {
        engineRef.current?.setStudyAutopilotMode(enabled, suppressVisualAlerts);
        setHud((prev) => ({ ...prev, autoPilot: enabled }));
      },
      spawnStudyHazardCar: (target, seedIndex) => {
        engineRef.current?.spawnStudyHazardCar(target, seedIndex);
      },
      clearStudyHazards: (acknowledgeOnly) => {
        engineRef.current?.clearStudyHazards(acknowledgeOnly);
      },
      triggerScenario: (scenario: ScenarioType) => {
        engineRef.current?.triggerScenario(scenario);
      },
      notifyMirrorCheck: (side: MirrorSide) => {
        engineRef.current?.notifyMirrorCheck(side);
      },
      updateDriverHeadPose: (yaw: number, pitch: number) => {
        engineRef.current?.updateDriverHeadPose(yaw, pitch);
      },
      getMirrorRegions: () => {
        if (engineRef.current) {
          return engineRef.current.getMirrorRegions();
        }
        return {
          left: { x: 0.016, y: 0.67, width: 0.21, height: 0.18 },
          right: { x: 0.774, y: 0.67, width: 0.21, height: 0.18 },
          rear: { x: 0.34, y: 0.135, width: 0.32, height: 0.13 }
        };
      }
    }));

    const callbacksRef = useRef({ onTrafficEvent, onCollisionEvent, onHUDUpdate, onThreatsUpdate });
    useEffect(() => {
      callbacksRef.current = { onTrafficEvent, onCollisionEvent, onHUDUpdate, onThreatsUpdate };
    });

    const lastReactionShownRef = useRef<number | null>(null);
    const lastNearMissRef = useRef<number>(0);

    useEffect(() => {
      if (!containerRef.current) return;

      const engine = new GameEngine({
        onTrafficEvent: (e) => {
          callbacksRef.current.onTrafficEvent?.(e);
        },
        onCollisionEvent: (c) => {
          setCollisionNotice(`Collision Impact (${c.relativeSpeedKmh} km/h Δv)`);
          callbacksRef.current.onCollisionEvent?.(c);
        },
        onThreatsUpdate: (threats) => {
          callbacksRef.current.onThreatsUpdate?.(threats);
        },
        onHUDUpdate: (stats) => {
          setHud(stats);
          callbacksRef.current.onHUDUpdate?.(stats);

          if (
            stats.lastReactionMs &&
            stats.lastReactionMs > 0 &&
            !stats.activeAlert &&
            stats.lastReactionMs !== lastReactionShownRef.current
          ) {
            lastReactionShownRef.current = stats.lastReactionMs;
            const gradeTag =
              stats.reactionGrade === 'FAST'
                ? ' · FAST +100'
                : stats.reactionGrade === 'GOOD'
                  ? ' · GOOD'
                  : '';
            setClearedNotice(`Verified in ${stats.lastReactionMs} ms${gradeTag}`);
          }

          if (stats.nearMissCount > lastNearMissRef.current) {
            lastNearMissRef.current = stats.nearMissCount;
            setCleanPassNotice('+75 CLEAN PASS');
          } else if (stats.nearMissCount < lastNearMissRef.current) {
            lastNearMissRef.current = stats.nearMissCount;
          }
        }
      });

      engine.mount(containerRef.current);
      engine.start();
      engineRef.current = engine;

      const resizeObserver = new ResizeObserver(() => {
        engine.handleResize();
      });
      resizeObserver.observe(containerRef.current);

      return () => {
        resizeObserver.disconnect();
        engine.pause();
        engine.unmount();
        engineRef.current = null;
      };
    }, []);

    useEffect(() => {
      if (!clearedNotice) return;
      const t = setTimeout(() => setClearedNotice(null), 2800);
      return () => clearTimeout(t);
    }, [clearedNotice]);

    useEffect(() => {
      if (!collisionNotice) return;
      const t = setTimeout(() => setCollisionNotice(null), 2400);
      return () => clearTimeout(t);
    }, [collisionNotice]);

    useEffect(() => {
      if (!cleanPassNotice) return;
      const t = setTimeout(() => setCleanPassNotice(null), 1600);
      return () => clearTimeout(t);
    }, [cleanPassNotice]);

    useEffect(() => {
      if (!persistentFeedback?.lastInputZone || !persistentFeedback.lastInputAt) {
        setInputPulseZone(null);
        return;
      }
      setInputPulseZone(persistentFeedback.lastInputZone);
      const t = setTimeout(() => setInputPulseZone(null), 180);
      return () => clearTimeout(t);
    }, [persistentFeedback?.lastInputZone, persistentFeedback?.lastInputAt]);

    const handleCameraToggle = () => {
      if (engineRef.current) {
        const mode = engineRef.current.toggleCameraMode();
        setHud((prev) => ({ ...prev, cameraMode: mode }));
      }
    };

    const handleAutoPilotToggle = () => {
      if (engineRef.current) {
        const ap = engineRef.current.toggleAutoPilot();
        setHud((prev) => ({ ...prev, autoPilot: ap }));
      }
    };

    const handleMirrorClick = (side: MirrorSide, zone: GazeZone) => {
      if (disableMirrorClicks) return;
      engineRef.current?.notifyMirrorCheck(side);
      onSelectGaze?.(zone);
    };

    const renderMirrorBezel = (
      side: MirrorSide,
      zone: GazeZone,
      shortTag: string,
      keyHint: string,
      rect: { x: number; y: number; width: number; height: number },
      isRear = false
    ) => {
      const isPersistentAccepted = Boolean(isStudyMode && persistentFeedback?.acceptedZone === zone);
      const isInputPulsing = Boolean(
        isStudyMode && inputPulseZone === zone && !isPersistentAccepted
      );
      const isAlert = !hideStudySpoilers && hud.activeAlert === side;
      const isFocused = !hideGazeHighlights && driverGaze === zone;
      const isCandidateFilling =
        !hideGazeHighlights && gazeCandidateZone === zone && gazeDwellProgress > 0.05;
      const dwellPct = Math.min(100, Math.round(gazeDwellProgress * 100));

      const borderColor = isPersistentAccepted
        ? 'rgba(250, 250, 250, 0.72)'
        : isInputPulsing
          ? 'rgba(250, 250, 250, 0.85)'
          : isFocused
            ? '#34d399'
            : isCandidateFilling
              ? '#38bdf8'
              : isAlert
                ? '#f87171'
                : 'rgba(255, 255, 255, 0.16)';

      return (
        <div
          key={side}
          onClick={() => handleMirrorClick(side, zone)}
          title={
            disableMirrorClicks
              ? `${shortTag} mirror (webcam gaze active)`
              : `Look at ${shortTag} mirror (Key ${keyHint})`
          }
          className={`absolute z-[6] flex flex-col justify-between overflow-hidden px-2 py-1.5 transition-colors ${
            disableMirrorClicks ? 'cursor-default' : 'cursor-pointer'
          } ${isInputPulsing ? 'ring-1 ring-foreground/45' : ''}`}
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`,
            height: `${rect.height * 100}%`,
            borderRadius: isRear
              ? '10px 10px 14px 14px'
              : side === 'left'
                ? '12px 8px 8px 12px'
                : '8px 12px 12px 8px',
            border: `1px solid ${borderColor}`,
            background: isInputPulsing
              ? 'linear-gradient(180deg, rgba(250,250,250,0.12) 0%, rgba(250,250,250,0.04) 50%, rgba(9,9,11,0.52) 100%)'
              : 'linear-gradient(180deg, rgba(9,9,11,0.34) 0%, transparent 25%, transparent 76%, rgba(9,9,11,0.52) 100%)'
          }}
        >
          {/* Minimal Top-Left Micro Tag */}
          <div className="flex items-center justify-between">
            <span
              className={`rounded bg-background/80 px-1.5 py-0.5 font-mono text-[9px] font-medium tracking-[0.05em] ${
                isPersistentAccepted
                  ? 'text-foreground'
                  : isFocused
                    ? 'text-success'
                    : isCandidateFilling
                      ? 'text-brand'
                      : isAlert
                        ? 'text-danger'
                        : 'text-muted-foreground'
              }`}
            >
              {shortTag} · {keyHint}
            </span>
          </div>

          {/* Bottom Status Tag ONLY when logged, focused, locking, or active alert */}
          {(isPersistentAccepted || isFocused || isAlert || isCandidateFilling) && (
            <div className="flex items-center justify-between">
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                  isPersistentAccepted
                    ? 'border border-border-strong bg-popover/95 text-foreground'
                    : isAlert
                      ? 'bg-danger/90 text-primary-foreground'
                      : isFocused
                        ? 'bg-background/85 text-success'
                        : 'bg-background/85 text-brand'
                }`}
              >
                {isPersistentAccepted ? (
                  <>
                    <Check size={10} /> LOCKED · 잠금됨
                  </>
                ) : isFocused && (isAlert || isSilenced) ? (
                  <>
                    <Check size={10} /> VERIFIED
                  </>
                ) : isAlert ? (
                  <>
                    <AlertTriangle size={10} /> HAZARD
                  </>
                ) : isFocused ? (
                  <>
                    <Eye size={10} /> GAZE
                  </>
                ) : (
                  <>
                    <Eye size={10} /> LOCK {dwellPct}%
                  </>
                )}
              </span>

              {!hideStudySpoilers && isAlert && hud.threatDistanceM !== null && (
                <span className="rounded bg-background/85 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-warning">
                  {hud.threatDistanceM.toFixed(1)}m
                </span>
              )}
            </div>
          )}

          {/* Sleek 2px Hairline Dwell Progress Bar */}
          {(isCandidateFilling || isFocused) && (
            <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-border/60">
              <div
                className={`h-full transition-[width] duration-75 ${
                  isFocused ? 'bg-success' : 'bg-brand'
                }`}
                style={{ width: `${isFocused ? 100 : dwellPct}%` }}
              />
            </div>
          )}
        </div>
      );
    };

    const mirrorRects = {
      left: { x: 0.016, y: 0.67, width: 0.21, height: 0.18 },
      right: { x: 0.774, y: 0.67, width: 0.21, height: 0.18 },
      rear: { x: 0.34, y: 0.135, width: 0.32, height: 0.13 }
    };

    return (
      <div
        className={`relative h-full w-full overflow-hidden bg-background transition-colors ${
          hud.collisionWarning ? 'ring-2 ring-inset ring-danger/80' : ''
        } ${className || ''}`}
        style={style}
      >
        {/* Three.js Canvas Container */}
        <div ref={containerRef} className="absolute inset-0 h-full w-full overflow-hidden" />

        {/* Interactive Automotive Mirror Frames matching WebGL Scissor Viewports */}
        {renderMirrorBezel('rear', 'REAR_MIRROR', 'REAR', isStudyMode ? 'S' : '4', mirrorRects.rear, true)}
        {renderMirrorBezel('left', 'LEFT_MIRROR', 'L', isStudyMode ? 'A' : '1', mirrorRects.left)}
        {renderMirrorBezel('right', 'RIGHT_MIRROR', 'R', isStudyMode ? 'D' : '3', mirrorRects.right)}

        {/* Restrained Collision Border Overlay */}
        {hud.collisionWarning && (
          <div className="pointer-events-none absolute inset-0 z-[8] border-2 border-danger/70 bg-danger/10" />
        )}

        {/* Sleek Floating Top-Right Strip ONLY in Fullscreen Simulator Mode */}
        {isFullscreenMode && !hideStudySpoilers && (
          <div className="absolute top-3 right-3 z-[12] flex items-center gap-2 rounded-md border border-border bg-background/90 px-3 py-1.5 backdrop-blur-md">
            <span className="font-mono text-xs font-semibold tabular-nums text-foreground">
              {hud.speedKmh} <span className="text-[10px] font-normal text-muted-foreground">km/h</span>
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">{hud.gear}</span>
            <span className="h-3.5 w-px bg-border" />
            <button
              type="button"
              onClick={handleAutoPilotToggle}
              className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                hud.autoPilot ? 'bg-success/15 text-success' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Navigation size={11} />
              LKA
            </button>
            <button
              type="button"
              onClick={handleCameraToggle}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-mono text-[10.5px] capitalize text-muted-foreground transition-colors hover:text-foreground"
            >
              <Camera size={11} />
              {hud.cameraMode}
            </button>
            {onToggleFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-foreground hover:bg-secondary"
                title="Exit Fullscreen (Esc)"
              >
                <Minimize2 size={13} />
              </button>
            )}
          </div>
        )}

        {/* Center AR-HUD Alert / Reaction Banner (Simulator Only) */}
        {!hideStudySpoilers &&
          !isStudyMode &&
          (hud.activeAlert || hud.activeFrontWarning || collisionNotice || clearedNotice || cleanPassNotice) && (
            <div className="pointer-events-none absolute top-[28%] left-1/2 z-[11] flex -translate-x-1/2 flex-col items-center gap-1.5">
              {hud.activeAlert ? (
                <div className="flex items-center gap-2 rounded-md border border-danger/45 bg-background/92 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-foreground backdrop-blur-md">
                  {hud.activeAlert === 'left' && <ArrowLeft size={13} className="text-danger" />}
                  {hud.activeAlert === 'right' && <ArrowRight size={13} className="text-danger" />}
                  {hud.activeAlert === 'rear' && <ArrowUp size={13} className="text-danger" />}
                  <span>
                    {hud.activeAlert === 'left' && 'Left Blind Spot — Look [1]'}
                    {hud.activeAlert === 'right' && 'Right Blind Spot — Look [3]'}
                    {hud.activeAlert === 'rear' && 'Rear Tailgater — Look [4]'}
                  </span>
                  {hud.threatDistanceM !== null && (
                    <span className="font-mono text-[10.5px] tabular-nums text-warning">
                      {hud.threatDistanceM.toFixed(1)}m
                      {hud.threatClosingKmh !== null &&
                        ` · ${hud.threatClosingKmh > 0 ? `+${hud.threatClosingKmh}` : hud.threatClosingKmh} km/h`}
                    </span>
                  )}
                </div>
              ) : hud.activeFrontWarning ? (
                <div className="flex items-center gap-1.5 rounded-md border border-warning/45 bg-background/92 px-3 py-1.5 text-[11px] font-medium text-warning backdrop-blur-md">
                  <AlertTriangle size={13} />
                  <span>FORWARD OBSTACLE — BRAKE</span>
                </div>
              ) : collisionNotice ? (
                <div className="flex items-center gap-1.5 rounded-md border border-danger/45 bg-background/92 px-3 py-1.5 text-[11px] font-medium text-foreground">
                  <Zap size={13} className="text-warning" />
                  <span>{collisionNotice}</span>
                </div>
              ) : clearedNotice ? (
                <div className="flex items-center gap-1.5 rounded-md border border-success/40 bg-background/92 px-3 py-1.5 text-[11px] font-medium text-foreground">
                  <CheckCircle2 size={13} className="text-success" />
                  <span>{clearedNotice}</span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 rounded-md border border-brand-border bg-background/92 px-2.5 py-1 font-mono text-[10.5px] font-medium text-brand">
                  <Check size={11} />
                  <span>{cleanPassNotice}</span>
                </div>
              )}
            </div>
          )}

        {/* Top-Left Subtle Driving Key Hints (Simulator Mode Desktop Only) */}
        {!isStudyMode && !hideStudySpoilers && (
          <div className="pointer-events-none absolute top-3 left-3 z-[9] hidden items-center gap-2 rounded-md border border-border bg-background/78 px-2.5 py-1 font-mono text-[10px] text-muted-foreground backdrop-blur-sm md:flex">
            <span>WASD Drive</span>
            <span className="text-tertiary">·</span>
            <span>1/4/3 Mirrors</span>
            <span className="text-tertiary">·</span>
            <span>Space LKA</span>
            <span className="text-tertiary">·</span>
            <span>C Cam</span>
          </div>
        )}

        {/* Windshield Lower AR-HUD Telemetry Strip */}
        {!isStudyMode ? (
          <div
            className={`pointer-events-none absolute left-1/2 z-[10] flex -translate-x-1/2 items-center gap-2.5 rounded-[10px] border border-border-strong bg-background/88 px-3 py-1.5 backdrop-blur-md sm:gap-3.5 sm:px-3.5 sm:py-2 ${
              isFullscreenMode ? 'bottom-14' : 'bottom-3'
            }`}
          >
            {/* Left Turn Signal */}
            <ChevronLeft
              size={14}
              strokeWidth={2.2}
              className={`shrink-0 transition-colors ${
                hud.turnSignal === 'left' ? 'text-warning' : 'text-tertiary/35'
              }`}
            />

            {/* Speed, Gear, LKA & Hairline RPM Bar */}
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xl leading-none font-semibold tabular-nums text-foreground sm:text-2xl">
                  {hud.speedKmh}
                </span>
                <span className="font-mono text-[9.5px] uppercase text-muted-foreground">km/h</span>
                <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground">
                  {hud.gear}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                    hud.autoPilot
                      ? 'bg-success/15 text-success'
                      : 'bg-secondary/80 text-muted-foreground'
                  }`}
                >
                  {hud.autoPilot ? 'LKA' : 'MAN'}
                </span>
                {hud.isBraking && (
                  <span className="rounded bg-danger/15 px-1 py-0.5 font-mono text-[9px] font-semibold text-danger">
                    BRK
                  </span>
                )}
              </div>

              {/* 14-Segment Hairline RPM Gauge */}
              <div className="flex items-center gap-[2px]">
                {Array.from({ length: 14 }, (_, idx) => {
                  const threshold = ((idx + 1) / 14) * 7800;
                  const active = hud.rpm >= threshold;
                  const segColor = !active
                    ? 'bg-border'
                    : idx >= 11
                      ? 'bg-danger'
                      : idx >= 8
                        ? 'bg-warning'
                        : 'bg-foreground/80';
                  return <span key={idx} className={`h-[3px] w-2 rounded-[1px] ${segColor}`} />;
                })}
              </div>
            </div>

            <div className="hidden h-7 w-px bg-border sm:block" />

            {/* Live 4-Lane ADAS Proximity Mini-Radar */}
            <div className="relative hidden items-center sm:flex" aria-hidden="true">
              <svg
                width="48"
                height="34"
                viewBox="0 0 48 34"
                className="rounded border border-border bg-card/90"
              >
                {/* 4 Lane Dividers */}
                <line x1="12" y1="2" x2="12" y2="32" stroke="rgba(255,255,255,0.12)" strokeDasharray="2 2" strokeWidth="1" />
                <line x1="24" y1="2" x2="24" y2="32" stroke="rgba(255,255,255,0.12)" strokeDasharray="2 2" strokeWidth="1" />
                <line x1="36" y1="2" x2="36" y2="32" stroke="rgba(255,255,255,0.12)" strokeDasharray="2 2" strokeWidth="1" />

                {/* Active Side Blind-Spot Bracket */}
                {hud.activeAlert === 'left' && (
                  <line x1="1.5" y1="6" x2="1.5" y2="28" stroke="#f87171" strokeWidth="2" />
                )}
                {hud.activeAlert === 'right' && (
                  <line x1="46.5" y1="6" x2="46.5" y2="28" stroke="#f87171" strokeWidth="2" />
                )}

                {/* Ego Vehicle */}
                <rect
                  x={Math.max(4, Math.min(39, (hud.currentLane - 0.5) * 12 - 2.5))}
                  y="14"
                  width="5"
                  height="7"
                  rx="1"
                  fill="#fafafa"
                />

                {/* Nearby Vehicles */}
                {hud.nearbyBlips.map((blip) => {
                  const egoCx = (hud.currentLane - 0.5) * 12;
                  const bx = Math.max(3, Math.min(43, egoCx + blip.relX * 2.4 - 2));
                  const by = Math.max(2, Math.min(27, 15 + (blip.relZ / 36) * 14));
                  const fill = blip.isAlert
                    ? '#f87171'
                    : blip.isAcknowledged
                      ? '#34d399'
                      : blip.isBraking
                        ? '#fbbf24'
                        : '#71717a';
                  return <rect key={blip.id} x={bx} y={by} width="4" height="5" rx="1" fill={fill} />;
                })}
              </svg>
            </div>

            <div className="hidden h-7 w-px bg-border sm:block" />

            {/* Streak, Score, Distance & Integrity */}
            <div className="hidden flex-col gap-1 sm:flex">
              <div className="flex items-center gap-2 font-mono text-[10.5px] tabular-nums">
                <span
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    hud.streak >= 2
                      ? 'bg-success/15 text-success'
                      : 'bg-secondary text-muted-foreground'
                  }`}
                >
                  ×{hud.streak}
                </span>
                <span className="font-semibold text-foreground">{hud.score.toLocaleString()}</span>
                <span className="text-tertiary">{(hud.distanceM / 1000).toFixed(2)} km</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[9px] uppercase text-tertiary">INT</span>
                <div className="h-[3px] w-20 overflow-hidden rounded-full bg-border">
                  <div
                    className={`h-full transition-all ${
                      hud.damage > 50 ? 'bg-danger' : hud.damage > 20 ? 'bg-warning' : 'bg-success'
                    }`}
                    style={{ width: `${Math.max(0, 100 - hud.damage)}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Right Turn Signal */}
            <ChevronRight
              size={14}
              strokeWidth={2.2}
              className={`shrink-0 transition-colors ${
                hud.turnSignal === 'right' ? 'text-warning' : 'text-tertiary/35'
              }`}
            />
          </div>
        ) : (
          /* Study Mode: 100% Spoiler-Free Minimal Cruise HUD */
          <div
            className={`pointer-events-none absolute left-1/2 z-[10] flex -translate-x-1/2 items-center gap-3 rounded-[10px] border border-border-strong bg-background/85 px-3.5 py-1.5 backdrop-blur-md transition-[bottom] ${
              studyControlsAtBottom ? 'bottom-[72px]' : 'bottom-4'
            }`}
          >
            <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
              <span className="font-semibold text-foreground">{hud.speedKmh}</span>
              <span className="text-[10px] text-muted-foreground">km/h</span>
              <span className="text-tertiary">·</span>
              <span className="text-[11px] text-muted-foreground">{hud.gear}</span>
              <span className="inline-flex items-center gap-1 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success">
                <span className="size-1.5 rounded-full bg-success" />
                LKA
              </span>
              {studyTrialProgress && (
                studyTrialProgress.gazeMuteEnabled ? (
                  <span className="inline-flex items-center gap-1 rounded border border-success/35 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
                    <Eye size={10} /> GAZE LOCK
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    <EyeOff size={10} /> {studyTrialProgress.part === 1 ? 'KEYS A/S/D' : 'FIXED 3s'}
                  </span>
                )
              )}
            </div>

            <span className="h-3.5 w-px bg-border" />

            <span className="hidden font-mono text-[11px] tabular-nums text-muted-foreground sm:inline">
              {(hud.distanceM / 1000).toFixed(2)} km
            </span>

            {studyTrialProgress && (
              <>
                <span className="hidden h-3.5 w-px bg-border sm:block" />
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1" aria-hidden="true">
                    {Array.from({ length: studyTrialProgress.total }, (_, idx) => {
                      const stepNum = idx + 1;
                      const dotColor =
                        stepNum < studyTrialProgress.current
                          ? 'bg-success'
                          : stepNum === studyTrialProgress.current
                            ? 'bg-brand'
                            : 'bg-border-strong';
                      return <span key={idx} className={`size-1.5 rounded-full ${dotColor}`} />;
                    })}
                  </div>
                  <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                    {studyTrialProgress.current}/{studyTrialProgress.total}
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  }
);
