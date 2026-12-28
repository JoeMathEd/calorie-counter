// --- Firebase REST Sync & Local Persistence ---

function setSyncStatus(text) {
  document.getElementById("syncStatusLabel").textContent = text;
}

function getFirebaseEndpoint() {
  const cleanUrl = (firebaseConfig.url || "").trim().replace(/\/+$/, "");
  const cleanCode = encodeURIComponent((firebaseConfig.code || "").trim());
  if (!cleanUrl || !cleanCode) return null;
  return `${cleanUrl}/users/${cleanCode}.json`;
}

async function pushToCloud() {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }

  setSyncStatus("🔄 Syncing to cloud...");
  try {
    const payload = {
      lastResetDate: new Date().toDateString(),
      totalCalories: currentCalories,
      entries: calorieEntries,
      dailyTotals: dailyTotals,
      hourlyHistory: hourlyHistory,
      settings: settings,
      updatedAt: new Date().toISOString()
    };

    const res = await fetch(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const timeStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    setSyncStatus(`☁️ Synced (${timeStr})`);
  } catch (err) {
    console.error("Firebase push error:", err);
    setSyncStatus("⚠️ Sync failed (saved locally)");
  }
}

async function pullFromCloud(isInitialMigrationCheck = false) {
  const endpoint = getFirebaseEndpoint();
  if (!endpoint) {
    setSyncStatus("📴 Local storage only");
    return;
  }

  setSyncStatus("🔄 Checking cloud...");
  try {
    const res = await fetch(endpoint);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cloudData = await res.json();

    if (!cloudData) {
      if (isInitialMigrationCheck && (currentCalories > 0 || dailyTotals.length > 0)) {
        await pushToCloud();
        showToast("Uploaded your existing phone history to Firebase");
      } else {
        await pushToCloud();
      }
      return;
    }

    if (cloudData.settings && cloudData.settings.deficitCeiling > 0) {
      settings = cloudData.settings;
      localStorage.setItem(deficitSettingsKey, JSON.stringify(settings));
      document.getElementById("deficitCeilingInput").value = settings.deficitCeiling;
      document.getElementById("maintCeilingInput").value = settings.maintCeiling;
    }

    const today = new Date().toDateString();
    let cloudDailyTotals = Array.isArray(cloudData.dailyTotals) ? cloudData.dailyTotals : [];
    let cloudHourlyHistory = Array.isArray(cloudData.hourlyHistory) ? cloudData.hourlyHistory : [];

    if (cloudData.lastResetDate && cloudData.lastResetDate !== today) {
      const prevFormatted = getLocalDateISO(new Date(cloudData.lastResetDate));
      if (!cloudDailyTotals.some(d => d.date === prevFormatted) && cloudData.totalCalories !== undefined) {
        cloudDailyTotals.unshift({ date: prevFormatted, total: cloudData.totalCalories });
        if (cloudDailyTotals.length > maxDailyEntries) {
          cloudDailyTotals = cloudDailyTotals.slice(0, maxDailyEntries);
        }
      }
      if (Array.isArray(cloudData.entries) && cloudData.entries.length > 0 &&
          !cloudHourlyHistory.some(h => h.date === prevFormatted)) {
        cloudHourlyHistory.unshift({
          date: prevFormatted,
          bins: buildHourlyBins(cloudData.entries, cloudData.lastResetDate)
        });
        if (cloudHourlyHistory.length > maxHourlyHistoryDays) {
          cloudHourlyHistory = cloudHourlyHistory.slice(0, maxHourlyHistoryDays);
        }
      }
      currentCalories = 0;
      calorieEntries = [];
      dailyTotals = cloudDailyTotals;
      hourlyHistory = cloudHourlyHistory;
      saveLocalOnly();
      await pushToCloud();
    } else {
      currentCalories = cloudData.totalCalories || 0;
      calorieEntries = Array.isArray(cloudData.entries) ? cloudData.entries : [];
      dailyTotals = cloudDailyTotals;
      hourlyHistory = cloudHourlyHistory;
      saveLocalOnly();
      const timeStr = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      setSyncStatus(`☁️ Synced (${timeStr})`);
    }

    renderAll();
  } catch (err) {
    console.error("Firebase pull error:", err);
    setSyncStatus("⚠️ Offline (using local data)");
  }
}

async function manualSyncNow() {
  if (!getFirebaseEndpoint()) {
    toggleSettingsDrawer();
    showToast("Enter your Firebase URL & passcode to enable cloud sync");
    return;
  }
  await pullFromCloud(false);
  showToast("Cloud sync refreshed");
}

function saveLocalOnly() {
  localStorage.setItem(localStorageKey, JSON.stringify({
    totalCalories: currentCalories,
    entries: calorieEntries
  }));
  localStorage.setItem(lastResetDateKey, new Date().toDateString());
  localStorage.setItem(dailyTotalsKey, JSON.stringify(dailyTotals));
  localStorage.setItem(hourlyHistoryKey, JSON.stringify(hourlyHistory));
}

function saveData() {
  saveLocalOnly();
  pushToCloud();
}
