"""Build a copy-only photo set from a CSV sequence and a labelled folder tree."""

import argparse
import csv
import hashlib
import re
import shutil
import tempfile
from pathlib import Path

IMAGES = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".heic"}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def label(raw):
    val = raw.strip()
    if (not val or len(val) > 90 or re.search(r'[<>:"/\\|?*\x00-\x1f]', val)
            or val.endswith(".") or val.startswith(("=", "+", "-", "@"))):
        raise ValueError(f"Unsafe or empty product name: {raw!r}")
    return val


def plan(root, csv_path):
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("Photo input must be a directory")
    files = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or not path.resolve().is_relative_to(root):
            raise ValueError(f"Linked file or folder: {path}")
        if path.is_file() and path.suffix.lower() in IMAGES:
            files[path.relative_to(root).as_posix()] = digest(path)

    jobs, seen, reserved, order = [], set(), set(), {}
    with csv_path.open(encoding="utf-8-sig", newline="") as src:
        reader = csv.DictReader(src)
        if not {"group", "product"} <= set(reader.fieldnames or []):
            raise ValueError("CSV needs group and product columns")
        for row in reader:
            group = (row["group"] or "").strip()
            if not re.fullmatch(r"[0-9]{1,6}", group) or int(group) < 1:
                raise ValueError(f"Invalid group on line {reader.line_num}")
            group = f"{int(group):02d}"
            product = label(row["product"] or "")
            key = group, product.casefold()
            if key in seen:
                raise ValueError(f"Repeated product within group {group}: {product}")
            seen.add(key)
            order[group] = order.get(group, 0) + 1
            name = (row.get("source") or "").strip().replace("\\", "/")
            if name:
                if name not in files or files[name] in reserved:
                    raise ValueError(f"Missing or duplicate explicit photo: {name}")
                reserved.add(files[name])
            jobs.append((group, order[group], product, name))
    if not jobs:
        raise ValueError("Empty plan")

    consumed = set(reserved)
    result = []
    for group, pos, product, name in jobs:
        if not name:
            name = next((n for n, sha in files.items()
                         if n.startswith(product + "/") and sha not in consumed), "")
        if not name:
            result.append(("missing", group, product, "", "", ""))
            continue
        consumed.add(files[name])
        dest = f"groups/{group}/{pos:02d}_{product}{Path(name).suffix.lower()}"
        result.append(("selected", group, product, name, dest, files[name]))
    chosen = {row[3] for row in result}
    for name, sha in files.items():
        if name not in chosen:
            status = "duplicate" if sha in consumed else "unused"
            consumed.add(sha)
            result.append((status, "", "", name, "unused/" + name, sha))
    return result


def publish(root, rows, target):
    target = target.resolve()
    if target.exists() or target.is_relative_to(root.resolve()):
        raise ValueError("Choose a new output folder outside the source tree")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "set"
        stage.mkdir()
        with (stage / "report.csv").open("w", newline="", encoding="utf-8-sig") as out:
            writer = csv.writer(out)
            writer.writerow(("status", "group", "product", "source", "destination", "sha256"))
            for row in rows:
                _, _, _, name, dest, sha = row
                if name:
                    new = stage / dest
                    new.parent.mkdir(parents=True, exist_ok=True)
                    src = root / name
                    if not src.resolve().is_relative_to(root.resolve()) or new.exists():
                        raise ValueError(f"Path collision or invalid input: {name}")
                    shutil.copyfile(src, new)
                    if digest(new) != sha:
                        raise ValueError(f"File changed during copy: {name}")
                writer.writerow("'" + s if s.lstrip().startswith(("=", "+", "-", "@")) else s
                                for s in row)
        stage.rename(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photos", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--output", type=Path, help="Omit to preview the plan only")
    args = parser.parse_args()
    rows = plan(args.photos, args.plan)
    for state, group, product, name, *_ in rows:
        print(state, group, product, name)
    if args.output:
        publish(args.photos, rows, args.output)
    return int(any(row[0] == "missing" for row in rows))


if __name__ == "__main__":
    raise SystemExit(main())
