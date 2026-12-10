const days = ['M','T','W','T','F','S','S'];
const dayNames = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const dayWrap = document.getElementById('days');
days.forEach((d, i) => { const b = document.createElement('button'); b.textContent = d; b.title = dayNames[i]; b.dataset.day = i; b.addEventListener('click', () => b.classList.toggle('selected')); dayWrap.appendChild(b); });
const platformName = { win32: 'WINDOWS', darwin: 'macOS' };
window.timekeeper.platform().then(p => document.getElementById('platform').textContent = platformName[p] || p.toUpperCase());
document.querySelectorAll('.quick button').forEach(b => b.addEventListener('click', () => { const n = Number(b.dataset.min); document.getElementById('hours').value = Math.floor(n / 60); document.getElementById('minutes').value = n % 60; }));
document.getElementById('startTimer').addEventListener('click', async () => {
  const seconds = (Number(document.getElementById('hours').value) * 60 + Number(document.getElementById('minutes').value)) * 60;
  const status = document.getElementById('timerStatus');
  try { const result = await window.timekeeper.startTimer(seconds); status.textContent = `Shutdown scheduled for ${new Date(result.dueAt).toLocaleString()}`; }
  catch (e) { status.textContent = e.message; }
});
document.getElementById('cancelTimer').addEventListener('click', async () => { await window.timekeeper.cancelTimer(); document.getElementById('timerStatus').textContent = 'Countdown cancelled'; });
document.getElementById('saveSchedule').addEventListener('click', async () => {
  const selected = [...dayWrap.querySelectorAll('.selected')].map(b => Number(b.dataset.day));
  if (!selected.length) { document.getElementById('scheduleStatus').textContent = 'Select at least one weekday first'; return; }
  const time = document.getElementById('scheduleTime').value;
  const wakeTime = document.getElementById('wakeTime').value;
  const items = selected.map(day => ({ day, time, wakeTime, action: 'shutdown' }));
  try {
    await window.timekeeper.saveSchedules(items);
    let wakeMessage = '';
    try { await window.timekeeper.scheduleWake(selected, wakeTime); }
    catch (error) { wakeMessage = ` Stop schedule saved; wake setup needs attention: ${error.message}`; }
    document.getElementById('scheduleStatus').textContent = `Saved: ${selected.map(i => dayNames[i]).join(', ')} wake ${wakeTime}, shutdown ${time}.${wakeMessage}`;
  } catch (error) { document.getElementById('scheduleStatus').textContent = error.message; }
});
window.timekeeper.listSchedules().then(items => {
  if (!items.length) return;
  items.forEach(item => { const button = dayWrap.querySelector(`[data-day="${item.day}"]`); if (button) button.classList.add('selected'); });
  document.getElementById('scheduleTime').value = items[0].time;
  if (items[0].wakeTime) document.getElementById('wakeTime').value = items[0].wakeTime;
  document.getElementById('scheduleStatus').textContent = `Saved: ${items.map(i => dayNames[i.day]).join(', ')} wake ${items[0].wakeTime || 'unset'}, shutdown ${items[0].time}`;
});
