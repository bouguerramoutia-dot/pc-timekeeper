const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayWrap = document.getElementById('days');
const $ = id => document.getElementById(id);

function cleanError(error) {
  return String(error && error.message ? error.message : error)
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

dayNames.forEach((name, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = name[0];
  b.title = name;
  b.dataset.day = i;
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-label', name);
  b.addEventListener('click', () => {
    const selected = b.classList.toggle('selected');
    b.setAttribute('aria-pressed', String(selected));
  });
  dayWrap.appendChild(b);
});

const platformName = { win32: 'WINDOWS', darwin: 'macOS' };
window.timekeeper.platform()
  .then(p => { $('platform').textContent = platformName[p] || p.toUpperCase(); })
  .catch(() => {});

document.querySelectorAll('.quick button').forEach(b => b.addEventListener('click', () => {
  const n = Number(b.dataset.min);
  $('hours').value = Math.floor(n / 60);
  $('minutes').value = n % 60;
}));

let timerDueAt = null;
let shutdownPendingUntil = null;

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function renderTimerStatus() {
  const status = $('timerStatus');
  if (shutdownPendingUntil) {
    status.textContent = `Shutting down in ${formatRemaining(shutdownPendingUntil - Date.now())} — Cancel to stop it`;
  } else if (timerDueAt) {
    status.textContent = `Shutdown in ${formatRemaining(timerDueAt - Date.now())} (${new Date(timerDueAt).toLocaleString()})`;
  } else {
    status.textContent = 'No countdown active';
  }
}

async function refreshTimerStatus() {
  try {
    const result = await window.timekeeper.timerStatus();
    timerDueAt = result.dueAt;
    shutdownPendingUntil = result.shutdownPendingUntil;
  } catch {}
  renderTimerStatus();
}
setInterval(() => {
  if (timerDueAt || shutdownPendingUntil) {
    renderTimerStatus();
    if ((timerDueAt && timerDueAt <= Date.now()) || (shutdownPendingUntil && shutdownPendingUntil <= Date.now())) {
      refreshTimerStatus();
    }
  }
}, 1000);
refreshTimerStatus();

$('startTimer').addEventListener('click', async () => {
  const hours = Number($('hours').value);
  const minutes = Number($('minutes').value);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || minutes < 0 || minutes > 59) {
    $('timerStatus').textContent = 'Enter whole hours and minutes (0–59).';
    return;
  }
  const seconds = (hours * 60 + minutes) * 60;
  $('startTimer').disabled = true;
  try {
    const result = await window.timekeeper.startTimer(seconds);
    timerDueAt = result.dueAt;
    shutdownPendingUntil = null;
    renderTimerStatus();
  } catch (e) {
    $('timerStatus').textContent = cleanError(e);
  } finally {
    $('startTimer').disabled = false;
  }
});

$('cancelTimer').addEventListener('click', async () => {
  try {
    const result = await window.timekeeper.cancelTimer();
    timerDueAt = null;
    shutdownPendingUntil = null;
    $('timerStatus').textContent = result.cancelled ? 'Countdown cancelled' : 'No countdown to cancel';
  } catch (e) {
    $('timerStatus').textContent = cleanError(e);
  }
});

$('wakeEnabled').addEventListener('change', () => {
  $('wakeTime').disabled = !$('wakeEnabled').checked;
});

function selectedDays() {
  return [...dayWrap.querySelectorAll('.selected')].map(b => Number(b.dataset.day));
}

function describeSchedule(state) {
  if (!state.items.length) return 'No weekly schedule saved';
  const days = state.items.map(i => dayNames[i.day]).join(', ');
  const wake = state.wakeEnabled ? `wake ${state.wakeTime}, ` : 'no wake, ';
  let text = `Saved: ${days} ${wake}shutdown ${state.items[0].time}.`;
  if (!state.osRegistered) {
    text += ' Saved by an older version — save again so the shutdown is registered with the OS and runs even if this app is closed.';
  }
  return text;
}

async function checkOsStatus(state) {
  if (!state.items.length || !state.osRegistered) return;
  try {
    const os = await window.timekeeper.scheduleOsStatus();
    if (!os.supported) return;
    const missing = [];
    if (!os.shutdownTask) missing.push('shutdown');
    if (state.wakeEnabled && !os.wakeTask) missing.push('wake');
    if (missing.length) {
      $('scheduleStatus').textContent += ` Warning: the OS ${missing.join(' and ')} registration is missing — save the schedule again to recreate it.`;
    }
  } catch {}
}

function applyScheduleState(state) {
  dayWrap.querySelectorAll('button').forEach(b => {
    const selected = state.items.some(item => item.day === Number(b.dataset.day));
    b.classList.toggle('selected', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
  if (state.items.length) $('scheduleTime').value = state.items[0].time;
  $('wakeEnabled').checked = state.wakeEnabled;
  $('wakeTime').disabled = !state.wakeEnabled;
  if (state.wakeTime) $('wakeTime').value = state.wakeTime;
  $('scheduleStatus').textContent = describeSchedule(state);
}

$('saveSchedule').addEventListener('click', async () => {
  const days = selectedDays();
  if (!days.length) { $('scheduleStatus').textContent = 'Select at least one weekday first'; return; }
  const shutdownTime = $('scheduleTime').value;
  const wakeEnabled = $('wakeEnabled').checked;
  const wakeTime = $('wakeTime').value;
  if (!shutdownTime || (wakeEnabled && !wakeTime)) {
    $('scheduleStatus').textContent = 'Choose valid wake and shutdown times first';
    return;
  }
  $('saveSchedule').disabled = true;
  $('removeSchedule').disabled = true;
  try {
    const state = await window.timekeeper.saveSchedule({ days, shutdownTime, wakeEnabled, wakeTime });
    applyScheduleState(state);
  } catch (e) {
    $('scheduleStatus').textContent = `Not saved: ${cleanError(e)}`;
  } finally {
    $('saveSchedule').disabled = false;
    $('removeSchedule').disabled = false;
  }
});

$('removeSchedule').addEventListener('click', async () => {
  if (!window.confirm('Remove the weekly schedule and its wake/shutdown registration from this computer?')) return;
  $('saveSchedule').disabled = true;
  $('removeSchedule').disabled = true;
  try {
    const state = await window.timekeeper.clearSchedule();
    applyScheduleState(state);
    $('scheduleStatus').textContent = 'Weekly schedule removed from this computer';
  } catch (e) {
    $('scheduleStatus').textContent = `Could not remove: ${cleanError(e)}`;
  } finally {
    $('saveSchedule').disabled = false;
    $('removeSchedule').disabled = false;
  }
});

window.timekeeper.listSchedules()
  .then(state => { applyScheduleState(state); checkOsStatus(state); })
  .catch(e => { $('scheduleStatus').textContent = cleanError(e); });
