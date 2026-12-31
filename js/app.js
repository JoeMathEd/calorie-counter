// --- Pocket Calorie Log Main Application ---

const TODAY_STORAGE_KEY = "dailyCalorieData";
const LAST_RESET_KEY = "lastResetDate";
const HISTORY_STORAGE_KEY = "dailyCalorieTotalsHistory";
const HOURLY_HISTORY_KEY = "dailyHourlyHistory";
const PACE_ZONE_HISTORY_KEY = "dailyPaceZoneHistory";
const MAX_CLOUD_DAYS = 30;

let settings = {
  deficitCeiling: 1500,
  maintCeiling: 2300,
  priorConfig: sanitizePriorConfig(DEFAULT_PRIOR_CONFIG)
};

let dailyData = { totalCalories: 0, entries: [] };
let dailyHistory = [];
let hourlyHistory = [];
let paceZoneHistory = [];
let selectedHistoryDate = null;

function toISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function buildHourlyBins(entries) {
  const bins = new Array(24).fill(0);
  (Array.isArray(entries) ? entries : []).forEach(e => {
    const hr = new Date(e.timestamp).getHours();
    if (hr >= 0 && hr < 24) bins[hr] += Number(e.calories) || 0;
  });
  return bins;
}

function archivePreviousDay(prevDateObj) {
  const iso = toISODate(prevDateObj);
  if ((dailyData.totalCalories || 0) > 0) {
    dailyHistory = dailyHistory.filter(h => h.date !== iso);
    dailyHistory.push({ date: iso, total: dailyData.totalCalories });
    dailyHistory = dailyHistory.slice(-MAX_CLOUD_DAYS);
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(dailyHistory));

    hourlyHistory = hourlyHistory.filter(h => h.date !== iso);
    hourlyHistory.push({ date: iso, bins: buildHourlyBins(dailyData.entries) });
    hourlyHistory = hourlyHistory.slice(-MAX_CLOUD_DAYS);
    localStorage.setItem(HOURLY_HISTORY_KEY, JSON.stringify(hourlyHistory));

    const priorHist = hourlyHistory.filter(h => h.date < iso);
    const snap = computeDayPaceZones(dailyData.entries, settings, priorHist);
    if (snap) {
      paceZoneHistory = paceZoneHistory.filter(z => z.date !== iso);
      paceZoneHistory.push({ date: iso, ...snap });
      paceZoneHistory = paceZoneHistory.slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(PACE_ZONE_HISTORY_KEY, JSON.stringify(paceZoneHistory));
    }
  }
}

function loadData() {
  try {
    const savedSettings = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || "null");
    if (savedSettings) {
      settings = {
        deficitCeiling: Number(savedSettings.deficitCeiling) || 1500,
        maintCeiling: Number(savedSettings.maintCeiling) || 2300,
        priorConfig: sanitizePriorConfig(savedSettings.priorConfig)
      };
    }
  } catch {}

  try {
    dailyHistory = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
    hourlyHistory = JSON.parse(localStorage.getItem(HOURLY_HISTORY_KEY) || "[]");
    paceZoneHistory = JSON.parse(localStorage.getItem(PACE_ZONE_HISTORY_KEY) || "[]");
    dailyData = JSON.parse(localStorage.getItem(TODAY_STORAGE_KEY) || '{"totalCalories":0,"entries":[]}');
  } catch {}

  const todayStr = new Date().toDateString();
  const lastReset = localStorage.getItem(LAST_RESET_KEY);
  if (lastReset && lastReset !== todayStr) {
    archivePreviousDay(new Date(lastReset));
    dailyData = { totalCalories: 0, entries: [] };
    localStorage.setItem(TODAY_STORAGE_KEY, JSON.stringify(dailyData));
  }
  localStorage.setItem(LAST_RESET_KEY, todayStr);

  updateSettingsUI();
  updateUI();
}

function saveToday() {
  localStorage.setItem(TODAY_STORAGE_KEY, JSON.stringify(dailyData));
  localStorage.setItem(LAST_RESET_KEY, new Date().toDateString());
}

