import { useRef } from 'react';
import { Copy, Maximize, Plug, RefreshCw, RotateCw, SquareSplitHorizontal, Unplug } from 'lucide-react';
import type { AppSnapshot } from '@shared/types';
import { Button, Notice, Panel } from '../components/ui';
import { CameraView } from '../components/CameraView';
import { CAMERA_LABEL, fmtAge } from '../lib/format';
import { useNow } from '../lib/store';
import { pushToast, report } from '../lib/toast';
import type { Route } from '../components/Shell';

export function CameraScreen({ snap, onNavigate }: { snap: AppSnapshot; onNavigate: (r: Route) => void }) {
  const cam = snap.camera;
  const cs = snap.settings.camera;
  const now = useNow(1000);
  const boxRef = useRef<HTMLDivElement>(null);
  const running = cam.phase !== 'idle' && cam.phase !== 'error';
  const endpoint = cs.source === 'simulated' ? 'simulator://top-down' : cs.url;

  const toggle = async (key: 'mirror' | 'rotate180') => report(await window.rover.updateSettings({ camera: { [key]: !cs[key] } }));

  return (
    <div className="page camera-view-page">
      {!endpoint && (
        <Notice tone="warn">
          No camera endpoint is configured. The stock Elegoo ESP32-CAM firmware is <i>reported</i> to serve MJPEG at <code>http://192.168.4.1:81/stream</code> on its own Wi-Fi access point, but this has <b>not been verified</b> for your
          module.{' '}
          <a href="#" onClick={(e) => (e.preventDefault(), onNavigate('settings'))}>
            Configure it in Settings → Camera.
          </a>
        </Notice>
      )}
      <Panel
        flush
        title="Camera"
        actions={
          <>
            <Button size="sm" variant="ghost" icon={<SquareSplitHorizontal size={14} />} aria-pressed={cs.mirror} onClick={() => toggle('mirror')} title="Mirror horizontally">
              {cs.mirror ? 'Mirrored' : 'Mirror'}
            </Button>
            <Button size="sm" variant="ghost" icon={<RotateCw size={14} />} aria-pressed={cs.rotate180} onClick={() => toggle('rotate180')} title="Rotate 180°">
              {cs.rotate180 ? 'Rotated' : 'Rotate 180°'}
            </Button>
            <Button size="sm" variant="ghost" icon={<Maximize size={14} />} onClick={() => void boxRef.current?.requestFullscreen()} disabled={!running} title="Full screen (Esc to exit)">
              Full screen
            </Button>
            {running ? (
              <>
                <Button size="sm" icon={<RefreshCw size={14} />} onClick={async () => report(await window.rover.cameraConnect())}>
                  Reconnect
                </Button>
                <Button size="sm" icon={<Unplug size={14} />} onClick={async () => report(await window.rover.cameraDisconnect())}>
                  Disconnect
                </Button>
              </>
            ) : (
              <Button size="sm" variant="primary" icon={<Plug size={14} />} onClick={async () => report(await window.rover.cameraConnect())} disabled={!endpoint}>
                Connect
              </Button>
            )}
          </>
        }
      >
        <div style={{ padding: 8 }}>
          <CameraView snap={snap} containerRef={boxRef} />
        </div>
      </Panel>

      <div className="grid-2">
        <Panel title="Stream">
          <div className="kv">
            <div>Status</div>
            <div>{CAMERA_LABEL[cam.phase]}</div>
            <div>Source</div>
            <div>{cam.mode === 'simulated' || cs.source === 'simulated' ? 'Simulated (generated frames)' : cs.mode === 'mjpeg' ? 'MJPEG stream' : `Snapshot polling every ${cs.snapshotIntervalMs} ms`}</div>
            <div>Measured frame rate</div>
            <div>{cam.measuredFps !== null ? `${cam.measuredFps} fps` : '—'}</div>
            <div>Measured bandwidth</div>
            <div>{cam.kbps !== null ? `${cam.kbps} kbit/s` : '—'}</div>
            <div>Frames received</div>
            <div>{cam.frameCount}</div>
            <div>Last frame</div>
            <div>{fmtAge(cam.lastFrameAt, now)}</div>
            <div>Content type</div>
            <div>{cam.contentType ?? '—'}</div>
            <div>Last error</div>
            <div>{cam.error ?? '—'}</div>
          </div>
        </Panel>
        <Panel
          title="Endpoint"
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={<Copy size={14} />}
              disabled={!endpoint}
              onClick={async () => {
                if (report(await window.rover.copyText(endpoint))) pushToast('success', 'Endpoint copied.');
              }}
            >
              Copy
            </Button>
          }
        >
          <div className="stack">
            <code className="selectable" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>
              {endpoint || 'not configured'}
            </code>
            <div className="field-help">
              Frames are fetched by the app's main process and drawn here, so the video path is fully separate from motor control. Frame rate and bandwidth are measured, not nominal. End-to-end latency is not
              measured.
            </div>
            <div className="field-help">To reach an ESP32-CAM in access-point mode, this computer must join the camera's Wi-Fi network. A USB serial link to the UNO is unaffected by that.</div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
