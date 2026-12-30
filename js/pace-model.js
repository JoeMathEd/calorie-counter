const DEFAULT_PRIOR_CONFIG = {
  windowStart: 7,   // 7:00 AM (0 rate before this)
  windowEnd: 20,    // 8:00 PM (0 rate after this; ~2-3 hrs before sleep)
  meals: [
    { name: "Breakfast", weight: 0.30, mu: 8.0,  sigma: 1.0 },
    { name: "Lunch",     weight: 0.40, mu: 12.5, sigma: 1.0 },
    { name: "Dinner",    weight: 0.30, mu: 18.0, sigma: 1.0 },
  ],
};

function sanitizePriorConfig(raw) {
  const base = DEFAULT_PRIOR_CONFIG;
  const src = raw && typeof raw === "object" ? raw : {};

  let windowStart = Number(src.windowStart);
  if (!Number.isFinite(windowStart)) windowStart = base.windowStart;
  windowStart = Math.max(0, Math.min(12, windowStart));

  let windowEnd = Number(src.windowEnd);
  if (!Number.isFinite(windowEnd)) windowEnd = base.windowEnd;
  windowEnd = Math.max(windowStart + 2, Math.min(24, windowEnd));

  const rawMeals = Array.isArray(src.meals) && src.meals.length === 3 ? src.meals : base.meals;
  const meals = base.meals.map((def, i) => {
    const m = rawMeals[i] && typeof rawMeals[i] === "object" ? rawMeals[i] : {};
    let weight = Number(m.weight);
    if (!Number.isFinite(weight) || weight < 0) weight = def.weight;
    let mu = Number(m.mu);
    if (!Number.isFinite(mu)) mu = def.mu;
    mu = Math.max(0, Math.min(24, mu));
    let sigma = Number(m.sigma);
    if (!Number.isFinite(sigma) || sigma <= 0) sigma = def.sigma;
    sigma = Math.max(0.25, Math.min(4, sigma));
    return { name: def.name, weight, mu, sigma };
  });

  const wSum = meals.reduce((acc, m) => acc + m.weight, 0);
  if (wSum > 0) {
    meals.forEach(m => { m.weight = m.weight / wSum; });
  } else {
    base.meals.forEach((def, i) => { meals[i].weight = def.weight; });
  }

  return { windowStart, windowEnd, meals };
}

function getActivePriorConfig() {
  const cfg = (typeof settings !== "undefined" && settings && settings.priorConfig)
    ? settings.priorConfig
    : DEFAULT_PRIOR_CONFIG;
  return sanitizePriorConfig(cfg);
}

function rawGaussianMixture(t, cfg) {
  if (t < cfg.windowStart || t > cfg.windowEnd) return 0;
  let val = 0;
  for (const m of cfg.meals) {
    const z = (t - m.mu) / m.sigma;
    val += (m.weight / (m.sigma * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * z * z);
  }
  return val;
}

// Compute fine-resolution normalized density on [0, 24] so cumulative area == 1.0
function getTruncatedPriorBins(cfg, stepsPerHour = 1) {
  const c = cfg || getActivePriorConfig();
  const n = Math.round(24 * stepsPerHour);
  const dt = 1 / stepsPerHour;
  const bins = new Array(n).fill(0);
  let total = 0;

  for (let i = 0; i < n; i++) {
    const tMid = (i + 0.5) * dt;
    const density = rawGaussianMixture(tMid, c) * dt;
    bins[i] = density;
    total += density;
  }

  if (total > 0) {
    for (let i = 0; i < n; i++) bins[i] /= total;
  } else {
    // Fallback if window somehow misses all probability mass
    for (let i = 0; i < n; i++) bins[i] = 1 / n;
  }
  return bins;
}

function getExpectedFraction(hourFloat, cfg) {
  const c = cfg || getActivePriorConfig();
  const stepsPerHour = 4; // 15-minute resolution for smooth intraday pacing
  const bins = getTruncatedPriorBins(c, stepsPerHour);
  const h = Math.max(0, Math.min(24, hourFloat));
  const scaled = h * stepsPerHour;
  const whole = Math.floor(scaled);
  const frac = scaled - whole;

  let sum = 0;
  for (let i = 0; i < whole && i < bins.length; i++) sum += bins[i];
  if (whole < bins.length) sum += frac * bins[whole];
  return Math.min(1, sum);
}

// --- 30-day rolling empirical blending ---
function getPriorHourlyBins(cfg) {
  const c = cfg || getActivePriorConfig();
  return getTruncatedPriorBins(c, 1);
}

function smoothCircular3(arr) {
  const n = arr.length;
  const out = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    out[i] = 0.25 * arr[(i - 1 + n) % n] + 0.5 * arr[i] + 0.25 * arr[(i + 1) % n];
  }
  return out;
}

