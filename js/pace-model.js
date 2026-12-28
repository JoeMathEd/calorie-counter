// --- Trapezoidal Prior + 30-Day Rolling Empirical Blending Model ---

// Trapezoid cumulative fraction of daily target at fractional hour t in [0, 24]
// 0 rate: 11pm–5am | ramp up: 5am–7am | constant: 7am–9pm | ramp down: 9pm–11pm
// Total area = (18 + 14) / 2 = 16
function getExpectedFraction(hourFloat) {
  if (hourFloat <= 5) return 0;
  if (hourFloat <= 7) return ((hourFloat - 5) ** 2) / 64;
  if (hourFloat <= 21) return (hourFloat - 6) / 16;
  if (hourFloat <= 23) return 1 - ((23 - hourFloat) ** 2) / 64;
  return 1;
}

// Bin calorie entries into a 24-element hourly array
function buildHourlyBins(entries, dateStr = null) {
  const bins = new Array(24).fill(0);
  (entries || []).forEach(entry => {
    const d = new Date(entry.timestamp);
    if (isNaN(d.getTime())) return;
    if (dateStr && d.toDateString() !== dateStr) return;
    bins[d.getHours()] += Number(entry.amount) || 0;
  });
  return bins;
}

// Exact fraction of target expected within integer hour [h, h+1) under the trapezoid prior
function getTrapezoidHourlyRates() {
  const rates = new Array(24).fill(0);
  for (let h = 0; h < 24; h++) {
    rates[h] = getExpectedFraction(h + 1) - getExpectedFraction(h);
  }
  return rates;
}

// Compute blended 24-hour rate distribution + shrinkage metadata
function getBlendedModel() {
  const trapRates = getTrapezoidHourlyRates();
  const validDays = (hourlyHistory || []).filter(day =>
    Array.isArray(day.bins) && day.bins.length === 24 &&
    day.bins.reduce((s, v) => s + (Number(v) || 0), 0) > 0
  );

  const n = validDays.length;
  if (n === 0) {
    return { n: 0, alpha: 0, trapRates, empRates: trapRates, blendedRates: trapRates };
  }

  // Average normalized per-day timing so heavy days don't dominate light days
  const avgEmp = new Array(24).fill(0);
  validDays.forEach(day => {
    const sum = day.bins.reduce((s, v) => s + (Number(v) || 0), 0);
    for (let h = 0; h < 24; h++) {
      avgEmp[h] += (Number(day.bins[h]) || 0) / sum;
    }
  });
  for (let h = 0; h < 24; h++) avgEmp[h] /= n;

  // Light 3-hour circular smoothing kernel [0.25, 0.5, 0.25]
  const empRates = new Array(24).fill(0);
  for (let h = 0; h < 24; h++) {
    const prev = avgEmp[(h + 23) % 24];
    const curr = avgEmp[h];
    const next = avgEmp[(h + 1) % 24];
    empRates[h] = 0.25 * prev + 0.5 * curr + 0.25 * next;
  }

  // Shrinkage weight: moderate trapezoid anchor (max 60% empirical)
  const k = 10;
  const alphaMax = 0.6;
  const alpha = Math.min(alphaMax, n / (n + k));

  const blendedRates = new Array(24).fill(0);
  let blendedSum = 0;
  for (let h = 0; h < 24; h++) {
    blendedRates[h] = (1 - alpha) * trapRates[h] + alpha * empRates[h];
    blendedSum += blendedRates[h];
  }
  for (let h = 0; h < 24; h++) blendedRates[h] /= blendedSum;

  return { n, alpha, trapRates, empRates, blendedRates };
}

// Cumulative fraction F_blend(t) at fractional hour t in [0, 24]
function getBlendedExpectedFraction(hourFloat, model = null) {
  const m = model || getBlendedModel();
  if (m.n === 0) return getExpectedFraction(hourFloat);

  const clamped = Math.max(0, Math.min(24, hourFloat));
  const fullHour = Math.floor(clamped);
  const fracPart = clamped - fullHour;

  let cum = 0;
  for (let h = 0; h < fullHour && h < 24; h++) {
    cum += m.blendedRates[h];
  }
  if (fullHour < 24) {
    cum += m.blendedRates[fullHour] * fracPart;
  }
  return Math.min(1, cum);
}

function getPaceStatus(actual, expectedDef, expectedMaint) {
  if (expectedDef <= 0) {
    return actual === 0 ? 'on-pace' : 'over-maint';
  }
  if (actual > expectedMaint) return 'over-maint';
  if (actual > expectedDef * 1.1) return 'maint-zone';
  if (actual >= expectedDef * 0.9) return 'on-pace';
  return 'behind';
}

function renderIntakeModelChart(model, hourFloat) {
  const summaryEl = document.getElementById("modelBlendSummary");
  const svg = document.getElementById("intakeModelSvg");
  if (!svg || !summaryEl) return;

  const pct = Math.round(model.alpha * 100);
  summaryEl.textContent = model.n === 0
    ? "Trapezoid prior (0/30 days)"
    : `${pct}% empirical · ${100 - pct}% trapezoid (${model.n}/30d)`;

  const W = 360, H = 120;
  const padL = 10, padR = 10, padT = 12, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxRate = Math.max(...model.trapRates, ...model.blendedRates, 0.08) * 1.15;
  const xAt = h => padL + (h / 24) * plotW;
  const yAt = r => padT + plotH - (r / maxRate) * plotH;

  const buildPath = (rates) => {
    const pts = [`${xAt(0).toFixed(1)},${yAt(rates[0]).toFixed(1)}`];
    for (let h = 0; h < 24; h++) {
      pts.push(`${xAt(h + 0.5).toFixed(1)},${yAt(rates[h]).toFixed(1)}`);
    }
    pts.push(`${xAt(24).toFixed(1)},${yAt(rates[23]).toFixed(1)}`);
    return pts.join(" ");
  };

  //const trapPts = buildPath(model.trapRates);
  const trapPts = [
    [0, 0],
    [5, 0],
    [7, 1 / 16],
    [21, 1 / 16],
    [23, 0],
    [24, 0],
  ].map(([h, r]) => `${xAt(h).toFixed(1)},${yAt(r).toFixed(1)}`).join(" ");
  const blendPts = buildPath(model.blendedRates);
  const areaPts = `${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${blendPts} ${xAt(24).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const nowX = xAt(hourFloat).toFixed(1);

  const ticks = [
    { h: 0, label: "12a" },
    { h: 6, label: "6a" },
    { h: 12, label: "12p" },
    { h: 18, label: "6p" },
    { h: 24, label: "12a" },
  ].map(t => `<text x="${xAt(t.h).toFixed(1)}" y="${H - 5}" text-anchor="${t.h === 0 ? 'start' : t.h === 24 ? 'end' : 'middle'}" font-size="9" font-weight="600" fill="#64748B">${t.label}</text>`).join("");

  svg.innerHTML = `
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#CBD5E1" stroke-width="1"/>
    <polygon points="${areaPts}" fill="rgba(14, 165, 233, 0.14)"/>
    <polyline points="${trapPts}" fill="none" stroke="#94A3B8" stroke-width="2" stroke-dasharray="4 3" stroke-linejoin="round"/>
    <polyline points="${blendPts}" fill="none" stroke="#0EA5E9" stroke-width="2.5" stroke-linejoin="round"/>
    <line x1="${nowX}" y1="${padT}" x2="${nowX}" y2="${padT + plotH}" stroke="#0F172A" stroke-width="1.5" stroke-dasharray="2 2"/>
    ${ticks}
  `;
}
