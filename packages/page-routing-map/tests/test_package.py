from base64 import b64encode
import json
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from unittest import TestCase, skipUnless
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]


@skipUnless(shutil.which("npm"), "npm is required to test the distribution package")
class DistributionPackageTest(TestCase):
    def test_pack_excludes_local_state_and_private_files(self):
        marker = b"synthetic-private-distribution-check-260"
        with TemporaryDirectory() as work:
            workspace = Path(work)
            source = workspace / "source"
            shutil.copytree(ROOT, source, ignore=shutil.ignore_patterns(".git", "*.tgz", "__pycache__"))
            for name in (
                "map.html",
                "page/map.html",
                "page/config.json",
                "routing-snapshot.json",
                "private/routing-snapshot.json",
                "private/.routing-snapshot.tmp",
                "generator/.env",
                ".env",
            ):
                path = source / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(marker)

            subprocess.run(
                ["npm", "pack", "--pack-destination", str(workspace)],
                cwd=source, check=True, capture_output=True, text=True, timeout=30,
            )
            (archive_path,) = workspace.glob("*.tgz")
            manifest = json.loads((source / "package.json").read_text())
            expected = {"package.json", "README.md", "LICENSE", *manifest["files"]}
            with tarfile.open(archive_path, "r:gz") as archive:
                names = {name.removeprefix("package/") for name in archive.getnames()}
                with archive.extractfile("package/README.md") as file:
                    readme = file.read().decode("utf-8")
                for target in re.findall(r"\[[^\]\n]+\]\(([^)\s]+)\)", readme):
                    link = urlsplit(target)
                    if link.path and not (link.scheme or link.netloc or link.path.startswith("/")):
                        self.assertIn(posixpath.normpath(unquote(link.path)), names, f"README link {target}")

                self.assertEqual(names, expected)
                icon = manifest["magpie"]["page"]["icon"]
                self.assertIn(icon, names)
                with archive.extractfile(f"package/{icon}") as file:
                    encoded_icon = b64encode(file.read()).decode("ascii")
                self.assertEqual(manifest["magpie"]["icon"], f"data:image/svg+xml;base64,{encoded_icon}")
                for member in archive.getmembers():
                    with archive.extractfile(member) as file:
                        self.assertNotIn(marker, file.read(), member.name)
