# Pocket Calorie Log

A lightweight, mobile-first web application for weight-loss calorie deficit tracking, built with vanilla HTML/CSS/JavaScript. It features one-tap quick logging, **dynamic Bayesian intraday pacing** (truncated 3-Gaussian circadian prior blended with your rolling 30-day habits), optional AI-assisted meal and photo calorie estimation via Google Gemini, real-time cross-device cloud sync via Firebase Realtime Database, and a color-coded multi-day deficit history.

---

## Features

* **Deficit-First Tracking & Remaining Calories:** Tracks daily intake against both a customizable **Deficit Goal** (default `≤ 1,500 kcal`) and **Maintenance Ceiling** (default `≤ 2,300 kcal`). The status badge directly under the hero counter always shows remaining calories (`X left today` / `X over goal`).
* **Dynamic Intraday Pacing (Truncated 3-Gaussian Prior + Empirical Blend):** Rather than assuming a flat 24-hour eating rate, the app models expected intraday intake as a **convex combination** of a circadian prior and your actual routine:
  * **Truncated 3-Gaussian Prior (default window 7:00 AM – 8:00 PM):** Models three discrete meal pulses with strict zero-rate hours overnight, automatically renormalized inside the active window:
    * **Breakfast:** 30% centered at `8:00 AM` ($\sigma = 1.0\text{ hr}$)
    * **Lunch:** 40% centered at `12:30 PM` ($\sigma = 1.0\text{ hr}$)
    * **Dinner:** 30% centered at `6:00 PM` ($\sigma = 1.0\text{ hr}$)
  * **30-Day Rolling Empirical Blend:** Tracks your normalized hourly intake distribution over the past 30 logged days (circularly smoothed across midnight) and gradually shifts weight toward your habits using $\alpha = \min\!\left(0.60,\; \frac{n}{n+10}\right)$ — capped at **60% empirical / 40% prior** so the circadian baseline stays anchored.
  * **Collapsible Settings & Visualization:** Expand **View intake model** beneath the pace bar to inspect the smooth prior curve, blended curve, and current-time marker. Customize the eating window and meal weights/peaks/spreads inside **Settings > Intake Prior Model (3-Gaussian)** (collapsed by default and synced via Firebase).
