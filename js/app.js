// --- Core State, Settings, Logging Actions & UI Rendering ---

const localStorageKey = "dailyCalorieData";
const lastResetDateKey = "lastResetDate";
const dailyTotalsKey = "dailyCalorieTotalsHistory";
const hourlyHistoryKey = "dailyHourlyHistory";
const deficitSettingsKey = "calorieDeficitSettings";
const geminiKeyStorageKey = "geminiApiKey";
const firebaseConfigKey = "firebaseSyncConfig";
const maxDailyEntries = 3650;
const maxHourlyHistoryDays = 30;

let currentCalories = 0;
let calorieEntries = [];
let dailyTotals = [];
let hourlyHistory = [];
let settings = { deficitCeiling: 1500, maintCeiling: 2300 };
let firebaseConfig = { url: "", code: "" };
let selectedHistoryIndex = null;
let attachedImageBase64 = null;
let attachedImageMime = null;

const calorieInput = document.getElementById("calorieInput");
const entryNoteInput = document.getElementById("entryNote");

// --- Helpers ---
function getLocalDateISO(dateObj = new Date()) {
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDeficitStatus(calories) {
  if (calories <= settings.deficitCeiling) return 'deficit';
  if (calories <= settings.maintCeiling) return 'maint';
  return 'surplus';
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.remove("show"), 2300);
}

function triggerHaptic() {
  if (navigator.vibrate) {
    navigator.vibrate(15);
  }
}

function escapeHTML(str) {
  return str.replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

// --- Load & Settings ---
function loadSettings() {
  const saved = localStorage.getItem(deficitSettingsKey);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed.deficitCeiling > 0 && parsed.maintCeiling >= parsed.deficitCeiling) {
        settings = parsed;
      }
    } catch (e) {}
  }
  document.getElementById("deficitCeilingInput").value = settings.deficitCeiling;
  document.getElementById("maintCeilingInput").value = settings.maintCeiling;
  document.getElementById("geminiApiKeyInput").value = localStorage.getItem(geminiKeyStorageKey) || "";

  const savedFb = localStorage.getItem(firebaseConfigKey);
  if (savedFb) {
    try {
      firebaseConfig = JSON.parse(savedFb);
    } catch (e) {}
  }
  document.getElementById("firebaseUrlInput").value = firebaseConfig.url || "";
  document.getElementById("firebaseSecretCodeInput").value = firebaseConfig.code || "";
}

async function loadData() {
  loadSettings();

  const today = new Date().toDateString();
  const storedLastResetDate = localStorage.getItem(lastResetDateKey);

  const storedDailyTotals = localStorage.getItem(dailyTotalsKey);
  if (storedDailyTotals) {
    try { dailyTotals = JSON.parse(storedDailyTotals); } catch (e) { dailyTotals = []; }
  }

  const storedHourly = localStorage.getItem(hourlyHistoryKey);
  if (storedHourly) {
    try { hourlyHistory = JSON.parse(storedHourly); } catch (e) { hourlyHistory = []; }
  }

  if (storedLastResetDate && storedLastResetDate !== today) {
    const yesterdayRaw = localStorage.getItem(localStorageKey);
    if (yesterdayRaw) {
      const yesterdayData = JSON.parse(yesterdayRaw);
      if (yesterdayData && yesterdayData.totalCalories !== undefined) {
        const yesterdayFormatted = getLocalDateISO(new Date(storedLastResetDate));
        if (!dailyTotals.some(entry => entry.date === yesterdayFormatted)) {
          dailyTotals.unshift({
            date: yesterdayFormatted,
            total: yesterdayData.totalCalories
          });
          if (dailyTotals.length > maxDailyEntries) {
            dailyTotals = dailyTotals.slice(0, maxDailyEntries);
          }
        }
        if (Array.isArray(yesterdayData.entries) && yesterdayData.entries.length > 0 &&
            !hourlyHistory.some(h => h.date === yesterdayFormatted)) {
          hourlyHistory.unshift({
            date: yesterdayFormatted,
            bins: buildHourlyBins(yesterdayData.entries, storedLastResetDate)
          });
          if (hourlyHistory.length > maxHourlyHistoryDays) {
            hourlyHistory = hourlyHistory.slice(0, maxHourlyHistoryDays);
          }
        }
      }
    }
    currentCalories = 0;
    calorieEntries = [];
  } else if (storedLastResetDate === today) {
    const storedData = localStorage.getItem(localStorageKey);
    if (storedData) {
      const parsedData = JSON.parse(storedData);
      currentCalories = parsedData.totalCalories || 0;
      calorieEntries = parsedData.entries || [];
    }
  }

  saveLocalOnly();
  renderAll();

  if (getFirebaseEndpoint()) {
    await pullFromCloud(true);
  }
}

