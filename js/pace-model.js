// --- Truncated 3-Gaussian + Empirical Intake Model (Compound-Meal Variance) ---

const DEFAULT_PRIOR_CONFIG = {
  windowStart: 7,
  windowEnd: 20,
  meals: [
    { name: "Breakfast", weight: 0.30, mu: 8.0,  sigma: 1.0 },
    { name: "Lunch",     weight: 0.40, mu: 12.5, sigma: 1.0 },
    { name: "Dinner",    weight: 0.30, mu: 18.0, sigma: 1.0 }
  ]
};

// Standard normal PDF & CDF (Abramowitz & Stegun approximation)
function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function normalCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp(-0.5 * x * x);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

function sanitizePriorConfig(raw) {
  const base = raw && typeof raw === "object" ? raw : DEFAULT_PRIOR_CONFIG;
  const windowStart = Math.max(0, Math.min(12, Number(base.windowStart ?? 7)));
  const windowEnd = Math.max(windowStart + 1, Math.min(24, Number(base.windowEnd ?? 20)));
  const meals = (Array.isArray(base.meals) && base.meals.length === 3 ? base.meals : DEFAULT_PRIOR_CONFIG.meals)
    .map((m, idx) => ({
      name: m.name || DEFAULT_PRIOR_CONFIG.meals[idx].name,
      weight: Math.max(0, Number(m.weight ?? DEFAULT_PRIOR_CONFIG.meals[idx].weight)),
      mu: Math.max(0, Math.min(24, Number(m.mu ?? DEFAULT_PRIOR_CONFIG.meals[idx].mu))),
      sigma: Math.max(0.25, Math.min(4, Number(m.sigma ?? DEFAULT_PRIOR_CONFIG.meals[idx].sigma)))
    }));
  return { windowStart, windowEnd, meals };
}

function normalizePriorConfig(raw) {
  return sanitizePriorConfig(raw);
}

/**
 * Computes truncated Gaussian CDF F_k(t) and PDF f_k(t) for each meal inside [a, b],
 * plus normalized active-window weights w_k summing to 1.
 */
function evaluatePriorComponents(t, priorConfig) {
  const cfg = sanitizePriorConfig(priorConfig);
  const a = cfg.windowStart;
  const b = cfg.windowEnd;

  const rawMass = cfg.meals.map(m => {
    const zA = (a - m.mu) / m.sigma;
    const zB = (b - m.mu) / m.sigma;
    const mass = Math.max(1e-9, normalCdf(zB) - normalCdf(zA));
    return m.weight * mass;
  });

  const totalMass = rawMass.reduce((s, v) => s + v, 0) || 1;
  const components = cfg.meals.map((m, idx) => {
    const zA = (a - m.mu) / m.sigma;
    const zB = (b - m.mu) / m.sigma;
    const mass = Math.max(1e-9, normalCdf(zB) - normalCdf(zA));
    const wNorm = rawMass[idx] / totalMass;

    let cdf = 0;
    let pdf = 0;
    if (t >= b) {
      cdf = 1;
    } else if (t > a) {
      const zT = (t - m.mu) / m.sigma;
      cdf = Math.max(0, Math.min(1, (normalCdf(zT) - normalCdf(zA)) / mass));
      pdf = (normalPdf(zT) / m.sigma) / mass;
    }

    return { name: m.name, weight: wNorm, cdf, pdf };
  });

  const priorCdf = components.reduce((s, c) => s + c.weight * c.cdf, 0);
  const priorPdf = components.reduce((s, c) => s + c.weight * c.pdf, 0);

  // Compound-meal timing/discreteness variance fraction (for unit goal G = 1):
  // sum_k p_k(t) * (1 - p_k(t)) * w_k^2
  const priorVarFrac = components.reduce((s, c) => {
    return s + c.cdf * (1 - c.cdf) * c.weight * c.weight;
  }, 0);

  return { priorCdf, priorPdf, priorVarFrac, components, config: cfg };
}

/**
 * Computes empirical cumulative mean fraction E_emp(t) and variance fraction Var_emp(t)
 * from the rolling 30-day `hourlyHistory` (24-element hourly calorie bins).
 */