* **Real-Time 4-Zone Color Coding (Hero Counter & Today's Pace Bar):** Both the main calorie total and the **Today's Pace** bar directly beneath it update dynamically based on your intake relative to the blended curve at the current time $t$:
  * **Blue (Under Deficit Pace):** Below $-10\%$ of expected deficit pace
  * **Green (On Deficit Pace):** Within $\pm 10\%$ of expected deficit pace
  * **Amber (Deficit → Maintenance Zone):** Above $+10\%$ of deficit pace, but at or below expected maintenance pace
  * **Red (Over Maintenance Pace):** Exceeding expected maintenance pace
* **Rolling 7-Day Net Balance:** Displays cumulative calories under or over your daily deficit target across the last 7 completed logged days.
* **Color-Coded History & Long-Term Storage:** Renders a scrollable bar chart capped at **365 days (1 year)** alongside today's live progress bar, while retaining up to **3,650 daily records (10 years)** in Firebase.
* **Fast Mobile Logging:** Includes one-tap quick-add presets (`+50` to `+600`), fine-tuning steppers (`-50`, `-10`, `+10`, `+50`), optional meal notes, individual entry deletion, and **Undo Last**.
* **AI Meal & Photo Estimator:** Uses Google's Gemini API (`gemini-3.5-flash-lite` with automatic fallback to `gemini-4-hydrogen`) to estimate calories from a text description or meal photo.
* **Cloud Sync + Offline Resilience:** Saves locally to browser `localStorage` first and syncs automatically to Firebase Realtime Database so you can log seamlessly across both Android and PC. Even offline, returning to the app refreshes the dynamic pace visuals for the current time.
* **Optional Inactivity Reminders:** Includes a scheduled GitHub Action (`.github/workflows/reminder.yml`) that checks hourly (12 PM – 9 PM Boise time) for 5+ hours of inactivity and sends a sticky `ntfy.sh` push notification at most once per calendar day.

---

## Project Structure

```text
├── index.html          # Main app shell & cache-busted asset links (?v=3)
├── css/
│   └── styles.css      # Mobile-first styling & dynamic zone tokens
├── js/
│   ├── pace-model.js   # Truncated 3-Gaussian prior, empirical blend & SVG chart
│   ├── sync.js         # Firebase Realtime DB sync & Settings drawer logic
│   ├── ai.js           # Gemini meal/photo calorie estimation
│   └── app.js          # Core state, logging, history & hourly charts
├── manifest.json       # PWA manifest
├── icon-192.png        # App icon
└── .github/workflows/
    └── reminder.yml    # Optional hourly ntfy inactivity reminder
```

---

## Hosting & Installation

1. **GitHub Pages Hosting:**
   * Keep `index.html`, `css/`, and `js/` in the root of your GitHub repository (e.g., `https://joemathed.github.io/calorie-counter/`).
   * Bump the query string version tag (e.g., `?v=3` → `?v=4`) in `index.html` after editing CSS/JS files so mobile browsers fetch updates immediately instead of serving cached files.
   * Never hardcode your Gemini API key, Firebase URL, or sync passcode into the codebase—all credentials are entered via the in-app **Settings** drawer and stored strictly in your browser's `localStorage`.
2. **Android Home Screen Shortcut:**
   * Open the live URL in **Chrome** on your Android phone.
   * Tap the **three-dot menu (⋮) > Install and Add Shortcut** (or **Add to Home screen**) to install it as a standalone app shortcut.

---

## Preview

<p align="center">
  <img src="pocket-calorie-log.gif" alt="Pocket Calorie Log preview" width="320">
</p>

Live app: [joemathed.github.io/calorie-counter](https://joemathed.github.io/calorie-counter/)

---

## Setting Up Gemini AI Meal Estimation

1. **Generate an API Key:**
   * Go to [Google AI Studio API Keys](https://aistudio.google.com/apikey) and sign in with your Google account.
   * Click **Create API key** (keys use the `AQ.` format).
   * *(Optional)* Link a billing account with prepay credits in AI Studio / Google Cloud Console to unlock Tier 1 reliability and avoid free-tier congestion.
2. **Connect in the App:**
   * Open the app and tap **Goal ≤ ... · Settings** in the top-right corner.
   * Paste your key into the **Gemini API Key** field and tap **Save & Sync Settings**.
   * The top-right pill will update to show **`· AI Ready`**.
3. **Monitor API Costs & Usage:**
   * View token/request counts in [Google AI Studio Dashboard > Usage](https://aistudio.google.com).
   * View exact dollar deductions and prepay credit balances in **Google AI Studio > Dashboard > Billing** or [Google Cloud Billing Reports](https://console.cloud.google.com/billing) (filter by **Gemini API / Generative Language API**).

---

## Setting Up Firebase Cloud Sync

Using Firebase's free **Spark Plan** keeps your calorie history, goals, and 3-Gaussian intake prior settings backed up in the cloud and synchronized in real time between your phone and PC.

1. **Create a Firebase Project & Database:**
   * Go to the [Firebase Console](https://console.firebase.google.com) and create a project (e.g., `pocket-calorie-log`).
   * In the left sidebar, navigate to **Build > Realtime Database** and click **Create Database**.
   * Choose **Start in locked mode** and click **Enable**.
   * Copy your **Database URL** from the top of the **Data** tab (formatted like `https://your-project-default-rtdb.firebaseio.com`).
2. **Configure Your Private Sync Rule:**
   * Open the **Rules** tab in Realtime Database and replace the default rules with the snippet below, substituting your own private passphrase for `YOUR_SECRET_SYNC_CODE`:

   ```json
   {
     "rules": {
       "users": {
         "YOUR_SECRET_SYNC_CODE": {
           ".read": true,
           ".write": true
         }
       }
     }
   }
   ```
   * Click **Publish**.
3. **Connect Your Devices:**
   * **Phone First (Initial Upload):** Open the app on your phone, tap **Settings**, enter your **Firebase Realtime DB URL** and **Private Sync Passcode**, and tap **Save & Sync Settings**. If the cloud database is empty, your existing phone logs will automatically upload.
   * **Additional Devices (PC / New Phone):** Open the same GitHub Pages URL on your PC, open **Settings**, enter the exact same **Firebase Realtime DB URL**, **Private Sync Passcode**, and **Gemini API Key**, and tap **Save & Sync Settings**. Your cloud logs and prior settings will download automatically.

---

## Disaster Recovery & Data Portability

* **If Browser Site Data Is Cleared or You Switch Devices:**
  * Your calorie logs, goals, and prior configuration remain safe in Firebase. Simply reopen your GitHub Pages URL, open **Settings**, and re-enter your three credentials:
    1. **Gemini API Key:** Retrieve from [Google AI Studio API Keys](https://aistudio.google.com/apikey).
    2. **Firebase Realtime DB URL:** Retrieve from **Firebase Console > Realtime Database > Data**.
    3. **Private Sync Passcode:** Retrieve from **Firebase Console > Realtime Database > Rules** (the key under `"users"`).
  * *Tip:* Store your **Private Sync Passcode** in Google Password Manager and paste your **Gemini API Key** and **Firebase URL** into that entry's encrypted **Note** field for one-minute recovery.
* **Exporting Your Data:**
  * In the Firebase Console under **Realtime Database > Data**, click the **three-dot menu (⋮) > Export JSON** to download a complete backup of your logs and settings at any time.