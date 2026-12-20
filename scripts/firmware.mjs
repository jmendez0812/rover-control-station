// Compile or upload the UNO firmware with arduino-cli.
//
//   npm run firmware:compile
//   npm run firmware:upload -- COM5
//
// arduino-cli is found via $ARDUINO_CLI, then PATH, then the copy bundled with
// Arduino IDE 2 on Windows. Requires the "arduino:avr" core (installed with the IDE).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SKETCH = path.resolve('firmware/uno_controller');
const FQBN = 'arduino:avr:uno';

function findCli() {
  if (process.env.ARDUINO_CLI && fs.existsSync(process.env.ARDUINO_CLI)) return process.env.ARDUINO_CLI;
  const onPath = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['arduino-cli'], { encoding: 'utf8' });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0].trim();
  const bundled = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Arduino IDE', 'resources', 'app', 'lib', 'backend', 'resources', 'arduino-cli.exe');
  if (fs.existsSync(bundled)) return bundled;
  return null;
}

const [cmd, port] = process.argv.slice(2);
const cli = findCli();
if (!cli) {
  console.error('arduino-cli not found. Install Arduino IDE 2 or arduino-cli, or set ARDUINO_CLI to its path.');
  process.exit(1);
}

if (cmd === 'compile') {
  const r = spawnSync(cli, ['compile', '--fqbn', FQBN, '--warnings', 'all', SKETCH], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else if (cmd === 'upload') {
  if (!port) {
    console.error('Usage: npm run firmware:upload -- <PORT>   (e.g. COM5). List ports with: arduino-cli board list');
    process.exit(1);
  }
  console.log(
    [
      'Before uploading:',
      '  • Wheels off the ground / robot on a stand. Battery switch reachable.',
      '  • Close the Rover app and any Serial Monitor using this port.',
      '  • If the ESP32-CAM shares the UNO serial pins, set the shield switch to the upload position',
      '    or unplug the camera serial cable (see docs/HARDWARE.md §4).',
      ''
    ].join('\n')
  );
  const r = spawnSync(cli, ['compile', '--fqbn', FQBN, '--warnings', 'all', '--upload', '--port', port, SKETCH], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  console.error('Usage: node scripts/firmware.mjs <compile|upload> [PORT]');
  process.exit(1);
}
