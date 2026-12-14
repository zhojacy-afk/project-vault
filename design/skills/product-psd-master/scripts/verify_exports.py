"""Read-only image checks; writes only the explicitly requested JSON report."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw


def finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError('Expected a finite number')
    return value


def rectangle(value):
    if not isinstance(value, list) or len(value) != 4:
        raise ValueError('Rectangle must have four coordinates')
    l, t, r, b = map(finite_number, value)
    if l >= r or t >= b:
        raise ValueError('Rectangle must have positive width and height')
    return l, t, r, b


def verify_item(item, base):
    def resolve(value):
        p = Path(value)
        return p if p.is_absolute() else base / p

    path = resolve(item['path'])
    width, height = item['width'], item['height']
    if any(isinstance(x, bool) or not isinstance(x, int) or x <= 0 for x in (width, height)):
        raise ValueError('Expected positive integer width and height')
    size = path.stat().st_size
    if 'max_bytes' in item:
        limit = finite_number(item['max_bytes'])
        if limit <= 0 or size > limit:
            raise ValueError(f'File size {size} exceeds limit {limit}')
    with Image.open(path) as opened:
        opened.load()
        if opened.size != (width, height):
            raise ValueError(f'Expected {width}x{height}, got {opened.size}')
        after = opened.convert('RGBA')
        profile = opened.info.get('icc_profile')
        result = dict(path=str(path.resolve()), width=width, height=height, bytes=size, format=opened.format)
    if 'before' in item:
        if 'allowed_change_rects' not in item:
            raise ValueError('before requires explicit allowed_change_rects')
        with Image.open(resolve(item['before'])) as opened:
            opened.load()
            if opened.size != after.size:
                raise ValueError('Before and after dimensions differ')
            if item.get('check_profile', True) and profile != opened.info.get('icc_profile'):
                raise ValueError('Color profile changed')
            before = opened.convert('RGBA')
        tolerance = finite_number(item.get('pixel_tolerance', 0))
        if not 0 <= tolerance <= 255:
            raise ValueError('pixel_tolerance must be between 0 and 255')
        channels = ImageChops.difference(before, after).split()
        difference = ImageChops.lighter(ImageChops.lighter(channels[0], channels[1]),
                                       ImageChops.lighter(channels[2], channels[3]))
        changed = difference.point(lambda v: 255 if v > tolerance else 0)
        result['changed_bounds'] = changed.getbbox()
        outside = changed.copy()
        draw = ImageDraw.Draw(outside)
        for raw in item['allowed_change_rects']:
            l, t, r, b = rectangle(raw)
            if any(int(x) != x for x in (l, t, r, b)) or not (0 <= l < r <= width and 0 <= t < b <= height):
                raise ValueError('Change rectangles must use integer pixel bounds within the image')
            draw.rectangle((int(l), int(t), int(r)-1, int(b)-1), fill=0)
        if outside.getbbox():
            raise ValueError(f'Unexpected changed pixels outside allowed regions: {outside.getbbox()}')
        result['outside_allowed_regions_unchanged'] = True
    alignments = []
    for check in item.get('alignments', []):
        l, t, r, b = rectangle(check['bounds'])
        fl, ft, fr, fb = rectangle(check['frame'])
        axis = check.get('axis', 'x')
        if axis not in ('x', 'y'):
            raise ValueError('Alignment axis must be x or y')
        offset = (l+r-fl-fr)/2 if axis == 'x' else (t+b-ft-fb)/2
        tolerance = finite_number(check.get('tolerance', 0.5))
        if tolerance < 0 or abs(offset) > tolerance:
            raise ValueError(f"Alignment failed: {check.get('name', axis)} offset={offset}")
        alignments.append(dict(name=check.get('name', axis), axis=axis, offset=offset))
    result['alignments'] = alignments
    result['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding='utf-8-sig'))
    items = manifest.get('images')
    if not isinstance(items, list) or not items:
        parser.error('Manifest must contain a nonempty images list')
    protected = {args.manifest.resolve()}
    for item in items:
        for key in ('path', 'before'):
            if key in item:
                p = Path(item[key])
                protected.add((p if p.is_absolute() else args.manifest.parent/p).resolve())
    if args.report.resolve() in protected:
        parser.error('Report path must not overwrite an input file')
    rows = []
    for item in items:
        try:
            rows.append(dict(ok=True, **verify_item(item, args.manifest.parent)))
        except Exception as exc:
            rows.append(dict(ok=False, path=item.get('path'), error=str(exc)))
    report = dict(ok=all(row['ok'] for row in rows), count=len(rows),
                  passed=sum(row['ok'] for row in rows), images=rows)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: report[k] for k in ('ok', 'count', 'passed')}))
    return 0 if report['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
