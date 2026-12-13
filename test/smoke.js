const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

async function main() {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const originalLoad = Module._load;
  const originalSetInterval = global.setInterval;
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const originalDate = global.Date;
  const handlers = new Map();
  const calls = [];
  const taskXmls = [];
  const existingTasks = new Set();
  const loginItemSettings = [];
  const timers = [];
  let scheduleTick;
  let failSchtasksCreate = false;
  let pmsetSched = 'Repeating power events:\n  wakeorpoweron at 7:00AM Mon Thu Sun\n  shutdown at 11:00PM Mon Thu Sun\n';
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-timekeeper-test-'));

  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  global.setInterval = (callback, ms) => { scheduleTick = callback; assert.equal(ms, 15000); return 1; };
  global.setTimeout = (callback, ms) => {
    const timer = { callback, ms, cleared: false };
    timers.push(timer);
    return timer;
  };
  global.clearTimeout = timer => { if (timer) timer.cleared = true; };
  class FixedDate extends originalDate {
    constructor(...args) { super(...(args.length ? args : ['2026-12-14T23:45:00'])); }
    static now() { return new originalDate('2026-12-14T23:45:00').getTime(); }
  }
  global.Date = FixedDate;

  const fakeApp = {
    whenReady: () => Promise.resolve(),
    getPath: () => userData,
    getAppPath: () => '/app',
    isPackaged: true,
    requestSingleInstanceLock: () => true,
    setLoginItemSettings: settings => loginItemSettings.push(settings),
    on: () => {},
    quit: () => {}
  };
  class FakeWindow {
    constructor() { this.webContents = { setWindowOpenHandler: () => {}, on: () => {} }; }
    loadFile() {}
    on() {}
    isMinimized() { return false; }
    restore() {}
    show() {}
    focus() {}
    hide() {}
    static getAllWindows() { return []; }
  }
  class FakeTray {
    setToolTip() {}
    setContextMenu() {}
    on() {}
  }
  class FakeNotification {
    show() {}
    static isSupported() { return false; }
  }
  const electron = {
    app: fakeApp,
    BrowserWindow: FakeWindow,
    Tray: FakeTray,
    Menu: { buildFromTemplate: template => template },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }) },
    Notification: FakeNotification,
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showErrorBox: (title, message) => { throw new Error(`${title}: ${message}`); } }
  };

  const fakeChildProcess = {
    execFile: (command, args, options, callback) => {
      calls.push({ command, args });
      const fail = (message, code = 1) => {
        const err = new Error(message);
        err.code = code;
        callback(err, '', message);
      };
      if (command === 'whoami.exe') {
        return callback(null, '"PC\\test user","S-1-5-21-111-222-333-1001"\r\n', '');
      }
      if (command === 'schtasks.exe') {
        const name = args[args.indexOf('/TN') + 1];
        if (args[0] === '/Query') {
          return existingTasks.has(name) ? callback(null, 'ok', '') : fail('ERROR: The system cannot find the file specified.');
        }
        if (args[0] === '/Create') {
          if (failSchtasksCreate) return fail('ERROR: Access is denied.');
          existingTasks.add(name);
          return callback(null, 'SUCCESS', '');
        }
        if (args[0] === '/Delete') {
          existingTasks.delete(name);
          return callback(null, 'SUCCESS', '');
        }
      }
      if (command === '/usr/bin/pmset') return callback(null, pmsetSched, '');
      return callback(null, 'ok', '');
    }
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === 'child_process') return fakeChildProcess;
    return originalLoad.call(this, request, parent, isMain);
  };
  const originalWriteFile = fs.writeFileSync;
  fs.writeFileSync = function (file, data, encoding) {
    if (String(file).endsWith('task.xml')) taskXmls.push(String(data));
    return originalWriteFile.call(this, file, data, encoding);
  };

  try {
    const main = require('../src/main.js');
    await new Promise(resolve => setImmediate(resolve));
    const invoke = (name, ...args) => {
      assert.ok(handlers.has(name), `Missing IPC handler: ${name}`);
      return handlers.get(name)({}, ...args);
    };
    const lastCall = () => calls.at(-1);

    // Pure helpers: legacy state migration, corrupt state, XML escaping.
    assert.deepEqual(
      main.normalizeState([{ day: 0, time: '23:00', wakeTime: '08:00', action: 'shutdown' }]),
      { items: [{ day: 0, time: '23:00', action: 'shutdown' }], wakeEnabled: true, wakeTime: '08:00', osRegistered: false }
    );
    assert.throws(() => main.normalizeState({ version: 2, items: 'nope' }), /Invalid/);
    assert.throws(() => main.normalizeState([{ day: 0, time: '23:00', action: 'shutdown' }, { day: 0, time: '22:00', action: 'shutdown' }]), /Invalid/);
    assert.equal(main.escapeXml('a&b<c>"d"'), 'a&amp;b&lt;c&gt;&quot;d&quot;');
    console.log('PASS: legacy schedules migrate and invalid schedule data is rejected');

    // Timer validation, expiry with grace period, and cancel.
    await assert.rejects(invoke('timer:start', 0), /1 minute to 7 days/);
    await invoke('timer:start', 120);
    let status = await invoke('timer:status');
    assert.equal(status.dueAt, FixedDate.now() + 120000);
    const countdownTimer = timers.find(t => t.ms === 120000 && !t.cleared);
    assert.ok(countdownTimer, 'countdown timer was scheduled');
    countdownTimer.callback();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(lastCall(), { command: 'shutdown', args: ['/s', '/t', '60'] });
    status = await invoke('timer:status');
    assert.equal(status.shutdownPendingUntil, FixedDate.now() + 60000);
    assert.deepEqual(await invoke('timer:cancel'), { cancelled: true });
    assert.deepEqual(lastCall(), { command: 'shutdown', args: ['/a'] });
    console.log('PASS: timer expires into a cancellable 60 second shutdown');

    // Invalid schedule payloads are rejected before touching the OS.
    const callsBefore = calls.length;
    await assert.rejects(invoke('schedule:save', { days: [], shutdownTime: '23:00', wakeEnabled: false }), /weekday/);
    await assert.rejects(invoke('schedule:save', { days: [1, 1], shutdownTime: '23:00', wakeEnabled: false }), /weekday/);
    await assert.rejects(invoke('schedule:save', { days: [1], shutdownTime: '25:00', wakeEnabled: false }), /weekday/);
    await assert.rejects(invoke('schedule:save', { days: [1], shutdownTime: '23:00', wakeEnabled: true, wakeTime: '' }), /weekday/);
    assert.equal(calls.length, callsBefore);
    console.log('PASS: invalid weekly schedules are rejected without OS changes');

    // Windows: saving registers OS shutdown + wake tasks; wake launches the app.
    const saved = await invoke('schedule:save', { days: [6, 0, 2], shutdownTime: '23:45', wakeEnabled: true, wakeTime: '08:00' });
    assert.equal(saved.osRegistered, true);
    assert.deepEqual(saved.items.map(i => i.day), [0, 2, 6]);
    assert.ok(existingTasks.has('PC Timekeeper Shutdown'));
    assert.ok(existingTasks.has('PC Timekeeper Wake'));
    const shutdownXml = taskXmls.find(xml => xml.includes('weekly shutdown'));
    const wakeXml = taskXmls.find(xml => xml.includes('scheduled wake'));
    assert.ok(shutdownXml.includes('<Command>shutdown.exe</Command>'));
    assert.ok(shutdownXml.includes('<Arguments>/s /t 60</Arguments>'));
    assert.ok(shutdownXml.includes('<WakeToRun>false</WakeToRun>'));
    assert.ok(shutdownXml.includes('<Monday/><Wednesday/><Sunday/>'));
    assert.ok(wakeXml.includes('<WakeToRun>true</WakeToRun>'));
    assert.ok(wakeXml.includes('--hidden'));
    assert.ok(wakeXml.includes('<UserId>S-1-5-21-111-222-333-1001</UserId>'));
    assert.deepEqual(await invoke('schedule:os-status'), { supported: true, shutdownTask: true, wakeTask: true });
    assert.equal(loginItemSettings.at(-1).openAtLogin, true);

    // The in-app checker must not double-fire an OS-registered schedule,
    // even at the exact scheduled minute (fixed clock: Mon 23:45).
    const callsAtTick = calls.length;
    scheduleTick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, callsAtTick);
    console.log('PASS: Windows weekly shutdown and wake are registered with Task Scheduler');

    // Saving without wake removes the wake task but keeps shutdown.
    await invoke('schedule:save', { days: [0], shutdownTime: '23:45', wakeEnabled: false });
    assert.ok(!existingTasks.has('PC Timekeeper Wake'));
    assert.ok(existingTasks.has('PC Timekeeper Shutdown'));
    assert.deepEqual(await invoke('schedule:os-status'), { supported: true, shutdownTask: true, wakeTask: false });
    console.log('PASS: disabling wake removes only the wake task');

    // Removing the schedule deletes the OS registration and login item.
    const cleared = await invoke('schedule:clear');
    assert.deepEqual(cleared.items, []);
    assert.equal(existingTasks.size, 0);
    assert.equal(loginItemSettings.at(-1).openAtLogin, false);
    const persisted = JSON.parse(fs.readFileSync(path.join(userData, 'schedules.json'), 'utf8'));
    assert.equal(persisted.version, 2);
    assert.deepEqual(persisted.items, []);
    console.log('PASS: removing the schedule deletes OS tasks and persists empty state');

    // If OS registration fails, nothing is saved.
    failSchtasksCreate = true;
    await assert.rejects(
      invoke('schedule:save', { days: [1], shutdownTime: '23:00', wakeEnabled: false }),
      /Access is denied/
    );
    failSchtasksCreate = false;
    assert.deepEqual((await invoke('schedule:list')).items, []);
    console.log('PASS: failed OS registration does not save a phantom schedule');

    // macOS: one pmset repeat carries both wake and shutdown; clear cancels it.
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' });
    await invoke('schedule:save', { days: [0, 3, 6], shutdownTime: '23:00', wakeEnabled: true, wakeTime: '07:00' });
    assert.equal(lastCall().command, 'osascript');
    assert.ok(lastCall().args[1].includes('pmset repeat wakeorpoweron MRU 07:00:00 shutdown MRU 23:00:00'));
    assert.deepEqual(await invoke('schedule:os-status'), { supported: true, shutdownTask: true, wakeTask: true });
    await invoke('schedule:clear');
    assert.ok(lastCall().args[1].includes('pmset repeat cancel'));

    // Cancelling with nothing pending must not prompt for admin on macOS.
    const macCalls = calls.length;
    assert.deepEqual(await invoke('timer:cancel'), { cancelled: false });
    assert.equal(calls.length, macCalls);
    console.log('PASS: macOS pmset wake/shutdown registration and removal');
  } finally {
    fs.writeFileSync = originalWriteFile;
    Module._load = originalLoad;
    global.setInterval = originalSetInterval;
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
    global.Date = originalDate;
    Object.defineProperty(process, 'platform', originalPlatform);
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
