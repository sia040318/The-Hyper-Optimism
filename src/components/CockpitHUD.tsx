import React from 'react';
import { GazeZone } from '../types/gaze';
import { ProxyTarget } from '../types/threats';

interface CockpitHUDProps {
  currentGaze: GazeZone;
  activeTarget: ProxyTarget | null;
  isSilenced: boolean;
  onSelectGaze: (zone: GazeZone) => void;
}

export const CockpitHUD: React.FC<CockpitHUDProps> = ({
  currentGaze,
  activeTarget,
  isSilenced,
  onSelectGaze
}) => {
  const mirrors: Array<{
    zone: GazeZone;
    target: ProxyTarget;
    title: string;
    keyCode: string;
  }> = [
    { zone: 'LEFT_MIRROR', target: 'LEFT_MIRROR', title: 'Left Mirror', keyCode: '1' },
    { zone: 'REAR_MIRROR', target: 'REAR_MIRROR', title: 'Rear-View', keyCode: '4' },
    { zone: 'RIGHT_MIRROR', target: 'RIGHT_MIRROR', title: 'Right Mirror', keyCode: '3' }
  ];

  return (
    <div className="grid shrink-0 grid-cols-1 divide-y divide-border border-b border-border bg-card/30 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      {mirrors.map((m) => {
        const isAlert = activeTarget === m.target && !isSilenced;
        const isSilencedTarget = activeTarget === m.target && isSilenced;
        const isFocused = currentGaze === m.zone;
        const verified = isFocused || isSilencedTarget;

        return (
          <button
            key={m.zone}
            type="button"
            onClick={() => onSelectGaze(m.zone)}
            className={`flex cursor-pointer items-center justify-between px-3.5 py-2 text-left transition-colors ${
              verified
                ? 'bg-success/10'
                : isAlert
                  ? 'bg-danger/10'
                  : 'hover:bg-secondary/60'
            }`}
          >
            <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-muted-foreground">
              {m.title} <span className="text-tertiary">[{m.keyCode}]</span>
            </span>

            <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium">
              <span
                className={`size-1.5 rounded-full ${
                  verified ? 'bg-success' : isAlert ? 'bg-danger' : 'bg-tertiary'
                }`}
              />
              <span
                className={
                  verified ? 'text-success' : isAlert ? 'text-danger' : 'text-muted-foreground'
                }
              >
                {isSilencedTarget
                  ? 'Muted'
                  : isFocused && isAlert
                    ? 'Verified'
                    : isAlert
                      ? 'Alert'
                      : isFocused
                        ? 'Locked'
                        : 'Clear'}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
};
