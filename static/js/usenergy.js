/**
 * static/js/usenergy.js
 * Static US state electricity price & generation mix loader, spatial lookup,
 * and fast equirectangular GPU texture rasterizer (50 states + DC, EIA data).
 *
 * Zero external API calls — loads /data/us-energy.json and /data/us-states.json once.
 */

(function (global) {
  "use strict";

  const US_BOUNDS = {
    lonMin: -180.0,
    lonMax: -64.0,
    latMin: 17.0,
    latMax: 72.0,
  };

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

  function pointInRings(lon, lat, rings) {
    let inside = false;
    for (let i = 0; i < rings.length; i++) {
      if (pointInRing(lon, lat, rings[i])) inside = !inside;
    }
    return inside;
  }

  class EcoUsEnergy {
    constructor() {
      this._ready = false;
      this._loadPromise = null;
      this._meta = null;
      this._statesByCode = {};
      this._geojson = null;
      this._spatialFeatures = [];
    }

    async load() {
      if (this._ready) return this.getSummary();
      if (this._loadPromise) return this._loadPromise;

      this._loadPromise = (async () => {
        const [energyRes, geoRes] = await Promise.all([
          fetch("/data/us-energy.json?v=2025"),
          fetch("/data/us-states.json"),
        ]);
        if (!energyRes.ok) throw new Error(`Failed to load /data/us-energy.json (${energyRes.status})`);
        if (!geoRes.ok) throw new Error(`Failed to load /data/us-states.json (${geoRes.status})`);

        const energyJson = await energyRes.json();
        const geoJson = await geoRes.json();

        this._meta = energyJson.meta || {};
        this._statesByCode = energyJson.states || {};
        this._geojson = geoJson;
        this._spatialFeatures = [];

        for (const feat of geoJson.features || []) {
          const code = feat.properties && feat.properties.code;
          const stateData = code ? this._statesByCode[code] : null;
          if (!stateData || !feat.geometry) continue;

          const geom = feat.geometry;
          const polygons =
            geom.type === "Polygon"
              ? [geom.coordinates]
              : geom.type === "MultiPolygon"
              ? geom.coordinates
              : [];

          let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
          for (const poly of polygons) {
            for (const ring of poly) {
              for (const pt of ring) {
                if (pt[0] < minLon) minLon = pt[0];
                if (pt[0] > maxLon) maxLon = pt[0];
                if (pt[1] < minLat) minLat = pt[1];
                if (pt[1] > maxLat) maxLat = pt[1];
              }
            }
          }

          this._spatialFeatures.push({
            code,
            state: stateData,
            polygons,
            bbox: [minLon, minLat, maxLon, maxLat],
          });
        }

        this._ready = true;
        return this.getSummary();
      })();

      return this._loadPromise;
    }

    isReady() {
      return this._ready;
    }

    getSummary() {
      return {
        meta: this._meta,
        states: this._statesByCode,
        geojson: this._geojson,
      };
    }

    getBounds() {
      return US_BOUNDS;
    }

    getMeta() {
      return this._meta;
    }

    getGeoJSON() {
      return this._geojson;
    }

    /**
     * Exact point-in-state lookup (returns null outside the 50 US states + DC).
     */
    lookupAt(lat, lon) {
      if (!this._ready) return null;
      if (lat < 17.0 || lat > 72.5) return null;

      // Support Aleutian Islands extending slightly past -180 (+170..+180 -> -190..-180)
      const candidatesLon = lon > 170 ? [lon, lon - 360] : [lon];

      for (const testLon of candidatesLon) {
        if (testLon < -190 || testLon > -64) continue;
        for (let i = 0; i < this._spatialFeatures.length; i++) {
          const sf = this._spatialFeatures[i];
          const [minX, minY, maxX, maxY] = sf.bbox;
          if (testLon < minX || testLon > maxX || lat < minY || lat > maxY) continue;

          for (let p = 0; p < sf.polygons.length; p++) {
            if (pointInRings(testLon, lat, sf.polygons[p])) {
              return {
                ...sf.state,
                period: (this._meta && this._meta.period) || "Latest EIA",
                generated_at: (this._meta && this._meta.generated_at) || "",
                source: (this._meta && this._meta.source) || "U.S. EIA",
              };
            }
          }
        }
      }
      return null;
    }

    /**
     * Rasterize all US states onto an offscreen canvas at `texW x texH` covering US_BOUNDS,
     * returning a Float32Array (or Uint8Array fallback) encoding:
     *   R = residential price (cents/kWh), G = non-fossil clean grid (%), B = valid mask (1 or 0)
     */
    rasterizeTexture(texW = 2048, texH = 1024, useFloat = true) {
      if (!this._ready) return null;

      const canvas = document.createElement("canvas");
      canvas.width = texW;
      canvas.height = texH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, texW, texH);

      const { lonMin, lonMax, latMin, latMax } = US_BOUNDS;
      const lonSpan = lonMax - lonMin;
      const latSpan = latMax - latMin;

      const toX = (lon) => ((lon - lonMin) / lonSpan) * texW;
      const toY = (lat) => ((latMax - lat) / latSpan) * texH;

      const colorToIdx = new Map();
      this._spatialFeatures.forEach((sf, idx) => {
        const r = Math.min(254, (idx + 1) * 4);
        const g = ((idx * 53 + 37) % 210) + 20;
        const b = ((idx * 97 + 71) % 210) + 20;
        colorToIdx.set((r << 16) | (g << 8) | b, idx);

        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.beginPath();
        for (const poly of sf.polygons) {
          for (const ring of poly) {
            if (ring.length < 3) continue;
            ctx.moveTo(toX(ring[0][0]), toY(ring[0][1]));
            for (let k = 1; k < ring.length; k++) {
              ctx.lineTo(toX(ring[k][0]), toY(ring[k][1]));
            }
            ctx.closePath();
          }
        }
        ctx.fill("evenodd");
      });

      const img = ctx.getImageData(0, 0, texW, texH).data;
      const out = useFloat
        ? new Float32Array(texW * texH * 4)
        : new Uint8Array(texW * texH * 4);

      const features = this._spatialFeatures;

      for (let py = 0; py < texH; py++) {
        for (let px = 0; px < texW; px++) {
          const idx4 = (py * texW + px) * 4;
          const a = img[idx4 + 3];
          if (a < 128) continue;

          const key = (img[idx4] << 16) | (img[idx4 + 1] << 8) | img[idx4 + 2];
          let stIdx = colorToIdx.get(key);

          // Exact fallback for antialiased border pixels
          if (stIdx === undefined) {
            const lon = lonMin + ((px + 0.5) / texW) * lonSpan;
            const lat = latMax - ((py + 0.5) / texH) * latSpan;
            const found = this.lookupAt(lat, lon);
            if (!found) continue;
            if (useFloat) {
              out[idx4] = found.price_cents;
              out[idx4 + 1] = found.clean_pct;
              out[idx4 + 2] = 1.0;
              out[idx4 + 3] = 1.0;
            } else {
              out[idx4] = Math.max(0, Math.min(255, Math.round((found.price_cents / 60.0) * 255)));
              out[idx4 + 1] = Math.max(0, Math.min(255, Math.round((found.clean_pct / 100.0) * 255)));
              out[idx4 + 2] = 255;
              out[idx4 + 3] = 255;
            }
            continue;
          }

          const st = features[stIdx].state;
          if (useFloat) {
            out[idx4] = st.price_cents;
            out[idx4 + 1] = st.clean_pct;
            out[idx4 + 2] = 1.0;
            out[idx4 + 3] = 1.0;
          } else {
            out[idx4] = Math.max(0, Math.min(255, Math.round((st.price_cents / 60.0) * 255)));
            out[idx4 + 1] = Math.max(0, Math.min(255, Math.round((st.clean_pct / 100.0) * 255)));
            out[idx4 + 2] = 255;
            out[idx4 + 3] = 255;
          }
        }
      }

      return out;
    }
  }

  global.EcoUsEnergy = EcoUsEnergy;
})(window);
