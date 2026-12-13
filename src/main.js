const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, Notification } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const WAKE_TASK = 'PC Timekeeper Wake';
const SHUTDOWN_TASK = 'PC Timekeeper Shutdown';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

let win = null;
let tray = null;
let countdown = null;
let warningTimeout = null;
let timerDueAt = null;
let shutdownPendingUntil = null;
let scheduleInterval = null;
let isQuitting = false;
let notifiedHidden = false;
let windowsUserId = null;
const firedKeys = new Set();
let scheduleState = emptyState();

function emptyState() {
  return { items: [], wakeEnabled: false, wakeTime: null, osRegistered: false };
}

const storePath = () => path.join(app.getPath('userData'), 'schedules.json');

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length > 7) throw new Error('Invalid weekly schedule.');
  const seen = new Set();
  const normalized = items.map(item => {
    if (!item || typeof item !== 'object' || !Number.isInteger(item.day) || item.day < 0 || item.day > 6 ||
        !TIME_RE.test(item.time) || item.action !== 'shutdown' || seen.has(item.day)) {
      throw new Error('Invalid weekly schedule.');
    }
    seen.add(item.day);
    return { day: item.day, time: item.time, action: 'shutdown' };
  });
  return normalized.sort((a, b) => a.day - b.day);
}

function normalizeState(raw) {
  // Version 1 stored a bare array of shutdown items, each carrying wakeTime.
  if (Array.isArray(raw)) {
    const items = normalizeItems(raw);
    const wakeTime = raw.length && TIME_RE.test(raw[0].wakeTime || '') ? raw[0].wakeTime : null;
    return { items, wakeEnabled: Boolean(wakeTime), wakeTime, osRegistered: false };
  }
  if (!raw || typeof raw !== 'object' || raw.version !== 2) throw new Error('Invalid schedule file.');
  const items = normalizeItems(raw.items);
  const wakeEnabled = items.length > 0 && raw.wakeEnabled === true;
  if (wakeEnabled && !TIME_RE.test(raw.wakeTime || '')) throw new Error('Invalid schedule file.');
  return {
    items,
    wakeEnabled,
    wakeTime: wakeEnabled ? raw.wakeTime : null,
    osRegistered: items.length > 0 && raw.osRegistered === true
  };
}

function loadSchedules() {
  let text;
  try {
    text = fs.readFileSync(storePath(), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read schedules:', err.message);
    scheduleState = emptyState();
    return;
  }
  try {
    scheduleState = normalizeState(JSON.parse(text));
  } catch (err) {
    // Keep the unreadable file for inspection instead of silently discarding it.
    const backup = `${storePath()}.invalid-${Date.now()}`;
    try { fs.renameSync(storePath(), backup); } catch {}
    console.error(`Schedule file was invalid (${err.message}); backed up to ${backup}`);
    scheduleState = emptyState();
  }
}

function saveState(state) {
  const target = storePath();
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: 2, ...state }, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function persistState(next) {
  const previous = scheduleState;
  try {
    saveState(next);
  } catch (err) {
    scheduleState = previous;
    throw err;
  }
  scheduleState = next;
  updateLoginItem();
  updateTrayMenu();
}

function updateLoginItem() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  try {
    app.setLoginItemSettings({ openAtLogin: scheduleState.items.length > 0, args: ['--hidden'] });
  } catch (err) {
    console.error('Could not update login item:', err.message);
  }
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const error = new Error((stderr || '').trim() || err.message);
      error.code = err.code;
      reject(error);
    });
  });
}

function notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch {}
}

async function powerOff(delaySeconds = 0) {
  const delay = Math.max(0, Math.floor(delaySeconds));
  if (process.platform === 'win32') return run('shutdown', ['/s', '/t', String(delay)]);
  if (process.platform === 'darwin') {
    const mins = Math.ceil(delay / 60);
    return run('osascript', ['-e', `do shell script "shutdown -h ${mins === 0 ? 'now' : '+' + mins}" with administrator privileges`]);
  }
  throw new Error('This build supports Windows and macOS only.');
}

function cancelShutdown() {
  if (process.platform === 'win32') return run('shutdown', ['/a']);
  if (process.platform === 'darwin') {
    return run('osascript', ['-e', 'do shell script "killall shutdown 2>/dev/null || true" with administrator privileges']);
  }
  return Promise.resolve();
}

