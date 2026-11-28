const { spawn } = require('child_process');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const electronPath = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, ['.'], {
  cwd: appDir,
  env,
  detached: true,
  stdio: 'ignore'
});

child.unref();
console.log("Steve Jobs' Notes widget launched.");
