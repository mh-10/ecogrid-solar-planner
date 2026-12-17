"""
scripts/build_eia_data.py
One-time / periodic data preparation script for EcoGrid's US electricity price,
generation mix, and solar savings estimate layers.

Fetches state-level (50 states + DC):
  - Average residential electricity retail price (cents / kWh)
  - Net electricity generation mix (% shares across solar, wind, hydro, nuclear, gas, coal, other)
  - Clean / non-fossil grid share (% of generation from solar, wind, hydro, nuclear, geothermal, biomass)

Data Sources
------------
  --source auto (default)
      Uses EIA Open Data API v2 when `EIA_API_KEY` is set in environment / `.env`;
      otherwise falls back automatically to EIA's official published Electric Power
      Monthly Excel workbooks (`www.eia.gov/electricity/monthly/xls/table_*.xlsx`).

  --source api
      Queries `https://api.eia.gov/v2/` using `EIA_API_KEY` (kept strictly server-side
      / build-time — never embedded into frontend JS).

  --source tables
      Downloads EIA's official published Electric Power Monthly `.xlsx` tables
      (`Table 5.6.B` residential price + `Tables 1.3.B–1.18.B` generation by energy
      source, utility + small-scale solar PV) using only Python stdlib + `requests`.

Outputs
-------
  - `data/us-energy.json` : Precomputed per-state prices, mix shares, percentiles, and metadata.
  - `data/us-states.json` : Simplified US Census cartographic state polygons (50 states + DC).

Usage
-----
  python scripts/build_eia_data.py
  python scripts/build_eia_data.py --source api
  python scripts/build_eia_data.py --source tables
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

import requests

try:
    from dotenv import load_dotenv
except ImportError:
    load_dotenv = None

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
OUTPUT_ENERGY = DATA_DIR / "us-energy.json"
OUTPUT_STATES = DATA_DIR / "us-states.json"

EIA_API_BASE = "https://api.eia.gov/v2/electricity"
EIA_XLS_BASE = "https://www.eia.gov/electricity/monthly/xls"
US_STATES_GEOJSON_URL = (
    "https://raw.githubusercontent.com/PublicaMundi/MappingAPI/master/data/geojson/us-states.json"
)

STATE_NAME_TO_CODE = {
    "Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR",
    "California": "CA", "Colorado": "CO", "Connecticut": "CT", "Delaware": "DE",
    "District of Columbia": "DC", "Florida": "FL", "Georgia": "GA", "Hawaii": "HI",
    "Idaho": "ID", "Illinois": "IL", "Indiana": "IN", "Iowa": "IA",
    "Kansas": "KS", "Kentucky": "KY", "Louisiana": "LA", "Maine": "ME",
    "Maryland": "MD", "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN",
    "Mississippi": "MS", "Missouri": "MO", "Montana": "MT", "Nebraska": "NE",
    "Nevada": "NV", "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM",
    "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH",
    "Oklahoma": "OK", "Oregon": "OR", "Pennsylvania": "PA", "Rhode Island": "RI",
    "South Carolina": "SC", "South Dakota": "SD", "Tennessee": "TN", "Texas": "TX",
    "Utah": "UT", "Vermont": "VT", "Virginia": "VA", "Washington": "WA",
    "West Virginia": "WV", "Wisconsin": "WI", "Wyoming": "WY",
}
CODE_TO_STATE_NAME = {v: k for k, v in STATE_NAME_TO_CODE.items()}

MIX_KEYS = ("solar", "wind", "hydro", "nuclear", "gas", "coal", "other")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _load_env_key(cli_key: str = "") -> str:
    if cli_key:
        return cli_key.strip()
    if load_dotenv is not None and (ROOT_DIR / ".env").exists():
        load_dotenv(ROOT_DIR / ".env")
    env_val = os.environ.get("EIA_API_KEY", "").strip()
    if env_val:
        return env_val
    # Simple fallback .env parser if python-dotenv is absent
    env_file = ROOT_DIR / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == "EIA_API_KEY":
                return v.strip().strip('"').strip("'")
    return ""


def _parse_float(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        return float(raw)
    s = str(raw).strip().replace(",", "")
    if not s or s in {"--", "NM", "W", "NA", "*", "."}:
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0


def _read_xlsx_rows(content: bytes) -> list[dict[str, str]]:
    zf = zipfile.ZipFile(io.BytesIO(content))
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    strings: list[str] = []
    if "xl/sharedStrings.xml" in zf.namelist():
        root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
        for si in root.findall(f"{ns}si"):
            strings.append("".join(t.text or "" for t in si.iter(f"{ns}t")))

    sheets = sorted(n for n in zf.namelist() if n.startswith("xl/worksheets/sheet"))
    root = ET.fromstring(zf.read(sheets[0]))
    rows: list[dict[str, str]] = []
    for row in root.findall(f".//{ns}row"):
        vals: dict[str, str] = {}
        for c in row.findall(f"{ns}c"):
            ref = c.attrib.get("r", "")
            col = "".join(ch for ch in ref if ch.isalpha())
            t = c.attrib.get("t")
            v = c.find(f"{ns}v")
            val = ""
            if v is not None and v.text is not None:
                val = strings[int(v.text)] if t == "s" else v.text
            vals[col] = val
        rows.append(vals)
    return rows


def _download_xlsx(filename: str, delay: float = 0.15) -> list[dict[str, str]]:
    url = f"{EIA_XLS_BASE}/{filename}"
    resp = requests.get(url, timeout=30)
    resp.raise_for_status()
    time.sleep(delay)
    return _read_xlsx_rows(resp.content)


def _extract_state_col(rows: list[dict[str, str]], col: str = "B") -> dict[str, float]:
    out: dict[str, float] = {}
    for row in rows:
        name = (row.get("A") or "").strip()
        if name in STATE_NAME_TO_CODE:
            out[STATE_NAME_TO_CODE[name]] = _parse_float(row.get(col))
    return out


# ---------------------------------------------------------------------------
# Source 1: Official EIA Electric Power Monthly Tables
# ---------------------------------------------------------------------------

def fetch_via_eia_tables(delay: float = 0.15) -> tuple[dict[str, dict], dict]:
    print("  [eia-tables] Downloading EIA Table 5.6.B (residential electricity prices)...")
    price_rows = _download_xlsx("table_5_06_b.xlsx", delay)
    period_label = "Latest YTD"
    for row in price_rows[:8]:
        val = (row.get("B") or "").strip()
        if "YTD" in val or re.search(r"20\d{2}", val):
            period_label = val
            break
    prices = _extract_state_col(price_rows, "B")

    table_specs = {
        "total_utility": "table_1_03_b.xlsx",
        "coal":          "table_1_04_b.xlsx",
        "petrol_liq":    "table_1_05_b.xlsx",
        "petrol_coke":   "table_1_06_b.xlsx",
        "nat_gas":       "table_1_07_b.xlsx",
        "other_gas":     "table_1_08_b.xlsx",
        "nuclear":       "table_1_09_b.xlsx",
        "hydro":         "table_1_10_b.xlsx",
        "other_src":     "table_1_13_b.xlsx",
        "wind":          "table_1_14_b.xlsx",
        "biomass":       "table_1_15_b.xlsx",
        "geothermal":    "table_1_16_b.xlsx",
        "solar_pv":      "table_1_17_b.xlsx",
        "solar_th":      "table_1_18_b.xlsx",
    }

    series: dict[str, dict[str, float]] = {}
    small_scale_solar_pv: dict[str, float] = {}

    for key, fname in table_specs.items():
        print(f"  [eia-tables] Downloading {fname}...")
        rows = _download_xlsx(fname, delay)
        series[key] = _extract_state_col(rows, "B")
        if key == "solar_pv":
            # Column G in Table 1.17.B holds Estimated Small Scale Solar PV Generation
            small_scale_solar_pv = _extract_state_col(rows, "G")

    states_out: dict[str, dict] = {}
    for name, code in STATE_NAME_TO_CODE.items():
        price_cents = round(prices.get(code, 0.0), 2)

        coal    = max(0.0, series["coal"].get(code, 0.0))
        gas     = max(0.0, series["nat_gas"].get(code, 0.0)) + max(0.0, series["other_gas"].get(code, 0.0))
        nuclear = max(0.0, series["nuclear"].get(code, 0.0))
        hydro   = max(0.0, series["hydro"].get(code, 0.0))
        wind    = max(0.0, series["wind"].get(code, 0.0))
        solar   = max(0.0, series["solar_pv"].get(code, 0.0)) + max(0.0, series["solar_th"].get(code, 0.0))

        petrol     = max(0.0, series["petrol_liq"].get(code, 0.0)) + max(0.0, series["petrol_coke"].get(code, 0.0))
        biomass    = max(0.0, series["biomass"].get(code, 0.0))
        geothermal = max(0.0, series["geothermal"].get(code, 0.0))
        other_misc = max(0.0, series["other_src"].get(code, 0.0))

        # Total = Utility Scale Net Gen (1.3.B) + Small Scale Solar PV (1.17.B col G)
        util_plus_rooftop = max(
            0.0,
            series["total_utility"].get(code, 0.0) + small_scale_solar_pv.get(code, 0.0),
        )
        known_sum = coal + gas + nuclear + hydro + wind + solar + petrol + biomass + geothermal + other_misc
        denom = max(util_plus_rooftop, known_sum, 1e-6)

        # `other` holds biomass + geothermal + petroleum + other energy sources (+ rounding gap)
        other = max(0.0, denom - (coal + gas + nuclear + hydro + wind + solar))
        non_fossil = solar + wind + hydro + nuclear + biomass + geothermal
        clean_pct = round(max(0.0, min(100.0, (non_fossil / denom) * 100.0)), 1)

        raw_buckets = {
            "solar": solar,
            "wind": wind,
            "hydro": hydro,
            "nuclear": nuclear,
            "gas": gas,
            "coal": coal,
            "other": other,
        }
        mix_pct = {k: round((v / denom) * 100.0, 1) for k, v in raw_buckets.items()}
        # Adjust rounding residual on largest bucket so mix sums cleanly to 100.0%
        diff = round(100.0 - sum(mix_pct.values()), 1)
        if abs(diff) > 0 and sum(mix_pct.values()) > 0:
            biggest = max(mix_pct, key=lambda k: mix_pct[k])
            mix_pct[biggest] = round(max(0.0, mix_pct[biggest] + diff), 1)

        states_out[code] = {
            "code": code,
            "name": name,
            "price_cents": price_cents,
            "clean_pct": clean_pct,
            "mix": mix_pct,
        }

    meta = {
        "source": "U.S. Energy Information Administration (EIA) Electric Power Monthly Tables 5.6.B & 1.3.B–1.18.B",
        "source_mode": "eia_epm_tables",
        "period": period_label,
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "script": "scripts/build_eia_data.py",
    }
    return states_out, meta


# ---------------------------------------------------------------------------
# Source 2: Official EIA Open Data API v2 (with EIA_API_KEY)
# ---------------------------------------------------------------------------

def _safe_eia_get(url: str, params: dict[str, Any], api_key: str, timeout: int = 60, retries: int = 2) -> dict:
    """Perform an EIA API v2 GET with retries and masked API key in any error logs."""
    full_params = {**params, "api_key": api_key}
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            resp = requests.get(url, params=full_params, timeout=timeout)
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            safe_msg = str(exc).replace(api_key, "***") if api_key else str(exc)
            last_err = RuntimeError(safe_msg)
            if attempt < retries:
                time.sleep(2.0 * (attempt + 1))
    raise last_err if last_err else RuntimeError("EIA API request failed")


def fetch_via_eia_api(api_key: str, delay: float = 0.25) -> tuple[dict[str, dict], dict]:
    print("  [eia-api] Fetching residential retail prices from EIA API v2...")
    retail_json = _safe_eia_get(
        f"{EIA_API_BASE}/retail-sales/data/",
        {
            "frequency": "annual",
            "data[0]": "price",
            "facets[sectorid][]": "RES",
            "sort[0][column]": "period",
            "sort[0][direction]": "desc",
            "length": 120,
        },
        api_key=api_key,
        timeout=30,
    )
    retail_rows = retail_json.get("response", {}).get("data", [])

    prices: dict[str, float] = {}
    latest_period = ""
    for r in retail_rows:
        st = r.get("stateid", "")
        if st in CODE_TO_STATE_NAME and st not in prices and r.get("price") is not None:
            prices[st] = round(float(r["price"]), 2)
            if not latest_period:
                latest_period = str(r.get("period", ""))

    time.sleep(delay)
    gen_period = latest_period or str(dt.date.today().year - 1)
    gen_fuels = ["ALL", "COW", "NGO", "NUC", "HYC", "WND", "SPV", "STH", "DPV", "BIO", "GEO", "PET"]

    gen_rows: list[dict] = []
    for try_year in [gen_period, str(int(gen_period) - 1)] if gen_period.isdigit() else [gen_period]:
        print(f"  [eia-api] Fetching state generation mix for {try_year}...")
        gen_json = _safe_eia_get(
            f"{EIA_API_BASE}/electric-power-operational-data/data/",
            {
                "frequency": "annual",
                "data[0]": "generation",
                "facets[sectorid][]": "99",
                "facets[fueltypeid][]": gen_fuels,
                "start": try_year,
                "end": try_year,
                "length": 1500,
            },
            api_key=api_key,
            timeout=60,
        )
        gen_rows = gen_json.get("response", {}).get("data", [])
        if gen_rows:
            gen_period = try_year
            break

    fuel_by_state: dict[str, dict[str, float]] = {c: {} for c in CODE_TO_STATE_NAME}
    for r in gen_rows:
        st = r.get("location", "")
        fuel = r.get("fueltypeid", "")
        val = _parse_float(r.get("generation"))
        if st in fuel_by_state:
            fuel_by_state[st][fuel] = fuel_by_state[st].get(fuel, 0.0) + max(0.0, val)

    states_out: dict[str, dict] = {}
    for code, name in CODE_TO_STATE_NAME.items():
        fmap = fuel_by_state.get(code, {})
        coal    = fmap.get("COW", 0.0)
        gas     = fmap.get("NGO", 0.0)
        nuclear = fmap.get("NUC", 0.0)
        hydro   = fmap.get("HYC", 0.0)
        wind    = fmap.get("WND", 0.0)
        solar   = fmap.get("SPV", 0.0) + fmap.get("STH", 0.0) + fmap.get("DPV", 0.0)
        biomass = fmap.get("BIO", 0.0)
        geoth   = fmap.get("GEO", 0.0)
        petrol  = fmap.get("PET", 0.0)

        # ALL covers utility-scale generation; DPV is estimated small-scale solar PV
        total = max(
            fmap.get("ALL", 0.0) + fmap.get("DPV", 0.0),
            coal + gas + nuclear + hydro + wind + solar + biomass + geoth + petrol,
            1e-6,
        )
        other = max(0.0, total - (coal + gas + nuclear + hydro + wind + solar))
        non_fossil = solar + wind + hydro + nuclear + biomass + geoth
        clean_pct = round(max(0.0, min(100.0, (non_fossil / total) * 100.0)), 1)

        raw = {"solar": solar, "wind": wind, "hydro": hydro, "nuclear": nuclear, "gas": gas, "coal": coal, "other": other}
        mix_pct = {k: round((v / total) * 100.0, 1) for k, v in raw.items()}
        diff = round(100.0 - sum(mix_pct.values()), 1)
        if abs(diff) > 0 and sum(mix_pct.values()) > 0:
            biggest = max(mix_pct, key=lambda k: mix_pct[k])
            mix_pct[biggest] = round(max(0.0, mix_pct[biggest] + diff), 1)

        states_out[code] = {
            "code": code,
            "name": name,
            "price_cents": prices.get(code, 0.0),
            "clean_pct": clean_pct,
            "mix": mix_pct,
        }

    meta = {
        "source": "U.S. Energy Information Administration (EIA) Open Data API v2",
        "source_mode": "eia_api_v2",
        "period": f"{gen_period} Annual",
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "script": "scripts/build_eia_data.py",
    }
    return states_out, meta


# ---------------------------------------------------------------------------
# Rankings & US State Boundaries GeoJSON
# ---------------------------------------------------------------------------

def _attach_percentiles_and_stats(states: dict[str, dict], meta: dict) -> dict:
    codes = sorted(states.keys())
    clean_vals = sorted(states[c]["clean_pct"] for c in codes)
    price_vals = sorted(states[c]["price_cents"] for c in codes)
    n = max(1, len(codes) - 1)

    for c in codes:
        s = states[c]
        below_clean = sum(1 for v in clean_vals if v < s["clean_pct"])
        below_price = sum(1 for v in price_vals if v < s["price_cents"])
        s["clean_percentile"] = round((below_clean / n) * 100)
        s["price_percentile"] = round((below_price / n) * 100)

    def _pct(arr: list[float], p: float) -> float:
        idx = min(len(arr) - 1, max(0, round((len(arr) - 1) * p)))
        return round(arr[idx], 2)

    meta["states_count"] = len(codes)
    meta["stats"] = {
        "price_cents": {
            "min": round(price_vals[0], 2),
            "p2":  _pct(price_vals, 0.02),
            "p50": _pct(price_vals, 0.50),
            "p98": _pct(price_vals, 0.98),
            "max": round(price_vals[-1], 2),
        },
        "clean_pct": {
            "min": round(clean_vals[0], 1),
            "p2":  _pct(clean_vals, 0.02),
            "p50": _pct(clean_vals, 0.50),
            "p98": _pct(clean_vals, 0.98),
            "max": round(clean_vals[-1], 1),
        },
    }
    return meta


def fetch_and_save_us_states(out_path: Path) -> None:
    print("  [geo] Fetching simplified US State boundaries GeoJSON (50 states + DC)...")
    resp = requests.get(US_STATES_GEOJSON_URL, timeout=30)
    resp.raise_for_status()
    raw = resp.json()

    features = []
    for feat in raw.get("features", []):
        name = (feat.get("properties") or {}).get("name", "")
        code = STATE_NAME_TO_CODE.get(name)
        if not code:
            continue
        features.append({
            "type": "Feature",
            "properties": {"code": code, "name": name},
            "geometry": feat["geometry"],
        })

    out_path.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"  [geo] Saved {len(features)} state polygons -> {out_path} ({out_path.stat().st_size // 1024} KB)")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build static US electricity price & grid mix JSON from EIA.")
    parser.add_argument("--source", choices=["auto", "api", "tables"], default="auto")
    parser.add_argument("--api-key", default="", help="Optional EIA API key (otherwise reads EIA_API_KEY env var)")
    parser.add_argument("--delay", type=float, default=0.15, help="Delay between EIA requests in seconds")
    parser.add_argument("--skip-geo", action="store_true", help="Skip re-downloading data/us-states.json")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    api_key = _load_env_key(args.api_key)

    if args.source == "api":
        if not api_key:
            print("ERROR: --source api requires EIA_API_KEY in environment or .env (or --api-key).", file=sys.stderr)
            return 1
        states, meta = fetch_via_eia_api(api_key, delay=args.delay)
    elif args.source == "tables":
        states, meta = fetch_via_eia_tables(delay=args.delay)
    else:
        if api_key:
            try:
                states, meta = fetch_via_eia_api(api_key, delay=args.delay)
            except Exception as exc:
                print(f"  [warn] EIA API v2 failed ({exc}); falling back to official EIA tables...")
                states, meta = fetch_via_eia_tables(delay=args.delay)
        else:
            print("  [info] EIA_API_KEY not set — fetching official EIA Electric Power Monthly tables directly...")
            states, meta = fetch_via_eia_tables(delay=args.delay)

    meta = _attach_percentiles_and_stats(states, meta)
    payload = {"meta": meta, "states": states}

    OUTPUT_ENERGY.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"  [done] Saved {meta['states_count']} states -> {OUTPUT_ENERGY}")
    print(f"  [stats] Price (cents/kWh): {meta['stats']['price_cents']}")
    print(f"  [stats] Clean Grid (%):    {meta['stats']['clean_pct']}")

    if not args.skip_geo or not OUTPUT_STATES.exists():
        fetch_and_save_us_states(OUTPUT_STATES)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
