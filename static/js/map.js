/**
 * static/js/map.js
 * Main observatory controller for EcoGrid Solar Observatory (MapLibre GL JS).
 *
 * Implements:
 *   - Quiet dark basemap + English-only zoom-tiered label decluttering
 *   - GPU SolarHeatmapLayer + optional Isolines & Day/Night Terminator (OFF by default)
 *   - Brand + Live/Waking/Offline Status Pill with hover/tap popover
 *   - Compact Place Readout Card (hover + selection states)
 *   - Vertical Lens Dock + Top-Right Saved Locations popover + Zoom controls
 *   - Circular Sun Dial + Compact Horizontal Legend
 *   - Floating Click Panel (desktop 380px bottom-right, mobile peek/expanded sheet)
 *   - Full Lucide icon set via EcoIcons (zero emojis)
 */

const MAP_CENTER = [-22.0, 20.0];
const MAP_ZOOM   = 2.15;
const API_BASE   = "/api";
const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/dark";

let _map              = null;
let _heatmap          = null;
let _usEnergy         = null;
let _timeline         = null;
let _roofTool         = null;
let _compare          = null;
let _activeMarker     = null;
let _activePopup      = null;
let _selectedLat      = null;
let _selectedLon      = null;
let _selectedName     = null;
let _latestAnnualAc   = null;
let _latestMonthlyAc  = null;
let _latestSolrad     = null;
let _customRateCents  = null;
let _urlSyncTimer     = null;
let _restoringFromUrl = false;
let _tiltDeg          = 20;
let _azimuthDeg       = 180;
let _orientTimer      = null;
let _lastAnnualKwh    = 0;
let _lastScore        = 0;
let _lastReadoutVal   = null;
let _annualAnimId     = null;
let _scoreAnimId      = null;
let _hoverRaf         = null;
let _lastMouseEvt     = null;
let _hoverActive      = false;
let _lastTipKey       = "";
let _showTerminator   = false; // OFF by default on load
let _terminatorTimer  = null;
let _isGlobeProjection = true; // 3D Globe active by default in MapLibre v5

// Status & health check tracking
let _statusState       = "waking"; // "live" | "waking" | "offline"
let _lastSuccessTs     = null;
let _pendingRequests   = 0;
let _wakingTimer       = null;
let _popoverHoverTimer = null;

/* ============================================================
   Icons Bootstrap (Lucide SVG via EcoIcons)
   ============================================================ */
function mountStaticIcons() {
  if (!window.EcoIcons) return;
  const setHtml = (id, name, size) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = window.EcoIcons.svg(name, size);
  };
  setHtml("brand-icon", "observatory", 20);
  setHtml("search-btn-icon", "search", 16);
  setHtml("btn-search-clear", "close", 13);
  setHtml("readout-chip-icon", "calendar", 12);
  setHtml("saved-btn-icon", "bookmark", 18);
  setHtml("btn-close-saved-popover", "close", 14);
  setHtml("icon-contours", "isolines", 18);
  setHtml("icon-globe", "globe", 18);
  setHtml("icon-terminator", "terminator", 18);
  setHtml("icon-copy-dock", "link", 18);
  setHtml("compare-btn-icon", "compare", 18);
  setHtml("pin-compare-icon", "pin", 12);
  setHtml("copy-link-icon", "link", 12);
  setHtml("btn-close-compare", "close", 16);
  setHtml("btn-collapse-panel", "chevron-down", 16);
  setHtml("btn-close-card", "close", 16);
  setHtml("retry-btn-icon", "refresh", 14);
  setHtml("roof-btn-icon", "roof", 14);
  setHtml("roof-undo-icon", "undo", 14);
  setHtml("roof-redo-icon", "redo", 14);
  setHtml("roof-clear-icon", "trash", 14);
  setHtml("roof-cancel-icon", "close", 14);
  setHtml("roof-done-icon", "check", 14);
  setHtml("roof-delete-pt-icon", "trash", 14);
  setHtml("savings-info-icon", "info", 12);
  setHtml("co2-leaf-icon", "leaf", 14);
  setHtml("export-site-icon", "download", 12);
  setHtml("export-cmp-icon", "download", 12);
  setHtml("export-saved-icon", "download", 12);
  setHtml("import-saved-icon", "upload", 12);
  setHtml("save-btn-icon", "save", 14);
  setHtml("more-chevron", "chevron-down", 14);
}

/* ============================================================
   Build Quiet Desaturated Dark Basemap + English Decluttered Labels
   ============================================================ */
async function buildQuietBaseStyle() {
  try {
    const res = await fetch(BASEMAP_STYLE_URL);
    if (!res.ok) throw new Error(`Style HTTP ${res.status}`);
    const style = await res.json();

    const englishTextExpr = [
      "coalesce",
      ["get", "name:en"],
      ["get", "name:latin"],
      ["get", "name"],
    ];

    for (const layer of style.layers) {
      const id = layer.id || "";
      const paint = layer.paint || (layer.paint = {});
      const layout = layer.layout || (layer.layout = {});

      if (id === "background") {
        paint["background-color"] = "#0c0f17";
      } else if (id === "water") {
        paint["fill-color"] = "#050914";
      } else if (id.startsWith("landcover_") || id.startsWith("landuse_")) {
        paint["fill-color"] = "#10141e";
        paint["fill-opacity"] = 0.35;
      } else if (id === "waterway") {
        paint["line-color"] = "#0b1322";
        paint["line-opacity"] = 0.4;
      } else if (id === "building") {
        paint["fill-color"] = "#141923";
        paint["fill-opacity"] = 0.4;
      } else if (
        id.startsWith("highway_") ||
        id.startsWith("aeroway") ||
        id.startsWith("railway") ||
        id.startsWith("road_")
      ) {
        if (layer.type === "line") {
          paint["line-color"] = "#1a202f";
          paint["line-opacity"] = 0.36;
        } else if (layer.type === "fill") {
          paint["fill-color"] = "#141925";
        } else if (layer.type === "symbol") {
          layer.minzoom = Math.max(layer.minzoom || 0, 11);
        }
      } else if (id === "boundary_state") {
        paint["line-color"] = "rgba(255, 255, 255, 0.10)";
        layer.minzoom = 4;
      } else if (id.startsWith("boundary_country")) {
        paint["line-color"] = "rgba(255, 255, 255, 0.22)";
      } else if (id === "water_name") {
        layout["text-field"] = englishTextExpr;
        paint["text-color"] = "rgba(255, 255, 255, 0.34)";
        paint["text-halo-color"] = "rgba(8, 10, 18, 0.65)";
        paint["text-halo-width"] = 0.9;
      } else if (id.startsWith("place_")) {
        layout["text-field"] = englishTextExpr;
        paint["text-color"] = "rgba(255, 255, 255, 0.55)";
        paint["text-halo-color"] = "rgba(8, 10, 18, 0.75)";
        paint["text-halo-width"] = 1.0;

        if (id.startsWith("place_country")) {
          layout["text-letter-spacing"] = 0.14;
          layout["text-size"] = ["interpolate", ["linear"], ["zoom"], 1, 10, 5, 13];
          layer.minzoom = 1;
        } else if (id === "place_city_large" || id === "place_city") {
          layout["text-size"] = ["interpolate", ["linear"], ["zoom"], 4, 10, 8, 13];
          layer.minzoom = 4;
        } else if (id === "place_state") {
          layout["text-size"] = 10;
          layer.minzoom = 6;
        } else if (id === "place_town") {
          layer.minzoom = 7;
        } else {
          // place_village, place_suburb, place_other
          layer.minzoom = 10;
        }
      }
    }

    const wnIdx = style.layers.findIndex((l) => l.id === "water_name");
    const bIdx = style.layers.findIndex((l) => l.id === "boundary_state");
    if (wnIdx !== -1 && bIdx !== -1 && wnIdx < bIdx) {
      const [wnLayer] = style.layers.splice(wnIdx, 1);
      style.layers.splice(bIdx, 0, wnLayer);
    }

    const insertAt = style.layers.findIndex((l) => l.id === "boundary_state");
    const coastlineLayer = {
      id: "ecogrid-coastline",
      type: "line",
      source: "openmaptiles",
      "source-layer": "water",
      paint: {
        "line-color": "rgba(215, 228, 255, 0.28)",
        "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.7, 6, 1.0, 12, 1.2],
      },
    };
    if (insertAt !== -1) {
      style.layers.splice(insertAt, 0, coastlineLayer);
    } else {
      style.layers.push(coastlineLayer);
    }

    return {
      ...style,
      projection: { type: _isGlobeProjection ? "globe" : "mercator" },
      sky: {
        "sky-color": "rgba(4, 7, 16, 0)",
        "horizon-color": "#4f8eff",
        "fog-color": "#1a3c85",
        "sky-horizon-blend": 0.42,
        "atmosphere-blend": [
          "interpolate",
          ["linear"],
          ["zoom"],
          0, 1,
          5.2, 0.95,
          7.2, 0,
        ],
      },
    };
  } catch (err) {
    console.warn("Falling back to default style URL:", err);
    return BASEMAP_STYLE_URL;
  }
}

/* ============================================================
   Initialise MapLibre GL v5 (3D Globe), WebGL Heatmap & Sun Dial
   ============================================================ */
async function initAtlas() {
  const urlState = parseInitialUrlState();
  _isGlobeProjection = urlState.proj !== "flat";

  const quietStyle = await buildQuietBaseStyle();
  const isMobileInit = window.innerWidth <= 768;

  _map = new maplibregl.Map({
    container: "map",
    style: quietStyle,
    center: MAP_CENTER,
    zoom: isMobileInit ? 1.6 : MAP_ZOOM,
    minZoom: _isGlobeProjection ? 0.9 : 1.35,
    maxZoom: 18,
    maxTileCacheSize: 120,
    renderWorldCopies: !_isGlobeProjection,
    pitchWithRotate: true,
    dragRotate: true,
    attributionControl: true,
  });

  // Zoom controls on right side below Saved button, away from bottom-left Sun Dial
  _map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  _usEnergy = window.EcoUsEnergy ? new window.EcoUsEnergy() : null;

  _heatmap = new SolarHeatmapLayer({
    layerId: urlState.layerId,
    monthFloat: urlState.monthIdx,
    showContours: true,
    usEnergy: _usEnergy,
  });

  _map.on("load", () => {
    const beforeId = _map.getLayer("ecogrid-coastline")
      ? "ecogrid-coastline"
      : _map.getLayer("boundary_state")
      ? "boundary_state"
      : undefined;
    initGraticuleLayer(beforeId);
    _map.addLayer(_heatmap, beforeId);
    initTerminatorLayers(beforeId);
    initUsStateLinesLayer();
    if (_roofTool) _roofTool.initOnMapLoad();
    initIdleGlobeSpin();
  });

  if (window.EcoRoofTool) {
    _roofTool = new window.EcoRoofTool({
      map: _map,
      heatmapLayer: _heatmap,
      getPinCoords: () =>
        _selectedLat !== null && _selectedLon !== null
          ? { lat: _selectedLat, lon: _selectedLon }
          : null,
      onCapacityChange: (newKw) => {
        const capInput = document.getElementById("system-capacity");
        if (capInput) capInput.value = String(newKw);
        scheduleUrlSync();
        if (_selectedLat !== null && _selectedLon !== null) {
          fetchAndRenderEstimate(_selectedLat, _selectedLon, _selectedName, { silentLoad: true });
        }
      },
    });
  }

  initLensDock();
  syncLayerDockUI(urlState.layerId);
  updateLegend(urlState.layerId);

  _timeline = new AtlasSunDial({
    initialMonth: urlState.monthIdx,
    onChange: (monthFloat) => {
      if (_heatmap) _heatmap.setMonthFloat(monthFloat);
      refreshPlaceReadout();
      refreshClimateSnapshot();
      const activeIdx = Math.round(monthFloat) % 12;
      if (typeof highlightChartMonth === "function") {
        highlightChartMonth(activeIdx);
      }
      if (window.EcoSunTab) {
        window.EcoSunTab.highlightMonth(activeIdx);
      }
      scheduleUrlSync();
    },
  });

  loadHeatmapGrid();
  loadUsEnergyData();

  _map.on("mousemove", onMapMouseMove);
  _map.getCanvas().addEventListener("mouseleave", () => {
    _hoverActive = false;
    _lastMouseEvt = null;
    refreshPlaceReadout();
  });
  _map.on("click", onMapClick);

  initStatusPopover();
  initSavedPopover();
  initClickPanelControls();
  initPanelTabs();
  initOrientationControls();
  initSavingsControls();
  initEconomicsControls();
  initUnitsControl();
  initExportControls();
  initCompareAndShareControls();

  if (window.AtlasPlaceSearch) {
    new window.AtlasPlaceSearch({
      onSelect: (item) => {
        selectPointOnMap(item.lat, item.lon, item.name, 9.5);
      },
    });
  }

  if (urlState.hasPlace) {
    restorePlaceFromUrl(urlState);
  }
}