function evaluateEmpiricalAt(t, priorConfig, hourlyHistory) {
  const cfg = sanitizePriorConfig(priorConfig);
  const history = Array.isArray(hourlyHistory) ? hourlyHistory : [];
  const validDays = history
    .filter(d => d && Array.isArray(d.bins) && d.bins.length === 24)
    .slice(-30);

  const n = validDays.length;
  if (n === 0) {
    return { n: 0, alpha: 0, empCdf: 0, empVarFrac: 0 };
  }

  const fracs = validDays.map(day => {
    const dayTotal = day.bins.reduce((s, v) => s + Math.max(0, Number(v) || 0), 0);
    if (dayTotal <= 0) return 0;

    if (t <= cfg.windowStart) return 0;
    if (t >= cfg.windowEnd) return 1;

    const hrFloor = Math.floor(t);
    const partial = t - hrFloor;
    let cum = 0;
    for (let h = 0; h < 24; h++) {
      const val = Math.max(0, Number(day.bins[h]) || 0);
      if (h < hrFloor) cum += val;
      else if (h === hrFloor) cum += val * partial;
    }
    return Math.max(0, Math.min(1, cum / dayTotal));
  });

  const empCdf = fracs.reduce((s, v) => s + v, 0) / n;
  const empVarFrac = n > 1
    ? fracs.reduce((s, v) => s + (v - empCdf) ** 2, 0) / (n - 1)
    : 0;

  const alpha = Math.min(0.60, n / (n + 10));
  return { n, alpha, empCdf, empVarFrac };
}

/**
 * Main pace expectation + compound-meal variance evaluator at fractional hour `t`.
 */
function getPaceExpectation(t, settingsObj, historyArr) {
  const deficitGoal = Number(settingsObj?.deficitCeiling ?? 1500);
  const maintGoal = Number(settingsObj?.maintCeiling ?? 2300);
  const prior = evaluatePriorComponents(t, settingsObj?.priorConfig);
  const emp = evaluateEmpiricalAt(t, prior.config, historyArr);

  const blendCdf = (1 - emp.alpha) * prior.priorCdf + emp.alpha * emp.empCdf;
  const expectedDeficit = blendCdf * deficitGoal;
  const expectedMaint = blendCdf * maintGoal;

  // Blend prior compound-meal variance with empirical cumulative variance
  // Small 5% floor keeps the band usable at the end of the day
  const blendVarFrac = (1 - emp.alpha) * prior.priorVarFrac + emp.alpha * emp.empVarFrac;
  const sigmaDeficit = Math.max(
    deficitGoal * 0.05,
    deficitGoal * Math.sqrt(Math.max(0, blendVarFrac))
  );

  const bandLow = Math.max(0, expectedDeficit - sigmaDeficit);
  const bandHigh = Math.min(expectedMaint, expectedDeficit + sigmaDeficit);

  return {
    expectedDeficit,
    expectedMaint,
    sigmaDeficit,
    bandLow,
    bandHigh,
    blendCdf,
    priorCdf: prior.priorCdf,
    priorPdf: prior.priorPdf,
    empCdf: emp.empCdf,
    alpha: emp.alpha,
    nDays: emp.n,
    config: prior.config
  };
}

/**
 * Backward-compatible wrapper returning blended fraction + variance band.
 */
function getBlendedExpectedFraction(t, priorConfig, historyArr, deficitCeiling = 1500, maintCeiling = 2300) {
  const pace = getPaceExpectation(
    t,
    { deficitCeiling, maintCeiling, priorConfig },
    historyArr
  );
  return {
    fraction: pace.blendCdf,
    priorFraction: pace.priorCdf,
    empFraction: pace.empCdf,
    alpha: pace.alpha,
    nDays: pace.nDays,
    sigmaDeficit: pace.sigmaDeficit,
    bandLow: pace.bandLow,
    bandHigh: pace.bandHigh,
    expectedDeficit: pace.expectedDeficit,
    expectedMaint: pace.expectedMaint,
    config: pace.config
  };
}

/**
 * Classify calorie total at fractional hour `t` into one of 4 pace zones:
 *   "blue" (Behind), "green" (On Pace), "amber" (Maintenance), "red" (Over)
 */
function classifyPaceZone(calories, pace) {
  if (calories < pace.bandLow) return "blue";
  if (calories <= pace.bandHigh) return "green";
  if (calories <= pace.expectedMaint) return "amber";
  return "red";
}

/**
 * Largest-remainder (Hamilton) rounding so zone percentages sum to exactly 100.
 */
function roundLargestRemainder(values, total = 100) {
  const sum = values.reduce((a, b) => a + b, 0);
  if (sum <= 0) return values.map(() => 0);

  const quotas = values.map(v => (v / sum) * total);
  const floors = quotas.map(q => Math.floor(q));
  const rems = quotas.map((q, i) => ({ i, r: q - floors[i] }));
  const leftover = total - floors.reduce((a, b) => a + b, 0);

  rems.sort((a, b) => b.r - a.r);
  const out = floors.slice();
  for (let k = 0; k < leftover; k++) {
    out[rems[k].i] += 1;
  }
  return out;
}

/**
 * Integrates time spent in each pace zone across the active eating window
 * at 15-minute resolution using the compound-meal variance band.
 */
