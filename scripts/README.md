# EcoGrid Data Prep (`scripts/build_solar_grid.py`)

Generates `data/solar-grid.json` — a precomputed 2-degree global monthly climatology grid (`12 months × 85 × 180 = 183,600` cells) containing:
- **Solar Irradiance** (`kWh/m²/day`) — NASA POWER CERES SYN1deg `ALLSKY_SFC_SW_DWN`
- **Cloud Cover** (`%`) — NASA POWER CERES SYN1deg `CLOUD_AMT`
- **Average Temperature** (`°C`) — NASA POWER MERRA-2 `T2M`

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
