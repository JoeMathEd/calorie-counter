const STORAGE_KEY = "dailyCalorieData";
const LAST_RESET_DATE_KEY = "lastResetDate";
const HISTORY_KEY = "dailyCalorieTotalsHistory";
const HOURLY_HISTORY_KEY = "dailyHourlyHistory";
const PACE_ZONE_HISTORY_KEY = "dailyPaceZoneHistory";
const SETTINGS_KEY = "calorieDeficitSettings";
const GEMINI_KEY_STORAGE = "geminiApiKey";
const FIREBASE_CONFIG_KEY = "firebaseSyncConfig";
const MAX_CLOUD_DAYS = 3650; // Keep up to 10 years of daily totals in Firebase

let currentCalories = 0;
let calorieEntries = [];
let dailyHistory = [];
let hourlyHistory = [];
let paceZoneHistory = [];
let settings = {
  deficitCeiling: 1500,
  maintCeiling: 2300,
  priorConfig: DEFAULT_PRIOR_CONFIG,
};
let geminiApiKey = "";
let firebaseConfig = { url: "", secret: "" };
let selectedHistoryIndex = null;
let lastSyncedAt = 0;
let attachedPhoto = null;
let toastTimer = null;

function getTodayDateString() {
  return new Date().toDateString();
}

function toISODate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatShortDate(isoStr) {
  const parts = isoStr.split("-");
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

function loadData() {
  const savedSettings = localStorage.getItem(SETTINGS_KEY);
  if (savedSettings) {
    try {
      const parsed = JSON.parse(savedSettings);
      settings = {
        deficitCeiling: parsed.deficitCeiling || 1500,
        maintCeiling: parsed.maintCeiling || 2300,
        priorConfig: sanitizePriorConfig(parsed.priorConfig),
      };
    } catch (e) {}
  }

  geminiApiKey = localStorage.getItem(GEMINI_KEY_STORAGE) || "";
  const savedFb = localStorage.getItem(FIREBASE_CONFIG_KEY);
  if (savedFb) {
    try { firebaseConfig = JSON.parse(savedFb); } catch (e) {}
  }
  updateSettingsUI();

  const savedHistory = localStorage.getItem(HISTORY_KEY);
  if (savedHistory) {
    try { dailyHistory = JSON.parse(savedHistory); } catch (e) { dailyHistory = []; }
  }

  const savedHourlyHistory = localStorage.getItem(HOURLY_HISTORY_KEY);
  if (savedHourlyHistory) {
    try { hourlyHistory = JSON.parse(savedHourlyHistory); } catch (e) { hourlyHistory = []; }
  }

  const savedPaceZoneHistory = localStorage.getItem(PACE_ZONE_HISTORY_KEY);
  if (savedPaceZoneHistory) {
    try { paceZoneHistory = JSON.parse(savedPaceZoneHistory); } catch (e) { paceZoneHistory = []; }
  }

  const today = getTodayDateString();
  const lastReset = localStorage.getItem(LAST_RESET_DATE_KEY);
  const savedData = localStorage.getItem(STORAGE_KEY);

  if (savedData) {
    const parsed = JSON.parse(savedData);
    currentCalories = parsed.totalCalories || 0;
    calorieEntries = parsed.entries || [];
  }

  if (lastReset && lastReset !== today) {
    if (currentCalories > 0) {
      const prevDateObj = new Date(lastReset);
      if (!isNaN(prevDateObj)) {
        const iso = toISODate(prevDateObj);
        if (!dailyHistory.some(item => item.date === iso)) {
          dailyHistory.push({ date: iso, total: currentCalories });
          dailyHistory.sort((a, b) => a.date.localeCompare(b.date));
          dailyHistory = dailyHistory.slice(-MAX_CLOUD_DAYS);
          localStorage.setItem(HISTORY_KEY, JSON.stringify(dailyHistory));
        }
        // Snapshot pace-zone distribution using the model active on that day
        if (!paceZoneHistory.some(item => item.date === iso)) {
          const snap = computeDayPaceZones(calorieEntries, settings, hourlyHistory);
          if (snap) {
            paceZoneHistory.push({ date: iso, ...snap });
            paceZoneHistory.sort((a, b) => a.date.localeCompare(b.date));
            paceZoneHistory = paceZoneHistory.slice(-MAX_CLOUD_DAYS);
            localStorage.setItem(PACE_ZONE_HISTORY_KEY, JSON.stringify(paceZoneHistory));
          }
        }
        const bins = new Array(24).fill(0);
        calorieEntries.forEach(e => {
          const hr = new Date(e.timestamp).getHours();
          if (hr >= 0 && hr < 24) bins[hr] += (e.calories || 0);
        });
        const hIdx = hourlyHistory.findIndex(item => item.date === iso);
        if (hIdx >= 0) hourlyHistory[hIdx] = { date: iso, bins };
        else hourlyHistory.push({ date: iso, bins });
        hourlyHistory.sort((a, b) => a.date.localeCompare(b.date));
        hourlyHistory = hourlyHistory.slice(-30);
        localStorage.setItem(HOURLY_HISTORY_KEY, JSON.stringify(hourlyHistory));
      }
    }
    currentCalories = 0;
    calorieEntries = [];
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ totalCalories: 0, entries: [] }));
    localStorage.setItem(LAST_RESET_DATE_KEY, today);
  } else if (!lastReset) {
    localStorage.setItem(LAST_RESET_DATE_KEY, today);
  }

  updateUI(false);

  if (getFirebaseEndpoint()) {
    pullFromCloud(true);
  }
}

