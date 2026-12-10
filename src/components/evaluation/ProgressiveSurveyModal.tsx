import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  BUBBLE_BADGE_STYLES,
  CONDITION_META,
  STUDY_PARAMETERS,
  SURVEY_QUESTIONS,
  StudyConditionType,
  StudyPartNumber
} from '../../config/studyConfig';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CheckCircle2, Info, AlertCircle, Minus, Plus } from 'lucide-react';

interface ProgressiveSurveyModalProps {
  isOpen: boolean;
  part: StudyPartNumber;
  /** Ordered list of conditions completed so far in this part (length 1, 2, or 3) */
  completedConditions: StudyConditionType[];
  /** Saved initial scores from when each condition was first rated: cond -> questionId -> score */
  initialScoresByCondition: Record<string, Record<string, number>>;
  /** Previously saved adjusted scores: cond -> questionId -> score */
  currentScoresByCondition: Record<string, Record<string, number>>;
  /** Optional blinded participant-facing labels keyed by StudyConditionType */
  blindedLabels?: Record<string, string>;
  /** Optional Korean blinded participant-facing labels keyed by StudyConditionType */
  blindedLabelsKo?: Record<string, string>;
  stepContextLabel?: string;
  isSubmitting?: boolean;
  onSubmit: (
    updatedScoresByCondition: Record<string, Record<string, number>>,
    comment?: string
  ) => void;
}

function clampAndSnap(val: number): number {
  const min = STUDY_PARAMETERS.sliderMin;
  const max = STUDY_PARAMETERS.sliderMax;
  const step = STUDY_PARAMETERS.sliderStep;
  const clamped = Math.max(min, Math.min(max, val));
  return Math.round(clamped / step) * step;
}

/**
 * Computes vertical offsets (px) for bubbles within ±0.4 units on the 0–10 track
 * so overlapping bubbles fan out cleanly and never block one another.
 */
function computeVerticalOffsets(values: number[]): number[] {
  const n = values.length;
  const offsets = new Array<number>(n).fill(0);
  if (n <= 1) return offsets;

  const threshold = STUDY_PARAMETERS.overlapThresholdUnits;
  const sorted = values
    .map((v, idx) => ({ v, idx }))
    .sort((a, b) => (Math.abs(a.v - b.v) < 1e-6 ? a.idx - b.idx : a.v - b.v));

  let cluster: number[] = [sorted[0].idx];
  const flushCluster = (items: number[]) => {
    if (items.length === 2) {
      offsets[items[0]] = -8;
      offsets[items[1]] = 8;
    } else if (items.length >= 3) {
      offsets[items[0]] = -10;
      offsets[items[1]] = 0;
      offsets[items[2]] = 10;
    }
  };

  for (let i = 1; i < sorted.length; i++) {
    const prevVal = values[cluster[cluster.length - 1]];
    if (Math.abs(sorted[i].v - prevVal) <= threshold) {
      cluster.push(sorted[i].idx);
    } else {
      flushCluster(cluster);
      cluster = [sorted[i].idx];
    }
  }
  flushCluster(cluster);
  return offsets;
}

