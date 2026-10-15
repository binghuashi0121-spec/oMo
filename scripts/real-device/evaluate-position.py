#!/usr/bin/env python3
"""Compare time-aligned WGS84 measurements. Simulated input is never real acceptance."""
import argparse
import csv
import json
import math
from pathlib import Path


def distance(lat, lng, ref_lat, ref_lng):
    a, b = math.radians(lat), math.radians(ref_lat)
    value = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(math.radians(ref_lng - lng) / 2) ** 2
    return 6371000 * 2 * math.atan2(math.sqrt(value), math.sqrt(max(0, 1 - value)))


def evaluate(rows, alignment_ms, max_latency_ms):
    samples, invalid = [], []
    for index, row in enumerate(rows, 2):
        try:
            if row['coordinate_system'] != 'wgs84':
                raise ValueError('must compare WGS84 to WGS84')
            times = [float(row[name]) for name in ['sample_ms', 'reference_ms', 'received_ms', 'rendered_ms']]
            coords = [float(row[name]) for name in ['latitude', 'longitude', 'reference_latitude', 'reference_longitude']]
            if not all(math.isfinite(x) for x in times + coords):
                raise ValueError('non-finite value')
            if any(abs(coords[i]) > limit for i, limit in enumerate([90, 180, 90, 180])):
                raise ValueError('coordinate out of range')
            sample, reference, received, rendered = times
            if sample <= 0 or abs(sample - reference) > alignment_ms or not sample <= received <= rendered:
                raise ValueError('unaligned reference or invalid timestamps')
            samples.append({'row': index, 'error_m': distance(*coords), 'receive_latency_ms': received - sample, 'render_latency_ms': rendered - sample})
        except (ValueError, KeyError) as error:
            invalid.append({'row': index, 'reason': str(error)})
    peak_error = max((s['error_m'] for s in samples), default=None)
    peak_latency = max((s['render_latency_ms'] for s in samples), default=None)
    return {
        'valid_samples': len(samples), 'invalid_samples': invalid,
        'maximum_error_m': peak_error, 'maximum_render_latency_ms': peak_latency,
        'strict_error_limit_m': 0.5, 'alignment_tolerance_ms': alignment_ms,
        'allowed_render_latency_ms': max_latency_ms,
        'numeric_checks_pass': bool(samples) and not invalid and peak_error < 0.5 and peak_latency <= max_latency_ms,
        'acceptance': 'Numeric checks only. Real-device acceptance also requires verified reference accuracy, clock sync, agreed scenario and real measurements.',
        'samples': samples
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('csv_path', type=Path)
    parser.add_argument('--alignment-ms', type=float, required=True)
    parser.add_argument('--max-latency-ms', type=float, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if not math.isfinite(args.alignment_ms) or not math.isfinite(args.max_latency_ms) or min(args.alignment_ms, args.max_latency_ms) < 0:
        parser.error('limits must be finite and nonnegative')
    with args.csv_path.open(newline='', encoding='utf-8') as source:
        report = evaluate(csv.DictReader(source), args.alignment_ms, args.max_latency_ms)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: v for k, v in report.items() if k not in ['samples', 'invalid_samples']}, ensure_ascii=False))