function saveData(shouldSync = true) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    totalCalories: currentCalories,
    entries: calorieEntries,
  }));
  localStorage.setItem(LAST_RESET_DATE_KEY, getTodayDateString());
  if (shouldSync) pushToCloud();
}

function addEntry(amount, note = "") {
  if (isNaN(amount) || amount <= 0) return;
  const cleanNote = note.trim();
  calorieEntries.push({
    calories: amount,
    timestamp: new Date().toISOString(),
    note: cleanNote,
  });
  currentCalories += amount;
  saveData(true);
  updateUI(true);
  showToast(`Logged +${amount} kcal${cleanNote ? ` (${cleanNote})` : ""}`);
}

function quickLog(amount) {
  addEntry(amount, "Quick add");
}

function adjustInput(delta) {
  const input = document.getElementById("calorieInput");
  let val = parseInt(input.value, 10) || 0;
  val = Math.max(1, val + delta);
  input.value = val;
}

function logFromInput() {
  const input = document.getElementById("calorieInput");
  const noteInput = document.getElementById("entryNote");
  const amount = parseInt(input.value, 10);
  if (isNaN(amount) || amount <= 0) {
    showToast("Enter a valid calorie amount");
    return;
  }
  addEntry(amount, noteInput.value);
  noteInput.value = "";
  clearAttachedPhoto();
  input.value = 100;
}

function undoLastEntry() {
  if (calorieEntries.length === 0) {
    showToast("Nothing to undo");
    return;
  }
  const removed = calorieEntries.pop();
  currentCalories = Math.max(0, currentCalories - removed.calories);
  saveData(true);
  updateUI(true);
  showToast(`Removed ${removed.calories} kcal`);
}

function deleteEntry(indexFromTop) {
  const actualIndex = calorieEntries.length - 1 - indexFromTop;
  const removed = calorieEntries.splice(actualIndex, 1)[0];
  currentCalories = Math.max(0, currentCalories - removed.calories);
  saveData(true);
  updateUI(true);
  showToast(`Deleted ${removed.calories} kcal entry`);
}

function resetCalories() {
  if (currentCalories === 0 && calorieEntries.length === 0) return;
  if (confirm("Reset today's calorie log to 0? (Past days stay saved)")) {
    currentCalories = 0;
    calorieEntries = [];
    saveData(true);
    updateUI(false);
    showToast("Today's log reset");
  }
}

function updateUI(animate = false) {
  renderHeroAndPace(animate);
  renderIntakeModelChart();
  renderHistoryVisual();
  renderEntries();
  renderPaceZoneChart();
}

