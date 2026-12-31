// --- Settings UI & Firebase Realtime Database Sync ---

const SETTINGS_STORAGE_KEY = "calorieDeficitSettings";
const FIREBASE_CONFIG_KEY = "firebaseSyncConfig";
const GEMINI_KEY_STORAGE = "geminiApiKey";

function loadFirebaseConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(FIREBASE_CONFIG_KEY) || "null");
    if (raw && raw.url && raw.secret) return raw;
  } catch {}
  return null;
}

function getFirebaseEndpoint() {
  const cfg = loadFirebaseConfig();
  if (!cfg) return null;
  const base = cfg.url.trim().replace(/\/+$/, "");
  const code = encodeURIComponent(cfg.secret.trim());
  return `${base}/users/${code}.json`;
}

function setSyncStatus(text) {
  const el = document.getElementById("syncStatusLabel");
  if (el) el.textContent = text;
}

function updateSettingsUI() {
  const defInput = document.getElementById("deficitCeilingInput");
  const maintInput = document.getElementById("maintCeilingInput");
  const gemInput = document.getElementById("geminiApiKeyInput");
  const fbUrlInput = document.getElementById("firebaseUrlInput");
  const fbCodeInput = document.getElementById("firebaseSecretCodeInput");
  const pill = document.getElementById("settingsPillButton");

  if (defInput) defInput.value = settings.deficitCeiling;
  if (maintInput) maintInput.value = settings.maintCeiling;
  if (gemInput) gemInput.value = localStorage.getItem(GEMINI_KEY_STORAGE) || "";

  const fb = loadFirebaseConfig();
  if (fbUrlInput) fbUrlInput.value = fb?.url || "";
  if (fbCodeInput) fbCodeInput.value = fb?.secret || "";

  const prior = sanitizePriorConfig(settings.priorConfig);
  settings.priorConfig = prior;

  const startEl = document.getElementById("priorWindowStartInput");
  const endEl = document.getElementById("priorWindowEndInput");
  if (startEl) startEl.value = prior.windowStart;
  if (endEl) endEl.value = prior.windowEnd;

  prior.meals.forEach((m, idx) => {
    const wEl = document.getElementById(`meal${idx}WeightInput`);
    const muEl = document.getElementById(`meal${idx}MuInput`);
    const sEl = document.getElementById(`meal${idx}SigmaInput`);
    if (wEl) wEl.value = Math.round(m.weight * 100);
    if (muEl) muEl.value = m.mu;
    if (sEl) sEl.value = m.sigma;
  });

  if (pill) {
    pill.textContent = `Goal ≤ ${Number(settings.deficitCeiling).toLocaleString()} · Settings`;
  }
}

function toggleSettingsDrawer() {
  const drawer = document.getElementById("settingsDrawer");
  if (drawer) drawer.classList.toggle("open");
}

function saveSettings() {
  const defVal = Math.max(500, parseInt(document.getElementById("deficitCeilingInput")?.value, 10) || 1500);
  const maintVal = Math.max(defVal, parseInt(document.getElementById("maintCeilingInput")?.value, 10) || 2300);

  const windowStart = parseFloat(document.getElementById("priorWindowStartInput")?.value ?? 7);
  const windowEnd = parseFloat(document.getElementById("priorWindowEndInput")?.value ?? 20);
  const meals = ["Breakfast", "Lunch", "Dinner"].map((name, idx) => ({
    name,
    weight: Math.max(0, parseFloat(document.getElementById(`meal${idx}WeightInput`)?.value ?? 33)) / 100,
    mu: parseFloat(document.getElementById(`meal${idx}MuInput`)?.value ?? (idx === 0 ? 8 : idx === 1 ? 12.5 : 18)),
    sigma: parseFloat(document.getElementById(`meal${idx}SigmaInput`)?.value ?? 1.0)
  }));

  settings = {
    deficitCeiling: defVal,
    maintCeiling: maintVal,
    priorConfig: sanitizePriorConfig({ windowStart, windowEnd, meals })
  };
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));

  const gemKey = (document.getElementById("geminiApiKeyInput")?.value || "").trim();
  if (gemKey) localStorage.setItem(GEMINI_KEY_STORAGE, gemKey);
  else localStorage.removeItem(GEMINI_KEY_STORAGE);

  const fbUrl = (document.getElementById("firebaseUrlInput")?.value || "").trim();
  const fbSecret = (document.getElementById("firebaseSecretCodeInput")?.value || "").trim();
  if (fbUrl && fbSecret) {
    localStorage.setItem(FIREBASE_CONFIG_KEY, JSON.stringify({ url: fbUrl, secret: fbSecret }));
  } else {
    localStorage.removeItem(FIREBASE_CONFIG_KEY);
  }

  updateSettingsUI();
  document.getElementById("settingsDrawer")?.classList.remove("open");
  updateUI();
  pushToCloud();
  showToast("Settings saved");
}

