const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

async function main() {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const originalLoad = Module._load;
  const originalSetInterval = global.setInterval;
  const originalDate = global.Date;
  const handlers = new Map();
  const calls = [];
  let scheduleTick;
  let wakeXml = '';
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-timekeeper-test-'));

  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  global.setInterval = (callback, ms) => { scheduleTick = callback; assert.equal(ms, 15000); return 1; };
  class FixedDate extends originalDate {
    constructor(...args) { super(...(args.length ? args : ['2026-12-14T23:45:00'])); }
    static now() { return new originalDate('2026-12-14T23:45:00').getTime(); }
  }
  global.Date = FixedDate;
  const fakeApp = {
    whenReady: () => Promise.resolve(),
    getPath: () => userData,
    on: () => {},
    quit: () => {}
  };
  class FakeWindow {
    constructor() {}
    loadFile() {}
    static getAllWindows() { return []; }
  }
  const electron = {
    app: fakeApp,
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showErrorBox: (title, message) => { throw new Error(`${title}: ${message}`); } }
  };
  const fakeChildProcess = {
    execFile: (command, args, options, callback) => {
      calls.push({ command, args });
      callback(null, 'ok', '');
    }
  };
  Module._load = function(request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === 'child_process') return fakeChildProcess;
    return originalLoad.call(this, request, parent, isMain);
  };
  const originalWriteFile = fs.writeFileSync;
  fs.writeFileSync = function(file, data, encoding) {
    if (String(file).endsWith('pc-timekeeper-wake.xml')) wakeXml = String(data);
    return originalWriteFile.call(this, file, data, encoding);
  };

  try {
    require('../src/main.js');
    await new Promise(resolve => setImmediate(resolve));
    const invoke = (name, ...args) => {
      assert.ok(handlers.has(name), `Missing IPC handler: ${name}`);
      return handlers.get(name)({}, ...args);
    };

    await assert.rejects(invoke('timer:start', 0), /1 minute to 7 days/);
    assert.throws(() => invoke('schedule:save', [{ day: 7, time: '23:00', action: 'shutdown' }]), /Invalid weekly schedule/);
    const schedule = [{ day: 0, time: '23:45', wakeTime: '08:00', action: 'shutdown' }];
    await invoke('schedule:save', schedule);
    assert.deepEqual(await invoke('schedule:list'), schedule);

    await invoke('schedule:wake', [0, 2, 6], '08:00');
    assert.equal(calls.at(-1).command, 'schtasks.exe');
    assert.ok(calls.at(-1).args.includes('/XML'));
    assert.ok(wakeXml.includes('<WakeToRun>true</WakeToRun>'));
    assert.ok(wakeXml.includes('<Monday/><Wednesday/><Sunday/>'));
    assert.ok(wakeXml.includes('<WeeksInterval>1</WeeksInterval>'));
    assert.ok(!wakeXml.includes('<DaysInterval>'));
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    await invoke('schedule:wake', [0, 3, 6], '07:00');
    assert.equal(calls.at(-1).command, 'osascript');
    assert.ok(calls.at(-1).args[1].includes('pmset repeat wakeorpoweron MRU 07:00:00'));
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });

    // Exercise the actual recurring checker with OS power commands intercepted.
    assert.equal(typeof scheduleTick, 'function');
    scheduleTick();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.at(-1), { command: 'shutdown', args: ['/s', '/t', '60'] });
    const shutdownResult = await invoke('power:shutdown-now');
    assert.equal(shutdownResult, true);
    assert.deepEqual(calls.at(-1), { command: 'shutdown', args: ['/s', '/t', '0'] });

    console.log('PASS: timer validation rejects unsafe ranges');
    console.log('PASS: invalid weekday schedules are rejected and valid schedules persist');
    console.log('PASS: Windows wake task XML has valid weekly recurrence, selected weekdays, and WakeToRun');
    console.log('PASS: macOS wake schedule formats pmset recurrence without running it');
    console.log('PASS: recurring weekday stop invokes the one-minute shutdown warning command');
    console.log('PASS: immediate shutdown command is invoked through the mocked OS layer');
  } finally {
    fs.writeFileSync = originalWriteFile;
    Module._load = originalLoad;
    global.setInterval = originalSetInterval;
    global.Date = originalDate;
    Object.defineProperty(process, 'platform', originalPlatform);
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
