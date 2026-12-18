/**
 * static/js/economics.js
 * Clean, self-contained CO₂ avoided & 25-year payback estimator.
 * Uses existing PVWatts annual output and EIA state electricity mix/rates
 * (zero external API calls). Designed to be easily removable or extended.
 */

(function (global) {
  "use strict";

  // Median lifecycle / combustion emission factors (kg CO2 / kWh)
  const FACTORS_KG_PER_KWH = {
    coal: 0.96,
    gas: 0.44,
    other: 0.65,
    solar: 0.0,
    wind: 0.0,
    hydro: 0.0,
    nuclear: 0.0,
  };
  const GLOBAL_AVG_KG_PER_KWH = 0.47;

  // Payback financial benchmark assumptions
  const PANEL_DEGRADATION_PER_YR = 0.005; // 0.5%/yr
  const RATE_ESCALATION_PER_YR = 0.025;   // 2.5%/yr utility inflation
  const ANALYSIS_YEARS = 25;

  function computePaybackFactor25Yr() {
    let sum = 0;
    for (let y = 0; y < ANALYSIS_YEARS; y++) {
      sum += Math.pow(1 - PANEL_DEGRADATION_PER_YR, y) * Math.pow(1 + RATE_ESCALATION_PER_YR, y);
    }
    return sum;
  }
  const FACTOR_25YR = computePaybackFactor25Yr(); // ~32.16x year-1 output

  function estimateGridIntensityKg(usState) {
    if (!usState || !usState.mix) {
      return {
        kgPerKwh: GLOBAL_AVG_KG_PER_KWH,
        sourceLabel: "Based on global grid avg (~0.47 kg/kWh)",
      };
    }
    const mix = usState.mix;
    let totalPct = 0;
    let weighted = 0;
    for (const [k, factor] of Object.entries(FACTORS_KG_PER_KWH)) {
      const pct = Number(mix[k]) || 0;
      totalPct += pct;
      weighted += (pct / 100) * factor;
    }
    const kgPerKwh = totalPct > 10 ? Math.max(0.02, weighted) : GLOBAL_AVG_KG_PER_KWH;
    return {
      kgPerKwh,
      sourceLabel: `Based on ${usState.name} EIA grid mix (${kgPerKwh.toFixed(2)} kg/kWh)`,
    };
  }

  function formatDollarRound(val) {
    const neg = val < 0;
    const abs = Math.abs(val);
    let rounded;
    if (abs >= 1000) rounded = Math.round(abs / 100) * 100;
    else if (abs >= 100) rounded = Math.round(abs / 10) * 10;
    else rounded = Math.round(abs);
    return `${neg ? "-" : ""}$${rounded.toLocaleString()}`;
  }

  function formatYearRange(lowYr, highYr) {
    if (!Number.isFinite(lowYr) || !Number.isFinite(highYr) || lowYr > 25) {
      return "> 25 yrs";
    }
    const l = Math.max(1, lowYr).toFixed(1);
    const h = Math.min(25, Math.max(lowYr + 0.1, highYr)).toFixed(1);
    if (highYr > 25) return `${l} – 25+ yrs`;
    return `~${l} – ${h} yrs`;
  }

  const EcoEconomics = {
    computeCo2(annualKwh, usState) {
      if (!Number.isFinite(annualKwh) || annualKwh <= 0) {
        return null;
      }
      const { kgPerKwh, sourceLabel } = estimateGridIntensityKg(usState);
      const kgPerYear = annualKwh * kgPerKwh;
      const valueText = global.EcoUnits
        ? global.EcoUnits.formatCo2Annual(kgPerYear)
        : kgPerYear >= 1000
        ? `${(kgPerYear / 1000).toFixed(1)} t CO₂/yr`
        : `${Math.round(kgPerYear).toLocaleString()} kg CO₂/yr`;
      const equivText = global.EcoUnits
        ? global.EcoUnits.formatDriveEquiv(kgPerYear)
        : `≈ ${Math.round(kgPerYear / 0.25).toLocaleString()} km not driven`;

      return {
        kgPerYear,
        kgPerKwh,
        valueText,
        equivText,
        sourceLabel,
      };
    },

    computePayback({ annualKwh, systemKw, rateCents, costPerWatt = 2.85, applyTaxCredit = true }) {
      if (!Number.isFinite(annualKwh) || annualKwh <= 0 || !Number.isFinite(rateCents) || rateCents <= 0) {
        return null;
      }
      const kw = Math.max(0.5, Number(systemKw) || 4);
      const cpw = Math.max(1.0, Math.min(8.0, Number(costPerWatt) || 2.85));
      const grossCost = kw * 1000 * cpw;
      const netCost = applyTaxCredit ? grossCost * 0.70 : grossCost;

      const yr1High = (annualKwh * rateCents) / 100;
      const yr1Low = yr1High * 0.85;

      const paybackLow = netCost / Math.max(1, yr1High);
      const paybackHigh = netCost / Math.max(1, yr1Low);

      const gross25Low = yr1Low * FACTOR_25YR;
      const gross25High = yr1High * FACTOR_25YR;
      const net25Low = gross25Low - netCost;
      const net25High = gross25High - netCost;

      return {
        grossCost,
        netCost,
        netCostText: formatDollarRound(netCost),
        paybackRangeText: formatYearRange(paybackLow, paybackHigh),
        net25RangeText: `${formatDollarRound(net25Low)} – ${formatDollarRound(net25High)}`,
        summaryCompact: `${formatYearRange(paybackLow, paybackHigh)} · 25-yr net ${formatDollarRound(net25Low)}–${formatDollarRound(net25High)}`,
      };
    },
  };

  global.EcoEconomics = EcoEconomics;
})(window);