function computeDayPaceZones(entries, settingsObj, historyArr) {
  const cfg = sanitizePriorConfig(settingsObj?.priorConfig);
  const counts = { blue: 0, green: 0, amber: 0, red: 0 };

  const sorted = (Array.isArray(entries) ? entries : [])
    .map(e => {
      const dt = new Date(e.timestamp);
      return { kcal: Number(e.calories) || 0, hr: dt.getHours() + dt.getMinutes() / 60 };
    })
    .sort((a, b) => a.hr - b.hr);

  let idx = 0;
  let cumKcal = 0;

  for (let t = cfg.windowStart; t <= cfg.windowEnd; t += 0.25) {
    while (idx < sorted.length && sorted[idx].hr <= t) {
      cumKcal += sorted[idx].kcal;
      idx++;
    }
    const pace = getPaceExpectation(t, settingsObj, historyArr);
    const zone = classifyPaceZone(cumKcal, pace);
    counts[zone]++;
  }

  const totalTicks = counts.blue + counts.green + counts.amber + counts.red;
  if (totalTicks === 0) return null;

  const [blue, green, amber, red] = roundLargestRemainder(
    [counts.blue, counts.green, counts.amber, counts.red],
    100
  );
  return { blue, green, amber, red };
}

/**
 * Renders the collapsible SVG intake rate model chart (prior dashed vs blended solid + "Now" line).
 */
function renderIntakeModelChart(settingsObj, historyArr) {
  const svg = document.getElementById("intakeModelSvg");
  const summary = document.getElementById("modelBlendSummary");
  if (!svg) return;

  const cfg = sanitizePriorConfig(settingsObj?.priorConfig);
  const a = cfg.windowStart;
  const b = cfg.windowEnd;
  const now = new Date();
  const nowHr = now.getHours() + now.getMinutes() / 60;

  const steps = 48;
  const priorPts = [];
  const blendPts = [];
  let maxRate = 0.01;
  let alpha = 0;
  let nDays = 0;

  const dt = (b - a) / steps;
  for (let i = 0; i <= steps; i++) {
    const t = a + i * dt;
    const p = evaluatePriorComponents(t, cfg);
    const tPrev = Math.max(a, t - 0.15);
    const tNext = Math.min(b, t + 0.15);
    const span = Math.max(0.05, tNext - tPrev);
    const e1 = getPaceExpectation(tPrev, settingsObj, historyArr);
    const e2 = getPaceExpectation(tNext, settingsObj, historyArr);
    const blendRate = Math.max(0, (e2.blendCdf - e1.blendCdf) / span);

    alpha = e2.alpha;
    nDays = e2.nDays;

    priorPts.push({ t, r: p.priorPdf });
    blendPts.push({ t, r: blendRate });
    if (p.priorPdf > maxRate) maxRate = p.priorPdf;
    if (blendRate > maxRate) maxRate = blendRate;
  }

  if (summary) {
    const pct = Math.round(alpha * 100);
    summary.textContent = nDays > 0
      ? `${100 - pct}% 3-Gaussian prior · ${pct}% empirical (${Math.min(nDays, 30)}/30 days)`
      : `3-Gaussian prior (0/30 days)`;
  }

  const W = 360, H = 120;
  const padL = 10, padR = 10, padT = 10, padB = 22;
  const chartW = W - padL - padR;
  const chartH = H - padT - padB;

  const xOf = (t) => padL + ((t - a) / (b - a)) * chartW;
  const yOf = (r) => padT + chartH - (r / (maxRate * 1.12)) * chartH;

  const priorPath = priorPts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.t).toFixed(1)},${yOf(pt.r).toFixed(1)}`).join(" ");
  const blendPath = blendPts.map((pt, i) => `${i === 0 ? "M" : "L"}${xOf(pt.t).toFixed(1)},${yOf(pt.r).toFixed(1)}`).join(" ");

  const ticks = [];
  for (let h = Math.ceil(a); h <= Math.floor(b); h += 2) {
    const label = h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : h === 24 ? "12a" : `${h - 12}p`;
    ticks.push(`<text x="${xOf(h).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="9" fill="#64748B" font-family="Inter, sans-serif">${label}</text>`);
  }

  const nowLine = nowHr >= a && nowHr <= b
    ? `<line x1="${xOf(nowHr).toFixed(1)}" y1="${padT}" x2="${xOf(nowHr).toFixed(1)}" y2="${padT + chartH}" stroke="#0F172A" stroke-width="1.5" stroke-dasharray="3,3" />`
    : "";

  svg.innerHTML = `
    <line x1="${padL}" y1="${padT + chartH}" x2="${W - padR}" y2="${padT + chartH}" stroke="#CBD5E1" stroke-width="1" />
    <path d="${priorPath}" fill="none" stroke="#94A3B8" stroke-width="2" stroke-dasharray="4,3" />
    <path d="${blendPath}" fill="none" stroke="#0EA5E9" stroke-width="2.5" stroke-linecap="round" />
    ${nowLine}
    ${ticks.join("")}
  `;
}