/* ============================================================
   Status Pill State Machine (Live / Waking up / Offline)
   ============================================================ */
function setStatusState(state, message = "") {
  _statusState = state;
  const pill = document.getElementById("status-pill");
  const label = document.getElementById("status-label");
  const text = document.getElementById("popover-status-text");

  if (pill) {
    pill.classList.remove("state-live", "state-waking", "state-offline");
    pill.classList.add(`state-${state}`);
  }
  if (label) {
    label.textContent =
      state === "live" ? "Live" : state === "waking" ? "Waking up" : "Offline";
  }
  if (text) {
    if (message) {
      text.textContent = message;
    } else if (state === "live") {
      text.textContent = "All solar estimation and climate services are connected.";
    } else if (state === "waking") {
      text.textContent = "Server is waking up. Requests may take a few seconds.";
    } else {
      text.textContent = "Connection interrupted. Saved map layers remain available.";
    }
  }
  if (state === "live") {
    _lastSuccessTs = Date.now();
    updateRelativeTimeLabel();
  }
}

function updateRelativeTimeLabel() {
  const el = document.getElementById("popover-last-updated");
  if (!el) return;
  if (!_lastSuccessTs) {
    el.textContent = "pending";
    return;
  }
  const sec = Math.max(0, Math.floor((Date.now() - _lastSuccessTs) / 1000));
  if (sec < 5) el.textContent = "just now";
  else if (sec < 60) el.textContent = `${sec}s ago`;
  else el.textContent = `${Math.floor(sec / 60)}m ago`;
}

async function trackedApiFetch(url, options = {}) {
  _pendingRequests++;
  if (!_wakingTimer && _statusState !== "offline") {
    _wakingTimer = setTimeout(() => {
      if (_pendingRequests > 0) setStatusState("waking");
    }, 3000);
  }

  try {
    const res = await fetch(url, options);
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      setStatusState("waking", "Backend is warming up. Please wait a moment.");
    } else if (!res.ok) {
      setStatusState("offline");
    } else {
      setStatusState("live");
    }
    return res;
  } catch (err) {
    setStatusState("offline");
    checkHealthLight();
    throw err;
  } finally {
    _pendingRequests = Math.max(0, _pendingRequests - 1);
    if (_pendingRequests === 0 && _wakingTimer) {
      clearTimeout(_wakingTimer);
      _wakingTimer = null;
    }
  }
}

async function checkHealthLight() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    if (res.ok) {
      setStatusState(
        "live",
        data.mode === "live"
          ? "Connected to live NREL PVWatts v8 and local climate grid."
          : "Server online using local solar simulator and NASA POWER grid."
      );
    } else {
      setStatusState("waking");
    }
  } catch {
    setStatusState("offline");
  }
}

function initStatusPopover() {
  const wrap = document.getElementById("status-wrap");
  const pill = document.getElementById("status-pill");
  const pop  = document.getElementById("status-popover");
  if (!wrap || !pill || !pop) return;

  let pinnedOpen = false;
  let suppressHoverUntilLeave = false;

  const setOpen = (open) => {
    pop.classList.toggle("hidden", !open);
    pill.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) updateRelativeTimeLabel();
  };

  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    pinnedOpen = !pinnedOpen;
    if (pinnedOpen) {
      suppressHoverUntilLeave = false;
      setOpen(true);
    } else {
      suppressHoverUntilLeave = true;
      setOpen(false);
    }
  });

  wrap.addEventListener("mouseenter", () => {
    clearTimeout(_popoverHoverTimer);
    if (!suppressHoverUntilLeave) setOpen(true);
  });
  wrap.addEventListener("mouseleave", () => {
    suppressHoverUntilLeave = false;
    if (pinnedOpen) return;
    _popoverHoverTimer = setTimeout(() => {
      if (!pinnedOpen) setOpen(false);
    }, 160);
  });

  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target)) {
      pinnedOpen = false;
      setOpen(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      pinnedOpen = false;
      setOpen(false);
    }
  });

  setInterval(updateRelativeTimeLabel, 15000);
}

/* ============================================================
   Saved Locations Top-Right Popover
   ============================================================ */
function initSavedPopover() {
  const wrap     = document.getElementById("top-right-saved");
  const btn      = document.getElementById("btn-saved-toggle");
  const pop      = document.getElementById("saved-popover");
  const closeBtn = document.getElementById("btn-close-saved-popover");
  if (!wrap || !btn || !pop) return;

  const setOpen = (open) => {
    pop.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(pop.classList.contains("hidden"));
  });
  if (closeBtn) {
    closeBtn.addEventListener("click", () => setOpen(false));
  }
  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target)) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
}

