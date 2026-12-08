import React, { useRef, useEffect, useState } from 'react';
import { Camera, ChevronDown, ChevronUp, AlertCircle } from 'lucide-react';
import { inBrowserVision } from '../services/InBrowserVisionService';
import { GazeZone, HeadPose, InBrowserVisionDiagnostics } from '../types/gaze';
import { ProxyTarget } from '../types/threats';
import { STUDY_PARAMETERS } from '../config/studyConfig';
import { Button } from '@/components/ui/button';

interface DriverCameraPIPProps {
  currentGaze: GazeZone;
  headPose: HeadPose;
  activeThreatTarget: ProxyTarget | null;
  isSilenced: boolean;
  isSuspended?: boolean;
  onCameraActiveChange: (active: boolean) => void;
}

export const DriverCameraPIP: React.FC<DriverCameraPIPProps> = ({
  currentGaze,
  headPose,
  activeThreatTarget,
  isSilenced,
  isSuspended = false,
  onCameraActiveChange
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isCameraActive, setIsCameraActive] = useState(() => inBrowserVision.getIsRunning());
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(true);
  const [diagnostics, setDiagnostics] = useState<InBrowserVisionDiagnostics | null>(null);

  useEffect(() => {
    const running = inBrowserVision.getIsRunning();
    setIsCameraActive(running);
    if (!isSuspended && running && isExpanded && videoRef.current) {
      inBrowserVision.attachVideoElement(videoRef.current);
    }
    const unsub = inBrowserVision.subscribe((msg) => {
      if (isSuspended) return;
      if (!isCameraActive && inBrowserVision.getIsRunning()) {
        setIsCameraActive(true);
        if (videoRef.current) inBrowserVision.attachVideoElement(videoRef.current);
      }
      if (msg.diagnostics) setDiagnostics(msg.diagnostics);
    });
    return () => unsub();
  }, [isExpanded, isCameraActive, isSuspended]);

  useEffect(() => {
    if (isSuspended) return;
    let animId: number;
    const renderOverlay = () => {
      if (isCameraActive && canvasRef.current && videoRef.current) {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
          }
          inBrowserVision.drawDebugOverlay(canvas);
        }
      }
      animId = requestAnimationFrame(renderOverlay);
    };
    animId = requestAnimationFrame(renderOverlay);
    return () => cancelAnimationFrame(animId);
  }, [isCameraActive, isSuspended]);

  const handleToggleCamera = async () => {
    setErrorMessage(null);

    if (isCameraActive) {
      inBrowserVision.stop();
      setIsCameraActive(false);
      onCameraActiveChange(false);
      setDiagnostics(null);
    } else {
      if (!videoRef.current) return;
      setIsLoading(true);
      const success = await inBrowserVision.start(videoRef.current);
      setIsLoading(false);

      if (success) {
        setIsCameraActive(true);
        onCameraActiveChange(true);
      } else {
        setErrorMessage('Webcam unavailable or permission denied.');
        setIsCameraActive(false);
        onCameraActiveChange(false);
      }
    }
  };

  const isTargetMatched = Boolean(activeThreatTarget && currentGaze === activeThreatTarget);

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-tertiary">
            Optical Gaze
          </span>
          {isCameraActive && (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-success">
              <span className="size-1.5 rounded-full bg-success" />
              Live
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isCameraActive && (
            <button
              type="button"
              onClick={handleToggleCamera}
              className="cursor-pointer font-mono text-[10px] text-muted-foreground hover:text-danger"
            >
              Stop
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
            title={isExpanded ? 'Collapse' : 'Expand'}
          >
            {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>
      </div>

      {isExpanded && (
        <>
          <div
            className={`relative aspect-[4/3] w-full overflow-hidden rounded-md border bg-background transition-colors ${isTargetMatched ? 'border-success/60' : 'border-border'
              }`}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`absolute inset-0 h-full w-full -scale-x-100 object-cover ${isCameraActive ? 'opacity-100' : 'pointer-events-none opacity-0'
                }`}
            />

            <canvas
              ref={canvasRef}
              className={`pointer-events-none absolute inset-0 h-full w-full ${isCameraActive ? 'opacity-100' : 'opacity-0'
                }`}
            />

            {!isCameraActive && (
              <div className="absolute inset-0 flex h-full flex-col items-center justify-center gap-2.5 p-4 text-center">
                <Camera size={18} strokeWidth={1.5} className="text-tertiary" />
                <p className="max-w-[190px] text-[11.5px] leading-relaxed text-muted-foreground">
                  Local MediaPipe head pose &amp; iris gaze tracking
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isLoading}
                  onClick={handleToggleCamera}
                  className="h-7 px-3 text-[11px]"
                >
                  {isLoading ? 'Starting...' : 'Enable Camera'}
                </Button>
              </div>
            )}

            {isCameraActive && isSilenced && isTargetMatched && (
              <div className="absolute right-2 bottom-2 left-2 rounded bg-success/90 px-2 py-0.5 text-center font-mono text-[10px] font-semibold text-primary-foreground">
                CLOSED-LOOP MUTED
              </div>
            )}

            {isCameraActive && diagnostics && (
              <div className="absolute top-2 left-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-foreground">
                {diagnostics.fps} FPS · {diagnostics.latencyMs}ms
              </div>
            )}
          </div>

          {errorMessage && (
            <div className="flex items-center gap-1.5 text-[11px] text-danger">
              <AlertCircle size={12} className="shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {isCameraActive && (
            <div className="space-y-2">
              {diagnostics && (
                <div className="space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
                    <span>Dwell ({STUDY_PARAMETERS.gazeDwellConfirmationMs} ms)</span>
                    <span className="tabular-nums">{Math.round(diagnostics.dwellProgress * 100)}%</span>
                  </div>
                  <div className="h-px overflow-hidden bg-border">
                    <div
                      className="h-full transition-all duration-75"
                      style={{
                        width: `${diagnostics.dwellProgress * 100}%`,
                        backgroundColor: diagnostics.isConfirmed ? '#34d399' : '#38bdf8'
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-3 divide-x divide-border rounded-md border border-border bg-background/40 font-mono text-[10.5px] tabular-nums">
                <div className="py-1.5 text-center">
                  <span className="block text-[9px] text-tertiary">YAW</span>
                  <span className={Math.abs(headPose.yaw) >= 14 ? 'text-warning' : 'text-foreground'}>
                    {headPose.yaw}°
                  </span>
                </div>
                <div className="py-1.5 text-center">
                  <span className="block text-[9px] text-tertiary">PITCH</span>
                  <span className={headPose.pitch >= 10 ? 'text-warning' : 'text-foreground'}>
                    {headPose.pitch}°
                  </span>
                </div>
                <div className="py-1.5 text-center">
                  <span className="block text-[9px] text-tertiary">IRIS</span>
                  <span className="text-foreground">
                    {diagnostics?.irisRatio !== null && diagnostics?.irisRatio !== undefined
                      ? diagnostics.irisRatio.toFixed(2)
                      : '--'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
