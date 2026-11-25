import React from 'react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Volume2, VolumeX } from 'lucide-react';
import { InputMode } from '../types/gaze';

export type WorkspaceMode = 'SIMULATOR' | 'STUDY' | 'ADMIN';

interface HeaderHUDProps {
  activeWorkspace: WorkspaceMode;
  onSelectWorkspace: (mode: WorkspaceMode) => void;
  isAudioActive: boolean;
  onToggleAudio: () => void;
  cvMode: InputMode;
  isCvConnected: boolean;
}

export const HeaderHUD: React.FC<HeaderHUDProps> = ({
  activeWorkspace,
  onSelectWorkspace,
  isAudioActive,
  onToggleAudio,
  cvMode,
  isCvConnected
}) => {
  const visionLive = cvMode === 'IN_BROWSER_WEBCAM' || (cvMode === 'CV_WEBSOCKET' && isCvConnected);

  const navItems: Array<{ id: WorkspaceMode; label: string }> = [
    { id: 'SIMULATOR', label: 'Simulator' },
    { id: 'STUDY', label: 'Evaluation' },
    { id: 'ADMIN', label: 'Analytics' }
  ];

  return (
    <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur-md sm:px-5">
      {/* Left: Architectural Identity */}
      <div className="flex items-center gap-2.5">
        <span
          className={`size-2 shrink-0 rounded-[2px] ${
            isAudioActive ? 'bg-success' : 'bg-foreground'
          }`}
        />
        <span className="font-heading text-sm font-semibold tracking-[-0.02em] text-foreground">
          AURA
        </span>
        <span className="hidden text-tertiary md:inline">/</span>
        <span className="hidden text-xs text-muted-foreground md:inline">
          Spatial ADAS Studio
        </span>
      </div>

      {/* Center: Mode Switcher */}
      <nav
        aria-label="Workspace navigation"
        className="inline-flex items-center rounded-md border border-border bg-card p-0.5"
      >
        {navItems.map((tab) => {
          const active = activeWorkspace === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectWorkspace(tab.id)}
              className={`relative cursor-pointer rounded-[4px] px-3 py-1 text-xs font-medium transition-colors ${
                active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="workspaceNav"
                  transition={{ type: 'spring', stiffness: 420, damping: 36, mass: 0.8 }}
                  className="absolute inset-0 rounded-[4px] bg-secondary"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Quiet Status & Primary Action */}
      <div className="flex items-center gap-3">
        <div className="hidden items-center gap-2 font-mono text-[11px] text-muted-foreground sm:flex">
          <span className={`size-1.5 rounded-full ${visionLive ? 'bg-success' : 'bg-tertiary'}`} />
          <span>
            {cvMode === 'IN_BROWSER_WEBCAM'
              ? 'Webcam'
              : cvMode === 'CV_WEBSOCKET' && isCvConnected
                ? 'Python CV'
                : 'Sim Keys'}
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleAudio}
          className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs font-medium transition-colors hover:border-border-strong hover:bg-secondary"
          title={isAudioActive ? 'Mute 3D Spatial Audio' : 'Enable 3D HRTF Spatial Audio'}
        >
          {isAudioActive ? (
            <>
              <Volume2 size={13} strokeWidth={1.75} className="text-success" />
              <span className="hidden text-foreground sm:inline">Audio On</span>
            </>
          ) : (
            <>
              <VolumeX size={13} strokeWidth={1.75} className="text-muted-foreground" />
              <span className="hidden text-muted-foreground sm:inline">Muted</span>
            </>
          )}
        </button>

        {activeWorkspace === 'SIMULATOR' && (
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => onSelectWorkspace('STUDY')}
            className="h-8 px-3 text-xs font-medium"
          >
            Run Study
          </Button>
        )}
      </div>
    </header>
  );
};
