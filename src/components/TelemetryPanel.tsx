import React from 'react';
import { ThreatObstacle } from '../types/threats';
import { GazeZone, HeadPose, InputMode } from '../types/gaze';
import { calculateUrgency } from '../utils/threatScenarios';

interface TelemetryPanelProps {
  primaryThreat: ThreatObstacle | null;
  currentGaze: GazeZone;
  dwellTimeMs: number;
  headPose: HeadPose;
  inputMode: InputMode;
  isCvConnected: boolean;
  isCarlaConnected?: boolean;
  irisRatio?: number | null;
  onSimulateGaze: (zone: GazeZone) => void;
}

export const TelemetryPanel: React.FC<TelemetryPanelProps> = ({
  primaryThreat,
  currentGaze,
  dwellTimeMs,
  headPose,
  inputMode,
  isCvConnected,
  isCarlaConnected = false,
  irisRatio,
  onSimulateGaze
}) => {
  const urgency = primaryThreat ? calculateUrgency(primaryThreat.distance) : 'SAFE';

  const urgencyDotClass =
    urgency === 'CRITICAL'
      ? 'bg-danger'
      : urgency === 'WARNING'
        ? 'bg-warning'
        : urgency === 'AWARENESS'
          ? 'bg-brand'
          : 'bg-success';

  const urgencyTextClass =
    urgency === 'CRITICAL'
      ? 'text-danger'
      : urgency === 'WARNING'
        ? 'text-warning'
        : urgency === 'AWARENESS'
          ? 'text-brand'
          : 'text-success';

  const sourceLabel =
    inputMode === 'IN_BROWSER_WEBCAM'
      ? 'MediaPipe'
      : isCvConnected && inputMode === 'CV_WEBSOCKET'
        ? 'Python WS'
        : 'Sim';

  return (
    <div className="space-y-4 p-4">
      <div className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-tertiary">
        Telemetry Inspector
      </div>

      {/* Specification Readout Rows */}
      <dl className="divide-y divide-border/60 text-xs">
        <div className="flex items-baseline justify-between gap-2 py-1.5 first:pt-0">
          <dt className="text-muted-foreground">Target</dt>
          <dd className="max-w-[155px] truncate font-mono text-[11px] text-foreground">
            {primaryThreat ? primaryThreat.name : '—'}
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Vector</dt>
          <dd className="font-mono text-[11px] tabular-nums text-foreground">
            {primaryThreat
              ? `${primaryThreat.azimuth > 0 ? '+' : ''}${primaryThreat.azimuth.toFixed(1)}° · ${primaryThreat.distance.toFixed(1)} m`
              : '--'}
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Proxy Zone</dt>
          <dd className="font-mono text-[11px] text-foreground">
            {primaryThreat ? primaryThreat.proxyTarget : 'NONE'}
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Urgency</dt>
          <dd className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium">
            <span className={`size-1.5 rounded-full ${urgencyDotClass}`} />
            <span className={urgencyTextClass}>
              {urgency === 'SAFE' ? 'NOMINAL' : urgency}
            </span>
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Gaze Lock</dt>
          <dd className="font-mono text-[11px] tabular-nums text-foreground">
            <span className={currentGaze !== 'CENTER' ? 'text-success' : 'text-foreground'}>
              {currentGaze}
            </span>
            <span className="text-tertiary"> · {dwellTimeMs}ms</span>
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-2 py-1.5">
          <dt className="text-muted-foreground">Head Pose</dt>
          <dd className="font-mono text-[11px] tabular-nums text-foreground">
            {headPose.yaw > 0 ? `+${headPose.yaw.toFixed(1)}` : headPose.yaw.toFixed(1)}° /{' '}
            {headPose.pitch > 0 ? `+${headPose.pitch.toFixed(1)}` : headPose.pitch.toFixed(1)}°
          </dd>
        </div>

        {irisRatio !== undefined && irisRatio !== null && (
          <div className="flex items-baseline justify-between gap-2 py-1.5">
            <dt className="text-muted-foreground">Iris Ratio</dt>
            <dd className="font-mono text-[11px] tabular-nums text-foreground">
              {irisRatio.toFixed(2)}
            </dd>
          </div>
        )}

        <div className="flex items-baseline justify-between gap-2 py-1.5 last:pb-0">
          <dt className="text-muted-foreground">Telemetry</dt>
          <dd className="font-mono text-[11px] text-muted-foreground">
            {isCarlaConnected ? 'CARLA' : 'Internal 3D'} · {sourceLabel}
          </dd>
        </div>
      </dl>

      {/* Manual Gaze Keycap Bar */}
      <div className="space-y-1.5 pt-1">
        <span className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
          Manual Gaze
        </span>
        <div className="grid grid-cols-4 divide-x divide-border overflow-hidden rounded-md border border-border bg-background/50">
          {[
            { zone: 'LEFT_MIRROR' as const, label: '1 · L' },
            { zone: 'CENTER' as const, label: '2 · Fwd' },
            { zone: 'REAR_MIRROR' as const, label: '4 · Rear' },
            { zone: 'RIGHT_MIRROR' as const, label: '3 · R' }
          ].map((g) => {
            const active = currentGaze === g.zone;
            return (
              <button
                key={g.zone}
                type="button"
                onClick={() => onSimulateGaze(g.zone)}
                className={`h-8 cursor-pointer font-mono text-[10.5px] transition-colors ${
                  active
                    ? 'bg-secondary font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                }`}
              >
                {g.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
