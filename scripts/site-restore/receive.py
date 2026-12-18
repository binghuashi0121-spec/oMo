"""Mac end of an approved, authenticated pipe. Never opens the network or extracts a file."""
import hashlib
import os
import plistlib
import re
import stat
import subprocess
import sys
from pathlib import Path

NAME = "OMO-Site-Example"
VOLUME = Path("/Volumes") / NAME
IMAGE = Path.home() / "omo-backups" / (NAME + ".sparsebundle")
LIMIT = 1024 * 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError("Verification failed")


def mounted():
    require(sys.platform == "darwin" and not VOLUME.is_symlink() and os.path.ismount(VOLUME))
    require(IMAGE.is_dir() and IMAGE.resolve() == IMAGE and IMAGE.stat().st_uid == os.getuid())

    def plist(*args):
        return plistlib.loads(subprocess.check_output(args, stderr=subprocess.DEVNULL))

    require(plist("/usr/bin/hdiutil", "isencrypted", "-plist", str(IMAGE)).get("encrypted") is True)
    info = plist("/usr/bin/hdiutil", "info", "-plist")
    require(any(item.get("image-path") == str(IMAGE) and
                any(entity.get("mount-point") == str(VOLUME) for entity in item.get("system-entities", []))
                for item in info.get("images", [])))
    fd = os.open(VOLUME, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    require(os.fstat(fd).st_dev != VOLUME.parent.stat().st_dev)
    return fd


def receive(fd, source):
    # An interrupted stream never replaces a verified copy or an earlier partial.
    name = "site-" + os.urandom(8).hex() + ".pending"
    out = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    digest, size = hashlib.sha256(), 0
    with os.fdopen(out, "wb") as dest:
        for block in iter(lambda: source.read(262144), b""):
            size += len(block)
            require(size <= LIMIT)
            require(dest.write(block) == len(block))
            digest.update(block)
        dest.flush()
        os.fsync(dest.fileno())
    require(size > 0 and size % 512 == 0)
    return name, digest.hexdigest()


def confirm(fd, name, expected):
    require(re.fullmatch(r"site-[a-f0-9]{16}\.pending", name) and re.fullmatch("[a-f0-9]{64}", expected))
    src = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    digest = hashlib.sha256()
    with os.fdopen(src, "rb") as stream:
        st = os.fstat(src)
        require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == os.getuid()
                and 0 < st.st_size <= LIMIT and st.st_size % 512 == 0)
        for block in iter(lambda: stream.read(262144), b""):
            digest.update(block)
        require(digest.hexdigest() == expected)
        require(os.path.samestat(st, os.stat(name, dir_fd=fd, follow_symlinks=False)))
        # Link on the same encrypted volume only. An existing copy is never overwritten.
        target = "site-" + expected + ".tar"
        os.link(name, target, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        os.unlink(name, dir_fd=fd)
        return target


if __name__ == "__main__":
    try:
        os.umask(0o077)
        volume = mounted()
        try:
            if sys.argv[1:] == ["--receive"]:
                require(stat.S_ISFIFO(os.fstat(0).st_mode))
                name, digest = receive(volume, sys.stdin.buffer)
                print("PENDING", name, digest)
            else:
                require(len(sys.argv) == 4 and sys.argv[1] == "--confirm")
                print("TRANSPORT_DIGEST_MATCHED", confirm(volume, *sys.argv[2:]))
        finally:
            os.close(volume)
    except Exception:
        print("STOP: check encrypted volume, pipe, pending file and source digest", file=sys.stderr)
        sys.exit(1)
