import { FilesetResolver, FaceLandmarker, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GazeZone, HeadPose, GazeUpdateMessage, InBrowserVisionDiagnostics } from '../types/gaze';
import { STUDY_PARAMETERS } from '../config/studyConfig';

export type VisionGazeListener = (msg: GazeUpdateMessage) => void;

// Landmark indices corresponding to facial points
export const LANDMARK_INDICES = {
  noseTip: 1,
  chin: 152,
  forehead: 10,
  leftEyeOuter: 33,
  leftEyeInner: 133,
  rightEyeOuter: 263,
  rightEyeInner: 362,
  leftCheek: 234,
  rightCheek: 454,
  leftMouth: 61,
  rightMouth: 291
};

// Left and Right Iris landmark indices in MediaPipe 478-point mesh
export const IRIS_INDICES = {
  left: [468, 469, 470, 471, 472], // 468 is iris center
  right: [473, 474, 475, 476, 477] // 473 is iris center
};

/**
 * DirectionStabilizer:
 * Requires a candidate direction to remain stable for a configurable threshold
 * before confirming, preventing accidental triggers from quick eye saccades.
 */
export class DirectionStabilizer {
  private confirmationMs: number;
  private graceMs: number;
  private candidateZone: GazeZone = 'CENTER';
  private candidateStartedAt: number = performance.now();
  private lastMatchAt: number = performance.now();
  private confirmedZone: GazeZone = 'CENTER';
  private pendingZone: GazeZone | null = null;
  private pendingFrames = 0;

  constructor(confirmationMs = STUDY_PARAMETERS.gazeDwellConfirmationMs, graceMs = 120) {
    this.confirmationMs = confirmationMs;
    this.graceMs = graceMs;
  }

  public setConfirmationMs(ms: number) {
    this.confirmationMs = Math.max(50, ms);
  }

  public update(rawZone: GazeZone, now = performance.now()) {
    if (rawZone === this.candidateZone) {
      this.lastMatchAt = now;
      this.pendingZone = null;
      this.pendingFrames = 0;
    } else if (
      this.candidateZone !== 'CENTER' &&
      rawZone === 'CENTER' &&
      now - this.lastMatchAt < this.graceMs
    ) {
      // Hold candidate dwell across brief 1-3 frame jitter or micro-blinks
      this.pendingZone = null;
      this.pendingFrames = 0;
    } else {
      if (this.pendingZone === rawZone) {
        this.pendingFrames += 1;
      } else {
        this.pendingZone = rawZone;
        this.pendingFrames = 1;
      }

      const requiredFrames = rawZone === 'CENTER' ? 3 : 2;
      if (this.pendingFrames >= requiredFrames) {
        this.candidateZone = rawZone;
        this.candidateStartedAt = now;
        this.lastMatchAt = now;
        this.pendingZone = null;
        this.pendingFrames = 0;
      }
    }

    const elapsed = Math.max(0, now - this.candidateStartedAt);
    const dwellProgress = Math.min(1.0, elapsed / this.confirmationMs);
    const isConfirmed = elapsed >= this.confirmationMs;

    if (isConfirmed) {
      this.confirmedZone = this.candidateZone;
    }

    return {
      rawZone,
      candidateZone: this.candidateZone,
      confirmedZone: this.confirmedZone,
      elapsedMs: Math.round(elapsed),
      dwellProgress,
      isConfirmed
    };
  }

  public reset(zone: GazeZone = 'CENTER') {
    const now = performance.now();
    this.candidateZone = zone;
    this.confirmedZone = zone;
    this.candidateStartedAt = now;
    this.lastMatchAt = now;
    this.pendingZone = null;
    this.pendingFrames = 0;
  }

  public getConfirmedZone(): GazeZone {
    return this.confirmedZone;
  }

  public getCandidateZone(): GazeZone {
    return this.candidateZone;
  }
}

interface CalibrationSample {
  yaw: number;
  pitch: number;
  pitchNorm: number;
  iris: number | null;
  eyeHoriz: number;
  eyeUp: number;
}