// Fallback for schedules saved by older versions, which were never registered
// with the OS. New schedules are registered with Task Scheduler / pmset and
// fire whether or not this app is open.
function tickSchedules() {
  if (scheduleState.osRegistered || !scheduleState.items.length) return;
  const now = new Date();
  const day = (now.getDay() + 6) % 7; // persisted weekday index: Monday=0
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${hhmm}`;
  if (firedKeys.has(key) || !scheduleState.items.some(item => item.day === day && item.time === hhmm)) return;
  firedKeys.add(key);
  if (firedKeys.size > 31) firedKeys.clear();
  shutdownPendingUntil = Date.now() + 60000;
  notify('PC Timekeeper', 'Scheduled shutdown in 1 minute. Open PC Timekeeper to cancel.');
  powerOff(60).catch(err => {
    shutdownPendingUntil = null;
    dialog.showErrorBox('Scheduled shutdown failed', err.message);
  });
}

function escapeXml(value) {
  return String(value).replace(/[<>&'"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]));
}

function quoteArg(value) {
  return /[\s"]/.test(value) ? `"${String(value).replace(/"/g, '\\"')}"` : String(value);
}

async function getWindowsUserId() {
  if (windowsUserId) return windowsUserId;
  try {
    const out = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
    const match = out.match(/S-\d-\d+(?:-\d+)+/);
    if (match) windowsUserId = match[0];
  } catch {}
  if (!windowsUserId) windowsUserId = process.env.USERNAME || 'Users';
  return windowsUserId;
}

