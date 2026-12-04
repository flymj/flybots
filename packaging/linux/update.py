"""Check the Flyclaw family share and install a verified Flybots Linux package."""
import argparse
import gzip
import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


FAMILY_ROOT = "/ppusw/share/flymj_share/flyclaw-family"
MAX_ARCHIVE = 2 * 1024**3
MAX_EXPANDED = 8 * 1024**3
MAX_MEMBERS = 16384
CHUNK = 1024**2


def version_number(text):
    if not isinstance(text, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", text):
        raise ValueError("Expected a stable release version such as 0.1.4.")
    return tuple(int(part) for part in text.split("."))


def regular_file(path):
    fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = os.fdopen(fd, "rb")
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        stream.close()
        raise ValueError("Expected a regular file at {}.".format(path))
    return stream


def read_version(directory):
    with regular_file(directory / "FLYBOTS_VERSION") as source:
        raw = source.read(65)
    if len(raw) > 64:
        raise ValueError("Invalid FLYBOTS_VERSION marker in {}.".format(directory))
    version = raw.decode("ascii").strip()
    version_number(version)
    return version


def effective_version(running):
    current = read_version(running)
    link = Path.home() / ".local/bin/flybots"
    if not os.path.lexists(str(link)):
        return current  # Running directly from an unpacked package.
    target = link.resolve()
    fallback = Path.home() / ".local/share"
    data = Path(os.environ.get("XDG_DATA_HOME") or fallback)
    if not data.is_absolute():
        data = fallback
    if not link.is_symlink() or target.name != "flybots" or target.parent.parent != (data / "flybots").resolve():
        raise ValueError("The user launcher at {} does not belong to this Flybots installation.".format(link))
    installed = read_version(target.parent)
    if target.parent.name != installed or not target.is_file():
        raise ValueError("The installed launcher does not match its version directory. Repair the installation with install.sh.")
    return max((current, installed), key=version_number)


def read_release(channel):
    with regular_file(channel / "manifest.json") as source:
        data = source.read(65537)
    if len(data) > 65536:
        raise ValueError("The Flybots release manifest is too large.")
    manifest = json.loads(data.decode("utf-8"))
    if not isinstance(manifest, dict) or manifest.get("schema_version") != "flyclaw.ota.v1" or manifest.get("product") != "flybots" or manifest.get("channel") != "stable":
        raise ValueError("The share does not contain a stable Flybots family release manifest.")
    version = manifest.get("version")
    version_number(version)
    filename = "Flybots-{}-linux-x64.tar.gz".format(version)
    artifacts = manifest.get("artifacts")
    entry = artifacts.get("linux-x64") if isinstance(artifacts, dict) else None
    if not isinstance(entry, dict) or entry.get("url") != filename:
        raise ValueError("The manifest must name the local Linux x64 package {}.".format(filename))
    size = entry.get("size")
    digest = entry.get("sha256")
    if type(size) is not int or not 0 < size <= MAX_ARCHIVE or not isinstance(digest, str) or not re.fullmatch("[0-9a-fA-F]{64}", digest):
        raise ValueError("The Flybots package size or SHA-256 in the manifest is invalid.")
    return version, filename, size, digest.lower()


def verified_copy(source_path, snapshot, size, expected):
    digest = hashlib.sha256()
    count = 0
    with regular_file(source_path) as source, snapshot.open("xb") as local:
        if os.fstat(source.fileno()).st_size != size:
            raise ValueError("The Flybots archive size does not match the manifest. Check the release on the share.")
        while True:
            chunk = source.read(CHUNK)
            if not chunk:
                break
            count += len(chunk)
            if count > size:
                raise ValueError("The Flybots archive changed while it was being copied. Check again.")
            digest.update(chunk)
            local.write(chunk)
    if count != size or digest.hexdigest() != expected:
        raise ValueError("The Flybots archive failed SHA-256 or size verification. Check the release on the share.")


class PackageStream(gzip.GzipFile):
    # tarfile reads extended (e.g. PAX) headers before yielding a member. Count those reads too,
    # so a small compressed header cannot use unbounded memory before the member size check.
    metadata = True
    metadata_left = 16 * 1024**2

    def read(self, size=-1):
        if size < 0:
            raise ValueError("The archive requested an unbounded read.")
        if self.metadata:
            self.metadata_left -= size
            if self.metadata_left < 0:
                raise ValueError("The archive exceeds the metadata size limit.")
        return super().read(size)

    def seek(self, offset, whence=os.SEEK_SET):
        # Each file is copied in full as it is visited. Only forward seeks over block padding
        # are required. Avoid arbitrary re-inflation or skipping an unchecked member body.
        if whence == os.SEEK_CUR and offset == 0:  # GzipFile.tell() on some Python versions.
            return super().seek(offset, whence)
        if whence != os.SEEK_SET or not 0 <= offset - self.tell() <= tarfile.BLOCKSIZE:
            raise ValueError("The archive has an unsupported member layout.")
        return super().seek(offset, whence)


def unpack(snapshot, parent, version):
    top = "Flybots-{}-linux-x64".format(version)
    root = parent / top
    seen = set()
    total = 0
    # Only directories and ordinary files occur in the Linux Electron distribution.
    # Construct each path under a private directory and create each file exclusively.
    with PackageStream(str(snapshot), "rb") as stream, tarfile.open(fileobj=stream, mode="r:") as archive:
        for item in archive:
            parts = item.name.split("/")
            if (parts[0] != top or any(part in ("", ".", "..") for part in parts)
                    or len(item.name) > 4096 or "\\" in item.name
                    or any(ord(ch) < 32 or ord(ch) == 127 for ch in item.name)):
                raise ValueError("The archive contains a path outside its package layout.")
            if item.name in seen or len(seen) >= MAX_MEMBERS:
                raise ValueError("The archive contains duplicate or too many entries.")
            seen.add(item.name)
            total += item.size
            if item.size < 0 or total > MAX_EXPANDED:
                raise ValueError("The Flybots package exceeds the expanded size limit.")
            dest = parent.joinpath(*parts)
            if item.isdir() and item.size == 0:
                dest.mkdir(parents=True, exist_ok=True)
            elif item.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not item.issparse():
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(item) as source, dest.open("xb") as output:
                    stream.metadata = False
                    shutil.copyfileobj(source, output, CHUNK)
                    stream.metadata = True
                os.chmod(str(dest), 0o755 if item.mode & 0o111 else 0o644)
            else:
                raise ValueError("The archive contains an unsupported link or special file.")
    if read_version(root) != version:
        raise ValueError("The archive version does not match the release manifest.")
    for name in ("flybots", "flybots-bin", "install.sh", "uninstall.sh"):
        if not (root / name).is_file() or not os.access(str(root / name), os.X_OK):
            raise ValueError("The package has no executable {}.".format(name))
    for name in ("update.py", "install.py", "flybots.desktop", "flybots.png", "resources/app.asar"):
        if not (root / name).is_file() or (root / name).stat().st_size == 0:
            raise ValueError("The package is missing {}.".format(name))
    return root


def update(args):
    if platform.system() != "Linux" or platform.machine().lower() not in ("x86_64", "amd64"):
        raise ValueError("The Flybots shared-directory updater supports Linux x64 packages.")
    running = Path(__file__).resolve().parent
    channel = Path(args.family_root).expanduser() / "flybots"
    current = effective_version(running)
    release = read_release(channel)
    version, filename, size, digest = release
    if args.expect_version is not None and version != args.expect_version:
        raise ValueError("The release on the share changed. Check for updates again.")
    if version_number(version) <= version_number(current):
        return "current", current
    if args.check:
        return "available", version
    with tempfile.TemporaryDirectory(prefix="flybots-update-") as temp:
        work = Path(temp)
        snapshot = work / "archive"
        verified_copy(channel / filename, snapshot, size, digest)
        package = unpack(snapshot, work, version)
        if read_release(channel) != release:
            raise ValueError("The release on the share changed. Check for updates again.")
        # Only the currently running build's trusted installer handles activation.
        result = subprocess.run(["/bin/sh", str(running / "install.sh"), "--from-update", str(package)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if result.returncode:
            # Another updater may have completed while this process copied the release.
            active = effective_version(running)
            if version_number(active) >= version_number(version):
                return "current", active
            raise ValueError(result.stderr.decode("utf-8", "replace").strip() or "The local installer failed. Check your install directory and retry.")
    return "installed", version


def main():
    parser = argparse.ArgumentParser(prog="flybots update", description=__doc__)
    parser.add_argument("--check", action="store_true", help="show availability without installing")
    parser.add_argument("--family-root", default=os.environ.get("FLYCLAW_FAMILY_ROOT") or FAMILY_ROOT, help="directory containing the flybots release channel")
    parser.add_argument("--json", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--expect-version", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        status, version = update(args)
    except (OSError, ValueError, tarfile.TarError, EOFError, RuntimeError) as error:
        print("flybots update: {}".format(error), file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps({"status": status, "version": version}))
    else:
        messages = {
            "current": "Flybots {} is up to date.",
            "available": "Flybots {} is available. Run flybots update to install it.",
            "installed": "Flybots {} is installed. Quit Flybots and open it again from the application menu or ~/.local/bin/flybots.",
        }
        print(messages[status].format(version))
    return 0


if __name__ == "__main__":
    sys.exit(main())
