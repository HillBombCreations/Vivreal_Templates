#!/usr/bin/env python3
"""The origin function's zip (release E 9.2.9 B2, TPL-ZIP-LINKS), run by scripts/pack-origin.sh. Symlinks DEREFERENCED.

Why dereference, not store links: Turbopack's standalone output reaches hashed externals only through directory
symlinks (.next/node_modules/<pkg>-<hash> -> ../../node_modules/<pkg>); a zipper that walks files only (os.walk,
followlinks False) stores none, and the function answered 500 ('Failed to prepare server ... Cannot find module
require-in-the-middle-<hash>', phase 0 part A4). Storing a link as a zip symlink entry depends on how Lambda's zip
extraction treats it, which cannot be proved offline before an upload; a real file under the link's path loads the same
way on any extraction, and Node resolves the copy's own dependencies upward to the bundle's node_modules. The cost is the
linked packages stored twice (measured and printed).

Rules: a link (to a file or a directory) is stored as the target's files under the LINK's path; a link whose target is
missing (dangling), or resolves outside the bundle, is refused with its name (exit 1, no zip left behind); a directory
link cycle is refused. Regular files keep their mode (run.sh 755). After writing, the zip is read back: every link's
path holds at least one entry, else STOP. Prints names, counts and sizes only.
Usage: python3 scripts/zip-bundle.py <bundle dir> <out.zip>
"""
import os
import sys
import zipfile


def main(src, dst):
    root = os.path.realpath(src)
    if os.path.exists(dst):
        print(f"REFUSED: {dst} exists")
        return 2
    links, problems, entries = [], [], []

    def inside(p):
        return p == root or p.startswith(root + os.sep)

    def add_tree(real_dir, arc_dir, seen):
        """Every file under real_dir (following links, each checked) stored under arc_dir."""
        for name in sorted(os.listdir(real_dir)):
            p = os.path.join(real_dir, name)
            a = f"{arc_dir}/{name}" if arc_dir else name
            add_path(p, a, seen)

    def add_path(p, a, seen):
        if os.path.islink(p):
            t = os.path.realpath(p)
            links.append(a)
            if not os.path.exists(t):
                problems.append(f"dangling link {a} -> {os.readlink(p)}")
                return
            if not inside(t):
                problems.append(f"link {a} resolves outside the bundle")
                return
            if os.path.isdir(t):
                if t in seen:
                    problems.append(f"link cycle at {a}")
                    return
                add_tree(t, a, seen | {t})
            else:
                entries.append((t, a))
            return
        if os.path.isdir(p):
            add_tree(p, a, seen | {os.path.realpath(p)})
        elif os.path.isfile(p):
            entries.append((p, a))

    add_tree(root, "", {root})
    if problems:
        for x in problems:
            print("STOP: " + x)
        return 1
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for p, a in entries:
            i = zipfile.ZipInfo.from_file(p, a)
            i.compress_type = zipfile.ZIP_DEFLATED
            with open(p, "rb") as fh:
                z.writestr(i, fh.read())
    with zipfile.ZipFile(dst) as z:
        names = z.namelist()
    missing = [l for l in links if not any(n == l or n.startswith(l + "/") for n in names)]
    via = sum(1 for _, a in entries if any(a == l or a.startswith(l + "/") for l in links))
    dirs = sum(1 for l in links if any(n.startswith(l + "/") for n in names))
    print(f"links dereferenced: {len(links)} ({dirs} to directories, {len(links) - dirs} to files); "
          f"entries stored under link paths: {via}; zip entries: {len(names)}")
    if missing:
        for l in missing:
            print(f"STOP: no entry under link path {l}")
        os.remove(dst)
        return 1
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("usage: zip-bundle.py <bundle dir> <out.zip>")
        sys.exit(2)
    sys.exit(main(sys.argv[1], sys.argv[2]))
