import React from 'react';
import { PanningModel, SoundType } from '../types/audio';
import { ProxyTarget } from '../types/threats';

interface AudioControlPanelProps {
  isAudioActive: boolean;
  onToggleAudio: () => void;
  volume: number;
  onVolumeChange: (vol: number) => void;
  panningModel: PanningModel;
  onPanningChange: (model: PanningModel) => void;
  soundType: SoundType;
  onSoundTypeChange: (sound: SoundType) => void;
  onTestDirection: (target: ProxyTarget) => void;
}

export const AudioControlPanel: React.FC<AudioControlPanelProps> = ({
  isAudioActive,
  onToggleAudio,
  volume,
  onVolumeChange,
  panningModel,
  onPanningChange,
  soundType,
  onSoundTypeChange,
  onTestDirection
}) => {
  return (
    <div className="space-y-4 p-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-tertiary">
          Acoustic Engine
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
          <span className={`size-1.5 rounded-full ${isAudioActive ? 'bg-success' : 'bg-tertiary'}`} />
          <span className={isAudioActive ? 'text-foreground' : 'text-muted-foreground'}>
            {isAudioActive ? 'Active' : 'Muted'}
          </span>
        </span>
      </div>

      {/* Spatial Output Toggle */}
      <div className="flex items-center justify-between">
        <span className="text-xs text-foreground">Spatial Output</span>
        <button
          onClick={onToggleAudio}
          type="button"
          aria-label="Toggle Sound"
          className={`relative flex h-5 w-9 cursor-pointer items-center rounded-full border p-0.5 transition-colors ${
            isAudioActive
              ? 'border-success/50 bg-success/20'
              : 'border-border bg-secondary'
          }`}
        >
          <span
            className={`size-3.5 rounded-full transition-transform ${
              isAudioActive ? 'translate-x-4 bg-success' : 'translate-x-0 bg-muted-foreground'
            }`}
          />
        </button>
      </div>

      {/* Master Gain */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Master Gain</span>
          <span className="font-mono text-[11px] tabular-nums text-foreground">
            {Math.round(volume * 100)}%
          </span>
        </div>
        <input
          type="range"
          aria-label="Master Volume"
          min="0"
          max="100"
          value={Math.round(volume * 100)}
          onChange={(e) => onVolumeChange(parseFloat(e.target.value) / 100)}
          className="aura-range w-full"
        />
      </div>

      {/* Panning Model */}
      <div className="space-y-1.5">
        <span className="block text-xs text-muted-foreground">Panning Model</span>
        <div className="grid grid-cols-2 rounded-md border border-border bg-background/60 p-0.5">
          {[
            { id: 'HRTF' as const, label: 'HRTF 3D' },
            { id: 'equalpower' as const, label: 'Stereo ILD' }
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onPanningChange(m.id)}
              className={`cursor-pointer rounded-[4px] py-1 text-[11px] font-medium transition-colors ${
                panningModel === m.id
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Waveform */}
      <div className="space-y-1.5">
        <span className="block text-xs text-muted-foreground">Waveform</span>
        <div className="grid grid-cols-3 rounded-md border border-border bg-background/60 p-0.5">
          {[
            { id: 'chime' as const, label: 'Chime' },
            { id: 'click_train' as const, label: 'Pulse' },
            { id: 'sine' as const, label: 'Sine' }
          ].map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => onSoundTypeChange(w.id)}
              className={`cursor-pointer rounded-[4px] py-1 text-[11px] font-medium transition-colors ${
                soundType === w.id
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {/* Directional Cue Test: Joined 2x2 Hairline Grid */}
      <div className="space-y-1.5">
        <span className="block font-mono text-[10px] uppercase tracking-[0.08em] text-tertiary">
          Directional Cue Test
        </span>
        <div className="grid grid-cols-2 divide-x divide-y divide-border overflow-hidden rounded-md border border-border bg-background/50">
          {[
            { target: 'LEFT_MIRROR' as const, label: 'Left −90°' },
            { target: 'RIGHT_MIRROR' as const, label: 'Right +90°' },
            { target: 'REAR_MIRROR' as const, label: 'Rear 180°' },
            { target: 'FRONT_WINDSHIELD' as const, label: 'Front 0°' }
          ].map((btn) => (
            <button
              key={btn.target}
              type="button"
              onClick={() => onTestDirection(btn.target)}
              className="h-8 cursor-pointer font-mono text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