function toggleSettingsDrawer() {
  document.getElementById("settingsDrawer").classList.toggle("open");
}

async function saveSettings() {
  const defVal = parseInt(document.getElementById("deficitCeilingInput").value, 10);
  const maintVal = parseInt(document.getElementById("maintCeilingInput").value, 10);
  const apiKeyVal = document.getElementById("geminiApiKeyInput").value.trim();
  const fbUrlVal = document.getElementById("firebaseUrlInput").value.trim();
  const fbCodeVal = document.getElementById("firebaseSecretCodeInput").value.trim();

  if (isNaN(defVal) || isNaN(maintVal) || defVal < 500 || maintVal < defVal) {
    alert("Maintenance calories should be greater than or equal to your Deficit Goal.");
    return;
  }

  settings = { deficitCeiling: defVal, maintCeiling: maintVal };
  localStorage.setItem(deficitSettingsKey, JSON.stringify(settings));

  if (apiKeyVal) {
    localStorage.setItem(geminiKeyStorageKey, apiKeyVal);
  } else {
    localStorage.removeItem(geminiKeyStorageKey);
  }

  const prevEndpoint = getFirebaseEndpoint();
  firebaseConfig = { url: fbUrlVal, code: fbCodeVal };
  localStorage.setItem(firebaseConfigKey, JSON.stringify(firebaseConfig));
  const newEndpoint = getFirebaseEndpoint();

  document.getElementById("settingsDrawer").classList.remove("open");
  renderAll();

  if (newEndpoint) {
    if (newEndpoint !== prevEndpoint) {
      await pullFromCloud(true);
    } else {
      await pushToCloud();
    }
    showToast("Settings saved & synced with Firebase");
  } else {
    setSyncStatus("📴 Local storage only");
    showToast("Settings saved locally");
  }
}

// --- Logging Actions ---
function addCalorieEntry(amount, note = "") {
  if (isNaN(amount) || amount <= 0) return;

  currentCalories += amount;
  calorieEntries.push({
    type: 'add',
    amount: amount,
    note: note.trim(),
    timestamp: new Date().toISOString()
  });

  triggerHaptic();
  saveData();
  renderAll(true);
  showToast(`+${amount} kcal logged`);
}

function quickLog(amount) {
  addCalorieEntry(amount, "");
}

function adjustInput(delta) {
  let val = parseInt(calorieInput.value, 10) || 0;
  val = Math.max(10, val + delta);
  calorieInput.value = val;
}

function logFromInput() {
  const amount = parseInt(calorieInput.value, 10);
  if (isNaN(amount) || amount <= 0) {
    alert("Please enter a positive calorie amount.");
    return;
  }
  addCalorieEntry(amount, entryNoteInput.value);
  calorieInput.value = "100";
  entryNoteInput.value = "";
  clearAttachedPhoto();
}

function deleteEntry(indexFromOriginal) {
  const removed = calorieEntries.splice(indexFromOriginal, 1)[0];
  if (!removed) return;
  currentCalories = Math.max(0, currentCalories - removed.amount);
  saveData();
  renderAll();
  showToast(`Removed ${removed.amount} kcal`);
}

function undoLastEntry() {
  if (calorieEntries.length === 0) {
    showToast("Nothing to undo");
    return;
  }
  deleteEntry(calorieEntries.length - 1);
}

function resetCalories() {
  if (confirm("Reset today's calories and entries to 0? Past days will remain intact.")) {
    currentCalories = 0;
    calorieEntries = [];
    saveData();
    renderAll();
    showToast("Today reset to 0");
  }
}

// --- Rendering ---
function renderAll(animateHero = false) {
  renderHeroAndPace(animateHero);
  renderHistoryVisual();
  renderEntries();
  renderHourlyChart();
}

