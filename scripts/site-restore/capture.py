"""Read-only site inventory and explicit pipe-only archive source for reviewed Ubuntu use.

No remote connection, system mutation, extraction or temporary archive. A successful
source checksum on stderr is mandatory before a received stream may be accepted.
"""
import hashlib
import json
import os
import posixpath
import re
import stat
import subprocess
import sys
from pathlib import Path

SITE = "var/www/example-site"
CONFIG = "etc/nginx"
ALIAS = "var/www/example-alias"
MODULES = "usr/share/nginx/modules-available"
PRIVATE = re.compile(r"(?i)(?:^|/)(?:\.env(?:\..*)?|\.git|\.ssh|\.htpasswd.*|id_(?:rsa|ed25519)|.*\.(?:key|pem|p12|pfx|kdbx))$")
SECRET = re.compile(rb"-----BEGIN [^\n]{0,50}PRIVATE KEY-----|(?i:authorization\s+['\"]?(?:basic|bearer)\s+\S+)")


class Stop(Exception):
    """Fixed, non-sensitive reason codes only."""


def check(ok, code):
    if not ok:
        raise Stop(code)


def inspect(root):
    root = Path(root)
    rows, links, external = {}, {}, set()
    check(root.is_dir() and not root.is_symlink(), "ROOT")
    for parent in ["var", "var/www", "etc"]:
        check(stat.S_ISDIR((root / parent).lstat().st_mode), "PARENT")
    check((root / ALIAS).is_symlink(), "SITE_LINK")
    check(os.readlink(root / ALIAS) == "/" + SITE, "SITE_LINK")
    for folder in [SITE, CONFIG]:
        check(stat.S_ISDIR((root / folder).lstat().st_mode), "ROOT_LINK")

    def walk(name, recurse=True):
        check(not PRIVATE.search(name) and not re.search(r"[\x00-\x1f\\]", name), "PRIVATE_OR_UNSAFE_NAME")
        path = root / name
        st = path.lstat()
        row = [st.st_mode, st.st_uid, st.st_gid, st.st_mtime_ns]
        rows[name] = row
        if stat.S_ISDIR(st.st_mode):
            if recurse:
                for child in sorted(os.listdir(path)):
                    walk(name + "/" + child)
        elif stat.S_ISLNK(st.st_mode):
            raw = os.readlink(path)
            check(not re.search(r"[\x00-\x1f\\]", raw), "LINK")
            row.append(raw)
            dest = posixpath.normpath(posixpath.join("/" + posixpath.dirname(name), raw)).removeprefix("/")
            if name == ALIAS:
                check(dest == SITE, "SITE_LINK")
            elif name.startswith(CONFIG + "/modules-enabled/") and re.fullmatch(MODULES + r"/[\w.-]+\.conf", dest):
                external.add(dest)
            else:
                base = SITE if name.startswith(SITE + "/") else CONFIG
                check(dest.startswith(base + "/"), "OUTSIDE_LINK")
            links[name] = dest
        else:
            check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "SPECIAL_OR_HARDLINK")
            digest, tail, config = hashlib.sha256(), b"", b""
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
                check(os.path.samestat(os.fstat(stream.fileno()), st), "DRIFT")
                for chunk in iter(lambda: stream.read(262144), b""):
                    check(not SECRET.search(tail + chunk), "RESTRICTED_CONTENT")
                    tail = chunk[-128:]
                    digest.update(chunk)
                    if not name.startswith(SITE + "/"):
                        check(len(config) + len(chunk) <= 4 * 1024 * 1024, "CONFIG_SIZE")
                        config += chunk
            row.extend([st.st_size, digest.hexdigest()])
            if config:
                stripped = re.sub(rb"#[^\n]*", b"", config)
                for include in re.findall(rb"\binclude\s+([^;]+);", stripped):
                    ref = include.strip().strip(b"'\"")
                    check(b"$" not in ref and b".." not in ref.split(b"/") and
                          (not ref.startswith(b"/") or ref.startswith(b"/etc/nginx/")), "EXTERNAL_INCLUDE")

    walk("var/www", False)
    for name in [SITE, ALIAS, CONFIG]:
        walk(name)
    if external:
        for parent in ["usr", "usr/share", "usr/share/nginx", MODULES]:
            check(stat.S_ISDIR((root / parent).lstat().st_mode), "MODULE_PARENT")
        for name in sorted(external):
            check(stat.S_ISREG((root / name).lstat().st_mode), "MODULE_TARGET")
            walk(name)
    for name, dest in links.items():
        check(dest in rows and dest not in links, "DANGLING_OR_CHAINED_LINK")
        # A normalized destination alone does not prove that intermediate
        # components before '..' are inside the tree or are real directories.
        raw = rows[name][-1]
        current = [] if raw.startswith("/") else name.split("/")[:-1]
        for part in raw.split("/")[:-1]:
            if part in ("", "."):
                continue
            if part == "..":
                check(bool(current), "TRAVERSAL")
                current.pop()
            else:
                current.append(part)
                prefix = "/".join(current)
                check(prefix in ("etc", "var", "usr", "usr/share", "usr/share/nginx", MODULES) or
                      (prefix in rows and stat.S_ISDIR(rows[prefix][0])), "LINK_PARENT")
    regular = {k: r[4] for k, r in rows.items() if stat.S_ISREG(r[0])}
    sizes = [size for name, size in regular.items() if name.startswith(SITE + "/")]
    check(regular.get(SITE + "/index.html") and regular.get(CONFIG + "/nginx.conf") and
          any(k.startswith(SITE + "/") and k.endswith("/projects.json") and size for k, size in regular.items()),
          "SOURCE_INCOMPLETE")
    check(any(n.startswith(CONFIG + "/sites-enabled/") and regular.get(links.get(n, n)) for n in rows),
          "NO_ENABLED_SITE")
    summary = {"siteFiles": len(sizes), "siteBytes": sum(sizes), "moduleConfigs": len(external),
               "inventorySHA256": hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()}
    return rows, summary


