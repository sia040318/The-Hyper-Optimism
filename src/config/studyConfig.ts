/**
 * ============================================================================
 * AURA DRIVE — TEAM-EDITABLE HCI EMPIRICAL STUDY CONFIGURATION
 * ============================================================================
 * Non-technical teammates can freely edit survey question text, scale labels,
 * trial counts, timing thresholds, and condition descriptions right here
 * without touching any React components, audio synthesis, or 3D engine code.
 *
 * After editing, save this file and run `npm run build` (or `npm run deploy`).
 */

export type StudyPartNumber = 1 | 2;

export type Part1Condition = 'MONO_BASELINE' | 'STEREO_BASELINE' | 'SPATIAL_3D';

export type Part2Condition =
  | 'TRADITIONAL_PERSISTENT'
  | 'STEREO_PERSISTENT'
  | 'SPATIAL_3D_PERSISTENT'
  | 'GAZE_CONTINGENT_3D';

export type StudyConditionType = Part1Condition | Part2Condition;

export type SurveySectionGroup = 'LOCALIZATION' | 'INTERACTION' | 'WORKLOAD';

export interface SurveyQuestionConfig {
  /** Stable identifier recorded in CSV/JSON telemetry exports */
  id: string;
  /** Visual grouping section to keep polarity unmistakable */
  section: SurveySectionGroup;
  /** Short category badge displayed above the question */
  category: string;
  /** Korean category badge displayed alongside English */
  categoryKo: string;
  /** Question text presented to the participant */
  prompt: string;
  /** Korean question text presented alongside English */
  promptKo: string;
  /** Label shown at the left end (0) of the slider */
  lowLabel: string;
  /** Korean label shown at the left end (0) of the slider */
  lowLabelKo: string;
  /** Label shown at the right end (10) of the slider */
  highLabel: string;
  /** Korean label shown at the right end (10) of the slider */
  highLabelKo: string;
  /** Which study parts show this question (1 = Localization, 2 = Gaze Auto-Mute) */
  applicableParts: StudyPartNumber[];
  /** Hint for analytics interpretation (true when lower numbers are better) */
  lowerIsBetter?: boolean;
}

/**
 * ----------------------------------------------------------------------------
 * 1. POST-BLOCK SURVEY QUESTIONS (v4_formal — Polarity-Safe & Part-Specific)
 *    - Part 1: 4 items, ALL Higher = Better (zero polarity-flip risk)
 *    - Part 2: 4 Interaction/Trust items (Higher = Better) + 2 Workload/Fatigue
 *              items (Lower = Better) rendered in visually separated sections
 * ----------------------------------------------------------------------------
 */