function renderHeroAndPace(animate) {
  const heroEl = document.getElementById("calorieDisplay");
  const badgeEl = document.getElementById("statusBadge");
  const pillEl = document.getElementById("settingsPillButton");

  const hasKey = Boolean(localStorage.getItem(geminiKeyStorageKey));
  pillEl.textContent = `Goal ≤ ${settings.deficitCeiling.toLocaleString()}${hasKey ? ' · AI Ready' : ''}`;

  heroEl.textContent = currentCalories.toLocaleString();
  if (animate) {
    heroEl.classList.remove("bump");
    void heroEl.offsetWidth;
    heroEl.classList.add("bump");
    setTimeout(() => heroEl.classList.remove("bump"), 220);
  }

  const now = new Date();
  const hourFloat = now.getHours() + now.getMinutes() / 60;
  const model = getBlendedModel();
  const frac = getBlendedExpectedFraction(hourFloat, model);
  renderIntakeModelChart(model, hourFloat);

  const expectedDef = Math.round(frac * settings.deficitCeiling);
  const expectedMaint = Math.round(frac * settings.maintCeiling);
  const bandLow = expectedDef * 0.9;
  const bandHigh = expectedDef * 1.1;
  const paceStatus = getPaceStatus(currentCalories, expectedDef, expectedMaint);

  const scaleMax = Math.max(settings.maintCeiling, expectedMaint, currentCalories, 100);
  const toPct = val => `${Math.min(100, Math.max(0, (val / scaleMax) * 100))}%`;

  document.getElementById("paceBand").style.left = toPct(bandLow);
  document.getElementById("paceBand").style.width = toPct(bandHigh - bandLow);
  document.getElementById("paceExpectedLine").style.left = toPct(expectedDef);
  document.getElementById("paceMaintLine").style.left = toPct(expectedMaint);

  const fillEl = document.getElementById("paceBarFill");
  const paceStatusEl = document.getElementById("paceStatusLabel");
  fillEl.style.width = toPct(currentCalories);

  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const deficitDiff = settings.deficitCeiling - currentCalories;
  const remainingText = deficitDiff >= 0
    ? `${deficitDiff.toLocaleString()} left today`
    : `${Math.abs(deficitDiff).toLocaleString()} over goal`;

  if (paceStatus === 'over-maint') {
    const over = Math.round(currentCalories - expectedMaint);
    heroEl.style.color = "var(--surplus-dark)";
    badgeEl.className = "status-badge status-surplus";
    badgeEl.textContent = `+${over.toLocaleString()} above maint pace · ${remainingText}`;
    fillEl.style.backgroundColor = "var(--surplus)";
    paceStatusEl.style.color = "var(--surplus-dark)";
    paceStatusEl.textContent = `+${over.toLocaleString()} above maint (${timeStr})`;
  } else if (paceStatus === 'maint-zone') {
    const leftToMaint = Math.round(expectedMaint - currentCalories);
    heroEl.style.color = "var(--maint-dark)";
    badgeEl.className = "status-badge status-maint";
    badgeEl.textContent = `Deficit–maint zone · ${remainingText}`;
    fillEl.style.backgroundColor = "var(--maint)";
    paceStatusEl.style.color = "var(--maint-dark)";
    paceStatusEl.textContent = `Deficit–Maint zone (${timeStr})`;
  } else if (paceStatus === 'on-pace') {
    heroEl.style.color = "var(--deficit-dark)";
    badgeEl.className = "status-badge status-deficit";
    badgeEl.textContent = `On deficit pace (±10%) · ${remainingText}`;
    fillEl.style.backgroundColor = "var(--deficit)";
    paceStatusEl.style.color = "var(--deficit-dark)";
    paceStatusEl.textContent = `On deficit pace (${timeStr})`;
  } else {
    const belowBand = Math.round(bandLow - currentCalories);
    heroEl.style.color = "var(--accent-dark)";
    badgeEl.className = "status-badge status-behind";
    badgeEl.textContent = `${belowBand.toLocaleString()} below pace · ${remainingText}`;
    fillEl.style.backgroundColor = "var(--accent)";
    paceStatusEl.style.color = "var(--accent-dark)";
    paceStatusEl.textContent = `${belowBand.toLocaleString()} below pace (${timeStr})`;
  }


  document.getElementById("paceExpectedText").textContent =
    `Def: ${expectedDef.toLocaleString()} · Maint: ${expectedMaint.toLocaleString()}`;
  document.getElementById("paceScaleMaxText").textContent =
    `${Math.round(scaleMax).toLocaleString()} kcal`;
}