function renderHeroAndPace(animate) {
  const heroEl = document.getElementById("calorieDisplay");
  const badgeEl = document.getElementById("statusBadge");
  heroEl.textContent = currentCalories.toLocaleString();

  if (animate) {
    heroEl.classList.remove("bump");
    void heroEl.offsetWidth;
    heroEl.classList.add("bump");
    setTimeout(() => heroEl.classList.remove("bump"), 180);
  }

  const now = new Date();
  const hourFloat = now.getHours() + now.getMinutes() / 60;
  const frac = getBlendedExpectedFraction(hourFloat);

  const expectedDeficit = settings.deficitCeiling * frac;
  const expectedMaint = settings.maintCeiling * frac;
  const bandLow = expectedDeficit * 0.90;
  const bandHigh = expectedDeficit * 1.10;

  let paceStatus;
  if (currentCalories > expectedMaint) {
    paceStatus = 'over-maint';
  } else if (currentCalories > bandHigh) {
    paceStatus = 'maint-zone';
  } else if (currentCalories >= bandLow) {
    paceStatus = 'on-pace';
  } else {
    paceStatus = 'behind';
  }

  const scaleMax = Math.max(settings.maintCeiling, currentCalories, 2000);
  const pct = (val) => Math.min(100, Math.max(0, (val / scaleMax) * 100));

  const bandEl = document.getElementById("paceBand");
  bandEl.style.left = `${pct(bandLow)}%`;
  bandEl.style.width = `${Math.max(0, pct(bandHigh) - pct(bandLow))}%`;

  document.getElementById("paceExpectedLine").style.left = `${pct(expectedDeficit)}%`;
  document.getElementById("paceMaintLine").style.left = `${pct(expectedMaint)}%`;

  const fillEl = document.getElementById("paceBarFill");
  fillEl.style.width = `${pct(currentCalories)}%`;

  const paceStatusEl = document.getElementById("paceStatusLabel");
  const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const deficitDiff = settings.deficitCeiling - currentCalories;
  const remainingText = deficitDiff >= 0
    ? `${deficitDiff.toLocaleString()} left today`
    : `${Math.abs(deficitDiff).toLocaleString()} over goal`;

  if (paceStatus === 'over-maint') {
    const over = Math.round(currentCalories - expectedMaint);
    heroEl.style.color = "var(--surplus-dark)";
    badgeEl.className = "status-badge status-surplus";
    badgeEl.textContent = remainingText;
    fillEl.style.backgroundColor = "var(--surplus)";
    paceStatusEl.style.color = "var(--surplus-dark)";
    paceStatusEl.textContent = `+${over.toLocaleString()} above maint (${timeStr})`;
  } else if (paceStatus === 'maint-zone') {
    heroEl.style.color = "var(--maint-dark)";
    badgeEl.className = "status-badge status-maint";
    badgeEl.textContent = remainingText;
    fillEl.style.backgroundColor = "var(--maint)";
    paceStatusEl.style.color = "var(--maint-dark)";
    paceStatusEl.textContent = `Deficit–Maint zone (${timeStr})`;
  } else if (paceStatus === 'on-pace') {
    heroEl.style.color = "var(--deficit-dark)";
    badgeEl.className = "status-badge status-deficit";
    badgeEl.textContent = remainingText;
    fillEl.style.backgroundColor = "var(--deficit)";
    paceStatusEl.style.color = "var(--deficit-dark)";
    paceStatusEl.textContent = `On deficit pace (${timeStr})`;
  } else {
    const belowBand = Math.round(bandLow - currentCalories);
    heroEl.style.color = "var(--accent-dark)";
    badgeEl.className = "status-badge status-behind";
    badgeEl.textContent = remainingText;
    fillEl.style.backgroundColor = "var(--accent)";
    paceStatusEl.style.color = "var(--accent-dark)";
    paceStatusEl.textContent = `${belowBand.toLocaleString()} below pace (${timeStr})`;
  }

  document.getElementById("paceExpectedText").textContent =
    `Def: ${Math.round(expectedDeficit).toLocaleString()} · Maint: ${Math.round(expectedMaint).toLocaleString()}`;
  document.getElementById("paceScaleMaxText").textContent = `${scaleMax.toLocaleString()} kcal`;
}

function classifyDay(total) {
  if (total <= settings.deficitCeiling) {
    return { label: "Deficit", color: "var(--deficit)", bg: "var(--deficit-bg)", text: "var(--deficit-dark)" };
  }
  if (total <= settings.maintCeiling) {
    return { label: "Maintenance", color: "var(--maint)", bg: "var(--maint-bg)", text: "var(--maint-dark)" };
  }
  return { label: "Surplus", color: "var(--surplus)", bg: "var(--surplus-bg)", text: "var(--surplus-dark)" };
}

