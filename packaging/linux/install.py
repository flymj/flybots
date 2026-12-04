"""Per-user installer for the native Linux package. Uses only the Python standard library."""
import errno
import fcntl
import filecmp
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import sys
import tempfile
from contextlib import contextmanager, ExitStack

SEMVER = r"(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})"


def version(directory):
    marker = directory / "FLYBOTS_VERSION"
    if marker.is_symlink() or not marker.is_file():
        raise ValueError("Missing FLYBOTS_VERSION. Extract the complete Flybots package and retry.")
    with marker.open("rb") as f:
        value = f.read(128)
    if len(value) == 128 or not re.fullmatch((SEMVER + r"\n?").encode(), value):
        raise ValueError("Invalid FLYBOTS_VERSION. Use a release with a numeric major.minor.patch version.")
    return value.decode("ascii").rstrip("\n")


def check_package(src, expected):
    if src.is_symlink() or not src.is_dir() or version(src) != expected:
        raise ValueError("The package directory or version changed. Extract the release again.")
    for name in ("flybots", "flybots-bin", "install.sh", "install.py", "uninstall.sh",
                 "update.py", "flybots.desktop", "flybots.png", "resources/app.asar"):
        p = src / name
        if p.is_symlink() or not p.is_file() or (name in ("flybots", "flybots-bin") and not os.access(p, os.X_OK)):
            raise ValueError("Missing or invalid %s. Extract the complete Flybots package and retry." % name)


def identical(a, b):
    """Never overlay a version. Reuse it only if all names, file bytes and executable bits match."""
    a_mode, b_mode = a.lstat().st_mode, b.lstat().st_mode
    if stat.S_IFMT(a_mode) != stat.S_IFMT(b_mode) or (a_mode ^ b_mode) & 0o111:
        return False
    if stat.S_ISDIR(a_mode):
        names = set(os.listdir(a))
        return names == set(os.listdir(b)) and all(identical(a / n, b / n) for n in names)
    if stat.S_ISLNK(a_mode):
        return os.readlink(a) == os.readlink(b)
    return stat.S_ISREG(a_mode) and filecmp.cmp(a, b, shallow=False)


@contextmanager
def install_lock(data):
    # Use a regular, write-open file so flock works on Linux NFS mounts. A killed process
    # releases its advisory lock automatically. Check the inode in case a peer just unlinked it.
    lock = data / ".flybots-install.lock"
    with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "rb+") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            raise ValueError("Invalid installer lock at %s. Check the install directory." % lock)
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Another Flybots installation is in progress. Retry once it has finished.")
        if not lock.exists() or not os.path.samestat(os.fstat(f.fileno()), lock.lstat()):
            raise ValueError("Another Flybots installation just finished. Retry the command.")
        try:
            yield
        finally:
            lock.unlink()


def active_version(link, root):
    if os.path.lexists(link):
        match = re.fullmatch(re.escape(str(root)) + "/(" + SEMVER + ")/flybots", os.readlink(link)) if link.is_symlink() else None
        if not match:
            raise ValueError("%s is not a Flybots launcher link; not replacing it. Choose another install location or move it aside." % link)
        return match[1]
    return None


def desktop_argument(path):
    # Match the two layers of escaping used by src/main/autostart.ts for an extracted launcher.
    escaped = re.sub(r'(["`$\\])', r'\\\1', str(path)).replace("%", "%%").replace("\\", "\\\\")
    return os.fsencode('"' + escaped + '"')


def desktop_contents(path, root, hidden=False, direct=None):
    """Recognize only the main Desktop Entry's exact launcher command."""
    if path.is_symlink() or not path.is_file():
        return None
    text = path.read_bytes()
    section = re.search(br"(?ms)^\[Desktop Entry\]\r?$.*?(?=^\[|\Z)", text)
    if not section:
        return None
    commands = list(re.compile(br"^Exec=.*$", re.M).finditer(text, *section.span()))
    if len(commands) != 1:
        return None
    managed = re.escape(os.fsencode('"' + str(root) + '/')) + SEMVER.encode() + b'/flybots"'
    choices = managed if direct is None else managed + b"|" + re.escape(desktop_argument(direct))
    pattern = b"Exec=(" + choices + b")" + (b" --hidden" if hidden else b"") + br"\r?"
    match = re.compile(pattern).fullmatch(text, *commands[0].span())
    return (text, match) if match else None


