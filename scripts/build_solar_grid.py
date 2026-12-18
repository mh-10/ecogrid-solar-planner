"""
scripts/build_solar_grid.py
One-time data preparation script for EcoGrid's Windy-style global solar atlas.

Builds a coarse 2-degree global grid (-84..+84 lat, -179..+179 lon: 85 x 180 = 15,300 cells)
across 12 monthly climatologies for:
  - irradiance : All-sky surface shortwave downward irradiance (kWh/m^2/day)
  - cloud      : Total cloud cover (%)
  - temp       : 2-meter air temperature (deg C)
  - snow       : Average snow depth (cm)

Data Sources
------------
  --source s3  (default, fast ~20s)
      Reads the official NASA POWER Climatology Zarr archives on AWS S3:
        - CERES SYN1deg (ALLSKY_SFC_SW_DWN, CLOUD_AMT)
        - MERRA-2       (T2M)
      Requires `numpy` and `numcodecs` (dev-only; not needed by the Flask server).

  --source api (pure requests + stdlib, ~50 min for full globe, resumable)
      Queries NASA POWER Regional Climatology REST API in 10x10 degree tiles
      with polite delays, exponential backoff, and checkpointing.

Output
------
Writes compact JSON to `data/solar-grid.json`, structured as 12 months x grid cells.
The frontend loads this static file once and never calls an external API on hover/pan.

Usage
-----
  python scripts/build_solar_grid.py
  python scripts/build_solar_grid.py --source s3 --delay 0.05
  python scripts/build_solar_grid.py --source api --delay 2.1 --resume
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import requests

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT_DIR / "data" / "solar-grid.json"
CHECKPOINT_PATH = ROOT_DIR / "scripts" / ".grid_checkpoint.json"

MONTH_KEYS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]

LAT_MIN, LAT_MAX, STEP = -84, 84, 2
LON_MIN, LON_MAX = -179, 179
TARGET_LATS = list(range(LAT_MIN, LAT_MAX + 1, STEP))   # 85 rows
TARGET_LONS = list(range(LON_MIN, LON_MAX + 1, STEP))   # 180 cols

SYN_ZARR_URL = (
    "https://nasa-power.s3.us-west-2.amazonaws.com/"
    "syn1deg/temporal/power_syn1deg_climatology_temporal_lst.zarr"
)
MERRA_ZARR_URL = (
    "https://nasa-power.s3.us-west-2.amazonaws.com/"
    "merra2/temporal/power_merra2_climatology_temporal_lst.zarr"
)
NASA_REGIONAL_URL = "https://power.larc.nasa.gov/api/temporal/climatology/regional"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _http_get_with_retry(
    session: requests.Session,
    url: str,
    params: dict[str, Any] | None = None,
    timeout: int = 30,
    max_retries: int = 5,
) -> requests.Response:
    """HTTP GET with exponential backoff for transient errors and 429 limits."""
    backoff = 2.0
    for attempt in range(1, max_retries + 1):
        try:
            resp = session.get(url, params=params, timeout=timeout)
            if resp.status_code == 429 or resp.status_code >= 500:
                if attempt == max_retries:
                    resp.raise_for_status()
                wait = backoff * attempt
                print(f"    [retry {attempt}/{max_retries}] HTTP {resp.status_code}, waiting {wait:.1f}s...")
                time.sleep(wait)
                continue
            resp.raise_for_status()
            return resp
        except requests.RequestException as exc:
            if attempt == max_retries:
                raise
            wait = backoff * attempt
            print(f"    [retry {attempt}/{max_retries}] {exc}, waiting {wait:.1f}s...")
            time.sleep(wait)
    raise RuntimeError("Unreachable")


def _build_payload(
    irr_grid: list[list[float]],
    cloud_grid: list[list[float]],
    temp_grid: list[list[float]],
    snow_grid: list[list[float]],
    source_note: str,
) -> dict[str, Any]:
    """Assemble the final 12-month x grid-cells JSON structure."""
    n_cells = len(TARGET_LATS) * len(TARGET_LONS)
    months_out = []
    for m_idx in range(12):
        cells = []
        for c_idx in range(n_cells):
            irr = round(float(irr_grid[m_idx][c_idx]), 2)
            cld = round(max(0.0, min(100.0, float(cloud_grid[m_idx][c_idx]))), 1)
            tmp = round(float(temp_grid[m_idx][c_idx]), 1)
            sno = round(max(0.0, float(snow_grid[m_idx][c_idx])), 1)
            cells.append([irr, cld, tmp, sno])
        months_out.append({
            "month": m_idx + 1,
            "name": MONTH_NAMES[m_idx],
            "cells": cells,
        })

    return {
        "meta": {
            "source": source_note,
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "resolution_deg": STEP,
            "lat_min": LAT_MIN,
            "lat_max": LAT_MAX,
            "lon_min": LON_MIN,
            "lon_max": LON_MAX,
            "rows": len(TARGET_LATS),
            "cols": len(TARGET_LONS),
            "months": [k.title() for k in MONTH_KEYS],
            "fields": ["irradiance", "cloud", "temp", "snow"],
            "units": {
                "irradiance": "kWh/m²/day",
                "cloud": "%",
                "temp": "°C",
                "snow": "cm",
            },
        },
        "months": months_out,
    }


def _print_summary(payload: dict[str, Any]) -> None:
    """Print range sanity checks and sample locations."""
    rows = payload["meta"]["rows"]
    cols = payload["meta"]["cols"]

    def sample(lat: float, lon: float, month_idx: int) -> list[float]:
        r = round((lat - LAT_MIN) / STEP)
        c = round((lon - LON_MIN) / STEP)
        r = max(0, min(rows - 1, r))
        c = max(0, min(cols - 1, c))
        return payload["months"][month_idx]["cells"][r * cols + c]

    all_irr = [c[0] for m in payload["months"] for c in m["cells"]]
    all_cld = [c[1] for m in payload["months"] for c in m["cells"]]
    all_tmp = [c[2] for m in payload["months"] for c in m["cells"]]
    all_sno = [c[3] for m in payload["months"] for c in m["cells"]]
    print("\nSummary statistics across 12 months x 15,300 cells:")
    print(f"  Irradiance : {min(all_irr):.2f} .. {max(all_irr):.2f} kWh/m2/day")
    print(f"  Cloud Cover: {min(all_cld):.1f} .. {max(all_cld):.1f} %")
    print(f"  Temperature: {min(all_tmp):.1f} .. {max(all_tmp):.1f} deg C")
    print(f"  Snow Depth : {min(all_sno):.1f} .. {max(all_sno):.1f} cm")
    print("  Samples (Jun / Dec):")
    for label, lat, lon in [
        ("Phoenix, US", 33.4, -112.1),
        ("London, UK ", 51.5, -0.1),
        ("Quito, EC  ", -0.2, -78.5),
        ("Sydney, AU ", -33.9, 151.2),
    ]:
        jun = sample(lat, lon, 5)
        dec = sample(lat, lon, 11)
        print(f"    {label} -> Jun: {jun} | Dec: {dec}")


# ---------------------------------------------------------------------------
# Strategy 1: NASA POWER Official AWS S3 Zarr Archive (fast, exact)
# ---------------------------------------------------------------------------

def _fetch_zarr_variable(
    base_url: str,
    var_name: str,
    delay: float,
    workers: int,
):
    """Download and decode a 3D (time, lat, lon) Zarr variable into numpy arrays."""
    try:
        import numcodecs
        import numpy as np
    except ImportError as exc:
        raise SystemExit(
            "ERROR: '--source s3' requires `numpy` and `numcodecs`.\n"
            "Install them via: pip install numpy numcodecs\n"
            "Or run with:      python scripts/build_solar_grid.py --source api"
        ) from exc

    session = requests.Session()
    meta = _http_get_with_retry(session, f"{base_url}/.zmetadata").json()["metadata"]

    def read_1d(coord_name: str):
        cm = meta[f"{coord_name}/.zarray"]
        raw = _http_get_with_retry(session, f"{base_url}/{coord_name}/0").content
        buf = numcodecs.get_codec(cm["compressor"]).decode(raw)
        return np.frombuffer(buf, dtype=np.dtype(cm["dtype"]))

    lats = read_1d("lat")
    lons = read_1d("lon")

    am = meta[f"{var_name}/.zarray"]
    shape = tuple(am["shape"])
    chunks = tuple(am["chunks"])
    sep = am.get("dimension_separator", ".")
    dtype = np.dtype(am["dtype"])
    comp = numcodecs.get_codec(am["compressor"])
    filters = [numcodecs.get_codec(f) for f in (am.get("filters") or [])]

    n_lat_chunks = math.ceil(shape[1] / chunks[1])
    n_lon_chunks = math.ceil(shape[2] / chunks[2])
    total_chunks = n_lat_chunks * n_lon_chunks

    out = np.full((12, shape[1], shape[2]), np.nan, dtype=np.float32)

    def fetch_one(ci: int, cj: int):
        if delay > 0:
            time.sleep(delay)
        local_session = requests.Session()
        key = f"0{sep}{ci}{sep}{cj}"
        raw = _http_get_with_retry(local_session, f"{base_url}/{var_name}/{key}").content
        buf = comp.decode(raw)
        arr = np.frombuffer(buf, dtype=dtype).reshape(chunks)
        for flt in reversed(filters):
            arr = flt.decode(arr)
        arr = np.asarray(arr, dtype=np.float32).reshape(chunks)
        i0, j0 = ci * chunks[1], cj * chunks[2]
        di = min(chunks[1], shape[1] - i0)
        dj = min(chunks[2], shape[2] - j0)
        return i0, di, j0, dj, arr[:12, :di, :dj]

    print(f"  Fetching {var_name} ({total_chunks} Zarr chunks)...")
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [
            pool.submit(fetch_one, ci, cj)
            for ci in range(n_lat_chunks)
            for cj in range(n_lon_chunks)
        ]
        for fut in as_completed(futures):
            i0, di, j0, dj, block = fut.result()
            out[:, i0:i0 + di, j0:j0 + dj] = block
            done += 1
            if done % 25 == 0 or done == total_chunks:
                print(f"    [{var_name}] {done}/{total_chunks} chunks", flush=True)

    return lats, lons, out


def _fill_nans_nearest(arr_2d, fill_zero_if_polar: bool = False, target_lats=None):
    """Replace any NaN values cleanly so canvas interpolation has no holes."""
    import numpy as np

    out = arr_2d.copy()
    if fill_zero_if_polar and target_lats is not None:
        for r, lat in enumerate(target_lats):
            if abs(lat) >= 60:
                row_mask = np.isnan(out[r])
                out[r, row_mask] = 0.0

    # Fill any remaining NaNs via longitudinal then latitudinal nearest neighbor
    if np.isnan(out).any():
        rows, cols = out.shape
        for r in range(rows):
            if np.isnan(out[r]).all():
                continue
            valid = np.where(~np.isnan(out[r]))[0]
            if len(valid) < cols:
                invalid = np.where(np.isnan(out[r]))[0]
                for c in invalid:
                    nearest = valid[np.argmin(np.abs(valid - c))]
                    out[r, c] = out[r, nearest]
        for r in range(rows):
            if np.isnan(out[r]).any():
                nearest_r = r - 1 if r > 0 and not np.isnan(out[r - 1]).all() else r + 1
                nearest_r = max(0, min(rows - 1, nearest_r))
                out[r] = out[nearest_r]
    return np.nan_to_num(out, nan=0.0)


def build_from_s3(delay: float, workers: int) -> dict[str, Any]:
    """Fetch NASA POWER SYN1deg + MERRA-2 climatology Zarrs and resample to 2 deg."""
    import numpy as np

    syn_lats, syn_lons, sw_wm2 = _fetch_zarr_variable(SYN_ZARR_URL, "ALLSKY_SFC_SW_DWN", delay, workers)
    _, _, cld = _fetch_zarr_variable(SYN_ZARR_URL, "CLOUD_AMT", delay, workers)
    mer_lats, mer_lons, t2m = _fetch_zarr_variable(MERRA_ZARR_URL, "T2M", delay, workers)
    _, _, snodp = _fetch_zarr_variable(MERRA_ZARR_URL, "SNODP", delay, workers)

    # Convert irradiance W/m^2 -> kWh/m^2/day
    sw_kwh = sw_wm2 * 0.024

    # Precompute vectorized index mappings to the 2-degree target grid
    # For SYN1deg (1 deg grid at .5 centers): average the 2x2 cells around each target (lat, lon)
    syn_r0 = np.array([int(np.argmin(np.abs(syn_lats - (t_lat - 0.5)))) for t_lat in TARGET_LATS])
    syn_r1 = np.array([int(np.argmin(np.abs(syn_lats - (t_lat + 0.5)))) for t_lat in TARGET_LATS])
    syn_c0 = np.array([int(np.argmin(np.abs(syn_lons - (t_lon - 0.5)))) for t_lon in TARGET_LONS])
    syn_c1 = np.array([int(np.argmin(np.abs(syn_lons - (t_lon + 0.5)))) for t_lon in TARGET_LONS])

    # For MERRA-2 (0.5 x 0.625 deg): nearest sample at each target (lat, lon)
    mer_r_idx = np.array([int(np.argmin(np.abs(mer_lats - t_lat))) for t_lat in TARGET_LATS])
    mer_c_idx = np.array([int(np.argmin(np.abs(mer_lons - t_lon))) for t_lon in TARGET_LONS])

    irr_months: list[list[float]] = []
    cld_months: list[list[float]] = []
    tmp_months: list[list[float]] = []
    sno_months: list[list[float]] = []

    for m in range(12):
        sw_stack = np.stack([
            sw_kwh[m][np.ix_(syn_r0, syn_c0)],
            sw_kwh[m][np.ix_(syn_r0, syn_c1)],
            sw_kwh[m][np.ix_(syn_r1, syn_c0)],
            sw_kwh[m][np.ix_(syn_r1, syn_c1)],
        ], axis=0)
        cld_stack = np.stack([
            cld[m][np.ix_(syn_r0, syn_c0)],
            cld[m][np.ix_(syn_r0, syn_c1)],
            cld[m][np.ix_(syn_r1, syn_c0)],
            cld[m][np.ix_(syn_r1, syn_c1)],
        ], axis=0)

        # Avoid RuntimeWarning on all-NaN polar slices
        sw_cnt = np.sum(~np.isnan(sw_stack), axis=0)
        irr_2d = np.where(sw_cnt > 0, np.nansum(sw_stack, axis=0) / np.maximum(sw_cnt, 1), np.nan)
        cld_cnt = np.sum(~np.isnan(cld_stack), axis=0)
        cld_2d = np.where(cld_cnt > 0, np.nansum(cld_stack, axis=0) / np.maximum(cld_cnt, 1), np.nan)
        tmp_2d = t2m[m][np.ix_(mer_r_idx, mer_c_idx)]
        # SNODP is NaN over oceans -> zero out rather than nearest-neighbor bleeding from land
        sno_2d = np.nan_to_num(snodp[m][np.ix_(mer_r_idx, mer_c_idx)], nan=0.0)

        irr_2d = _fill_nans_nearest(irr_2d, fill_zero_if_polar=True, target_lats=TARGET_LATS)
        cld_2d = _fill_nans_nearest(cld_2d)
        tmp_2d = _fill_nans_nearest(tmp_2d)

        irr_months.append(irr_2d.ravel().tolist())
        cld_months.append(cld_2d.ravel().tolist())
        tmp_months.append(tmp_2d.ravel().tolist())
        sno_months.append(sno_2d.ravel().tolist())

    return _build_payload(
        irr_months,
        cld_months,
        tmp_months,
        sno_months,
        "NASA POWER Climatology (CERES SYN1deg + MERRA-2 via AWS Open Data)",
    )


# ---------------------------------------------------------------------------
# Strategy 2: NASA POWER Regional Climatology REST API (batched 10x10 tiles)
# ---------------------------------------------------------------------------

def build_from_api(delay: float, resume: bool) -> dict[str, Any]:
    """
    Query NASA POWER Regional Climatology API in 10x10 degree tiles.
    One parameter per request (API limit), with polite delay and checkpointing.
    """
    session = requests.Session()
    checkpoint: dict[str, dict[str, list[float]]] = {}
    if resume and CHECKPOINT_PATH.exists():
        checkpoint = json.loads(CHECKPOINT_PATH.read_text(encoding="utf-8"))
        print(f"Resumed checkpoint with {len(checkpoint)} cells.")

    lat_boxes = list(range(-80, 80, 10))
    lon_boxes = list(range(-180, 180, 10))
    params_list = ["ALLSKY_SFC_SW_DWN", "CLOUD_AMT", "T2M", "SNODP"]

    total_reqs = len(lat_boxes) * len(lon_boxes) * len(params_list)
    req_num = 0

    for lat_min in lat_boxes:
        lat_max = min(84, lat_min + 10)
        for lon_min in lon_boxes:
            lon_max = lon_min + 10
            box_key = f"{lat_min}:{lon_min}"
            if box_key in checkpoint and all(p in checkpoint[box_key] for p in params_list):
                req_num += len(params_list)
                continue

            checkpoint.setdefault(box_key, {})
            for param in params_list:
                req_num += 1
                if param in checkpoint[box_key]:
                    continue

                resp = _http_get_with_retry(
                    session,
                    NASA_REGIONAL_URL,
                    params={
                        "parameters": param,
                        "community": "RE",
                        "latitude-min": lat_min,
                        "latitude-max": lat_max,
                        "longitude-min": lon_min,
                        "longitude-max": lon_max,
                        "format": "JSON",
                    },
                    timeout=30,
                )
                data = resp.json()
                pts: dict[str, list[float]] = {}
                for feat in data.get("features", []):
                    lon, lat = feat["geometry"]["coordinates"][:2]
                    vals = feat["properties"]["parameter"][param]
                    pts[f"{lat:.1f},{lon:.1f}"] = [
                        0.0 if vals[m] in (None, -999, -999.0) else float(vals[m])
                        for m in MONTH_KEYS
                    ]
                checkpoint[box_key][param] = pts  # type: ignore[assignment]
                print(f"  [{req_num}/{total_reqs}] {box_key} {param} ({len(pts)} pts)")
                time.sleep(delay)

            CHECKPOINT_PATH.write_text(json.dumps(checkpoint), encoding="utf-8")

    # Map API tiles onto the 2-degree target grid
    irr_months = [[0.0] * (len(TARGET_LATS) * len(TARGET_LONS)) for _ in range(12)]
    cld_months = [[0.0] * (len(TARGET_LATS) * len(TARGET_LONS)) for _ in range(12)]
    tmp_months = [[0.0] * (len(TARGET_LATS) * len(TARGET_LONS)) for _ in range(12)]
    sno_months = [[0.0] * (len(TARGET_LATS) * len(TARGET_LONS)) for _ in range(12)]

    # Flatten point dictionary
    flat: dict[str, dict[str, list[float]]] = {p: {} for p in params_list}
    for box_data in checkpoint.values():
        for param, pts in box_data.items():
            if isinstance(pts, dict):
                flat[param].update(pts)

    cols = len(TARGET_LONS)
    for r, lat in enumerate(TARGET_LATS):
        clamped_lat = max(-79.5, min(79.5, lat - 0.5))
        for c, lon in enumerate(TARGET_LONS):
            key = f"{clamped_lat:.1f},{lon - 0.5:.1f}"
            idx = r * cols + c
            for m in range(12):
                irr_months[m][idx] = flat["ALLSKY_SFC_SW_DWN"].get(key, [0.0] * 12)[m]
                cld_months[m][idx] = flat["CLOUD_AMT"].get(key, [0.0] * 12)[m]
                tmp_months[m][idx] = flat["T2M"].get(key, [0.0] * 12)[m]
                sno_months[m][idx] = flat["SNODP"].get(key, [0.0] * 12)[m]

    return _build_payload(
        irr_months,
        cld_months,
        tmp_months,
        sno_months,
        "NASA POWER Regional Climatology REST API",
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Build global 2-deg solar/cloud/temp grid JSON.")
    parser.add_argument(
        "--source",
        choices=["s3", "api"],
        default="s3",
        help="s3 (fast AWS NASA POWER Zarr, default) or api (NASA POWER REST regional endpoint).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help=f"Output JSON path (default: {DEFAULT_OUTPUT})",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=None,
        help="Delay in seconds between requests (default: 0.02 for s3, 2.1 for api).",
    )
    parser.add_argument("--workers", type=int, default=6, help="Concurrent workers for --source s3.")
    parser.add_argument("--resume", action="store_true", help="Resume --source api from checkpoint.")
    args = parser.parse_args()

    t0 = time.time()
    print(f"Building 2-degree global climatology grid ({len(TARGET_LATS)}x{len(TARGET_LONS)} cells) via --source {args.source}...")

    if args.source == "s3":
        delay = 0.02 if args.delay is None else args.delay
        payload = build_from_s3(delay=delay, workers=args.workers)
    else:
        delay = 2.1 if args.delay is None else args.delay
        payload = build_from_api(delay=delay, resume=args.resume)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, separators=(",", ":"))
    args.output.write_text(raw, encoding="utf-8")

    size_mb = len(raw.encode("utf-8")) / (1024 * 1024)
    print(f"\nSaved {args.output} ({size_mb:.2f} MB) in {time.time() - t0:.1f}s")
    _print_summary(payload)
    return 0


if __name__ == "__main__":
    sys.exit(main())
