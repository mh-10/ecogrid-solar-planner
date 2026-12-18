/**
 * static/js/compare.js
 * Up-to-3 Places Comparison Card & Grouped Monthly Chart (defaults to Per-kW output).
 */

(function (global) {
  "use strict";

  const MAX_PLACES = 3;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const SERIES_COLORS = [
    { fill: "rgba(255, 184, 77, 0.86)", border: "#FFB84D", dot: "#FFB84D" },
    { fill: "rgba(56, 189, 248, 0.84)", border: "#38BDF8", dot: "#38BDF8" },
    { fill: "rgba(74, 222, 128, 0.84)", border: "#4ADE80", dot: "#4ADE80" },
  ];

  function placeKey(lat, lon) {
    return `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
  }

  function findExtrema(arr) {
    let best = 0;
    let worst = 0;
    for (let i = 1; i < arr.length; i++) {
      if (arr[i] > arr[best]) best = i;
      if (arr[i] < arr[worst]) worst = i;
    }
    return { best, worst };
  }

  class EcoCompare {
    constructor({ onStateChange, onSelectPlace }) {
      this._places = [];
      this._perKw = true; // Default comparison so system size doesn't skew results
      this._open = false;
      this._chart = null;
      this._onStateChange = onStateChange || null;
      this._onSelectPlace = onSelectPlace || null;

      this._cardEl = document.getElementById("compare-card");
      this._badgeEl = document.getElementById("compare-count-pill");
      this._toggleBtn = document.getElementById("btn-compare-toggle");
      this._closeBtn = document.getElementById("btn-close-compare");
      this._clearBtn = document.getElementById("btn-compare-clear");
      this._exportCsvBtn = document.getElementById("btn-export-compare-csv");
      this._modePerKwBtn = document.getElementById("btn-cmp-perkw");
      this._modeTotalBtn = document.getElementById("btn-cmp-total");
      this._cardsWrap = document.getElementById("compare-places-grid");
      this._emptyEl = document.getElementById("compare-empty-state");
      this._chartWrap = document.getElementById("compare-chart-wrap");
      this._canvas = document.getElementById("compare-chart");

      this._bindUI();
      this.render();
    }

    _bindUI() {
      if (this._toggleBtn) {
        this._toggleBtn.addEventListener("click", () => {
          this.setOpen(!this._open);
        });
      }
      if (this._closeBtn) {
        this._closeBtn.addEventListener("click", () => this.setOpen(false));
      }
      if (this._clearBtn) {
        this._clearBtn.addEventListener("click", () => this.clear());
      }
      if (this._exportCsvBtn) {
        this._exportCsvBtn.addEventListener("click", () => {
          if (global.EcoSavedStore && this._places.length > 0) {
            global.EcoSavedStore.exportCompareCsv(this._places, this._perKw);
          }
        });
      }
      if (this._modePerKwBtn) {
        this._modePerKwBtn.addEventListener("click", () => this.setPerKw(true));
      }
      if (this._modeTotalBtn) {
        this._modeTotalBtn.addEventListener("click", () => this.setPerKw(false));
      }

      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && this._open) {
          this.setOpen(false);
        }
      });
    }

    count() {
      return this._places.length;
    }

    isOpen() {
      return this._open;
    }

    hasPlace(lat, lon) {
      if (lat === null || lon === null) return false;
      const k = placeKey(lat, lon);
      return this._places.some((p) => p.id === k);
    }

    setPerKw(flag) {
      this._perKw = Boolean(flag);
      if (this._modePerKwBtn) {
        this._modePerKwBtn.classList.toggle("active", this._perKw);
        this._modePerKwBtn.setAttribute("aria-pressed", this._perKw ? "true" : "false");
      }
      if (this._modeTotalBtn) {
        this._modeTotalBtn.classList.toggle("active", !this._perKw);
        this._modeTotalBtn.setAttribute("aria-pressed", !this._perKw ? "true" : "false");
      }
      this.render();
    }

    setOpen(open) {
      this._open = Boolean(open);
      document.body.classList.toggle("compare-open", this._open);
      if (this._cardEl) {
        this._cardEl.setAttribute("aria-hidden", this._open ? "false" : "true");
      }
      if (this._toggleBtn) {
        this._toggleBtn.setAttribute("aria-expanded", this._open ? "true" : "false");
        this._toggleBtn.classList.toggle("active", this._open);
      }
      if (this._open) {
        this.render();
      }
      if (this._onStateChange) this._onStateChange();
    }

    pin(item) {
      if (!item || !Array.isArray(item.acMonthly) || item.acMonthly.length !== 12) return false;
      const id = placeKey(item.lat, item.lon);
      const kw = Math.max(0.5, Number(item.capacityKw) || 4);
      const monthly = item.acMonthly.map((v) => Number(v) || 0);
      const perKwMonthly = monthly.map((v) => v / kw);
      const { best, worst } = findExtrema(perKwMonthly);

      const entry = {
        id,
        name: item.name || "Pinned place",
        lat: Number(item.lat),
        lon: Number(item.lon),
        capacityKw: kw,
        tilt: Math.round(Number(item.tilt ?? 20)),
        azimuth: Math.round(Number(item.azimuth ?? 180)),
        acAnnual: Number(item.acAnnual) || monthly.reduce((a, b) => a + b, 0),
        acMonthly: monthly,
        perKwAnnual: (Number(item.acAnnual) || monthly.reduce((a, b) => a + b, 0)) / kw,
        perKwMonthly,
        bestMonthIdx: best,
        worstMonthIdx: worst,
      };

      const existingIdx = this._places.findIndex((p) => p.id === id);
      if (existingIdx >= 0) {
        this._places[existingIdx] = entry;
      } else {
        if (this._places.length >= MAX_PLACES) {
          return "full";
        }
        this._places.push(entry);
      }

      this.render();
      if (this._onStateChange) this._onStateChange();
      return existingIdx >= 0 ? "updated" : "added";
    }

    remove(id) {
      this._places = this._places.filter((p) => p.id !== id);
      this.render();
      if (this._onStateChange) this._onStateChange();
    }

    clear() {
      this._places = [];
      this.render();
      if (this._onStateChange) this._onStateChange();
    }

    render() {
      if (this._badgeEl) {
        this._badgeEl.textContent = String(this._places.length);
      }
      if (this._clearBtn) {
        this._clearBtn.disabled = this._places.length === 0;
      }
      if (this._exportCsvBtn) {
        this._exportCsvBtn.disabled = this._places.length === 0;
      }

      const hasPlaces = this._places.length > 0;
      if (this._emptyEl) this._emptyEl.classList.toggle("hidden", hasPlaces);
      if (this._cardsWrap) this._cardsWrap.classList.toggle("hidden", !hasPlaces);
      if (this._chartWrap) this._chartWrap.classList.toggle("hidden", !hasPlaces);

      if (!hasPlaces) {
        if (this._chart) {
          this._chart.destroy();
          this._chart = null;
        }
        if (this._cardsWrap) this._cardsWrap.innerHTML = "";
        return;
      }

      if (this._cardsWrap) {
        const closeIcon = global.EcoIcons ? global.EcoIcons.svg("close", 12) : "×";
        this._cardsWrap.innerHTML = this._places
          .map((p, idx) => {
            const c = SERIES_COLORS[idx % SERIES_COLORS.length];
            const annualVal = this._perKw ? p.perKwAnnual : p.acAnnual;
            const annualUnit = this._perKw ? "kWh/kW/yr" : "kWh/yr";
            const arr = this._perKw ? p.perKwMonthly : p.acMonthly;
            const bestVal = Math.round(arr[p.bestMonthIdx]);
            const worstVal = Math.round(arr[p.worstMonthIdx]);
            const subUnit = this._perKw ? "kWh/kW" : "kWh";

            return `
              <div class="cmp-place-chip" data-cmp-id="${p.id}">
                <div class="cmp-chip-head">
                  <button type="button" class="cmp-chip-focus" data-focus-id="${p.id}" title="Jump to ${this._esc(p.name)}">
                    <span class="cmp-dot" style="background:${c.dot}"></span>
                    <span class="cmp-name">${this._esc(p.name)}</span>
                  </button>
                  <button type="button" class="cmp-remove-btn" data-remove-id="${p.id}" aria-label="Remove ${this._esc(p.name)} from comparison" title="Remove">${closeIcon}</button>
                </div>
                <div class="cmp-chip-annual">
                  <strong>${Math.round(annualVal).toLocaleString()}</strong>
                  <span>${annualUnit}</span>
                </div>
                <div class="cmp-chip-meta">${p.capacityKw} kW · ${p.tilt}° tilt</div>
                <div class="cmp-chip-extrema">
                  <span class="cmp-ext best">Best: ${MONTHS[p.bestMonthIdx]} (${bestVal.toLocaleString()} ${subUnit})</span>
                  <span class="cmp-ext worst">Worst: ${MONTHS[p.worstMonthIdx]} (${worstVal.toLocaleString()} ${subUnit})</span>
                </div>
              </div>
            `;
          })
          .join("");

        this._cardsWrap.querySelectorAll(".cmp-remove-btn").forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.remove(btn.dataset.removeId);
          });
        });
        this._cardsWrap.querySelectorAll(".cmp-chip-focus").forEach((btn) => {
          btn.addEventListener("click", () => {
            const found = this._places.find((x) => x.id === btn.dataset.focusId);
            if (found && this._onSelectPlace) {
              this.setOpen(false);
              this._onSelectPlace(found);
            }
          });
        });
      }

      this._renderChart();
    }

    _renderChart() {
      if (!this._canvas || !global.Chart) return;
      if (this._chart) {
        this._chart.destroy();
        this._chart = null;
      }

      const datasets = this._places.map((p, idx) => {
        const c = SERIES_COLORS[idx % SERIES_COLORS.length];
        return {
          label: p.name,
          data: (this._perKw ? p.perKwMonthly : p.acMonthly).map((v) => Math.round(v)),
          backgroundColor: c.fill,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 3,
          borderSkipped: false,
        };
      });

      const yUnit = this._perKw ? "kWh/kW" : "kWh";

      this._chart = new global.Chart(this._canvas.getContext("2d"), {
        type: "bar",
        data: { labels: MONTHS, datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 200 },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: "rgba(14, 16, 24, 0.94)",
              titleColor: "#FFB84D",
              bodyColor: "#F4F1EA",
              borderColor: "rgba(255, 255, 255, 0.12)",
              borderWidth: 1,
              padding: 8,
              callbacks: {
                label: (item) =>
                  ` ${item.dataset.label}: ${Math.round(item.parsed.y).toLocaleString()} ${yUnit}`,
              },
            },
          },
          scales: {
            x: {
              grid: { display: false },
              border: { display: false },
              ticks: { color: "#A8A39A", font: { family: "Inter, system-ui, sans-serif", size: 10 } },
            },
            y: {
              beginAtZero: true,
              grid: { color: "rgba(255, 255, 255, 0.05)" },
              border: { display: false },
              ticks: {
                color: "#A8A39A",
                font: { family: "Inter, system-ui, sans-serif", size: 10 },
                maxTicksLimit: 4,
              },
              title: {
                display: true,
                text: yUnit,
                color: "#A8A39A",
                font: { family: "Inter, system-ui, sans-serif", size: 10 },
              },
            },
          },
        },
      });
    }

    _esc(str) {
      return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }
  }

  global.EcoCompare = EcoCompare;
})(window);