def activate(app, root, link, menu, auto, direct, staged=None):
    # Build replacement entries and backups on each destination filesystem. Switch the command
    # last: all earlier versions are kept runnable, including the one a live desktop is using.
    with ExitStack() as stack:
        edits = []

        def prepare(path, content=None):
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix=".flybots-", dir=path.parent)))
            new, backup = tmp / "new", None
            if content is None:
                new.symlink_to(app / "flybots")
            else:
                new.write_bytes(content)
                new.chmod(0o644)
            if os.path.lexists(path):
                backup = tmp / "old"
                if path.is_symlink():
                    backup.symlink_to(os.readlink(path))
                else:
                    shutil.copy2(path, backup)
            edits.append((path, new, backup))

        if os.path.lexists(menu) and not desktop_contents(menu, root):
            raise ValueError("%s is not a Flybots menu entry; not replacing it. Move it aside and retry." % menu)
        template = ((staged or app) / "flybots.desktop").read_bytes()
        if template.count(b"Exec=@EXEC@") != 1 or template.count(b"Icon=@ICON@") != 1:
            raise ValueError("Invalid Flybots desktop entry template. Extract the complete package and retry.")
        prepare(menu, template.replace(b"Exec=@EXEC@", os.fsencode('Exec="%s/flybots"' % app))
                .replace(b"Icon=@ICON@", os.fsencode("Icon=%s/flybots.png" % app)))
        old = desktop_contents(auto, root, hidden=True, direct=direct)
        if old:
            text, match = old
            prepare(auto, text[:match.start(1)] + desktop_argument(app / "flybots") + text[match.end(1):])
        prepare(link)

        # Defer interrupts during the short multi-file commit/rollback window.
        previous = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM, signal.SIGHUP})
        switched = []
        published = False
        try:
            if staged is not None:
                os.rename(staged, app)
                published = True
            for path, new, backup in edits:
                os.replace(new, path)
                switched.append((path, backup))
        except BaseException:
            for path, backup in reversed(switched):
                if backup is None:
                    path.unlink()
                else:
                    os.replace(backup, path)
            if published:
                os.rename(app, staged)
            raise
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def xdg(name, fallback):
    path = Path(os.environ.get(name) or fallback)
    return path if path.is_absolute() else fallback


def main(args):
    here = Path(__file__).resolve().parent
    update = len(args) == 3 and args[:2] == ["install", "--from-update"] and Path(args[2]).is_absolute()
    if not update and args not in (["install"], ["uninstall"]):
        raise ValueError("Usage: ./install.sh [--from-update /absolute/extracted/package] or ./uninstall.sh")
    src = Path(args[2]) if update else here
    v = version(src)
    home = Path(os.environ.get("HOME", ""))
    if not home.is_absolute() or not home.is_dir() or os.geteuid() == 0:
        raise ValueError("Run as your own user with HOME set to your home directory.")
    data = xdg("XDG_DATA_HOME", home / ".local/share")
    root, link = data / "flybots", home / ".local/bin/flybots"
    app, menu = root / v, data / "applications/flybots.desktop"
    auto = xdg("XDG_CONFIG_HOME", home / ".config") / "autostart/flybots.desktop"
    if re.search(r'["\\$`%&|\x00-\x1f\x7f]', str(app)):
        raise ValueError("The install path contains a character a desktop entry cannot hold. Choose another XDG_DATA_HOME.")

    if args == ["uninstall"]:
        if data.exists():
            with install_lock(data):
                if os.path.lexists(app):
                    check_package(app, v)
                if link.is_symlink() and os.readlink(link) == str(app / "flybots"):
                    link.unlink()
                for path, hidden in ((menu, False), (auto, True)):
                    old = desktop_contents(path, root, hidden)
                    if old and old[1].group(1) == desktop_argument(app / "flybots"):
                        path.unlink()
                if app.exists():
                    shutil.rmtree(app)
                try:
                    root.rmdir()
                except OSError as err:
                    if err.errno not in (errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST):
                        raise
        print("Flybots %s is removed. Your settings, bots and VoxLoom data were left alone." % v)
        return

    active_version(link, root)  # Check before creating anything.
    check_package(src, v)
    data.mkdir(parents=True, exist_ok=True)
    with install_lock(data):
        current = active_version(link, root)
        if update and current and tuple(map(int, v.split("."))) < tuple(map(int, current.split("."))):
            raise ValueError("Flybots %s is already active. Refusing to downgrade to %s. Check for updates again." % (current, v))
        if os.path.lexists(app):
            check_package(app, v)
            if not src.samefile(app) and not identical(src, app):
                raise ValueError("Existing %s differs from this release; not replacing it. Check that directory before retrying." % app)
            activate(app, root, link, menu, auto, here / "flybots")
        else:
            if src.resolve() in (root.resolve(), *root.resolve().parents):
                raise ValueError("The source contains the install directory. Extract the package elsewhere and retry.")
            root.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=".flybots-stage-", dir=root) as tmp:
                staged = Path(tmp) / "package"
                shutil.copytree(src, staged, symlinks=True)
                check_package(staged, v)
                activate(app, root, link, menu, auto, here / "flybots", staged)
    print("Flybots %s is installed in %s\nStart it with: flybots   (or from your application menu)" % (v, app))
    if str(link.parent) not in os.environ.get("PATH", "").split(os.pathsep):
        print("Add %s to PATH or start %s." % (link.parent, app / "flybots"))


def interrupted(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupted)
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        sys.exit("Flybots installation interrupted. Check the active launcher and retry when ready.")
    except (OSError, ValueError, shutil.Error) as error:
        sys.exit("Flybots installer: %s" % error)