function buildTaskXml({ description, days, time, command, args, wakeToRun, userId }) {
  const xmlDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const weekdayXml = days.map(day => `<${xmlDays[day]}/>`).join('');
  const start = new Date();
  const boundary = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}T${time}:00`;
  return `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>${escapeXml(description)}</Description></RegistrationInfo><Triggers><CalendarTrigger><StartBoundary>${boundary}</StartBoundary><Enabled>true</Enabled><ScheduleByWeek><DaysOfWeek>${weekdayXml}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek></CalendarTrigger></Triggers><Principals><Principal id="Author"><UserId>${escapeXml(userId)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>false</StartWhenAvailable><WakeToRun>${wakeToRun}</WakeToRun><Enabled>true</Enabled><ExecutionTimeLimit>PT10M</ExecutionTimeLimit></Settings><Actions Context="Author"><Exec><Command>${escapeXml(command)}</Command><Arguments>${escapeXml(args)}</Arguments></Exec></Actions></Task>`;
}

async function createWindowsTask(name, xml) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-timekeeper-'));
  const tmp = path.join(dir, 'task.xml');
  try {
    fs.writeFileSync(tmp, `\uFEFF${xml}`, 'utf16le');
    return await run('schtasks.exe', ['/Create', '/TN', name, '/XML', tmp, '/F']);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

async function windowsTaskExists(name) {
  try {
    await run('schtasks.exe', ['/Query', '/TN', name]);
    return true;
  } catch {
    return false;
  }
}

async function deleteWindowsTask(name) {
  if (!(await windowsTaskExists(name))) return;
  await run('schtasks.exe', ['/Delete', '/TN', name, '/F']);
}

function appLaunchArgs() {
  const args = app.isPackaged ? [] : [app.getAppPath()];
  return [...args, '--hidden'].map(quoteArg).join(' ');
}

async function configureOsSchedule(state) {
  const days = state.items.map(item => item.day);
  const shutdownTime = state.items[0].time;
  if (process.platform === 'darwin') {
    const pmDays = ['M', 'T', 'W', 'R', 'F', 'S', 'U'];
    const dayList = days.map(day => pmDays[day]).join('');
    const wake = state.wakeEnabled ? `wakeorpoweron ${dayList} ${state.wakeTime}:00 ` : '';
    return run('osascript', ['-e', `do shell script "/usr/bin/pmset repeat ${wake}shutdown ${dayList} ${shutdownTime}:00" with administrator privileges`]);
  }
  if (process.platform === 'win32') {
    const userId = await getWindowsUserId();
    await createWindowsTask(SHUTDOWN_TASK, buildTaskXml({
      description: 'PC Timekeeper weekly shutdown (60 second warning).',
      days, time: shutdownTime, command: 'shutdown.exe', args: '/s /t 60', wakeToRun: false, userId
    }));
    if (state.wakeEnabled) {
      await createWindowsTask(WAKE_TASK, buildTaskXml({
        description: 'PC Timekeeper scheduled wake (wakes from sleep only) and app launch.',
        days, time: state.wakeTime, command: process.execPath, args: appLaunchArgs(), wakeToRun: true, userId
      }));
    } else {
      await deleteWindowsTask(WAKE_TASK);
    }
    return;
  }
  throw new Error('Weekly scheduling is only available in Windows and macOS builds.');
}

async function clearOsSchedule() {
  if (process.platform === 'darwin') {
    return run('osascript', ['-e', 'do shell script "/usr/bin/pmset repeat cancel" with administrator privileges']);
  }
  if (process.platform === 'win32') {
    await deleteWindowsTask(WAKE_TASK);
    await deleteWindowsTask(SHUTDOWN_TASK);
    return;
  }
  throw new Error('Weekly scheduling is only available in Windows and macOS builds.');
}

async function restoreOsSchedule(previous) {
  try {
    if (previous.items.length && previous.osRegistered) await configureOsSchedule(previous);
    else if (!previous.items.length) await clearOsSchedule();
  } catch (err) {
    console.error('Could not restore previous OS schedule:', err.message);
  }
}

async function osScheduleStatus() {
  if (process.platform === 'win32') {
    const [shutdownTask, wakeTask] = await Promise.all([windowsTaskExists(SHUTDOWN_TASK), windowsTaskExists(WAKE_TASK)]);
    return { supported: true, shutdownTask, wakeTask };
  }
  if (process.platform === 'darwin') {
    try {
      const out = await run('/usr/bin/pmset', ['-g', 'sched']);
      return { supported: true, shutdownTask: /shutdown/.test(out), wakeTask: /wakeorpoweron/.test(out) };
    } catch {
      return { supported: true, shutdownTask: false, wakeTask: false };
    }
  }
  return { supported: false, shutdownTask: false, wakeTask: false };
}

function iconPath() {
  return app.isPackaged && process.resourcesPath
    ? path.join(process.resourcesPath, 'app.asar', 'build', 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open PC Timekeeper', click: showWindow },
    { label: 'Cancel countdown', enabled: Boolean(timerDueAt || shutdownPendingUntil), click: () => cancelTimer().catch(() => {}) },
    { type: 'separator' },
    { label: 'Quit', click: () => { isQuitting = true; app.quit(); } }
  ]));
}

function createTray() {
  if (tray) return;
  try {
    const image = nativeImage.createFromPath(iconPath());
    if (image.isEmpty()) return;
    tray = new Tray(image.resize({ width: 18, height: 18 }));
    tray.setToolTip('PC Timekeeper');
    tray.on('click', showWindow);
    updateTrayMenu();
  } catch (err) {
    console.error('Could not create tray icon:', err.message);
  }
}

function createWindow({ show = true } = {}) {
  win = new BrowserWindow({
    width: 1040, height: 760, minWidth: 820, minHeight: 650, show,
    backgroundColor: '#10151c', title: 'PC Timekeeper',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('close', event => {
    if (!isQuitting && tray && (timerDueAt || scheduleState.items.length)) {
      event.preventDefault();
      win.hide();
      if (!notifiedHidden) {
        notifiedHidden = true;
        notify('PC Timekeeper is still running', 'Your timer and weekly schedule stay active in the tray. Quit from the tray menu to stop them.');
      }
    }
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'index.html'));
}

function clearTimerHandles() {
  if (countdown) clearTimeout(countdown);
  if (warningTimeout) clearTimeout(warningTimeout);
  countdown = null;
  warningTimeout = null;
  timerDueAt = null;
}

async function cancelTimer() {
  const hadCountdown = Boolean(timerDueAt);
  const hadPending = Boolean(shutdownPendingUntil);
  clearTimerHandles();
  shutdownPendingUntil = null;
  updateTrayMenu();
  // Windows abort is harmless when nothing is pending; macOS prompts for an
  // administrator password, so only ask when we know a shutdown is pending.
  if (process.platform === 'win32' || hadPending) {
    try { await cancelShutdown(); } catch {}
  }
  return { cancelled: hadCountdown || hadPending };
}

const gotLock = typeof app.requestSingleInstanceLock !== 'function' || app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    loadSchedules();
    createTray();
    createWindow({ show: !process.argv.includes('--hidden') });
    scheduleInterval = setInterval(tickSchedules, 15000);
    app.on('activate', showWindow);
  }).catch(err => dialog.showErrorBox('PC Timekeeper failed to start', err.message));
}

app.on('before-quit', () => {
  isQuitting = true;
  if (scheduleInterval) clearInterval(scheduleInterval);
  clearTimerHandles();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('platform', () => process.platform);

ipcMain.handle('timer:start', async (_, seconds) => {
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 604800) {
    throw new Error('Choose a duration from 1 minute to 7 days.');
  }
  clearTimerHandles();
  shutdownPendingUntil = null;
  timerDueAt = Date.now() + seconds * 1000;
  if (seconds > 75) {
    warningTimeout = setTimeout(() => {
      notify('PC Timekeeper', 'Shutdown in 1 minute. Open PC Timekeeper to cancel.');
    }, (seconds - 60) * 1000);
  }
  countdown = setTimeout(() => {
    timerDueAt = null;
    countdown = null;
    shutdownPendingUntil = Date.now() + 60000;
    updateTrayMenu();
    notify('PC Timekeeper', 'Shutting down in 1 minute. Open PC Timekeeper to cancel.');
    powerOff(60).catch(err => {
      shutdownPendingUntil = null;
      updateTrayMenu();
      dialog.showErrorBox('Shutdown failed', err.message);
    });
  }, seconds * 1000);
  updateTrayMenu();
  return { dueAt: timerDueAt };
});

ipcMain.handle('timer:cancel', () => cancelTimer());
ipcMain.handle('timer:status', () => ({ dueAt: timerDueAt, shutdownPendingUntil, now: Date.now() }));

ipcMain.handle('schedule:list', () => ({
  items: scheduleState.items.map(item => ({ ...item })),
  wakeEnabled: scheduleState.wakeEnabled,
  wakeTime: scheduleState.wakeTime,
  osRegistered: scheduleState.osRegistered
}));

ipcMain.handle('schedule:os-status', () => osScheduleStatus());

ipcMain.handle('schedule:save', async (_, payload) => {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.days) ||
      !payload.days.length || payload.days.length > 7 ||
      payload.days.some(day => !Number.isInteger(day) || day < 0 || day > 6) ||
      new Set(payload.days).size !== payload.days.length ||
      !TIME_RE.test(payload.shutdownTime || '') ||
      typeof payload.wakeEnabled !== 'boolean' ||
      (payload.wakeEnabled && !TIME_RE.test(payload.wakeTime || ''))) {
    throw new Error('Choose at least one weekday and valid wake/shutdown times.');
  }
  const next = {
    items: [...payload.days].sort((a, b) => a - b).map(day => ({ day, time: payload.shutdownTime, action: 'shutdown' })),
    wakeEnabled: payload.wakeEnabled,
    wakeTime: payload.wakeEnabled ? payload.wakeTime : null,
    osRegistered: true
  };
  const previous = scheduleState;
  try {
    // Register with the OS first: if this fails, nothing is saved, so the UI
    // never claims a schedule exists that the OS does not know about.
    await configureOsSchedule(next);
    persistState(next);
  } catch (err) {
    await restoreOsSchedule(previous);
    throw err;
  }
  return { items: next.items, wakeEnabled: next.wakeEnabled, wakeTime: next.wakeTime, osRegistered: true };
});

ipcMain.handle('schedule:clear', async () => {
  const previous = scheduleState;
  try {
    await clearOsSchedule();
    persistState(emptyState());
  } catch (err) {
    await restoreOsSchedule(previous);
    throw err;
  }
  return { items: [], wakeEnabled: false, wakeTime: null, osRegistered: false };
});

// Exported for the smoke tests; not reachable from the renderer.
module.exports = { normalizeState, buildTaskXml, escapeXml };
