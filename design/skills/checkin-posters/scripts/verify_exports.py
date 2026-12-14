"""Read-only verification for the explicitly listed check-in image exports."""
import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image, ImageOps


def resolve(base, value):
    path = Path(value)
    return path if path.is_absolute() else base / path


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def check_image(item, base, size):
    path = resolve(base, item['path'])
    result = {'path': str(path), 'ok': False, 'errors': []}
    try:
        result['bytes'] = path.stat().st_size
        with Image.open(path) as image:
            result['size'] = list(image.size)
            result['format'] = image.format
            if image.size != size:
                result['errors'].append(f'Expected {size}, found {image.size}')
            if image.getexif().get(274, 1) != 1:
                result['errors'].append('Output still relies on EXIF orientation')
            image.load()
            if item.get('unchanged_source'):
                with Image.open(resolve(base, item['unchanged_source'])) as source:
                    before = ImageOps.exif_transpose(source).convert('RGBA')
                    after = ImageOps.exif_transpose(image).convert('RGBA')
                    if before.size != after.size or before.tobytes() != after.tobytes():
                        result['errors'].append('Decoded pixels differ from unchanged_source')
        if 'max_bytes' in item and result['bytes'] > int(item['max_bytes']):
            result['errors'].append(f"File exceeds {item['max_bytes']} bytes")
        result['sha256'] = sha256(path)
        if item.get('copied_from'):
            if result['sha256'] != sha256(resolve(base, item['copied_from'])):
                result['errors'].append('File differs from copied_from')
        result['ok'] = not result['errors']
    except Exception as exc:
        result['errors'].append(f'{type(exc).__name__}: {exc}')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--width', type=int, default=900)
    parser.add_argument('--height', type=int, default=1300)
    args = parser.parse_args()
    if args.width <= 0 or args.height <= 0:
        parser.error('Width and height must be positive')
    data = json.loads(args.manifest.read_text(encoding='utf-8-sig'))
    items = data.get('images', [])
    if not items or not all(isinstance(x, dict) and isinstance(x.get('path'), str) for x in items):
        parser.error('Manifest requires a nonempty images list with path strings')
    paths = [str(resolve(args.manifest.parent, x['path']).resolve()).casefold() for x in items]
    if len(set(paths)) != len(paths):
        parser.error('Manifest contains duplicate output paths')
    if args.report:
        inputs = [args.manifest]
        for item in items:
            for field in ('path', 'copied_from', 'unchanged_source'):
                if item.get(field):
                    inputs.append(resolve(args.manifest.parent, item[field]))
        if args.report.resolve() in {p.resolve() for p in inputs}:
            parser.error('The report must not overwrite any input')
    results = [check_image(x, args.manifest.parent, (args.width, args.height)) for x in items]
    report = {'count': len(results), 'ok': all(x['ok'] for x in results), 'images': results}
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