function addEntry(calories, note = "") {
  const kcal = Math.round(Number(calories) || 0);
  if (kcal <= 0) return;

  dailyData.entries.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    calories: kcal,
    note: (note || "").trim(),
    timestamp: new Date().toISOString()
  });
  dailyData.totalCalories = dailyData.entries.reduce((s, e) => s + (Number(e.calories) || 0), 0);

  saveToday();
  updateUI();
  const hero = document.getElementById("calorieDisplay");
  if (hero) {
    hero.classList.remove("bump");
    void hero.offsetWidth;
    hero.classList.add("bump");
  }
  pushToCloud();
}

function quickLog(amount) {
  addEntry(amount, "Quick add");
  showToast(`Added +${amount} kcal`);
}

function adjustInput(delta) {
  const input = document.getElementById("calorieInput");
  if (!input) return;
  const val = Math.max(1, (parseInt(input.value, 10) || 0) + delta);
  input.value = val;
}

function logFromInput() {
  const calEl = document.getElementById("calorieInput");
  const noteEl = document.getElementById("entryNote");
  const kcal = parseInt(calEl?.value, 10);
  if (!kcal || kcal <= 0) {
    showToast("Enter a valid calorie amount");
    return;
  }
  addEntry(kcal, noteEl?.value || "");
  if (noteEl) noteEl.value = "";
  if (typeof clearAttachedPhoto === "function") clearAttachedPhoto();
  showToast(`Logged ${kcal.toLocaleString()} kcal`);
}

function undoLastEntry() {
  if (dailyData.entries.length === 0) {
    showToast("Nothing to undo");
    return;
  }
  const removed = dailyData.entries.shift();
  dailyData.totalCalories = dailyData.entries.reduce((s, e) => s + (Number(e.calories) || 0), 0);
  saveToday();
  updateUI();
  pushToCloud();
  showToast(`Removed ${removed.calories} kcal`);
}

function deleteEntry(id) {
  dailyData.entries = dailyData.entries.filter(e => e.id !== id);
  dailyData.totalCalories = dailyData.entries.reduce((s, e) => s + (Number(e.calories) || 0), 0);
  saveToday();
  updateUI();
  pushToCloud();
}

function resetCalories() {
  if (dailyData.entries.length === 0 && dailyData.totalCalories === 0) return;
  if (!confirm("Reset today's calorie log to 0?")) return;
  dailyData = { totalCalories: 0, entries: [] };
  saveToday();
  updateUI();
  pushToCloud();
  showToast("Today reset to 0");
}

function updateUI() {
  renderHeroAndPace();
  renderEntries();
  renderHistoryChart();
  renderPaceZoneChart();
  renderIntakeModelChart(settings, hourlyHistory);
}