function initGraticuleLayer(beforeId) {
  if (!_map || _map.getSource("ecogrid-graticule")) return;
  const features = [];
  for (let lon = -180; lon < 180; lon += 15) {
    const coords = [];
    for (let lat = -85; lat <= 85; lat += 5) coords.push([lon, lat]);
    features.push({
      type: "Feature",
      properties: { major: lon % 90 === 0 ? 1 : 0 },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const coords = [];
    for (let lon = -180; lon <= 180; lon += 5) coords.push([lon, lat]);
    features.push({
      type: "Feature",
      properties: { major: lat === 0 ? 1 : 0 },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  _map.addSource("ecogrid-graticule", {
    type: "geojson",
    data: { type: "FeatureCollection", features },
  });
  _map.addLayer(
    {
      id: "ecogrid-graticule-lines",
      type: "line",
      source: "ecogrid-graticule",
      paint: {
        "line-color": [
          "case",
          ["==", ["get", "major"], 1],
          "rgba(255, 184, 77, 0.12)",
          "rgba(190, 214, 255, 0.065)",
        ],
        "line-width": ["case", ["==", ["get", "major"], 1], 0.9, 0.6],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 1.0, 1.0, 4.5, 0.5, 5.8, 0.0],
      },
    },
    beforeId
  );
}

function initIdleGlobeSpin() {
  if (!_map) return;
  const reducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion || window.location.search.includes("lat=")) return;

  let spinning = true;
  let rafId = null;
  let lastT = performance.now();

  const stopSpin = () => {
    if (!spinning) return;
    spinning = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  };

  ["mousedown", "touchstart", "wheel", "dragstart", "click"].forEach((ev) => {
    _map.on(ev, stopSpin);
  });
  const searchIn = document.getElementById("place-search-input");
  if (searchIn) searchIn.addEventListener("focus", stopSpin);

  const step = (now) => {
    if (!spinning || !_map) return;
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (
      _isGlobeProjection &&
      _heatmap &&
      _heatmap.isReady() &&
      _map.loaded() &&
      !_hoverActive &&
      _map.getZoom() < 3.6 &&
      !document.body.classList.contains("card-open")
    ) {
      const c = _map.getCenter();
      _map.setCenter([c.lng + 3.0 * dt, c.lat]);
    }
    rafId = requestAnimationFrame(step);
  };
  setTimeout(() => {
    if (spinning) {
      lastT = performance.now();
      rafId = requestAnimationFrame(step);
    }
  }, 900);
}

/* ============================================================
   Live Day/Night Terminator (OFF by default)
   ============================================================ */
function initTerminatorLayers(beforeId) {
  if (!window.SolarTerminator || !_map) return;

  _map.addSource("ecogrid-terminator", {
    type: "geojson",
    data: window.SolarTerminator.buildGeoJSON(new Date()),
  });

  const initialVis = _showTerminator ? "visible" : "none";

  _map.addLayer(
    {
      id: "ecogrid-terminator-night",
      type: "fill",
      source: "ecogrid-terminator",
      layout: { visibility: initialVis },
      filter: ["==", ["get", "kind"], "night"],
      paint: { "fill-color": "#02040d", "fill-opacity": 0.48 },
    },
    beforeId
  );

  _map.addLayer(
    {
      id: "ecogrid-terminator-line",
      type: "line",
      source: "ecogrid-terminator",
      layout: { visibility: initialVis },
      filter: ["==", ["get", "kind"], "twilight"],
      paint: { "line-color": "rgba(255, 178, 72, 0.44)", "line-width": 1.6 },
    },
    beforeId
  );

  _map.addLayer({
    id: "ecogrid-subsolar-glow",
    type: "circle",
    source: "ecogrid-terminator",
    layout: { visibility: initialVis },
    filter: ["==", ["get", "kind"], "subsolar"],
    paint: {
      "circle-radius": 24,
      "circle-color": "#FFB84D",
      "circle-opacity": 0.28,
      "circle-blur": 0.88,
    },
  });

  _map.addLayer({
    id: "ecogrid-subsolar-core",
    type: "circle",
    source: "ecogrid-terminator",
    layout: { visibility: initialVis },
    filter: ["==", ["get", "kind"], "subsolar"],
    paint: {
      "circle-radius": 5,
      "circle-color": "#FFF6D6",
      "circle-stroke-color": "#FFB84D",
      "circle-stroke-width": 2,
    },
  });

  if (_terminatorTimer) clearInterval(_terminatorTimer);
  _terminatorTimer = setInterval(() => {
    const src = _map && _map.getSource("ecogrid-terminator");
    if (src && _showTerminator) src.setData(window.SolarTerminator.buildGeoJSON(new Date()));
  }, 60000);
}

function setTerminatorVisible(visible) {
  _showTerminator = Boolean(visible);
  const vis = _showTerminator ? "visible" : "none";
  ["ecogrid-terminator-night", "ecogrid-terminator-line", "ecogrid-subsolar-glow", "ecogrid-subsolar-core"].forEach((layerId) => {
    if (_map && _map.getLayer(layerId)) {
      _map.setLayoutProperty(layerId, "visibility", vis);
    }
  });
  if (_showTerminator && _map && _map.getSource("ecogrid-terminator")) {
    _map.getSource("ecogrid-terminator").setData(window.SolarTerminator.buildGeoJSON(new Date()));
  }
}

async function loadHeatmapGrid() {
  const loader = document.getElementById("atlas-loading");
  try {
    await _heatmap.loadData("/data/solar-grid.json?v=snow");
    if (loader) loader.classList.add("hidden");
    refreshPlaceReadout();
    refreshClimateSnapshot();
  } catch (err) {
    console.error("Failed to load solar grid:", err);
    if (loader) {
      loader.innerHTML = "<span>Could not load climate map</span>";
    }
    showToast("Could not load heat map grid", "error");
  }
}

function initUsStateLinesLayer() {
  if (!_map || _map.getSource("ecogrid-us-states")) return;
  const emptyGeo = { type: "FeatureCollection", features: [] };
  const geoData = _usEnergy && _usEnergy.isReady() ? _usEnergy.getGeoJSON() : emptyGeo;

  _map.addSource("ecogrid-us-states", {
    type: "geojson",
    data: geoData,
  });

  const activeLayer = window.AtlasLayers ? window.AtlasLayers.get(_heatmap.getLayerId()) : null;
  const vis = activeLayer && activeLayer.usOnly ? "visible" : "none";

  _map.addLayer({
    id: "ecogrid-us-state-lines",
    type: "line",
    source: "ecogrid-us-states",
    layout: { visibility: vis },
    paint: {
      "line-color": "rgba(244, 241, 234, 0.28)",
      "line-width": 1,
    },
  });
}

async function loadUsEnergyData() {
  if (!_usEnergy) return;
  try {
    await _usEnergy.load();
    if (_heatmap) _heatmap.setUsEnergy(_usEnergy);
    if (_map && _map.getSource("ecogrid-us-states") && _usEnergy.getGeoJSON()) {
      _map.getSource("ecogrid-us-states").setData(_usEnergy.getGeoJSON());
    }
    refreshPlaceReadout();
    refreshUsSavingsAndMix();
  } catch (err) {
    console.error("Failed to load US EIA energy data:", err);
  }
}

/* ============================================================
   Vertical Lens Dock & Dynamic Legend
   ============================================================ */
function initLensDock() {
  const container = document.getElementById("layer-buttons");
  if (!container || !window.AtlasLayers) return;

  container.innerHTML = "";
  const layers = window.AtlasLayers.list();

  layers.forEach((layer, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `lens-btn${idx === 0 ? " active" : ""}`;
    btn.dataset.layerId = layer.id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
    btn.setAttribute("aria-label", layer.label);
    btn.title = `${layer.label} — ${layer.tooltip}`;

    const iconMarkup = window.EcoIcons
      ? window.EcoIcons.svg(layer.icon, 18)
      : layer.shortLabel;
    btn.innerHTML = `<span class="lens-circle">${iconMarkup}</span>`;

    btn.addEventListener("click", () => selectLayer(layer.id));
    container.appendChild(btn);
  });

  const contourBtn = document.getElementById("btn-toggle-contours");
  if (contourBtn) {
    contourBtn.addEventListener("click", () => {
      const next = !_heatmap.getShowContours();
      _heatmap.setShowContours(next);
      contourBtn.classList.toggle("active", next);
      contourBtn.setAttribute("aria-pressed", next ? "true" : "false");
    });
  }

  const termBtn = document.getElementById("btn-toggle-terminator");
  if (termBtn) {
    termBtn.addEventListener("click", () => {
      const next = !_showTerminator;
      setTerminatorVisible(next);
      termBtn.classList.toggle("active", next);
      termBtn.setAttribute("aria-pressed", next ? "true" : "false");
    });
  }

  const globeBtn = document.getElementById("btn-toggle-globe");
  if (globeBtn) {
    const syncGlobeUI = () => {
      globeBtn.classList.toggle("active", _isGlobeProjection);
      globeBtn.setAttribute("aria-pressed", _isGlobeProjection ? "true" : "false");
      globeBtn.title = _isGlobeProjection
        ? "Projection: 3D Globe — click to switch to Flat Map"
        : "Projection: Flat Map — click to switch to 3D Globe";
    };
    syncGlobeUI();
    globeBtn.addEventListener("click", () => {
      _isGlobeProjection = !_isGlobeProjection;
      if (_map && typeof _map.setProjection === "function") {
        _map.setProjection({ type: _isGlobeProjection ? "globe" : "mercator" });
        if (typeof _map.setMinZoom === "function") {
          _map.setMinZoom(_isGlobeProjection ? 0.9 : 1.35);
        }
        if (typeof _map.setRenderWorldCopies === "function") {
          _map.setRenderWorldCopies(!_isGlobeProjection);
        }
        if (_isGlobeProjection) {
          _map.easeTo({ pitch: 0, bearing: 0, duration: 400 });
        } else if (_map.getZoom() < 1.55) {
          _map.easeTo({ zoom: 1.75, duration: 400 });
        }
      }
      syncGlobeUI();
      scheduleUrlSync();
      showToast(_isGlobeProjection ? "Switched to 3D Globe" : "Switched to Flat Map", "info");
    });
  }

  // Adaptive vertical scroll fade for the lens dock when viewport height is tight
  const dock = document.getElementById("lens-dock");
  if (dock) {
    const updateDockFade = () => {
      const canScroll = dock.scrollHeight > dock.clientHeight + 2;
      dock.classList.toggle("fade-top", canScroll && dock.scrollTop > 4);
      dock.classList.toggle(
        "fade-bottom",
        canScroll && dock.scrollTop + dock.clientHeight < dock.scrollHeight - 4
      );
    };
    dock.addEventListener("scroll", updateDockFade, { passive: true });
    window.addEventListener("resize", updateDockFade, { passive: true });
    requestAnimationFrame(updateDockFade);
  }
}

function syncLayerDockUI(layerId) {
  document.querySelectorAll("#layer-buttons .lens-btn").forEach((btn) => {
    const active = btn.dataset.layerId === layerId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function selectLayer(layerId) {
  const layer = window.AtlasLayers.get(layerId);
  if (!layer) return;

  syncLayerDockUI(layer.id);
  updateLegend(layer.id);
  if (_heatmap) _heatmap.setLayer(layer.id);
  if (_map && _map.getLayer("ecogrid-us-state-lines")) {
    _map.setLayoutProperty(
      "ecogrid-us-state-lines",
      "visibility",
      layer.usOnly ? "visible" : "none"
    );
  }
  _lastTipKey = "";
  refreshPlaceReadout();
  scheduleUrlSync();
}

function updateLegend(layerId) {
  const layer = window.AtlasLayers.get(layerId);
  if (!layer) return;

  const titleEl = document.getElementById("legend-title");
  const unitEl  = document.getElementById("legend-unit");
  const barEl   = document.getElementById("legend-bar");
  const ticksEl = document.getElementById("legend-ticks");

  if (titleEl) titleEl.textContent = layer.label;
  if (unitEl)  unitEl.textContent  = typeof layer.displayUnit === "function" ? layer.displayUnit() : layer.unit;
  if (barEl)   barEl.style.background = layer.cssGradient;
  if (ticksEl) {
    const ticks = typeof layer.displayLegendTicks === "function"
      ? layer.displayLegendTicks()
      : (layer.legendTicks || []).map((t) => t.label);
    ticksEl.innerHTML = ticks.map((lbl) => `<span>${lbl}</span>`).join("");
  }
}

/* ============================================================
   Compact Place Readout Card (Hover & Selection)
   ============================================================ */
function buildPercentileCopy(layerId, pct, rawVal = null) {
  if (pct === null || pct === undefined) return "";
  if (layerId === "irradiance") {
    return pct >= 50
      ? `Sunnier than ${pct}% of places`
      : `Darker than ${100 - pct}% of places`;
  }
  if (layerId === "cloud") {
    return pct >= 50
      ? `Cloudier than ${pct}% of places`
      : `Clearer than ${100 - pct}% of places`;
  }
  if (layerId === "temp") {
    return pct >= 50
      ? `Warmer than ${pct}% of places`
      : `Cooler than ${100 - pct}% of places`;
  }
  if (layerId === "snow") {
    if (rawVal !== null && rawVal < 0.05) return "Little to no snow this month";
    return pct >= 50
      ? `More snow than ${pct}% of places`
      : `Less snow than ${100 - pct}% of places`;
  }
  if (layerId === "price") {
    return pct >= 50
      ? `Higher rate than ${pct}% of US states`
      : `Lower rate than ${100 - pct}% of US states`;
  }
  if (layerId === "clean_grid") {
    return `Cleaner than ${pct}% of US states`;
  }
  return `Higher than ${pct}% of places`;
}

function onMapMouseMove(e) {
  _lastMouseEvt = e;
  if (_hoverRaf) return;
  _hoverRaf = requestAnimationFrame(() => {
    _hoverRaf = null;
    handleHoverEvent(_lastMouseEvt);
  });
}

function isPointOnEarthSurface(e) {
  if (!e || !e.lngLat || !e.point || !_map) return false;
  if (!_isGlobeProjection) return true;
  const { lat, lng } = e.lngLat;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const proj = _map.project(e.lngLat);
  const dx = proj.x - e.point.x;
  const dy = proj.y - e.point.y;
  // In 3D Globe mode, points in outer space clamp e.lngLat to the horizon rim,
  // so re-projecting e.lngLat lands back on the globe edge instead of at e.point.
  return dx * dx + dy * dy <= 9.0;
}

function handleHoverEvent(e) {
  if (!e || !_heatmap || !_heatmap.isReady()) return;

  const origTarget = e.originalEvent && e.originalEvent.target;
  if (origTarget && origTarget.closest && origTarget.closest(".floating-panel, .maplibregl-ctrl")) {
    _hoverActive = false;
    _lastTipKey = "";
    refreshPlaceReadout();
    return;
  }

  if (!isPointOnEarthSurface(e)) {
    _hoverActive = false;
    _lastTipKey = "";
    if (_map && _map.getCanvas()) _map.getCanvas().style.cursor = "default";
    refreshPlaceReadout();
    return;
  }

  if (_map && _map.getCanvas()) _map.getCanvas().style.cursor = "";
  _hoverActive = true;
  const { lat, lng } = e.lngLat;
  const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180;
  const activeLayer = window.AtlasLayers.get(_heatmap.getLayerId());
  const shortMonth = _timeline.getShortMonthName();
  const key = `${activeLayer.id}|${shortMonth}|${lat.toFixed(1)}|${wrappedLng.toFixed(1)}`;
  if (key === _lastTipKey) return;
  _lastTipKey = key;

  renderPlaceReadout(lat, wrappedLng, null, false);
}

function refreshPlaceReadout() {
  if (!_heatmap || !_heatmap.isReady()) return;
  if (_hoverActive && _lastMouseEvt && _lastMouseEvt.lngLat) {
    const { lat, lng } = _lastMouseEvt.lngLat;
    const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180;
    renderPlaceReadout(lat, wrappedLng, null, false);
  } else if (_selectedLat !== null && _selectedLon !== null) {
    renderPlaceReadout(_selectedLat, _selectedLon, _selectedName, true);
  } else {
    const card = document.getElementById("place-readout");
    if (card) card.classList.add("idle");
  }
}

function renderPlaceReadout(lat, lon, customName, isSelectedState) {
  const card = document.getElementById("place-readout");
  if (!card || !_heatmap || !_heatmap.isReady() || !_timeline) return;

  const layer = window.AtlasLayers.get(_heatmap.getLayerId());
  const val = _heatmap.sampleFieldAt(lat, lon, layer.fieldIndex);
  const usState = layer.usOnly && _usEnergy && _usEnergy.isReady()
    ? _usEnergy.lookupAt(lat, lon)
    : null;
  const pct =
    layer.id === "clean_grid" && usState
      ? usState.clean_percentile
      : layer.id === "price" && usState
      ? usState.price_percentile
      : _heatmap.getPercentileRank(layer.fieldIndex, val);

  const basePlace =
    customName ||
    (window.EcoGazetteer
      ? window.EcoGazetteer.resolvePlaceLabel(lat, lon)
      : "Open ocean");
  const place =
    layer.usOnly && usState && !basePlace.toLowerCase().includes(usState.name.toLowerCase())
      ? basePlace === "United States" || basePlace === "North America"
        ? usState.name
        : `${basePlace} · ${usState.code}`
      : basePlace;
  const coordsText = window.EcoGazetteer
    ? window.EcoGazetteer.formatCoords(lat, lon)
    : `${lat.toFixed(1)}° ${lon.toFixed(1)}°`;

  const placeEl  = document.getElementById("readout-place");
  const coordEl  = document.getElementById("readout-coords");
  const valEl    = document.getElementById("readout-value");
  const unitEl   = document.getElementById("readout-unit");
  const chipEl   = document.getElementById("readout-chip-text");
  const fillEl   = document.getElementById("readout-pct-fill");
  const pctLblEl = document.getElementById("readout-pct-label");
  const expEl    = document.getElementById("readout-explanation");

  const hasVal = val !== null && val !== undefined && !Number.isNaN(val);
  if (placeEl) placeEl.textContent = place;
  if (coordEl) coordEl.textContent = coordsText;
  if (valEl) {
    valEl.textContent = hasVal
      ? typeof layer.formatNumber === "function"
        ? layer.formatNumber(val)
        : val.toFixed(layer.decimals)
      : "—";
    _lastReadoutVal = hasVal ? val : null;
  }
  if (unitEl) {
    unitEl.textContent = hasVal
      ? typeof layer.displayUnit === "function"
        ? layer.displayUnit()
        : layer.unit
      : "";
  }

  if (chipEl) {
    if (layer.usOnly) {
      chipEl.textContent = usState
        ? `${usState.name} · ${layer.label}`
        : `US only · ${layer.label}`;
    } else {
      chipEl.textContent = `${_timeline.getMonthName()} · ${layer.label}`;
    }
  }

  if (fillEl) {
    fillEl.style.width = hasVal ? `${Math.max(4, pct ?? 50)}%` : "0%";
  }
  if (pctLblEl) {
    if (layer.usOnly && !usState) {
      pctLblEl.textContent = "No data outside the US";
    } else {
      pctLblEl.textContent = buildPercentileCopy(layer.id, pct, val);
    }
  }

  if (expEl) {
    if (isSelectedState) {
      expEl.textContent = layer.tooltip;
      expEl.classList.remove("hidden");
    } else {
      expEl.classList.add("hidden");
    }
  }

  card.classList.remove("idle");
}

/* ============================================================
   Click Panel Controls (Collapse, Close, Esc, Mobile Drag Sheet)
   ============================================================ */
function initClickPanelControls() {
  const closeBtn    = document.getElementById("btn-close-card");
  const collapseBtn = document.getElementById("btn-collapse-panel");
  const retryBtn    = document.getElementById("btn-retry-estimate");
  const capInput    = document.getElementById("system-capacity");
  const handleBar   = document.getElementById("sheet-handle-bar");

  if (closeBtn) {
    closeBtn.addEventListener("click", () => setCardOpen(false));
  }

  if (collapseBtn) {
    collapseBtn.addEventListener("click", () => {
      const isMobile = window.innerWidth <= 768;
      if (isMobile) {
        const expanded = document.body.classList.toggle("sheet-expanded");
        collapseBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
        if (window.EcoIcons) {
          collapseBtn.innerHTML = window.EcoIcons.svg(
            expanded ? "chevron-down" : "chevron-up",
            16
          );
        }
      } else {
        const collapsed = document.body.classList.toggle("panel-collapsed");
        collapseBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
        if (window.EcoIcons) {
          collapseBtn.innerHTML = window.EcoIcons.svg(
            collapsed ? "chevron-up" : "chevron-down",
            16
          );
        }
      }
    });
  }

  if (handleBar) {
    let startY = 0;
    handleBar.addEventListener("pointerdown", (e) => {
      startY = e.clientY;
      handleBar.setPointerCapture(e.pointerId);
    });
    handleBar.addEventListener("pointerup", (e) => {
      const dy = e.clientY - startY;
      if (dy < -24) document.body.classList.add("sheet-expanded");
      else if (dy > 24) {
        if (document.body.classList.contains("sheet-expanded")) {
          document.body.classList.remove("sheet-expanded");
        } else {
          setCardOpen(false);
        }
      } else {
        document.body.classList.toggle("sheet-expanded");
      }
    });
  }

  if (retryBtn) {
    retryBtn.addEventListener("click", () => {
      if (_selectedLat !== null && _selectedLon !== null) {
        fetchAndRenderEstimate(_selectedLat, _selectedLon, _selectedName);
      }
    });
  }

  if (capInput) {
    capInput.addEventListener("change", () => {
      scheduleUrlSync();
      if (_selectedLat !== null && _selectedLon !== null) {
        fetchAndRenderEstimate(_selectedLat, _selectedLon, _selectedName);
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.body.classList.contains("card-open")) {
      if (_roofTool && _roofTool.isActive()) return;
      if (_compare && _compare.isOpen()) return;
      setCardOpen(false);
    }
  });
}

function setCardOpen(open) {
  if (open && _compare && _compare.isOpen()) {
    _compare.setOpen(false);
  }
  document.body.classList.toggle("card-open", open);
  if (open) {
    document.body.classList.remove("panel-collapsed");
  } else {
    document.body.classList.remove("sheet-expanded");
    if (_map) {
      _map.easeTo({
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        duration: 420,
      });
    }
  }
  const panel = document.getElementById("click-panel");
  if (panel) panel.setAttribute("aria-hidden", open ? "false" : "true");

  const collapseBtn = document.getElementById("btn-collapse-panel");
  if (collapseBtn && window.EcoIcons) {
    const isMobile = window.innerWidth <= 768;
    const expanded = isMobile ? document.body.classList.contains("sheet-expanded") : true;
    collapseBtn.innerHTML = window.EcoIcons.svg(
      expanded ? "chevron-down" : "chevron-up",
      16
    );
    collapseBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
  }
  if (!_restoringFromUrl) scheduleUrlSync();
}

function setPanelLoadingState(state, errMsg = "") {
  const skel    = document.getElementById("panel-skeleton");
  const errBox  = document.getElementById("panel-error");
  const content = document.getElementById("panel-content");
  const msgEl   = document.getElementById("panel-error-msg");

  if (skel)    skel.classList.toggle("hidden", state !== "loading");
  if (errBox)  errBox.classList.toggle("hidden", state !== "error");
  if (content) content.classList.toggle("hidden", state !== "ready");
  if (msgEl && errMsg) msgEl.textContent = errMsg;
}

/* ============================================================
   Panel Tabs (Production / Sun) & Tilt/Direction Controls
   ============================================================ */
function initPanelTabs() {
  const prodBtn = document.getElementById("tab-btn-production");
  const sunBtn  = document.getElementById("tab-btn-sun");
  const prodPane = document.getElementById("tab-panel-production");
  const sunPane  = document.getElementById("tab-panel-sun");
  if (!prodBtn || !sunBtn || !prodPane || !sunPane) return;

  const activate = (tab) => {
    const isSun = tab === "sun";
    prodBtn.classList.toggle("active", !isSun);
    sunBtn.classList.toggle("active", isSun);
    prodBtn.setAttribute("aria-selected", !isSun ? "true" : "false");
    sunBtn.setAttribute("aria-selected", isSun ? "true" : "false");
    prodPane.classList.toggle("hidden", isSun);
    sunPane.classList.toggle("hidden", !isSun);
    const scroller = document.getElementById("panel-scroll");
    if (scroller) scroller.scrollTop = 0;

    if (isSun && window.EcoSunTab && _selectedLat !== null && _selectedLon !== null) {
      const activeMonth = _timeline ? Math.round(_timeline.monthFloat) % 12 : 5;
      window.EcoSunTab.update(_selectedLat, _selectedLon, activeMonth);
    }
  };

  prodBtn.addEventListener("click", () => activate("production"));
  sunBtn.addEventListener("click", () => activate("sun"));
}

function formatAzimuthLabel(deg) {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round(((deg % 360) / 45)) % 8;
  return `${Math.round(deg)}° ${dirs[idx]}`;
}

function applyOrientationDefaults(lat) {
  const recommendedTilt = Math.max(10, Math.min(50, Math.round(Math.abs(lat))));
  _tiltDeg = recommendedTilt;
  _azimuthDeg = lat >= 0 ? 180 : 0;

  syncOrientationUI(recommendedTilt);
}

function syncOrientationUI(recommendedTilt = null) {
  const tiltSlider = document.getElementById("tilt-slider");
  const azSlider   = document.getElementById("azimuth-slider");
  const tiltLbl    = document.getElementById("tilt-value-label");
  const azLbl      = document.getElementById("azimuth-value-label");
  const hintEl     = document.getElementById("tilt-rule-hint");

  if (tiltSlider) tiltSlider.value = String(_tiltDeg);
  if (azSlider)   azSlider.value = String(_azimuthDeg);
  if (tiltLbl)    tiltLbl.textContent = `${_tiltDeg}°`;
  if (azLbl)      azLbl.textContent = formatAzimuthLabel(_azimuthDeg);

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    const target = Number(btn.dataset.az);
    btn.classList.toggle("active", Math.abs(target - _azimuthDeg) <= 10);
  });

  if (hintEl && recommendedTilt !== null) {
    hintEl.textContent = `Best fixed tilt here is about ${recommendedTilt}° (rule of thumb).`;
  }
}

function initOrientationControls() {
  const tiltSlider = document.getElementById("tilt-slider");
  const azSlider   = document.getElementById("azimuth-slider");

  const scheduleUpdate = () => {
    syncOrientationUI(null);
    scheduleUrlSync();
    if (_selectedLat === null || _selectedLon === null) return;
    clearTimeout(_orientTimer);
    _orientTimer = setTimeout(() => {
      fetchAndRenderEstimate(_selectedLat, _selectedLon, _selectedName, { silentLoad: true });
    }, 450);
  };

  if (tiltSlider) {
    tiltSlider.addEventListener("input", () => {
      _tiltDeg = Number(tiltSlider.value);
      scheduleUpdate();
    });
  }

  if (azSlider) {
    azSlider.addEventListener("input", () => {
      _azimuthDeg = Number(azSlider.value);
      scheduleUpdate();
    });
  }

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      _azimuthDeg = Number(btn.dataset.az);
      scheduleUpdate();
    });
  });
}

/* ============================================================
   Map Click / Search Selection -> Pan Pin Clear + Fetch PVWatts
   ============================================================ */
async function onMapClick(e) {
  if (_roofTool && _roofTool.isActive()) return;
  if (!isPointOnEarthSurface(e)) return;
  const { lat, lng } = e.lngLat;
  const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180;
  const name = window.EcoGazetteer
    ? window.EcoGazetteer.resolvePlaceLabel(lat, wrappedLng)
    : "Selected location";
  await selectPointOnMap(lat, wrappedLng, name, null);
}

async function selectPointOnMap(lat, lon, displayName, flyZoom = null, opts = {}) {
  const wrappedLng = ((((lon + 180) % 360) + 360) % 360) - 180;
  _selectedLat = lat;
  _selectedLon = wrappedLng;
  _selectedName = displayName || "Selected location";
  _customRateCents = null;
  const customRateEl = document.getElementById("custom-rate-input");
  const resetRateBtn = document.getElementById("btn-reset-rate");
  if (customRateEl) customRateEl.value = "";
  if (resetRateBtn) resetRateBtn.classList.add("hidden");

  _hoverActive = false;
  if (_roofTool) _roofTool.clearRoof();
  if (!opts.preserveOrientation) {
    applyOrientationDefaults(lat);
  } else {
    syncOrientationUI(Math.max(5, Math.min(55, Math.round(Math.abs(lat)))));
  }

  setCardOpen(true);
  updateCompareButtonsUI();
  const scroller = document.getElementById("panel-scroll");
  if (scroller) scroller.scrollTop = 0;
  setCoordDisplay(lat, wrappedLng, _selectedName);
  renderPlaceReadout(lat, wrappedLng, _selectedName, true);
  refreshClimateSnapshot();
  scheduleUrlSync();

  if (window.EcoSunTab) {
    const activeMonth = _timeline ? Math.round(_timeline.monthFloat) % 12 : 5;
    window.EcoSunTab.update(lat, wrappedLng, activeMonth);
  }

  // Gently pan/fly map so the glowing pin stays unobstructed without slamming the 3D globe sideways
  const isMobile = window.innerWidth <= 768;
  const padding = isMobile
    ? { top: 110, bottom: Math.round(window.innerHeight * 0.34), left: 24, right: 64 }
    : { top: 80, bottom: Math.round(window.innerHeight * 0.25), left: 40, right: 440 };

  if (flyZoom !== null) {
    _map.flyTo({
      center: [wrappedLng, lat],
      zoom: Math.max(_map.getZoom(), flyZoom),
      padding,
      duration: 850,
      essential: true,
    });
  } else if (_isGlobeProjection && _map.getZoom() < 4.2) {
    const pt = _map.project([wrappedLng, lat]);
    const hiddenByPanel = isMobile
      ? pt.y > window.innerHeight * 0.66
      : pt.x > window.innerWidth - 476 && pt.y > window.innerHeight * 0.34;
    if (hiddenByPanel) {
      _map.easeTo({
        center: [wrappedLng, lat],
        padding: isMobile
          ? { top: 40, bottom: Math.round(window.innerHeight * 0.32), left: 0, right: 0 }
          : { top: 20, bottom: 60, left: 0, right: 220 },
        duration: 420,
      });
    } else {
      _map.easeTo({
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        duration: 280,
      });
    }
  } else {
    _map.easeTo({
      center: [wrappedLng, lat],
      padding,
      duration: 400,
    });
  }

  await fetchAndRenderEstimate(lat, wrappedLng, _selectedName);
}

async function fetchAndRenderEstimate(lat, lon, displayName, opts = {}) {
  if (!opts.silentLoad) {
    setPanelLoadingState("loading");
    clearSolarChart();
  }
  const saveBtn = document.getElementById("btn-save");
  if (saveBtn) saveBtn.disabled = true;

  try {
    const capacity = getCapacityInput();
    const url = `${API_BASE}/solar-data?lat=${lat}&lon=${lon}&system_capacity=${capacity}&tilt=${_tiltDeg}&azimuth=${_azimuthDeg}`;
    const res = await trackedApiFetch(url);

    if (!res.ok) throw new Error(`Server returned status ${res.status}`);
    const data = await res.json();

    if (data.errors && data.errors.length) {
      throw new Error(data.errors.join("; "));
    }

    const outputs = data.outputs;
    const activeMonth = _timeline ? Math.round(_timeline.monthFloat) % 12 : 5;
    _latestAnnualAc = outputs.ac_annual;
    _latestMonthlyAc = Array.isArray(outputs.ac_monthly) ? outputs.ac_monthly : null;
    _latestSolrad = typeof outputs.solrad_annual === "number" ? outputs.solrad_annual : null;

    const expBtn = document.getElementById("btn-export-site-csv");
    if (expBtn) expBtn.classList.toggle("hidden", !_latestMonthlyAc);

    setPanelLoadingState("ready");
    placeMarker(lat, lon, outputs.ac_annual);
    renderSolarChart(outputs.ac_monthly, displayName, activeMonth);
    setAnnualBadge(outputs.ac_annual);
    updateSunScoreGauge(outputs.ac_annual, capacity, outputs.solrad_annual);
    updateMoreDetails(outputs);
    refreshUsSavingsAndMix();
    syncCompareIfPinned();
    updateCompareButtonsUI();

    if (saveBtn) saveBtn.disabled = false;
  } catch (err) {
    setPanelLoadingState(
      "error",
      "Could not reach the solar calculator right now. Check connection and try again."
    );
    console.error(err);
  }
}

function updateMoreDetails(outputs) {
  const capEl = document.getElementById("detail-cap-factor");
  const solEl = document.getElementById("detail-solrad");
  if (capEl) {
    capEl.textContent =
      typeof outputs.capacity_factor === "number"
        ? `${outputs.capacity_factor.toFixed(1)}%`
        : "—";
  }
  if (solEl) {
    solEl.textContent =
      typeof outputs.solrad_annual === "number"
        ? `${outputs.solrad_annual.toFixed(2)} kWh/m²/day`
        : "—";
  }
}

function refreshClimateSnapshot() {
  if (_selectedLat === null || _selectedLon === null || !_heatmap || !_heatmap.isReady()) return;
  const sample = _heatmap.sampleAllAt(_selectedLat, _selectedLon);
  if (!sample) return;

  const mName = document.getElementById("snapshot-month-label");
  const irrEl = document.getElementById("snap-irr");
  const cldEl = document.getElementById("snap-cloud");
  const tmpEl = document.getElementById("snap-temp");
  const snoEl = document.getElementById("snap-snow");

  if (mName) mName.textContent = _timeline.getMonthName();
  if (irrEl) irrEl.textContent = window.AtlasLayers.get("irradiance").format(sample.irradiance);
  if (cldEl) cldEl.textContent = window.AtlasLayers.get("cloud").format(sample.cloud);
  if (tmpEl) tmpEl.textContent = window.AtlasLayers.get("temp").format(sample.temp);
  if (snoEl) snoEl.textContent = window.AtlasLayers.get("snow").format(sample.snow);
}

/* ============================================================
   US Estimated Savings & State Grid Mix (EIA Static Data)
   ============================================================ */
const GRID_MIX_SERIES = [
  { key: "solar",   label: "Solar",   color: "#FFB84D" },
  { key: "wind",    label: "Wind",    color: "#38BDF8" },
  { key: "hydro",   label: "Hydro",   color: "#2DD4BF" },
  { key: "nuclear", label: "Nuclear", color: "#A78BFA" },
  { key: "gas",     label: "Gas",     color: "#94A3B8" },
  { key: "coal",    label: "Coal",    color: "#57534E" },
  { key: "other",   label: "Other",   color: "#64748B" },
];

function formatSavingsRange(straightDollars) {
  if (!Number.isFinite(straightDollars) || straightDollars <= 0) return "$0 – $0";
  const rawLow = straightDollars * 0.85;
  const rawHigh = straightDollars * 1.0;

  let low, high;
  if (rawHigh >= 200) {
    low = Math.max(10, Math.round(rawLow / 10) * 10);
    high = Math.max(low + 10, Math.round(rawHigh / 10) * 10);
  } else {
    low = Math.max(1, Math.round(rawLow));
    high = Math.max(low + 1, Math.round(rawHigh));
  }
  return `$${low.toLocaleString()} – $${high.toLocaleString()}`;
}

function initSavingsControls() {
  const rateInput = document.getElementById("custom-rate-input");
  const resetBtn  = document.getElementById("btn-reset-rate");
  const infoWrap  = document.getElementById("savings-info-wrap");
  const infoBtn   = document.getElementById("btn-savings-info");
  const infoPop   = document.getElementById("savings-info-popover");

  if (rateInput) {
    rateInput.addEventListener("input", () => {
      const raw = parseFloat(rateInput.value);
      if (!Number.isNaN(raw) && raw > 0) {
        _customRateCents = Math.min(200, raw);
        if (resetBtn) resetBtn.classList.remove("hidden");
      } else {
        _customRateCents = null;
        if (resetBtn) resetBtn.classList.add("hidden");
      }
      refreshUsSavingsAndMix();
    });
  }

  if (resetBtn && rateInput) {
    resetBtn.addEventListener("click", () => {
      _customRateCents = null;
      rateInput.value = "";
      resetBtn.classList.add("hidden");
      refreshUsSavingsAndMix();
    });
  }

  if (infoWrap && infoBtn && infoPop) {
    const setOpen = (open) => {
      infoPop.classList.toggle("hidden", !open);
      infoBtn.setAttribute("aria-expanded", open ? "true" : "false");
    };
    infoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(infoPop.classList.contains("hidden"));
    });
    document.addEventListener("click", (e) => {
      if (!infoWrap.contains(e.target)) setOpen(false);
    });
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape" && !infoPop.classList.contains("hidden")) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setOpen(false);
        }
      },
      { capture: true }
    );
  }
}

