// Runs the API and the notification worker together: npm run start:all
// The simulated notification provider runs inside the worker (control it with npm run provider).
const { spawn } = require('node:child_process');
const { join } = require('node:path');

const children = ['main.js', 'worker.js'].map((file) =>
  spawn(process.execPath, [join(__dirname, '..', 'dist', file)], { stdio: 'inherit' }),
);

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}

// If either process stops, stop the other rather than run half a system.
for (const child of children) child.on('exit', (code) => stop(code ?? 1));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
