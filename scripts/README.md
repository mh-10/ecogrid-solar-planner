# EcoGrid Data Prep (`scripts/build_solar_grid.py`)

Generates `data/solar-grid.json` — a precomputed 2-degree global monthly climatology grid (`12 months × 85 × 180 = 183,600` cells) containing:
- **Solar Irradiance** (`kWh/m²/day`) — NASA POWER CERES SYN1deg `ALLSKY_SFC_SW_DWN`
- **Cloud Cover** (`%`) — NASA POWER CERES SYN1deg `CLOUD_AMT`
- **Average Temperature** (`°C`) — NASA POWER MERRA-2 `T2M`
- **Snow Depth** (`cm`) — NASA POWER MERRA-2 `SNODP`

The frontend loads `/data/solar-grid.json` once on startup and never hits an external API while hovering, zooming, scrubbing months, or switching layers.

## How to Re-run

### Option 1: Fast Mode via NASA POWER AWS S3 Zarr (Recommended, ~20–40 seconds)

Requires `numpy` and `numcodecs` (dev-only dependencies; not required on the production Flask server):

```bash
pip install numpy numcodecs requests
python scripts/build_solar_grid.py
```

Optional flags:
- `--workers 6` — concurrent chunk downloaders (default: `6`)
- `--delay 0.02` — per-chunk delay in seconds (default: `0.02`)
- `--output path/to/file.json` — custom output path (default: `data/solar-grid.json`)

### Option 2: Batched NASA POWER REST API Mode (Zero extra dependencies, ~50 minutes)

Uses only `requests` and queries the NASA POWER Regional Climatology endpoint (`power.larc.nasa.gov/api/temporal/climatology/regional`) in 10°×10° tiles with rate-limit delays and automatic checkpointing:

```bash
python scripts/build_solar_grid.py --source api --delay 2.1
```

If interrupted, resume from `scripts/.grid_checkpoint.json`:

```bash
python scripts/build_solar_grid.py --source api --delay 2.1 --resume
```

---

# US Electricity Price & Grid Mix (`scripts/build_eia_data.py`)

Generates static US state-level datasets (`50 states + DC`) for the **Electricity price** and **Clean grid** map layers and the **Estimated savings** panel:
- `data/us-energy.json` — average residential retail electricity price (`¢/kWh`), electricity generation mix (`solar`, `wind`, `hydro`, `nuclear`, `gas`, `coal`, `other`), non-fossil clean percentage, and state percentile rankings.
- `data/us-states.json` — simplified US Census cartographic state polygons.

The browser loads these static JSON files once and never calls the EIA API directly (`EIA_API_KEY` stays strictly server-side / build-time).

## Last Updated
- **Period:** `2025 Annual`
- **Generated:** `2026-12-17T05:58:57Z`
- **Source:** U.S. Energy Information Administration (EIA) Open Data API v2 (`/v2/electricity/retail-sales` &amp; `/v2/electricity/electric-power-operational-data`)

## How to Re-run

### Using an EIA Open Data API v2 Key (Server-Side Env Var)
Set `EIA_API_KEY` in your `.env` file or shell environment, then run:

```bash
python scripts/build_eia_data.py --source api
```

### Direct EIA Official Tables Mode (Zero API Key Required)
Fetches the latest official published Electric Power Monthly `.xlsx` tables directly from `www.eia.gov` (also runs automatically in default `--source auto` mode when `EIA_API_KEY` is unset):

```bash
python scripts/build_eia_data.py --source tables
```
