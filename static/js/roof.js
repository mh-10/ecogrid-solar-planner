/**
 * static/js/roof.js
 * Satellite Roof Drawing + Turf.js Longest-Edge Panel Packing for EcoGrid.
 *
 * Workflow:
 *   - Switches basemap to Esri World Imagery (zoomed to pin) and hides heatmap
 *   - Launches MapboxDraw polygon mode (supports mouse + touch + vertex editing)
 *   - Computes footprint area via turf.area(), 65% usable area allowance, and packs
 *     ~1.75 m^2 (400 W) rectangles aligned to the roof's longest edge, keeping only
 *     rectangles completely inside the polygon (verified via turf.booleanContains)
 *   - Feeds resulting kW into #system-capacity and triggers debounced PVWatts update
 */

(function (global) {
  "use strict";

  const ESRI_SATELLITE_TILES =
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  const PANEL_AREA_M2 = 1.75;
  const PANEL_WATTS = 400;
  const USABLE_FACTOR = 0.65;
  const PANEL_GAP_M = 0.08;

  // MapLibre-compatible MapboxDraw styles (amber #FFB84D & warm ivory #F4F1EA)
  const DRAW_STYLES = [
    {
      id: "gl-draw-polygon-fill-inactive",
      type: "fill",
      filter: ["all", ["==", "active", "false"], ["==", "$type", "Polygon"], ["!=", "mode", "static"]],
      paint: { "fill-color": "#FFB84D", "fill-outline-color": "#FFB84D", "fill-opacity": 0.16 },
    },
    {
      id: "gl-draw-polygon-fill-active",
      type: "fill",
      filter: ["all", ["==", "active", "true"], ["==", "$type", "Polygon"]],
      paint: { "fill-color": "#FFB84D", "fill-outline-color": "#FFB84D", "fill-opacity": 0.2 },
    },
    {
      id: "gl-draw-polygon-stroke-inactive",
      type: "line",
      filter: ["all", ["==", "active", "false"], ["==", "$type", "Polygon"], ["!=", "mode", "static"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#FFB84D", "line-width": 2 },
    },
    {
      id: "gl-draw-polygon-stroke-active",
      type: "line",
      filter: ["all", ["==", "active", "true"], ["==", "$type", "Polygon"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#F4F1EA", "line-width": 2.5 },
    },
    {
      id: "gl-draw-line-active",
      type: "line",
      filter: ["all", ["==", "$type", "LineString"], ["==", "active", "true"]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#FFB84D", "line-width": 2 },
    },
    {
      id: "gl-draw-polygon-midpoint",
      type: "circle",
      filter: ["all", ["==", "$type", "Point"], ["==", "meta", "midpoint"]],
      paint: { "circle-radius": 4, "circle-color": "#FFB84D" },
    },
    {
      id: "gl-draw-vertex-halo",
      type: "circle",
      filter: ["all", ["==", "meta", "vertex"], ["==", "$type", "Point"]],
      paint: { "circle-radius": 7, "circle-color": "#080A12" },
    },
    {
      id: "gl-draw-vertex-active",
      type: "circle",
      filter: ["all", ["==", "meta", "vertex"], ["==", "$type", "Point"]],
      paint: { "circle-radius": 5, "circle-color": "#F4F1EA" },
    },
  ];

  function pointInRing(px, py, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect =
        yi > py !== yj > py &&
        px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  class EcoRoofTool {
    constructor({ map, heatmapLayer, onCapacityChange, getPinCoords }) {
      this.map = map;
      this.heatmapLayer = heatmapLayer;
      this.onCapacityChange = onCapacityChange;
      this.getPinCoords = getPinCoords;

      this._draw = null;
      this._active = false;
      this._drawingMode = false;
      this._savedCamera = null;
      this._lastStats = null;
      this._updateTimer = null;

      this._toolbar = document.getElementById("roof-toolbar");
      this._hintEl = document.getElementById("roof-hint-text");
      this._liveStatsEl = document.getElementById("roof-live-stats");
      this._panelSummary = document.getElementById("roof-panel-summary");
      this._panelStatsText = document.getElementById("roof-panel-stats");
      this._drawBtn = document.getElementById("btn-draw-roof");
      this._editBtn = document.getElementById("btn-edit-roof");
      this._clearBtn = document.getElementById("btn-clear-roof");
      this._barFinishBtn = document.getElementById("btn-roof-finish");
      this._barClearBtn = document.getElementById("btn-roof-clear");
      this._barDoneBtn = document.getElementById("btn-roof-done");

      this._bindUI();
    }

    initOnMapLoad() {
      if (!this.map) return;

      // Esri World Imagery satellite source & layer (hidden until Draw Roof clicked)
      if (!this.map.getSource("ecogrid-esri-sat")) {
        this.map.addSource("ecogrid-esri-sat", {
          type: "raster",
          tiles: [ESRI_SATELLITE_TILES],
          tileSize: 256,
          maxzoom: 19,
          attribution:
            "Tiles © Esri — Esri, Maxar, Earthstar Geographics",
        });

        // Insert satellite above dark basemap and below labels/coastlines
        const beforeId = this.map.getLayer("ecogrid-solar-heatmap")
          ? "ecogrid-solar-heatmap"
          : this.map.getLayer("ecogrid-coastline")
          ? "ecogrid-coastline"
          : undefined;

        this.map.addLayer(
          {
            id: "ecogrid-esri-sat-layer",
            type: "raster",
            source: "ecogrid-esri-sat",
            layout: { visibility: "none" },
          },
          beforeId
        );
      }

      // GeoJSON layers for packed solar panel rectangles & final roof footprint
      if (!this.map.getSource("ecogrid-roof-panels")) {
        this.map.addSource("ecogrid-roof-panels", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        this.map.addLayer({
          id: "ecogrid-roof-panels-fill",
          type: "fill",
          source: "ecogrid-roof-panels",
          paint: {
            "fill-color": "#1E3A5F",
            "fill-opacity": 0.82,
          },
        });
        this.map.addLayer({
          id: "ecogrid-roof-panels-line",
          type: "line",
          source: "ecogrid-roof-panels",
          paint: {
            "line-color": "#FFB84D",
            "line-width": 1.2,
          },
        });
      }

      if (global.MapboxDraw) {
        this._draw = new global.MapboxDraw({
          displayControlsDefault: false,
          defaultMode: "simple_select",
          styles: DRAW_STYLES,
        });
        this.map.addControl(this._draw);

        this.map.on("draw.create", () => this._onPolygonChanged(true));
        this.map.on("draw.update", () => this._onPolygonChanged(false));
        this.map.on("draw.delete", () => this._onPolygonCleared());
        this.map.on("draw.modechange", (e) => {
          this._drawingMode = e.mode === "draw_polygon";
          this._updateToolbarHints();
        });
      }
    }

    _bindUI() {
      if (this._drawBtn) {
        this._drawBtn.addEventListener("click", () => this.enterDrawMode());
      }
      if (this._editBtn) {
        this._editBtn.addEventListener("click", () => this.enterDrawMode());
      }
      if (this._clearBtn) {
        this._clearBtn.addEventListener("click", () => this.clearRoof());
      }
      if (this._barFinishBtn) {
        this._barFinishBtn.addEventListener("click", () => {
          if (!this._draw) return;
          this._draw.changeMode("simple_select");
          this._drawingMode = false;
          this._onPolygonChanged(false);
          this._updateToolbarHints();
        });
      }
      if (this._barClearBtn) {
        this._barClearBtn.addEventListener("click", () => {
          this.clearRoof();
          if (this._active && this._draw) {
            this._draw.changeMode("draw_polygon");
            this._drawingMode = true;
            this._updateToolbarHints();
          }
        });
      }
      if (this._barDoneBtn) {
        this._barDoneBtn.addEventListener("click", () => this.exitDrawMode());
      }
    }

    isActive() {
      return this._active;
    }

    isDrawing() {
      return this._active && this._drawingMode;
    }

    enterDrawMode() {
      if (!this.map || !this._draw) return;

      this._active = true;
      document.body.classList.add("roof-mode");

      // Save camera to restore zoom cleanly when returning if needed
      if (!this._savedCamera) {
        this._savedCamera = {
          center: this.map.getCenter().toArray(),
          zoom: this.map.getZoom(),
        };
      }

      // Show satellite, hide heatmap overlay cleanly
      if (this.map.getLayer("ecogrid-esri-sat-layer")) {
        this.map.setLayoutProperty("ecogrid-esri-sat-layer", "visibility", "visible");
      }
      if (this.map.getLayer("ecogrid-solar-heatmap")) {
        this.map.setLayoutProperty("ecogrid-solar-heatmap", "visibility", "none");
      }

      // Zoom closely to pin for crisp roof tracing
      const pin = this.getPinCoords ? this.getPinCoords() : null;
      if (pin) {
        const isMobile = window.innerWidth <= 768;
        this.map.flyTo({
          center: [pin.lon, pin.lat],
          zoom: Math.max(this.map.getZoom(), 18.6),
          padding: isMobile
            ? { top: 120, bottom: 180, left: 20, right: 20 }
            : { top: 90, bottom: 90, left: 60, right: 420 },
          duration: 750,
          essential: true,
        });
      }

      const existing = this._draw.getAll();
      if (existing.features && existing.features.length > 0) {
        const featId = existing.features[0].id;
        this._draw.changeMode("direct_select", { featureId: featId });
        this._drawingMode = false;
      } else {
        this._draw.changeMode("draw_polygon");
        this._drawingMode = true;
      }

      if (this._toolbar) this._toolbar.classList.remove("hidden");
      this._updateToolbarHints();
    }

    exitDrawMode() {
      if (!this._active) return;
      this._active = false;
      this._drawingMode = false;
      document.body.classList.remove("roof-mode");

      if (this._draw) {
        try {
          this._draw.changeMode("simple_select");
        } catch {}
      }

      if (this.map.getLayer("ecogrid-esri-sat-layer")) {
        this.map.setLayoutProperty("ecogrid-esri-sat-layer", "visibility", "none");
      }
      if (this.map.getLayer("ecogrid-solar-heatmap")) {
        this.map.setLayoutProperty("ecogrid-solar-heatmap", "visibility", "visible");
      }
      if (this._toolbar) this._toolbar.classList.add("hidden");

      // Gently zoom back out so heat map context & roof pin stay readable
      if (this._savedCamera) {
        const targetZoom = Math.min(this.map.getZoom(), Math.max(this._savedCamera.zoom, 11));
        this.map.easeTo({ zoom: targetZoom, duration: 550 });
        this._savedCamera = null;
      }
    }

    clearRoof() {
      if (this._draw) {
        this._draw.deleteAll();
      }
      this._setPanelsGeoJSON([]);
      this._lastStats = null;
      if (this._liveStatsEl) {
        this._liveStatsEl.textContent = "No roof outlined yet";
      }
      if (this._panelSummary) {
        this._panelSummary.classList.add("hidden");
      }
      if (this._drawBtn) {
        this._drawBtn.classList.remove("hidden");
      }
    }

    _updateToolbarHints() {
      if (this._hintEl) {
        this._hintEl.textContent = this._drawingMode
          ? "Click the corners of your roof. Double-click to finish."
          : "Drag corners to adjust your roof, or click Done to return.";
      }
      if (this._barFinishBtn) {
        this._barFinishBtn.classList.toggle("hidden", !this._drawingMode);
      }
    }

    _onPolygonCleared() {
      this._setPanelsGeoJSON([]);
      this._lastStats = null;
      if (this._liveStatsEl) this._liveStatsEl.textContent = "No roof outlined yet";
      if (this._panelSummary) this._panelSummary.classList.add("hidden");
      if (this._drawBtn) this._drawBtn.classList.remove("hidden");
    }

    _onPolygonChanged(justCreated) {
      if (!this._draw || !global.turf) return;
      const fc = this._draw.getAll();
      const polys = (fc.features || []).filter(
        (f) => f.geometry && f.geometry.type === "Polygon" && f.geometry.coordinates[0].length >= 4
      );
      if (polys.length === 0) return;

      // Keep only the latest roof polygon for clean single-roof workflow
      if (polys.length > 1 && justCreated) {
        const latest = polys[polys.length - 1];
        polys.slice(0, -1).forEach((old) => this._draw.delete(old.id));
        this._evaluateRoof(latest);
      } else {
        this._evaluateRoof(polys[0]);
      }
    }

    _evaluateRoof(polygonFeature) {
      const footprintM2 = global.turf.area(polygonFeature);
      const usableM2 = footprintM2 * USABLE_FACTOR;
      const packed = this._packPanelsAligned(polygonFeature, usableM2);

      this._setPanelsGeoJSON(packed.features);

      const panelCount = packed.features.length;
      const systemKw = panelCount > 0 ? Number(((panelCount * PANEL_WATTS) / 1000).toFixed(1)) : 0;

      this._lastStats = {
        footprintM2: Math.round(footprintM2),
        usableM2: Math.round(usableM2),
        panelCount,
        systemKw,
      };

      const summaryLine = `${panelCount} panels (${systemKw.toFixed(1)} kW) · ${Math.round(footprintM2)} m² footprint (${Math.round(usableM2)} m² usable)`;
      if (this._liveStatsEl) this._liveStatsEl.textContent = summaryLine;
      if (this._panelStatsText) this._panelStatsText.textContent = `${panelCount} panels · ${systemKw.toFixed(1)} kW (${Math.round(footprintM2)} m² roof)`;
      if (this._panelSummary) this._panelSummary.classList.remove("hidden");
      if (this._drawBtn) this._drawBtn.classList.add("hidden");

      if (panelCount > 0 && this.onCapacityChange) {
        clearTimeout(this._updateTimer);
        this._updateTimer = setTimeout(() => {
          this.onCapacityChange(Math.max(0.5, systemKw));
        }, 350);
      }
    }

    /**
     * Pack ~1.75 m^2 (1.72 x 1.02 m) rectangles aligned to the polygon's longest edge,
     * keeping only rectangles completely inside the polygon up to the 65% usable cap.
     */
    _packPanelsAligned(polygonFeature, usableM2) {
      const ring = polygonFeature.geometry.coordinates[0];
      if (!ring || ring.length < 4) return { features: [] };

      const centroid = global.turf.centroid(polygonFeature).geometry.coordinates;
      const cLon = centroid[0];
      const cLat = centroid[1];
      const mPerLat = 111320;
      const mPerLon = 111320 * Math.cos((cLat * Math.PI) / 180);

      const toMeters = ([lon, lat]) => [(lon - cLon) * mPerLon, (lat - cLat) * mPerLat];
      const toLonLat = (x, y) => [cLon + x / mPerLon, cLat + y / mPerLat];

      const pts = ring.map(toMeters);

      // Find longest edge to determine roof alignment angle
      let maxLen2 = -1;
      let bestAngle = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const dx = pts[i + 1][0] - pts[i][0];
        const dy = pts[i + 1][1] - pts[i][1];
        const len2 = dx * dx + dy * dy;
        if (len2 > maxLen2) {
          maxLen2 = len2;
          bestAngle = Math.atan2(dy, dx);
        }
      }

      const cosA = Math.cos(-bestAngle);
      const sinA = Math.sin(-bestAngle);
      const rot = ([x, y]) => [x * cosA - y * sinA, x * sinA + y * cosA];
      const unrot = (u, v) => [u * cosA + v * sinA, -u * sinA + v * cosA];

      const rotRing = pts.map(rot);
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      for (const [u, v] of rotRing) {
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }

      const tryPack = (pw, ph) => {
        const stepU = pw + PANEL_GAP_M;
        const stepV = ph + PANEL_GAP_M;
        const candidates = [];
        const maxGridSteps = 120; // safety bound for giant polygons

        const cols = Math.min(maxGridSteps, Math.floor((uMax - uMin) / stepU) + 1);
        const rows = Math.min(maxGridSteps, Math.floor((vMax - vMin) / stepV) + 1);

        // Center grid nicely inside bounding box
        const usedU = cols > 0 ? (cols - 1) * stepU + pw : 0;
        const usedV = rows > 0 ? (rows - 1) * stepV + ph : 0;
        const startU = uMin + Math.max(0, (uMax - uMin - usedU) / 2);
        const startV = vMin + Math.max(0, (vMax - vMin - usedV) / 2);

        for (let r = 0; r < rows; r++) {
          const v0 = startV + r * stepV;
          const v1 = v0 + ph;
          const vm = (v0 + v1) * 0.5;
          for (let c = 0; c < cols; c++) {
            const u0 = startU + c * stepU;
            const u1 = u0 + pw;
            const um = (u0 + u1) * 0.5;

            // Fast 9-point prefilter in rotated space before Turf booleanContains
            if (
              !pointInRing(um, vm, rotRing) ||
              !pointInRing(u0, v0, rotRing) ||
              !pointInRing(u1, v0, rotRing) ||
              !pointInRing(u1, v1, rotRing) ||
              !pointInRing(u0, v1, rotRing)
            ) {
              continue;
            }

            const corners = [
              toLonLat(...unrot(u0, v0)),
              toLonLat(...unrot(u1, v0)),
              toLonLat(...unrot(u1, v1)),
              toLonLat(...unrot(u0, v1)),
            ];
            corners.push(corners[0]);
            const rectPoly = global.turf.polygon([corners]);

            if (global.turf.booleanContains(polygonFeature, rectPoly)) {
              const dist2 = um * um + vm * vm;
              candidates.push({ rectPoly, dist2 });
            }
          }
        }
        return candidates;
      };

      // Try landscape (1.72 x 1.02) and portrait (1.02 x 1.72) aligned to longest edge
      const land = tryPack(1.72, 1.02);
      const port = tryPack(1.02, 1.72);
      let best = land.length >= port.length ? land : port;

      // Respect 65% usable area allowance (vents, edges, chimneys)
      const maxUsablePanels = Math.max(0, Math.floor(usableM2 / PANEL_AREA_M2));
      if (best.length > maxUsablePanels) {
        best.sort((a, b) => a.dist2 - b.dist2);
        best = best.slice(0, maxUsablePanels);
      }

      return { features: best.map((item) => item.rectPoly) };
    }

    _setPanelsGeoJSON(features) {
      if (!this.map) return;
      const src = this.map.getSource("ecogrid-roof-panels");
      if (src) {
        src.setData({ type: "FeatureCollection", features });
      }
    }
  }

  global.EcoRoofTool = EcoRoofTool;
})(window);
