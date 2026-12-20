import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CameraOff, FlaskConical, Loader2, RefreshCw, TriangleAlert, VideoOff } from 'lucide-react';
import type { AppSnapshot } from '@shared/types';
import { Badge, Button } from './ui';
import { CAMERA_LABEL, CAMERA_TONE } from '../lib/format';
import { store } from '../lib/store';
import { report } from '../lib/toast';

/**
 * Renders JPEG frames delivered over IPC onto a canvas. Decoding is async and
 * frames that arrive while one is decoding are dropped (latest wins), so a slow
 * decoder can never build a backlog.
 */
export function CameraView({
  snap,
  hud = true,
  actions,
  containerRef,
  overlay: hudOverlay
}: {
  snap: AppSnapshot;
  hud?: boolean;
  actions?: ReactNode;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  /** Drawn over the video (driving HUD). */
  overlay?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const cam = snap.camera;
  const cs = snap.settings.camera;
  const simulated = cam.mode === 'simulated' || (cam.phase === 'idle' && cs.source === 'simulated');

  useEffect(() => {
    const release = store.addCameraViewer();
    let decoding = false;
    let pending: Uint8Array | null = null;
    let disposed = false;
    const draw = async (data: Uint8Array) => {
      decoding = true;
      try {
        const bmp = await createImageBitmap(new Blob([data as BlobPart], { type: 'image/jpeg' }));
        const c = canvasRef.current;
        if (c && !disposed) {
          if (c.width !== bmp.width || c.height !== bmp.height) {
            c.width = bmp.width;
            c.height = bmp.height;
          }
          c.getContext('2d')?.drawImage(bmp, 0, 0);
          setHasFrame(true);
        }
        bmp.close();
      } catch {
        // A corrupt frame is skipped; the stream status in main reports persistent problems.
      } finally {
        decoding = false;
        if (pending && !disposed) {
          const next = pending;
          pending = null;
          void draw(next);
        }
      }
    };
    const off = window.rover.onCameraFrame((jpeg) => {
      if (decoding) pending = jpeg;
      else void draw(jpeg);
    });
    return () => {
      disposed = true;
      off();
      release();
    };
  }, []);

  useEffect(() => {
    if (cam.phase === 'idle' || cam.phase === 'error') setHasFrame(false);
  }, [cam.phase]);

  const showOverlay = cam.phase !== 'streaming' || !hasFrame;
  const connect = async () => report(await window.rover.cameraConnect());

  let overlay: ReactNode = null;
  if (showOverlay) {
    if (cam.phase === 'idle') {
      const configured = cs.source === 'simulated' || cs.url.trim() !== '';
      overlay = (
        <div className="stack">
          <VideoOff size={30} />
          <b>Camera off</b>
          <span className="muted">
            {configured ? (cs.source === 'simulated' ? 'Simulated top-down feed (simulator only).' : <code className="selectable">{cs.url}</code>) : 'No camera endpoint configured. Set it in Settings → Camera.'}
          </span>
          {configured && (
            <Button variant="primary" size="sm" onClick={connect}>
              Connect camera
            </Button>
          )}
        </div>
      );
    } else if (cam.phase === 'error') {
      overlay = (
        <div className="stack">
          <CameraOff size={30} className="text-danger" />
          <b>Camera unavailable</b>
          <span className="muted selectable">{cam.error}</span>
          <Button size="sm" icon={<RefreshCw size={14} />} onClick={connect}>
            Retry
          </Button>
        </div>
      );
    } else if (cam.phase === 'stalled') {
      overlay = (
        <div className="stack">
          <TriangleAlert size={28} className="text-warn" />
          <b>Stream stalled</b>
          <span className="muted">No frames for over 3 s. The last image may be outdated.</span>
        </div>
      );
    } else {
      overlay = (
        <div className="stack">
          <Loader2 size={28} className="spin" />
          <b>{cam.phase === 'reconnecting' ? `Reconnecting (attempt ${cam.reconnectAttempt})` : 'Connecting to camera…'}</b>
          {cam.error && <span className="muted">{cam.error}</span>}
        </div>
      );
    }
  }

  return (
    <div className={`camera ${cs.mirror ? 'mirror' : ''} ${cs.rotate180 ? 'rot180' : ''} ${hudOverlay ? 'with-hud' : ''}`} ref={containerRef}>
      <canvas ref={canvasRef} aria-label={simulated ? 'Simulated camera feed' : 'Live camera feed'} role="img" />
      {showOverlay && <div className="camera-overlay" style={cam.phase === 'stalled' ? { background: 'rgba(5,6,8,.55)' } : undefined}>{overlay}</div>}
      {hudOverlay}
      {hud && (
        <div className="camera-hud">
          <Badge tone={CAMERA_TONE[cam.phase]} dot pulse={cam.phase === 'streaming'}>
            {CAMERA_LABEL[cam.phase]}
          </Badge>
          {simulated && (
            <Badge tone="sim">
              <FlaskConical size={11} /> SIMULATED FEED
            </Badge>
          )}
          {cam.phase === 'streaming' && cam.measuredFps !== null && <Badge>{cam.measuredFps} fps measured</Badge>}
          <span className="spacer" />
          <span style={{ pointerEvents: 'auto', display: 'flex', gap: 6 }}>{actions}</span>
        </div>
      )}
    </div>
  );
}
