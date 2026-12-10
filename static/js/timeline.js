/**
 * static/js/timeline.js
 * Circular Sun Dial month selector (Jan–Dec, ~168px) with integrated Play/Pause hub,
 * 12 interactive notches, dragging sun marker (never overlapping text/button),
 * and seasonal glow shifts.
 */

(function (global) {
  "use strict";

  const FULL_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];

  const SHORT_MONTHS = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];

  const SEASON_COLORS = [
    [147, 197, 253], // Jan
    [165, 180, 252], // Feb
    [253, 224, 71],  // Mar
    [255, 196, 92],  // Apr
    [255, 184, 77],  // May
    [255, 168, 56],  // Jun
    [251, 146, 60],  // Jul
    [255, 184, 77],  // Aug
    [245, 184, 65],  // Sep
    [232, 140, 56],  // Oct
    [167, 139, 250], // Nov
    [125, 211, 252], // Dec
  ];

  const DIAL_CENTER = 84;
  const ORBIT_RADIUS = 70; // 168px ring -> center hub radius 46px leaves 24px gap
  const ARC_CIRCUMFERENCE = 2 * Math.PI * ORBIT_RADIUS; // ~439.82

  function lerpSeasonColor(monthFloat) {
    const m0 = Math.floor(monthFloat) % 12;
    const m1 = (m0 + 1) % 12;
    const t = monthFloat - Math.floor(monthFloat);
    const c0 = SEASON_COLORS[m0];
    const c1 = SEASON_COLORS[m1];
    return [
      Math.round(c0[0] + (c1[0] - c0[0]) * t),
      Math.round(c0[1] + (c1[1] - c0[1]) * t),
      Math.round(c0[2] + (c1[2] - c0[2]) * t),
    ];
  }

  class AtlasSunDial {
    constructor({ onChange, initialMonth = 5 }) {
      this.onChange = onChange;
      this.monthFloat = initialMonth;
      this.isPlaying = false;
      this._rafId = null;
      this._tweenId = null;
      this._lastTs = 0;
      this._monthsPerSec = 0.72;
      this._dragging = false;

      this._dialEl = document.getElementById("sun-dial");
      this._ringEl = document.getElementById("sun-dial-ring");
      this._orbEl = document.getElementById("sun-dial-orb");
      this._playBtn = document.getElementById("btn-play-months");
      this._monthNameEl = document.getElementById("current-month-name");
      this._monthSubEl = document.getElementById("current-month-index");
      this._notchesEl = document.getElementById("sun-dial-notches");
      this._arcEl = document.getElementById("sun-dial-arc");

      this._buildNotches();
      this._bindInteractions();
      this._updatePlayBtn();
      this._renderDial(this.monthFloat);
    }

    _buildNotches() {
      if (!this._notchesEl) return;
      this._notchesEl.innerHTML = "";

      SHORT_MONTHS.forEach((abbr, idx) => {
        const angleRad = ((idx / 12) * Math.PI * 2) - Math.PI / 2;
        const x = DIAL_CENTER + Math.cos(angleRad) * ORBIT_RADIUS;
        const y = DIAL_CENTER + Math.sin(angleRad) * ORBIT_RADIUS;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dial-notch";
        btn.dataset.month = String(idx);
        btn.style.left = `${x.toFixed(1)}px`;
        btn.style.top = `${y.toFixed(1)}px`;
        btn.setAttribute("aria-label", `Select ${FULL_MONTHS[idx]}`);
        btn.title = FULL_MONTHS[idx];
        btn.innerHTML = `<span class="notch-dot"></span>`;

        btn.addEventListener("pointerdown", (e) => e.stopPropagation());
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.pause();
          this.animateToMonth(idx);
        });
        this._notchesEl.appendChild(btn);
      });
    }

    _bindInteractions() {
      if (this._ringEl) {
        const updateFromPointer = (clientX, clientY) => {
          const rect = this._ringEl.getBoundingClientRect();
          const cx = rect.left + rect.width / 2;
          const cy = rect.top + rect.height / 2;
          let theta = Math.atan2(clientY - cy, clientX - cx) + Math.PI / 2;
          if (theta < 0) theta += Math.PI * 2;
          this.setMonthFloat((theta / (Math.PI * 2)) * 12);
        };

        this._ringEl.addEventListener("pointerdown", (e) => {
          if (e.target && e.target.closest && e.target.closest("#btn-play-months")) return;
          if (e.target && e.target.closest && e.target.closest(".dial-notch")) return;
          this._dragging = true;
          this.pause();
          this._ringEl.setPointerCapture(e.pointerId);
          updateFromPointer(e.clientX, e.clientY);
        });

        this._ringEl.addEventListener("pointermove", (e) => {
          if (!this._dragging) return;
          updateFromPointer(e.clientX, e.clientY);
        });

        const endDrag = () => {
          this._dragging = false;
        };
        this._ringEl.addEventListener("pointerup", endDrag);
        this._ringEl.addEventListener("pointercancel", endDrag);
      }

      if (this._playBtn) {
        this._playBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.togglePlay();
        });
      }

      if (this._dialEl) {
        this._dialEl.addEventListener("keydown", (e) => {
          if (e.code === "ArrowRight" || e.code === "ArrowUp") {
            e.preventDefault();
            this.pause();
            this.animateToMonth((Math.round(this.monthFloat) + 1) % 12);
          } else if (e.code === "ArrowLeft" || e.code === "ArrowDown") {
            e.preventDefault();
            this.pause();
            this.animateToMonth((Math.round(this.monthFloat) + 11) % 12);
          } else if (e.code === "Enter" || e.code === "Space") {
            e.preventDefault();
            this.togglePlay();
          }
        });
      }

      document.addEventListener("keydown", (e) => {
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.target && this._dialEl && this._dialEl.contains(e.target)) return;
        if (e.code === "Space") {
          e.preventDefault();
          this.togglePlay();
        } else if (e.code === "ArrowRight") {
          e.preventDefault();
          this.pause();
          this.animateToMonth((Math.round(this.monthFloat) + 1) % 12);
        } else if (e.code === "ArrowLeft") {
          e.preventDefault();
          this.pause();
          this.animateToMonth((Math.round(this.monthFloat) + 11) % 12);
        }
      });
    }

    setMonthFloat(val) {
      this.monthFloat = ((val % 12) + 12) % 12;
      this._renderDial(this.monthFloat);
      if (this.onChange) this.onChange(this.monthFloat);
    }

    animateToMonth(targetIdx) {
      if (this._tweenId) cancelAnimationFrame(this._tweenId);
      const startVal = this.monthFloat;
      let delta = targetIdx - startVal;
      if (delta > 6) delta -= 12;
      if (delta < -6) delta += 12;

      const reducedMotion =
        global.matchMedia &&
        global.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reducedMotion) {
        this.setMonthFloat(targetIdx);
        return;
      }

      const duration = 220;
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / duration);
        const eased = 1 - Math.pow(1 - p, 3);
        this.setMonthFloat(startVal + delta * eased);
        if (p < 1) {
          this._tweenId = requestAnimationFrame(tick);
        } else {
          this._tweenId = null;
        }
      };
      this._tweenId = requestAnimationFrame(tick);
    }

    togglePlay() {
      if (this.isPlaying) this.pause();
      else this.play();
    }

    play() {
      if (this.isPlaying) return;
      if (this._tweenId) {
        cancelAnimationFrame(this._tweenId);
        this._tweenId = null;
      }
      this.isPlaying = true;
      this._updatePlayBtn();
      this._lastTs = performance.now();

      const loop = (now) => {
        if (!this.isPlaying) return;
        const dt = Math.min(0.1, (now - this._lastTs) / 1000);
        this._lastTs = now;
        this.setMonthFloat(this.monthFloat + dt * this._monthsPerSec);
        this._rafId = requestAnimationFrame(loop);
      };
      this._rafId = requestAnimationFrame(loop);
    }

    pause() {
      if (!this.isPlaying) return;
      this.isPlaying = false;
      if (this._rafId) cancelAnimationFrame(this._rafId);
      this._rafId = null;
      this._updatePlayBtn();
    }

    _updatePlayBtn() {
      if (!this._playBtn) return;
      const iconName = this.isPlaying ? "pause" : "play";
      this._playBtn.innerHTML = global.EcoIcons
        ? global.EcoIcons.svg(iconName, 14)
        : (this.isPlaying ? "II" : ">");
      const label = this.isPlaying ? "Pause seasonal animation" : "Play seasonal animation";
      this._playBtn.setAttribute("aria-label", label);
      this._playBtn.title = `${label} (Space)`;
      this._playBtn.classList.toggle("playing", this.isPlaying);
    }

    _renderDial(val) {
      const nearestIdx = Math.round(val) % 12;
      const [r, g, b] = lerpSeasonColor(val);
      const glowRgb = `rgb(${r}, ${g}, ${b})`;
      const glowRgba = `rgba(${r}, ${g}, ${b}, 0.36)`;

      if (this._dialEl) {
        this._dialEl.style.setProperty("--dial-glow", glowRgb);
        this._dialEl.style.setProperty("--dial-glow-soft", glowRgba);
        this._dialEl.setAttribute("aria-valuenow", String(nearestIdx + 1));
        this._dialEl.setAttribute("aria-valuetext", FULL_MONTHS[nearestIdx]);
      }

      if (this._monthNameEl) {
        this._monthNameEl.textContent = FULL_MONTHS[nearestIdx];
      }
      if (this._monthSubEl) {
        this._monthSubEl.textContent = `${String(nearestIdx + 1).padStart(2, "0")} / 12`;
      }

      if (this._orbEl) {
        const angleRad = ((val / 12) * Math.PI * 2) - Math.PI / 2;
        const x = DIAL_CENTER + Math.cos(angleRad) * ORBIT_RADIUS;
        const y = DIAL_CENTER + Math.sin(angleRad) * ORBIT_RADIUS;
        this._orbEl.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
      }

      if (this._arcEl) {
        const progress = (val % 12) / 12;
        this._arcEl.style.strokeDasharray = ARC_CIRCUMFERENCE.toFixed(2);
        this._arcEl.style.strokeDashoffset = (ARC_CIRCUMFERENCE * (1 - progress)).toFixed(2);
      }

      if (this._notchesEl) {
        const notches = this._notchesEl.querySelectorAll(".dial-notch");
        notches.forEach((el, idx) => {
          el.classList.toggle("active", idx === nearestIdx);
        });
      }
    }

    getMonthName() {
      return FULL_MONTHS[Math.round(this.monthFloat) % 12];
    }

    getShortMonthName() {
      return SHORT_MONTHS[Math.round(this.monthFloat) % 12];
    }
  }

  global.AtlasSunDial = AtlasSunDial;
  global.AtlasTimeline = AtlasSunDial;
})(window);
