import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { HeaderHUD, WorkspaceMode } from './components/HeaderHUD';
import { CockpitHUD } from './components/CockpitHUD';
import { RadarCanvas } from './components/RadarCanvas';
import { AudioControlPanel } from './components/AudioControlPanel';
import { ScenarioPanel } from './components/ScenarioPanel';
import { TelemetryPanel } from './components/TelemetryPanel';
import { DriverCameraPIP } from './components/DriverCameraPIP';
import { StudyOrchestrator, StudyVisualMode } from './components/evaluation/StudyOrchestrator';
import { AdminDashboard } from './components/admin/AdminDashboard';
import { Button } from '@/components/ui/button';

import { SpatialAudioEngine } from './audio/SpatialAudioEngine';
import { CVBridgeService } from './services/CVBridgeService';
import { CarlaBridgeService } from './services/CarlaBridgeService';
import { inBrowserVision } from './services/InBrowserVisionService';
import {
  GameWindow,
  GameWindowHandle,
  TrafficEvent,
  HUDStats,
  PersistentFeedbackState,
  StudyTrialProgress
} from './game';

import { ThreatObstacle, ScenarioType, ProxyTarget } from './types/threats';
import { GazeZone, HeadPose, InBrowserVisionDiagnostics, InputMode } from './types/gaze';
import { PanningModel, SoundType } from './types/audio';
import { getScenarioThreats, createThreat } from './utils/threatScenarios';
import { Maximize2, RotateCcw, Volume2, VolumeX } from 'lucide-react';

