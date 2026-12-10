import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  Part1Condition,
  Part2Condition,
  getBlindedConditionLabel,
  getBlindedConditionLabelKo
} from '../../config/studyConfig';
import { StudyWrapUpRecord } from '../../services/StudyTelemetryService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CheckCircle2, AlertCircle } from 'lucide-react';

interface StudyWrapUpModalProps {
  isOpen: boolean;
  part1Order: Part1Condition[];
  part2Order: Part2Condition[];
  isWebcamActive: boolean;
  isSubmitting?: boolean;
  onSubmit: (record: StudyWrapUpRecord) => void;
}

const LIKERT_7 = [1, 2, 3, 4, 5, 6, 7] as const;

export const StudyWrapUpModal: React.FC<StudyWrapUpModalProps> = ({
  isOpen,
  part1Order,
  part2Order,
  isWebcamActive,
  isSubmitting = false,
  onSubmit
}) => {
  const [p1Pref, setP1Pref] = useState<Part1Condition | 'NO_PREFERENCE' | null>(null);
  const [p2Pref, setP2Pref] = useState<Part2Condition | 'NO_PREFERENCE' | null>(null);
  const [umuxCap, setUmuxCap] = useState<number | null>(null);
  const [umuxEase, setUmuxEase] = useState<number | null>(null);
  const [webcamRel, setWebcamRel] = useState<number | null>(isWebcamActive ? null : 7);
  const [comment, setComment] = useState('');
  const [showMissing, setShowMissing] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setP1Pref(null);
    setP2Pref(null);
    setUmuxCap(null);
    setUmuxEase(null);
    setWebcamRel(isWebcamActive ? null : 7);
    setComment('');
    setShowMissing(false);
  }, [isOpen, isWebcamActive]);

  if (!isOpen) return null;

  const isComplete =
    p1Pref !== null &&
    p2Pref !== null &&
    umuxCap !== null &&
    umuxEase !== null &&
    (!isWebcamActive || webcamRel !== null);

  const handleSubmit = () => {
    if (!isComplete) {
      setShowMissing(true);
      return;
    }

    const cap = umuxCap!;
    const ease = umuxEase!;
    // UMUX-Lite (Lewis, Utesch & Maher, 2013): ((Q1 - 1) + (Q2 - 1)) / 12 * 100
    const umuxLite = Math.round((((cap - 1) + (ease - 1)) / 12) * 1000) / 10;
    // Regression-calibrated SUS equivalent: 0.65 * UMUX-Lite + 22.9
    const susEq = Math.round((0.65 * umuxLite + 22.9) * 10) / 10;

    const p1Idx = p1Pref === 'NO_PREFERENCE' ? -1 : part1Order.indexOf(p1Pref!);
    const p2Idx = p2Pref === 'NO_PREFERENCE' ? -1 : part2Order.indexOf(p2Pref!);

    onSubmit({
      part1_preferred_condition: p1Pref!,
      part1_preferred_label:
        p1Idx >= 0 ? getBlindedConditionLabel(1, p1Idx + 1) : 'No Preference',
      part2_preferred_condition: p2Pref!,
      part2_preferred_label:
        p2Idx >= 0 ? getBlindedConditionLabel(2, p2Idx + 1) : 'No Preference',
      umux_capabilities: cap,
      umux_ease: ease,
      umux_lite_score: umuxLite,
      sus_equivalent_score: susEq,
      webcam_reliability: isWebcamActive ? webcamRel! : 0,
      overall_comment: comment.trim() || undefined,
      timestamp_iso: new Date().toISOString()
    });
  };

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-[10550] flex items-center justify-center bg-black/82 p-4 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wrap-up-survey-title"
    >
      <motion.div
        initial={{ opacity: 0, y: 8, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-[14px] border border-border bg-card"
      >
        {/* Header */}
        <div className="border-b border-border px-6 py-5">
          <div className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-brand">
            FINAL WRAP-UP · 최종 종합 설문 (30 SEC)
          </div>
          <h2
            id="wrap-up-survey-title"
            className="mt-1 font-heading text-xl font-semibold tracking-[-0.025em] text-foreground"
          >
            Overall Preference &amp; System Usability
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            전체 실험을 마친 소감과 선호 시스템, 전반적 사용성을 선택해 주세요.
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 divide-y divide-border overflow-y-auto px-6">
          {/* 01 · Forced-Choice Preferences */}
          <div className="space-y-4 py-5">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
              01 · Overall Preference · 선호 시스템 선택
            </div>

            {/* Part 1 Preference */}
            <div className="space-y-2">
              <div className="text-sm font-medium text-foreground">
                Which Part 1 audio profile made hazard directions clearest overall?
              </div>
              <div className="text-xs text-muted-foreground">
                1단계 오디오 프로필 중 방향 인지가 가장 명확했던 것은 무엇인가요?
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
                {part1Order.map((cond, idx) => {
                  const selected = p1Pref === cond;
                  return (
                    <button
                      key={cond}
                      type="button"
                      onClick={() => setP1Pref(cond)}
                      className={`cursor-pointer rounded-md border px-3 py-2 text-left transition-colors ${
                        selected
                          ? 'border-brand bg-brand-tint text-foreground'
                          : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                      }`}
                    >
                      <div className="font-mono text-xs font-semibold">
                        #{idx + 1} {getBlindedConditionLabel(1, idx + 1)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-tertiary">
                        {getBlindedConditionLabelKo(1, idx + 1)}
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setP1Pref('NO_PREFERENCE')}
                  className={`cursor-pointer rounded-md border px-3 py-2 text-left transition-colors ${
                    p1Pref === 'NO_PREFERENCE'
                      ? 'border-brand bg-brand-tint text-foreground'
                      : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold">No Preference</div>
                  <div className="mt-0.5 text-[11px] text-tertiary">차이 없음</div>
                </button>
              </div>
            </div>

            {/* Part 2 Preference */}
            <div className="space-y-2 pt-2">
              <div className="text-sm font-medium text-foreground">
                Which Part 2 alert system would you prefer in your real car?
              </div>
              <div className="text-xs text-muted-foreground">
                2단계 경보 시스템 중 실제 차량에 탑재된다면 어느 쪽을 더 선호하시나요?
              </div>
              <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                {part2Order.map((cond, idx) => {
                  const selected = p2Pref === cond;
                  return (
                    <button
                      key={cond}
                      type="button"
                      onClick={() => setP2Pref(cond)}
                      className={`cursor-pointer rounded-md border px-3 py-2 text-left transition-colors ${
                        selected
                          ? 'border-brand bg-brand-tint text-foreground'
                          : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                      }`}
                    >
                      <div className="font-mono text-xs font-semibold">
                        #{idx + 1} {getBlindedConditionLabel(2, idx + 1)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-tertiary">
                        {getBlindedConditionLabelKo(2, idx + 1)}
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setP2Pref('NO_PREFERENCE')}
                  className={`cursor-pointer rounded-md border px-3 py-2 text-left transition-colors ${
                    p2Pref === 'NO_PREFERENCE'
                      ? 'border-brand bg-brand-tint text-foreground'
                      : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                  }`}
                >
                  <div className="font-mono text-xs font-semibold">No Preference</div>
                  <div className="mt-0.5 text-[11px] text-tertiary">차이 없음</div>
                </button>
              </div>
            </div>
          </div>

          {/* 02 · Standardized UMUX-Lite Usability (1-7) */}
          <div className="space-y-4 py-5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                02 · Standardized Usability (UMUX-Lite · 1–7)
              </span>
              <span className="rounded-full border border-success/35 bg-success/10 px-2 py-0.5 font-mono text-[10px] text-success">
                Higher is better · 높을수록 좋음
              </span>
            </div>

            {/* UMUX Q1 */}
            <div className="space-y-2">
              <div className="text-sm font-medium text-foreground">
                The 3D spatial &amp; gaze-based alert capabilities meet the needs of highway hazard awareness.
              </div>
              <div className="text-xs text-muted-foreground">
                3D 공간 음향 및 시선 연동 경보 기능은 고속도로 위험 인지 요구를 충분히 충족합니다.
              </div>
              <div className="grid grid-cols-7 gap-1.5 pt-1">
                {LIKERT_7.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setUmuxCap(val)}
                    className={`flex h-9 cursor-pointer items-center justify-center rounded-md border font-mono text-xs font-semibold tabular-nums transition-colors ${
                      umuxCap === val
                        ? 'border-brand bg-brand text-primary-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-[11px] text-tertiary">
                <span>1 = Strongly disagree · 전혀 그렇지 않다</span>
                <span>7 = Strongly agree · 매우 그렇다</span>
              </div>
            </div>

            {/* UMUX Q2 */}
            <div className="space-y-2 pt-2">
              <div className="text-sm font-medium text-foreground">
                Overall, this alert system is easy to use.
              </div>
              <div className="text-xs text-muted-foreground">
                전반적으로 이 경보 시스템은 사용하기 쉽습니다.
              </div>
              <div className="grid grid-cols-7 gap-1.5 pt-1">
                {LIKERT_7.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setUmuxEase(val)}
                    className={`flex h-9 cursor-pointer items-center justify-center rounded-md border font-mono text-xs font-semibold tabular-nums transition-colors ${
                      umuxEase === val
                        ? 'border-brand bg-brand text-primary-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-[11px] text-tertiary">
                <span>1 = Strongly disagree · 전혀 그렇지 않다</span>
                <span>7 = Strongly agree · 매우 그렇다</span>
              </div>
            </div>
          </div>

          {/* 03 · Webcam Gaze Reliability Check */}
          {isWebcamActive && (
            <div className="space-y-3 py-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
                03 · Gaze Tracker Reliability · 시선 추적 안정성 확인
              </div>
              <div className="text-sm font-medium text-foreground">
                How reliably did the webcam detect your mirror glances during Part 2?
              </div>
              <div className="text-xs text-muted-foreground">
                2단계에서 웹캠이 좌·후·우 미러 시선 확인을 얼마나 안정적으로 감지했습니까?
              </div>
              <div className="grid grid-cols-7 gap-1.5 pt-1">
                {LIKERT_7.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setWebcamRel(val)}
                    className={`flex h-9 cursor-pointer items-center justify-center rounded-md border font-mono text-xs font-semibold tabular-nums transition-colors ${
                      webcamRel === val
                        ? 'border-brand bg-brand text-primary-foreground'
                        : 'border-border bg-background/50 text-muted-foreground hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
              <div className="flex justify-between text-[11px] text-tertiary">
                <span>1 = Very unreliable · 매우 불안정</span>
                <span>7 = Very reliable · 매우 안정적</span>
              </div>
            </div>
          )}

          {/* 04 · Open Feedback */}
          <div className="space-y-1.5 py-4">
            <label
              htmlFor="wrap-up-comment"
              className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary"
            >
              Optional Comment · 자유 의견 (선택)
            </label>
            <Input
              id="wrap-up-comment"
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={300}
              placeholder="What stood out most, or what felt awkward? / 가장 좋았거나 어색했던 점을 자유롭게 적어 주세요"
              className="h-9 text-xs"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-col justify-between gap-3 border-t border-border bg-popover/40 px-6 py-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {showMissing && !isComplete ? (
              <>
                <AlertCircle size={14} className="shrink-0 text-warning" />
                <span className="text-warning">
                  Please answer all preference and 1–7 rating items to finish. · 모든 항목을 선택해 주세요.
                </span>
              </>
            ) : (
              <span>Results &amp; debrief will appear immediately after saving. · 저장 후 결과 요약이 표시됩니다.</span>
            )}
          </div>

          <Button
            type="button"
            variant="default"
            disabled={isSubmitting}
            onClick={handleSubmit}
            className="h-9 px-5 text-sm font-medium"
          >
            <CheckCircle2 size={15} strokeWidth={1.75} />
            {isSubmitting ? 'Saving... · 저장 중...' : 'Finish Study & View Debrief · 완료 및 결과 보기'}
          </Button>
        </div>
      </motion.div>
    </div>
  );
};
