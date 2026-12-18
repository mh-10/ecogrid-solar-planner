/**
 * static/js/savedstore.js
 * Client-persistent Saved Locations (localStorage + SQLite sync) and CSV / JSON exports.
 * Keeps saved sites safe across ephemeral Render server restarts and supports clean exports.
 */

(function (global) {
  "use strict";

  const SAVED_KEY = "ecogrid_saved_locations_v1";
  const DELETED_KEY = "ecogrid_deleted_locations_v1";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function fingerprint(loc) {
    const lat = Number(loc.latitude ?? loc.lat ?? 0).toFixed(4);
    const lon = Number(loc.longitude ?? loc.lon ?? 0).toFixed(4);
    const name = String(loc.name || "").trim().toLowerCase();
    return `${name}|${lat}|${lon}`;
  }

  function readJson(key, fallback) {
    try {
      const raw = global.localStorage && global.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, val) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(val));
      }
    } catch {}
  }

  function normalizeEntry(raw) {
    const serverId = typeof raw.id === "number" ? raw.id : typeof raw.serverId === "number" ? raw.serverId : null;
    const localId = raw.localId || (serverId !== null ? `srv_${serverId}` : `loc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    return {
      id: raw.id !== undefined ? raw.id : localId,
      localId,
      serverId,
      name: String(raw.name || "Saved location"),
      latitude: Number(raw.latitude),
      longitude: Number(raw.longitude),
      system_capacity_kw: Number(raw.system_capacity_kw ?? 4),
      tilt: raw.tilt !== undefined ? Number(raw.tilt) : null,
      azimuth: raw.azimuth !== undefined ? Number(raw.azimuth) : null,
      annual_kwh: Number(raw.annual_kwh ?? 0),
      monthly_kwh: Array.isArray(raw.monthly_kwh) ? raw.monthly_kwh.map(Number) : null,
      solrad_annual: raw.solrad_annual !== undefined && raw.solrad_annual !== null ? Number(raw.solrad_annual) : null,
      created_at: raw.created_at || new Date().toISOString(),
    };
  }

  function csvCell(val) {
    let s = String(val ?? "");
    // Guard spreadsheets from leading formula triggers
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function slugify(name) {
    return String(name || "site")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "site";
  }

  const EcoSavedStore = {
    getLocalList() {
      return readJson(SAVED_KEY, []).map(normalizeEntry);
    },

    async loadAndSync(apiBase, trackedFetch) {
      const localList = this.getLocalList();
      const deleted = new Set(readJson(DELETED_KEY, []));

      try {
        const res = await trackedFetch(`${apiBase}/locations`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const serverRows = await res.json();

        const byFp = new Map();
        // Keep local cache items first (preserving client-saved tilt/azimuth & surviving server resets)
        for (const loc of localList) {
          byFp.set(fingerprint(loc), loc);
        }

        for (const s of serverRows || []) {
          const entry = normalizeEntry(s);
          const fp = fingerprint(entry);
          if (deleted.has(fp) || (entry.serverId && deleted.has(`id:${entry.serverId}`))) {
            continue;
          }
          const existing = byFp.get(fp);
          if (existing) {
            existing.serverId = entry.serverId;
            if (!existing.monthly_kwh && entry.monthly_kwh) existing.monthly_kwh = entry.monthly_kwh;
            if (!existing.annual_kwh && entry.annual_kwh) existing.annual_kwh = entry.annual_kwh;
          } else {
            byFp.set(fp, entry);
          }
        }

        const merged = Array.from(byFp.values()).sort((a, b) =>
          String(b.created_at || "").localeCompare(String(a.created_at || ""))
        );
        writeJson(SAVED_KEY, merged);
        return { locations: merged, offlineFallback: false };
      } catch {
        return { locations: localList, offlineFallback: true };
      }
    },

    async save(apiBase, trackedFetch, payload, fallbackEstimate) {
      const deleted = new Set(readJson(DELETED_KEY, []));
      let savedEntry = null;
      let localOnly = false;

      try {
        const res = await trackedFetch(`${apiBase}/locations`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`Server error ${res.status}`);
        const srv = await res.json();
        savedEntry = normalizeEntry({
          ...srv,
          tilt: payload.tilt,
          azimuth: payload.azimuth,
          solrad_annual: fallbackEstimate ? fallbackEstimate.solradAnnual : srv.solrad_annual,
        });
      } catch {
        // Fallback to local-only save if offline or server unreachable
        localOnly = true;
        savedEntry = normalizeEntry({
          id: `local_${Date.now()}`,
          name: payload.name,
          latitude: payload.latitude,
          longitude: payload.longitude,
          system_capacity_kw: payload.system_capacity_kw,
          tilt: payload.tilt,
          azimuth: payload.azimuth,
          annual_kwh: fallbackEstimate ? fallbackEstimate.acAnnual : 0,
          monthly_kwh: fallbackEstimate ? fallbackEstimate.acMonthly : null,
          solrad_annual: fallbackEstimate ? fallbackEstimate.solradAnnual : null,
          created_at: new Date().toISOString(),
        });
      }

      const fp = fingerprint(savedEntry);
      deleted.delete(fp);
      writeJson(DELETED_KEY, Array.from(deleted).slice(-200));

      const current = this.getLocalList().filter((x) => fingerprint(x) !== fp);
      current.unshift(savedEntry);
      writeJson(SAVED_KEY, current);

      return { entry: savedEntry, localOnly };
    },

    async remove(apiBase, trackedFetch, loc) {
      const fp = fingerprint(loc);
      const deleted = new Set(readJson(DELETED_KEY, []));
      deleted.add(fp);
      if (typeof loc.serverId === "number") deleted.add(`id:${loc.serverId}`);
      if (typeof loc.id === "number") deleted.add(`id:${loc.id}`);
      writeJson(DELETED_KEY, Array.from(deleted).slice(-200));

      const remaining = this.getLocalList().filter(
        (x) => fingerprint(x) !== fp && x.id !== loc.id && x.localId !== loc.localId
      );
      writeJson(SAVED_KEY, remaining);

      const srvId = typeof loc.serverId === "number" ? loc.serverId : typeof loc.id === "number" ? loc.id : null;
      if (srvId !== null) {
        try {
          await trackedFetch(`${apiBase}/locations/${srvId}`, { method: "DELETE" });
        } catch {
          // Local deletion already persisted
        }
      }
      return remaining;
    },

    exportSavedJson() {
      const list = this.getLocalList();
      const payload = {
        app: "EcoGrid Solar Observatory",
        exported_at: new Date().toISOString(),
        count: list.length,
        locations: list,
      };
      triggerDownload("ecogrid-saved-locations.json", JSON.stringify(payload, null, 2), "application/json");
      return list.length;
    },

    importSavedJsonText(jsonText) {
      const parsed = JSON.parse(jsonText);
      const incoming = Array.isArray(parsed) ? parsed : Array.isArray(parsed.locations) ? parsed.locations : null;
      if (!incoming) throw new Error("Invalid saved locations JSON");

      const current = this.getLocalList();
      const map = new Map(current.map((item) => [fingerprint(item), item]));
      let added = 0;

      for (const raw of incoming) {
        if (!Number.isFinite(Number(raw.latitude)) || !Number.isFinite(Number(raw.longitude))) continue;
        const entry = normalizeEntry({ ...raw, serverId: null, id: raw.localId || `imp_${Date.now()}_${added}` });
        const fp = fingerprint(entry);
        if (!map.has(fp)) {
          map.set(fp, entry);
          added++;
        }
      }

      const merged = Array.from(map.values()).sort((a, b) =>
        String(b.created_at || "").localeCompare(String(a.created_at || ""))
      );
      writeJson(SAVED_KEY, merged);
      return { added, total: merged.length };
    },

    exportSiteCsv({ name, lat, lon, capacityKw, tilt, azimuth, acAnnual, acMonthly, solradAnnual }) {
      if (!Array.isArray(acMonthly) || acMonthly.length < 12) return false;
      const lines = [
        ["Location", "Latitude", "Longitude", "System Size (kW)", "Tilt (deg)", "Azimuth (deg)", "Annual Output (kWh)", "Annual Avg Sun (kWh/m2/day)"].map(csvCell).join(","),
        [
          name || "Selected location",
          Number(lat).toFixed(4),
          Number(lon).toFixed(4),
          capacityKw,
          tilt,
          azimuth,
          Math.round(acAnnual || 0),
          solradAnnual !== null && solradAnnual !== undefined ? Number(solradAnnual).toFixed(2) : "",
        ].map(csvCell).join(","),
        "",
        ["Month", "Production (kWh)", "Per-kW Output (kWh/kW)"].map(csvCell).join(","),
      ];
      const kw = Math.max(0.5, Number(capacityKw) || 4);
      for (let i = 0; i < 12; i++) {
        const val = Number(acMonthly[i] || 0);
        lines.push([MONTHS[i], Math.round(val), (val / kw).toFixed(1)].map(csvCell).join(","));
      }
      triggerDownload(`ecogrid-${slugify(name)}.csv`, lines.join("\r\n"), "text/csv;charset=utf-8");
      return true;
    },

    exportCompareCsv(places, perKw) {
      if (!Array.isArray(places) || places.length === 0) return false;
      const header = ["Month"];
      places.forEach((p) => {
        header.push(`${p.name} (${perKw ? "kWh/kW" : "kWh"})`);
      });
      const lines = [header.map(csvCell).join(",")];
      for (let i = 0; i < 12; i++) {
        const row = [MONTHS[i]];
        places.forEach((p) => {
          const arr = perKw ? p.perKwMonthly : p.acMonthly;
          row.push(Math.round(arr[i] || 0));
        });
        lines.push(row.map(csvCell).join(","));
      }
      const totalRow = [`Annual (${perKw ? "kWh/kW/yr" : "kWh/yr"})`];
      places.forEach((p) => {
        totalRow.push(Math.round(perKw ? p.perKwAnnual : p.acAnnual));
      });
      lines.push(totalRow.map(csvCell).join(","));

      triggerDownload("ecogrid-compare.csv", lines.join("\r\n"), "text/csv;charset=utf-8");
      return true;
    },
  };

  global.EcoSavedStore = EcoSavedStore;
})(window);
