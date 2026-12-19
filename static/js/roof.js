/**
 * static/js/roof.js
 * Native MapLibre GL Satellite Roof Editor + Turf.js Longest-Edge Panel Packing.
 *
 * Features:
 *   - Esri World Imagery satellite toggle zoomed to selected pin
 *   - Smooth cursor preview line + faint filled preview (>= 3 corners) while drawing
 *   - Snap-to-first-point close ring, accidental double-tap guard, existing-handle click guard
 *   - Draggable corner handles (larger on touch), draggable edge midpoints (drag to insert),
 *     whole-polygon drag, and right-click / long-press "Delete point" popup (>= 3 corners)
 *   - Undo / Redo stack (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z), inline Clear confirmation, Cancel snapshot restore
 *   - Self-intersection (turf.kinks) and minimum area guard keeping last valid panel layout
 *   - Preserves longest-edge panel packing (1.75 m^2, 400 W, 65% usable cap) and debounced PVWatts updates
 */

(function (global) {
  "use strict";

  const ESRI_SATELLITE_TILES =
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  const PANEL_AREA_M2 = 1.75;
  const PANEL_WATTS = 400;
  const USABLE_FACTOR = 0.65;
  const PANEL_GAP_M = 0.08;
  const MIN_ROOF_AREA_M2 = 4;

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

  function clonePoints(pts) {
    return (pts || []).map((p) => [p[0], p[1]]);
  }

  class EcoRoofTool {
    constructor({ map, heatmapLayer, onCapacityChange, getPinCoords }) {
      this.map = map;
      this.heatmapLayer = heatmapLayer;
      this.onCapacityChange = onCapacityChange;
      this.getPinCoords = getPinCoords;

      this._active = false;
      this._phase = "drawing"; // "drawing" | "editing"
      this._points = [];
      this._undoStack = [];
      this._redoStack = [];
      this._entrySnapshot = null;
      this._savedCamera = null;

      this._cursorLngLat = null;
      this._snapToStart = false;
      this._hoveredCorner = -1;
      this._hoveredMid = -1;
      this._isTouchInput = false;

      this._isValid = true;
      this._invalidMsg = "";
      this._lastStats = null;
      this._lastValidPanelFeatures = [];
      this._lastValidStats = null;

      this._dragState = null;
      this._dragStartSnapshot = null;
      this._tapCandidate = null;
      this._lastTap = null;
      this._multiTouch = false;
      this._longPressTimer = null;
      this._deleteTargetIdx = -1;

      this._sketchRaf = null;
      this._packThrottleTimer = null;
      this._lastPackTime = 0;
      this._pvwattsTimer = null;

      // UI refs
      this._toolbar = document.getElementById("roof-toolbar");
      this._hintEl = document.getElementById("roof-hint-text");
      this._liveStatsEl = document.getElementById("roof-live-stats");
      this._invalidEl = document.getElementById("roof-invalid-msg");
      this._clearConfirmEl = document.getElementById("roof-clear-confirm");
      this._actionsEl = document.getElementById("roof-bar-actions");

      this._undoBtn = document.getElementById("btn-roof-undo");
      this._redoBtn = document.getElementById("btn-roof-redo");
      this._clearBarBtn = document.getElementById("btn-roof-clear");
      this._cancelBtn = document.getElementById("btn-roof-cancel");
      this._doneBtn = document.getElementById("btn-roof-done");
      this._clearYesBtn = document.getElementById("btn-roof-clear-yes");
      this._clearNoBtn = document.getElementById("btn-roof-clear-no");

      this._pointMenu = document.getElementById("roof-point-menu");
      this._deletePtBtn = document.getElementById("btn-delete-roof-point");

      this._panelSummary = document.getElementById("roof-panel-summary");
      this._panelStatsText = document.getElementById("roof-panel-stats");
      this._drawBtn = document.getElementById("btn-draw-roof");
      this._editBtn = document.getElementById("btn-edit-roof");
      this._clearPanelBtn = document.getElementById("btn-clear-roof");

      this._bindUI();
    }

    initOnMapLoad() {
      if (!this.map) return;

      // 1. Esri World Imagery satellite raster layer
      if (!this.map.getSource("ecogrid-esri-sat")) {
        this.map.addSource("ecogrid-esri-sat", {
          type: "raster",
          tiles: [ESRI_SATELLITE_TILES],
          tileSize: 256,
          maxzoom: 19,
          attribution: "Tiles © Esri — Esri, Maxar, Earthstar Geographics",
        });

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

      // 2. GeoJSON sources (sketch polygon + packed solar panels)
      if (!this.map.getSource("ecogrid-roof-sketch")) {
        this.map.addSource("ecogrid-roof-sketch", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      }

      if (!this.map.getSource("ecogrid-roof-panels")) {
        this.map.addSource("ecogrid-roof-panels", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      }

      // Faint filled preview / polygon surface
      if (!this.map.getLayer("ecogrid-roof-preview-fill")) {
        this.map.addLayer({
          id: "ecogrid-roof-preview-fill",
          type: "fill",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "poly-fill"],
          paint: {
            "fill-color": [
              "case",
              ["==", ["get", "valid"], false],
              "#EF4444",
              "#FFB84D",
            ],
            "fill-opacity": [
              "case",
              ["==", ["get", "phase"], "drawing"],
              0.12,
              0.18,
            ],
          },
        });
      }

      // Packed 400W panel rectangles
      if (!this.map.getLayer("ecogrid-roof-panels-fill")) {
        this.map.addLayer({
          id: "ecogrid-roof-panels-fill",
          type: "fill",
          source: "ecogrid-roof-panels",
          paint: {
            "fill-color": "#1E3A5F",
            "fill-opacity": 0.84,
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

      // Solid polygon / active chain edges
      if (!this.map.getLayer("ecogrid-roof-stroke")) {
        this.map.addLayer({
          id: "ecogrid-roof-stroke",
          type: "line",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "edge"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": [
              "case",
              ["==", ["get", "valid"], false],
              "#F87171",
              ["==", ["get", "active"], false],
              "#FFB84D",
              "#F4F1EA",
            ],
            "line-width": ["case", ["==", ["get", "active"], false], 2, 2.5],
          },
        });
      }

      // Dashed live preview line from last point to cursor (& closing segment)
      if (!this.map.getLayer("ecogrid-roof-cursor-line")) {
        this.map.addLayer({
          id: "ecogrid-roof-cursor-line",
          type: "line",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "preview-line"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#FFB84D",
            "line-width": 2,
            "line-dasharray": [2.2, 2.2],
            "line-opacity": [
              "case",
              ["==", ["get", "closing"], true],
              0.5,
              0.92,
            ],
          },
        });
      }

      // Draggable edge midpoint handles (smaller amber dots)
      if (!this.map.getLayer("ecogrid-roof-midpoints")) {
        this.map.addLayer({
          id: "ecogrid-roof-midpoints",
          type: "circle",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "midpoint"],
          paint: {
            "circle-radius": ["case", ["==", ["get", "hot"], true], 7, 5],
            "circle-color": "#FFB84D",
            "circle-stroke-color": "#080A12",
            "circle-stroke-width": 1.6,
          },
        });
      }

      // Corner handles (halo + crisp ivory center, snap highlight on vertex 0)
      if (!this.map.getLayer("ecogrid-roof-vertices-halo")) {
        this.map.addLayer({
          id: "ecogrid-roof-vertices-halo",
          type: "circle",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "vertex"],
          paint: {
            "circle-radius": [
              "case",
              ["==", ["get", "snap"], true],
              12,
              ["==", ["get", "hot"], true],
              11,
              ["==", ["get", "touch"], true],
              11,
              8.5,
            ],
            "circle-color": [
              "case",
              ["==", ["get", "snap"], true],
              "#FFB84D",
              "#080A12",
            ],
            "circle-opacity": 0.9,
          },
        });
      }

      if (!this.map.getLayer("ecogrid-roof-vertices")) {
        this.map.addLayer({
          id: "ecogrid-roof-vertices",
          type: "circle",
          source: "ecogrid-roof-sketch",
          filter: ["==", ["get", "kind"], "vertex"],
          paint: {
            "circle-radius": [
              "case",
              ["==", ["get", "snap"], true],
              7.5,
              ["==", ["get", "hot"], true],
              7,
              ["==", ["get", "touch"], true],
              7.5,
              5.5,
            ],
            "circle-color": [
              "case",
              ["==", ["get", "valid"], false],
              "#FCA5A5",
              ["==", ["get", "snap"], true],
              "#F4F1EA",
              "#F4F1EA",
            ],
          },
        });
      }

      this._bindMapCanvasEvents();
    }

    _bindUI() {
      if (this._drawBtn) {
        this._drawBtn.addEventListener("click", () => this.enterDrawMode());
      }
      if (this._editBtn) {
        this._editBtn.addEventListener("click", () => this.enterDrawMode());
      }
      if (this._clearPanelBtn) {
        this._clearPanelBtn.addEventListener("click", () => this.clearRoof());
      }

      if (this._undoBtn) {
        this._undoBtn.addEventListener("click", () => this.undo());
      }
      if (this._redoBtn) {
        this._redoBtn.addEventListener("click", () => this.redo());
      }
      if (this._clearBarBtn) {
        this._clearBarBtn.addEventListener("click", () => {
          this._hidePointMenu();
          this._showClearConfirm(true);
        });
      }
      if (this._clearYesBtn) {
        this._clearYesBtn.addEventListener("click", () => {
          this._showClearConfirm(false);
          this._resetDrawingAfterClear();
        });
      }
      if (this._clearNoBtn) {
        this._clearNoBtn.addEventListener("click", () => {
          this._showClearConfirm(false);
        });
      }
      if (this._cancelBtn) {
        this._cancelBtn.addEventListener("click", () => this.cancelDrawMode());
      }
      if (this._doneBtn) {
        this._doneBtn.addEventListener("click", () => this._handleDoneClick());
      }

      if (this._deletePtBtn) {
        this._deletePtBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const idx = this._deleteTargetIdx;
          this._hidePointMenu();
          if (idx >= 0) this._deleteCorner(idx);
        });
      }

      document.addEventListener("click", (e) => {
        if (
          this._pointMenu &&
          !this._pointMenu.classList.contains("hidden") &&
          !this._pointMenu.contains(e.target)
        ) {
          this._hidePointMenu();
        }
      });

      document.addEventListener("keydown", (e) => this._onKeyDown(e), { capture: true });
    }

    _bindMapCanvasEvents() {
      const canvas = this.map.getCanvas();
      if (!canvas) return;

      const relPos = (clientX, clientY) => {
        const rect = canvas.getBoundingClientRect();
        return { x: clientX - rect.left, y: clientY - rect.top };
      };

      // Touch capture prevents MapLibre single-finger dragPan from stealing handle/poly drags,
      // while leaving 2+ finger pinch-zoom completely untouched.
      canvas.addEventListener(
        "touchstart",
        (e) => {
          if (!this._active) return;
          if (e.touches.length >= 2) {
            this._multiTouch = true;
            this._clearLongPress();
            this._tapCandidate = null;
            if (this._dragState && this._dragStartSnapshot) {
              this._restoreSnapshot(this._dragStartSnapshot);
              this._dragState = null;
              this._dragStartSnapshot = null;
            }
            try {
              this.map.dragPan.enable();
            } catch {}
            return;
          }

          this._multiTouch = false;
          this._isTouchInput = true;
          if (this._phase === "editing" && e.touches.length === 1) {
            const p = relPos(e.touches[0].clientX, e.touches[0].clientY);
            const hit = this._findHit(p.x, p.y, true);
            if (hit) {
              try {
                this.map.dragPan.disable();
              } catch {}
            }
          }
        },
        { capture: true, passive: true }
      );

      canvas.addEventListener(
        "touchend",
        (e) => {
          if (!this._active) return;
          if (e.touches.length === 0) {
            this._multiTouch = false;
          }
        },
        { capture: true, passive: true }
      );

      canvas.addEventListener("pointerdown", (e) => {
        if (!this._active || this._multiTouch) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (e.isPrimary === false) return;

        this._hidePointMenu();
        this._isTouchInput = e.pointerType === "touch";
        const pos = relPos(e.clientX, e.clientY);

        if (this._phase === "drawing") {
          this._tapCandidate = {
            pointerId: e.pointerId,
            startX: pos.x,
            startY: pos.y,
            startTime: performance.now(),
            isTouch: this._isTouchInput,
            moved: false,
          };
          return;
        }

        // Editing mode hit test
        const hit = this._findHit(pos.x, pos.y, this._isTouchInput);
        if (!hit) return;

        try {
          this.map.dragPan.disable();
        } catch {}
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {}

        this._dragStartSnapshot = this._cloneState();

        if (hit.type === "corner") {
          this._dragState = {
            mode: "corner",
            index: hit.index,
            pointerId: e.pointerId,
            isTouch: this._isTouchInput,
            startX: pos.x,
            startY: pos.y,
            moved: false,
          };
          if (this._isTouchInput && this._points.length > 3) {
            const clientX = e.clientX;
            const clientY = e.clientY;
            const cornerIdx = hit.index;
            this._clearLongPress();
            this._longPressTimer = setTimeout(() => {
              this._longPressTimer = null;
              if (this._dragState && !this._dragState.moved) {
                this._dragState = null;
                this._dragStartSnapshot = null;
                try {
                  this.map.dragPan.enable();
                } catch {}
                this._showPointMenu(cornerIdx, clientX, clientY - 46);
              }
            }, 460);
          }
        } else if (hit.type === "midpoint") {
          this._dragState = {
            mode: "midpoint-pending",
            edgeIndex: hit.edgeIndex,
            pointerId: e.pointerId,
            isTouch: this._isTouchInput,
            startX: pos.x,
            startY: pos.y,
            moved: false,
          };
        } else if (hit.type === "polygon") {
          const startLngLat = this.map.unproject([pos.x, pos.y]);
          this._dragState = {
            mode: "polygon",
            pointerId: e.pointerId,
            isTouch: this._isTouchInput,
            startX: pos.x,
            startY: pos.y,
            startLngLat,
            origPoints: clonePoints(this._points),
            moved: false,
          };
        }
      });

      canvas.addEventListener("pointermove", (e) => {
        if (!this._active || this._multiTouch) return;
        const pos = relPos(e.clientX, e.clientY);

        if (this._tapCandidate && e.pointerId === this._tapCandidate.pointerId) {
          const dx = pos.x - this._tapCandidate.startX;
          const dy = pos.y - this._tapCandidate.startY;
          if (dx * dx + dy * dy > 36) {
            this._tapCandidate.moved = true;
          }
        }

        if (this._phase === "drawing") {
          this._updateDrawingCursor(pos, e.pointerType === "touch");
          return;
        }

        if (this._dragState && e.pointerId === this._dragState.pointerId) {
          const dx = pos.x - this._dragState.startX;
          const dy = pos.y - this._dragState.startY;
          const dist2 = dx * dx + dy * dy;

          if (dist2 > 16) {
            this._dragState.moved = true;
            this._clearLongPress();
          }

          if (this._dragState.mode === "midpoint-pending") {
            if (dist2 < 9) return;
            const insertAt = this._dragState.edgeIndex + 1;
            const ll = this.map.unproject([pos.x, pos.y]);
            this._points.splice(insertAt, 0, [ll.lng, ll.lat]);
            this._dragState.mode = "corner";
            this._dragState.index = insertAt;
            this._dragState.moved = true;
            canvas.style.cursor = "grabbing";
            this._onEditingGeometryChanged(true);
            return;
          }

          if (this._dragState.mode === "corner") {
            const ll = this.map.unproject([pos.x, pos.y]);
            this._points[this._dragState.index] = [ll.lng, ll.lat];
            this._hoveredCorner = this._dragState.index;
            canvas.style.cursor = "grabbing";
            this._onEditingGeometryChanged(true);
          } else if (this._dragState.mode === "polygon") {
            const cur = this.map.unproject([pos.x, pos.y]);
            const dLng = cur.lng - this._dragState.startLngLat.lng;
            const dLat = cur.lat - this._dragState.startLngLat.lat;
            this._points = this._dragState.origPoints.map(([x, y]) => [x + dLng, y + dLat]);
            canvas.style.cursor = "grabbing";
            this._onEditingGeometryChanged(true);
          }
          return;
        }

        // Idle hover in editing mode
        const hit = this._findHit(pos.x, pos.y, false);
        const prevCorner = this._hoveredCorner;
        const prevMid = this._hoveredMid;
        this._hoveredCorner = hit && hit.type === "corner" ? hit.index : -1;
        this._hoveredMid = hit && hit.type === "midpoint" ? hit.edgeIndex : -1;
        canvas.style.cursor = hit
          ? hit.type === "polygon"
            ? "move"
            : "grab"
          : "";
        if (prevCorner !== this._hoveredCorner || prevMid !== this._hoveredMid) {
          this._scheduleSketchRender();
        }
      });

      const finishPointer = (e) => {
        if (!this._active) return;
        this._clearLongPress();

        try {
          this.map.dragPan.enable();
        } catch {}
        try {
          if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
            canvas.releasePointerCapture(e.pointerId);
          }
        } catch {}

        if (this._dragState && e.pointerId === this._dragState.pointerId) {
          const moved = this._dragState.moved;
          this._dragState = null;
          canvas.style.cursor = "";
          if (moved && this._dragStartSnapshot && !this._pointsEqual(this._dragStartSnapshot.points, this._points)) {
            this._undoStack.push(this._dragStartSnapshot);
            this._redoStack = [];
            this._onEditingGeometryChanged(false);
          } else {
            this._dragStartSnapshot = null;
            this._scheduleSketchRender();
          }
          return;
        }

        if (
          this._phase === "drawing" &&
          this._tapCandidate &&
          e.pointerId === this._tapCandidate.pointerId
        ) {
          const cand = this._tapCandidate;
          this._tapCandidate = null;
          if (
            cand.moved ||
            this._multiTouch ||
            e.type === "pointercancel" ||
            performance.now() - cand.startTime > 480
          ) {
            return;
          }

          const pos = relPos(e.clientX, e.clientY);
          this._handleDrawingTap(pos, cand.isTouch);
        }
      };

      canvas.addEventListener("pointerup", finishPointer);
      canvas.addEventListener("pointercancel", finishPointer);

      canvas.addEventListener("dblclick", (e) => {
        if (!this._active || this._phase !== "drawing") return;
        e.preventDefault();
        if (this._points.length >= 3) {
          this._finishPolygon();
        }
      });

      canvas.addEventListener("contextmenu", (e) => {
        if (!this._active || this._phase !== "editing") return;
        const pos = relPos(e.clientX, e.clientY);
        const hit = this._findHit(pos.x, pos.y, false);
        if (hit && hit.type === "corner") {
          e.preventDefault();
          if (this._points.length > 3) {
            this._showPointMenu(hit.index, e.clientX, e.clientY);
          } else {
            this._setTransientHint("At least 3 corners are required");
          }
        }
      });

      canvas.addEventListener("mouseleave", () => {
        if (this._active && this._phase === "drawing") {
          this._cursorLngLat = null;
          this._snapToStart = false;
          this._scheduleSketchRender();
        }
      });
    }

    _onKeyDown(e) {
      if (!this._active) return;

      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (mod && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        this.redo();
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this._pointMenu && !this._pointMenu.classList.contains("hidden")) {
          this._hidePointMenu();
          return;
        }
        if (this._clearConfirmEl && !this._clearConfirmEl.classList.contains("hidden")) {
          this._showClearConfirm(false);
          return;
        }
        this.cancelDrawMode();
        return;
      }

      if (e.key === "Enter") {
        if (this._toolbar && this._toolbar.contains(e.target)) return;
        e.preventDefault();
        this._handleDoneClick();
      }
    }

    isActive() {
      return this._active;
    }

    isDrawing() {
      return this._active && this._phase === "drawing";
    }

    enterDrawMode() {
      if (!this.map) return;

      this._active = true;
      document.body.classList.add("roof-mode");
      document.body.classList.remove("sheet-expanded");

      // Snapshot state before entering so Cancel restores previous view & results
      const capEl = document.getElementById("system-capacity");
      const currentCamera = {
        center: this.map.getCenter().toArray(),
        zoom: this.map.getZoom(),
      };
      this._savedCamera = currentCamera;

      const hadRoof = this._phase === "editing" && this._points.length >= 3 && this._lastStats;
      this._entrySnapshot = {
        hadRoof: Boolean(hadRoof),
        points: clonePoints(hadRoof ? this._points : []),
        phase: hadRoof ? "editing" : "drawing",
        panelFeatures: [...this._lastValidPanelFeatures],
        stats: this._lastStats ? { ...this._lastStats } : null,
        capacityVal: capEl ? capEl.value : "5",
        camera: currentCamera,
      };

      this._undoStack = [];
      this._redoStack = [];
      this._cursorLngLat = null;
      this._snapToStart = false;
      this._showClearConfirm(false);
      this._hidePointMenu();

      if (hadRoof) {
        this._phase = "editing";
      } else {
        this._points = [];
        this._phase = "drawing";
        this._isValid = true;
        this._invalidMsg = "";
      }

      try {
        this.map.doubleClickZoom.disable();
      } catch {}

      if (this.map.getLayer("ecogrid-esri-sat-layer")) {
        this.map.setLayoutProperty("ecogrid-esri-sat-layer", "visibility", "visible");
      }
      if (this.map.getLayer("ecogrid-solar-heatmap")) {
        this.map.setLayoutProperty("ecogrid-solar-heatmap", "visibility", "none");
      }

      // Zoom closely to selected pin for crisp satellite roof tracing
      const pin = this.getPinCoords ? this.getPinCoords() : null;
      if (pin) {
        const isMobile = window.innerWidth <= 768;
        this.map.flyTo({
          center: [pin.lon, pin.lat],
          zoom: Math.max(this.map.getZoom(), 18.6),
          pitch: 0,
          bearing: 0,
          padding: isMobile
            ? { top: 112, bottom: Math.round(window.innerHeight * 0.45), left: 16, right: 16 }
            : { top: 80, bottom: 130, left: 48, right: 420 },
          duration: 750,
          essential: true,
        });
      }

      if (this._toolbar) this._toolbar.classList.remove("hidden");
      this._scheduleSketchRender();
      this._updateToolbarUI();
    }

    cancelDrawMode() {
      if (!this._active) return;
      clearTimeout(this._pvwattsTimer);
      clearTimeout(this._packThrottleTimer);

      const snap = this._entrySnapshot;
      this._deactivateEditorChrome();

      if (snap) {
        this._points = clonePoints(snap.points);
        this._phase = snap.hadRoof ? "editing" : "drawing";
        this._lastValidPanelFeatures = [...snap.panelFeatures];
        this._lastValidStats = snap.stats ? { ...snap.stats } : null;
        this._lastStats = snap.stats ? { ...snap.stats } : null;
        this._isValid = true;
        this._invalidMsg = "";

        this._setPanelsGeoJSON(this._lastValidPanelFeatures);

        const capEl = document.getElementById("system-capacity");
        const prevCap = capEl ? capEl.value : "";
        if (snap.hadRoof && snap.stats) {
          const areaTxt = global.EcoUnits
            ? global.EcoUnits.formatArea(snap.stats.footprintM2)
            : `${snap.stats.footprintM2} m²`;
          if (this._panelStatsText) {
            this._panelStatsText.textContent = `${snap.stats.panelCount} panels · ${snap.stats.systemKw.toFixed(1)} kW (${areaTxt} roof)`;
          }
          if (this._panelSummary) this._panelSummary.classList.remove("hidden");
          if (this._drawBtn) this._drawBtn.classList.add("hidden");
        } else {
          if (this._panelSummary) this._panelSummary.classList.add("hidden");
          if (this._drawBtn) this._drawBtn.classList.remove("hidden");
        }

        if (capEl && snap.capacityVal && prevCap !== snap.capacityVal) {
          capEl.value = snap.capacityVal;
          if (this.onCapacityChange) {
            this.onCapacityChange(Number(snap.capacityVal));
          }
        }

        if (snap.camera) {
          this.map.easeTo({
            center: snap.camera.center,
            zoom: snap.camera.zoom,
            duration: 550,
          });
        }
      }

      this._undoStack = [];
      this._redoStack = [];
      this._entrySnapshot = null;
      this._savedCamera = null;
      this._scheduleSketchRender();
    }

    exitDrawMode() {
      if (!this._active) return;
      this._deactivateEditorChrome();

      if (this._savedCamera) {
        const targetZoom = Math.min(this.map.getZoom(), Math.max(this._savedCamera.zoom, 11));
        this.map.easeTo({ zoom: targetZoom, duration: 550 });
        this._savedCamera = null;
      }

      this._undoStack = [];
      this._redoStack = [];
      this._entrySnapshot = null;
      this._scheduleSketchRender();
    }

    _deactivateEditorChrome() {
      this._active = false;
      this._dragState = null;
      this._dragStartSnapshot = null;
      this._tapCandidate = null;
      this._cursorLngLat = null;
      this._snapToStart = false;
      this._clearLongPress();
      this._showClearConfirm(false);
      this._hidePointMenu();
      document.body.classList.remove("roof-mode");

      try {
        this.map.dragPan.enable();
      } catch {}
      try {
        this.map.doubleClickZoom.enable();
      } catch {}
      const canvas = this.map.getCanvas();
      if (canvas) canvas.style.cursor = "";

      if (this.map.getLayer("ecogrid-esri-sat-layer")) {
        this.map.setLayoutProperty("ecogrid-esri-sat-layer", "visibility", "none");
      }
      if (this.map.getLayer("ecogrid-solar-heatmap")) {
        this.map.setLayoutProperty("ecogrid-solar-heatmap", "visibility", "visible");
      }
      if (this._toolbar) this._toolbar.classList.add("hidden");
    }

    clearRoof() {
      clearTimeout(this._pvwattsTimer);
      clearTimeout(this._packThrottleTimer);
      this._points = [];
      this._phase = "drawing";
      this._undoStack = [];
      this._redoStack = [];
      this._isValid = true;
      this._invalidMsg = "";
      this._lastStats = null;
      this._lastValidPanelFeatures = [];
      this._lastValidStats = null;
      this._setPanelsGeoJSON([]);
      this._scheduleSketchRender();
      this._updateToolbarUI();

      if (this._panelSummary) this._panelSummary.classList.add("hidden");
      if (this._drawBtn) this._drawBtn.classList.remove("hidden");
    }

    _resetDrawingAfterClear() {
      this.clearRoof();
      this._cursorLngLat = null;
      this._snapToStart = false;
      this._updateToolbarUI();
    }

    undo() {
      if (!this._active || this._undoStack.length === 0) return;
      this._hidePointMenu();
      this._showClearConfirm(false);
      this._redoStack.push(this._cloneState());
      const prev = this._undoStack.pop();
      this._restoreSnapshot(prev);
    }

    redo() {
      if (!this._active || this._redoStack.length === 0) return;
      this._hidePointMenu();
      this._showClearConfirm(false);
      this._undoStack.push(this._cloneState());
      const next = this._redoStack.pop();
      this._restoreSnapshot(next);
    }

    _cloneState() {
      return {
        points: clonePoints(this._points),
        phase: this._phase,
      };
    }

    _pointsEqual(a, b) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (Math.abs(a[i][0] - b[i][0]) > 1e-10 || Math.abs(a[i][1] - b[i][1]) > 1e-10) {
          return false;
        }
      }
      return true;
    }

    _restoreSnapshot(snap) {
      this._points = clonePoints(snap.points);
      this._phase = snap.phase;
      this._snapToStart = false;

      if (this._phase === "editing" && this._points.length >= 3) {
        this._evaluateRoofNow(false);
      } else {
        this._isValid = true;
        this._invalidMsg = "";
        this._lastStats = null;
        this._setPanelsGeoJSON([]);
        this._lastValidPanelFeatures = [];
        this._lastValidStats = null;
        if (this._panelSummary) this._panelSummary.classList.add("hidden");
        if (this._drawBtn) this._drawBtn.classList.remove("hidden");
        this._scheduleSketchRender();
        this._updateToolbarUI();
      }
    }

    _handleDoneClick() {
      if (this._phase === "drawing") {
        if (this._points.length < 3) return;
        this._finishPolygon();
        if (this._isValid) {
          this.exitDrawMode();
        }
        return;
      }

      if (this._points.length >= 3 && this._isValid) {
        this.exitDrawMode();
      }
    }

    _handleDrawingTap(pos, isTouch) {
      const n = this._points.length;

      // Snap close if clicking/tapping point 0 with >= 3 vertices
      if (n >= 3) {
        const snapR = isTouch ? 24 : 16;
        const p0 = this.map.project(this._points[0]);
        if (Math.hypot(pos.x - p0.x, pos.y - p0.y) <= snapR) {
          this._finishPolygon();
          return;
        }
      }

      // Guard: don't add a point on top of an existing handle
      const handleR = isTouch ? 22 : 14;
      for (let i = 0; i < n; i++) {
        const pi = this.map.project(this._points[i]);
        if (Math.hypot(pos.x - pi.x, pos.y - pi.y) <= handleR) {
          return;
        }
      }

      // Guard: ignore accidental double-taps (< 320ms and < 18px)
      const now = performance.now();
      if (
        this._lastTap &&
        now - this._lastTap.time < 320 &&
        Math.hypot(pos.x - this._lastTap.x, pos.y - this._lastTap.y) < 18
      ) {
        return;
      }
      this._lastTap = { x: pos.x, y: pos.y, time: now };

      const ll = this.map.unproject([pos.x, pos.y]);
      this._undoStack.push(this._cloneState());
      this._redoStack = [];
      this._points.push([ll.lng, ll.lat]);

      if (this._points.length >= 3) {
        this._updateLiveDrawingStats();
      }
      this._scheduleSketchRender();
      this._updateToolbarUI();
    }

    _finishPolygon() {
      if (this._points.length < 3) return;
      this._undoStack.push(this._cloneState());
      this._redoStack = [];
      this._phase = "editing";
      this._cursorLngLat = null;
      this._snapToStart = false;
      this._evaluateRoofNow(false);
    }

    _deleteCorner(idx) {
      if (idx < 0 || idx >= this._points.length || this._points.length <= 3) return;
      this._undoStack.push(this._cloneState());
      this._redoStack = [];
      this._points.splice(idx, 1);
      this._evaluateRoofNow(false);
    }

    _updateDrawingCursor(pos, isTouch) {
      const n = this._points.length;
      const ll = this.map.unproject([pos.x, pos.y]);
      this._snapToStart = false;

      if (n >= 3) {
        const p0 = this.map.project(this._points[0]);
        const snapR = isTouch ? 24 : 16;
        if (Math.hypot(pos.x - p0.x, pos.y - p0.y) <= snapR) {
          this._snapToStart = true;
          this._cursorLngLat = [this._points[0][0], this._points[0][1]];
        } else {
          this._cursorLngLat = [ll.lng, ll.lat];
        }
      } else {
        this._cursorLngLat = [ll.lng, ll.lat];
      }

      const canvas = this.map.getCanvas();
      if (canvas) {
        canvas.style.cursor = this._snapToStart ? "pointer" : "crosshair";
      }

      if (n >= 2) {
        this._updateLiveDrawingStats();
      }
      this._scheduleSketchRender();
    }

    _findHit(px, py, isTouch) {
      const cornerR = isTouch ? 24 : 13;
      const midR = isTouch ? 20 : 10;

      let bestCorner = -1;
      let bestCornerDist = cornerR;
      for (let i = 0; i < this._points.length; i++) {
        const s = this.map.project(this._points[i]);
        const d = Math.hypot(px - s.x, py - s.y);
        if (d <= bestCornerDist) {
          bestCornerDist = d;
          bestCorner = i;
        }
      }
      if (bestCorner >= 0) return { type: "corner", index: bestCorner };

      if (this._phase === "editing" && this._points.length >= 3) {
        let bestMid = -1;
        let bestMidDist = midR;
        const n = this._points.length;
        for (let i = 0; i < n; i++) {
          const a = this._points[i];
          const b = this._points[(i + 1) % n];
          const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
          const s = this.map.project(mid);
          const d = Math.hypot(px - s.x, py - s.y);
          if (d <= bestMidDist) {
            bestMidDist = d;
            bestMid = i;
          }
        }
        if (bestMid >= 0) return { type: "midpoint", edgeIndex: bestMid };

        const ll = this.map.unproject([px, py]);
        const closed = [...this._points, this._points[0]];
        if (pointInRing(ll.lng, ll.lat, closed)) {
          return { type: "polygon" };
        }
      }

      return null;
    }

    _validatePolygon(pts) {
      if (!global.turf || pts.length < 3) {
        return { valid: false, reason: "small", message: "Add at least 3 corners." };
      }
      const ring = [...pts, pts[0]];
      const poly = global.turf.polygon([ring]);

      const kinks = global.turf.kinks(poly);
      if (kinks && kinks.features && kinks.features.length > 0) {
        return {
          valid: false,
          reason: "kinks",
          message: "Edges can't cross. Drag a corner to fix it.",
          poly,
        };
      }

      const area = global.turf.area(poly);
      if (!Number.isFinite(area) || area < MIN_ROOF_AREA_M2) {
        return {
          valid: false,
          reason: "small",
          message: "Roof area is too small. Drag corners outward to expand.",
          poly,
        };
      }

      return { valid: true, reason: "", message: "", poly, area };
    }

    _updateLiveDrawingStats() {
      if (!global.turf || this._points.length < 2) return;
      const previewPts =
        this._cursorLngLat && !this._snapToStart
          ? [...this._points, this._cursorLngLat]
          : [...this._points];

      if (previewPts.length < 3) {
        if (this._liveStatsEl) {
          this._liveStatsEl.textContent = `${this._points.length} corner${this._points.length === 1 ? "" : "s"}`;
        }
        return;
      }

      const check = this._validatePolygon(previewPts);
      if (!check.valid) {
        const roughArea = check.poly ? Math.round(global.turf.area(check.poly)) : 0;
        const roughTxt = global.EcoUnits ? global.EcoUnits.formatArea(roughArea) : `${roughArea} m²`;
        if (this._liveStatsEl) {
          this._liveStatsEl.textContent = `${roughTxt} · adjusting...`;
        }
        return;
      }

      const usableM2 = check.area * USABLE_FACTOR;
      const estPanels = Math.max(0, Math.floor(usableM2 / PANEL_AREA_M2));
      const areaTxt = global.EcoUnits ? global.EcoUnits.formatArea(check.area) : `${Math.round(check.area)} m²`;
      if (this._liveStatsEl) {
        this._liveStatsEl.textContent = `${areaTxt} · ~${estPanels} panels preview`;
      }
    }

    _onEditingGeometryChanged(isLiveDrag) {
      this._scheduleSketchRender();

      const now = performance.now();
      if (isLiveDrag) {
        if (now - this._lastPackTime >= 55) {
          this._lastPackTime = now;
          this._evaluateRoofNow(true);
        } else if (!this._packThrottleTimer) {
          this._packThrottleTimer = setTimeout(() => {
            this._packThrottleTimer = null;
            this._lastPackTime = performance.now();
            if (this._phase === "editing" && this._points.length >= 3) {
              this._evaluateRoofNow(true);
            }
          }, 60);
        }
      } else {
        clearTimeout(this._packThrottleTimer);
        this._packThrottleTimer = null;
        this._evaluateRoofNow(false);
      }
    }

    _evaluateRoofNow(isLiveDrag) {
      if (!global.turf || this._points.length < 3) return;

      const check = this._validatePolygon(this._points);
      this._isValid = check.valid;
      this._invalidMsg = check.message || "";

      if (!check.valid) {
        // Keep last valid packed panel layout until user fixes corners
        if (this._lastValidPanelFeatures.length > 0) {
          this._setPanelsGeoJSON(this._lastValidPanelFeatures);
        }
        if (this._liveStatsEl) {
          this._liveStatsEl.textContent = this._lastValidStats
            ? `Invalid shape · keeping ${this._lastValidStats.panelCount} panels (${this._lastValidStats.systemKw.toFixed(1)} kW)`
            : "Adjust corners to form a valid roof";
        }
        this._scheduleSketchRender();
        this._updateToolbarUI();
        return;
      }

      const footprintM2 = check.area;
      const usableM2 = footprintM2 * USABLE_FACTOR;
      const packed = this._packPanelsAligned(check.poly, usableM2);

      this._lastValidPanelFeatures = packed.features;
      this._setPanelsGeoJSON(packed.features);

      const panelCount = packed.features.length;
      const systemKw = panelCount > 0 ? Number(((panelCount * PANEL_WATTS) / 1000).toFixed(1)) : 0;

      const stats = {
        footprintM2: Math.round(footprintM2),
        usableM2: Math.round(usableM2),
        panelCount,
        systemKw,
      };
      this._lastStats = stats;
      this._lastValidStats = { ...stats };

      const fpTxt = global.EcoUnits ? global.EcoUnits.formatArea(stats.footprintM2) : `${stats.footprintM2} m²`;
      const usTxt = global.EcoUnits ? global.EcoUnits.formatArea(stats.usableM2) : `${stats.usableM2} m²`;
      const summaryLine = `${panelCount} panels (${systemKw.toFixed(1)} kW) · ${fpTxt} footprint (${usTxt} usable)`;
      if (this._liveStatsEl) this._liveStatsEl.textContent = summaryLine;
      if (this._panelStatsText) {
        this._panelStatsText.textContent = `${panelCount} panels · ${systemKw.toFixed(1)} kW (${fpTxt} roof)`;
      }
      if (this._panelSummary) this._panelSummary.classList.remove("hidden");
      if (this._drawBtn) this._drawBtn.classList.add("hidden");

      if (!isLiveDrag && panelCount > 0 && this.onCapacityChange) {
        clearTimeout(this._pvwattsTimer);
        this._pvwattsTimer = setTimeout(() => {
          this.onCapacityChange(Math.max(0.5, systemKw));
        }, 380);
      }

      this._scheduleSketchRender();
      this._updateToolbarUI();
    }

    _scheduleSketchRender() {
      if (this._sketchRaf) return;
      this._sketchRaf = requestAnimationFrame(() => {
        this._sketchRaf = null;
        this._renderSketchGeoJSON();
      });
    }

    _renderSketchGeoJSON() {
      if (!this.map) return;
      const src = this.map.getSource("ecogrid-roof-sketch");
      if (!src) return;

      const features = [];
      const n = this._points.length;

      if (this._active || n >= 3) {
        if (this._phase === "drawing") {
          // 1. Live filled preview once >= 3 points
          const previewPts =
            n >= 3 && this._cursorLngLat && !this._snapToStart
              ? [...this._points, this._cursorLngLat]
              : [...this._points];

          if (previewPts.length >= 3) {
            features.push({
              type: "Feature",
              properties: { kind: "poly-fill", phase: "drawing", valid: true },
              geometry: { type: "Polygon", coordinates: [[...previewPts, previewPts[0]]] },
            });
          }

          // 2. Placed solid polyline edges
          if (n >= 2) {
            features.push({
              type: "Feature",
              properties: { kind: "edge", active: true, valid: true },
              geometry: { type: "LineString", coordinates: this._points },
            });
          }

          // 3. Dashed live preview lines from last point to cursor (& back to start)
          if (n >= 1 && this._cursorLngLat) {
            features.push({
              type: "Feature",
              properties: { kind: "preview-line", closing: false },
              geometry: {
                type: "LineString",
                coordinates: [this._points[n - 1], this._cursorLngLat],
              },
            });
            if (n >= 2 && !this._snapToStart) {
              features.push({
                type: "Feature",
                properties: { kind: "preview-line", closing: true },
                geometry: {
                  type: "LineString",
                  coordinates: [this._cursorLngLat, this._points[0]],
                },
              });
            }
          }

          // 4. Corner vertices placed so far
          for (let i = 0; i < n; i++) {
            features.push({
              type: "Feature",
              properties: {
                kind: "vertex",
                index: i,
                valid: true,
                snap: i === 0 && this._snapToStart,
                hot: false,
                touch: this._isTouchInput,
              },
              geometry: { type: "Point", coordinates: this._points[i] },
            });
          }
        } else if (n >= 3) {
          // Editing / finished polygon
          const ring = [...this._points, this._points[0]];
          features.push({
            type: "Feature",
            properties: { kind: "poly-fill", phase: "editing", valid: this._isValid },
            geometry: { type: "Polygon", coordinates: [ring] },
          });
          features.push({
            type: "Feature",
            properties: { kind: "edge", active: this._active, valid: this._isValid },
            geometry: { type: "LineString", coordinates: ring },
          });

          if (this._active) {
            for (let i = 0; i < n; i++) {
              const a = this._points[i];
              const b = this._points[(i + 1) % n];
              features.push({
                type: "Feature",
                properties: {
                  kind: "midpoint",
                  edgeIndex: i,
                  hot: this._hoveredMid === i,
                },
                geometry: {
                  type: "Point",
                  coordinates: [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5],
                },
              });

              features.push({
                type: "Feature",
                properties: {
                  kind: "vertex",
                  index: i,
                  valid: this._isValid,
                  snap: false,
                  hot: this._hoveredCorner === i,
                  touch: this._isTouchInput,
                },
                geometry: { type: "Point", coordinates: this._points[i] },
              });
            }
          }
        }
      }

      src.setData({ type: "FeatureCollection", features });
    }

    _updateToolbarUI() {
      const n = this._points.length;

      if (this._hintEl) {
        if (this._phase === "drawing") {
          if (n === 0) {
            this._hintEl.textContent = "Click the corners of your roof";
          } else if (n < 3) {
            this._hintEl.textContent = "Keep going: click to add a corner (at least 3)";
          } else {
            this._hintEl.textContent = "Double-click or press Done to finish";
          }
        } else {
          this._hintEl.textContent =
            "Drag corners or midpoints to edit · Right-click corner to delete";
        }
      }

      if (this._liveStatsEl && n === 0) {
        const zeroArea = global.EcoUnits ? global.EcoUnits.formatArea(0) : "0 m²";
        this._liveStatsEl.textContent = `${zeroArea} · 0 panels`;
      }

      if (this._invalidEl) {
        const showErr = this._phase === "editing" && !this._isValid && Boolean(this._invalidMsg);
        this._invalidEl.textContent = showErr ? this._invalidMsg : "";
        this._invalidEl.classList.toggle("hidden", !showErr);
      }

      if (this._undoBtn) this._undoBtn.disabled = this._undoStack.length === 0;
      if (this._redoBtn) this._redoBtn.disabled = this._redoStack.length === 0;
      if (this._clearBarBtn) this._clearBarBtn.disabled = n === 0;

      if (this._doneBtn) {
        const canFinish =
          (this._phase === "drawing" && n >= 3) ||
          (this._phase === "editing" && n >= 3 && this._isValid);
        this._doneBtn.disabled = !canFinish;
      }
    }

    _setTransientHint(msg) {
      if (!this._hintEl) return;
      this._hintEl.textContent = msg;
      setTimeout(() => {
        if (this._active) this._updateToolbarUI();
      }, 2200);
    }

    _showClearConfirm(show) {
      if (this._clearConfirmEl) this._clearConfirmEl.classList.toggle("hidden", !show);
      if (this._actionsEl) this._actionsEl.classList.toggle("hidden", show);
    }

    _showPointMenu(index, clientX, clientY) {
      if (!this._pointMenu) return;
      this._deleteTargetIdx = index;
      const x = Math.max(12, Math.min(window.innerWidth - 150, clientX - 58));
      const y = Math.max(12, Math.min(window.innerHeight - 60, clientY - 12));
      this._pointMenu.style.left = `${Math.round(x)}px`;
      this._pointMenu.style.top = `${Math.round(y)}px`;
      this._pointMenu.classList.remove("hidden");
    }

    _hidePointMenu() {
      this._deleteTargetIdx = -1;
      if (this._pointMenu) this._pointMenu.classList.add("hidden");
    }

    _clearLongPress() {
      if (this._longPressTimer) {
        clearTimeout(this._longPressTimer);
        this._longPressTimer = null;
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

    refreshUnitLabels() {
      const s = this._lastValidStats;
      if (s && s.panelCount > 0) {
        const fpTxt = global.EcoUnits ? global.EcoUnits.formatArea(s.footprintM2) : `${s.footprintM2} m²`;
        const usTxt = global.EcoUnits ? global.EcoUnits.formatArea(s.usableM2) : `${s.usableM2} m²`;
        if (this._panelStatsText) {
          this._panelStatsText.textContent = `${s.panelCount} panels · ${s.systemKw.toFixed(1)} kW (${fpTxt} roof)`;
        }
        if (this._liveStatsEl && this._active) {
          this._liveStatsEl.textContent = `${s.panelCount} panels (${s.systemKw.toFixed(1)} kW) · ${fpTxt} footprint (${usTxt} usable)`;
        }
      } else if (this._liveStatsEl && this._active && this._points.length === 0) {
        const zeroArea = global.EcoUnits ? global.EcoUnits.formatArea(0) : "0 m²";
        this._liveStatsEl.textContent = `${zeroArea} · 0 panels`;
      }
    }
  }

  global.EcoRoofTool = EcoRoofTool;
})(window);