function refreshUsSavingsAndMix() {
  const usBody    = document.getElementById("savings-us-body");
  const nonUsNote = document.getElementById("savings-non-us");
  if (!usBody || !nonUsNote) return;

  if (_selectedLat === null || _selectedLon === null) return;

  if (!_usEnergy || !_usEnergy.isReady()) {
    usBody.classList.remove("hidden");
    nonUsNote.classList.add("hidden");
    const valEl = document.getElementById("savings-range-val");
    if (valEl) valEl.textContent = "—";
    refreshCo2AndPayback(null);
    return;
  }

  const usState = _usEnergy.lookupAt(_selectedLat, _selectedLon);
  if (!usState) {
    usBody.classList.add("hidden");
    nonUsNote.classList.remove("hidden");
    refreshCo2AndPayback(null);
    return;
  }

  usBody.classList.remove("hidden");
  nonUsNote.classList.add("hidden");

  const avgLbl     = document.getElementById("state-avg-rate-label");
  const rateInput  = document.getElementById("custom-rate-input");
  const rangeEl    = document.getElementById("savings-range-val");
  const assumeEl   = document.getElementById("savings-assumption");
  const popMetaEl  = document.getElementById("savings-pop-period");
  const mixTitleEl = document.getElementById("grid-mix-state-label");
  const cleanRankEl = document.getElementById("grid-clean-rank");
  const barEl      = document.getElementById("grid-mix-bar");
  const legendEl   = document.getElementById("grid-mix-legend");

  const stateRate = usState.price_cents || 0;
  const activeRate = _customRateCents && _customRateCents > 0 ? _customRateCents : stateRate;

  if (avgLbl) avgLbl.textContent = `(${usState.code} avg ${stateRate.toFixed(1)}¢)`;
  if (rateInput) rateInput.placeholder = stateRate.toFixed(1);
  if (popMetaEl) {
    popMetaEl.textContent = `Source: U.S. EIA residential rates & generation mix (${usState.period}).`;
  }

  if (rangeEl) {
    const straightDollars = ((_latestAnnualAc || 0) * activeRate) / 100;
    rangeEl.textContent = formatSavingsRange(straightDollars);
  }
  if (assumeEl) {
    const rateNote = _customRateCents
      ? `${activeRate.toFixed(1)}¢/kWh (your rate)`
      : `${activeRate.toFixed(1)}¢/kWh (${usState.name} EIA avg)`;
    assumeEl.textContent = `85%–100% of annual output × ${rateNote}. Assumes partial grid offset.`;
  }

  if (mixTitleEl) {
    mixTitleEl.textContent = `${usState.name} grid mix (${usState.clean_pct.toFixed(0)}% non-fossil)`;
  }
  if (cleanRankEl) {
    cleanRankEl.textContent = `Cleaner than ${usState.clean_percentile}% of states`;
  }

  const mix = usState.mix || {};
  if (barEl) {
    barEl.innerHTML = GRID_MIX_SERIES
      .filter((s) => (mix[s.key] || 0) > 0)
      .map(
        (s) =>
          `<div class="grid-mix-seg" style="width:${mix[s.key]}%;background:${s.color}" title="${s.label}: ${mix[s.key]}%"></div>`
      )
      .join("");
  }

  if (legendEl) {
    legendEl.innerHTML = GRID_MIX_SERIES
      .filter((s) => (mix[s.key] || 0) >= 0.5)
      .map(
        (s) =>
          `<span class="mix-legend-item"><span class="mix-dot" style="background:${s.color}"></span>${s.label} ${mix[s.key].toFixed(0)}%</span>`
      )
      .join("");
  }

  refreshCo2AndPayback(usState);
}