export const App: React.FC = () => {
  // Services (singletons stored in useMemo)
  const audioEngine = useMemo(() => new SpatialAudioEngine(), []);
  const cvBridge = useMemo(() => new CVBridgeService('ws://127.0.0.1:8765/gaze'), []);
  const carlaBridge = useMemo(() => new CarlaBridgeService('ws://127.0.0.1:8765/carla'), []);

  // State
  const [isAudioActive, setIsAudioActive] = useState(false);
  const [currentScenario, setCurrentScenario] = useState<ScenarioType>('BLIND_SPOT_LEFT');
  const [threats, setThreats] = useState<ThreatObstacle[]>(() => getScenarioThreats('BLIND_SPOT_LEFT'));
  const [currentGaze, setCurrentGaze] = useState<GazeZone>('CENTER');
  const [dwellTimeMs, setDwellTimeMs] = useState(0);
  const [headPose, setHeadPose] = useState<HeadPose>({ pitch: 0, yaw: 0, roll: 0 });
  const [inputMode, setInputMode] = useState<InputMode>('SIMULATION');
  const [irisRatio, setIrisRatio] = useState<number | null>(null);
  const [isCvConnected, setIsCvConnected] = useState(false);
  const [isCarlaConnected, setIsCarlaConnected] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [panningModel, setPanningModel] = useState<PanningModel>('HRTF');
  const [soundType, setSoundType] = useState<SoundType>('chime');

  const [hudStats, setHudStats] = useState<
    Pick<HUDStats, 'speedKmh' | 'gear' | 'autoPilot' | 'cameraMode' | 'score' | 'damage'>
  >({
    speedKmh: 100,
    gear: 'D5',
    autoPilot: false,
    cameraMode: 'cockpit',
    score: 0,
    damage: 0
  });

  // Empirical Study Orchestrator & Admin Portal Routing
  const initialQuery = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const studyParam = params.get('study');
    const tokenParam = params.get('token');
    const pidParam = params.get('pid');
    const adminParam = params.get('admin');
    const normalizedStudy = studyParam?.trim().toLowerCase();
    const isBooleanStudyFlag =
      normalizedStudy === '1' ||
      normalizedStudy === 'true' ||
      normalizedStudy === 'yes' ||
      normalizedStudy === 'start';
    return {
      openStudy: Boolean(studyParam),
      passcode: tokenParam || (studyParam && !isBooleanStudyFlag ? studyParam : undefined),
      pid: pidParam || undefined,
      openAdmin: adminParam === '1' || adminParam === 'true'
    };
  }, []);

  const [isOrchestratorOpen, setIsOrchestratorOpen] = useState(initialQuery.openStudy);
  const [isAdminOpen, setIsAdminOpen] = useState(initialQuery.openAdmin);
  const [studyVisualMode, setStudyVisualMode] = useState<StudyVisualMode>('OFF');
  const [gazeDiagnostics, setGazeDiagnostics] = useState<InBrowserVisionDiagnostics | null>(null);
  const [studyMirrorClicksDisabled, setStudyMirrorClicksDisabled] = useState(false);
  const [persistentFeedback, setPersistentFeedback] = useState<PersistentFeedbackState | null>(null);
  const [studyTrialProgress, setStudyTrialProgress] = useState<StudyTrialProgress | null>(null);
  const [studyControlsAtBottom, setStudyControlsAtBottom] = useState(false);
  const [mirrorInputNonce, setMirrorInputNonce] = useState<{ zone: GazeZone; seq: number } | null>(null);
  const studyVisualModeRef = useRef<StudyVisualMode>('OFF');
  useEffect(() => {
    studyVisualModeRef.current = studyVisualMode;
  }, [studyVisualMode]);
  const [stageView, setStageView] = useState<'3D_GAME' | '2D_RADAR' | 'SPLIT'>('3D_GAME');
  const [isGameFullscreen, setIsGameFullscreen] = useState(false);
  const gameWindowRef = useRef<GameWindowHandle>(null);
  const manualGazeOverrideUntilRef = useRef<number>(0);

  const primaryThreat = threats[0] || null;

  // Initialize CV & CARLA Bridges and Audio
  useEffect(() => {
    cvBridge.start();
    carlaBridge.start();

    const unsubscribeInBrowser = inBrowserVision.subscribe((msg) => {
      setDwellTimeMs(msg.dwell_time_ms);
      setHeadPose(msg.head_pose);
      setInputMode('IN_BROWSER_WEBCAM');
      setIrisRatio(msg.iris_ratio ?? null);
      setGazeDiagnostics(msg.diagnostics ?? null);

      audioEngine.updateHeadOrientation(msg.head_pose);
      if (studyVisualModeRef.current !== 'PART1_BLIND_AUDIO') {
        if (Date.now() >= manualGazeOverrideUntilRef.current) {
          setCurrentGaze(msg.gaze_zone);
          audioEngine.setGazeZone(msg.gaze_zone);
        }
      }
    });

    const unsubscribeCv = cvBridge.subscribe((msg, mode) => {
      if (inBrowserVision.getIsRunning()) return;

      setCurrentGaze(msg.gaze_zone);
      setDwellTimeMs(msg.dwell_time_ms);
      setHeadPose(msg.head_pose);
      setInputMode(mode);
      setIsCvConnected(cvBridge.getIsConnected());
      setIrisRatio(msg.iris_ratio ?? null);

      audioEngine.updateHeadOrientation(msg.head_pose);
      if (studyVisualModeRef.current !== 'PART1_BLIND_AUDIO') {
        audioEngine.setGazeZone(msg.gaze_zone);
      }
    });

    const unsubscribeCarla = carlaBridge.subscribe((telemetry) => {
      setIsCarlaConnected(carlaBridge.getIsConnected());
      if (telemetry.threats && telemetry.threats.length > 0) {
        const carlaThreats = telemetry.threats.map((t, idx) =>
          createThreat(t.id, t.type, t.x, t.y, t.vx, t.vy, idx === 0)
        );
        setThreats(carlaThreats);
      }
    });

    return () => {
      unsubscribeInBrowser();
      unsubscribeCv();
      unsubscribeCarla();
      cvBridge.cleanup();
      carlaBridge.cleanup();
      inBrowserVision.stop();
      audioEngine.cleanup();
    };
  }, [cvBridge, carlaBridge, audioEngine]);

  const handleCameraActiveChange = (active: boolean) => {
    if (!active) {
      setInputMode(cvBridge.getMode());
      setIrisRatio(null);
      setGazeDiagnostics(null);
    } else {
      setInputMode('IN_BROWSER_WEBCAM');
    }
  };

  useEffect(() => {
    if (isOrchestratorOpen) return;
    audioEngine.setThreat(primaryThreat);
  }, [primaryThreat, audioEngine, isOrchestratorOpen]);

  const handleTrafficEvent = useCallback(
    (event: TrafficEvent) => {
      if (isOrchestratorOpen) return;
      let target: ProxyTarget = 'FRONT_WINDSHIELD';
      if (event.side === 'left') target = 'LEFT_MIRROR';
      else if (event.side === 'right') target = 'RIGHT_MIRROR';
      else if (event.side === 'rear') target = 'REAR_MIRROR';

      if (isAudioActive) {
        audioEngine.testDirection(target);
      }
    },
    [isAudioActive, audioEngine, isOrchestratorOpen]
  );

  const handleGameThreatsUpdate = useCallback(
    (gameThreats: ThreatObstacle[]) => {
      if (isOrchestratorOpen) return;
      if (stageView === '3D_GAME' || stageView === 'SPLIT' || isGameFullscreen) {
        setThreats(gameThreats);
      }
    },
    [stageView, isGameFullscreen, isOrchestratorOpen]
  );

  const handleHUDUpdate = useCallback(
    (stats: HUDStats) => {
      audioEngine.setAmbientSpeed(stats.speedKmh);
      setHudStats((prev) =>
        prev.speedKmh === stats.speedKmh &&
        prev.gear === stats.gear &&
        prev.autoPilot === stats.autoPilot &&
        prev.cameraMode === stats.cameraMode &&
        prev.score === stats.score &&
        prev.damage === stats.damage
          ? prev
          : {
              speedKmh: stats.speedKmh,
              gear: stats.gear,
              autoPilot: stats.autoPilot,
              cameraMode: stats.cameraMode,
              score: stats.score,
              damage: stats.damage
            }
      );
    },
    [audioEngine]
  );

  useEffect(() => {
    if (currentGaze === 'LEFT_MIRROR') {
      gameWindowRef.current?.notifyMirrorCheck('left');
    } else if (currentGaze === 'RIGHT_MIRROR') {
      gameWindowRef.current?.notifyMirrorCheck('right');
    } else if (currentGaze === 'REAR_MIRROR') {
      gameWindowRef.current?.notifyMirrorCheck('rear');
    }
  }, [currentGaze]);

  useEffect(() => {
    gameWindowRef.current?.updateDriverHeadPose(headPose.yaw, headPose.pitch);
  }, [headPose]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        (e.code === 'KeyA' || e.key === 'A' || e.key === 'a')
      ) {
        e.preventDefault();
        setIsAdminOpen((prev) => !prev);
        return;
      }

      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') {
        return;
      }

      if (e.key === 'Escape' && isGameFullscreen && !isOrchestratorOpen) {
        setIsGameFullscreen(false);
        return;
      }

      if (isOrchestratorOpen || isAdminOpen) return;

      if (e.key === '1') {
        e.preventDefault();
        cvBridge.simulateGaze('LEFT_MIRROR');
      } else if (e.key === '3') {
        e.preventDefault();
        cvBridge.simulateGaze('RIGHT_MIRROR');
      } else if (e.key === '4') {
        e.preventDefault();
        cvBridge.simulateGaze('REAR_MIRROR');
      } else if (e.key === '2' || e.key === '0') {
        e.preventDefault();
        cvBridge.simulateGaze('CENTER');
      } else if (e.key === 'c' || e.key === 'C') {
        gameWindowRef.current?.toggleCameraMode();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cvBridge, isGameFullscreen, isOrchestratorOpen, isAdminOpen]);

  // Continuous physics animation loop ONLY when in standalone 2D_RADAR mode
  useEffect(() => {
    if (stageView !== '2D_RADAR' || isGameFullscreen) return;
    if (currentScenario === 'MANUAL') return;

    let animId: number;
    let lastTime = performance.now();
    let orbitAngle = -Math.PI / 2;

    const tick = (now: number) => {
      const dt = (now - lastTime) / 1000;
      lastTime = now;

      setThreats((prev) => {
        if (!prev.length) return getScenarioThreats(currentScenario);
        const copy = [...prev];
        const primary = { ...copy[0] };

        if (currentScenario === 'BLIND_SPOT_LEFT') {
          primary.y += 3.4 * dt;
          if (primary.y > 6.0) primary.y = -14.0;
        } else if (currentScenario === 'REAR_TAILGATER') {
          primary.y += 5.5 * dt;
          if (primary.y > -4.0) primary.y = -26.0;
        } else if (currentScenario === 'FRONT_CUT_IN') {
          primary.y -= 3.0 * dt;
          if (primary.y < 5.0) primary.y = 24.0;
        } else if (currentScenario === 'ORBIT_360') {
          orbitAngle += 0.8 * dt;
          primary.x = Math.sin(orbitAngle) * 12.0;
          primary.y = Math.cos(orbitAngle) * 12.0;
        }

        const az = (Math.atan2(primary.x, primary.y) * 180) / Math.PI;
        const dist = Math.sqrt(primary.x * primary.x + primary.y * primary.y);
        let proxy: ProxyTarget = 'FRONT_WINDSHIELD';
        if (az <= -45 && az > -135) proxy = 'LEFT_MIRROR';
        else if (az >= 45 && az < 135) proxy = 'RIGHT_MIRROR';
        else if (Math.abs(az) >= 135) proxy = 'REAR_MIRROR';

        primary.azimuth = parseFloat(az.toFixed(1));
        primary.distance = parseFloat(dist.toFixed(1));
        primary.proxyTarget = proxy;

        copy[0] = primary;
        return copy;
      });

      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animId);
  }, [currentScenario, stageView, isGameFullscreen]);

  const handleThreatMoved = (updatedThreat: ThreatObstacle) => {
    audioEngine.resetAcknowledgments();
    setCurrentScenario('MANUAL');
    setThreats([updatedThreat]);
  };

  const handleSelectScenario = (sc: ScenarioType) => {
    audioEngine.resetAcknowledgments();
    setCurrentScenario(sc);
    setThreats(getScenarioThreats(sc));
    gameWindowRef.current?.triggerScenario(sc);
  };

  const handleToggleAudio = async () => {
    if (isAudioActive) {
      audioEngine.stop();
      setIsAudioActive(false);
    } else {
      const success = await audioEngine.start();
      if (success) {
        setIsAudioActive(true);
      }
    }
  };

  const handleVolumeChange = (vol: number) => {
    setVolume(vol);
    audioEngine.setMasterVolume(vol);
  };

  const handlePanningChange = (model: PanningModel) => {
    setPanningModel(model);
    audioEngine.setPanningModel(model);
  };

  const handleSoundTypeChange = (st: SoundType) => {
    setSoundType(st);
    audioEngine.setSoundType(st);
  };

  const handleTestDirection = (target: ProxyTarget) => {
    audioEngine.resetAcknowledgments();
    if (!isAudioActive) {
      audioEngine.start().then(() => {
        setIsAudioActive(true);
        audioEngine.testDirection(target);
      });
    } else {
      audioEngine.testDirection(target);
    }
  };

  const handleSimulateGaze = useCallback(
    (zone: GazeZone, force = false, overrideMs = 350) => {
      if (!inBrowserVision.getIsRunning()) {
        cvBridge.simulateGaze(zone);
      } else if (force) {
        if (overrideMs <= 0) {
          inBrowserVision.resetStabilizer(zone);
          manualGazeOverrideUntilRef.current = 0;
        } else {
          manualGazeOverrideUntilRef.current = Date.now() + overrideMs;
        }
        setCurrentGaze(zone);
        audioEngine.setGazeZone(zone);
      }
    },
    [cvBridge, audioEngine]
  );

  const activeWorkspace: WorkspaceMode = isAdminOpen
    ? 'ADMIN'
    : isOrchestratorOpen
      ? 'STUDY'
      : 'SIMULATOR';

  const handleSelectWorkspace = (mode: WorkspaceMode) => {
    if (mode === 'SIMULATOR') {
      setIsAdminOpen(false);
      setIsOrchestratorOpen(false);
      setStudyVisualMode('OFF');
    } else if (mode === 'STUDY') {
      setIsAdminOpen(false);
      setIsOrchestratorOpen(true);
    } else {
      setIsOrchestratorOpen(false);
      setStudyVisualMode('OFF');
      setIsAdminOpen(true);
    }
  };

  const isSilenced = audioEngine.getIsCancelled();
  const isStudyHighwayActive = isOrchestratorOpen && studyVisualMode !== 'OFF';
  const showGameView = stageView === '3D_GAME' || stageView === 'SPLIT' || isGameFullscreen || isStudyHighwayActive;

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:overflow-hidden">
      <HeaderHUD
        activeWorkspace={activeWorkspace}
        onSelectWorkspace={handleSelectWorkspace}
        isAudioActive={isAudioActive}
        onToggleAudio={handleToggleAudio}
        cvMode={inputMode}
        isCvConnected={isCvConnected}
      />

      {/* Edge-to-Edge 3-Pane Studio Workspace */}
      <main className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border bg-background lg:grid-cols-[264px_minmax(0,1fr)_276px] lg:divide-y-0">
        {/* Left Acoustic & Scenario Rail */}
        <aside className="order-2 flex min-h-0 flex-col divide-y divide-border border-border bg-card/40 lg:order-1 lg:overflow-y-auto lg:border-r">
          <AudioControlPanel
            isAudioActive={isAudioActive}
            onToggleAudio={handleToggleAudio}
            volume={volume}
            onVolumeChange={handleVolumeChange}
            panningModel={panningModel}
            onPanningChange={handlePanningChange}
            soundType={soundType}
            onSoundTypeChange={handleSoundTypeChange}
            onTestDirection={handleTestDirection}
          />

          <ScenarioPanel
            currentScenario={currentScenario}
            onSelectScenario={handleSelectScenario}
          />
        </aside>

        {/* Center Stage: 3D Driving Viewport & 2D Radar */}
        <section className="order-1 flex min-h-[440px] min-w-0 flex-col bg-background lg:order-2 lg:min-h-0">
          {/* Stage Subbar */}
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-3.5">
            <div className="inline-flex rounded-md border border-border bg-background p-0.5">
              {[
                { id: '3D_GAME' as const, label: 'Cockpit' },
                { id: 'SPLIT' as const, label: 'Split' },
                { id: '2D_RADAR' as const, label: '2D Radar' }
              ].map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => {
                    setStageView(v.id);
                    if (v.id === '2D_RADAR') {
                      setThreats(getScenarioThreats(currentScenario));
                    }
                  }}
                  className={`cursor-pointer rounded-[4px] px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                    stageView === v.id
                      ? 'bg-secondary text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="hidden items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground sm:flex">
                <span className="font-semibold text-foreground">{hudStats.speedKmh}</span>
                <span>km/h</span>
                <span className="text-tertiary">·</span>
                <span>{hudStats.gear}</span>
              </div>

              <span className="hidden h-3.5 w-px bg-border sm:block" />

              <button
                type="button"
                onClick={() => gameWindowRef.current?.toggleAutoPilot()}
                className={`cursor-pointer rounded-md border px-2 py-1 font-mono text-[10.5px] font-medium transition-colors ${
                  hudStats.autoPilot
                    ? 'border-success/35 bg-success/10 text-success'
                    : 'border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground'
                }`}
                title="Toggle Lane-Keep Autopilot (Spacebar)"
              >
                LKA {hudStats.autoPilot ? 'ON' : 'OFF'}
              </button>

              <button
                type="button"
                onClick={() => gameWindowRef.current?.toggleCameraMode()}
                className="hidden cursor-pointer rounded-md border border-border bg-card px-2 py-1 font-mono text-[10.5px] font-medium capitalize text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground sm:inline-flex"
                title="Cycle Camera View (Key C)"
              >
                {hudStats.cameraMode}
              </button>

              <button
                type="button"
                onClick={() => gameWindowRef.current?.reset()}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
                title="Reset Highway Simulation"
              >
                <RotateCcw size={12} />
              </button>

              <button
                type="button"
                onClick={() => setIsGameFullscreen(true)}
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
                title="Fullscreen Simulator"
              >
                <Maximize2 size={12} />
              </button>
            </div>
          </div>

          {stageView === '2D_RADAR' && (
            <CockpitHUD
              currentGaze={currentGaze}
              activeTarget={primaryThreat ? primaryThreat.proxyTarget : null}
              isSilenced={isSilenced}
              onSelectGaze={handleSimulateGaze}
            />
          )}

          {/* Single Persistent 3D Game Window */}
          <div
            className={
              isGameFullscreen || isStudyHighwayActive
                ? 'fixed inset-0 z-[9998] flex flex-col bg-background'
                : 'relative min-h-[360px] w-full flex-1 overflow-hidden bg-background'
            }
            style={
              isGameFullscreen || isStudyHighwayActive
                ? undefined
                : {
                    display: showGameView ? 'flex' : 'none',
                    flex: stageView === 'SPLIT' ? 1.25 : 1,
                    minHeight: stageView === 'SPLIT' ? '220px' : '360px'
                  }
            }
          >
            {isGameFullscreen && !isStudyHighwayActive && (
              <div className="absolute bottom-4 left-1/2 z-[25] flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-md border border-border bg-background/90 px-3 py-1.5 backdrop-blur-md">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => handleSelectScenario('BLIND_SPOT_LEFT')}
                >
                  Left Blind Spot
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => handleSelectScenario('BLIND_SPOT_RIGHT')}
                >
                  Right Blind Spot
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => handleSelectScenario('REAR_TAILGATER')}
                >
                  Rear Tailgater
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => handleSelectScenario('FRONT_CUT_IN')}
                >
                  Front Cut-In
                </Button>
                <div className="mx-1 h-4 w-px bg-border" />
                <Button
                  type="button"
                  variant={isAudioActive ? 'outline' : 'destructive'}
                  size="xs"
                  onClick={handleToggleAudio}
                  className={isAudioActive ? 'border-success/40 text-success' : ''}
                >
                  {isAudioActive ? <Volume2 size={12} /> : <VolumeX size={12} />}
                  {isAudioActive ? 'Audio On' : 'Enable Audio'}
                </Button>
              </div>
            )}

            <GameWindow
              ref={gameWindowRef}
              onTrafficEvent={handleTrafficEvent}
              onThreatsUpdate={handleGameThreatsUpdate}
              onHUDUpdate={handleHUDUpdate}
              driverGaze={currentGaze}
              isSilenced={isSilenced}
              isFullscreenMode={isGameFullscreen}
              isStudyMode={isStudyHighwayActive}
              hideStudySpoilers={isStudyHighwayActive}
              hideGazeHighlights={
                studyVisualMode === 'PART1_BLIND_AUDIO' ||
                studyVisualMode === 'PART2_PERSISTENT_SILENT_GAZE'
              }
              gazeCandidateZone={gazeDiagnostics?.candidateZone}
              gazeDwellProgress={gazeDiagnostics?.dwellProgress ?? 0}
              disableMirrorClicks={studyMirrorClicksDisabled}
              persistentFeedback={persistentFeedback}
              studyTrialProgress={studyTrialProgress}
              studyControlsAtBottom={studyControlsAtBottom}
              onToggleFullscreen={() => setIsGameFullscreen((prev) => !prev)}
              onSelectGaze={(z) => {
                handleSimulateGaze(z, isStudyHighwayActive, 350);
                if (isStudyHighwayActive) {
                  setMirrorInputNonce((prev) => ({ zone: z, seq: (prev?.seq ?? 0) + 1 }));
                }
              }}
            />
          </div>

          {(stageView === '2D_RADAR' || stageView === 'SPLIT') && (
            <div className="flex min-h-[220px] w-full flex-1 border-t border-border">
              <RadarCanvas
                threats={threats}
                currentGaze={currentGaze}
                isSilenced={isSilenced}
                onThreatMoved={handleThreatMoved}
              />
            </div>
          )}
        </section>

        {/* Right Optical Gaze & Telemetry Rail */}
        <aside className="order-3 flex min-h-0 flex-col divide-y divide-border border-border bg-card/40 lg:overflow-y-auto lg:border-l">
          <DriverCameraPIP
            currentGaze={currentGaze}
            headPose={headPose}
            activeThreatTarget={primaryThreat ? primaryThreat.proxyTarget : null}
            isSilenced={isSilenced}
            isSuspended={isOrchestratorOpen}
            onCameraActiveChange={handleCameraActiveChange}
          />

          <TelemetryPanel
            primaryThreat={primaryThreat}
            currentGaze={currentGaze}
            dwellTimeMs={dwellTimeMs}
            headPose={headPose}
            inputMode={inputMode}
            isCvConnected={isCvConnected}
            isCarlaConnected={isCarlaConnected}
            irisRatio={irisRatio}
            onSimulateGaze={handleSimulateGaze}
          />
        </aside>
      </main>

      {/* Empirical HCI Study Suite Orchestrator */}
      <StudyOrchestrator
        isOpen={isOrchestratorOpen}
        onClose={() => {
          setIsOrchestratorOpen(false);
          setStudyVisualMode('OFF');
          setStudyMirrorClicksDisabled(false);
          setPersistentFeedback(null);
          setStudyTrialProgress(null);
          setStudyControlsAtBottom(false);
          setMirrorInputNonce(null);
        }}
        initialPasscode={initialQuery.passcode}
        initialParticipantId={initialQuery.pid}
        audioEngine={audioEngine}
        gameWindowRef={gameWindowRef}
        currentGaze={currentGaze}
        volume={volume}
        onVolumeChange={handleVolumeChange}
        onSimulateGaze={handleSimulateGaze}
        onAudioActiveChange={setIsAudioActive}
        onStudyVisualModeChange={setStudyVisualMode}
        onDisableMirrorClicksChange={setStudyMirrorClicksDisabled}
        onPersistentFeedbackChange={setPersistentFeedback}
        onStudyTrialProgressChange={setStudyTrialProgress}
        onStudyControlsAtBottomChange={setStudyControlsAtBottom}
        mirrorInputNonce={mirrorInputNonce}
      />

      {/* Researcher Analytics & Excel Export Portal */}
      <AdminDashboard
        isOpen={isAdminOpen}
        onClose={() => setIsAdminOpen(false)}
      />
    </div>
  );
};