export const SURVEY_QUESTIONS: SurveyQuestionConfig[] = [
  // --- PART 1: SPATIAL AUDIO LOCALIZATION (ALL HIGHER = BETTER) ---
  {
    id: 'directional_clarity',
    section: 'LOCALIZATION',
    category: 'SPATIAL CLARITY',
    categoryKo: '방향 인지 명확성',
    prompt: 'How easily could you tell which direction the alert came from?',
    promptKo: '경보음이 어느 방향에서 오는지 얼마나 쉽게 파악할 수 있었습니까?',
    lowLabel: '0 = Pure guessing',
    lowLabelKo: '0 = 전혀 알 수 없음',
    highLabel: '10 = Instantly obvious',
    highLabelKo: '10 = 즉시 명확하게 파악',
    applicableParts: [1],
    lowerIsBetter: false
  },
  {
    id: 'front_rear_distinction',
    section: 'LOCALIZATION',
    category: 'FRONT / REAR SEPARATION',
    categoryKo: '전방 / 후방 구분',
    prompt: 'How clearly could you distinguish Front warnings from Rear warnings?',
    promptKo: '전방 경보와 후방 경보를 얼마나 명확하게 구분할 수 있었습니까?',
    lowLabel: '0 = Completely confused',
    lowLabelKo: '0 = 계속 혼동됨',
    highLabel: '10 = Completely distinct',
    highLabelKo: '10 = 완전히 구분됨',
    applicableParts: [1],
    lowerIsBetter: false
  },
  {
    id: 'interpretation_ease',
    section: 'LOCALIZATION',
    category: 'EASE OF INTERPRETATION',
    categoryKo: '방향 해석 용이성',
    prompt: 'How effortless and comfortable was it to interpret the alert direction?',
    promptKo: '경보음의 방향을 이해하고 판단하는 과정이 얼마나 수월하고 편안했습니까?',
    lowLabel: '0 = Very difficult / tiring',
    lowLabelKo: '0 = 매우 어렵고 피로함',
    highLabel: '10 = Completely effortless',
    highLabelKo: '10 = 매우 수월하고 편안함',
    applicableParts: [1],
    lowerIsBetter: false
  },
  {
    id: 'spatial_realism',
    section: 'LOCALIZATION',
    category: '3D EXTERNALIZATION',
    categoryKo: '3D 공간감',
    prompt: 'How naturally did the warning sound feel placed in 3D space around you?',
    promptKo: '경보음이 내 주변 3D 공간에 자연스럽게 위치하는 것처럼 느껴졌습니까?',
    lowLabel: '0 = Flat inside head',
    lowLabelKo: '0 = 머릿속 평면 소리',
    highLabel: '10 = Natural 3D space',
    highLabelKo: '10 = 자연스러운 3D 공간',
    applicableParts: [1],
    lowerIsBetter: false
  },

  // --- PART 2 SECTION A: GAZE INTERACTION & TRUST (HIGHER = BETTER) ---
  {
    id: 'mirror_clarity',
    section: 'INTERACTION',
    category: 'TARGET MIRROR CLARITY',
    categoryKo: '확인 미러 명확성',
    prompt: 'It was clear to me which mirror I needed to look at to acknowledge the warning.',
    promptKo: '경보를 확인하기 위해 어느 미러를 바라봐야 하는지 명확했습니다.',
    lowLabel: '0 = Strongly disagree',
    lowLabelKo: '0 = 전혀 그렇지 않다',
    highLabel: '10 = Strongly agree',
    highLabelKo: '10 = 매우 그렇다',
    applicableParts: [2],
    lowerIsBetter: false
  },
  {
    id: 'glance_naturalness',
    section: 'INTERACTION',
    category: 'GLANCE NATURALNESS',
    categoryKo: '시선 반응 자연스러움',
    prompt: 'Acknowledging the warning with a glance felt easy and natural.',
    promptKo: '미러를 바라보아 경보에 반응하는 과정이 쉽고 자연스러웠습니다.',
    lowLabel: '0 = Strongly disagree',
    lowLabelKo: '0 = 전혀 그렇지 않다',
    highLabel: '10 = Strongly agree',
    highLabelKo: '10 = 매우 그렇다',
    applicableParts: [2],
    lowerIsBetter: false
  },
  {
    id: 'gaze_detection_confidence',
    section: 'INTERACTION',
    category: 'SYSTEM FEEDBACK & CONFIDENCE',
    categoryKo: '시선 인식 및 처리 확신',
    prompt: 'I felt confident that the system detected my gaze and processed the warning properly.',
    promptKo: '시스템이 내 시선을 정확히 감지하고 경보를 적절히 처리했다는 확신이 들었습니다.',
    lowLabel: '0 = Strongly disagree',
    lowLabelKo: '0 = 전혀 그렇지 않다',
    highLabel: '10 = Strongly agree',
    highLabelKo: '10 = 매우 그렇다',
    applicableParts: [2],
    lowerIsBetter: false
  },
  {
    id: 'system_trust',
    section: 'INTERACTION',
    category: 'REAL-WORLD ADOPTION',
    categoryKo: '실제 주행 사용 의향',
    prompt: 'I would keep this alert system turned ON during real highway driving.',
    promptKo: '실제 고속도로 주행 시 이 경보 시스템을 켜두고 사용하고 싶습니다.',
    lowLabel: '0 = Definitely turn OFF',
    lowLabelKo: '0 = 반드시 꺼둘 것',
    highLabel: '10 = Definitely keep ON',
    highLabelKo: '10 = 반드시 켜두고 사용',
    applicableParts: [2],
    lowerIsBetter: false
  },

  // --- PART 2 SECTION B: ALARM FATIGUE & DISTRACTION (LOWER = BETTER) ---
  {
    id: 'alarm_annoyance',
    section: 'WORKLOAD',
    category: 'ALARM FATIGUE & ANNOYANCE',
    categoryKo: '경보 피로도 및 불쾌감',
    prompt: 'The warning beeps felt irritating, lingering, or stressful.',
    promptKo: '경보음이 불필요하게 길게 이어지거나 거슬리고 스트레스를 주었습니다.',
    lowLabel: '0 = Not irritating at all',
    lowLabelKo: '0 = 전혀 거슬리지 않음',
    highLabel: '10 = Extremely irritating',
    highLabelKo: '10 = 매우 거슬리고 피로함',
    applicableParts: [2],
    lowerIsBetter: true
  },
  {
    id: 'eyes_off_road_burden',
    section: 'WORKLOAD',
    category: 'EYES-OFF-ROAD DISTRACTION',
    categoryKo: '전방 주의 분산 부담',
    prompt: 'To dismiss the alert with my gaze, I had to take my attention off the road too much.',
    promptKo: '시선으로 경보를 처리하기 위해 전방 도로에서 시선을 너무 많이 떼어야 했습니다.',
    lowLabel: '0 = Not at all (Safe)',
    lowLabelKo: '0 = 전혀 그렇지 않음 (안전)',
    highLabel: '10 = Far too much (Unsafe)',
    highLabelKo: '10 = 너무 많이 분산됨 (위험)',
    applicableParts: [2],
    lowerIsBetter: true
  }
];