/* ============================================================
   CO₂ Avoided + Payback & 25-Year Outlook (EcoEconomics)
   ============================================================ */
function initEconomicsControls() {
  const costInput = document.getElementById("install-cost-input");
  const itcToggle = document.getElementById("tax-credit-toggle");
  const update = () => {
    const usState =
      _usEnergy && _usEnergy.isReady() && _selectedLat !== null && _selectedLon !== null
        ? _usEnergy.lookupAt(_selectedLat, _selectedLon)
        : null;
    refreshCo2AndPayback(usState);
  };
  if (costInput) costInput.addEventListener("input", update);
  if (itcToggle) itcToggle.addEventListener("change", update);
}

function refreshCo2AndPayback(usState) {
  const co2Card = document.getElementById("co2-impact-card");
  if (co2Card) {
    if (window.EcoEconomics && _latestAnnualAc > 0) {
      const co2 = window.EcoEconomics.computeCo2(_latestAnnualAc, usState);
      if (co2) {
        co2Card.classList.remove("hidden");
        const valEl = document.getElementById("co2-annual-val");
        const eqEl = document.getElementById("co2-equiv-val");
        const srcEl = document.getElementById("co2-source-note");
        if (valEl) valEl.textContent = co2.valueText;
        if (eqEl) eqEl.textContent = co2.equivText;
        if (srcEl) srcEl.textContent = co2.sourceLabel;
      } else {
        co2Card.classList.add("hidden");
      }
    } else {
      co2Card.classList.add("hidden");
    }
  }

  const chipEl = document.getElementById("payback-summary-chip");
  const yrsEl = document.getElementById("payback-years-val");
  const net25El = document.getElementById("payback-25yr-val");
  const netCostEl = document.getElementById("payback-net-cost-val");
  if (!window.EcoEconomics || !usState || !_latestAnnualAc) {
    if (chipEl) chipEl.textContent = "—";
    if (yrsEl) yrsEl.textContent = "—";
    if (net25El) net25El.textContent = "—";
    if (netCostEl) netCostEl.textContent = "—";
    return;
  }

  const stateRate = usState.price_cents || 0;
  const activeRate = _customRateCents && _customRateCents > 0 ? _customRateCents : stateRate;
  const costInput = document.getElementById("install-cost-input");
  const itcToggle = document.getElementById("tax-credit-toggle");
  const costPerWatt = parseFloat(costInput ? costInput.value : "2.85") || 2.85;
  const applyTaxCredit = itcToggle ? itcToggle.checked : true;

  const pb = window.EcoEconomics.computePayback({
    annualKwh: _latestAnnualAc,
    systemKw: getCapacityInput(),
    rateCents: activeRate,
    costPerWatt,
    applyTaxCredit,
  });

  if (!pb) return;
  if (chipEl) chipEl.textContent = pb.paybackRangeText;
  if (yrsEl) yrsEl.textContent = pb.paybackRangeText;
  if (net25El) net25El.textContent = pb.net25RangeText;
  if (netCostEl) netCostEl.textContent = pb.netCostText;
}