function renderHistoryVisual() {
  const container = document.getElementById("historyVisualContainer");
  const summaryBanner = document.getElementById("weeklySummaryBanner");
  const streakLabel = document.getElementById("deficitStreakSummary");

  const combined = [...dailyHistory];
  const todayISO = toISODate(new Date());
  const existingTodayIdx = combined.findIndex(d => d.date === todayISO);
  if (currentCalories > 0) {
    if (existingTodayIdx >= 0) combined[existingTodayIdx].total = currentCalories;
    else combined.push({ date: todayISO, total: currentCalories, isToday: true });
  }
  combined.sort((a, b) => a.date.localeCompare(b.date));

  if (combined.length === 0) {
    streakLabel.textContent = "0 days logged";
    summaryBanner.style.background = "var(--surface-subtle)";
    summaryBanner.style.color = "var(--text-muted)";
    summaryBanner.innerHTML = `<span>Log today's meals to start your streak</span>`;
    container.innerHTML = `<div class="empty-state">Each day's total saves automatically at midnight.</div>`;
    return;
  }

  const recentCompleted = combined.filter(d => d.date !== todayISO && !d.isToday).slice(-7);
  if (recentCompleted.length > 0) {
    const bankDelta = recentCompleted.reduce((acc, d) => acc + (settings.deficitCeiling - d.total), 0);
    const isUnder = bankDelta >= 0;
    summaryBanner.style.background = isUnder ? "var(--deficit-bg)" : "var(--maint-bg)";
    summaryBanner.style.color = isUnder ? "var(--deficit-dark)" : "var(--maint-dark)";
    summaryBanner.innerHTML = `
      <span>${recentCompleted.length}-Day Deficit Bank</span>
      <span>${Math.abs(bankDelta).toLocaleString()} kcal ${isUnder ? "under" : "over"} target ceiling</span>
    `;
  } else {
    summaryBanner.style.background = "var(--surface-subtle)";
    summaryBanner.style.color = "var(--text-muted)";
    summaryBanner.innerHTML = `<span>Today is your first tracked day</span><span>Goal ≤ ${settings.deficitCeiling.toLocaleString()} kcal</span>`;
  }

  const deficitDays = combined.filter(d => d.total <= settings.deficitCeiling).length;
  streakLabel.textContent = `${deficitDays} of ${combined.length} days in deficit`;

  const displayDays = combined.slice(-365);
  const maxVal = Math.max(settings.maintCeiling * 1.15, ...displayDays.map(d => d.total), 100);
  const ceilingLineBottom = Math.min(92, (settings.deficitCeiling / maxVal) * 100);

  let barsHtml = `
    <div class="history-chart-wrap" id="historyChartScroll">
      <div class="ceiling-ref-line" style="bottom: calc(26px + (100% - 48px) * ${ceilingLineBottom / 100});">
        <span class="ceiling-ref-tag">≤ ${settings.deficitCeiling.toLocaleString()}</span>
      </div>
  `;

  displayDays.forEach((day, idx) => {
    const cls = classifyDay(day.total);
    const heightPct = Math.max(4, (day.total / maxVal) * 100);
    const isToday = day.date === todayISO || day.isToday;
    const shortLabel = isToday ? "Today" : formatShortDate(day.date);
    const showTick = displayDays.length <= 10 || idx === 0 || idx === displayDays.length - 1 || idx % Math.ceil(displayDays.length / 5) === 0;
    const activeCls = selectedHistoryIndex === idx ? "active" : "";

    barsHtml += `
      <div class="history-bar-col ${activeCls}" onclick="inspectHistoryDay(${idx}, '${day.date}', ${day.total}, ${isToday})" title="${shortLabel}: ${day.total.toLocaleString()} kcal (${cls.label})">
        <div class="history-bar ${isToday ? "is-today" : ""}" style="height: ${heightPct}%; background: ${cls.color};"></div>
        ${showTick ? `<span class="history-date-tick">${shortLabel}</span>` : ""}
      </div>
    `;
  });

  barsHtml += `</div>`;

  const inspectDay = selectedHistoryIndex !== null && displayDays[selectedHistoryIndex]
    ? displayDays[selectedHistoryIndex]
    : displayDays[displayDays.length - 1];
  const iCls = classifyDay(inspectDay.total);
  const iLabel = inspectDay.date === todayISO || inspectDay.isToday ? "Today (in progress)" : formatShortDate(inspectDay.date);
  const diff = settings.deficitCeiling - inspectDay.total;
  const diffText = diff >= 0 ? `${diff.toLocaleString()} under goal` : `${Math.abs(diff).toLocaleString()} above goal`;

  barsHtml += `
    <div class="history-inspector" id="historyInspector">
      <span>${iLabel}</span>
      <span style="color: ${iCls.text};">${inspectDay.total.toLocaleString()} kcal · ${iCls.label} (${diffText})</span>
    </div>
  `;

  barsHtml += `<div class="history-pills">`;
  [...displayDays].reverse().forEach(day => {
    const cls = classifyDay(day.total);
    const isToday = day.date === todayISO || day.isToday;
    barsHtml += `
      <div class="history-row-item" style="background: ${cls.bg}; color: ${cls.text};">
        <span>${isToday ? "Today" : formatShortDate(day.date)}</span>
        <span>${day.total.toLocaleString()} kcal · ${cls.label}</span>
      </div>
    `;
  });
  barsHtml += `</div>`;

  container.innerHTML = barsHtml;

  const scroller = document.getElementById("historyChartScroll");
  if (scroller) scroller.scrollLeft = scroller.scrollWidth;
}

