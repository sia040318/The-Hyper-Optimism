import { PanningModel, SoundType, AudioEngineConfig } from '../types/audio';
import { ThreatObstacle, ProxyTarget } from '../types/threats';
import { GazeZone, HeadPose } from '../types/gaze';
import { createThreat } from '../utils/threatScenarios';

export type StudyAudioMode =
  | 'MONO_BASELINE'
  | 'STEREO_BASELINE'
  | 'SPATIAL_3D'
  | 'TRADITIONAL_PERSISTENT'
  | 'STEREO_PERSISTENT'
  | 'SPATIAL_3D_PERSISTENT'
  | 'GAZE_CONTINGENT_3D'
  | null;

export class SpatialAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private alertInput: GainNode | null = null;
  private spatialBusGain: GainNode | null = null;
  private stereoBusGain: GainNode | null = null;
  private stereoPanner: StereoPannerNode | null = null;
  private panner: PannerNode | null = null;
  private pinnaRearBodyFilter: BiquadFilterNode | null = null;
  private pinnaPresenceFilter: BiquadFilterNode | null = null;
  private pinnaNotchFilter: BiquadFilterNode | null = null;
  private pinnaRearShelf: BiquadFilterNode | null = null;
  private earlyLowpass: BiquadFilterNode | null = null;
  private earlySplitter: ChannelSplitterNode | null = null;
  private earlyDelayLeft: DelayNode | null = null;
  private earlyDelayRight: DelayNode | null = null;
  private earlyMerger: ChannelMergerNode | null = null;
  private earlyReflectionGain: GainNode | null = null;
  private transientNoiseBuffer: AudioBuffer | null = null;

  // Ambient nodes
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private noiseFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;

  // Configuration
  private config: AudioEngineConfig = {
    panningModel: 'HRTF',
    soundType: 'chime',
    masterVolume: 0.8,
    isMuted: false
  };
  private simulatorPanningModel: PanningModel = 'HRTF';

  // State
  private isAudioActive = false;
  private isThreatAlertsSuspended = false;
  private pulseTimer: number | null = null;
  private currentThreat: ThreatObstacle | null = null;
  private isGazeCancelled = false;
  private currentGazeZone: GazeZone = 'CENTER';
  private currentHeadPose: HeadPose = { pitch: 0, yaw: 0, roll: 0 };
  private lastSourceAzimuthDeg = 0;
  private testDirectionHoldUntil = 0;
  private studyTrialToken = 0;
  private lastAmbientSpeed = -1;

  // Empirical Study Mode State
  private studyAudioMode: StudyAudioMode = null;
  private isStudyTrialActive = false;
  private beepPulseCount = 0;

  // Closed-loop latch state so checking a mirror silences that threat even after returning gaze to road
  private acknowledgedThreatIds: Set<string> = new Set();
  private latchedTarget: ProxyTarget | null = null;
  private latchedUntilTimestamp = 0;

  constructor() { }

  public async init(): Promise<boolean> {
    if (this.ctx && this.ctx.state !== 'closed') {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return true;
    }

    const AudioContextClass =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioContextClass({ latencyHint: 'interactive' });
    // Trigger resume synchronously inside the user gesture (required by macOS Safari)
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }

    // Master Gain
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.setValueAtTime(this.config.masterVolume, this.ctx.currentTime);
    this.masterGain.connect(this.ctx.destination);

    // Pre-generate crisp broadband onset buffer for pinna/HRTF localization
    const transientLen = Math.max(1, Math.floor(this.ctx.sampleRate * 0.08));
    this.transientNoiseBuffer = this.ctx.createBuffer(1, transientLen, this.ctx.sampleRate);
    const transientData = this.transientNoiseBuffer.getChannelData(0);
    for (let i = 0; i < transientLen; i++) {
      transientData[i] = Math.random() * 2 - 1;
    }

    // Setup Listener at Driver's Head
    this.setupListener();

    // Setup Damped Cabin Early Reflections Bus (anchors 3D sound outside the skull)
    this.setupEarlyReflections();

    // Create dual-bus spatial graph (3D HRTF + Pinna vs. Mono/Stereo ILD)
    this.createPannerNode();

    // Sync listener head pose, routing gains, and current threat immediately after init
    this.syncRoutingGains(true);
    this.updateHeadOrientation(this.currentHeadPose, true);
    if (this.currentThreat) {
      this.updateSpatialPosition(
        this.currentThreat.x,
        this.currentThreat.y,
        this.currentThreat.azimuth,
        true
      );
    }

    return true;
  }

  public async ensureReadyWithoutAmbient(): Promise<boolean> {
    const initialized = await this.init();
    if (!initialized) return false;
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.config.masterVolume, this.ctx.currentTime);
    }
    this.isAudioActive = true;
    return true;
  }

  public setAmbientEnabled(enabled: boolean) {
    if (enabled) {
      if (!this.engineOsc1) {
        this.startAmbient();
      }
    } else {
      this.stopAmbient();
    }
  }

  public async start(): Promise<boolean> {
    const initialized = await this.init();
    if (!initialized) return false;

    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.config.masterVolume, this.ctx.currentTime);
    }
    this.isAudioActive = true;
    this.startAmbient();
    this.startPulseScheduler();
    return true;
  }

  public stop() {
    this.isAudioActive = false;
    this.stopPulseScheduler();
    this.stopAmbient();
    if (this.masterGain && this.ctx) {
      const t = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(t);
      this.masterGain.gain.setTargetAtTime(0, t, 0.015);
    }
  }

  public startAmbient() {
    if (!this.ctx || !this.masterGain) return;
    this.stopAmbient();

    const t = this.ctx.currentTime;
    const inStudy = this.studyAudioMode !== null;
    const targetEngineGain = inStudy ? 0.014 : 0.024;
    const targetNoiseGain = inStudy ? 0.010 : 0.018;

    // Engine: warm triangle fundamental (38 Hz) + subtle second harmonic (76 Hz) through 150 Hz lowpass
    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'triangle';
    this.engineOsc1.frequency.setValueAtTime(38, t);

    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'sawtooth';
    this.engineOsc2.frequency.setValueAtTime(76, t);

    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.setValueAtTime(150, t);

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.setValueAtTime(0.0001, t);
    this.engineGain.gain.exponentialRampToValueAtTime(targetEngineGain, t + 0.15);

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOsc1.start(t);
    this.engineOsc2.start(t);

    // Road/wind noise: gentle low-passed cabin bed that will not mask high-frequency spatial cues
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    this.noiseSource = this.ctx.createBufferSource();
    this.noiseSource.buffer = noiseBuffer;
    this.noiseSource.loop = true;

    this.noiseFilter = this.ctx.createBiquadFilter();
    this.noiseFilter.type = 'lowpass';
    this.noiseFilter.frequency.setValueAtTime(320, t);

    this.noiseGain = this.ctx.createGain();
    this.noiseGain.gain.setValueAtTime(0.0001, t);
    this.noiseGain.gain.exponentialRampToValueAtTime(targetNoiseGain, t + 0.15);

    this.noiseSource.connect(this.noiseFilter);
    this.noiseFilter.connect(this.noiseGain);
    this.noiseGain.connect(this.masterGain);

    this.noiseSource.start(t);
    this.lastAmbientSpeed = -1;
  }

  public setAmbientSpeed(kmh: number) {
    if (!this.ctx || !this.engineOsc1) return;
    const speed = Math.max(0, Math.min(180, kmh));
    if (this.lastAmbientSpeed >= 0 && Math.abs(speed - this.lastAmbientSpeed) < 0.5) {
      return;
    }
    this.lastAmbientSpeed = speed;

    const t = this.ctx.currentTime;
    const inStudy = this.studyAudioMode !== null;
    const enginePitch = 38 + speed * 0.42;

    this.engineOsc1.frequency.setTargetAtTime(enginePitch, t, 0.05);
    if (this.engineOsc2) {
      this.engineOsc2.frequency.setTargetAtTime(enginePitch * 2, t, 0.05);
    }
    if (this.noiseFilter) {
      this.noiseFilter.frequency.setTargetAtTime(320 + speed * 3.5, t, 0.05);
    }
    if (this.noiseGain) {
      const targetNoise = inStudy ? 0.008 + speed * 0.0001 : 0.016 + speed * 0.00022;
      this.noiseGain.gain.setTargetAtTime(targetNoise, t, 0.05);
    }
  }

  public stopAmbient() {
    const osc1 = this.engineOsc1;
    const osc2 = this.engineOsc2;
    const engFilter = this.engineFilter;
    const engGain = this.engineGain;
    const nSrc = this.noiseSource;
    const nFilter = this.noiseFilter;
    const nGain = this.noiseGain;

    this.engineOsc1 = null;
    this.engineOsc2 = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.noiseSource = null;
    this.noiseFilter = null;
    this.noiseGain = null;
    this.lastAmbientSpeed = -1;

    if (!this.ctx) return;
    const t = this.ctx.currentTime;

    if (engGain) {
      try {
        const cur = Math.max(0.0001, engGain.gain.value);
        engGain.gain.cancelScheduledValues(t);
        engGain.gain.setValueAtTime(cur, t);
        engGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      } catch { }
    }
    if (nGain) {
      try {
        const cur = Math.max(0.0001, nGain.gain.value);
        nGain.gain.cancelScheduledValues(t);
        nGain.gain.setValueAtTime(cur, t);
        nGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      } catch { }
    }

    if (osc1 || osc2 || engFilter || engGain || nSrc || nFilter || nGain) {
      window.setTimeout(() => {
        if (osc1) {
          try { osc1.stop(); osc1.disconnect(); } catch { }
        }
        if (osc2) {
          try { osc2.stop(); osc2.disconnect(); } catch { }
        }
        if (engFilter) {
          try { engFilter.disconnect(); } catch { }
        }
        if (engGain) {
          try { engGain.disconnect(); } catch { }
        }
        if (nSrc) {
          try { nSrc.stop(); nSrc.disconnect(); } catch { }
        }
        if (nFilter) {
          try { nFilter.disconnect(); } catch { }
        }
        if (nGain) {
          try { nGain.disconnect(); } catch { }
        }
      }, 130);
    }
  }

  public toggleAudio(): boolean {
    if (this.isAudioActive) {
      this.stop();
      return false;
    } else {
      this.start();
      return true;
    }
  }

  public setThreatAlertsSuspended(suspended: boolean) {
    this.isThreatAlertsSuspended = suspended;
  }

  public getThreatAlertsSuspended(): boolean {
    return this.isThreatAlertsSuspended;
  }

  public resetAcknowledgments() {
    this.acknowledgedThreatIds.clear();
    this.latchedTarget = null;
    this.latchedUntilTimestamp = 0;
    this.isGazeCancelled = false;
    this.evaluateGazeCancellation();
  }

  private setupListener() {
    if (!this.ctx) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;

    if (l.positionX) {
      l.positionX.setValueAtTime(0, t);
      l.positionY.setValueAtTime(1.2, t);
      l.positionZ.setValueAtTime(0, t);
      l.forwardX.setValueAtTime(0, t);
      l.forwardY.setValueAtTime(0, t);
      l.forwardZ.setValueAtTime(-1, t);
      l.upX.setValueAtTime(0, t);
      l.upY.setValueAtTime(1, t);
      l.upZ.setValueAtTime(0, t);
    } else {
      l.setPosition(0, 1.2, 0);
      l.setOrientation(0, 0, -1, 0, 1, 0);
    }
  }

  private isSpatial3DActive(): boolean {
    if (
      this.studyAudioMode === 'MONO_BASELINE' ||
      this.studyAudioMode === 'STEREO_BASELINE' ||
      this.studyAudioMode === 'TRADITIONAL_PERSISTENT' ||
      this.studyAudioMode === 'STEREO_PERSISTENT'
    ) {
      return false;
    }
    if (
      this.studyAudioMode === 'SPATIAL_3D' ||
      this.studyAudioMode === 'SPATIAL_3D_PERSISTENT' ||
      this.studyAudioMode === 'GAZE_CONTINGENT_3D'
    ) {
      return true;
    }
    return this.config.panningModel === 'HRTF';
  }

  private getEffectiveHeadYawDeg(): number {
    const raw = this.currentHeadPose.yaw;
    if (Math.abs(raw) <= 2.5) return 0;
    const adjusted = (raw - Math.sign(raw) * 2.5) * 1.25;
    return Math.max(-75, Math.min(75, adjusted));
  }

  /**
   * Dynamically compensates listener orientation based on driver's head yaw and pitch.
   * Anchors virtual cockpit sound sources in world space during 3D HRTF / demo modes.
   */
  public updateHeadOrientation(headPose: HeadPose, immediate = false) {
    this.currentHeadPose = headPose;
    if (!this.ctx) return;
    const l = this.ctx.listener;
    const t = this.ctx.currentTime;

    // Non-3D modes (Mono, Stereo ILD, Traditional Persistent) keep listener fixed forward
    // so head rotation does not introduce 3D HRTF cues.
    if (!this.isSpatial3DActive()) {
      if (l.forwardX) {
        if (immediate) {
          l.forwardX.cancelScheduledValues(t);
          l.forwardY.cancelScheduledValues(t);
          l.forwardZ.cancelScheduledValues(t);
          l.upX.cancelScheduledValues(t);
          l.upY.cancelScheduledValues(t);
          l.upZ.cancelScheduledValues(t);
          l.forwardX.setValueAtTime(0, t);
          l.forwardY.setValueAtTime(0, t);
          l.forwardZ.setValueAtTime(-1, t);
          l.upX.setValueAtTime(0, t);
          l.upY.setValueAtTime(1, t);
          l.upZ.setValueAtTime(0, t);
        } else {
          l.forwardX.setTargetAtTime(0, t, 0.03);
          l.forwardY.setTargetAtTime(0, t, 0.03);
          l.forwardZ.setTargetAtTime(-1, t, 0.03);
          l.upX.setTargetAtTime(0, t, 0.03);
          l.upY.setTargetAtTime(1, t, 0.03);
          l.upZ.setTargetAtTime(0, t, 0.03);
        }
      } else {
        l.setOrientation(0, 0, -1, 0, 1, 0);
      }
      return;
    }

    const effectiveYawDeg = this.getEffectiveHeadYawDeg();
    const yawRad = (effectiveYawDeg * Math.PI) / 180.0;
    const pitchRad = (Math.max(-35, Math.min(35, headPose.pitch)) * Math.PI) / 180.0;

    // Compute rotated forward vector and orthogonal up vector in Web Audio (Facing -Z initially)
    const fx = Math.sin(yawRad) * Math.cos(pitchRad);
    const fy = Math.sin(pitchRad);
    const fz = -Math.cos(yawRad) * Math.cos(pitchRad);

    const ux = -Math.sin(yawRad) * Math.sin(pitchRad);
    const uy = Math.cos(pitchRad);
    const uz = Math.cos(yawRad) * Math.sin(pitchRad);

    if (l.forwardX) {
      if (immediate) {
        l.forwardX.cancelScheduledValues(t);
        l.forwardY.cancelScheduledValues(t);
        l.forwardZ.cancelScheduledValues(t);
        l.upX.cancelScheduledValues(t);
        l.upY.cancelScheduledValues(t);
        l.upZ.cancelScheduledValues(t);
        l.forwardX.setValueAtTime(fx, t);
        l.forwardY.setValueAtTime(fy, t);
        l.forwardZ.setValueAtTime(fz, t);
        l.upX.setValueAtTime(ux, t);
        l.upY.setValueAtTime(uy, t);
        l.upZ.setValueAtTime(uz, t);
      } else {
        l.forwardX.setTargetAtTime(fx, t, 0.035);
        l.forwardY.setTargetAtTime(fy, t, 0.035);
        l.forwardZ.setTargetAtTime(fz, t, 0.035);
        l.upX.setTargetAtTime(ux, t, 0.035);
        l.upY.setTargetAtTime(uy, t, 0.035);
        l.upZ.setTargetAtTime(uz, t, 0.035);
      }
    } else {
      l.setOrientation(fx, fy, fz, ux, uy, uz);
    }

    this.updatePinnaFilter(
      this.currentThreat ? this.currentThreat.azimuth : this.lastSourceAzimuthDeg,
      immediate
    );
  }

  private updatePinnaFilter(sourceAzimuthDeg: number, immediate = false) {
    if (
      !this.ctx ||
      !this.pinnaRearBodyFilter ||
      !this.pinnaPresenceFilter ||
      !this.pinnaNotchFilter ||
      !this.pinnaRearShelf
    ) {
      return;
    }
    const t = this.ctx.currentTime;

    const setFilterGain = (node: BiquadFilterNode, targetGain: number) => {
      if (immediate) {
        node.gain.cancelScheduledValues(t);
        node.gain.setValueAtTime(targetGain, t);
      } else {
        node.gain.setTargetAtTime(targetGain, t, 0.04);
      }
    };

    if (!this.isSpatial3DActive()) {
      setFilterGain(this.pinnaRearBodyFilter, 0);
      setFilterGain(this.pinnaPresenceFilter, 0);
      setFilterGain(this.pinnaNotchFilter, 0);
      setFilterGain(this.pinnaRearShelf, 0);
      return;
    }

    // Continuous cosine-weighted Blauert / Pinna front-back spectral & cabin-reflection shaping:
    // Front (0 deg): dry direct path, -1.5 dB @ 1.05 kHz, +5.0 dB @ 3.8 kHz presence, +3.0 dB @ 6.8 kHz, +2.5 dB shelf
    // Side (+/-90 deg): neutral spectral profile, moderate cabin reflections (0.08)
    // Rear (180 deg): Blauert rear band (+3.5 dB @ 1.05 kHz), -6.0 dB @ 3.8 kHz, -14.0 dB pinna notch @ 6.8 kHz, -10.5 dB shelf >= 2.2 kHz, rear cabin reflection (0.17)
    const effectiveYawDeg = this.getEffectiveHeadYawDeg();
    const relAz = ((sourceAzimuthDeg - effectiveYawDeg + 540) % 360) - 180;
    const relRad = (relAz * Math.PI) / 180.0;
    const frontness = Math.cos(relRad);
    const frontWeight = Math.max(0, frontness);
    const rearWeight = Math.pow(Math.max(0, -frontness), 1.25);

    const rearBodyGain = -1.5 * frontWeight + 3.5 * rearWeight;
    const presenceGain = 0.5 + frontWeight * 4.5 - rearWeight * 6.5;
    const notchGain = frontWeight * 3.0 - rearWeight * 14.0;
    const shelfGain = frontWeight * 2.5 - rearWeight * 10.5;

    setFilterGain(this.pinnaRearBodyFilter, rearBodyGain);
    setFilterGain(this.pinnaPresenceFilter, presenceGain);
    setFilterGain(this.pinnaNotchFilter, notchGain);
    setFilterGain(this.pinnaRearShelf, shelfGain);

    // Physically-grounded direct-to-reverberant ratio: crisp/dry in front, deeper cabin bounce behind
    if (this.earlyReflectionGain) {
      const targetRefl = 0.08 - frontWeight * 0.04 + rearWeight * 0.09;
      if (immediate) {
        this.earlyReflectionGain.gain.cancelScheduledValues(t);
        this.earlyReflectionGain.gain.setValueAtTime(targetRefl, t);
      } else {
        this.earlyReflectionGain.gain.setTargetAtTime(targetRefl, t, 0.04);
      }
    }
  }

  private setupEarlyReflections() {
    if (!this.ctx || !this.masterGain) return;
    this.earlyReflectionGain = this.ctx.createGain();
    this.earlyReflectionGain.gain.setValueAtTime(this.isSpatial3DActive() ? 0.09 : 0, this.ctx.currentTime);

    this.earlyLowpass = this.ctx.createBiquadFilter();
    this.earlyLowpass.type = 'lowpass';
    this.earlyLowpass.frequency.setValueAtTime(1800, this.ctx.currentTime);

    this.earlySplitter = this.ctx.createChannelSplitter(2);
    this.earlyDelayLeft = this.ctx.createDelay(0.1);
    this.earlyDelayLeft.delayTime.setValueAtTime(0.011, this.ctx.currentTime);
    this.earlyDelayRight = this.ctx.createDelay(0.1);
    this.earlyDelayRight.delayTime.setValueAtTime(0.016, this.ctx.currentTime);
    this.earlyMerger = this.ctx.createChannelMerger(2);

    this.earlyLowpass.connect(this.earlySplitter);
    this.earlySplitter.connect(this.earlyDelayLeft, 0);
    this.earlySplitter.connect(this.earlyDelayRight, 1);
    this.earlyDelayLeft.connect(this.earlyMerger, 0, 1);
    this.earlyDelayRight.connect(this.earlyMerger, 0, 0);
    this.earlyMerger.connect(this.earlyReflectionGain);
    this.earlyReflectionGain.connect(this.masterGain);
  }

  public createPannerNode() {
    if (!this.ctx || !this.masterGain) return;

    const nodesToDisconnect: Array<AudioNode | null> = [
      this.alertInput,
      this.spatialBusGain,
      this.stereoBusGain,
      this.stereoPanner,
      this.pinnaRearBodyFilter,
      this.pinnaPresenceFilter,
      this.pinnaNotchFilter,
      this.pinnaRearShelf,
      this.panner
    ];
    nodesToDisconnect.forEach((n) => {
      if (n) {
        try { n.disconnect(); } catch { }
      }
    });

    const t = this.ctx.currentTime;

    this.alertInput = this.ctx.createGain();
    this.alertInput.gain.setValueAtTime(1.0, t);

    // 3D Spatial HRTF Bus
    this.spatialBusGain = this.ctx.createGain();
    this.spatialBusGain.gain.setValueAtTime(this.isSpatial3DActive() ? 1.0 : 0.0, t);

    this.pinnaRearBodyFilter = this.ctx.createBiquadFilter();
    this.pinnaRearBodyFilter.type = 'peaking';
    this.pinnaRearBodyFilter.frequency.setValueAtTime(1050, t);
    this.pinnaRearBodyFilter.Q.setValueAtTime(1.1, t);
    this.pinnaRearBodyFilter.gain.setValueAtTime(0, t);

    this.pinnaPresenceFilter = this.ctx.createBiquadFilter();
    this.pinnaPresenceFilter.type = 'peaking';
    this.pinnaPresenceFilter.frequency.setValueAtTime(3800, t);
    this.pinnaPresenceFilter.Q.setValueAtTime(1.1, t);
    this.pinnaPresenceFilter.gain.setValueAtTime(0, t);

    this.pinnaNotchFilter = this.ctx.createBiquadFilter();
    this.pinnaNotchFilter.type = 'peaking';
    this.pinnaNotchFilter.frequency.setValueAtTime(6800, t);
    this.pinnaNotchFilter.Q.setValueAtTime(2.0, t);
    this.pinnaNotchFilter.gain.setValueAtTime(0, t);

    this.pinnaRearShelf = this.ctx.createBiquadFilter();
    this.pinnaRearShelf.type = 'highshelf';
    this.pinnaRearShelf.frequency.setValueAtTime(2200, t);
    this.pinnaRearShelf.gain.setValueAtTime(0, t);

    this.panner = this.ctx.createPanner();
    this.panner.panningModel = 'HRTF';
    this.panner.distanceModel = 'inverse';
    this.panner.refDistance = 2.5;
    this.panner.maxDistance = 60.0;
    this.panner.rolloffFactor = 0.75;
    this.panner.coneInnerAngle = 360;

    this.alertInput.connect(this.spatialBusGain);
    this.spatialBusGain.connect(this.pinnaRearBodyFilter);
    this.pinnaRearBodyFilter.connect(this.pinnaPresenceFilter);
    this.pinnaPresenceFilter.connect(this.pinnaNotchFilter);
    this.pinnaNotchFilter.connect(this.pinnaRearShelf);
    this.pinnaRearShelf.connect(this.panner);
    this.panner.connect(this.masterGain);

    if (this.earlyLowpass) {
      this.panner.connect(this.earlyLowpass);
    }

    // 2D Mono / Stereo ILD Bus (pure StereoPannerNode, zero HRTF / pinna / reflections)
    this.stereoBusGain = this.ctx.createGain();
    this.stereoBusGain.gain.setValueAtTime(this.isSpatial3DActive() ? 0.0 : 0.83, t);

    this.stereoPanner = this.ctx.createStereoPanner();
    this.stereoPanner.pan.setValueAtTime(0, t);

    this.alertInput.connect(this.stereoBusGain);
    this.stereoBusGain.connect(this.stereoPanner);
    this.stereoPanner.connect(this.masterGain);
  }

  private syncRoutingGains(immediate = false, distanceMeters = 3.2) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const is3D = this.isSpatial3DActive();

    const spatialTarget = is3D ? 1.0 : 0.0;
    let stereoTarget = 0.0;
    if (!is3D) {
      if (this.studyAudioMode !== null) {
        // Exact loudness match to r=3.2m on the HRTF inverse-distance curve (2.5 / (2.5 + 0.75 * 0.7) = 0.826)
        stereoTarget = 0.83;
      } else {
        const clampedDist = Math.max(2.5, distanceMeters);
        const atten = 2.5 / (2.5 + 0.75 * (clampedDist - 2.5));
        stereoTarget = Math.max(0.22, Math.min(1.0, atten));
      }
    }
    const reflTarget = is3D ? 0.09 : 0.0;

    const applyGain = (node: GainNode | null, val: number) => {
      if (!node) return;
      if (immediate) {
        node.gain.cancelScheduledValues(t);
        node.gain.setValueAtTime(val, t);
      } else {
        node.gain.setTargetAtTime(val, t, 0.015);
      }
    };

    applyGain(this.spatialBusGain, spatialTarget);
    applyGain(this.stereoBusGain, stereoTarget);
    applyGain(this.earlyReflectionGain, reflTarget);
  }

  private getProxyStudyCoords(target: ProxyTarget): { x: number; y: number; elevationY: number; az: number } {
    switch (target) {
      case 'LEFT_MIRROR':
        return { x: -3.18, y: -0.35, elevationY: 1.15, az: -96.3 };
      case 'RIGHT_MIRROR':
        return { x: 3.18, y: -0.35, elevationY: 1.15, az: 96.3 };
      case 'REAR_MIRROR':
        return { x: 0.0, y: -3.7, elevationY: 1.62, az: 180 };
      case 'FRONT_WINDSHIELD':
      default:
        return { x: 0.0, y: 2.7, elevationY: 1.18, az: 0 };
    }
  }

  public updateSpatialPosition(
    xVeh: number,
    yVeh: number,
    azimuthDeg: number,
    immediate = false,
    elevationY?: number
  ) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.lastSourceAzimuthDeg = azimuthDeg;

    const dist = Math.sqrt(xVeh * xVeh + yVeh * yVeh);
    this.syncRoutingGains(immediate, dist);

    // Non-3D Modes: route through pure StereoPannerNode (zero HRTF/pinna/reflections)
    if (!this.isSpatial3DActive()) {
      if (this.stereoPanner) {
        let targetPan = 0;
        if (
          this.studyAudioMode === 'MONO_BASELINE' ||
          this.studyAudioMode === 'TRADITIONAL_PERSISTENT'
        ) {
          // Non-spatial center dashboard buzzer (industry baseline ADAS)
          targetPan = 0;
        } else {
          const azRad = (azimuthDeg * Math.PI) / 180.0;
          const maxPan =
            this.studyAudioMode === 'STEREO_BASELINE' ||
            this.studyAudioMode === 'STEREO_PERSISTENT'
              ? 0.92
              : 0.95;
          targetPan = Math.max(-maxPan, Math.min(maxPan, Math.sin(azRad)));
        }

        if (immediate) {
          this.stereoPanner.pan.cancelScheduledValues(t);
          this.stereoPanner.pan.setValueAtTime(targetPan, t);
        } else {
          this.stereoPanner.pan.setTargetAtTime(targetPan, t, 0.025);
        }
      }
      this.updatePinnaFilter(azimuthDeg, true);
      return;
    }

    // Full 3D Spatial Mode (SPATIAL_3D, GAZE_CONTINGENT_3D, or Simulator HRTF 3D):
    // Vehicle: X=Lateral (Right+), Y=Longitudinal (Forward+)
    // Audio:   X=Right(+), Y=Up(+), Z=Behind(+) / Forward(-)
    if (this.panner) {
      const audioX = xVeh;
      const audioY = elevationY ?? (Math.abs(azimuthDeg) > 135 ? 1.65 : 1.18);
      const audioZ = -yVeh;

      if (this.panner.positionX) {
        if (immediate) {
          this.panner.positionX.cancelScheduledValues(t);
          this.panner.positionY.cancelScheduledValues(t);
          this.panner.positionZ.cancelScheduledValues(t);
          this.panner.positionX.setValueAtTime(audioX, t);
          this.panner.positionY.setValueAtTime(audioY, t);
          this.panner.positionZ.setValueAtTime(audioZ, t);
        } else {
          this.panner.positionX.setTargetAtTime(audioX, t, 0.03);
          this.panner.positionY.setTargetAtTime(audioY, t, 0.03);
          this.panner.positionZ.setTargetAtTime(audioZ, t, 0.03);
        }
      } else {
        this.panner.setPosition(audioX, audioY, audioZ);
      }
    }

    this.updatePinnaFilter(azimuthDeg, immediate);
  }

  public setThreat(threat: ThreatObstacle | null, immediate = false) {
    if (!immediate && performance.now() < this.testDirectionHoldUntil) {
      return;
    }
    this.currentThreat = threat;
    if (threat) {
      this.updateSpatialPosition(threat.x, threat.y, threat.azimuth, immediate);
      this.evaluateGazeCancellation();
    } else {
      this.isGazeCancelled = false;
    }
  }

  public setGazeZone(zone: GazeZone) {
    this.currentGazeZone = zone;
    this.evaluateGazeCancellation();
  }

  private evaluateGazeCancellation() {
    if (!this.currentThreat) {
      this.isGazeCancelled = false;
      return;
    }

    // In non-gaze-cancelled conditions, gaze never silences the active alert
    if (
      this.studyAudioMode === 'MONO_BASELINE' ||
      this.studyAudioMode === 'STEREO_BASELINE' ||
      this.studyAudioMode === 'SPATIAL_3D' ||
      this.studyAudioMode === 'TRADITIONAL_PERSISTENT' ||
      this.studyAudioMode === 'STEREO_PERSISTENT' ||
      this.studyAudioMode === 'SPATIAL_3D_PERSISTENT'
    ) {
      this.isGazeCancelled = false;
      return;
    }

    const now = performance.now();
    const target = this.currentThreat.proxyTarget;
    const directMatch =
      (target === 'LEFT_MIRROR' && this.currentGazeZone === 'LEFT_MIRROR') ||
      (target === 'RIGHT_MIRROR' && this.currentGazeZone === 'RIGHT_MIRROR') ||
      (target === 'REAR_MIRROR' && this.currentGazeZone === 'REAR_MIRROR');

    if (directMatch) {
      const wasCancelled = this.isGazeCancelled;
      this.isGazeCancelled = true;
      // Latch acknowledgment for this specific vehicle ID (or 4.5s for looping scenario)
      if (this.currentThreat.id.startsWith('car_') || this.currentThreat.id.startsWith('study_')) {
        this.acknowledgedThreatIds.add(this.currentThreat.id);
      }
      this.latchedTarget = target;
      this.latchedUntilTimestamp = now + 4500;

      if (!wasCancelled && this.isAudioActive && (!this.isThreatAlertsSuspended || this.isStudyTrialActive)) {
        this.playAcknowledgeEarcon();
      }
      return;
    }

    // Check if already latched for this vehicle or recent mirror check
    if (
      ((this.currentThreat.id.startsWith('car_') || this.currentThreat.id.startsWith('study_')) &&
        this.acknowledgedThreatIds.has(this.currentThreat.id)) ||
      (this.latchedTarget === target && now < this.latchedUntilTimestamp)
    ) {
      this.isGazeCancelled = true;
      return;
    }

    this.isGazeCancelled = false;
  }

  /**
   * Subtle 2-note ascending confirmation chime when closed-loop gaze mutes an active threat
   */
  public playAcknowledgeEarcon() {
    if (!this.ctx || !this.masterGain || this.config.isMuted) return;
    try {
      const t = this.ctx.currentTime;
      const notes = [1046.5, 1567.98]; // C6 -> G6 pleasant confirmation
      notes.forEach((freq, idx) => {
        const osc = this.ctx!.createOscillator();
        const gain = this.ctx!.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t + idx * 0.055);

        gain.gain.setValueAtTime(0.0001, t + idx * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.12, t + idx * 0.055 + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.055 + 0.14);

        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch { }
        };
        osc.start(t + idx * 0.055);
        osc.stop(t + idx * 0.055 + 0.15);
      });
    } catch { }
  }

  /**
   * Ultra-short (14 ms) non-tonal tactile UI tick for persistent-alarm input receipt.
   * Bypasses alertInput, spatial/stereo buses, and never increments beepPulseCount.
   */
  public playInputAckTick(): void {
    if (!this.ctx || !this.masterGain || this.config.isMuted) return;
    if (!this.transientNoiseBuffer) return;
    try {
      const t = this.ctx.currentTime;
      const src = this.ctx.createBufferSource();
      src.buffer = this.transientNoiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1800, t);
      filter.Q.setValueAtTime(2.2, t);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.11, t + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.014);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);

      src.onended = () => {
        try {
          src.disconnect();
          filter.disconnect();
          gain.disconnect();
        } catch { }
      };

      src.start(t);
      src.stop(t + 0.016);
    } catch { }
  }

  private startPulseScheduler(skipImmediatePulse = false) {
    this.stopPulseScheduler();

    const loop = (fireNow: boolean) => {
      if (!this.isAudioActive) {
        this.pulseTimer = null;
        return;
      }

      this.evaluateGazeCancellation();

      if (
        fireNow &&
        this.ctx &&
        (!this.isThreatAlertsSuspended || this.isStudyTrialActive) &&
        !this.isGazeCancelled &&
        this.currentThreat
      ) {
        const dist = this.currentThreat.distance;
        if (dist <= 32.0) {
          this.playAlertPulse(dist);
        }
      }

      // Compute dynamic delay based on threat distance (ISO 15006 urgency)
      let nextDelayMs = 900;
      if (this.currentThreat) {
        if (this.studyAudioMode !== null) {
          // Hold pulse cadence constant (360ms) across ALL empirical study conditions so
          // acoustic pulse rate never confounds spatialization or gaze cancellation.
          nextDelayMs = 360;
        } else {
          const d = Math.max(2.0, Math.min(32.0, this.currentThreat.distance));
          // Exponential urgency curve: 32m -> 780ms; 3m -> 135ms
          const ratio = (d - 2.0) / 30.0;
          nextDelayMs = 135 + Math.pow(ratio, 1.45) * 645;
        }
      }

      if (this.isAudioActive) {
        this.pulseTimer = window.setTimeout(() => loop(true), nextDelayMs);
      } else {
        this.pulseTimer = null;
      }
    };

    loop(!skipImmediatePulse);
  }

  public stopPulseScheduler() {
    if (this.pulseTimer !== null) {
      clearTimeout(this.pulseTimer);
      this.pulseTimer = null;
    }
  }

  public playAlertPulse(distanceMeters = 10.0) {
    if (!this.ctx || !this.alertInput || this.config.isMuted) return;

    this.beepPulseCount += 1;
    const t = this.ctx.currentTime;
    const sound = this.config.soundType;

    // Hold pitch constant (1.0) across all empirical study conditions so frequency shifts never confound localization or UX
    const clampedDist = Math.max(2.0, Math.min(30.0, distanceMeters));
    const urgencyRatio = 1.0 - (clampedDist - 2.0) / 28.0; // 0.0 (far) to 1.0 (critical)
    const pitchMultiplier =
      this.studyAudioMode !== null ? 1.0 : 1.0 + urgencyRatio * 0.25;

    if (this.studyAudioMode === 'TRADITIONAL_PERSISTENT') {
      this.synthesizeTraditionalBeep(t);
    } else if (sound === 'chime') {
      this.synthesizeChime(t, pitchMultiplier);
    } else if (sound === 'click_train') {
      this.synthesizeClickTrain(t, pitchMultiplier);
    } else {
      this.synthesizeSine(t, pitchMultiplier);
    }
  }

  private synthesizeTraditionalBeep(t: number) {
    if (!this.ctx || !this.alertInput) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(980, t);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.19);

    osc.connect(gain);
    gain.connect(this.alertInput);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch { }
    };

    osc.start(t);
    osc.stop(t + 0.2);
  }

  private synthesizeChime(t: number, pitchMult = 1.0) {
    if (!this.ctx || !this.alertInput) return;

    // Rich harmonic blend reaching 7.9 kHz for KEMAR HRTF & Blauert pinna front/rear cue resolution
    // Identical source waveform across Mono, Stereo, and 3D study conditions for fair comparison.
    const freqs = [
      880 * pitchMult,
      1320 * pitchMult,
      2640 * pitchMult,
      3960 * pitchMult,
      5280 * pitchMult,
      6600 * pitchMult,
      7920 * pitchMult
    ];
    const gains = [0.18, 0.13, 0.11, 0.11, 0.095, 0.085, 0.065];
    const types: OscillatorType[] = ['triangle', 'triangle', 'triangle', 'sine', 'sine', 'sine', 'sine'];
    const decays = [0.135, 0.12, 0.105, 0.095, 0.085, 0.08, 0.07];

    freqs.forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();

      osc.type = types[idx];
      osc.frequency.setValueAtTime(freq, t);

      // Fast transient attack (3ms), crisp exponential decay
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(gains[idx], t + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + decays[idx]);

      osc.connect(gain);
      gain.connect(this.alertInput!);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch { }
      };

      osc.start(t);
      osc.stop(t + decays[idx] + 0.01);
    });

    // Crisp 42ms broadband shimmer burst (3.0 - 9.0 kHz) so ITD & Blauert pinna notches resolve cleanly
    if (this.transientNoiseBuffer) {
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = this.transientNoiseBuffer;

      const bandpass = this.ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.setValueAtTime(4800, t);
      bandpass.Q.setValueAtTime(0.62, t);

      const noiseEnv = this.ctx.createGain();
      noiseEnv.gain.setValueAtTime(0.0001, t);
      noiseEnv.gain.exponentialRampToValueAtTime(0.21, t + 0.0025);
      noiseEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.042);

      noiseSrc.connect(bandpass);
      bandpass.connect(noiseEnv);
      noiseEnv.connect(this.alertInput);
      noiseSrc.onended = () => {
        try {
          noiseSrc.disconnect();
          bandpass.disconnect();
          noiseEnv.disconnect();
        } catch { }
      };

      noiseSrc.start(t);
      noiseSrc.stop(t + 0.046);
    }
  }

  private synthesizeClickTrain(t: number, pitchMult = 1.0) {
    if (!this.ctx || !this.alertInput) return;

    // 3 rapid broadband clicks 22ms apart
    for (let i = 0; i < 3; i++) {
      const clickTime = t + i * 0.022;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'square';
      osc.frequency.setValueAtTime(1400 * pitchMult, clickTime);

      gain.gain.setValueAtTime(0.001, clickTime);
      gain.gain.exponentialRampToValueAtTime(0.24, clickTime + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.001, clickTime + 0.015);

      osc.connect(gain);
      gain.connect(this.alertInput);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch { }
      };

      osc.start(clickTime);
      osc.stop(clickTime + 0.018);
    }
  }

  private synthesizeSine(t: number, pitchMult = 1.0) {
    if (!this.ctx || !this.alertInput) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1000 * pitchMult, t);

    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(0.3, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);

    osc.connect(gain);
    gain.connect(this.alertInput);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch { }
    };

    osc.start(t);
    osc.stop(t + 0.16);
  }

  /**
   * Plays an immediate single spatial cue toward a specific proxy direction (for direction test buttons)
   */
  public testDirection(target: ProxyTarget) {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setValueAtTime(this.config.masterVolume, this.ctx.currentTime);
    }
    const coords = this.getProxyStudyCoords(target);

    this.testDirectionHoldUntil = performance.now() + 350;
    this.updateHeadOrientation(this.currentHeadPose, true);
    this.updateSpatialPosition(coords.x, coords.y, coords.az, true, coords.elevationY);
    this.playAlertPulse(8.0);
  }

  public setPanningModel(model: PanningModel) {
    this.config.panningModel = model;
    if (this.studyAudioMode === null) {
      this.simulatorPanningModel = model;
    }
    if (this.ctx) {
      this.syncRoutingGains(true);
      this.updateHeadOrientation(this.currentHeadPose, true);
      if (this.currentThreat) {
        this.updateSpatialPosition(
          this.currentThreat.x,
          this.currentThreat.y,
          this.currentThreat.azimuth,
          true
        );
      } else {
        this.updateSpatialPosition(0, 3.2, this.lastSourceAzimuthDeg, true);
      }
    }
  }

  public setSoundType(type: SoundType) {
    this.config.soundType = type;
  }

  public setMasterVolume(vol: number) {
    this.config.masterVolume = vol;
    if (this.masterGain && this.ctx && this.isAudioActive) {
      this.masterGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.05);
    }
  }

  public getConfig(): AudioEngineConfig {
    return { ...this.config };
  }

  public getIsActive(): boolean {
    return this.isAudioActive;
  }

  public getIsCancelled(): boolean {
    return this.isGazeCancelled;
  }

  // --- EMPIRICAL STUDY MODE CONTROLS ---

  public setStudyAudioMode(mode: StudyAudioMode) {
    this.studyAudioMode = mode;
    if (
      mode === 'MONO_BASELINE' ||
      mode === 'STEREO_BASELINE' ||
      mode === 'TRADITIONAL_PERSISTENT' ||
      mode === 'STEREO_PERSISTENT'
    ) {
      this.config.panningModel = 'equalpower';
    } else if (
      mode === 'SPATIAL_3D' ||
      mode === 'SPATIAL_3D_PERSISTENT' ||
      mode === 'GAZE_CONTINGENT_3D'
    ) {
      this.config.panningModel = 'HRTF';
    } else if (mode === null) {
      this.config.panningModel = this.simulatorPanningModel;
    }

    if (this.ctx) {
      const t = this.ctx.currentTime;
      this.syncRoutingGains(true);
      this.updateHeadOrientation(this.currentHeadPose, true);
      this.updatePinnaFilter(
        this.currentThreat ? this.currentThreat.azimuth : this.lastSourceAzimuthDeg,
        true
      );
      const inStudy = mode !== null;
      if (this.engineGain) {
        this.engineGain.gain.setTargetAtTime(inStudy ? 0.014 : 0.024, t, 0.08);
      }
      if (this.noiseGain) {
        this.noiseGain.gain.setTargetAtTime(inStudy ? 0.010 : 0.018, t, 0.08);
      }
    }

    this.evaluateGazeCancellation();
  }

  public getStudyAudioMode(): StudyAudioMode {
    return this.studyAudioMode;
  }

  public resetBeepPulseCount() {
    this.beepPulseCount = 0;
  }

  public getBeepPulseCount(): number {
    return this.beepPulseCount;
  }

  public async playStereoChannelTest(channel: 'LEFT' | 'RIGHT') {
    await this.init();
    if (!this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.masterGain.gain.setValueAtTime(this.config.masterVolume, this.ctx.currentTime);

    const t = this.ctx.currentTime;
    const stereoPanner = this.ctx.createStereoPanner();
    stereoPanner.pan.setValueAtTime(channel === 'LEFT' ? -1.0 : 1.0, t);

    const freqs = channel === 'LEFT' ? [659.25, 880] : [783.99, 1046.5];
    freqs.forEach((f, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t + idx * 0.12);
      gain.gain.setValueAtTime(0.0001, t + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.25, t + idx * 0.12 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.12 + 0.22);

      osc.connect(gain);
      gain.connect(stereoPanner);
      osc.start(t + idx * 0.12);
      osc.stop(t + idx * 0.12 + 0.24);
    });

    stereoPanner.connect(this.masterGain);
    setTimeout(() => {
      try {
        stereoPanner.disconnect();
      } catch { }
    }, 600);
  }

  public async triggerStudyTrialAlert(target: ProxyTarget, distanceMeters = 8.0): Promise<number> {
    const token = ++this.studyTrialToken;
    await this.ensureReadyWithoutAmbient();
    if (token !== this.studyTrialToken) return 0;

    this.resetAcknowledgments();
    this.resetBeepPulseCount();
    this.isStudyTrialActive = true;

    const coords = this.getProxyStudyCoords(target);
    const threat = createThreat(
      `study_${target}_${Date.now()}`,
      `Study Hazard (${target})`,
      coords.x,
      coords.y,
      0,
      0,
      true
    );
    threat.distance = distanceMeters;
    threat.azimuth = coords.az;
    threat.proxyTarget = target;

    this.updateHeadOrientation(this.currentHeadPose, true);
    this.currentThreat = threat;
    this.updateSpatialPosition(coords.x, coords.y, coords.az, true, coords.elevationY);
    this.evaluateGazeCancellation();

    // Fire t=0 onset pulse immediately and stamp exact audio onset time
    const onsetPerf = performance.now();
    this.playAlertPulse(distanceMeters);
    this.startPulseScheduler(true);
    return onsetPerf;
  }

  public stopStudyTrialAlert() {
    this.studyTrialToken += 1;
    this.isStudyTrialActive = false;
    this.currentThreat = null;
    this.isGazeCancelled = false;
    this.stopPulseScheduler();
  }

  public cleanup() {
    this.stop();
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close();
    }
  }
}