function renderHistoryVisual() {
  const container = document.getElementById("historyVisualContainer");
  const summaryEl = document.getElementById("deficitStreakSummary");
  const weeklyBannerEl = document.getElementById("weeklySummaryBanner");

  const pastChronological = [...dailyTotals].slice(0, 13).reverse();
  const todayISO = getLocalDateISO();
  const combinedDays = [
    ...pastChronological.map(d => ({ ...d, isToday: false })),
    { date: todayISO, total: currentCalories, isToday: true }
  ];

  const last7 = combinedDays.slice(-7);
  const sevenDayActual = last7.reduce((sum, d) => sum + d.total, 0);
  const sevenDayBudget = last7.length * settings.deficitCeiling;
  const sevenDayNet = sevenDayActual - sevenDayBudget;

  if (sevenDayNet <= 0) {
    const banked = Math.abs(sevenDayNet);
    weeklyBannerEl.style.background = "var(--deficit-bg)";
    weeklyBannerEl.style.color = "var(--deficit-dark)";
    weeklyBannerEl.innerHTML = `
      <span>${last7.length}-Day Deficit Bank</span>
      <span>${banked.toLocaleString()} kcal under target ceiling</span>
    `;
  } else {
    weeklyBannerEl.style.background = "var(--maint-bg)";
    weeklyBannerEl.style.color = "var(--maint-dark)";
    weeklyBannerEl.innerHTML = `
      <span>${last7.length}-Day Net vs. Deficit Goal</span>
      <span>+${sevenDayNet.toLocaleString()} kcal over target ceiling</span>
    `;
  }

  const inDeficitCount = combinedDays.filter(d => getDeficitStatus(d.total) === 'deficit').length;
  summaryEl.textContent = `${inDeficitCount} of ${combinedDays.length} days in deficit`;

  if (selectedHistoryIndex === null || selectedHistoryIndex >= combinedDays.length) {
    selectedHistoryIndex = combinedDays.length - 1;
  }

  const highestLogged = Math.max(...combinedDays.map(d => d.total), settings.maintCeiling * 1.1, 500);
  const ceilingLineBottomPct = (settings.deficitCeiling / highestLogged) * 100;

  const barsHTML = combinedDays.map((day, idx) => {
    const status = getDeficitStatus(day.total);
    const colorVar = status === 'deficit' ? 'var(--deficit)' : status === 'maint' ? 'var(--maint)' : 'var(--surplus)';
    const heightPct = Math.max(4, Math.min(100, (day.total / highestLogged) * 100));
    const dateObj = new Date(day.date + 'T00:00:00');
    const shortLabel = day.isToday ? 'Today' : `${dateObj.getMonth() + 1}/${dateObj.getDate()}`;
    const showTick = combinedDays.length <= 7 || idx % 2 === 0 || day.isToday;

    return `
      <div class="history-bar-col ${idx === selectedHistoryIndex ? 'active' : ''}"
           onclick="selectHistoryBar(${idx})"
           title="${shortLabel}: ${day.total} kcal">
        <div class="history-bar ${day.isToday ? 'is-today' : ''}" style="height: ${heightPct}%; background: ${colorVar};"></div>
        ${showTick ? `<span class="history-date-tick">${shortLabel}</span>` : ''}
      </div>
    `;
  }).join('');

  const selectedDay = combinedDays[selectedHistoryIndex];
  const selDate = selectedDay.isToday
    ? 'Today (Live)'
    : new Date(selectedDay.date + 'T00:00:00').toLocaleDateString('en-US', {
        weekday: 'short', month: 'short', day: 'numeric'
      });
  const selStatus = getDeficitStatus(selectedDay.total);
  const selDiff = selectedDay.total - settings.deficitCeiling;
  const diffBadge = selDiff <= 0
    ? `${Math.abs(selDiff).toLocaleString()} under goal`
    : `+${selDiff.toLocaleString()} over goal`;
  const selColor = selStatus === 'deficit' ? 'var(--deficit-dark)' : selStatus === 'maint' ? 'var(--maint-dark)' : 'var(--surplus-dark)';

  const rowsHTML = [...combinedDays].reverse().slice(0, 365).map(day => {
    const status = getDeficitStatus(day.total);
    const bg = status === 'deficit' ? 'var(--deficit-bg)' : status === 'maint' ? 'var(--maint-bg)' : 'var(--surplus-bg)';
    const fg = status === 'deficit' ? 'var(--deficit-dark)' : status === 'maint' ? 'var(--maint-dark)' : 'var(--surplus-dark)';
    const diff = day.total - settings.deficitCeiling;
    const deltaText = diff <= 0 ? `-${Math.abs(diff)} kcal` : `+${diff} kcal`;
    const formatted = day.isToday
      ? 'Today (In Progress)'
      : new Date(day.date + 'T00:00:00').toLocaleDateString('en-US', {
          weekday: 'short', month: 'short', day: 'numeric'
        });
    return `
      <div class="history-row-item" style="background: ${bg}; color: ${fg};">
        <span>${formatted}</span>
        <span>${day.total.toLocaleString()} kcal (${deltaText})</span>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="history-chart-wrap">
      <div class="ceiling-ref-line" style="bottom: calc(26px + ${ceilingLineBottomPct * 0.72}%);">
        <span class="ceiling-ref-tag">Goal ${settings.deficitCeiling.toLocaleString()}</span>
      </div>
      ${barsHTML}
    </div>
    <div class="history-inspector">
      <span>${selDate}</span>
      <span style="color: ${selColor};">${selectedDay.total.toLocaleString()} kcal (${diffBadge})</span>
    </div>
    <div class="history-pills">${rowsHTML}</div>
  `;
}

function selectHistoryBar(idx) {
  selectedHistoryIndex = idx;
  renderHistoryVisual();
}

function renderEntries() {
  const listEl = document.getElementById("calorieEntries");
  document.getElementById("entryCountLabel").textContent =
    `${calorieEntries.length} ${calorieEntries.length === 1 ? 'entry' : 'entries'}`;

  if (calorieEntries.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No calories logged yet today. Tap a Quick Add button or use ✨ AI above.</div>`;
    return;
  }

  const itemsHTML = calorieEntries
    .map((entry, originalIdx) => ({ entry, originalIdx }))
    .reverse()
    .map(({ entry, originalIdx }) => {
      const timeStr = new Date(entry.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const noteText = entry.note ? `${escapeHTML(entry.note)} · ` : '';
      return `
        <div class="entry-item">
          <div class="entry-left">
            <span class="entry-kcal">+${entry.amount.toLocaleString()} kcal</span>
            <span class="entry-meta">${noteText}${timeStr}</span>
          </div>
          <button class="delete-entry-btn" onclick="deleteEntry(${originalIdx})" title="Delete entry">×</button>
        </div>
      `;
    })
    .join('');

  listEl.innerHTML = itemsHTML;
}

function renderHourlyChart() {
  const hourlyData = buildHourlyBins(calorieEntries, new Date().toDateString());
  const maxHourly = Math.max(...hourlyData);
  document.getElementById("maxBarValue").textContent = `${maxHourly.toLocaleString()} kcal`;

  const chartEl = document.getElementById("hourlyChart");
  const tickLabels = { 0: '12a', 6: '6a', 12: '12p', 18: '6p', 23: '11p' };

  chartEl.innerHTML = hourlyData.map((val, hour) => {
    const heightPct = maxHourly > 0 ? Math.max(val > 0 ? 6 : 0, (val / maxHourly) * 100) : 0;
    const label = tickLabels[hour] ? `<span class="hour-tick">${tickLabels[hour]}</span>` : '';
    return `
      <div class="hour-col" title="${hour}:00 — ${val} kcal">
        <div class="hour-bar" style="height: ${heightPct}%;"></div>
        ${label}
      </div>
    `;
  }).join('');
}

// --- Event Listeners & Boot ---
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    if (getFirebaseEndpoint()) {
      pullFromCloud(false);
    } else {
      renderHeroAndPace(false);
    }
  }
});

calorieInput.addEventListener("keydown", e => {
  if (e.key === "Enter") logFromInput();
});

entryNoteInput.addEventListener("keydown", e => {
  if (e.key === "Enter") estimateWithGemini();
});

window.onload = loadData;