function medianNumber(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export class InBrowserVisionService {
  private faceLandmarker: FaceLandmarker | null = null;
  private internalVideoEl: HTMLVideoElement | null = null;
  private previewVideoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private stabilizer = new DirectionStabilizer(STUDY_PARAMETERS.gazeDwellConfirmationMs, 120);
  private listeners: Set<VisionGazeListener> = new Set();

  private isRunning = false;
  private isInitializing = false;
  private fps = 0;
  private frameCount = 0;
  private fpsLastSample = performance.now();
  private animFrameId: number | null = null;

  // Smoothing buffers for head pose
  private smoothedYaw = 0;
  private smoothedPitch = 0;
  private smoothedRoll = 0;

  // Last detected landmarks for canvas drawing
  private lastLandmarks: NormalizedLandmark[] | null = null;
  private lastIrisRatio: number | null = null;
  private lastDiagnostics: InBrowserVisionDiagnostics | null = null;

  // Per-participant neutral gaze calibration offsets & rolling buffer
  private baselineIris = 0.50;
  private baselineYaw = 0;
  private baselinePitch = 0;
  private baselinePitchNorm = 0;
  private baselineEyeHoriz = 0;
  private baselineEyeUp = 0;
  private isCalibrated = false;
  private calibrationSamples: CalibrationSample[] = [];
  private lastEmittedPose: HeadPose = { pitch: 0, yaw: 0, roll: 0 };
  private smoothedIris: number | null = null;
  private smoothedPitchNorm = 0;
  private pitchSign = 1;
  private pitchSignChecked = false;
  private smoothedEyeHoriz = 0;
  private eyeHorizSign = 1;
  private eyeHorizSignChecked = false;
  private lastEyeUp = 0;
  private lastRawZone: GazeZone = 'CENTER';
  private lastFaceDetectedAt = performance.now();
  private lastConfirmedZoneHold: GazeZone = 'CENTER';
  private lastVideoTimestampMs = 0;
  private lastError: string | null = null;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';

  constructor() {}

  public getLastError(): string | null {
    return this.lastError;
  }

  public getActiveDelegate(): 'GPU' | 'CPU' {
    return this.activeDelegate;
  }

  /**
   * Initialize MediaPipe FaceLandmarker with automatic GPU -> CPU fallback
   * for macOS Safari, Apple Silicon WebGL quirks, and low-power laptops.
   */
  public async init(): Promise<boolean> {
    if (this.faceLandmarker) return true;
    if (this.isInitializing) return false;

    this.isInitializing = true;
    this.lastError = null;
    try {
      console.log('[InBrowserVision] Loading MediaPipe FilesetResolver...');
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm'
      );

      const modelAssetPath =
        'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

      const commonOptions = {
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        runningMode: 'VIDEO' as const,
        numFaces: 1,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5
      };

      try {
        console.log('[InBrowserVision] Creating FaceLandmarker (GPU)...');
        this.faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'GPU' },
          ...commonOptions
        });
        this.activeDelegate = 'GPU';
      } catch (gpuErr) {
        console.warn('[InBrowserVision] GPU delegate failed, falling back to CPU:', gpuErr);
        this.faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'CPU' },
          ...commonOptions
        });
        this.activeDelegate = 'CPU';
      }

      console.log(`[InBrowserVision] FaceLandmarker initialized (${this.activeDelegate})!`);
      this.isInitializing = false;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Face tracker failed to load (${msg}). Try Chrome or switch to Key / Click mode.`;
      console.error('[InBrowserVision] Failed to initialize FaceLandmarker:', err);
      this.isInitializing = false;
      return false;
    }
  }

  public getMediaStream(): MediaStream | null {
    return this.stream;
  }

  /**
   * Re-binds the active webcam MediaStream to a newly mounted <video> preview element
   * without restarting MediaPipe or touching the persistent internal inference <video>.
   */
  public attachVideoElement(videoElement: HTMLVideoElement): boolean {
    if (!this.stream || !this.isRunning) return false;
    this.previewVideoEl = videoElement;
    if (videoElement.srcObject !== this.stream) {
      videoElement.srcObject = this.stream;
    }
    videoElement.play().catch(() => {});
    return true;
  }

  public calibrateCenter(): { iris: number; yaw: number; pitch: number; eyeHoriz: number; eyeUp: number } {
    const samples = this.calibrationSamples;
    if (samples.length > 0) {
      const irisVals = samples.map((s) => s.iris).filter((v): v is number => v !== null);
      this.baselineIris = irisVals.length > 0 ? medianNumber(irisVals) : (this.smoothedIris ?? this.lastIrisRatio ?? 0.50);
      this.baselineYaw = medianNumber(samples.map((s) => s.yaw));
      this.baselinePitch = medianNumber(samples.map((s) => s.pitch));
      this.baselinePitchNorm = medianNumber(samples.map((s) => s.pitchNorm));
      this.baselineEyeHoriz = medianNumber(samples.map((s) => s.eyeHoriz));
      this.baselineEyeUp = medianNumber(samples.map((s) => s.eyeUp));
    } else {
      this.baselineIris = this.smoothedIris ?? this.lastIrisRatio ?? 0.50;
      this.baselineYaw = this.smoothedYaw;
      this.baselinePitch = this.smoothedPitch;
      this.baselinePitchNorm = this.smoothedPitchNorm;
      this.baselineEyeHoriz = this.smoothedEyeHoriz;
      this.baselineEyeUp = this.lastEyeUp;
    }

    this.isCalibrated = true;
    this.lastRawZone = 'CENTER';
    this.lastConfirmedZoneHold = 'CENTER';
    this.stabilizer.reset('CENTER');
    return {
      iris: this.baselineIris,
      yaw: this.baselineYaw,
      pitch: this.baselinePitch,
      eyeHoriz: this.baselineEyeHoriz,
      eyeUp: this.baselineEyeUp
    };
  }

  public resetCalibration() {
    this.baselineIris = 0.50;
    this.baselineYaw = 0;
    this.baselinePitch = 0;
    this.baselinePitchNorm = 0;
    this.baselineEyeHoriz = 0;
    this.baselineEyeUp = 0;
    this.isCalibrated = false;
    this.calibrationSamples = [];
    this.lastRawZone = 'CENTER';
    this.lastConfirmedZoneHold = 'CENTER';
    this.stabilizer.reset('CENTER');
  }

  public getCalibrationState() {
    return {
      isCalibrated: this.isCalibrated,
      baselineIris: this.baselineIris,
      baselineYaw: this.baselineYaw,
      baselinePitch: this.baselinePitch,
      baselineEyeHoriz: this.baselineEyeHoriz,
      baselineEyeUp: this.baselineEyeUp
    };
  }

  public resetStabilizer(zone: GazeZone = 'CENTER') {
    this.lastRawZone = zone;
    this.lastConfirmedZoneHold = zone;
    this.stabilizer.reset(zone);
  }

  private createInternalVideoElement(): HTMLVideoElement {
    const v = document.createElement('video');
    v.autoplay = true;
    v.playsInline = true;
    v.muted = true;
    v.setAttribute('playsinline', 'true');
    v.setAttribute('webkit-playsinline', 'true');
    v.setAttribute('muted', 'true');
    v.width = 640;
    v.height = 480;
    // Normal dimensions positioned off-viewport with opacity 1 so Safari never throttles decoding
    v.style.position = 'fixed';
    v.style.top = '0px';
    v.style.left = '-9999px';
    v.style.width = '160px';
    v.style.height = '120px';
    v.style.opacity = '1';
    v.style.pointerEvents = 'none';
    v.style.zIndex = '-1';
    document.body.appendChild(v);
    return v;
  }

  /**
   * Start camera and real-time inference loop on a persistent offscreen <video>.
   * Requests getUserMedia IMMEDIATELY inside the user gesture (critical for macOS Safari)
   * while MediaPipe WASM/model loads in parallel.
   */
  public async start(previewElement?: HTMLVideoElement): Promise<boolean> {
    if (this.isRunning && this.stream) {
      return previewElement ? this.attachVideoElement(previewElement) : true;
    }

    this.lastError = null;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.lastError =
        'Camera API unavailable (HTTPS required). Please open the HTTPS site in Chrome or Safari.';
      return false;
    }

    try {
      // Request camera immediately within click gesture while initializing MediaPipe in parallel
      const streamPromise = navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user'
        },
        audio: false
      });
      const initPromise = this.init();

      const stream = await streamPromise;
      this.stream = stream;

      const initialized = await initPromise;
      if (!initialized) {
        console.warn('[InBrowserVision] Cannot start: Landmarker initialization failed.');
        this.stop();
        return false;
      }

      this.internalVideoEl = this.createInternalVideoElement();
      this.internalVideoEl.srcObject = this.stream;
      await this.internalVideoEl.play();

      if (previewElement) {
        this.previewVideoEl = previewElement;
        previewElement.setAttribute('playsinline', 'true');
        previewElement.setAttribute('webkit-playsinline', 'true');
        previewElement.srcObject = this.stream;
        previewElement.play().catch(() => {});
      }

      this.isRunning = true;
      this.lastVideoTimestampMs = 0;
      this.lastFaceDetectedAt = performance.now();
      this.stabilizer.reset('CENTER');
      this.fpsLastSample = performance.now();
      this.frameCount = 0;

      // Start inference render loop
      this.loop();
      console.log(
        `[InBrowserVision] Camera tracking active (${this.activeDelegate}, persistent inference video)`
      );
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.lastError =
          'Camera permission blocked. On Mac, enable Camera for Chrome/Safari in System Settings → Privacy & Security → Camera, then reload.';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        this.lastError = 'No webcam found on this device. Switch to Key / Click mode above.';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        this.lastError =
          'Webcam is in use by another app (e.g. Zoom/FaceTime/another tab). Close it and retry.';
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = `Webcam failed to start (${msg}). Switch to Key / Click mode above to continue.`;
      }
      console.error('[InBrowserVision] Error opening webcam stream:', err);
      this.stop();
      return false;
    }
  }

  /**
   * Stop camera and inference loop
   */
  public stop() {
    this.isRunning = false;
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }

    if (this.internalVideoEl) {
      try {
        this.internalVideoEl.pause();
        this.internalVideoEl.srcObject = null;
        if (this.internalVideoEl.parentNode) {
          this.internalVideoEl.parentNode.removeChild(this.internalVideoEl);
        }
      } catch {}
      this.internalVideoEl = null;
    }

    if (this.previewVideoEl) {
      try {
        this.previewVideoEl.srcObject = null;
      } catch {}
      this.previewVideoEl = null;
    }

    this.lastLandmarks = null;
    this.lastIrisRatio = null;
    this.smoothedIris = null;
    this.smoothedPitchNorm = 0;
    this.pitchSign = 1;
    this.pitchSignChecked = false;
    this.smoothedEyeHoriz = 0;
    this.eyeHorizSign = 1;
    this.eyeHorizSignChecked = false;
    this.lastEyeUp = 0;
    this.lastRawZone = 'CENTER';
    this.lastConfirmedZoneHold = 'CENTER';
    this.lastEmittedPose = { pitch: 0, yaw: 0, roll: 0 };
    this.resetCalibration();
    console.log('[InBrowserVision] Camera tracking stopped.');
  }

  /**
   * Continuous processing loop tied to requestAnimationFrame
   */
  private loop = () => {
    if (!this.isRunning || !this.internalVideoEl || !this.faceLandmarker) return;

    const now = performance.now();
    const startTime = performance.now();

    // Check if persistent internal video is ready with non-zero dimensions (Safari guard)
    if (
      this.internalVideoEl.readyState >= 2 &&
      this.internalVideoEl.videoWidth > 0 &&
      this.internalVideoEl.videoHeight > 0 &&
      !this.internalVideoEl.paused &&
      !this.internalVideoEl.ended
    ) {
      // Calculate FPS
      this.frameCount++;
      if (now - this.fpsLastSample >= 1000) {
        this.fps = Math.round((this.frameCount * 1000) / (now - this.fpsLastSample));
        this.frameCount = 0;
        this.fpsLastSample = now;
      }

      try {
        // Strictly monotonic integer timestamp required by MediaPipe on Safari (where performance.now is clamped to 1ms)
        const inferenceTs = Math.max(this.lastVideoTimestampMs + 1, Math.round(now));
        this.lastVideoTimestampMs = inferenceTs;
        const results = this.faceLandmarker.detectForVideo(this.internalVideoEl, inferenceTs);
        const latencyMs = Math.round(performance.now() - startTime);

        if (results && results.faceLandmarks && results.faceLandmarks.length > 0) {
          this.lastFaceDetectedAt = now;
          const landmarks = results.faceLandmarks[0];
          this.lastLandmarks = landmarks;

          // 1. Compute 3D Head Pose
          const pose = this.computeHeadPose(results, landmarks);

          // 2. Compute Horizontal Iris Gaze Ratio (smoothed) & Face Blendshapes (horiz, up, blink)
          const irisRatio = this.computeIrisGaze(landmarks);
          this.lastIrisRatio = irisRatio;
          const { eyeHoriz, eyeUp, isBlinking } = this.computeEyeBlendshapes(results, irisRatio);

          // Push to 12-frame rolling calibration buffer when eyes are open
          if (!isBlinking) {
            this.calibrationSamples.push({
              yaw: pose.yaw,
              pitch: pose.pitch,
              pitchNorm: this.smoothedPitchNorm,
              iris: irisRatio,
              eyeHoriz,
              eyeUp
            });
            if (this.calibrationSamples.length > 12) {
              this.calibrationSamples.shift();
            }
          }

          // 3. Classify Direction Zone (freeze during blinks so dwells do not reset or misfire)
          const rawZone = isBlinking
            ? this.lastRawZone
            : this.classifyZone(pose.yaw, pose.pitch, irisRatio, eyeHoriz, eyeUp);

          // 4. Stabilize with Blink-Tolerant Dwell Window
          const stab = this.stabilizer.update(rawZone, now);
          this.lastConfirmedZoneHold = stab.confirmedZone;

          const diagnostics: InBrowserVisionDiagnostics = {
            fps: this.fps,
            latencyMs,
            irisRatio,
            candidateZone: stab.candidateZone,
            confirmedZone: stab.confirmedZone,
            dwellProgress: stab.dwellProgress,
            isConfirmed: stab.isConfirmed,
            landmarksDetected: true,
            rawZone,
            eyeHoriz: Math.round(eyeHoriz * 1000) / 1000,
            eyeUp: Math.round(eyeUp * 1000) / 1000,
            isBlinking
          };
          this.lastDiagnostics = diagnostics;

          const hasMatrix = Boolean(
            results.facialTransformationMatrixes && results.facialTransformationMatrixes.length > 0
          );
          const frameConfidence = hasMatrix ? 0.95 : 0.85;

          const emittedPose: HeadPose = this.isCalibrated
            ? {
                yaw: Math.round((pose.yaw - this.baselineYaw) * 10) / 10,
                pitch: Math.round((pose.pitch - this.baselinePitch) * 10) / 10,
                roll: pose.roll
              }
            : pose;
          this.lastEmittedPose = emittedPose;

          const msg: GazeUpdateMessage = {
            type: 'GAZE_UPDATE',
            timestamp: now / 1000,
            gaze_zone: stab.confirmedZone,
            confidence: frameConfidence,
            head_pose: emittedPose,
            dwell_time_ms: stab.elapsedMs,
            face_detected: true,
            iris_ratio: irisRatio,
            diagnostics
          };

          this.notifyListeners(msg);
        } else {
          this.lastLandmarks = null;
          const absentMs = now - this.lastFaceDetectedAt;
          const holdZone = absentMs < 250;
          if (!holdZone) {
            this.lastConfirmedZoneHold = 'CENTER';
            this.lastRawZone = 'CENTER';
            this.stabilizer.reset('CENTER');
          }

          // Gently decay last known head pose instead of snapping abruptly on 1-frame drops
          this.lastEmittedPose = {
            yaw: Math.round(this.lastEmittedPose.yaw * 0.92 * 10) / 10,
            pitch: Math.round(this.lastEmittedPose.pitch * 0.92 * 10) / 10,
            roll: Math.round(this.lastEmittedPose.roll * 0.92 * 10) / 10
          };

          const diagnostics: InBrowserVisionDiagnostics = {
            fps: this.fps,
            latencyMs,
            irisRatio: null,
            candidateZone: holdZone ? this.stabilizer.getCandidateZone() : 'UNKNOWN',
            confirmedZone: holdZone ? this.lastConfirmedZoneHold : null,
            dwellProgress: 0,
            isConfirmed: false,
            landmarksDetected: false,
            rawZone: holdZone ? this.lastRawZone : 'UNKNOWN',
            eyeHoriz: this.smoothedEyeHoriz,
            eyeUp: this.lastEyeUp,
            isBlinking: false
          };
          this.lastDiagnostics = diagnostics;

          const msg: GazeUpdateMessage = {
            type: 'GAZE_UPDATE',
            timestamp: now / 1000,
            gaze_zone: holdZone ? this.lastConfirmedZoneHold : 'CENTER',
            confidence: 0,
            head_pose: this.lastEmittedPose,
            dwell_time_ms: 0,
            face_detected: false,
            diagnostics
          };
          this.notifyListeners(msg);
        }
      } catch (e) {
        console.warn('[InBrowserVision] Frame inference warning:', e);
      }
    }

    this.animFrameId = requestAnimationFrame(this.loop);
  };

  /**
   * Extract Head Pose Euler Angles (Pitch, Yaw, Roll)
   * Prefers transformation matrix; falls back to geometric landmark triangulation.
   */
  private computeHeadPose(results: any, landmarks: NormalizedLandmark[]): HeadPose {
    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;

    // A. Method 1: Decomposition of facial transformation matrix
    if (results.facialTransformationMatrixes && results.facialTransformationMatrixes.length > 0) {
      const mat = results.facialTransformationMatrixes[0].data;
      // @mediapipe/tasks-vision typically outputs row-major 4x4 (translation in mat[3], mat[7], mat[11]),
      // whereas column-major stores translation in mat[12], mat[13], mat[14]. Detect dynamically.
      const isColumnMajor = Math.abs(mat[14]) > Math.abs(mat[11]);
      const r10 = isColumnMajor ? mat[1] : mat[4];
      const r11 = mat[5];
      const r02 = isColumnMajor ? mat[8] : mat[2];
      const r12 = isColumnMajor ? mat[9] : mat[6];
      const r22 = mat[10];

      // Pitch (X), Yaw (Y), Roll (Z) in degrees
      const pitchRad = Math.asin(-Math.max(-1, Math.min(1, r12)));
      const yawRad = Math.atan2(r02, r22);
      const rollRad = Math.atan2(r10, r11);

      rawPitch = pitchRad * (180 / Math.PI);
      rawYaw = yawRad * (180 / Math.PI);
      rawRoll = rollRad * (180 / Math.PI);
    } else {
      // B. Method 2: Geometric fallback from facial symmetry landmarks
      const nose = landmarks[LANDMARK_INDICES.noseTip];
      const leftEye = landmarks[LANDMARK_INDICES.leftEyeOuter];
      const rightEye = landmarks[LANDMARK_INDICES.rightEyeOuter];
      const chin = landmarks[LANDMARK_INDICES.chin];

      // Horizontal Yaw: Nose relative to mid-eye point
      const midEyeX = (leftEye.x + rightEye.x) / 2;
      const eyeDist = Math.abs(rightEye.x - leftEye.x);
      if (eyeDist > 0.01) {
        const yawNormalized = (nose.x - midEyeX) / eyeDist;
        rawYaw = yawNormalized * 75; // scale to degree approximation
      }

      // Vertical Pitch: Chin-to-nose vs nose-to-eye ratio (negated so canonicalPitch is POSITIVE when looking UP)
      const midEyeY = (leftEye.y + rightEye.y) / 2;
      const faceHeight = Math.abs(chin.y - midEyeY);
      if (faceHeight > 0.01) {
        const pitchNormalized = ((chin.y - nose.y) - (nose.y - midEyeY)) / faceHeight;
        rawPitch = -pitchNormalized * 60;
      }

      // Roll: Angle between eyes
      rawRoll = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * (180 / Math.PI);
    }

    // Canonical convention: Driver turning LEFT is NEGATIVE yaw, RIGHT is POSITIVE yaw; UP is POSITIVE pitch
    let canonicalYaw = -rawYaw;
    const canonicalPitch = -rawPitch * this.pitchSign;
    const canonicalRoll = rawRoll;

    // Geometric sign guards:
    // 1. Yaw: in unmirrored camera frame, physical LEFT turn moves nose.x right (+noseNorm) -> negative canonicalYaw.
    // 2. Pitch: looking UP increases ((chin.y - nose.y) - (nose.y - midEyeY)) / faceHeight (+pitchNorm).
    const nose = landmarks[LANDMARK_INDICES.noseTip];
    const leftEye = landmarks[LANDMARK_INDICES.leftEyeOuter];
    const rightEye = landmarks[LANDMARK_INDICES.rightEyeOuter];
    const chin = landmarks[LANDMARK_INDICES.chin];
    if (nose && leftEye && rightEye) {
      const midEyeX = (leftEye.x + rightEye.x) / 2;
      const eyeDist = Math.abs(rightEye.x - leftEye.x);
      if (eyeDist > 0.01) {
        const noseNorm = (nose.x - midEyeX) / eyeDist;
        if (Math.abs(noseNorm) > 0.1 && Math.abs(canonicalYaw) > 5 && canonicalYaw * noseNorm > 0) {
          canonicalYaw = -canonicalYaw;
        }
      }
      if (chin) {
        const midEyeY = (leftEye.y + rightEye.y) / 2;
        const faceHeight = Math.abs(chin.y - midEyeY);
        if (faceHeight > 0.01) {
          const pitchNorm = ((chin.y - nose.y) - (nose.y - midEyeY)) / faceHeight;
          this.smoothedPitchNorm = this.smoothedPitchNorm * 0.6 + pitchNorm * 0.4;
        }
      }
    }

    // Exponential smoothing filter (alpha = 0.40) to eliminate high-frequency jitter
    const alpha = 0.40;
    this.smoothedYaw = this.smoothedYaw * (1 - alpha) + canonicalYaw * alpha;
    this.smoothedPitch = this.smoothedPitch * (1 - alpha) + canonicalPitch * alpha;
    this.smoothedRoll = this.smoothedRoll * (1 - alpha) + canonicalRoll * alpha;

    // One-time matrix pitch sign verification against baseline-relative geometric pitchNorm
    if (this.isCalibrated && !this.pitchSignChecked) {
      const relPitchNorm = this.smoothedPitchNorm - this.baselinePitchNorm;
      const relPitchVal = this.smoothedPitch - this.baselinePitch;
      if (Math.abs(relPitchNorm) > 0.035 && Math.abs(relPitchVal) > 3.5) {
        if (relPitchVal * relPitchNorm < 0) {
          this.pitchSign = -this.pitchSign;
          this.smoothedPitch = -this.smoothedPitch;
          this.baselinePitch = -this.baselinePitch;
          this.calibrationSamples = [];
        }
        this.pitchSignChecked = true;
      }
    }

    return {
      yaw: Math.round(this.smoothedYaw * 10) / 10,
      pitch: Math.round(this.smoothedPitch * 10) / 10,
      roll: Math.round(this.smoothedRoll * 10) / 10
    };
  }

  /**
   * Compute Horizontal Iris Gaze Ratio (Ported from standalone_driver_monitor.py)
   * Returns a float from 0.0 (looking far left) to 1.0 (looking far right).
   * 0.50 represents center forward gaze.
   */
  private computeIrisGaze(landmarks: NormalizedLandmark[]): number | null {
    if (landmarks.length < 478) return null;

    const leftOuter = landmarks[LANDMARK_INDICES.leftEyeOuter];
    const leftInner = landmarks[LANDMARK_INDICES.leftEyeInner];
    const rightOuter = landmarks[LANDMARK_INDICES.rightEyeOuter];
    const rightInner = landmarks[LANDMARK_INDICES.rightEyeInner];

    // Left eye iris centroid
    let leftIrisX = 0;
    for (const idx of IRIS_INDICES.left) {
      leftIrisX += landmarks[idx].x;
    }
    leftIrisX /= IRIS_INDICES.left.length;

    // Right eye iris centroid
    let rightIrisX = 0;
    for (const idx of IRIS_INDICES.right) {
      rightIrisX += landmarks[idx].x;
    }
    rightIrisX /= IRIS_INDICES.right.length;

    // Left Eye horizontal iris ratio
    const leftMinX = Math.min(leftOuter.x, leftInner.x);
    const leftMaxX = Math.max(leftOuter.x, leftInner.x);
    const leftWidth = leftMaxX - leftMinX;
    const leftRatio = leftWidth > 0 ? (leftIrisX - leftMinX) / leftWidth : 0.5;

    // Right Eye horizontal iris ratio
    const rightMinX = Math.min(rightOuter.x, rightInner.x);
    const rightMaxX = Math.max(rightOuter.x, rightInner.x);
    const rightWidth = rightMaxX - rightMinX;
    const rightRatio = rightWidth > 0 ? (rightIrisX - rightMinX) / rightWidth : 0.5;

    // Average both eyes and normalize for driver perspective
    const avgRatio = (leftRatio + rightRatio) / 2;
    // Mirrored camera feed: driver looking left moves iris toward right of image
    const driverIrisRatio = 1.0 - Math.max(0, Math.min(1, avgRatio));

    if (this.smoothedIris === null) {
      this.smoothedIris = driverIrisRatio;
    } else {
      this.smoothedIris = this.smoothedIris * 0.55 + driverIrisRatio * 0.45;
    }

    return Math.round(this.smoothedIris * 1000) / 1000;
  }

  private computeEyeBlendshapes(
    results: any,
    irisRatio: number | null
  ): { eyeHoriz: number; eyeUp: number; isBlinking: boolean } {
    const categories = results?.faceBlendshapes?.[0]?.categories;
    if (!Array.isArray(categories) || categories.length === 0) {
      return { eyeHoriz: this.smoothedEyeHoriz, eyeUp: this.lastEyeUp, isBlinking: false };
    }

    let upLeft = 0;
    let upRight = 0;
    let inLeft = 0;
    let outLeft = 0;
    let inRight = 0;
    let outRight = 0;
    let blinkLeft = 0;
    let blinkRight = 0;

    for (const c of categories) {
      switch (c.categoryName) {
        case 'eyeLookUpLeft':
          upLeft = c.score;
          break;
        case 'eyeLookUpRight':
          upRight = c.score;
          break;
        case 'eyeLookInLeft':
          inLeft = c.score;
          break;
        case 'eyeLookOutLeft':
          outLeft = c.score;
          break;
        case 'eyeLookInRight':
          inRight = c.score;
          break;
        case 'eyeLookOutRight':
          outRight = c.score;
          break;
        case 'eyeBlinkLeft':
          blinkLeft = c.score;
          break;
        case 'eyeBlinkRight':
          blinkRight = c.score;
          break;
      }
    }

    const isBlinking = (blinkLeft + blinkRight) / 2 > 0.45;
    const rawUp = (upLeft + upRight) / 2;
    const rawHorizUnflipped = ((outRight + inLeft) - (outLeft + inRight)) / 2;

    if (!isBlinking) {
      this.lastEyeUp = this.lastEyeUp * 0.55 + rawUp * 0.45;
      const signedHoriz = rawHorizUnflipped * this.eyeHorizSign;
      this.smoothedEyeHoriz = this.smoothedEyeHoriz * 0.55 + signedHoriz * 0.45;

      // One-time anatomical cross-check solely against irisRatio (never yaw, because VOR opposes head turns)
      if (!this.eyeHorizSignChecked && irisRatio !== null) {
        const refCenter = this.isCalibrated ? this.baselineIris : 0.5;
        const irisDelta = irisRatio - refCenter;
        if (Math.abs(irisDelta) > 0.05 && Math.abs(this.smoothedEyeHoriz) > 0.12) {
          if (irisDelta * this.smoothedEyeHoriz < 0) {
            this.eyeHorizSign = -this.eyeHorizSign;
            this.smoothedEyeHoriz = -this.smoothedEyeHoriz;
            this.baselineEyeHoriz = -this.baselineEyeHoriz;
            this.calibrationSamples = [];
          }
          this.eyeHorizSignChecked = true;
        }
      }
    }

    return {
      eyeHoriz: this.smoothedEyeHoriz,
      eyeUp: this.lastEyeUp,
      isBlinking
    };
  }

  /**
   * Classify Compound Head Pose, Iris Gaze & Eye Blendshapes into ADAS Mirror Zones relative to neutral center calibration.
   */
  public classifyZone(
    yawDeg: number,
    pitchDeg: number,
    irisRatio: number | null,
    eyeHoriz = this.smoothedEyeHoriz,
    eyeUp = this.lastEyeUp
  ): GazeZone {
    const relYaw = yawDeg - this.baselineYaw;
    const relPitch = pitchDeg - this.baselinePitch;
    const relIris = irisRatio !== null ? irisRatio - this.baselineIris : null;
    const relEyeHoriz = eyeHoriz - this.baselineEyeHoriz;
    const relEyeUp = eyeUp - this.baselineEyeUp;

    let zone: GazeZone = 'CENTER';

    // 1. Rear-View Mirror Check (Laptop-ergonomic pitch + pitchNorm + upward eye blendshape, with hysteresis)
    const relPitchNorm = this.isCalibrated ? this.smoothedPitchNorm - this.baselinePitchNorm : 0;
    const isRearEnter =
      (relPitch >= 3.4 ||
        relEyeUp >= 0.065 ||
        (relPitch >= 2.0 && relEyeUp >= 0.035) ||
        (relPitchNorm >= 0.036 && (relPitch >= 1.5 || relEyeUp >= 0.02))) &&
      Math.abs(relYaw) <= 24.0;
    const isRearStay =
      this.lastRawZone === 'REAR_MIRROR' &&
      (relPitch >= 2.0 || relEyeUp >= 0.04 || relPitchNorm >= 0.022) &&
      Math.abs(relYaw) <= 28.0;

    if (isRearEnter || isRearStay) {
      zone = 'REAR_MIRROR';
    } else {
      // 2. Side Mirrors (compound head yaw, eye blendshapes, or iris ratio with hysteresis)
      const isLeftEnter =
        relYaw <= -8.0 ||
        relEyeHoriz <= -0.16 ||
        (relIris !== null && relIris <= -0.038) ||
        (relYaw <= -4.5 && (relEyeHoriz <= -0.08 || (relIris !== null && relIris <= -0.020)));
      const isLeftStay =
        this.lastRawZone === 'LEFT_MIRROR' &&
        (relYaw <= -5.0 || relEyeHoriz <= -0.10 || (relIris !== null && relIris <= -0.022));

      const isRightEnter =
        relYaw >= 8.0 ||
        relEyeHoriz >= 0.16 ||
        (relIris !== null && relIris >= 0.038) ||
        (relYaw >= 4.5 && (relEyeHoriz >= 0.08 || (relIris !== null && relIris >= 0.020)));
      const isRightStay =
        this.lastRawZone === 'RIGHT_MIRROR' &&
        (relYaw >= 5.0 || relEyeHoriz >= 0.10 || (relIris !== null && relIris >= 0.022));

      if (isLeftEnter || isLeftStay) {
        zone = 'LEFT_MIRROR';
      } else if (isRightEnter || isRightStay) {
        zone = 'RIGHT_MIRROR';
      }
    }

    this.lastRawZone = zone;
    return zone;
  }

  /**
   * Render debug face mesh and iris indicators onto a canvas overlay
   */
  public drawDebugOverlay(canvas: HTMLCanvasElement) {
    if (!this.lastLandmarks || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Flip horizontally to match mirrored user webcam
    ctx.save();
    ctx.scale(-1, 1);
    ctx.translate(-w, 0);

    // 1. Draw Eye Contours
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.4)';
    ctx.lineWidth = 1.5;

    const drawPoint = (landmark: NormalizedLandmark, color: string, radius = 2) => {
      ctx.beginPath();
      ctx.arc(landmark.x * w, landmark.y * h, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };

    // Draw Nose & Chin
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.noseTip], '#38bdf8', 3);
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.chin], 'rgba(255, 255, 255, 0.45)', 2);

    // Draw Eye Corners
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.leftEyeOuter], '#a1a1aa', 2);
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.leftEyeInner], '#a1a1aa', 2);
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.rightEyeOuter], '#a1a1aa', 2);
    drawPoint(this.lastLandmarks[LANDMARK_INDICES.rightEyeInner], '#a1a1aa', 2);

    // Draw Irises
    const leftIris = this.lastLandmarks[IRIS_INDICES.left[0]];
    const rightIris = this.lastLandmarks[IRIS_INDICES.right[0]];
    if (leftIris) drawPoint(leftIris, '#34d399', 4);
    if (rightIris) drawPoint(rightIris, '#34d399', 4);

    ctx.restore();
  }

  private notifyListeners(msg: GazeUpdateMessage) {
    this.listeners.forEach((listener) => {
      try {
        listener(msg);
      } catch (err) {
        console.error('[InBrowserVision] Listener dispatch error:', err);
      }
    });
  }

  public getLastIrisRatio(): number | null {
    return this.lastIrisRatio;
  }

  public subscribe(listener: VisionGazeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public getIsRunning(): boolean {
    return this.isRunning;
  }

  public getFps(): number {
    return this.fps;
  }

  public getLastDiagnostics(): InBrowserVisionDiagnostics | null {
    return this.lastDiagnostics;
  }
}

// Global Singleton Instance
export const inBrowserVision = new InBrowserVisionService();
