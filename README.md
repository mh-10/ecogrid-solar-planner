<div align="center">

# EcoGrid · Solar Observatory

Explore global sunshine, cloud cover, and temperature across the seasons, and estimate solar panel output anywhere on Earth.

[Live Demo](https://ecogrid-solar-planner.onrender.com/) &nbsp;·&nbsp; [Data Sources](#data-sources-and-credits) &nbsp;·&nbsp; [Under the Hood](#how-it-works)

<p>
  <a href="https://ecogrid-solar-planner.onrender.com/">
    <img src="https://img.shields.io/website?url=https%3A%2F%2Fecogrid-solar-planner.onrender.com%2Fapi%2Fstatus&label=live%20app&style=flat-square&up_color=22c55e&down_color=ef4444" alt="Live App Status" />
  </a>
  <img src="https://img.shields.io/badge/Python-Flask_3-1e293b?style=flat-square&logo=flask&logoColor=F4F1EA" alt="Python Flask 3" />
  <img src="https://img.shields.io/badge/Map-MapLibre_GL_4.7-1e293b?style=flat-square" alt="MapLibre GL 4.7" />
  <img src="https://img.shields.io/badge/Solar_API-NREL_PVWatts_v8-FFB84D?style=flat-square" alt="NREL PVWatts v8" />
</p>

<br />

<img src="docs/screenshots/hero.png" alt="EcoGrid Solar Observatory — Global Sunshine Heat Map in June" width="90%" />
<br />
<sub><em>Global sunshine intensity in June, rendered via GPU texture blending over a dark vector map with live controls.</em></sub>

</div>

---

## What Is It

**EcoGrid · Solar Observatory** is an interactive global solar and climate atlas designed for anyone curious about how sunlight, clouds, and temperature shift across the Earth throughout the year. Spin through the months on a circular sun dial, hover anywhere to compare local conditions against the rest of the planet, or click any spot to run a rooftop solar energy estimate.

---

## Live Demo

**[Open EcoGrid · Solar Observatory →](https://ecogrid-solar-planner.onrender.com/)**

---

## Features

| Feature | Description |
| :--- | :--- |
| **Switchable Map Layers** | Crossfade smoothly between **Sunshine** (`kWh/m²/day`), **Cloud Cover** (`%`), **Temperature** (`°C`), and **Snow** (`cm`), plus US state-level **Electricity price** (`¢/kWh`) and **Clean grid** (`%` non-fossil), with contour isolines and a day/night shadow toggle. |
| **Place Search (Nominatim)** | Search cities or addresses with debounced backend geocoding, rate-limited caching, keyboard navigation, and smooth fly-to estimates. |
| **Circular Sun Dial** | Drag around the 12-month ring, tap any month notch, or press play to animate seasonal shifts smoothly across the year. |
| **Zero-Latency Hover Readout** | Move over any city, physical region, or ocean to view interpolated monthly values and global percentile rankings with zero external API calls. |
| **Click-to-Simulate (PVWatts)** | Click anywhere on Earth to estimate annual solar electricity production (`kWh/year`), a 0–100 Sun Score, and capacity factor via NREL PVWatts v8. |
| **Satellite Roof Drawing** | Switch to Esri satellite imagery, outline a roof polygon, and auto-pack 400 W panels aligned to the longest edge (65% usable area footprint estimate). |
| **Tilt & Direction Controls** | Adjust roof tilt (`0°–60°`) and facing direction (`N/E/S/W` or `0°–359°`) with latitude-based rule-of-thumb defaults and live PVWatts updates. |
| **Client-Side Sun Tab** | View today's sunrise, sunset, solar noon, noon sun angle, day length, solstice/equinox sun-path curves, and 12-month day lengths (including polar day/night). |
| **US Estimated Savings, Payback & Grid Mix** | For US locations, see a rough annual savings range (`85%–100%` of EIA state residential rate or custom override), collapsible **Payback & 25-yr outlook**, explanation popover, and 7-source state generation mix bar. |
| **CO₂ Avoided (Global)** | Estimates annual avoided carbon emissions (`t` or `lbs` CO₂/yr) and driving distance equivalent using the local US EIA state grid mix or global grid average. |
| **Metric / US Unit Toggle** | Switch display units cleanly between Metric (`°C`, `cm`, `m²`) and US Customary (`°F`, `in`, `ft²`) across legends, hover readouts, roof outlines, and carbon impact. |
| **12-Month Production Chart & CSV Export** | Inspect seasonal monthly generation in a compact Chart.js bar chart with peak-month highlighting, customizable system size (`kW`), and one-click CSV export (for single sites and comparisons). |
| **Compare Places** | Pin up to 3 places from search or map clicks to compare side-by-side 12-month bars (defaulting to per-kW output), annual totals, best/worst months, and CSV export. |
| **Shareable Links** | Keeps the URL synced with the active place, layer, month, unit mode, tilt, direction, and system size, with a one-click **Copy link** button. |
| **Saved Locations & Backup** | Save and label sites in SQLite backed by client `localStorage` persistence across server restarts, with JSON export and import. |
| **Live Connection Indicator** | Real-time status pill (`Live`, `Waking up`, or `Offline`) with a details popover showing active data sources and last update time. |

---

## Screenshots

### Site Analysis & Mobile Experience

<table>
  <tr>
    <td width="72%" align="center">
      <img src="docs/screenshots/panel.png" alt="Phoenix site solar analysis panel on desktop" />
      <br />
      <sub><strong>Desktop Click Panel</strong> — Phoenix, AZ estimate (7,134 kWh/year, Sun Score 90, 12-month output chart, and live climate readout).</sub>
    </td>
    <td width="28%" align="center">
      <img src="docs/screenshots/mobile.png" alt="Expanded mobile bottom sheet view" />
      <br />
      <sub><strong>Mobile Bottom Sheet (390px)</strong> — Expandable site card keeping the selected map pin visible above.</sub>
    </td>
  </tr>
</table>

### Climate Layers (June)

<table>
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/layer-sun.png" alt="Sunshine irradiance layer" />
      <br />
      <sub><strong>Sunshine</strong> (<code>0 – 8+ kWh/m²/day</code>)</sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/layer-cloud.png" alt="Cloud cover layer" />
      <br />
      <sub><strong>Cloud Cover</strong> (<code>≤20% – 95%+</code>)</sub>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/screenshots/layer-temp.png" alt="Air temperature layer" />
      <br />
      <sub><strong>Temperature</strong> (<code>-48° – 30°+ °C</code>)</sub>
    </td>
  </tr>
</table>

---

## How It Works

### Under the Hood

EcoGrid separates global climate exploration from site-specific solar engineering so panning, zooming, and scrubbing months stay fast. All 12 months of global irradiance, cloud cover, temperature, and snow depth are precomputed into a static `2°` grid (`85 × 180 = 15,300` cells per month) and fetched once as `/data/solar-grid.json`. On the client, `SolarHeatmapLayer` lazily builds `1440 × 720` equirectangular Catmull-Rom bicubic textures (packing all 4 fields into RGBA) on the GPU and blends months, color ramps, screen compositing, and anti-aliased isolines inside a MapLibre GL WebGL fragment shader. Clicking a spot triggers `/api/solar-data` on the Flask server, which proxies NREL PVWatts v8 (keeping the API key server-side, with a deterministic simulator fallback if NREL is unreachable) and persists saved spots in SQLite.

The static climate grid (`data/solar-grid.json`) was generated by `scripts/build_solar_grid.py` from NASA POWER CERES SYN1deg and MERRA-2 monthly climatology archives. Precomputed US state residential electricity prices and generation mix (`data/us-energy.json` & `data/us-states.json`) were generated via live EIA Open Data API v2 queries (`2025 Annual`) by `scripts/build_eia_data.py` (`EcoUsEnergy` rasterizes crisp state polygons into a WebGL texture with zero data outside the US).

```mermaid
flowchart LR
    NP["NASA POWER Archives<br/>(CERES SYN1deg & MERRA-2)"] -->|scripts/build_solar_grid.py| GRID["Static JSON<br/>data/solar-grid.json"]
    GRID -->|Loaded once| GPU["MapLibre GL WebGL Shader<br/>1440×720 Bicubic Textures & Hover"]
    MAP["User Click (lat, lon, kW)"] -->|GET /api/solar-data| FLASK["Flask Backend<br/>(API key stays server-side)"]
    FLASK -->|Live query| NREL["NREL PVWatts v8 API"]
    FLASK -.->|Fallback if unreachable| MOCK["Local Solar Simulator"]
    FLASK --> UI["Click Panel, Chart.js & SQLite"]
```

---

## Data Sources and Credits

| Source | What It Provides | Link & Attribution |
| :--- | :--- | :--- |
| **NREL PVWatts v8** | Site-specific monthly & annual AC solar production (`kWh`), solar radiation, and capacity factor estimates | [pvwatts.nrel.gov](https://pvwatts.nrel.gov/) · API via `developer.nlr.gov` |
| **U.S. EIA** | Static precomputed state residential electricity rates (`¢/kWh`) & generation mix (Solar, Wind, Hydro, Nuclear, Gas, Coal, Other) for `2025 Annual` | [eia.gov/electricity](https://www.eia.gov/electricity/data.php) (EIA Open Data API v2 & Electric Power Monthly) |
| **NASA POWER** | Precomputed global monthly climatology for irradiance (`ALLSKY_SFC_SW_DWN`), cloud amount (`CLOUD_AMT`), 2m temperature (`T2M`), and snow depth (`SNODP`) | [power.larc.nasa.gov](https://power.larc.nasa.gov/) (CERES SYN1deg & MERRA-2) |
| **OpenStreetMap Nominatim** | Backend-proxied city and address search (`/api/geocode`) with rate limiting and caching | [nominatim.openstreetmap.org](https://nominatim.openstreetmap.org/) · © OpenStreetMap contributors |
| **Esri World Imagery** | High-resolution satellite tiles used during rooftop polygon drawing | Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics |
| **Open-Meteo** | Weather and climate archive evaluated for extended future atlas layers | [open-meteo.com](https://open-meteo.com/) |
| **OpenFreeMap / OpenMapTiles / OSM** | Dark vector base map tiles, coastlines, boundaries, and place labels | [openfreemap.org](https://openfreemap.org/) · MapLibre \| OpenFreeMap © OpenMapTiles · Data from [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors |

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Python, Flask, Flask-CORS, Gunicorn, SQLite, `requests`, `python-dotenv` |
| **Mapping & Geometry** | MapLibre GL JS `4.7.1`, custom WebGL2 / WebGL1 fragment shader (`SolarHeatmapLayer`), native GeoJSON roof editor (`EcoRoofTool`), Turf.js `7` |
| **Charts, Astronomy & Styling** | Chart.js `4.4.3`, SunCalc `1.9.0`, CSS design tokens (`Sora` & `Inter` typography), unified inline SVG icons |
| **Deployment** | Render (auto-deployed from GitHub `main`) |

---

## Roadmap

Planned additions (not yet built):

- [ ] **Surface Albedo & Bifacial Gains** — Ground reflectance estimates using snow cover and winter irradiance models.

---

## Notes

- **Approximate estimates:** PVWatts calculations assume residential fixed array defaults (14% system losses with adjustable latitude-based default tilt and hemisphere direction) and are intended for exploration rather than engineering sign-off.
- **Cold-start wake time:** The live demo runs on a free-tier Render instance and may take 20–40 seconds to wake up on the first visit after inactivity (indicated by the **Waking up** status pill).
