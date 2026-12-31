# Pocket Calorie Log

A lightweight, mobile-first daily calorie counter designed for fast tapping, real-time pacing feedback, and seamless cross-device sync via Firebase Realtime Database.

## Features

- **Quick Add & Custom Logging:** One-tap presets (`+50` to `+600 kcal`), fine-grained steppers, and a Gemini AI meal estimator supporting both text descriptions and meal photos.
- **Cloud Sync (Optional):** Real-time cross-device sync using Firebase Realtime Database (URL + private passcode stored inside the collapsible **API Keys & Cloud Sync** settings panel).
- **Daily History & Pace Zone Breakdown:** Color-coded recent logged days (Deficit / Maintenance / Surplus) plus a scrollable 100% stacked horizontal bar chart showing time spent in each pace zone across the active eating window.

## Intake Pace Model (3-Gaussian + Compound-Meal Variance)

Rather than assuming calories are consumed linearly or continuously, Pocket Calorie Log models intake across a configurable active eating window (default **7:00 AM–8:00 PM**):

1. **Truncated 3-Gaussian Prior:** Breakfast (30% at 8:00 AM, $\sigma = 1.0$), Lunch (40% at 12:30 PM, $\sigma = 1.0$), and Dinner (30% at 6:00 PM, $\sigma = 1.0$), normalized inside the active window.
2. **Empirical Blending:** Blends the analytical prior with your rolling 30-day empirical distribution from `hourlyHistory` using shrinkage weight $\alpha = \min\!\big(0.60, \frac{n}{n + 10}\big)$.
3. **Compound-Meal Variance Band (Discrete Logging):** Because meals are typically logged in discrete jumps rather than a smooth stream, the "On Pace" green tolerance band replaces a fixed $\pm 10\%$ window with a time-varying standard deviation $\sigma(t)$ combining:
   - **Timing / discreteness variance** from the prior meal CDFs: $\sum_k p_k(t)\bigl(1 - p_k(t)\bigr)\,w_k^2$, which automatically widens near peak meal times and narrows once a meal has likely been logged.
   - **Empirical cumulative variance** observed across past days at hour $t$.
   - A small baseline floor (5% of the deficit goal) so the band stays usable at the end of the day.
4. **Daily Pace Zone Breakdown** percentages (Behind / On Pace / Maint / Over) are integrated every 15 minutes inside the active window and rounded with the largest-remainder method so every row sums to 100.

## Files

- `index.html` — App shell, collapsible Settings drawers, hero counter, and chart containers.
- `css/styles.css` — Emerald theme variables (`--brand`, `--brand-light`), cards, and stacked bar styling.
- `js/pace-model.js` — Truncated 3-Gaussian prior, empirical blending, compound-meal variance band, and Hamilton rounding.
- `js/sync.js` — Firebase Realtime Database push/pull merge logic.
- `js/ai.js` — Photo compression and Gemini API meal calorie estimator.
- `js/app.js` — Local state, logging actions, and UI rendering.
