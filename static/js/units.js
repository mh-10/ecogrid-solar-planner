/**
 * static/js/units.js
 * Lightweight client-side Metric / US Customary unit preference manager.
 * Converts display values & legends for Temperature (°C/°F), Snow (cm/in),
 * Roof Area (m²/ft²), and CO₂/distance equivalents without touching underlying grids.
 */

(function (global) {
  "use strict";

  const STORAGE_KEY = "ecogrid_units_v1";
  const M2_TO_FT2 = 10.7639104;
  const KG_TO_LBS = 2.2046226;

  let _system = "metric";
  const _listeners = new Set();

  function loadInitial() {
    try {
      const params = new URLSearchParams(global.location ? global.location.search : "");
      const u = params.get("u");
      if (u === "us" || u === "metric") {
        _system = u;
        return;
      }
    } catch {}

    try {
      const saved = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (saved === "us" || saved === "metric") {
        _system = saved;
      }
    } catch {}
  }

  function persist(mode) {
    try {
      if (global.localStorage) global.localStorage.setItem(STORAGE_KEY, mode);
    } catch {}
  }

  function cToF(c) {
    return (c * 9) / 5 + 32;
  }

  function cmToIn(cm) {
    return cm / 2.54;
  }

  loadInitial();

  const EcoUnits = {
    getSystem() {
      return _system;
    },

    isUS() {
      return _system === "us";
    },

    setSystem(mode) {
      const next = mode === "us" ? "us" : "metric";
      if (next === _system) return _system;
      _system = next;
      persist(next);
      _listeners.forEach((fn) => {
        try {
          fn(_system);
        } catch (err) {
          console.error(err);
        }
      });
      return _system;
    },

    toggle() {
      return this.setSystem(_system === "us" ? "metric" : "us");
    },

    onChange(fn) {
      if (typeof fn === "function") _listeners.add(fn);
      return () => _listeners.delete(fn);
    },

    convertLayerValue(layerId, rawVal) {
      if (rawVal === null || rawVal === undefined || Number.isNaN(rawVal)) return null;
      if (!this.isUS()) return rawVal;
      if (layerId === "temp") return cToF(rawVal);
      if (layerId === "snow") return cmToIn(rawVal);
      return rawVal;
    },

    getLayerUnit(layer) {
      if (!layer) return "";
      if (this.isUS()) {
        if (layer.id === "temp") return "°F";
        if (layer.id === "snow") return "in";
      }
      return layer.unit || "";
    },

    formatLayerNumber(layer, rawVal) {
      if (rawVal === null || rawVal === undefined || Number.isNaN(rawVal)) return "—";
      const val = this.convertLayerValue(layer.id, rawVal);
      const dec = layer.decimals ?? 1;
      return val.toFixed(dec);
    },

    formatLayerValue(layer, rawVal) {
      if (!layer || rawVal === null || rawVal === undefined || Number.isNaN(rawVal)) return "—";
      const num = this.formatLayerNumber(layer, rawVal);
      const unit = this.getLayerUnit(layer);
      return `${num} ${unit}`.trim();
    },

    getLegendTicks(layer) {
      if (!layer) return [];
      if (this.isUS()) {
        if (layer.id === "temp") return ["-54°", "-18°", "18°", "54°", "86°+"];
        if (layer.id === "snow") return ["0 in", "5", "10", "15", "20+"];
      }
      return (layer.legendTicks || []).map((t) => t.label);
    },

    formatArea(m2, includeUnit = true) {
      const val = this.isUS() ? m2 * M2_TO_FT2 : m2;
      const unit = this.isUS() ? "ft²" : "m²";
      const rounded = Math.round(Math.max(0, val)).toLocaleString();
      return includeUnit ? `${rounded} ${unit}` : rounded;
    },

    formatCo2Annual(kgPerYear) {
      if (!Number.isFinite(kgPerYear) || kgPerYear <= 0) return "—";
      if (this.isUS()) {
        const lbs = Math.round(kgPerYear * KG_TO_LBS);
        return `${lbs.toLocaleString()} lbs CO₂/yr`;
      }
      if (kgPerYear >= 1000) {
        return `${(kgPerYear / 1000).toFixed(1)} t CO₂/yr`;
      }
      return `${Math.round(kgPerYear).toLocaleString()} kg CO₂/yr`;
    },

    formatDriveEquiv(kgPerYear) {
      if (!Number.isFinite(kgPerYear) || kgPerYear <= 0) return "";
      if (this.isUS()) {
        // EPA passenger vehicle avg ~0.40 kg CO2/mile
        const miles = Math.round(kgPerYear / 0.40);
        return `≈ ${miles.toLocaleString()} miles not driven`;
      }
      // ~0.25 kg CO2/km
      const km = Math.round(kgPerYear / 0.25);
      return `≈ ${km.toLocaleString()} km not driven`;
    },
  };

  global.EcoUnits = EcoUnits;
})(window);