async function pushToCloud() {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }

  setSyncStatus("↻ Syncing...");
  const payload = {
    settings,
    todayDate: toISODate(new Date()),
    today: dailyData,
    history: dailyHistory,
    hourlyHistory,
    paceZoneHistory,
    updatedAt: new Date().toISOString()
  };

  try {
    const res = await fetch(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setSyncStatus("☁️ Synced");
  } catch (err) {
    console.error("Cloud push failed:", err);
    setSyncStatus("⚠ Sync error (tap to retry)");
  }
}

async function pullFromCloud() {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }

  setSyncStatus("↻ Checking cloud...");
  try {
    const res = await fetch(endpoint, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cloud = await res.json();
    if (!cloud) {
      await pushToCloud();
      return;
    }

    if (cloud.settings) {
      settings = {
        deficitCeiling: Number(cloud.settings.deficitCeiling) || settings.deficitCeiling,
        maintCeiling: Number(cloud.settings.maintCeiling) || settings.maintCeiling,
        priorConfig: sanitizePriorConfig(cloud.settings.priorConfig || settings.priorConfig)
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    }

    // Merge history by date (cloud wins on matching date)
    if (Array.isArray(cloud.history)) {
      const map = new Map();
      dailyHistory.forEach(item => { if (item && item.date) map.set(item.date, item); });
      cloud.history.forEach(item => { if (item && item.date) map.set(item.date, item); });
      dailyHistory = Array.from(map.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(dailyHistory));
    }

    if (Array.isArray(cloud.hourlyHistory)) {
      const map = new Map();
      hourlyHistory.forEach(item => { if (item && item.date) map.set(item.date, item); });
      cloud.hourlyHistory.forEach(item => { if (item && item.date) map.set(item.date, item); });
      hourlyHistory = Array.from(map.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(HOURLY_HISTORY_KEY, JSON.stringify(hourlyHistory));
    }

    if (Array.isArray(cloud.paceZoneHistory)) {
      const map = new Map();
      paceZoneHistory.forEach(item => { if (item && item.date) map.set(item.date, item); });
      cloud.paceZoneHistory.forEach(item => { if (item && item.date) map.set(item.date, item); });
      paceZoneHistory = Array.from(map.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(PACE_ZONE_HISTORY_KEY, JSON.stringify(paceZoneHistory));
    }

    const todayIso = toISODate(new Date());
    if (cloud.todayDate === todayIso && cloud.today) {
      dailyData = {
        totalCalories: Number(cloud.today.totalCalories) || 0,
        entries: Array.isArray(cloud.today.entries) ? cloud.today.entries : []
      };
      localStorage.setItem(TODAY_STORAGE_KEY, JSON.stringify(dailyData));
      localStorage.setItem(LAST_RESET_KEY, new Date().toDateString());
    }

    updateSettingsUI();
    updateUI();
    setSyncStatus("☁️ Synced");
  } catch (err) {
    console.error("Cloud pull failed:", err);
    setSyncStatus("⚠ Sync error (tap to retry)");
  }
}

async function manualSyncNow() {
  await pullFromCloud();
  showToast("Cloud refreshed");
}
