function getFirebaseEndpoint() {
  if (!firebaseConfig.url || !firebaseConfig.secret) return null;
  const base = firebaseConfig.url.trim().replace(/\/+$/, "");
  const cleanSecret = encodeURIComponent(firebaseConfig.secret.trim());
  return `${base}/users/${cleanSecret}.json`;
}

function setSyncStatus(text, color = "var(--text-muted)") {
  const el = document.getElementById("syncStatusLabel");
  el.textContent = text;
  el.style.color = color;
}

function updateSettingsUI() {
  const hasAI = !!geminiApiKey;
  document.getElementById("settingsPillButton").textContent =
    `Goal ≤ ${settings.deficitCeiling.toLocaleString()} · ${hasAI ? "AI Ready" : "Settings"}`;
  document.getElementById("deficitCeilingInput").value = settings.deficitCeiling;
  document.getElementById("maintCeilingInput").value = settings.maintCeiling;
  document.getElementById("geminiApiKeyInput").value = geminiApiKey;
  document.getElementById("firebaseUrlInput").value = firebaseConfig.url;
  document.getElementById("firebaseSecretCodeInput").value = firebaseConfig.secret;

  const priorCfg = sanitizePriorConfig(settings.priorConfig);
  settings.priorConfig = priorCfg;
  document.getElementById("priorWindowStartInput").value = priorCfg.windowStart;
  document.getElementById("priorWindowEndInput").value = priorCfg.windowEnd;
  priorCfg.meals.forEach((m, i) => {
    const wEl = document.getElementById(`meal${i}WeightInput`);
    const muEl = document.getElementById(`meal${i}MuInput`);
    const sigEl = document.getElementById(`meal${i}SigmaInput`);
    if (wEl) wEl.value = Math.round(m.weight * 100);
    if (muEl) muEl.value = m.mu;
    if (sigEl) sigEl.value = m.sigma;
  });
}

function toggleSettingsDrawer() {
  const drawer = document.getElementById("settingsDrawer");
  drawer.classList.toggle("open");
  if (drawer.classList.contains("open")) {
    updateSettingsUI();
  }
}

