/**
 * static/js/suntab.js
 * Pure client-side SunCalc observatory panel:
 *   - Today's sunrise, sunset, solar noon, noon sun angle, and day length
 *   - Polar day ("Sun stays up all day") & polar night ("Sun doesn't rise") handling
 *   - Sun-path elevation chart (Summer Solstice, Equinox, Winter Solstice, Today)
 *   - 12-month day length bar chart synced to the Circular Sun Dial
 */

(function (global) {
  "use strict";

  const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const HOURS_LABELS = Array.from({ length: 25 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

  let _sunPathChart = null;
  let _dayLengthChart = null;
  let _activeMonthIdx = 5;
  let _monthlyHours = new Array(12).fill(12);

  function formatSolarClock(dateObj, lonDeg) {
    if (!dateObj || !Number.isFinite(dateObj.getTime())) return null;
    const offsetHours = Math.round(lonDeg / 15);
    const shifted = new Date(dateObj.getTime() + offsetHours * 3600000);
    const hh = shifted.getUTCHours();
    const mm = shifted.getUTCMinutes();
    const period = hh >= 12 ? "PM" : "AM";
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    return `${h12}:${String(mm).padStart(2, "0")} ${period}`;
  }

  function formatDuration(hoursFloat) {
    const clamped = Math.max(0, Math.min(24, hoursFloat));
    const totalMins = Math.round(clamped * 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return `${h}h ${String(m).padStart(2, "0")}m`;
  }

  function getSolarDayMetrics(year, month0, day, lat, lon) {
    const offsetHours = Math.round(lon / 15);
    const noonUtc = new Date(Date.UTC(year, month0, day, 12, 0, 0) - offsetHours * 3600000);
    const times = global.SunCalc.getTimes(noonUtc, lat, lon);
    const noonPos = global.SunCalc.getPosition(times.solarNoon || noonUtc, lat, lon);
    const noonAngleDeg = (noonPos.altitude * 180) / Math.PI;

    const hasRise = times.sunrise && Number.isFinite(times.sunrise.getTime());
    const hasSet = times.sunset && Number.isFinite(times.sunset.getTime());

    if (hasRise && hasSet && times.sunset > times.sunrise) {
      const hours = (times.sunset.getTime() - times.sunrise.getTime()) / 3600000;
      return {
        polar: null,
        sunrise: formatSolarClock(times.sunrise, lon),
        sunset: formatSolarClock(times.sunset, lon),
        solarNoon: formatSolarClock(times.solarNoon, lon),
        noonAngleDeg,
        dayLengthHours: hours,
      };
    }

    // Polar edge cases
    const isPolarDay = noonAngleDeg > -0.833;
    return {
      polar: isPolarDay ? "day" : "night",
      sunrise: isPolarDay ? "Sun stays up all day" : "Sun doesn't rise",
      sunset: isPolarDay ? "Sun stays up all day" : "Sun doesn't rise",
      solarNoon: formatSolarClock(times.solarNoon, lon) || "12:00 PM",
      noonAngleDeg,
      dayLengthHours: isPolarDay ? 24 : 0,
    };
  }

  function computeHourlyElevations(year, month0, day, lat, lon) {
    const offsetHours = Math.round(lon / 15);
    const vals = [];
    for (let h = 0; h <= 24; h++) {
      const t = new Date(Date.UTC(year, month0, day, h, 0, 0) - offsetHours * 3600000);
      const pos = global.SunCalc.getPosition(t, lat, lon);
      const deg = (pos.altitude * 180) / Math.PI;
      vals.push(Number(Math.max(0, deg).toFixed(1)));
    }
    return vals;
  }

  function update(lat, lon, selectedMonthIdx = _activeMonthIdx) {
    if (!global.SunCalc || lat === null || lon === null) return;
    _activeMonthIdx = selectedMonthIdx;

    const now = new Date();
    const year = now.getUTCFullYear();
    const today = getSolarDayMetrics(year, now.getUTCMonth(), now.getUTCDate(), lat, lon);

    const setEl = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    const bannerEl = document.getElementById("sun-polar-banner");
    if (bannerEl) {
      if (today.polar === "day") {
        bannerEl.textContent = "Polar day — Sun stays up all day today";
        bannerEl.classList.remove("hidden");
      } else if (today.polar === "night") {
        bannerEl.textContent = "Polar night — Sun doesn't rise today";
        bannerEl.classList.remove("hidden");
      } else {
        bannerEl.classList.add("hidden");
      }
    }

    setEl("sun-sunrise", today.sunrise);
    setEl("sun-sunset", today.sunset);
    setEl("sun-noon", today.solarNoon);
    setEl("sun-noon-angle", `${Math.max(0, today.noonAngleDeg).toFixed(1)}°`);
    setEl("sun-day-length", formatDuration(today.dayLengthHours));

    // Sun-path curves (Summer Solstice, Equinox, Winter Solstice, Today)
    const summerData = computeHourlyElevations(year, 5, 21, lat, lon);
    const equinoxData = computeHourlyElevations(year, 2, 20, lat, lon);
    const winterData = computeHourlyElevations(year, 11, 21, lat, lon);
    const todayData = computeHourlyElevations(year, now.getUTCMonth(), now.getUTCDate(), lat, lon);

    renderSunPathChart(summerData, equinoxData, winterData, todayData);

    // 12-month day length
    _monthlyHours = MONTH_LABELS.map((_, mIdx) => {
      const m = getSolarDayMetrics(year, mIdx, 15, lat, lon);
      return Number(m.dayLengthHours.toFixed(2));
    });
    renderDayLengthChart(_monthlyHours, _activeMonthIdx);
  }

  function renderSunPathChart(summerData, equinoxData, winterData, todayData) {
    const canvas = document.getElementById("sun-path-chart");
    if (!canvas || !global.Chart) return;

    if (_sunPathChart) {
      _sunPathChart.destroy();
      _sunPathChart = null;
    }

    _sunPathChart = new global.Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels: HOURS_LABELS,
        datasets: [
          {
            label: "Today",
            data: todayData,
            borderColor: "#FFB84D",
            backgroundColor: "rgba(255, 184, 77, 0.14)",
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.35,
            fill: true,
          },
          {
            label: "Jun 21",
            data: summerData,
            borderColor: "rgba(244, 241, 234, 0.55)",
            borderWidth: 1.3,
            borderDash: [4, 3],
            pointRadius: 0,
            tension: 0.35,
          },
          {
            label: "Mar 20",
            data: equinoxData,
            borderColor: "rgba(168, 163, 154, 0.45)",
            borderWidth: 1.2,
            borderDash: [2, 3],
            pointRadius: 0,
            tension: 0.35,
          },
          {
            label: "Dec 21",
            data: winterData,
            borderColor: "rgba(125, 211, 252, 0.55)",
            borderWidth: 1.3,
            borderDash: [4, 3],
            pointRadius: 0,
            tension: 0.35,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
        plugins: {
          legend: {
            display: true,
            position: "top",
            align: "end",
            labels: {
              color: "#A8A39A",
              boxWidth: 12,
              boxHeight: 2,
              padding: 8,
              font: { family: "Inter, system-ui, sans-serif", size: 10 },
            },
          },
          tooltip: {
            backgroundColor: "rgba(14, 16, 24, 0.94)",
            titleColor: "#FFB84D",
            bodyColor: "#F4F1EA",
            borderColor: "rgba(255, 255, 255, 0.12)",
            borderWidth: 1,
            padding: 8,
            callbacks: {
              label: (item) => ` ${item.dataset.label}: ${item.parsed.y.toFixed(1)}°`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: "#A8A39A",
              maxTicksLimit: 5,
              font: { family: "Inter, system-ui, sans-serif", size: 10 },
            },
          },
          y: {
            min: 0,
            max: 90,
            grid: { color: "rgba(255, 255, 255, 0.05)" },
            border: { display: false },
            ticks: {
              color: "#A8A39A",
              stepSize: 30,
              font: { family: "Inter, system-ui, sans-serif", size: 10 },
              callback: (v) => `${v}°`,
            },
          },
        },
      },
    });
  }

  function renderDayLengthChart(monthlyHours, activeIdx) {
    const canvas = document.getElementById("day-length-chart");
    if (!canvas || !global.Chart) return;

    if (_dayLengthChart) {
      _dayLengthChart.destroy();
      _dayLengthChart = null;
    }

    const bgColors = MONTH_LABELS.map((_, i) =>
      i === activeIdx ? "rgba(255, 184, 77, 0.92)" : "rgba(255, 184, 77, 0.34)"
    );

    _dayLengthChart = new global.Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels: MONTH_LABELS,
        datasets: [
          {
            label: "Day length (hrs)",
            data: monthlyHours,
            backgroundColor: bgColors,
            borderRadius: 4,
            borderSkipped: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 180 },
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
              label: (item) => ` ${formatDuration(item.parsed.y)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: {
              color: "#A8A39A",
              font: { family: "Inter, system-ui, sans-serif", size: 10 },
            },
          },
          y: {
            min: 0,
            max: 24,
            grid: { color: "rgba(255, 255, 255, 0.05)" },
            border: { display: false },
            ticks: {
              color: "#A8A39A",
              stepSize: 6,
              font: { family: "Inter, system-ui, sans-serif", size: 10 },
              callback: (v) => `${v}h`,
            },
          },
        },
      },
    });
  }

  function highlightMonth(monthIdx) {
    _activeMonthIdx = monthIdx;
    if (!_dayLengthChart) return;
    _dayLengthChart.data.datasets[0].backgroundColor = MONTH_LABELS.map((_, i) =>
      i === monthIdx ? "rgba(255, 184, 77, 0.92)" : "rgba(255, 184, 77, 0.34)"
    );
    _dayLengthChart.update("none");
  }

  global.EcoSunTab = {
    update,
    highlightMonth,
  };
})(window);
