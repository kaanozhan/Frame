#!/usr/bin/env node
/**
 * npm run dev: rebuild the renderer on every change and run the app beside it.
 *
 * A script rather than `npm run watch & electron .`, because npm uses cmd.exe
 * on Windows, where `&` waits for the watcher to finish and the app never opens.
 * The build options are those of the `watch` script in package.json.
 */
const { spawn } = require('child_process');
const esbuild = require('esbuild');
const electron = require('electron'); // outside Electron: the path to its binary

async function main() {
  const watcher = await esbuild.context({
    entryPoints: ['src/renderer/index.js'],
    bundle: true,
    outfile: 'dist/renderer.js',
    platform: 'node',
    external: ['electron'],
    logLevel: 'info'
  });
  await watcher.watch();

  const app = spawn(electron, ['.'], { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.kill(signal));

  // Closing the app ends the session, watcher included.
  app.on('close', (code) => {
    process.exitCode = code ?? 1;
    watcher.dispose();
  });
  app.on('error', (err) => {
    console.error(`Could not start Electron: ${err.message}`);
    process.exitCode = 1;
    watcher.dispose();
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
