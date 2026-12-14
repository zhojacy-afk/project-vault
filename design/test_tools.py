"""Run with python -B design/test_tools.py from the repository root."""
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE / sub) for sub in ("photo-grouper", "lettering-references")]
import group_photos as group
import references as ref


class ToolTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.src = self.root / "photos"
        (self.src / "A").mkdir(parents=True)
        for name, value in [("1", b"one"), ("2", b"two"), ("3", b"one")]:
            (self.src / "A" / (name + ".jpg")).write_bytes(value)
        self.csv = self.root / "photo.csv"
        self.csv.write_text("group,product,source\n1,A,\n2,A,A/1.jpg\n2,B,\n", encoding="utf8")
        self.db = ref.connect(self.root / "test.sqlite")
        self.addCleanup(self.db.close)

    def test_priority_and_missing(self):
        rows = group.plan(self.src, self.csv)
        self.assertEqual([r[0] for r in rows], ["selected", "selected", "missing", "duplicate"])
        self.assertEqual(rows[0][3], "A/2.jpg")
        out = self.root / "out"
        group.publish(self.src, rows, out)
        self.assertEqual((out / "groups/01/01_A.jpg").read_bytes(), b"two")
        self.assertTrue((out / "unused/A/3.jpg").is_file())
        self.assertEqual(len(list(self.src.rglob("*.jpg"))), 3)
        with self.assertRaises(ValueError):
            group.publish(self.src, rows, out)

    def test_invalid_plans(self):
        for data in ["01,A,\n1,A,", "01,../x,", "2,A,../1.jpg", "0,A,", "1,A,A/1.jpg\n2,A,A/3.jpg"]:
            self.csv.write_text("group,product,source\n" + data, encoding="utf8")
            with self.assertRaises(ValueError):
                group.plan(self.src, self.csv)

    def test_change_before_copy(self):
        rows = group.plan(self.src, self.csv)
        (self.src / "A/2.jpg").write_bytes(b"changed")
        out = self.root / "out"
        with self.assertRaises(ValueError):
            group.publish(self.src, rows, out)
        self.assertFalse(out.exists())

    def test_reserve_confirm_and_replace(self):
        lib = ref.scan(self.src)
        self.assertEqual(len(lib), 2)
        first = ref.reserve(self.db, lib, "G1")
        self.assertEqual(first, ref.view(self.db, "G1"))
        with self.assertRaises(ValueError):
            ref.reserve(self.db, lib, "G1")
        with self.assertRaises(ValueError):
            ref.confirm(self.db, {}, "G1", 1)
        self.assertEqual(ref.confirm(self.db, lib, "G1", 1)[0][-1], "verified")
        second = ref.reserve(self.db, lib, "G1", replace=1)
        self.assertNotEqual(first[0][2], second[0][2])
        with self.assertRaises(ValueError):
            ref.reserve(self.db, lib, "G1", replace=1)
        self.assertEqual(second, ref.view(self.db, "G1"))

    def test_rounds_and_shortage(self):
        lib = {str(i): str(i) for i in range(3)}
        with self.assertRaises(ValueError):
            ref.reserve(self.db, lib, "G1", 4)
        self.assertFalse(ref.view(self.db, "G1"))
        ids = []
        for key in ["G1", "G2", "G3", "G4"]:
            row = ref.reserve(self.db, lib, key)[0]
            ids.append(row[2])
            ref.confirm(self.db, lib, key, 1)
        self.assertEqual(len(set(ids[:3])), 3)
        self.assertEqual(ids[0], ids[-1])
        self.assertEqual(row[3], 2)


if __name__ == "__main__":
    unittest.main()