/**
 * ----------------------------------------------------------------------------
 * 2. EXPERIMENTAL TIMING, TRIAL COUNTS & HARDWARE THRESHOLDS
 * ----------------------------------------------------------------------------
 */
export const STUDY_PARAMETERS = {
  /** Part 1 symmetric W/A/S/D localization trial count per condition (2 Front, 2 Left, 2 Rear, 2 Right = 24 total) */
  part1TrialsPerCondition: 8,

  /** Part 2 closed-loop gaze trial count per condition (3 Left, 3 Rear, 3 Right = 18 total) */
  part2TrialsPerCondition: 9,

  /** Short unlogged practice trials before Part 1 (1 Front, 1 Left, 1 Rear, 1 Right) */
  part1PracticeTrials: 4,

  /** Short unlogged practice trials before Part 2 (1 Left, 1 Rear, 1 Right) */
  part2PracticeTrials: 3,

  /** Locked highway autopilot cruise speed during study blocks (100 km/h = 27.78 m/s) */
  autopilotSpeedKmh: 100,

  /** Persistent alarm duration floor (ms) in non-gaze-cancelled conditions */
  traditionalAlarmMaxDurationMs: 3000,

  /** Symmetric response timeout (ms) across all unified conditions */
  part2ResponseTimeoutMs: 4200,

  /** Gaze dwell duration (ms) on matching mirror required to confirm gaze check */
  gazeDwellConfirmationMs: 180,

  /** Fallback timeout (ms) if webcam gaze cannot confirm before prompting fallback */
  gazeFallbackTimeoutMs: 2400,

  /** Escape timeout (ms) if WAITING_FOR_CENTER stalls between trials */
  waitingForCenterTimeoutMs: 2200,

  /** Minimum random/jittered inter-trial interval (ms) */
  interTrialMinMs: 950,

  /** Maximum random/jittered inter-trial interval (ms) */
  interTrialMaxMs: 1450,

  /** Maximum response window (ms) in Part 1 A/S/D localization before auto-advancing */
  part1ResponseTimeoutMs: 5000,

  /** Brief on-HUD countdown (ms) between blocks */
  blockIntroCountdownMs: 2800,

  /** Step 0 interactive practice round duration (ms, unlogged) */
  practiceDurationMs: 10000,

  /** Minimum webcam tracking framerate recommended in Step 0 calibration gate */
  minRequiredWebcamFps: 15,

  /** Progressive slider track range and step */
  sliderMin: 0,
  sliderMax: 10,
  sliderStep: 0.5,

  /** Unit proximity threshold within which overlapping bubbles fan out vertically */
  overlapThresholdUnits: 0.4,

  /** Default study passcode if ?study=... parameter matches or when entered manually */
  defaultStudyPasscode: import.meta.env.VITE_STUDY_PASSCODE || 'KNU2026',

  /** AWS API Gateway endpoint injected at build time via .env.production */
  apiBaseUrl: import.meta.env.VITE_STUDY_API_URL || ''
} as const;

/**
 * ----------------------------------------------------------------------------
 * 3. CONDITION LABELS & VISUAL TOKENS
 * ----------------------------------------------------------------------------
 */
export interface ConditionMeta {
  id: StudyConditionType;
  part: StudyPartNumber;
  label: string;
  shortLabel: string;
  shortLabelKo: string;
  description: string;
  accentColor: string;
  badgeBg: string;
}