export const ProgressiveSurveyModal: React.FC<ProgressiveSurveyModalProps> = ({
  isOpen,
  part,
  completedConditions,
  initialScoresByCondition,
  currentScoresByCondition,
  blindedLabels,
  blindedLabelsKo,
  stepContextLabel,
  isSubmitting = false,
  onSubmit
}) => {
  const applicableQuestions = SURVEY_QUESTIONS.filter((q) => q.applicableParts.includes(part));
  const latestCond = completedConditions[completedConditions.length - 1];

  const [scores, setScores] = useState<Record<string, Record<string, number>>>({});
  const [touchedCurrentMap, setTouchedCurrentMap] = useState<Record<string, boolean>>({});
  const [comment, setComment] = useState('');
  const [showUnratedWarning, setShowUnratedWarning] = useState(false);
  const [activeDrag, setActiveDrag] = useState<{ questionId: string; cond: StudyConditionType } | null>(
    null
  );
  const [hoveredThumb, setHoveredThumb] = useState<{ questionId: string; cond: StudyConditionType } | null>(
    null
  );

  const activeDragRef = useRef<{ questionId: string; cond: StudyConditionType } | null>(null);
  const trackRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!isOpen) return;
    const draft: Record<string, Record<string, number>> = {};
    const initialTouched: Record<string, boolean> = {};
    completedConditions.forEach((cond) => {
      draft[cond] = {};
      applicableQuestions.forEach((q) => {
        const existing = currentScoresByCondition[cond]?.[q.id];
        draft[cond][q.id] = typeof existing === 'number' ? existing : 5.0;
        if (cond === latestCond && typeof existing === 'number') {
          initialTouched[q.id] = true;
        }
      });
    });
    setScores(draft);
    setTouchedCurrentMap(initialTouched);
    setComment('');
    setShowUnratedWarning(false);
    activeDragRef.current = null;
    setActiveDrag(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, part, completedConditions.join('|')]);

  if (!isOpen) return null;

  const getDisplayLabel = (cond: StudyConditionType) =>
    blindedLabels?.[cond] || CONDITION_META[cond].shortLabel;

  const getDisplayLabelKo = (cond: StudyConditionType) =>
    blindedLabelsKo?.[cond] || CONDITION_META[cond].shortLabelKo;

  const updateScore = (questionId: string, cond: StudyConditionType, nextVal: number) => {
    const snapped = clampAndSnap(nextVal);
    setScores((prev) => ({
      ...prev,
      [cond]: {
        ...(prev[cond] || {}),
        [questionId]: snapped
      }
    }));
    if (cond === latestCond) {
      setTouchedCurrentMap((prev) => ({ ...prev, [questionId]: true }));
    }
  };

  const confirmCurrentAtDefault = (questionId: string) => {
    setTouchedCurrentMap((prev) => ({ ...prev, [questionId]: true }));
  };

  const clientXToValue = (questionId: string, clientX: number): number => {
    const trackEl = trackRefs.current[questionId];
    if (!trackEl) return 5.0;
    const rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return 5.0;
    const ratio = (clientX - rect.left) / rect.width;
    return clampAndSnap(
      STUDY_PARAMETERS.sliderMin + ratio * (STUDY_PARAMETERS.sliderMax - STUDY_PARAMETERS.sliderMin)
    );
  };

  const startDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    questionId: string,
    cond: StudyConditionType
  ) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback for synthetic pointer events
    }
    const dragTarget = { questionId, cond };
    activeDragRef.current = dragTarget;
    setActiveDrag(dragTarget);
    updateScore(questionId, cond, clientXToValue(questionId, e.clientX));
  };

  const moveDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    questionId: string,
    cond: StudyConditionType
  ) => {
    const drag = activeDragRef.current;
    if (!drag || drag.questionId !== questionId || drag.cond !== cond) return;
    updateScore(questionId, cond, clientXToValue(questionId, e.clientX));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }
    activeDragRef.current = null;
    setActiveDrag(null);
  };

  const handleThumbKeyDown = (
    e: React.KeyboardEvent<HTMLDivElement>,
    questionId: string,
    cond: StudyConditionType,
    curVal: number
  ) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      updateScore(questionId, cond, curVal - STUDY_PARAMETERS.sliderStep);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      updateScore(questionId, cond, curVal + STUDY_PARAMETERS.sliderStep);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (cond === latestCond) confirmCurrentAtDefault(questionId);
    }
  };

  const ratedCount = applicableQuestions.filter((q) => touchedCurrentMap[q.id]).length;
  const allRated = ratedCount === applicableQuestions.length;
  const blockIndex = completedConditions.length;
  const latestDisplayLabel = latestCond ? getDisplayLabel(latestCond) : '';
  const latestDisplayLabelKo = latestCond ? getDisplayLabelKo(latestCond) : '';

  const handleSubmitClick = () => {
    if (!allRated) {
      setShowUnratedWarning(true);
      return;
    }
    onSubmit(scores, comment.trim() || undefined);
  };

  // Group questions into polarity-safe sections so positive & negative scales are never mixed silently
  const sections: Array<{
    key: string;
    title: string;
    titleKo: string;
    isLowerBetter: boolean;
    questions: typeof applicableQuestions;
  }> =
    part === 1
      ? [
          {
            key: 'LOCALIZATION',
            title: 'Spatial Audio Localization Quality',
            titleKo: '방향 인지 및 3D 공간 품질',
            isLowerBetter: false,
            questions: applicableQuestions
          }
        ]
      : [
          {
            key: 'INTERACTION',
            title: 'Gaze Interaction, Feedback & Trust',
            titleKo: '시선 상호작용, 인식 확신 및 신뢰도',
            isLowerBetter: false,
            questions: applicableQuestions.filter((q) => !q.lowerIsBetter)
          },
          {
            key: 'WORKLOAD',
            title: 'Alarm Fatigue & Eyes-Off-Road Burden',
            titleKo: '경보 피로도 및 전방 주의 분산 부담',
            isLowerBetter: true,
            questions: applicableQuestions.filter((q) => Boolean(q.lowerIsBetter))
          }
        ].filter((sec) => sec.questions.length > 0);

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-[10500] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="progressive-survey-title"
    >
      <motion.div
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-[14px] border border-border bg-card"
      >
        {/* Clean Editorial Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-border px-6 py-5 sm:flex-row sm:items-end">
          <div>
            <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-tertiary">
              POST-BLOCK REVIEW · 블록 평가 · {stepContextLabel || `PART ${part} · EVALUATION #${blockIndex}`}
            </div>
            <h2
              id="progressive-survey-title"
              className="mt-1 font-heading text-xl font-semibold tracking-[-0.025em] text-foreground"
            >
              Rate {latestDisplayLabel}
              {blockIndex > 1 ? ' & Compare Prior Blocks' : ''}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {latestDisplayLabelKo} 평가{blockIndex > 1 ? ' 및 이전 블록과 비교 조정' : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            {completedConditions.map((cond, idx) => {
              const badge = BUBBLE_BADGE_STYLES[idx] || BUBBLE_BADGE_STYLES[0];
              const isCurrent = idx === completedConditions.length - 1;
              return (
                <div
                  key={cond}
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    borderColor: isCurrent ? badge.border : 'rgba(255,255,255,0.10)',
                    backgroundColor: isCurrent ? badge.tint : 'transparent',
                    color: isCurrent ? '#fafafa' : '#a1a1aa'
                  }}
                >
                  <span
                    className="inline-flex size-4 items-center justify-center rounded-full text-[9.5px] font-semibold"
                    style={{
                      backgroundColor: isCurrent ? badge.solid : 'transparent',
                      border: `1.5px solid ${badge.solid}`,
                      color: isCurrent ? '#09090b' : badge.solid
                    }}
                  >
                    #{idx + 1}
                  </span>
                  <span>
                    {getDisplayLabel(cond)} · {getDisplayLabelKo(cond)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Hairline-Divided Survey Rows */}
        <div className="flex-1 divide-y divide-border overflow-y-auto px-6">
          {blockIndex > 1 && (
            <div className="flex items-start gap-2.5 py-4 text-[13px] leading-relaxed text-muted-foreground">
              <Info size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-brand" />
              <div className="space-y-0.5">
                <p>
                  Your ratings from previous blocks (
                  {completedConditions
                    .slice(0, -1)
                    .map((_, i) => `#${i + 1}`)
                    .join(', ')}
                  ) remain on each scale. Drag any marker or click the scale to adjust relative differences.
                </p>
                <p className="text-xs text-tertiary">
                  이전 블록(
                  {completedConditions
                    .slice(0, -1)
                    .map((_, i) => `#${i + 1}`)
                    .join(', ')}
                  )의 점수가 눈금에 유지되어 있습니다. 마커를 드래그하거나 눈금을 클릭해 상대적 차이를 자유롭게 조정해 주세요.
                </p>
              </div>
            </div>
          )}

          {sections.map((sec, secIdx) => (
            <div key={sec.key} className="divide-y divide-border">
              {/* Explicit Polarity Section Header Banner */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 py-3 ${
                  secIdx > 0 ? 'bg-warning/[0.04] -mx-6 px-6' : ''
                }`}
              >
                <div>
                  <div className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-foreground">
                    {sec.title} · <span className="font-normal text-muted-foreground">{sec.titleKo}</span>
                  </div>
                  {sec.isLowerBetter && (
                    <div className="mt-0.5 text-[11.5px] text-warning">
                      Note: Scale direction changes here — 0 means none/safe, 10 means extreme/worse. · 주의: 여기서는 낮을수록 좋습니다 (0=부담 없음, 10=매우 높음).
                    </div>
                  )}
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${
                    sec.isLowerBetter
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : 'border-success/35 bg-success/10 text-success'
                  }`}
                >
                  <span
                    className={`size-1.5 rounded-full ${
                      sec.isLowerBetter ? 'bg-warning' : 'bg-success'
                    }`}
                  />
                  {sec.isLowerBetter
                    ? 'Lower is better · 낮을수록 좋음'
                    : 'Higher is better · 높을수록 좋음'}
                </span>
              </div>

              {sec.questions.map((q) => {
                const values = completedConditions.map((c) => scores[c]?.[q.id] ?? 5.0);
                const yOffsets = computeVerticalOffsets(values);
                const currentIsTouched = Boolean(touchedCurrentMap[q.id]);
                const latestVal = latestCond ? scores[latestCond]?.[q.id] ?? 5.0 : 5.0;

                return (
                  <div key={q.id} className="space-y-3 py-5">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                          {q.category} · {q.categoryKo}
                        </span>
                        <div className="mt-1 text-sm font-medium leading-snug text-foreground">
                          {q.prompt}
                        </div>
                        <div className="mt-0.5 text-[13px] leading-snug text-muted-foreground">
                          {q.promptKo}
                        </div>
                      </div>
                      {currentIsTouched ? (
                        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-success">
                          <span className="size-1.5 rounded-full bg-success" />
                          Rated · 완료
                        </span>
                      ) : (
                        <span
                          className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                            showUnratedWarning
                              ? 'border-warning/50 bg-warning/10 text-warning'
                              : 'border-border bg-popover text-muted-foreground'
                          }`}
                        >
                          Select 0–10 · 점수 선택
                        </span>
                      )}
                    </div>

                    {/* Horizontal 0–10 Multi-Marker Track */}
                    <div className="px-3 pt-1">
                      <div
                        ref={(el) => {
                          trackRefs.current[q.id] = el;
                        }}
                        onPointerDown={(e) => {
                          if (!latestCond) return;
                          const clickVal = clientXToValue(q.id, e.clientX);
                          let targetCond: StudyConditionType = latestCond;
                          let bestDist = Infinity;
                          completedConditions.forEach((c) => {
                            if (c === latestCond && !currentIsTouched) return;
                            const dist = Math.abs((scores[c]?.[q.id] ?? 5.0) - clickVal);
                            if (dist <= 0.65 && dist < bestDist) {
                              bestDist = dist;
                              targetCond = c;
                            }
                          });
                          startDrag(e, q.id, targetCond);
                        }}
                        onPointerMove={(e) => {
                          const drag = activeDragRef.current;
                          if (!drag || drag.questionId !== q.id) return;
                          moveDrag(e, q.id, drag.cond);
                        }}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        className="relative flex h-12 cursor-pointer touch-none items-center select-none"
                      >
                        <div
                          className={`pointer-events-none h-2 w-full rounded-full border ${
                            !currentIsTouched && showUnratedWarning
                              ? 'border-warning/50 bg-warning/10'
                              : 'border-border-strong bg-secondary'
                          }`}
                        />

                        {completedConditions.map((cond, idx) => {
                          const isCurrent = idx === completedConditions.length - 1;
                          if (isCurrent && !currentIsTouched) {
                            return null;
                          }
                          const val = values[idx];
                          const pct =
                            ((val - STUDY_PARAMETERS.sliderMin) /
                              (STUDY_PARAMETERS.sliderMax - STUDY_PARAMETERS.sliderMin)) *
                            100;
                          const badge = BUBBLE_BADGE_STYLES[idx] || BUBBLE_BADGE_STYLES[0];
                          const isDragging =
                            activeDrag?.questionId === q.id && activeDrag?.cond === cond;
                          const isHovered =
                            hoveredThumb?.questionId === q.id && hoveredThumb?.cond === cond;
                          const zIndex = isDragging ? 35 : isHovered ? 30 : isCurrent ? 20 : 10 + idx;
                          const yOffset = yOffsets[idx] || 0;

                          return (
                            <div
                              key={cond}
                              role="slider"
                              tabIndex={0}
                              aria-label={`${q.category} rating for ${getDisplayLabel(cond)}`}
                              aria-valuemin={STUDY_PARAMETERS.sliderMin}
                              aria-valuemax={STUDY_PARAMETERS.sliderMax}
                              aria-valuenow={val}
                              onPointerDown={(e) => startDrag(e, q.id, cond)}
                              onPointerMove={(e) => moveDrag(e, q.id, cond)}
                              onPointerUp={endDrag}
                              onPointerCancel={endDrag}
                              onMouseEnter={() => setHoveredThumb({ questionId: q.id, cond })}
                              onMouseLeave={() => setHoveredThumb(null)}
                              onKeyDown={(e) => handleThumbKeyDown(e, q.id, cond, val)}
                              onClick={(e) => e.stopPropagation()}
                              title={`#${idx + 1} ${getDisplayLabel(cond)}: ${val.toFixed(1)} / 10`}
                              className="absolute top-1/2 flex size-7 touch-none items-center justify-center rounded-full font-mono text-[11px] font-semibold tabular-nums select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
                              style={{
                                left: `${pct}%`,
                                transform: `translate(-50%, calc(-50% + ${yOffset}px)) scale(${
                                  isDragging ? 1.12 : isHovered ? 1.06 : 1
                                })`,
                                backgroundColor:
                                  isCurrent || isDragging || isHovered ? badge.solid : '#18181b',
                                border: `2px solid ${badge.border}`,
                                color:
                                  isCurrent || isDragging || isHovered ? '#09090b' : badge.border,
                                cursor: isDragging ? 'grabbing' : 'grab',
                                zIndex,
                                transition: isDragging
                                  ? 'none'
                                  : 'transform 0.14s ease, background-color 0.14s ease'
                              }}
                            >
                              #{idx + 1}
                            </div>
                          );
                        })}
                      </div>

                      {/* Separate Non-Overlapping Tick Scale */}
                      <div className="relative h-6 select-none">
                        {Array.from({ length: 11 }, (_, tick) => (
                          <button
                            key={tick}
                            type="button"
                            onClick={() => latestCond && updateScore(q.id, latestCond, tick)}
                            title={latestCond ? `Set ${latestDisplayLabel} to ${tick}` : undefined}
                            className="absolute top-0 flex -translate-x-1/2 cursor-pointer flex-col items-center px-1"
                            style={{ left: `${tick * 10}%` }}
                          >
                            <span
                              className="block w-px"
                              style={{
                                height: tick % 5 === 0 ? 7 : 4,
                                backgroundColor:
                                  tick % 5 === 0 ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)'
                              }}
                            />
                            <span className="mt-1 font-mono text-[10px] tabular-nums text-tertiary hover:text-foreground">
                              {tick}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Endpoint Labels (EN + KO stacked) */}
                    <div className="flex justify-between gap-4 text-xs text-muted-foreground">
                      <div className="flex flex-col">
                        <span>{q.lowLabel}</span>
                        <span className="text-[11px] text-tertiary">{q.lowLabelKo}</span>
                      </div>
                      <div className="flex flex-col text-right">
                        <span>{q.highLabel}</span>
                        <span className="text-[11px] text-tertiary">{q.highLabelKo}</span>
                      </div>
                    </div>

                    {/* Live Score & Stepper Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap gap-3 font-mono text-[11px] tabular-nums">
                        {completedConditions.map((cond, idx) => {
                          const badge = BUBBLE_BADGE_STYLES[idx] || BUBBLE_BADGE_STYLES[0];
                          const isCurrent = idx === completedConditions.length - 1;
                          const curVal = values[idx];
                          const initVal = initialScoresByCondition[cond]?.[q.id];
                          const hasPrior = typeof initVal === 'number';
                          const delta = hasPrior ? Math.round((curVal - initVal) * 10) / 10 : 0;

                          return (
                            <span key={cond} className="inline-flex items-center gap-1.5">
                              <span className="font-semibold" style={{ color: badge.border }}>
                                #{idx + 1} {getDisplayLabel(cond)}:
                              </span>
                              <span className="font-semibold text-foreground">
                                {isCurrent && !currentIsTouched ? '—' : curVal.toFixed(1)}
                              </span>
                              {hasPrior && Math.abs(delta) >= 0.1 && (
                                <span
                                  className="text-[10px]"
                                  style={{ color: delta > 0 ? '#34d399' : '#fbbf24' }}
                                >
                                  (Δ {delta > 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1)})
                                </span>
                              )}
                            </span>
                          );
                        })}
                      </div>

                      {latestCond && (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-xs"
                            aria-label={`Decrease ${q.category}`}
                            disabled={currentIsTouched && latestVal <= STUDY_PARAMETERS.sliderMin}
                            onClick={() =>
                              updateScore(
                                q.id,
                                latestCond,
                                currentIsTouched ? latestVal - STUDY_PARAMETERS.sliderStep : 4.5
                              )
                            }
                          >
                            <Minus size={11} />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-xs"
                            aria-label={`Increase ${q.category}`}
                            disabled={currentIsTouched && latestVal >= STUDY_PARAMETERS.sliderMax}
                            onClick={() =>
                              updateScore(
                                q.id,
                                latestCond,
                                currentIsTouched ? latestVal + STUDY_PARAMETERS.sliderStep : 5.5
                              )
                            }
                          >
                            <Plus size={11} />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}

          {/* Optional Qualitative Note */}
          <div className="space-y-1.5 py-4">
            <label
              htmlFor="survey-block-comment"
              className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary"
            >
              Optional Note · 선택 의견 ({latestDisplayLabel} / {latestDisplayLabelKo})
            </label>
            <Input
              id="survey-block-comment"
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={240}
              placeholder="Optional observation about clarity or fatigue... / 명확성이나 피로감에 대한 자유 의견 (선택)"
              className="h-9 text-xs"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col justify-between gap-3 border-t border-border bg-popover/40 px-6 py-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {showUnratedWarning && !allRated ? (
              <>
                <AlertCircle size={14} className="shrink-0 text-warning" />
                <span className="text-warning">
                  Please rate the remaining {applicableQuestions.length - ratedCount} question(s) by clicking any scale tick. · 남은 {applicableQuestions.length - ratedCount}개 문항의 점수를 선택해 주세요.
                </span>
              </>
            ) : (
              <span className="font-mono tabular-nums">
                {ratedCount}/{applicableQuestions.length} rated · 평가 완료 · Click scale, drag, or −/+
              </span>
            )}
          </div>

          <Button
            type="button"
            variant="default"
            disabled={isSubmitting}
            onClick={handleSubmitClick}
            className="h-9 px-5 text-sm font-medium"
          >
            <CheckCircle2 size={15} strokeWidth={1.75} />
            {isSubmitting ? 'Saving... · 저장 중...' : 'Save Ratings & Continue · 저장 후 계속'}
          </Button>
        </div>
      </motion.div>
    </div>
  );
};