function getBlendedModel(history = hourlyHistory, cfg = null) {
  const priorCfg = cfg || getActivePriorConfig();
  const priorBins = getPriorHourlyBins(priorCfg);
  const validDays = (Array.isArray(history) ? history : []).filter(d => {
    if (!d || !Array.isArray(d.bins) || d.bins.length !== 24) return false;
    return d.bins.reduce((a, b) => a + (Number(b) || 0), 0) > 0;
  }).slice(-30);

  const nDays = validDays.length;
  if (nDays === 0) {
    return {
      bins: priorBins,
      priorBins,
      empiricalBins: null,
      alpha: 0,
      nDays: 0,
      priorConfig: priorCfg,
    };
  }

  const avgNorm = new Array(24).fill(0);
  validDays.forEach(d => {
    const total = d.bins.reduce((a, b) => a + (Number(b) || 0), 0);
    for (let h = 0; h < 24; h++) {
      avgNorm[h] += ((Number(d.bins[h]) || 0) / total) / nDays;
    }
  });

  const smoothedEmp = smoothCircular3(avgNorm);
  const empSum = smoothedEmp.reduce((a, b) => a + b, 0) || 1;
  const empBins = smoothedEmp.map(v => v / empSum);

  // Shrinkage weight capped at 60% empirical / 40% prior
  const alpha = Math.min(0.60, nDays / (nDays + 10));
  const blended = priorBins.map((p, h) => (1 - alpha) * p + alpha * empBins[h]);
  const bSum = blended.reduce((a, b) => a + b, 0) || 1;

  return {
    bins: blended.map(v => v / bSum),
    priorBins,
    empiricalBins: empBins,
    alpha,
    nDays,
    priorConfig: priorCfg,
  };
}

function getBlendedExpectedFraction(hourFloat, history = hourlyHistory) {
  const { bins } = getBlendedModel(history);
  const h = Math.max(0, Math.min(24, hourFloat));
  const whole = Math.floor(h);
  const frac = h - whole;
  let sum = 0;
  for (let i = 0; i < whole && i < 24; i++) sum += bins[i];
  if (whole < 24) sum += frac * bins[whole];
  return Math.min(1, sum);
}

function renderIntakeModelChart() {
  const svg = document.getElementById("intakeModelSvg");
  const summaryEl = document.getElementById("modelBlendSummary");
  if (!svg || !summaryEl) return;

  const model = getBlendedModel(hourlyHistory);
  const empPct = Math.round(model.alpha * 100);
  summaryEl.textContent = model.nDays === 0
    ? "3-Gaussian prior (0/30 days)"
    : `${empPct}% empirical · ${100 - empPct}% 3-Gaussian (${model.nDays}/30d)`;

  const W = 360, H = 120;
  const padL = 10, padR = 10, padT = 10, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // Sample the smooth continuous prior every 15 minutes (96 pts) for crisp bell curves
  const fineSteps = 4;
  const finePrior = getTruncatedPriorBins(model.priorConfig, fineSteps).map(v => v * fineSteps); // per-hour density
  const maxVal = Math.max(...model.bins, ...finePrior, 0.08) * 1.12;

  const xAt = (h) => padL + (h / 24) * plotW;
  const yAt = (v) => padT + plotH - (v / maxVal) * plotH;

  const buildPath = (arr) => arr.map((v, i) => `${xAt(i + 0.5).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
  const priorPts = [];
  for (let i = 0; i < finePrior.length; i++) {
    const h = (i + 0.5) / fineSteps;
    priorPts.push(`${xAt(h).toFixed(1)},${yAt(finePrior[i]).toFixed(1)}`);
  }
  // Sharp cutoff endpoints at windowStart and windowEnd
  const ws = model.priorConfig.windowStart;
  const we = model.priorConfig.windowEnd;
  const priorPolyline = [
    `${xAt(0).toFixed(1)},${yAt(0).toFixed(1)}`,
    `${xAt(ws).toFixed(1)},${yAt(0).toFixed(1)}`,
    ...priorPts.filter((_, i) => {
      const h = (i + 0.5) / fineSteps;
      return h > ws && h < we;
    }),
    `${xAt(we).toFixed(1)},${yAt(0).toFixed(1)}`,
    `${xAt(24).toFixed(1)},${yAt(0).toFixed(1)}`,
  ].join(" ");

  const blendedPts = buildPath(model.bins);

  // Shaded area under blended curve
  const areaD = `M ${xAt(0.5).toFixed(1)},${yAt(0).toFixed(1)} ` +
    model.bins.map((v, i) => `L ${xAt(i + 0.5).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ") +
    ` L ${xAt(23.5).toFixed(1)},${yAt(0).toFixed(1)} Z`;

  const now = new Date();
  const nowH = now.getHours() + now.getMinutes() / 60;
  const nowX = xAt(nowH).toFixed(1);

  const ticks = [0, 6, 12, 18, 24].map(h => {
    const label = h === 0 || h === 24 ? "12a" : h === 6 ? "6a" : h === 12 ? "12p" : "6p";
    const anchor = h === 0 ? "start" : h === 24 ? "end" : "middle";
    return `<text x="${xAt(h).toFixed(1)}" y="${H - 5}" text-anchor="${anchor}" font-size="9" fill="#64748B" font-family="Inter, sans-serif">${label}</text>`;
  }).join("");

  svg.innerHTML = `
    <line x1="${padL}" y1="${yAt(0).toFixed(1)}" x2="${W - padR}" y2="${yAt(0).toFixed(1)}" stroke="#CBD5E1" stroke-width="1"/>
    <path d="${areaD}" fill="rgba(14, 165, 233, 0.14)"/>
    <polyline points="${priorPolyline}" fill="none" stroke="#94A3B8" stroke-width="1.75" stroke-dasharray="4,3"/>
    <polyline points="${blendedPts}" fill="none" stroke="#0EA5E9" stroke-width="2.25" stroke-linejoin="round"/>
    <line x1="${nowX}" y1="${padT}" x2="${nowX}" y2="${yAt(0).toFixed(1)}" stroke="#0F172A" stroke-width="1.5" stroke-dasharray="2,2"/>
    ${ticks}
  `;
}