export const CONDITION_META: Record<StudyConditionType, ConditionMeta> = {
  MONO_BASELINE: {
    id: 'MONO_BASELINE',
    part: 1,
    label: 'Mono Non-Spatial Baseline',
    shortLabel: 'Mono',
    shortLabelKo: '모노 기준선',
    description: 'Single center-channel alert with no directional panning or pinna filtering.',
    accentColor: '#a1a1aa',
    badgeBg: 'rgba(161, 161, 170, 0.12)'
  },
  STEREO_BASELINE: {
    id: 'STEREO_BASELINE',
    part: 1,
    label: 'Stereo ILD Baseline',
    shortLabel: 'Stereo',
    shortLabelKo: '스테레오 기준선',
    description: 'Standard left/right equal-power panning without 3D HRTF or front-back pinna cues.',
    accentColor: '#fbbf24',
    badgeBg: 'rgba(251, 191, 36, 0.12)'
  },
  SPATIAL_3D: {
    id: 'SPATIAL_3D',
    part: 1,
    label: '3D HRTF + Pinna Spatial Audio',
    shortLabel: '3D Spatial',
    shortLabelKo: '3D 공간 음향',
    description: 'Full 3D HRTF directional audio with 4.2 kHz pinna notch and cabin early reflections.',
    accentColor: '#38bdf8',
    badgeBg: 'rgba(56, 189, 248, 0.12)'
  },
  TRADITIONAL_PERSISTENT: {
    id: 'TRADITIONAL_PERSISTENT',
    part: 2,
    label: 'Mono Persistent Alarm',
    shortLabel: 'Mono Persistent',
    shortLabelKo: '모노 지속 경보',
    description: 'Non-spatial center dashboard buzzer that keeps sounding for 3.0s even after mirror check.',
    accentColor: '#f87171',
    badgeBg: 'rgba(248, 113, 113, 0.12)'
  },
  STEREO_PERSISTENT: {
    id: 'STEREO_PERSISTENT',
    part: 2,
    label: 'Stereo Persistent Alarm',
    shortLabel: 'Stereo Persistent',
    shortLabelKo: '스테레오 지속 경보',
    description: 'Standard 2D Left/Right stereo panning (no 3D HRTF or head tracking) that persists for 3.0s after mirror check.',
    accentColor: '#fbbf24',
    badgeBg: 'rgba(251, 191, 36, 0.12)'
  },
  SPATIAL_3D_PERSISTENT: {
    id: 'SPATIAL_3D_PERSISTENT',
    part: 2,
    label: '3D Head-Tracked Persistent',
    shortLabel: '3D Persistent',
    shortLabelKo: '3D 지속 경보',
    description: 'Head-tracked 3D HRTF + pinna directional warning that persists for 3.0s after mirror check.',
    accentColor: '#38bdf8',
    badgeBg: 'rgba(56, 189, 248, 0.12)'
  },
  GAZE_CONTINGENT_3D: {
    id: 'GAZE_CONTINGENT_3D',
    part: 2,
    label: 'Gaze-Contingent 3D ADAS',
    shortLabel: 'Gaze-Contingent 3D',
    shortLabelKo: '시선 연동 3D ADAS',
    description: 'Head-tracked 3D spatial warning that mutes immediately upon 180 ms mirror gaze dwell (C6→G6 earcon).',
    accentColor: '#34d399',
    badgeBg: 'rgba(52, 211, 153, 0.12)'
  }
};

/**
 * Neutral participant-facing condition labels to prevent demand characteristics bias
 * during active trials and progressive ratings.
 */
export function getBlindedConditionLabel(part: StudyPartNumber, blockOrderOneBased: number): string {
  if (part === 1) {
    const labels = ['Audio Profile A', 'Audio Profile B', 'Audio Profile C'];
    return labels[(Math.max(1, blockOrderOneBased) - 1) % labels.length];
  }
  const labels = ['Alert System A', 'Alert System B', 'Alert System C'];
  return labels[(Math.max(1, blockOrderOneBased) - 1) % labels.length];
}

export function getBlindedConditionLabelKo(part: StudyPartNumber, blockOrderOneBased: number): string {
  if (part === 1) {
    const labels = ['오디오 프로필 A', '오디오 프로필 B', '오디오 프로필 C'];
    return labels[(Math.max(1, blockOrderOneBased) - 1) % labels.length];
  }
  const labels = ['경보 시스템 A', '경보 시스템 B', '경보 시스템 C'];
  return labels[(Math.max(1, blockOrderOneBased) - 1) % labels.length];
}

/**
 * Distinct, restrained DESIGN.md colors for multi-bubble slider thumbs (#1, #2, #3)
 */
export const BUBBLE_BADGE_STYLES = [
  {
    index: 1,
    solid: '#38bdf8',
    border: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.18)',
    tint: 'rgba(56, 189, 248, 0.12)'
  },
  {
    index: 2,
    solid: '#fbbf24',
    border: '#fbbf24',
    glow: 'rgba(251, 191, 36, 0.18)',
    tint: 'rgba(251, 191, 36, 0.12)'
  },
  {
    index: 3,
    solid: '#34d399',
    border: '#34d399',
    glow: 'rgba(52, 211, 153, 0.18)',
    tint: 'rgba(52, 211, 153, 0.12)'
  }
] as const;