function renderHeroAndPace() {
  const display = document.getElementById("calorieDisplay");
  const badge = document.getElementById("statusBadge");
  const paceLabel = document.getElementById("paceStatusLabel");
  const paceFill = document.getElementById("paceBarFill");
  const paceBand = document.getElementById("paceBand");
  const expLine = document.getElementById("paceExpectedLine");
  const maintLine = document.getElementById("paceMaintLine");
  const expText = document.getElementById("paceExpectedText");
  const maxText = document.getElementById("paceScaleMaxText");

  const total = Number(dailyData.totalCalories) || 0;
  const defGoal = Number(settings.deficitCeiling) || 1500;
  const maintGoal = Number(settings.maintCeiling) || 2300;
  const scaleMax = Math.max(maintGoal, total * 1.05, 500);

  if (display) display.textContent = total.toLocaleString();

  const now = new Date();
  const nowHr = now.getHours() + now.getMinutes() / 60;
  const pace = getBlendedExpectedFraction(nowHr, settings.priorConfig, hourlyHistory, defGoal, maintGoal);
  const zone = classifyPaceZone(total, pace);

  const colorMap = {
    blue: "var(--accent)",
    green: "var(--deficit)",
    amber: "var(--maint)",
    red: "var(--surplus)"
  };
  const labelMap = {
    blue: "Behind Pace",
    green: "On Pace",
    amber: "Maintenance Pace",
    red: "Over Pace"
  };

  if (display) display.style.color = total > maintGoal ? "var(--surplus-dark)" : "var(--text)";

  if (badge) {
    badge.className = "status-badge";
    if (total <= defGoal) {
      badge.classList.add(zone === "blue" ? "status-behind" : "status-deficit");
      badge.textContent = `${(defGoal - total).toLocaleString()} left today`;
    } else if (total <= maintGoal) {
      badge.classList.add("status-maint");
      badge.textContent = `${(total - defGoal).toLocaleString()} over goal · ${(maintGoal - total).toLocaleString()} to maint`;
    } else {
      badge.classList.add("status-surplus");
      badge.textContent = `${(total - maintGoal).toLocaleString()} over maintenance`;
    }
  }

  if (paceLabel) paceLabel.textContent = `${labelMap[zone]} (±${Math.round(pace.sigmaDeficit)} kcal band)`;
  if (paceFill) {
    paceFill.style.width = `${Math.min(100, (total / scaleMax) * 100)}%`;
    paceFill.style.backgroundColor = colorMap[zone];
  }
  if (paceBand) {
    const leftPct = Math.max(0, Math.min(100, (pace.bandLow / scaleMax) * 100));
    const rightPct = Math.max(leftPct, Math.min(100, (pace.bandHigh / scaleMax) * 100));
    paceBand.style.left = `${leftPct}%`;
    paceBand.style.width = `${Math.max(1, rightPct - leftPct)}%`;
  }
  if (expLine) expLine.style.left = `${Math.min(100, (pace.expectedDeficit / scaleMax) * 100)}%`;
  if (maintLine) maintLine.style.left = `${Math.min(100, (pace.expectedMaint / scaleMax) * 100)}%`;
  if (expText) expText.textContent = `Def: ${Math.round(pace.expectedDeficit).toLocaleString()} · Maint: ${Math.round(pace.expectedMaint).toLocaleString()}`;
  if (maxText) maxText.textContent = `${Math.round(scaleMax).toLocaleString()} kcal`;
}