def capture(root, sink):
    rows, summary = inspect(root)
    # Explicit names, no wildcards, no recursion, no dereferencing /var/www/example-alias.
    # Ubuntu GNU tar preserves ACLs and extended attributes. BSD tar is used only
    # for offline fixture checks on a Mac.
    cmd = ["/usr/bin/tar", "-cf", "-", "--format=pax", "--no-recursion"]
    if sys.platform == "linux":
        cmd += ["--acls", "--xattrs", "--numeric-owner"]
    cmd += ["--"] + list(rows)
    sha = hashlib.sha256()
    with subprocess.Popen(cmd, cwd=root, env={"LC_ALL": "C", "COPYFILE_DISABLE": "1"},
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL) as proc:
        try:
            for data in iter(lambda: proc.stdout.read(262144), b""):
                check(sink.write(data) == len(data), "SHORT_WRITE")
                sha.update(data)
            sink.flush()
            check(proc.wait() == 0, "TAR")
        except BaseException:
            proc.kill()
            raise
    check(rows == inspect(root)[0], "SOURCE_CHANGED")
    return dict(summary, archiveSHA256=sha.hexdigest())


if __name__ == "__main__":
    try:
        check(sys.platform == "linux", "UBUNTU_ONLY")
        if sys.argv[1:] == ["--check"]:
            result = inspect("/")[1]
        else:
            check(sys.argv[1:] == ["--stream"] and stat.S_ISFIFO(os.fstat(1).st_mode), "REVIEWED_PIPE_ONLY")
            result = capture("/", sys.stdout.buffer)
        print(json.dumps(result), file=sys.stderr)
    except Exception as error:
        print("CAPTURE_STOP", str(error) if isinstance(error, Stop) else "IO_OR_METADATA", file=sys.stderr)
        sys.exit(1)
