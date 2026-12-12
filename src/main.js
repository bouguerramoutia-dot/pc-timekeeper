const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

let win;
let countdown;
let scheduleInterval;
let schedules = [];
const firedDays = new Set();
const storePath = () => path.join(app.getPath('userData'), 'schedules.json');
function loadSchedules() {
  try { schedules = JSON.parse(fs.readFileSync(storePath(), 'utf8')); } catch { schedules = []; }
}
function saveSchedules() { fs.writeFileSync(storePath(), JSON.stringify(schedules, null, 2)); }
function run(command, args) {
  return new Promise((resolve, reject) => execFile(command, args, { windowsHide: true }, (err, stdout, stderr) => err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
}
async function powerOff(delaySeconds = 0) {
  if (process.platform === 'win32') return run('shutdown', ['/s', '/t', String(Math.max(0, delaySeconds))]);
  if (process.platform === 'darwin') {
    const mins = Math.max(0, Math.ceil(delaySeconds / 60));
    return run('osascript', ['-e', `do shell script "shutdown -h ${mins === 0 ? 'now' : '+' + mins}" with administrator privileges`]);
  }
  throw new Error('This build supports Windows and macOS only.');
}
function cancelShutdown() {
  if (process.platform === 'win32') return run('shutdown', ['/a']);
  if (process.platform === 'darwin') return run('osascript', ['-e', 'do shell script "killall shutdown 2>/dev/null || true" with administrator privileges']);
}
function tickSchedules() {
  const now = new Date();
  const day = (now.getDay() + 6) % 7; // persisted weekday index: Monday=0
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const key = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${day}-${hhmm}`;
  if (firedDays.has(key) || !schedules.some(item => item.action === 'shutdown' && item.day === day && item.time === hhmm)) return;
  firedDays.add(key);
  powerOff(60).catch(err => dialog.showErrorBox('Scheduled shutdown failed', err.message));
}
async function configureWakeSchedule(days, time) {
  if (!Array.isArray(days) || days.some(day => !Number.isInteger(day) || day < 0 || day > 6) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Invalid wake schedule.');
  if (!days.length) throw new Error('Select at least one weekday.');
  if (process.platform === 'darwin') {
    const pmDays = ['M', 'T', 'W', 'R', 'F', 'S', 'U'];
    const dayList = days.map(day => pmDays[day]).join('');
    return run('osascript', ['-e', `do shell script "/usr/bin/pmset repeat wakeorpoweron ${dayList} ${time}:00" with administrator privileges`]);
  }
  if (process.platform === 'win32') {
    const xmlDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const weekdayXml = days.map(day => `<${xmlDays[day]}/>`).join('');
    const start = new Date();
    const boundary = `${start.getFullYear()}-${String(start.getMonth()+1).padStart(2,'0')}-${String(start.getDate()).padStart(2,'0')}T${time}:00`;
    const user = process.env.USERNAME || 'Users';
    const xml = `<?xml version="1.0" encoding="UTF-16"?>\n<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><RegistrationInfo><Description>PC Timekeeper scheduled wake (wakes from sleep only).</Description></RegistrationInfo><Triggers><CalendarTrigger><StartBoundary>${boundary}</StartBoundary><Enabled>true</Enabled><ScheduleByWeek><DaysOfWeek>${weekdayXml}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek></CalendarTrigger></Triggers><Principals><Principal id="Author"><UserId>${user}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><WakeToRun>true</WakeToRun><Enabled>true</Enabled></Settings><Actions Context="Author"><Exec><Command>cmd.exe</Command><Arguments>/c exit 0</Arguments></Exec></Actions></Task>`;
    const tmp = path.join(os.tmpdir(), 'pc-timekeeper-wake.xml');
    fs.writeFileSync(tmp, `\uFEFF${xml}`, 'utf16le');
    try { return await run('schtasks.exe', ['/Create', '/TN', 'PC Timekeeper Wake', '/XML', tmp, '/F']); }
    finally { try { fs.unlinkSync(tmp); } catch {} }
  }
  throw new Error('Wake scheduling is only available in Windows and macOS builds.');
}
function createWindow() {
  win = new BrowserWindow({ width: 1040, height: 760, minWidth: 820, minHeight: 650, backgroundColor: '#10151c', title: 'PC Timekeeper', webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(() => { loadSchedules(); createWindow(); scheduleInterval = setInterval(tickSchedules, 15000); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); }); });
app.on('before-quit', () => { if (scheduleInterval) clearInterval(scheduleInterval); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
ipcMain.handle('platform', () => process.platform);
ipcMain.handle('timer:start', async (_, seconds) => {
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 604800) throw new Error('Choose a duration from 1 minute to 7 days.');
  if (countdown) clearTimeout(countdown);
  countdown = setTimeout(() => powerOff().catch(err => dialog.showErrorBox('Shutdown failed', err.message)), seconds * 1000);
  return { dueAt: Date.now() + seconds * 1000 };
});
ipcMain.handle('timer:cancel', async () => { if (countdown) clearTimeout(countdown); countdown = null; try { await cancelShutdown(); } catch {} return true; });
ipcMain.handle('schedule:list', () => schedules);
ipcMain.handle('schedule:wake', (_, days, time) => configureWakeSchedule(days, time));
ipcMain.handle('schedule:save', (_, items) => {
  if (!Array.isArray(items) || items.some(item => !Number.isInteger(item.day) || item.day < 0 || item.day > 6 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time) || item.action !== 'shutdown')) throw new Error('Invalid weekly schedule.');
  schedules = items;
  saveSchedules();
  return schedules;
});
ipcMain.handle('power:shutdown-now', async () => { await powerOff(); return true; });