function renderEntries() {
  const container = document.getElementById("calorieEntries");
  const countEl = document.getElementById("entryCountLabel");
  if (!container) return;

  const entries = dailyData.entries || [];
  if (countEl) countEl.textContent = `${entries.length} ${entries.length === 1 ? "entry" : "entries"}`;

  if (entries.length === 0) {
    container.innerHTML = `<div class="empty-state">No calories logged today yet.</div>`;
    return;
  }

  container.innerHTML = entries.map(e => {
    const timeStr = new Date(e.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const note = e.note ? e.note : "Logged calories";
    return `
      <div class="entry-item">
        <div class="entry-left">
          <span class="entry-kcal">${Number(e.calories).toLocaleString()} kcal</span>
          <span class="entry-meta">${note} · ${timeStr}</span>
        </div>
        <button class="delete-entry-btn" onclick="deleteEntry('${e.id}')" title="Delete entry">×</button>
      </div>
    `;
  }).join("");
}

function renderHistoryChart() {
  const container = document.getElementById("historyVisualContainer");
  const streakEl = document.getElementById("deficitStreakSummary");
  const banner = document.getElementById("weeklySummaryBanner");
  if (!container) return;

  const todayIso = toISODate(new Date());
  const combined = [...dailyHistory.filter(h => h.date !== todayIso), { date: todayIso, total: dailyData.totalCalories, isToday: true }]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-14);

  const pastCompleted = combined.filter(d => !d.isToday);
  const inDeficit = pastCompleted.filter(d => d.total <= settings.deficitCeiling).length;
  if (streakEl) streakEl.textContent = `${inDeficit} of ${pastCompleted.length} in deficit`;

  const last7 = pastCompleted.slice(-7);
  if (banner) {
    if (last7.length === 0) {
      banner.innerHTML = `<span>7-Day Deficit Bank</span><span>Log days to build bank</span>`;
      banner.style.background = "var(--surface-subtle)";
    } else {
      const bank = last7.reduce((s, d) => s + (settings.deficitCeiling - d.total), 0);
      const positive = bank >= 0;
      banner.style.background = positive ? "var(--deficit-bg)" : "var(--surplus-bg)";
      banner.style.color = positive ? "var(--deficit-dark)" : "var(--surplus-dark)";
      banner.innerHTML = `<span>7-Day Deficit Bank</span><span>${positive ? "+" : ""}${Math.round(bank).toLocaleString()} kcal</span>`;
    }
  }

  const maxVal = Math.max(settings.maintCeiling * 1.15, ...combined.map(d => d.total), 500);
  const ceilPct = Math.min(95, (settings.deficitCeiling / maxVal) * 100);

  const barsHtml = combined.map(d => {
    const hPct = Math.max(3, (d.total / maxVal) * 100);
    const color = d.total <= settings.deficitCeiling ? "var(--deficit)"
      : d.total <= settings.maintCeiling ? "var(--maint)" : "var(--surplus)";
    const label = d.isToday ? "Today" : d.date.slice(5);
    const active = selectedHistoryDate === d.date ? "active" : "";
    return `
      <div class="history-bar-col ${active}" onclick="selectHistoryDay('${d.date}')">
        <div class="history-bar ${d.isToday ? "is-today" : ""}" style="height:${hPct}%; background:${color};"></div>
        <span class="history-date-tick">${label}</span>
      </div>
    `;
  }).join("");

  const inspected = combined.find(d => d.date === selectedHistoryDate) || combined[combined.length - 1];
  const inspText = inspected
    ? `<span>${inspected.isToday ? "Today" : inspected.date}</span><span>${Math.round(inspected.total).toLocaleString()} kcal</span>`
    : "";

  container.innerHTML = `
    <div class="history-chart-wrap">
      <div class="ceiling-ref-line" style="bottom:${ceilPct}%;">
        <span class="ceiling-ref-tag">Goal ${settings.deficitCeiling.toLocaleString()}</span>
      </div>
      ${barsHtml}
    </div>
    <div class="history-inspector">${inspText}</div>
  `;
}

function selectHistoryDay(dateIso) {
  selectedHistoryDate = dateIso;
  renderHistoryChart();
}

function renderPaceZoneChart() {
  const container = document.getElementById("paceZoneChart");
  const winLabel = document.getElementById("paceZoneWindowLabel");
  if (!container) return;

  const cfg = sanitizePriorConfig(settings.priorConfig);
  const fmtHr = (h) => {
    const hr = Math.floor(h);
    const m = Math.round((h - hr) * 60);
    const suffix = hr >= 12 && hr < 24 ? "PM" : "AM";
    const h12 = hr % 12 === 0 ? 12 : hr % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
  };
  if (winLabel) winLabel.textContent = `${fmtHr(cfg.windowStart)} – ${fmtHr(cfg.windowEnd)}`;

  const todayIso = toISODate(new Date());
  const todaySnap = computeDayPaceZones(dailyData.entries, settings, hourlyHistory);
  const rows = [...paceZoneHistory.filter(r => r.date !== todayIso)];
  if (todaySnap) rows.push({ date: todayIso, ...todaySnap, isToday: true });

  rows.sort((a, b) => b.date.localeCompare(a.date));

  if (rows.length === 0) {
    container.innerHTML = `<div class="empty-state">No pace zone history yet.</div>`;
    return;
  }

  container.innerHTML = rows.map(r => {
    const seg = (cls, pct) => pct > 0
      ? `<div class="zone-seg ${cls}" style="width:${pct}%;">${pct >= 12 ? `${pct}%` : ""}</div>`
      : "";
    return `
      <div class="zone-row">
        <span class="zone-row-date ${r.isToday ? "is-today" : ""}">${r.isToday ? "Today" : r.date.slice(5)}</span>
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

window.addEventListener("DOMContentLoaded", () => {
  loadData();
  if (loadFirebaseConfig()) {
    pullFromCloud();
  }
  setInterval(() => {
    renderHeroAndPace();
    renderPaceZoneChart();
  }, 60000);
});
