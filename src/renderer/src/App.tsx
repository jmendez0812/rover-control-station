import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Sidebar, StatusBar, SimBanner, ROUTES, type Route } from './components/Shell';
import { Toasts } from './components/ui';
import { store, useSnapshot } from './lib/store';
import { Dashboard } from './screens/Dashboard';
import { Drive } from './screens/Drive';
import { CameraScreen } from './screens/Camera';
import { Telemetry } from './screens/Telemetry';
import { Autonomy } from './screens/Autonomy';
import { Diagnostics } from './screens/Diagnostics';
import { SettingsScreen } from './screens/Settings';

function isTextEntry(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t instanceof HTMLTextAreaElement) return true;
  return t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(t.type);
}

export function App() {
  const snap = useSnapshot();
  const [route, setRoute] = useState<Route>('dashboard');

  useEffect(() => store.start(), []);

  // Global hotkeys: emergency stop (every screen) and Ctrl+1…7 navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (store.capturingKeys) return;
      const s = store.snapshot;
      if (s && s.settings.drive.keyBindings.emergencyStop.includes(e.code) && !isTextEntry(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) window.rover.emergencyStop('keyboard');
        return;
      }
      if (e.ctrlKey && /^Digit[1-7]$/.test(e.code)) {
        e.preventDefault();
        setRoute(ROUTES[Number(e.code.slice(5)) - 1].id);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (!snap) {
    return (
      <div className="empty" style={{ height: '100%' }}>
        <Loader2 className="spin" size={28} />
        <p>Starting control station…</p>
      </div>
    );
  }

  const simActive = snap.connection.transport === 'simulator' && snap.connection.phase !== 'disconnected';
  const title = ROUTES.find((r) => r.id === route)?.label ?? '';

  return (
    <div className="app" style={{ ['--banner-h' as string]: simActive ? '26px' : '0px' }}>
      {simActive && <SimBanner />}
      <Sidebar route={route} onNavigate={setRoute} snap={snap} />
      <StatusBar title={title} snap={snap} onNavigate={setRoute} />
      <main className="main" id="main">
        {route === 'dashboard' && <Dashboard snap={snap} onNavigate={setRoute} />}
        {route === 'drive' && <Drive snap={snap} />}
        {route === 'camera' && <CameraScreen snap={snap} onNavigate={setRoute} />}
        {route === 'telemetry' && <Telemetry snap={snap} />}
        {route === 'autonomy' && <Autonomy snap={snap} />}
        {route === 'diagnostics' && <Diagnostics snap={snap} />}
        {route === 'settings' && <SettingsScreen snap={snap} />}
      </main>
      <Toasts />
    </div>
  );
}
