/**
 * static/js/chart.js
 * Compact Chart.js 12-month bar chart for EcoGrid's click panel.
 * Highlights the best month (and optional active dial month), clean axes, no heavy gridlines.
 */

const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let _chartInstance = null;
let _highlightedMonth = 5;
let _bestMonthIdx = 5;

function _findBestMonth(data) {
  if (!Array.isArray(data) || data.length === 0) return 5;
  let bestIdx = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i] > data[bestIdx]) bestIdx = i;
  }
  return bestIdx;
}

function _buildBarColors(bestIdx, activeIdx) {
  return MONTH_LABELS.map((_, idx) => {
    if (idx === bestIdx) return "rgba(255, 184, 77, 0.95)";
    if (idx === activeIdx) return "rgba(244, 241, 234, 0.65)";
    return "rgba(255, 184, 77, 0.34)";
  });
}

function _buildBorderColors(bestIdx, activeIdx) {
  return MONTH_LABELS.map((_, idx) => {
    if (idx === bestIdx) return "rgba(255, 184, 77, 1)";
    if (idx === activeIdx) return "rgba(244, 241, 234, 0.9)";
    return "rgba(255, 184, 77, 0.45)";
  });
}

function renderSolarChart(monthlyData, locationName, activeMonthIdx = _highlightedMonth) {
  const container   = document.getElementById("chart-container");
  const placeholder = document.getElementById("chart-placeholder");
  const canvas      = document.getElementById("solar-chart");
  const heading     = document.getElementById("chart-location-label");

  _highlightedMonth = activeMonthIdx;
  _bestMonthIdx = _findBestMonth(monthlyData);

  if (placeholder) placeholder.style.display = "none";
  if (container)   container.style.display   = "block";
  if (heading)     heading.textContent        = `${MONTH_LABELS[_bestMonthIdx]} peak`;

  if (_chartInstance) {
    _chartInstance.destroy();
    _chartInstance = null;
  }

  const ctx = canvas.getContext("2d");

  _chartInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: MONTH_LABELS,
      datasets: [{
        label: "Output (kWh)",
        data: monthlyData,
        backgroundColor: _buildBarColors(_bestMonthIdx, _highlightedMonth),
        borderColor: _buildBorderColors(_bestMonthIdx, _highlightedMonth),
        borderWidth: 1,
        borderRadius: 4,
        borderSkipped: false,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220, easing: "easeOutQuart" },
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
            title: (items) => {
              const i = items[0].dataIndex;
              return i === _bestMonthIdx ? `${MONTH_LABELS[i]} (Peak)` : MONTH_LABELS[i];
            },
            label: (item) => ` ${Math.round(item.parsed.y).toLocaleString()} kWh`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: {
            color: "#A8A39A",
            font: { family: "Inter, system-ui, sans-serif", size: 11 },
          },
        },
        y: {
          beginAtZero: true,
          grid: { color: "rgba(255, 255, 255, 0.05)" },
          border: { display: false },
          ticks: {
            color: "#A8A39A",
            font: { family: "Inter, system-ui, sans-serif", size: 11 },
            maxTicksLimit: 4,
            callback: (v) => `${v}`,
          },
          title: {
            display: true,
            text: "kWh",
            color: "#A8A39A",
            font: { family: "Inter, system-ui, sans-serif", size: 11 },
          },
        },
      },
    },
  });
}

function highlightChartMonth(monthIdx) {
  _highlightedMonth = monthIdx;
  if (!_chartInstance) return;
  const ds = _chartInstance.data.datasets[0];
  ds.backgroundColor = _buildBarColors(_bestMonthIdx, monthIdx);
  ds.borderColor = _buildBorderColors(_bestMonthIdx, monthIdx);
  _chartInstance.update("none");
}

function clearSolarChart() {
  if (_chartInstance) {
    _chartInstance.destroy();
    _chartInstance = null;
  }
  const container   = document.getElementById("chart-container");
  const placeholder = document.getElementById("chart-placeholder");
  const heading     = document.getElementById("chart-location-label");

  if (container)   container.style.display   = "none";
  if (placeholder) placeholder.style.display = "flex";
  if (heading)     heading.textContent        = "—";
}
