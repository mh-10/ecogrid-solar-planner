/**
 * static/js/layers.js
 * Modular layer registry & color-ramp engine for EcoGrid's Windy-style Solar Atlas.
 *
 * Adding future layers (e.g. Snow Cover, Grid Mix, Electricity Price) only requires
 * calling `AtlasLayers.register({ ... })` with metadata, domain, and color stops.
 */

(function (global) {
  "use strict";

  const LUT_SIZE = 256;
  const _layers = new Map();

  /**
   * Build a 256-entry RGBA Uint8ClampedArray lookup table from normalized color stops.
   * Each stop: [t (0..1), r, g, b, a (0..255)]
   */
  function buildColorLut(stops) {
    const lut = new Uint8ClampedArray(LUT_SIZE * 4);
    for (let i = 0; i < LUT_SIZE; i++) {
      const t = i / (LUT_SIZE - 1);
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let s = 0; s < stops.length - 1; s++) {
        if (t >= stops[s][0] && t <= stops[s + 1][0]) {
          s0 = stops[s];
          s1 = stops[s + 1];
          break;
        }
      }
      const span = Math.max(1e-6, s1[0] - s0[0]);
      const f = Math.max(0, Math.min(1, (t - s0[0]) / span));
      const idx = i * 4;
      lut[idx]     = Math.round(s0[1] + (s1[1] - s0[1]) * f);
      lut[idx + 1] = Math.round(s0[2] + (s1[2] - s0[2]) * f);
      lut[idx + 2] = Math.round(s0[3] + (s1[3] - s0[3]) * f);
      lut[idx + 3] = Math.round(s0[4] + (s1[4] - s0[4]) * f);
    }
    return lut;
  }

  /**
   * Build a CSS linear-gradient matching the map's dark base + screen-blended RGBA stops.
   */
  function buildCssGradient(stops) {
    const base = [10 / 255, 14 / 255, 24 / 255];
    const parts = stops.map(([t, r, g, b, a]) => {
      const alpha = a / 255;
      const sr = (r / 255) * alpha;
      const sg = (g / 255) * alpha;
      const sb = (b / 255) * alpha;
      const outR = Math.round((1 - (1 - base[0]) * (1 - sr)) * 255);
      const outG = Math.round((1 - (1 - base[1]) * (1 - sg)) * 255);
      const outB = Math.round((1 - (1 - base[2]) * (1 - sb)) * 255);
      return `rgb(${outR}, ${outG}, ${outB}) ${(t * 100).toFixed(1)}%`;
    });
    return `linear-gradient(90deg, ${parts.join(", ")})`;
  }

  const AtlasLayers = {
    register(config) {
      const entry = {
        id: config.id,
        fieldIndex: config.fieldIndex,
        label: config.label,
        shortLabel: config.shortLabel || config.label,
        icon: config.icon || "sun",
        unit: config.unit || "",
        tooltip: config.tooltip || "",
        domain: config.domain, // [min, max]
        decimals: config.decimals ?? 1,
        contourStep: config.contourStep ?? 1.0,
        usOnly: Boolean(config.usOnly),
        legendTicks: config.legendTicks || [],
        stops: config.stops,
        lut: buildColorLut(config.stops),
        cssGradient: buildCssGradient(config.stops),
        format(val) {
          if (val === null || val === undefined || Number.isNaN(val)) return "—";
          if (global.EcoUnits) return global.EcoUnits.formatLayerValue(this, val);
          return `${val.toFixed(this.decimals)} ${this.unit}`.trim();
        },
        formatNumber(val) {
          if (val === null || val === undefined || Number.isNaN(val)) return "—";
          if (global.EcoUnits) return global.EcoUnits.formatLayerNumber(this, val);
          return val.toFixed(this.decimals);
        },
        displayUnit() {
          return global.EcoUnits ? global.EcoUnits.getLayerUnit(this) : this.unit;
        },
        displayLegendTicks() {
          if (global.EcoUnits) return global.EcoUnits.getLegendTicks(this);
          return (this.legendTicks || []).map((t) => t.label);
        },
        normalizeToIndex(val) {
          const [min, max] = this.domain;
          const t = (val - min) / Math.max(1e-6, max - min);
          const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
          return Math.round(clamped * (LUT_SIZE - 1));
        },
      };
      _layers.set(entry.id, entry);
      return entry;
    },

    get(id) {
      return _layers.get(id) || _layers.values().next().value;
    },

    list() {
      return Array.from(_layers.values());
    },
  };

  // =========================================================================
  // Built-in Layers — fixed 2nd–98th percentile domains across all 12 months
  // =========================================================================

  AtlasLayers.register({
    id: "irradiance",
    fieldIndex: 0,
    label: "Sunshine",
    shortLabel: "Sunshine",
    icon: "sun",
    unit: "kWh/m²/day",
    decimals: 1,
    contourStep: 1.0,
    tooltip: "Average daily sunlight energy reaching a flat surface each day.",
    // Global 12-month dataset: min=0.00, p2=0.00, p98=7.98, max=11.16
    domain: [0.0, 8.0],
    legendTicks: [
      { value: 0.0, label: "0" },
      { value: 2.0, label: "2" },
      { value: 4.0, label: "4" },
      { value: 6.0, label: "6" },
      { value: 8.0, label: "8+" },
    ],
    // Perceptual ramp: deep indigo -> violet -> warm magenta -> amber -> pale gold
    stops: [
      [0.00, 24,  24,  72,  14],
      [0.22, 62,  42,  128, 38],
      [0.44, 128, 56,  140, 68],
      [0.64, 192, 86,  118, 104],
      [0.82, 232, 156, 74,  142],
      [1.00, 254, 240, 178, 176],
    ],
  });

  AtlasLayers.register({
    id: "cloud",
    fieldIndex: 1,
    label: "Cloud Cover",
    shortLabel: "Clouds",
    icon: "cloud",
    unit: "%",
    decimals: 0,
    contourStep: 15.0,
    tooltip: "Share of the sky covered by clouds on a typical day this month.",
    // Global 12-month dataset: min=1.2, p2=21.3, p98=94.8, max=98.8
    domain: [20.0, 95.0],
    legendTicks: [
      { value: 20, label: "≤20% Clear" },
      { value: 40, label: "40%" },
      { value: 60, label: "60%" },
      { value: 80, label: "80%" },
      { value: 95, label: "95%+" },
    ],
    // Near-clear at low values -> soft slate -> cool white at high values
    stops: [
      [0.00, 22,  34,  60,  14],
      [0.30, 56,  78,  112, 44],
      [0.58, 108, 132, 162, 86],
      [0.82, 172, 192, 214, 132],
      [1.00, 232, 242, 252, 172],
    ],
  });

  AtlasLayers.register({
    id: "temp",
    fieldIndex: 2,
    label: "Temperature",
    shortLabel: "Temp",
    icon: "thermometer",
    unit: "°C",
    decimals: 1,
    contourStep: 5.0,
    tooltip: "Average day-and-night air temperature near ground level.",
    // Global 12-month dataset: min=-66.8, p2=-48.5, p98=28.9, max=39.3
    domain: [-48.0, 30.0],
    legendTicks: [
      { value: -48, label: "-48°" },
      { value: -28, label: "-28°" },
      { value: -8,  label: "-8°" },
      { value: 12,  label: "12°" },
      { value: 30,  label: "30°+" },
    ],
    // Deep blue -> teal -> soft yellow -> coral -> deep red
    stops: [
      [0.00, 26,  54,  150, 22],
      [0.26, 36,  114, 184, 46],
      [0.50, 42,  168, 166, 76],
      [0.72, 226, 212, 122, 108],
      [0.88, 232, 118, 88,  144],
      [1.00, 198, 46,  56,  174],
    ],
  });

  AtlasLayers.register({
    id: "snow",
    fieldIndex: 5,
    label: "Snow",
    shortLabel: "Snow",
    icon: "snowflake",
    unit: "cm",
    decimals: 1,
    contourStep: 10.0,
    tooltip: "Average monthly snow depth on the ground (NASA POWER MERRA-2).",
    // Global 12-month dataset: min=0.0, p90=7.1, p95=26.8, p98=51.1, max=417.2
    domain: [0.0, 50.0],
    legendTicks: [
      { value: 0,  label: "0 cm" },
      { value: 12, label: "12" },
      { value: 25, label: "25" },
      { value: 38, label: "38" },
      { value: 50, label: "50+" },
    ],
    // Cool midnight blue -> cobalt -> glacial blue -> icy frost -> crisp white
    // True zero alpha at 0.0 cm so snow-free ocean/land stays completely clean
    stops: [
      [0.00, 14,  28,  60,  0],
      [0.03, 24,  54,  112, 14],
      [0.18, 44,  98,  180, 56],
      [0.45, 84,  158, 228, 102],
      [0.72, 160, 214, 248, 142],
      [1.00, 238, 248, 255, 180],
    ],
  });

  AtlasLayers.register({
    id: "price",
    fieldIndex: 3,
    usOnly: true,
    label: "Electricity price",
    shortLabel: "Price",
    icon: "dollar",
    unit: "¢/kWh",
    decimals: 1,
    contourStep: 4.0,
    tooltip: "Average US residential electricity rate by state (EIA).",
    // US states range: min=12.62, p2=13.03, p50=15.97, p98=32.35, max=46.64
    domain: [12.0, 34.0],
    legendTicks: [
      { value: 12, label: "12¢" },
      { value: 17, label: "17¢" },
      { value: 22, label: "22¢" },
      { value: 28, label: "28¢" },
      { value: 34, label: "34¢+" },
    ],
    // Quiet cool indigo-slate -> violet -> warm terracotta -> amber -> pale gold
    stops: [
      [0.00, 34,  44,  78,  42],
      [0.28, 86,  62,  130, 72],
      [0.56, 178, 92,  88,  106],
      [0.80, 234, 158, 72,  142],
      [1.00, 254, 234, 168, 174],
    ],
  });

  AtlasLayers.register({
    id: "clean_grid",
    fieldIndex: 4,
    usOnly: true,
    label: "Clean grid",
    shortLabel: "Clean",
    icon: "leaf",
    unit: "%",
    decimals: 0,
    contourStep: 20.0,
    tooltip: "Share of state electricity generation from non-fossil sources (EIA).",
    // US states range: min=5.9, p2=10.3, p50=45.0, p98=89.4, max=99.6
    domain: [10.0, 90.0],
    legendTicks: [
      { value: 10, label: "≤10%" },
      { value: 30, label: "30%" },
      { value: 50, label: "50%" },
      { value: 70, label: "70%" },
      { value: 90, label: "90%+" },
    ],
    // Quiet charcoal-slate -> deep teal -> vibrant emerald -> soft mint glow
    stops: [
      [0.00, 32,  36,  54,  34],
      [0.28, 36,  86,  110, 68],
      [0.55, 42,  150, 138, 102],
      [0.80, 92,  206, 154, 138],
      [1.00, 188, 246, 200, 172],
    ],
  });

  global.AtlasLayers = AtlasLayers;
})(window);
