"""Offline reference rotation. Reserve first, confirm only after visual review."""

import argparse
import hashlib
import random
import sqlite3
from pathlib import Path

EXTS = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"}


def scan(folder):
    folder = folder.resolve(strict=True)
    if not folder.is_dir():
        raise ValueError("A gallery directory is required")
    library = {}
    for image in sorted(folder.rglob("*")):
        if (image.is_symlink() or not image.is_file() or image.suffix.lower() not in EXTS
                or not image.resolve().is_relative_to(folder)):
            continue
        with image.open("rb") as stream:
            sha = hashlib.file_digest(stream, "sha256").hexdigest()
        library.setdefault(sha, image.relative_to(folder).as_posix())
    return library


def connect(path):
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS jobs(
            id INTEGER PRIMARY KEY, label TEXT UNIQUE NOT NULL
        );
        CREATE TABLE IF NOT EXISTS picks(
            id INTEGER PRIMARY KEY, job INTEGER NOT NULL, slot INTEGER NOT NULL,
            sha TEXT NOT NULL, path TEXT NOT NULL, cycle INTEGER NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('pending','verified','replaced')),
            made_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(job,sha)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS active_slot
            ON picks(job,slot) WHERE state!='replaced';
    """)
    return db


def view(db, label):
    return db.execute("""
        SELECT slot,path,sha,cycle,state FROM picks
        WHERE job=(SELECT id FROM jobs WHERE label=?) AND state!='replaced'
        ORDER BY slot
    """, (label,)).fetchall()


def reserve(db, library, label, count=1, replace=None):
    if not label.strip() or count < 1 or not library:
        raise ValueError("Supply a group name, a positive count and a non-empty library")
    with db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute("SELECT id FROM jobs WHERE label=?", (label,)).fetchone()
        if replace is None:
            if previous:
                raise ValueError("Group already exists. Use show to resume it.")
            job = db.execute("INSERT INTO jobs(label) VALUES(?)", (label,)).lastrowid
            slots = range(1, count + 1)
        else:
            if not previous:
                raise ValueError("Unknown group")
            job = previous[0]
            changed = db.execute("""UPDATE picks SET state='replaced'
                WHERE job=? AND slot=? AND state!='replaced'""", (job, replace))
            if changed.rowcount != 1:
                raise ValueError("Unknown slot")
            slots = [replace]

        # For revision of old groups, protect both nearby groups and recent work.
        blocked = {sha for (sha,) in db.execute("""
            SELECT sha FROM picks WHERE ABS(job-?)<=2 OR state='pending'
                OR job IN (SELECT id FROM jobs ORDER BY id DESC LIMIT 2)
        """, (job,))}
        available = set(library) - blocked
        if len(available) < len(slots):
            raise ValueError(f"Need {len(slots) - len(available)} more distinct eligible images")
        cycle = db.execute("SELECT COALESCE(MAX(cycle),1) FROM picks").fetchone()[0]
        used = {sha for (sha,) in db.execute("SELECT sha FROM picks WHERE cycle=?", (cycle,))}
        for slot in slots:
            choices = sorted(available - used)
            if not choices:
                cycle += 1
                used.clear()
                choices = sorted(available)
            sha = random.SystemRandom().choice(choices)
            available.remove(sha)
            used.add(sha)
            db.execute("""INSERT INTO picks(job,slot,sha,path,cycle,state)
                VALUES(?,?,?,?,?,'pending')""", (job, slot, sha, library[sha], cycle))
        return view(db, label)


def confirm(db, library, label, slot):
    with db:
        db.execute("BEGIN IMMEDIATE")
        rows = [r for r in view(db, label) if r[0] == slot and r[4] == "pending"]
        if len(rows) != 1:
            raise ValueError("No pending reference at that slot")
        _, _, sha, _, _ = rows[0]
        if sha not in library:
            raise ValueError("Reference was modified or removed. Recheck the library.")
        db.execute("""UPDATE picks SET state='verified',path=?
            WHERE job=(SELECT id FROM jobs WHERE label=?) AND slot=? AND state='pending'""",
                   (library[sha], label, slot))
        return view(db, label)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gallery", type=Path)
    parser.add_argument("database", type=Path)
    parser.add_argument("action", choices=["scan", "reserve", "show", "confirm", "replace"])
    parser.add_argument("group", nargs="?")
    parser.add_argument("number", type=int, nargs="?", help="Group size or one-based slot")
    args = parser.parse_args()
    library = scan(args.gallery)
    if args.action == "scan":
        print(f"{len(library)} distinct images")
        return
    if not args.group or (args.action != "show" and not args.number):
        parser.error("Specify group name, then count or slot number")
    db = connect(args.database)
    try:
        if args.action == "reserve":
            rows = reserve(db, library, args.group, args.number)
        elif args.action == "replace":
            rows = reserve(db, library, args.group, replace=args.number)
        elif args.action == "confirm":
            rows = confirm(db, library, args.group, args.number)
        else:
            rows = view(db, args.group)
            if not rows:
                parser.error("Group not found")
        for slot, path, sha, cycle, state in rows:
            print(slot, state, f"cycle={cycle}", sha[:12], library.get(sha, f"MISSING: {path}"))
    finally:
        db.close()


if __name__ == "__main__":
    main()
