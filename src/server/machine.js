/**
 * Server machine — what this machine is, for the agents working on it
 * (server-memory-and-test-load).
 *
 *   machine.note → { note, cores, memoryGb, workers, command, waitMinutes }
 *
 * `note` is the paragraph Frame appends to a prompt it sends to an agent on
 * this server: the machine's cores and memory, that it is shared, how many
 * workers a test run should use at most, and the heavy-job command by its
 * absolute path (`~/.frame-server/bin` is not on PATH). The desktop asks for
 * it when it dispatches to a lane of a server workspace; the server Chief
 * reads it here for the agents it starts. The numbers are read from the
 * machine on every call; the wording and the worker rule are in
 * src/shared/machineNote.js.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const machineNote = require('../shared/machineNote');
const { waitSeconds } = require('../shared/heavyJobRules');

/** A path as one shell word. */
function shellWord(p) {
  return /^[A-Za-z0-9_/.:@%+=,-]+$/.test(p) ? p : `'${String(p).replace(/'/g, "'\\''")}'`;
}

/**
 * The heavy-job command as an agent types it: the installed launcher when
 * there is one, else this checkout's runner with the Node that runs the
 * server (a server started from source).
 */
function heavyCommand() {
  const home = process.env.FRAME_SERVER_HOME || path.join(os.homedir(), '.frame-server');
  const launcher = path.join(home, 'bin', 'frame-server');
  if (fs.existsSync(launcher)) return `${shellWord(launcher)} heavy`;
  return `${shellWord(process.execPath)} ${shellWord(path.join(__dirname, 'heavyJob.js'))}`;
}

/** This machine, now. */
function current() {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const facts = machineNote.facts({ cores, totalBytes: os.totalmem() });
  const command = heavyCommand();
  const waitMinutes = Math.max(1, Math.ceil(waitSeconds(process.env) / 60));
  return { ...facts, command, waitMinutes, note: machineNote.startNote(facts, { command, waitMinutes }) };
}

/** The note alone; '' when the machine cannot be read (the prompt then goes without it). */
function note() {
  try { return current().note; } catch (_) { return ''; }
}

function setup({ registerMethods }) {
  registerMethods({
    'machine.note': async () => current()
  });
  return { stop() {} };
}

module.exports = { setup, current, note, heavyCommand };
