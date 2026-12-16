#!/usr/bin/env python3
"""Compare explicit local and cloud-equivalent costs without connecting to a service."""
import argparse
from decimal import Decimal, ROUND_HALF_UP
import json

D = Decimal


def cost(incoming, eligible_rate, cache_hit_rate, deep_rate, light_seconds,
         deep_seconds, active_watts, electricity, light_cloud, deep_cloud,
         allocated_hardware=None, correction_minutes_per_1000=None, labor_per_hour=None):
    rates = [eligible_rate, cache_hit_rate, deep_rate]
    optional = [deep_seconds, active_watts, electricity, light_cloud, deep_cloud,
                allocated_hardware, correction_minutes_per_1000, labor_per_hour]
    if incoming < 0 or any(not val.is_finite() or not 0 <= val <= 1 for val in rates):
        raise ValueError("Counts must be nonnegative and rates in [0, 1].")
    if any(not val.is_finite() or val < 0 for val in [light_seconds, *[i for i in optional if i is not None]]):
        raise ValueError("Seconds, prices and rates must be finite and nonnegative.")
    eligible = incoming * eligible_rate
    uncached = eligible * (1 - cache_hit_rate)
    deep = uncached * deep_rate
    light_hours = uncached * light_seconds / 3600
    active_hours = None if deep and deep_seconds is None else light_hours + deep * (deep_seconds or D(0)) / 3600
    energy = (
        active_hours * active_watts / 1000
        if active_watts is not None and active_hours is not None else None
    )
    local_energy = None if energy is None or electricity is None else energy * electricity
    cloud = (
        None if light_cloud is None or (deep and deep_cloud is None)
        else uncached * light_cloud + deep * (deep_cloud or D(0))
    )
    correction_hours = (
        None if correction_minutes_per_1000 is None
        else uncached * correction_minutes_per_1000 / 60_000
    )
    local_labor = (
        None if correction_hours is None or labor_per_hour is None
        else correction_hours * labor_per_hour
    )
    return {
        "incoming_pages": incoming, "expected_ocr_pages": eligible,
        "expected_uncached_light_pages": uncached, "expected_deep_pages": deep,
        "active_compute_hours": active_hours, "active_energy_kwh_only": energy,
        "local_energy_cost_cny": local_energy, "local_hardware_allocated_cny": allocated_hardware,
        "local_known_energy_plus_hardware_cny": (
            None if local_energy is None or allocated_hardware is None else local_energy + allocated_hardware
        ),
        "local_correction_hours_if_assumed": correction_hours, "local_labor_cost_if_assumed_cny": local_labor,
        "cloud_equivalent_compute_cny": cloud, "network_requests": 0, "actual_cloud_charge_cny": 0,
        "excludes": ["idle host power", "cloud correction labor", "storage and maintenance"],
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--incoming", required=True, type=int)
    for option in ("eligible-rate", "cache-hit-rate", "deep-rate", "light-seconds"):
        ap.add_argument("--" + option, required=True, type=D)
    for option in ("deep-seconds", "active-watts", "electricity", "light-cloud", "deep-cloud",
                   "allocated-hardware", "correction-minutes-per-1000", "labor-per-hour"):
        ap.add_argument("--" + option, type=D)
    try:
        result = cost(**vars(ap.parse_args()))
    except ValueError as e:
        ap.error(str(e))
    print(json.dumps({k: str(v.quantize(D("0.0001"), rounding=ROUND_HALF_UP)) if isinstance(v, D) else v
                      for k, v in result.items()}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