function inspectHistoryDay(idx, dateStr, total, isToday) {
  selectedHistoryIndex = idx;
  renderHistoryVisual();
}

function renderEntries() {
  const container = document.getElementById("calorieEntries");
  const countLabel = document.getElementById("entryCountLabel");
  countLabel.textContent = `${calorieEntries.length} ${calorieEntries.length === 1 ? "entry" : "entries"}`;

  if (calorieEntries.length === 0) {
    container.innerHTML = `<div class="empty-state">No entries logged yet today.</div>`;
    return;
  }

  container.innerHTML = calorieEntries.slice().reverse().map((entry, idx) => {
    const time = new Date(entry.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const noteText = entry.note ? `${entry.note} · ` : "";
    return `
      <div class="entry-item">
        <div class="entry-left">
          <span class="entry-kcal">+${entry.calories.toLocaleString()} kcal</span>
          <span class="entry-meta">${noteText}${time}</span>
        </div>
        <button class="delete-entry-btn" onclick="deleteEntry(${idx})" title="Delete entry">×</button>
      </div>
    `;
  }).join("");
}

function formatHourShort(h) {
  const whole = Math.floor(h);
  const mins = Math.round((h - whole) * 60);
  const ampm = whole >= 12 && whole < 24 ? "PM" : "AM";
  const h12 = whole % 12 === 0 ? 12 : whole % 12;
  return mins === 0 ? `${h12} ${ampm}` : `${h12}:${String(mins).padStart(2, "0")} ${ampm}`;
}

function computeDayPaceZones(entries, activeSettings, historyForModel, upToHour = null) {
  const priorCfg = sanitizePriorConfig(activeSettings && activeSettings.priorConfig);
  const ws = priorCfg.windowStart;
  const we = priorCfg.windowEnd;
  const endHour = upToHour === null ? we : Math.min(we, upToHour);

  if (endHour <= ws) return null;

  const sorted = (Array.isArray(entries) ? entries : [])
    .map(e => {
      const d = new Date(e.timestamp);
      return {
        hour: d.getHours() + d.getMinutes() / 60,
        kcal: Number(e.calories) || 0,
      };
    })
    .filter(e => Number.isFinite(e.hour) && e.kcal > 0)
    .sort((a, b) => a.hour - b.hour);

  const step = 0.25; // 15-minute resolution
  const counts = { blue: 0, green: 0, amber: 0, red: 0 };
  let totalTicks = 0;

  for (let t = ws + step / 2; t <= endHour; t += step) {
    let cumCal = 0;
    for (const e of sorted) {
      if (e.hour <= t) cumCal += e.kcal;
      else break;
    }

    const frac = getBlendedExpectedFraction(t, historyForModel);
    const expectedDeficit = activeSettings.deficitCeiling * frac;
    const expectedMaint = activeSettings.maintCeiling * frac;
    const bandLow = expectedDeficit * 0.90;
    const bandHigh = expectedDeficit * 1.10;

    if (cumCal > expectedMaint) counts.red++;
    else if (cumCal > bandHigh) counts.amber++;
    else if (cumCal >= bandLow) counts.green++;
    else counts.blue++;

    totalTicks++;
  }

  if (totalTicks === 0) return null;

  // Convert to integer percentages summing to 100
  const raw = {
    blue: (counts.blue / totalTicks) * 100,
    green: (counts.green / totalTicks) * 100,
    amber: (counts.amber / totalTicks) * 100,
    red: (counts.red / totalTicks) * 100,
  };
  const out = {
    blue: Math.floor(raw.blue),
    green: Math.floor(raw.green),
    amber: Math.floor(raw.amber),
    red: Math.floor(raw.red),
  };
  let remainder = 100 - (out.blue + out.green + out.amber + out.red);
  const order = ["blue", "green", "amber", "red"].sort(
    (a, b) => (raw[b] - out[b]) - (raw[a] - out[a])
  );
  for (let i = 0; i < remainder; i++) {
    out[order[i % 4]]++;
  }
  return out;
}

function renderPaceZoneChart() {
  const container = document.getElementById("paceZoneChart");
  const labelEl = document.getElementById("paceZoneWindowLabel");
  if (!container) return;

  const priorCfg = sanitizePriorConfig(settings.priorConfig);
  if (labelEl) {
    labelEl.textContent = `${formatHourShort(priorCfg.windowStart)} – ${formatHourShort(priorCfg.windowEnd)}`;
  }

  const rows = [];
  const todayISO = toISODate(new Date());
  const now = new Date();
  const nowHour = now.getHours() + now.getMinutes() / 60;

  // Live row for Today (if currently inside or past windowStart)
  if (calorieEntries.length > 0 && nowHour > priorCfg.windowStart) {
    const todaySnap = computeDayPaceZones(calorieEntries, settings, hourlyHistory, nowHour);
    if (todaySnap) {
      rows.push({ date: todayISO, label: "Today", isToday: true, ...todaySnap });
    }
  }

  // Completed historical snapshots, newest first
  const past = [...paceZoneHistory]
    .filter(d => d && d.date && d.date !== todayISO)
    .sort((a, b) => b.date.localeCompare(a.date));

  past.forEach(d => {
    rows.push({
      date: d.date,
      label: formatShortDate(d.date),
      isToday: false,
      blue: d.blue || 0,
      green: d.green || 0,
      amber: d.amber || 0,
      red: d.red || 0,
    });
  });

  if (rows.length === 0) {
    container.innerHTML = `<div class="empty-state">Daily pace-zone breakdowns appear here as you log during your active eating window.</div>`;
    return;
  }

  container.innerHTML = rows.map(r => {
    const seg = (cls, pct) => pct > 0
      ? `<div class="zone-seg ${cls}" style="width: ${pct}%;">${pct >= 14 ? `${pct}%` : ""}</div>`
      : "";
    const tip = `${r.label}: Behind ${r.blue}% · On Pace ${r.green}% · Maint ${r.amber}% · Over ${r.red}%`;
    return `
      <div class="zone-row" title="${tip}">
        <span class="zone-row-date ${r.isToday ? "is-today" : ""}">${r.label}</span>
        <div class="zone-bar-track">
          ${seg("zone-seg-blue", r.blue)}
          ${seg("zone-seg-green", r.green)}
          ${seg("zone-seg-amber", r.amber)}
          ${seg("zone-seg-red", r.red)}
        </div>
      </div>
    `;
  }).join("");
}

document.getElementById("calorieInput").addEventListener("keydown", e => {
  if (e.key === "Enter") logFromInput();
});
document.getElementById("entryNote").addEventListener("keydown", e => {
  if (e.key === "Enter") {
    if (geminiApiKey && document.getElementById("entryNote").value.trim()) {
      estimateWithGemini();
    } else {
      logFromInput();
    }
  }
});

// Refresh pace bar live every minute so the marker glides across the day
setInterval(() => {
  renderHeroAndPace(false);
  renderIntakeModelChart();
}, 60000);

window.addEventListener("load", loadData);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && getFirebaseEndpoint()) {
    pullFromCloud(true);
  }
});