/* ============================================================
   Sun-Score Gauge (0–100)
   ============================================================ */
function updateSunScoreGauge(acAnnual, systemKw, solradAnnual) {
  const ringEl = document.getElementById("sun-score-ring");
  const valEl  = document.getElementById("sun-score-value");
  const tierEl = document.getElementById("sun-score-tier");
  if (!ringEl || !valEl || !tierEl) return;

  const specificYield = (acAnnual || 0) / Math.max(0.5, systemKw || 4);
  const rawScore = ((specificYield - 350) / (1950 - 350)) * 100;
  const fallbackScore = typeof solradAnnual === "number" ? (solradAnnual / 7.2) * 100 : 0;
  const targetScore = Math.max(0, Math.min(100, Math.round(rawScore || fallbackScore)));

  let tier = "Low";
  let color = "#7dd3fc";
  if (targetScore >= 82) {
    tier = "High";
    color = "#FFB84D";
  } else if (targetScore >= 60) {
    tier = "Strong";
    color = "#FFB84D";
  } else if (targetScore >= 40) {
    tier = "Moderate";
    color = "#F4F1EA";
  }

  tierEl.textContent = tier;
  tierEl.style.color = color;
  ringEl.style.stroke = color;

  const circ = 226.19; // 2 * PI * 36
  ringEl.style.strokeDashoffset = String((circ * (1 - targetScore / 100)).toFixed(1));

  const start = _lastScore;
  _lastScore = targetScore;
  if (_scoreAnimId) cancelAnimationFrame(_scoreAnimId);

  const reducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion) {
    valEl.textContent = String(targetScore);
    return;
  }

  const t0 = performance.now();
  const duration = 240;
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    valEl.textContent = String(Math.round(start + (targetScore - start) * eased));
    if (p < 1) _scoreAnimId = requestAnimationFrame(tick);
    else _scoreAnimId = null;
  };
  _scoreAnimId = requestAnimationFrame(tick);
}

/* ============================================================
   Marker Management
   ============================================================ */
function placeMarker(lat, lon, annualKwh) {
  if (_activePopup)  _activePopup.remove();
  if (_activeMarker) _activeMarker.remove();

  const el = document.createElement("div");
  el.className = "eco-pin-marker";
  const ring = document.createElement("span");
  ring.className = "eco-pin-ring";
  el.appendChild(ring);

  const coordsText = window.EcoGazetteer
    ? window.EcoGazetteer.formatCoords(lat, lon)
    : `${lat.toFixed(2)}° ${lon.toFixed(2)}°`;

  _activePopup = new maplibregl.Popup({ offset: 12, closeOnClick: false }).setHTML(
    `<div style="min-width:130px; font-family:Inter,sans-serif;">
       <div style="font-weight:600; font-size:12px; color:#F4F1EA;">${_selectedName || "Selected location"}</div>
       <div style="font-size:11px; color:#A8A39A; margin:2px 0 4px; font-variant-numeric:tabular-nums;">${coordsText}</div>
       <div style="font-family:Sora,sans-serif; color:#FFB84D; font-weight:600; font-size:14px; font-variant-numeric:tabular-nums;">
         ${Math.round(annualKwh).toLocaleString()} kWh/yr
       </div>
     </div>`
  );

  _activeMarker = new maplibregl.Marker({ element: el })
    .setLngLat([lon, lat])
    .setPopup(_activePopup)
    .addTo(_map);
}

/* ============================================================
   Save / Load / Delete Saved Locations
   ============================================================ */
let _lastSavedName = null;

function triggerSavedPulse() {
  const badge = document.getElementById("saved-count-pill");
  const toggleBtn = document.getElementById("btn-saved-toggle");
  if (badge) {
    badge.classList.remove("badge-pop");
    void badge.offsetWidth;
    badge.classList.add("badge-pop");
  }
  if (toggleBtn) {
    toggleBtn.classList.remove("save-ping");
    void toggleBtn.offsetWidth;
    toggleBtn.classList.add("save-ping");
    setTimeout(() => toggleBtn.classList.remove("save-ping"), 620);
  }
}

function flashSaveButtonSuccess() {
  const saveBtn = document.getElementById("btn-save");
  if (!saveBtn) return;
  const ico = document.getElementById("save-btn-icon");
  const labelSpan = saveBtn.querySelector("span:last-child");
  saveBtn.classList.add("saved-flash");
  if (ico && window.EcoIcons) ico.innerHTML = window.EcoIcons.svg("check", 14);
  if (labelSpan) labelSpan.textContent = "Saved";
  setTimeout(() => {
    saveBtn.classList.remove("saved-flash");
    if (ico && window.EcoIcons) ico.innerHTML = window.EcoIcons.svg("save", 14);
    if (labelSpan) labelSpan.textContent = "Save";
  }, 1350);
}

