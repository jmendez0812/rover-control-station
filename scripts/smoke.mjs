// Builds nothing: run `npm run build` first. Launches the built app in smoke mode
// (see src/main/smoke.ts) and prints the report.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const outDir = path.resolve(process.argv[2] ?? 'smoke-output');
fs.rmSync(outDir, { recursive: true, force: true });

const child = spawn(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ROVER_SMOKE_DIR: outDir } });
const timer = setTimeout(() => {
  console.error('Smoke run timed out after 90 s');
  child.kill();
  process.exit(1);
}, 90_000);

child.on('exit', () => {
  clearTimeout(timer);
  const reportFile = path.join(outDir, 'report.json');
  if (!fs.existsSync(reportFile)) {
    console.error('No report produced.');
    process.exit(1);
  }
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  console.log(`Screens captured: ${report.steps.length}`);
  for (const c of report.checks ?? []) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  (${c.detail})`);
  console.log(`Final state: ${JSON.stringify(report.final)}`);
  if (report.consoleErrors.length) {
    console.error('Renderer console errors:\n  ' + report.consoleErrors.join('\n  '));
    process.exit(1);
  }
  console.log(`OK. Screenshots in ${outDir}`);
});
