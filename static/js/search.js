/**
 * static/js/search.js
 * Glass Place Search pill using /api/geocode (Nominatim backend proxy).
 *
 * Features:
 *   - 550ms debounce, minimum 3 characters
 *   - Keyboard navigation (ArrowDown / ArrowUp / Enter / Escape)
 *   - Loading, empty ("No places found"), and friendly error states
 *   - Client-side result cache + AbortController for stale requests
 */

(function (global) {
  "use strict";

  class AtlasPlaceSearch {
    constructor({ onSelect }) {
      this.onSelect = onSelect;
      this.wrap = document.getElementById("place-search-wrap");
      this.input = document.getElementById("place-search-input");
      this.clearBtn = document.getElementById("btn-search-clear");
      this.dropdown = document.getElementById("search-dropdown");

      this._results = [];
      this._activeIndex = -1;
      this._debounceTimer = null;
      this._abortCtrl = null;
      this._dismissed = false;
      this._clientCache = new Map();

      if (this.input) {
        this._bindEvents();
      }
    }

    _bindEvents() {
      this.input.addEventListener("input", () => {
        const val = this.input.value.trim();
        this._dismissed = false;
        this._toggleClear(val.length > 0);
        clearTimeout(this._debounceTimer);

        if (val.length < 3) {
          this._abortInFlight();
          this._results = [];
          this._hideDropdown();
          return;
        }

        this._debounceTimer = setTimeout(() => this._search(val), 550);
      });

      const handleKeydown = (e) => {
        if (this.dropdown && this.dropdown.classList.contains("hidden")) {
          if (e.key === "ArrowDown" && this._results.length > 0) {
            e.preventDefault();
            this._dismissed = false;
            this._showResults(this._results);
          }
          return;
        }

        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (this._results.length > 0) {
            this._setActive((this._activeIndex + 1) % this._results.length);
          }
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (this._results.length > 0) {
            this._setActive(
              (this._activeIndex - 1 + this._results.length) % this._results.length
            );
          }
        } else if (e.key === "Enter") {
          if (this._results.length > 0 && e.target === this.input) {
            e.preventDefault();
            const pickIdx = this._activeIndex >= 0 ? this._activeIndex : 0;
            this._selectItem(this._results[pickIdx]);
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          clearTimeout(this._debounceTimer);
          this._abortInFlight();
          this._dismissed = true;
          this._hideDropdown();
          this.input.blur();
        }
      };

      this.input.addEventListener("keydown", handleKeydown);
      if (this.dropdown) {
        this.dropdown.addEventListener("keydown", handleKeydown);
      }

      this.input.addEventListener("focus", () => {
        if (this._dismissed) return;
        const val = this.input.value.trim();
        if (val.length >= 3 && this._results.length > 0) {
          this._showResults(this._results);
        }
      });

      if (this.clearBtn) {
        this.clearBtn.addEventListener("click", () => {
          this.input.value = "";
          this._results = [];
          this._toggleClear(false);
          this._abortInFlight();
          this._hideDropdown();
          this.input.focus();
        });
      }

      document.addEventListener("click", (e) => {
        if (this.wrap && !this.wrap.contains(e.target)) {
          this._hideDropdown();
        }
      });
    }

    _toggleClear(visible) {
      if (this.clearBtn) {
        this.clearBtn.classList.toggle("hidden", !visible);
      }
    }

    _abortInFlight() {
      if (this._abortCtrl) {
        this._abortCtrl.abort();
        this._abortCtrl = null;
      }
    }

    async _search(query) {
      const key = query.toLowerCase();
      if (this._clientCache.has(key)) {
        this._results = this._clientCache.get(key);
        this._showResults(this._results);
        return;
      }

      this._abortInFlight();
      this._abortCtrl = new AbortController();
      this._showState("Searching...");

      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`, {
          signal: this._abortCtrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const results = Array.isArray(data.results) ? data.results : [];
        this._clientCache.set(key, results);
        this._results = results;
        this._showResults(results);
      } catch (err) {
        if (err && err.name === "AbortError") return;
        this._results = [];
        this._showState("Could not search places right now.", true);
      } finally {
        this._abortCtrl = null;
      }
    }

    _showState(msg, isError = false) {
      if (!this.dropdown) return;
      this.dropdown.innerHTML = `<div class="search-state${isError ? " error" : ""}">${msg}</div>`;
      this.dropdown.classList.remove("hidden");
      this.input.setAttribute("aria-expanded", "true");
    }

    _showResults(results) {
      if (!this.dropdown) return;
      if (!results || results.length === 0) {
        this._showState("No places found");
        return;
      }

      this.dropdown.innerHTML = "";
      this._activeIndex = -1;

      const pinSvg = global.EcoIcons ? global.EcoIcons.svg("pin", 14) : "";

      results.forEach((item, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "search-option";
        btn.id = `search-opt-${idx}`;
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", "false");
        btn.innerHTML = `
          <span class="search-opt-icon" aria-hidden="true">${pinSvg}</span>
          <span class="search-opt-text">
            <span class="search-opt-name"></span>
            <span class="search-opt-sub"></span>
          </span>
        `;
        btn.querySelector(".search-opt-name").textContent = item.name;
        btn.querySelector(".search-opt-sub").textContent =
          item.subtitle || `${item.lat.toFixed(2)}, ${item.lon.toFixed(2)}`;

        btn.addEventListener("mouseenter", () => this._setActive(idx));
        btn.addEventListener("click", () => this._selectItem(item));
        this.dropdown.appendChild(btn);
      });

      this.dropdown.classList.remove("hidden");
      this.input.setAttribute("aria-expanded", "true");
    }

    _setActive(idx) {
      this._activeIndex = idx;
      const options = this.dropdown.querySelectorAll(".search-option");
      options.forEach((el, i) => {
        const active = i === idx;
        el.classList.toggle("active", active);
        el.setAttribute("aria-selected", active ? "true" : "false");
      });
      if (idx >= 0 && options[idx]) {
        this.input.setAttribute("aria-activedescendant", options[idx].id);
      } else {
        this.input.removeAttribute("aria-activedescendant");
      }
    }

    _selectItem(item) {
      if (!item) return;
      clearTimeout(this._debounceTimer);
      this._abortInFlight();
      this._dismissed = true;
      this._results = [];
      this.input.value = item.subtitle ? `${item.name}, ${item.subtitle}` : item.name;
      this._toggleClear(true);
      this._hideDropdown();
      if (this.dropdown) this.dropdown.innerHTML = "";
      this.input.blur();
      if (this.onSelect) this.onSelect(item);
    }

    _hideDropdown() {
      if (!this.dropdown) return;
      this.dropdown.classList.add("hidden");
      this.input.setAttribute("aria-expanded", "false");
      this.input.removeAttribute("aria-activedescendant");
      this._activeIndex = -1;
    }
  }

  global.AtlasPlaceSearch = AtlasPlaceSearch;
})(window);
