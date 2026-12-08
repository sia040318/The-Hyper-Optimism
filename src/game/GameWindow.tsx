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
import {
  Minimize2,
  AlertTriangle,
  CheckCircle2,
  Check,
  Camera,
  Zap,
  Navigation,
  Eye
} from 'lucide-react';

export type { TrafficEvent, CollisionEvent, HUDStats, CameraMode };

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
  hideStudySpoilers?: boolean;
  hideGazeHighlights?: boolean;
  gazeCandidateZone?: GazeZone;
  gazeDwellProgress?: number;
  disableMirrorClicks?: boolean;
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
      hideStudySpoilers = false,
      hideGazeHighlights = false,
      gazeCandidateZone,
      gazeDwellProgress = 0,
      disableMirrorClicks = false,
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
      threatClosingKmh: null
    });

    const [clearedNotice, setClearedNotice] = useState<string | null>(null);
    const [collisionNotice, setCollisionNotice] = useState<string | null>(null);

    useImperativeHandle(ref, () => ({
      start: () => engineRef.current?.start(),
      pause: () => engineRef.current?.pause(),
      reset: () => {
        engineRef.current?.reset();
        setClearedNotice(null);
        setCollisionNotice(null);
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
            setClearedNotice(`Closed-loop gaze verified in ${stats.lastReactionMs} ms`);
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
      const isAlert = !hideStudySpoilers && hud.activeAlert === side;
      const isFocused = !hideGazeHighlights && driverGaze === zone;
      const isCandidateFilling =
        !hideGazeHighlights && gazeCandidateZone === zone && gazeDwellProgress > 0.05;
      const dwellPct = Math.min(100, Math.round(gazeDwellProgress * 100));

      const borderColor = isFocused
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
          }`}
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
            background:
              'linear-gradient(180deg, rgba(9,9,11,0.34) 0%, transparent 25%, transparent 76%, rgba(9,9,11,0.52) 100%)'
          }}
        >
          {/* Minimal Top-Left Micro Tag */}
          <div className="flex items-center justify-between">
            <span
              className={`rounded bg-background/80 px-1.5 py-0.5 font-mono text-[9px] font-medium tracking-[0.05em] ${
                isFocused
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

          {/* Bottom Status Tag ONLY when focused, locking, or active alert */}
          {(isFocused || isAlert || isCandidateFilling) && (
            <div className="flex items-center justify-between">
              <span
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                  isAlert
                    ? 'bg-danger/90 text-primary-foreground'
                    : isFocused
                      ? 'bg-background/85 text-success'
                      : 'bg-background/85 text-brand'
                }`}
              >
                {isFocused && (isAlert || isSilenced) ? (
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
        {renderMirrorBezel('rear', 'REAR_MIRROR', 'REAR', '4', mirrorRects.rear, true)}
        {renderMirrorBezel('left', 'LEFT_MIRROR', 'L', '1', mirrorRects.left)}
        {renderMirrorBezel('right', 'RIGHT_MIRROR', 'R', '3', mirrorRects.right)}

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

        {/* Center AR-HUD Alert / Reaction Banner */}
        {!hideStudySpoilers && (hud.activeAlert || collisionNotice || clearedNotice) && (
          <div className="pointer-events-none absolute top-[28%] left-1/2 z-[11] flex -translate-x-1/2 flex-col items-center">
            {hud.activeAlert ? (
              <div className="flex items-center gap-2 rounded-md border border-danger/45 bg-background/92 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-foreground backdrop-blur-md">
                <AlertTriangle size={13} className="text-danger" />
                <span>
                  {hud.activeAlert === 'left' && 'Left Blind Spot — Look Left [1]'}
                  {hud.activeAlert === 'right' && 'Right Blind Spot — Look Right [3]'}
                  {hud.activeAlert === 'rear' && 'Rear Tailgater — Check Rear [4]'}
                </span>
              </div>
            ) : collisionNotice ? (
              <div className="flex items-center gap-1.5 rounded-md border border-danger/45 bg-background/92 px-3 py-1.5 text-[11px] font-medium text-foreground">
                <Zap size={13} className="text-warning" />
                <span>{collisionNotice}</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 rounded-md border border-success/40 bg-background/92 px-3 py-1.5 text-[11px] font-medium text-foreground">
                <CheckCircle2 size={13} className="text-success" />
                <span>{clearedNotice}</span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }
);