function saveSettings() {
  const def = parseInt(document.getElementById("deficitCeilingInput").value, 10);
  const maint = parseInt(document.getElementById("maintCeilingInput").value, 10);
  if (isNaN(def) || isNaN(maint) || def <= 0 || maint < def) {
    showToast("Maintenance must be ≥ Deficit Goal");
    return;
  }

  const ws = parseFloat(document.getElementById("priorWindowStartInput").value);
  const we = parseFloat(document.getElementById("priorWindowEndInput").value);
  if (isNaN(ws) || isNaN(we) || we - ws < 2) {
    showToast("Window end must be at least 2 hrs after start");
    return;
  }

  const rawMeals = [0, 1, 2].map(i => ({
    name: DEFAULT_PRIOR_CONFIG.meals[i].name,
    weight: parseFloat(document.getElementById(`meal${i}WeightInput`).value) / 100,
    mu: parseFloat(document.getElementById(`meal${i}MuInput`).value),
    sigma: parseFloat(document.getElementById(`meal${i}SigmaInput`).value),
  }));

  settings = {
    deficitCeiling: def,
    maintCeiling: maint,
    priorConfig: sanitizePriorConfig({
      windowStart: ws,
      windowEnd: we,
      meals: rawMeals,
    }),
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

  geminiApiKey = document.getElementById("geminiApiKeyInput").value.trim();
  if (geminiApiKey) localStorage.setItem(GEMINI_KEY_STORAGE, geminiApiKey);
  else localStorage.removeItem(GEMINI_KEY_STORAGE);

  firebaseConfig = {
    url: document.getElementById("firebaseUrlInput").value.trim(),
    secret: document.getElementById("firebaseSecretCodeInput").value.trim(),
  };
  localStorage.setItem(FIREBASE_CONFIG_KEY, JSON.stringify(firebaseConfig));

  document.getElementById("settingsDrawer").classList.remove("open");
  updateSettingsUI();
  updateUI(false);

  if (getFirebaseEndpoint()) {
    pushToCloud().then(() => showToast("Settings & model saved & synced ☁️"));
  } else {
    showToast("Settings & model saved locally");
  }
}

function getPayloadForCloud() {
  return {
    settings,
    todayDate: getTodayDateString(),
    totalCalories: currentCalories,
    entries: calorieEntries,
    history: dailyHistory.slice(-MAX_CLOUD_DAYS),
    hourlyHistory: hourlyHistory.slice(-30),
    paceZoneHistory: paceZoneHistory.slice(-MAX_CLOUD_DAYS),
    updatedAt: Date.now(),
  };
}

async function pushToCloud() {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }
  setSyncStatus("🔄 Syncing...", "var(--accent-dark)");
  try {
    const res = await fetch(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(getPayloadForCloud()),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    lastSyncedAt = Date.now();
    const timeStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    setSyncStatus(`☁️ Synced (${timeStr})`, "var(--deficit-dark)");
  } catch (err) {
    console.error("Firebase push error:", err);
    setSyncStatus("⚠️ Sync failed — tap to retry", "var(--surplus-dark)");
  }
}

async function pullFromCloud(silent = false) {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }
  if (!silent) setSyncStatus("🔄 Checking cloud...", "var(--accent-dark)");
  try {
    const res = await fetch(endpoint);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cloud = await res.json();
    if (!cloud) {
      await pushToCloud();
      return;
    }

    const todayStr = getTodayDateString();
    if (cloud.settings && cloud.settings.deficitCeiling) {
      settings = {
        deficitCeiling: cloud.settings.deficitCeiling,
        maintCeiling: cloud.settings.maintCeiling || 2300,
        priorConfig: sanitizePriorConfig(cloud.settings.priorConfig),
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      updateSettingsUI();
    }

    if (Array.isArray(cloud.history)) {
      const mergedMap = new Map();
      dailyHistory.forEach(item => mergedMap.set(item.date, item.total));
      cloud.history.forEach(item => {
        if (item && item.date) mergedMap.set(item.date, item.total);
      });
      dailyHistory = Array.from(mergedMap.entries())
        .map(([date, total]) => ({ date, total }))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(dailyHistory));
    }

    if (Array.isArray(cloud.hourlyHistory)) {
      const hMap = new Map();
      hourlyHistory.forEach(item => { if (item && item.date) hMap.set(item.date, item.bins); });
      cloud.hourlyHistory.forEach(item => {
        if (item && item.date && Array.isArray(item.bins) && item.bins.length === 24) {
          hMap.set(item.date, item.bins);
        }
      });
      hourlyHistory = Array.from(hMap.entries())
        .map(([date, bins]) => ({ date, bins }))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-30);
      localStorage.setItem(HOURLY_HISTORY_KEY, JSON.stringify(hourlyHistory));
    }

    if (Array.isArray(cloud.paceZoneHistory)) {
      const zMap = new Map();
      paceZoneHistory.forEach(item => { if (item && item.date) zMap.set(item.date, item); });
      cloud.paceZoneHistory.forEach(item => {
        if (item && item.date && typeof item.blue === "number") {
          zMap.set(item.date, item);
        }
      });
      paceZoneHistory = Array.from(zMap.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-MAX_CLOUD_DAYS);
      localStorage.setItem(PACE_ZONE_HISTORY_KEY, JSON.stringify(paceZoneHistory));
    }

    if (cloud.todayDate === todayStr) {
      currentCalories = cloud.totalCalories || 0;
      calorieEntries = Array.isArray(cloud.entries) ? cloud.entries : [];
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        totalCalories: currentCalories,
        entries: calorieEntries,
      }));
      localStorage.setItem(LAST_RESET_DATE_KEY, todayStr);
    } else if (cloud.todayDate && cloud.todayDate !== todayStr && cloud.totalCalories > 0) {
      const cloudIso = toISODate(new Date(cloud.todayDate));
      if (!dailyHistory.some(d => d.date === cloudIso)) {
        dailyHistory.push({ date: cloudIso, total: cloud.totalCalories });
        dailyHistory.sort((a, b) => a.date.localeCompare(b.date));
        dailyHistory = dailyHistory.slice(-MAX_CLOUD_DAYS);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(dailyHistory));
      }
      if (Array.isArray(cloud.entries) && !hourlyHistory.some(d => d.date === cloudIso)) {
        const bins = new Array(24).fill(0);
        cloud.entries.forEach(e => {
          const hr = new Date(e.timestamp).getHours();
          if (hr >= 0 && hr < 24) bins[hr] += (e.calories || 0);
        });
        hourlyHistory.push({ date: cloudIso, bins });
        hourlyHistory.sort((a, b) => a.date.localeCompare(b.date));
        hourlyHistory = hourlyHistory.slice(-30);
        localStorage.setItem(HOURLY_HISTORY_KEY, JSON.stringify(hourlyHistory));
      }
      if (Array.isArray(cloud.entries) && !paceZoneHistory.some(d => d.date === cloudIso)) {
        const snap = computeDayPaceZones(cloud.entries, settings, hourlyHistory);
        if (snap) {
          paceZoneHistory.push({ date: cloudIso, ...snap });
          paceZoneHistory.sort((a, b) => a.date.localeCompare(b.date));
          paceZoneHistory = paceZoneHistory.slice(-MAX_CLOUD_DAYS);
          localStorage.setItem(PACE_ZONE_HISTORY_KEY, JSON.stringify(paceZoneHistory));
        }
      }
    }

    lastSyncedAt = cloud.updatedAt || Date.now();
    const timeStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    setSyncStatus(`☁️ Synced (${timeStr})`, "var(--deficit-dark)");
    updateUI(false);
    if (!silent) showToast("Synced with cloud");
  } catch (err) {
    console.error("Firebase pull error:", err);
    setSyncStatus("⚠️ Sync offline — tap to retry", "var(--maint-dark)");
  }
}

function manualSyncNow() {
  if (!getFirebaseEndpoint()) {
    toggleSettingsDrawer();
    showToast("Add your Firebase URL & passcode to sync");
    return;
  }
  pullFromCloud(false);
}