async function saveLocation() {
  if (_selectedLat === null || _selectedLon === null) return;

  const nameInput = document.getElementById("location-name");
  const name = nameInput.value.trim() || _selectedName || "Saved location";
  const capacity = getCapacityInput();

  const saveBtn = document.getElementById("btn-save");
  if (saveBtn) saveBtn.disabled = true;

  try {
    const payload = {
      name,
      latitude: _selectedLat,
      longitude: _selectedLon,
      system_capacity_kw: capacity,
      tilt: _tiltDeg,
      azimuth: _azimuthDeg,
    };

    if (window.EcoSavedStore) {
      const { entry, localOnly } = await window.EcoSavedStore.save(
        API_BASE,
        trackedApiFetch,
        payload,
        {
          acAnnual: _latestAnnualAc,
          acMonthly: _latestMonthlyAc,
          solradAnnual: _latestSolrad,
        }
      );
      _lastSavedName = entry.name;
      flashSaveButtonSuccess();
      triggerSavedPulse();
      showToast(
        localOnly ? `Saved "${entry.name}" locally` : `Saved "${entry.name}"`,
        "success"
      );
      nameInput.value = "";
      loadSavedLocations();
      return;
    }

    const res = await trackedApiFetch(`${API_BASE}/locations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) throw new Error(`Server error ${res.status}`);
    const saved = await res.json();

    _lastSavedName = saved.name;
    flashSaveButtonSuccess();
    triggerSavedPulse();
    showToast(`Saved "${saved.name}"`, "success");
    nameInput.value = "";
    loadSavedLocations();
  } catch (err) {
    showToast(`Save failed: ${err.message}`, "error");
    console.error(err);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function renderSavedLocationsList(locations) {
  const listEl = document.getElementById("saved-locations");
  const countEl = document.getElementById("saved-count-pill");
  const expBtn = document.getElementById("btn-export-saved");
  if (countEl) countEl.textContent = String(locations.length);
  if (expBtn) expBtn.disabled = locations.length === 0;
  if (!listEl) return;

  if (locations.length === 0) {
    listEl.innerHTML = `<p class="empty-state">No saved locations yet. Click anywhere on the map to save one.</p>`;
    return;
  }

  listEl.innerHTML = "";
  locations.forEach((loc, idx) => renderSavedItem(loc, listEl, idx));
  _lastSavedName = null;
}

async function loadSavedLocations() {
  const listEl = document.getElementById("saved-locations");
  if (!listEl) return;

  if (window.EcoSavedStore) {
    const cached = window.EcoSavedStore.getLocalList();
    if (cached.length > 0) {
      renderSavedLocationsList(cached);
    } else {
      listEl.innerHTML = `<p class="empty-state">Loading...</p>`;
    }

    const { locations } = await window.EcoSavedStore.loadAndSync(API_BASE, trackedApiFetch);
    renderSavedLocationsList(locations);
    return;
  }

  listEl.innerHTML = `<p class="empty-state">Loading...</p>`;
  try {
    const res = await trackedApiFetch(`${API_BASE}/locations`);
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    const locations = await res.json();
    renderSavedLocationsList(locations);
  } catch (err) {
    listEl.innerHTML = `<p class="empty-state">Could not load saved spots.</p>`;
    console.error(err);
  }
}

function renderSavedItem(loc, container, idx = 0) {
  const item = document.createElement("div");
  item.className = "saved-item";
  if (_lastSavedName && idx === 0 && loc.name === _lastSavedName) {
    item.classList.add("just-saved");
  }
  item.style.setProperty("--item-idx", String(Math.min(idx, 8)));
  item.dataset.id = loc.id;

  const kwh = loc.annual_kwh ? `${Math.round(loc.annual_kwh).toLocaleString()} kWh/yr` : "—";
  const boltSvg = window.EcoIcons ? window.EcoIcons.svg("bolt", 12) : "";
  const trashSvg = window.EcoIcons ? window.EcoIcons.svg("trash", 13) : "×";

  item.innerHTML = `
    <div class="saved-item-info">
      <div class="saved-item-name"></div>
      <div class="saved-item-kwh">${boltSvg}<span>${kwh}</span></div>
    </div>
    <button type="button" class="icon-btn-sm btn-delete" data-id="${loc.id}" aria-label="Remove saved location" title="Remove">${trashSvg}</button>
  `;
  const nameEl = item.querySelector(".saved-item-name");
  nameEl.textContent = loc.name;
  nameEl.title = loc.name;

  item.addEventListener("click", (e) => {
    if (e.target.closest(".btn-delete")) return;
    const pop = document.getElementById("saved-popover");
    const btn = document.getElementById("btn-saved-toggle");
    if (pop) pop.classList.add("hidden");
    if (btn) btn.setAttribute("aria-expanded", "false");
    jumpToLocation(loc);
  });

  item.querySelector(".btn-delete").addEventListener("click", async (e) => {
    e.stopPropagation();
    const delBtn = e.currentTarget;
    delBtn.disabled = true;
    item.classList.add("removing");
    await new Promise((r) => setTimeout(r, 220));
    await deleteLocation(loc);
    const badge = document.getElementById("saved-count-pill");
    if (badge) {
      badge.classList.remove("badge-pop");
      void badge.offsetWidth;
      badge.classList.add("badge-pop");
    }
  });

  container.appendChild(item);
}

async function jumpToLocation(loc) {
  _selectedLat = loc.latitude;
  _selectedLon = loc.longitude;
  _selectedName = loc.name;
  _hoverActive = false;

  if (_roofTool) _roofTool.clearRoof();
  if (typeof loc.tilt === "number" && typeof loc.azimuth === "number") {
    _tiltDeg = loc.tilt;
    _azimuthDeg = loc.azimuth;
    syncOrientationUI(Math.max(5, Math.min(55, Math.round(Math.abs(loc.latitude)))));
  } else {
    applyOrientationDefaults(loc.latitude);
  }
  setCardOpen(true);
  setCoordDisplay(loc.latitude, loc.longitude, loc.name);
  renderPlaceReadout(loc.latitude, loc.longitude, loc.name, true);
  refreshClimateSnapshot();
  if (window.EcoSunTab) {
    const activeMonth = _timeline ? Math.round(_timeline.monthFloat) % 12 : 5;
    window.EcoSunTab.update(loc.latitude, loc.longitude, activeMonth);
  }

  const isMobile = window.innerWidth <= 768;
  _map.flyTo({
    center: [loc.longitude, loc.latitude],
    zoom: Math.max(_map.getZoom(), 5.5),
    padding: isMobile
      ? { top: 80, bottom: Math.round(window.innerHeight * 0.34), left: 24, right: 64 }
      : { top: 80, bottom: Math.round(window.innerHeight * 0.25), left: 40, right: 440 },
    curve: 1.4,
    duration: 1100,
    essential: true,
  });

  const activeMonth = _timeline ? Math.round(_timeline.monthFloat) % 12 : 5;
  const cap = loc.system_capacity_kw || 4;
  const capInput = document.getElementById("system-capacity");
  if (capInput) capInput.value = String(cap);

  if (loc.monthly_kwh && Array.isArray(loc.monthly_kwh)) {
    _latestAnnualAc = loc.annual_kwh;
    _latestMonthlyAc = loc.monthly_kwh;
    _latestSolrad = typeof loc.solrad_annual === "number" ? loc.solrad_annual : null;
    const expBtn = document.getElementById("btn-export-site-csv");
    if (expBtn) expBtn.classList.remove("hidden");

    setPanelLoadingState("ready");
    renderSolarChart(loc.monthly_kwh, loc.name, activeMonth);
    setAnnualBadge(loc.annual_kwh);
    updateSunScoreGauge(loc.annual_kwh, cap, loc.solrad_annual);
    updateMoreDetails({ solrad_annual: loc.solrad_annual, capacity_factor: null });
    refreshUsSavingsAndMix();
    updateCompareButtonsUI();
    placeMarker(loc.latitude, loc.longitude, loc.annual_kwh);
    const saveBtn = document.getElementById("btn-save");
    if (saveBtn) saveBtn.disabled = false;
    scheduleUrlSync();
  } else {
    await fetchAndRenderEstimate(loc.latitude, loc.longitude, loc.name);
  }
}

async function deleteLocation(locOrId, maybeName) {
  const loc = typeof locOrId === "object" && locOrId !== null
    ? locOrId
    : { id: locOrId, serverId: locOrId, name: maybeName || "location" };

  try {
    if (window.EcoSavedStore) {
      const remaining = await window.EcoSavedStore.remove(API_BASE, trackedApiFetch, loc);
      renderSavedLocationsList(remaining);
      showToast(`Removed "${loc.name}"`, "success");
      return;
    }
    const res = await trackedApiFetch(`${API_BASE}/locations/${loc.id}`, { method: "DELETE" });
    if (!res.ok) throw new Error(`Server error ${res.status}`);
    showToast(`Removed "${loc.name}"`, "success");
    loadSavedLocations();
  } catch (err) {
    showToast(`Delete failed: ${err.message}`, "error");
    console.error(err);
  }
}

/* ============================================================
   UI Helpers & Animated Number Counter
   ============================================================ */
function setCoordDisplay(lat, lon, titleText = null) {
  const titleEl = document.getElementById("card-place-title");
  const coordEl = document.getElementById("coords-display");
  if (titleEl) titleEl.textContent = titleText || "Selected location";
  if (coordEl) {
    coordEl.textContent = window.EcoGazetteer
      ? window.EcoGazetteer.formatCoords(lat, lon)
      : `${lat.toFixed(1)}° ${lon.toFixed(1)}°`;
  }
}

function setAnnualBadge(kwh) {
  const val = document.getElementById("annual-kwh-value");
  if (!val) return;

  const target = Math.round(kwh || 0);
  const start  = _lastAnnualKwh;
  _lastAnnualKwh = target;

  if (_annualAnimId) cancelAnimationFrame(_annualAnimId);

  const reducedMotion =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reducedMotion) {
    val.textContent = target.toLocaleString();
    return;
  }

  const t0 = performance.now();
  const duration = 240;
  const tick = (now) => {
    const p = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    val.textContent = Math.round(start + (target - start) * eased).toLocaleString();
    if (p < 1) _annualAnimId = requestAnimationFrame(tick);
    else _annualAnimId = null;
  };
  _annualAnimId = requestAnimationFrame(tick);
}

function getCapacityInput() {
  const el = document.getElementById("system-capacity");
  const v  = parseFloat(el ? el.value : "4");
  return isNaN(v) || v <= 0 ? 4 : v;
}

/* ============================================================
   Toast Notifications
   ============================================================ */
function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.transition = "opacity 0.25s ease, transform 0.25s ease";
    toast.style.opacity = "0";
    toast.style.transform = "translateY(8px) scale(0.97)";
    setTimeout(() => toast.remove(), 260);
  }, 3000);
}

/* ============================================================
   Compare Places & Shareable URL State
   ============================================================ */
function parseInitialUrlState() {
  const params = new URLSearchParams(window.location.search || "");
  const rawLayer = params.get("layer") || "irradiance";
  const layerObj = window.AtlasLayers ? window.AtlasLayers.get(rawLayer) : null;
  const layerId = layerObj && layerObj.id === rawLayer ? rawLayer : "irradiance";

  const rawM = parseInt(params.get("m") || "6", 10);
  const monthIdx = !Number.isNaN(rawM) && rawM >= 1 && rawM <= 12 ? rawM - 1 : 5;

  const lat = parseFloat(params.get("lat"));
  const lon = parseFloat(params.get("lon"));
  const hasPlace =
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -85 &&
    lat <= 85 &&
    lon >= -180 &&
    lon <= 180;

  const kwRaw = parseFloat(params.get("kw"));
  const kw = Number.isFinite(kwRaw) ? Math.max(0.5, Math.min(500, kwRaw)) : null;

  const tiltRaw = parseFloat(params.get("tilt"));
  const tilt = Number.isFinite(tiltRaw) ? Math.max(0, Math.min(60, Math.round(tiltRaw))) : null;

  const azRaw = parseFloat(params.get("az"));
  const az = Number.isFinite(azRaw) ? ((Math.round(azRaw) % 360) + 360) % 360 : null;

  const name = params.get("name") || null;
  const proj = params.get("proj") === "flat" ? "flat" : "globe";

  return { layerId, monthIdx, hasPlace, lat, lon, name, kw, tilt, az, proj };
}

function restorePlaceFromUrl(urlState) {
  _restoringFromUrl = true;
  try {
    if (urlState.kw !== null) {
      const capEl = document.getElementById("system-capacity");
      if (capEl) capEl.value = String(urlState.kw);
    }
    const preserveOrient = urlState.tilt !== null || urlState.az !== null;
    if (urlState.tilt !== null) _tiltDeg = urlState.tilt;
    if (urlState.az !== null) _azimuthDeg = urlState.az;

    const placeName =
      urlState.name ||
      (window.EcoGazetteer
        ? window.EcoGazetteer.resolvePlaceLabel(urlState.lat, urlState.lon)
        : "Selected location");

    selectPointOnMap(urlState.lat, urlState.lon, placeName, 9.5, {
      preserveOrientation: preserveOrient,
    });
  } finally {
    _restoringFromUrl = false;
    scheduleUrlSync();
  }
}

function syncUrlNow() {
  const params = new URLSearchParams();
  const layerId = _heatmap ? _heatmap.getLayerId() : "irradiance";
  const monthNum = _timeline ? (Math.round(_timeline.monthFloat) % 12) + 1 : 6;

  params.set("layer", layerId);
  params.set("m", String(monthNum));
  if (!_isGlobeProjection) {
    params.set("proj", "flat");
  }
  if (window.EcoUnits && window.EcoUnits.isUS()) {
    params.set("u", "us");
  }

  const cardOpen = document.body.classList.contains("card-open") || (_compare && _compare.isOpen());
  if (cardOpen && _selectedLat !== null && _selectedLon !== null) {
    params.set("lat", _selectedLat.toFixed(4));
    params.set("lon", _selectedLon.toFixed(4));
    if (_selectedName) params.set("name", _selectedName);
    params.set("kw", String(getCapacityInput()));
    params.set("tilt", String(_tiltDeg));
    params.set("az", String(_azimuthDeg));
  }

  const next = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState(null, "", next);
}

function scheduleUrlSync() {
  if (_restoringFromUrl) return;
  clearTimeout(_urlSyncTimer);
  _urlSyncTimer = setTimeout(syncUrlNow, 110);
}

async function copyShareableLink(triggerEl) {
  syncUrlNow();
  const url = window.location.href;

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      throw new Error("Clipboard unavailable");
    }
  } catch {
    const tmp = document.createElement("textarea");
    tmp.value = url;
    tmp.setAttribute("readonly", "");
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    try {
      document.execCommand("copy");
    } catch {}
    tmp.remove();
  }

  if (triggerEl && triggerEl.id === "btn-copy-link") {
    const lbl = document.getElementById("copy-link-label");
    const ico = document.getElementById("copy-link-icon");
    triggerEl.classList.add("copied");
    if (lbl) lbl.textContent = "Copied!";
    if (ico && window.EcoIcons) ico.innerHTML = window.EcoIcons.svg("check", 12);
    setTimeout(() => {
      triggerEl.classList.remove("copied");
      if (lbl) lbl.textContent = "Copy link";
      if (ico && window.EcoIcons) ico.innerHTML = window.EcoIcons.svg("link", 12);
    }, 1800);
  }
  showToast("Shareable link copied", "success");
}

function syncCompareIfPinned() {
  if (
    !_compare ||
    _selectedLat === null ||
    _selectedLon === null ||
    !_latestMonthlyAc ||
    !_compare.hasPlace(_selectedLat, _selectedLon)
  ) {
    return;
  }
  _compare.pin({
    name: _selectedName || "Selected location",
    lat: _selectedLat,
    lon: _selectedLon,
    capacityKw: getCapacityInput(),
    tilt: _tiltDeg,
    azimuth: _azimuthDeg,
    acAnnual: _latestAnnualAc,
    acMonthly: _latestMonthlyAc,
  });
}

function updateCompareButtonsUI() {
  const pinBtn = document.getElementById("btn-pin-compare");
  const pinLbl = document.getElementById("pin-compare-label");
  const cmpCurrentBtn = document.getElementById("btn-pin-current-from-cmp");

  const isPinned = Boolean(
    _compare && _selectedLat !== null && _selectedLon !== null && _compare.hasPlace(_selectedLat, _selectedLon)
  );
  if (pinBtn) {
    pinBtn.setAttribute("aria-pressed", isPinned ? "true" : "false");
    pinBtn.classList.toggle("active", isPinned);
  }
  if (pinLbl) {
    pinLbl.textContent = isPinned ? "Pinned" : "Compare";
  }

  if (cmpCurrentBtn) {
    const showShortcut = Boolean(
      _compare && _selectedLat !== null && _selectedLon !== null && _latestMonthlyAc && !isPinned && _compare.count() < 3
    );
    cmpCurrentBtn.classList.toggle("hidden", !showShortcut);
    if (showShortcut) {
      cmpCurrentBtn.textContent = `Pin ${_selectedName || "current site"}`;
    }
  }
}

function initCompareAndShareControls() {
  if (window.EcoCompare) {
    _compare = new window.EcoCompare({
      onStateChange: () => updateCompareButtonsUI(),
      onSelectPlace: (place) => {
        _tiltDeg = place.tilt;
        _azimuthDeg = place.azimuth;
        const capEl = document.getElementById("system-capacity");
        if (capEl) capEl.value = String(place.capacityKw);
        selectPointOnMap(place.lat, place.lon, place.name, 9.5, { preserveOrientation: true });
      },
    });
  }

  const handlePinAction = () => {
    if (!_compare) return;
    if (_selectedLat === null || _selectedLon === null || !_latestMonthlyAc) {
      showToast("Wait for the solar estimate to finish loading", "info");
      return;
    }
    if (_compare.hasPlace(_selectedLat, _selectedLon)) {
      _compare.setOpen(true);
      return;
    }
    const status = _compare.pin({
      name: _selectedName || "Selected location",
      lat: _selectedLat,
      lon: _selectedLon,
      capacityKw: getCapacityInput(),
      tilt: _tiltDeg,
      azimuth: _azimuthDeg,
      acAnnual: _latestAnnualAc,
      acMonthly: _latestMonthlyAc,
    });
    if (status === "full") {
      showToast("Up to 3 places can be compared — remove one first", "info");
      _compare.setOpen(true);
      return;
    }
    updateCompareButtonsUI();
    showToast(`Pinned ${_selectedName || "site"} (${_compare.count()}/3) to Compare`, "success");
    if (_compare.count() >= 2) {
      _compare.setOpen(true);
    }
  };

  const pinBtn = document.getElementById("btn-pin-compare");
  if (pinBtn) pinBtn.addEventListener("click", handlePinAction);

  const pinCurrentBtn = document.getElementById("btn-pin-current-from-cmp");
  if (pinCurrentBtn) pinCurrentBtn.addEventListener("click", handlePinAction);

  const copyPanelBtn = document.getElementById("btn-copy-link");
  if (copyPanelBtn) copyPanelBtn.addEventListener("click", () => copyShareableLink(copyPanelBtn));

  const copyDockBtn = document.getElementById("btn-copy-link-dock");
  if (copyDockBtn) copyDockBtn.addEventListener("click", () => copyShareableLink(copyDockBtn));
}

/* ============================================================
   Metric / US Units Switcher + CSV / JSON Exports
   ============================================================ */
function initUnitsControl() {
  const btn = document.getElementById("btn-toggle-units");
  const glyph = document.getElementById("unit-toggle-glyph");
  if (!btn || !window.EcoUnits) return;

  const syncBtnUI = () => {
    const us = window.EcoUnits.isUS();
    btn.classList.toggle("active", us);
    btn.setAttribute("aria-pressed", us ? "true" : "false");
    if (glyph) glyph.textContent = us ? "°F" : "°C";
    btn.title = us
      ? "Units: US (°F, in, ft²) — click to switch to Metric (°C, cm, m²)"
      : "Units: Metric (°C, cm, m²) — click to switch to US (°F, in, ft²)";
  };

  syncBtnUI();

  btn.addEventListener("click", () => {
    const next = window.EcoUnits.toggle();
    syncBtnUI();
    if (_heatmap) updateLegend(_heatmap.getLayerId());
    refreshPlaceReadout();
    refreshClimateSnapshot();
    if (_roofTool && typeof _roofTool.refreshUnitLabels === "function") {
      _roofTool.refreshUnitLabels();
    }
    const usState =
      _usEnergy && _usEnergy.isReady() && _selectedLat !== null && _selectedLon !== null
        ? _usEnergy.lookupAt(_selectedLat, _selectedLon)
        : null;
    refreshCo2AndPayback(usState);
    scheduleUrlSync();
    showToast(
      next === "us" ? "Switched to US units (°F, in, ft²)" : "Switched to Metric units (°C, cm, m²)",
      "info"
    );
  });
}

function initExportControls() {
  const siteCsvBtn = document.getElementById("btn-export-site-csv");
  if (siteCsvBtn) {
    siteCsvBtn.addEventListener("click", () => {
      if (!window.EcoSavedStore || !_latestMonthlyAc) return;
      const ok = window.EcoSavedStore.exportSiteCsv({
        name: _selectedName || "Selected location",
        lat: _selectedLat,
        lon: _selectedLon,
        capacityKw: getCapacityInput(),
        tilt: _tiltDeg,
        azimuth: _azimuthDeg,
        acAnnual: _latestAnnualAc,
        acMonthly: _latestMonthlyAc,
        solradAnnual: _latestSolrad,
      });
      if (ok) showToast("Exported 12-month CSV", "success");
    });
  }

  const exportSavedBtn = document.getElementById("btn-export-saved");
  if (exportSavedBtn) {
    exportSavedBtn.addEventListener("click", () => {
      if (!window.EcoSavedStore) return;
      const count = window.EcoSavedStore.exportSavedJson();
      showToast(`Exported ${count} saved location${count === 1 ? "" : "s"}`, "success");
    });
  }

  const importSavedBtn = document.getElementById("btn-import-saved");
  const importFileInput = document.getElementById("saved-import-file");
  if (importSavedBtn && importFileInput) {
    importSavedBtn.addEventListener("click", () => {
      importFileInput.value = "";
      importFileInput.click();
    });
    importFileInput.addEventListener("change", async () => {
      const file = importFileInput.files && importFileInput.files[0];
      if (!file || !window.EcoSavedStore) return;
      try {
        const text = await file.text();
        const { added, total } = window.EcoSavedStore.importSavedJsonText(text);
        renderSavedLocationsList(window.EcoSavedStore.getLocalList());
        showToast(
          added > 0 ? `Imported ${added} saved site${added === 1 ? "" : "s"} (${total} total)` : "All sites already in saved list",
          "success"
        );
      } catch (err) {
        showToast("Could not read JSON file", "error");
        console.error(err);
      }
    });
  }
}

/* ============================================================
   Boot
   ============================================================ */
function _boot() {
  mountStaticIcons();
  initAtlas();
  loadSavedLocations();
  checkHealthLight();

  const saveBtn = document.getElementById("btn-save");
  if (saveBtn) saveBtn.addEventListener("click", saveLocation);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", _boot);
} else {
  _boot();
}
