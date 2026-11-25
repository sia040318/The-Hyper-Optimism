import React from 'react';
import { ScenarioType } from '../types/threats';

interface ScenarioPanelProps {
  currentScenario: ScenarioType;
  onSelectScenario: (scenario: ScenarioType) => void;
}

export const ScenarioPanel: React.FC<ScenarioPanelProps> = ({
  currentScenario,
  onSelectScenario
}) => {
  const scenarios: Array<{
    type: ScenarioType;
    label: string;
    code: string;
  }> = [
    { type: 'BLIND_SPOT_LEFT', label: 'Left Blind Spot', code: '−90°' },
    { type: 'BLIND_SPOT_RIGHT', label: 'Right Blind Spot', code: '+90°' },
    { type: 'REAR_TAILGATER', label: 'Rear Tailgater', code: '180°' },
    { type: 'FRONT_CUT_IN', label: 'Forward Cut-In', code: '0°' },
    { type: 'ORBIT_360', label: 'Continuous Orbit', code: '360°' },
    { type: 'MANUAL', label: 'Manual Radar Drag', code: 'XY' }
  ];

  return (
    <div className="space-y-3 p-4">
      <div className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-tertiary">
        Traffic Scenarios
      </div>

      <div className="space-y-0.5">
        {scenarios.map((sc) => {
          const active = currentScenario === sc.type;
          return (
            <button
              key={sc.type}
              type="button"
              onClick={() => onSelectScenario(sc.type)}
              className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                active
                  ? 'bg-secondary font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-popover/60 hover:text-foreground'
              }`}
            >
              <span className="flex items-center gap-2">
                <span
                  className={`size-1.5 rounded-full ${
                    active ? 'bg-brand' : 'bg-transparent'
                  }`}
                />
                <span>{sc.label}</span>
              </span>
              <span className="font-mono text-[10px] text-tertiary">{sc.code}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
