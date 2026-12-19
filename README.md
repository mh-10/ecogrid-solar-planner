<div align="center">

# EcoGrid · Solar Observatory

Explore global sunshine, cloud cover, temperature, snow depth, and US electricity grids across the seasons, and estimate rooftop solar output anywhere on Earth.

[Live Demo](https://ecogrid-solar-planner.onrender.com/) &nbsp;·&nbsp; [Features](#features) &nbsp;·&nbsp; [Screenshots](#screenshots) &nbsp;·&nbsp; [Under the Hood](#how-it-works) &nbsp;·&nbsp; [Data Sources](#data-sources-and-credits)

<p>
  <a href="https://ecogrid-solar-planner.onrender.com/">
    <img src="https://img.shields.io/website?url=https%3A%2F%2Fecogrid-solar-planner.onrender.com%2Fhealthz&label=live%20app&style=flat-square&up_color=22c55e&down_color=ef4444" alt="Live App Status" />
  </a>
  <img src="https://img.shields.io/badge/Python-Flask_3-1e293b?style=flat-square&logo=flask&logoColor=F4F1EA" alt="Python Flask 3" />
  <img src="https://img.shields.io/badge/Map-MapLibre_GL_5.6-1e293b?style=flat-square" alt="MapLibre GL 5.6" />
  <img src="https://img.shields.io/badge/Solar_API-NREL_PVWatts_v8-FFB84D?style=flat-square" alt="NREL PVWatts v8" />
</p>

<br />

<img src="docs/screenshots/hero.png" alt="EcoGrid Solar Observatory — Global Sunshine Heat Map in June" width="90%" />
<br />
<sub><em>Global sunshine intensity in June wrapped onto an interactive 3D globe with atmospheric rim lighting, the Sun Dial, place search, and vertical lens dock.</em></sub>

</div>

---

## What Is It

**EcoGrid · Solar Observatory** is an interactive solar and climate atlas designed for anyone curious about how sunlight, clouds, temperature, and snow shift across the planet throughout the year. Scrub the circular Sun Dial or hover anywhere for instant climate percentiles, outline a roof on satellite imagery, compare up to three locations side by side, or share an exact configured view via URL.

---

## Live Demo

**[Open EcoGrid · Solar Observatory →](https://ecogrid-solar-planner.onrender.com/)**

---

## Features

| Category | What It Does |
| :--- | :--- |
| **3D Globe & Climate Lenses** | Explore an interactive 3D globe (or switch to a flat map anytime) with global **Sunshine** (`kWh/m²/day`), **Cloud Cover** (`%`), **Temperature** (`°C` / `°F`), and **Snow** (`cm` / `in`), plus US state **Electricity price** (`¢/kWh`) and **Clean grid** (`%` non-fossil), isolines, and a live Day/Night terminator with subsolar marker. |
| **Circular Sun Dial & Hover** | Drag or tap the 12-month ring (or press play) to animate seasonal shifts, while hovering any land, region, or ocean shows interpolated monthly values and global percentiles with zero API calls. |
| **Place Search & Simulation** | Search cities or addresses via backend-proxied Nominatim geocoding, or click anywhere on Earth for NREL PVWatts v8 annual `kWh/year`, 0–100 Sun Score, capacity factor, and a 12-month Chart.js breakdown. |
| **Satellite Roof Drawing** | Switch to Esri satellite imagery, outline corners with undo/redo/drag/midpoint editing, and auto-pack 400 W panels aligned to the longest edge (65% usable footprint estimate). |
| **Tilt, Direction & Sun Tab** | Tune roof tilt (`0°–60°`) and facing direction (`N/E/S/W` or `0°–359°`) with latitude-based defaults, and inspect client-side SunCalc sunrise, sunset, solar noon angle, solstice sun paths, and 12-month day lengths. |
| **Savings, Payback & CO₂** | For US sites, view an `85%–100%` EIA residential savings range, custom rate override, 7-source state grid mix, and collapsible **Payback & 25-yr outlook**; view **Estimated CO₂ avoided** globally. |
| **Unit Toggle (`°C` / `°F`)** | Switch seamlessly between Metric (`°C`, `cm`, `m²`) and US Customary (`°F`, `in`, `ft²`) across legends, hover readouts, roof footprints, and carbon equivalents. |
| **Compare Places & Exports** | Pin up to 3 places for side-by-side 12-month bars (defaulting to per-kW yield), annual totals, best/worst months, and one-click **CSV** downloads for single sites and comparisons. |
| **Saved Locations & Links** | Sync URL parameters (`layer`, `m`, `u`, `lat`, `lon`, `kw`, `tilt`, `az`) with **Copy link**, and persist saved places across SQLite and browser `localStorage` with JSON export and import. |

---

## Screenshots

### Site Estimate Card & Mobile Experience

<div align="center">
<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/panel.png" alt="Phoenix site estimate card" width="240" />
      <br />
      <sub><strong>Site Estimate Card</strong> — Phoenix, AZ (<code>7,147 kWh/year</code>, Sun Score <code>90</code>, roof drawing, US savings &amp; grid mix, CO₂ avoided, orientation, and 12-month chart).</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/mobile.png" alt="Expanded mobile bottom sheet view at 390px" width="235" />
      <br />
      <sub><strong>Mobile Bottom Sheet (390px)</strong> — Expandable site sheet keeping the map pin and controls accessible.</sub>
    </td>
  </tr>
</table>
</div>

### Compare Places

<div align="center">
  <img src="docs/screenshots/compare.png" alt="Phoenix vs Denver side-by-side solar comparison card" width="420" />
  <br />
  <sub><strong>Compare Places</strong> — Phoenix vs. Denver per-kW monthly bars, annual totals, best/worst months, and CSV export.</sub>
</div>

### Global Climate Layers

<table>
  <tr>
    <td width="25%" align="center">
      <img src="docs/screenshots/layer-sun.png" alt="Sunshine irradiance layer in June" />
      <br />
      <sub><strong>Sunshine (June)</strong><br /><code>0 – 8+ kWh/m²/day</code></sub>
    </td>
    <td width="25%" align="center">
      <img src="docs/screenshots/layer-cloud.png" alt="Cloud cover layer in June" />
      <br />
      <sub><strong>Cloud Cover (June)</strong><br /><code>≤20% – 95%+</code></sub>
    </td>
    <td width="25%" align="center">
      <img src="docs/screenshots/layer-temp.png" alt="Air temperature layer in June" />
      <br />
      <sub><strong>Temperature (June)</strong><br /><code>-48° – 30°+ °C</code></sub>
    </td>
    <td width="25%" align="center">
      <img src="docs/screenshots/layer-snow.png" alt="Snow depth layer in January" />
      <br />
      <sub><strong>Snow Depth (Jan)</strong><br /><code>0 – 50+ cm</code></sub>
    </td>
  </tr>
</table>

---

## How It Works

### Under the Hood

EcoGrid separates fast visual climate exploration from site-level engineering queries. All 12 months of global irradiance, cloud cover, 2m temperature, and snow depth are precomputed on a `2°` grid (`85 × 180 = 15,300` cells/month) into `/data/solar-grid.json` by `scripts/build_solar_grid.py` (using NASA POWER CERES SYN1deg and MERRA-2 archives), while US state rates and generation mixes are precomputed into `/data/us-energy.json` and `/data/us-states.json` by `scripts/build_eia_data.py`.

In the browser, `SolarHeatmapLayer` packs all four monthly fields into `1440 × 720` RGBA textures and projects a subdivided spherical mesh inside MapLibre GL v5 using Catmull-Rom / cubic B-spline interpolation, month crossfades, screen compositing, and anti-aliased isolines—wrapping seamlessly onto the 3D globe and transitioning smoothly to flat street view as you zoom in. Clicking or searching hits the Flask backend for NREL PVWatts v8 production estimates (with a deterministic local fallback if NREL is unreachable) and Nominatim geocoding, while roof geometry (`Turf.js`), solar position (`SunCalc`), economics, unit formatting, and saved-place caching (`localStorage` + SQLite) run client-side.

```mermaid
flowchart LR
    NP["NASA POWER & U.S. EIA<br/>(Precomputed by Python scripts)"] -->|Static JSON| GPU["MapLibre GL WebGL Shader<br/>Bicubic Textures & Instant Hover"]
    USER["Click / Search / Roof Polygon"] -->|GET /api/solar-data & /api/geocode| FLASK["Flask Backend<br/>(Server-side API keys)"]
    FLASK -->|Live query| EXT["NREL PVWatts v8 & Nominatim"]
    FLASK -.->|Fallback if unreachable| MOCK["Local Solar Simulator"]
    USER -->|Client-side| LOCAL["SunCalc, Turf.js, EcoEconomics & Compare"]
    FLASK --> UI["Panel Charts, CSV Exports & SQLite + localStorage"]
    LOCAL --> UI
```

---

## Data Sources and Credits

| Source | What It Provides | Link & Attribution |
| :--- | :--- | :--- |
| **NREL PVWatts v8** | Site-specific monthly & annual AC solar production (`kWh`), solar radiation, and capacity factor | [pvwatts.nrel.gov](https://pvwatts.nrel.gov/) · API via `developer.nlr.gov` |
| **NASA POWER** | Precomputed monthly climatology for irradiance (`ALLSKY_SFC_SW_DWN`), cloud cover (`CLOUD_AMT`), temperature (`T2M`), and snow depth (`SNODP`) | [power.larc.nasa.gov](https://power.larc.nasa.gov/) (CERES SYN1deg & MERRA-2) |
| **U.S. EIA** | Precomputed state residential electricity rates (`¢/kWh`) & 7-source generation mix (`2025 Annual`) | [eia.gov/electricity](https://www.eia.gov/electricity/data.php) (EIA Open Data API v2) |
| **OpenStreetMap Nominatim** | Backend-proxied city and address search (`/api/geocode`) with rate limiting and caching | [nominatim.openstreetmap.org](https://nominatim.openstreetmap.org/) · © OpenStreetMap contributors |
| **Esri World Imagery** | High-resolution satellite tiles used during rooftop polygon drawing | Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics |
| **OpenFreeMap / OpenMapTiles / OSM** | Dark vector base map tiles, coastlines, boundaries, and place labels | [openfreemap.org](https://openfreemap.org/) · MapLibre \| OpenFreeMap © OpenMapTiles · © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors |

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Python, Flask 3, Flask-CORS, Gunicorn, SQLite, `requests`, `python-dotenv` |
| **Mapping & Geometry** | MapLibre GL JS `5.6.0` (3D Globe + Mercator projections & sky atmosphere), custom WebGL2 / WebGL1 shader (`SolarHeatmapLayer`), native roof editor (`EcoRoofTool`), Turf.js `7` |
| **Charts, Astronomy & Client State** | Chart.js `4.4.3`, SunCalc `1.9.0`, `EcoUnits`, `EcoEconomics`, `EcoCompare`, `EcoSavedStore` (`localStorage` + CSV/JSON exports), `Sora` & `Inter` typography |
| **Deployment** | Render (auto-deployed from GitHub `main`) |

---

## Roadmap

Planned additions (not yet built):

- [ ] **Surface Albedo & Bifacial Gains** — Ground reflectance boost estimates combining snow depth and winter irradiance.
- [ ] **Hourly Typical-Day Output Curve** — Hour-by-hour generation curve in the Sun tab blending SunCalc elevation with cloud cover.

---

## Notes

- **Approximate estimates:** PVWatts outputs assume residential fixed array defaults (14% losses, adjustable tilt/azimuth), and savings/payback figures are conservative rough ranges (`85%–100%` offset) rather than engineering quotes.
- **Free-tier hosting:** The live demo runs on Render and may take a moment to wake up after periods of inactivity (indicated by the **Waking up** status pill).
