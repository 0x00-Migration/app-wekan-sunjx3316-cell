"""Stage the pinned WeKan files for the target host without altering their contents."""
import gzip
import shutil
import stat
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath


def members(source, binary):
    for entry in sorted(source.infolist(), key=lambda item: item.filename):
        path = PurePosixPath(entry.filename)
        if path.parts[:1] != ("bundle",) or ".." in path.parts:
            raise ValueError("Unexpected path in the pinned release")
        if entry.filename == "bundle/" + binary:
            continue
        mode = entry.external_attr >> 16
        if stat.S_ISLNK(mode):
            raise ValueError("Unexpected link in the pinned release")
        yield entry, path, (mode & 0o777) or (0o755 if entry.is_dir() else 0o644)


def repack(archive, destination, binary, revision, direct=False):
    with zipfile.ZipFile(archive) as source:
        if source.read("bundle/wekan-commit.txt").decode().strip() != revision:
            raise ValueError("The WeKan archive does not match the pinned revision")
        with source.open("bundle/" + binary) as src, (destination / binary).open("xb") as out:
            shutil.copyfileobj(src, out)
        if direct:
            engine = destination / "meteor"
            for entry, path, mode in members(source, binary):
                target = engine / path
                if entry.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with source.open(entry) as src, target.open("xb") as out:
                        shutil.copyfileobj(src, out)
                target.chmod(mode)
            return
        with (destination / "wekan.tar.gz").open("xb") as raw:
            # Both the gzip and tar timestamps are fixed so identical ZIPs give identical payloads.
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=3) as compressed:
                with tarfile.open(fileobj=compressed, mode="w|", format=tarfile.PAX_FORMAT) as target:
                    for entry, path, mode in members(source, binary):
                        info = tarfile.TarInfo(path.as_posix())
                        info.mode = mode
                        if entry.is_dir():
                            info.type = tarfile.DIRTYPE
                            target.addfile(info)
                        else:
                            info.size = entry.file_size
                            with source.open(entry) as body:
                                target.addfile(info, body)


if __name__ == "__main__":
    repack(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4], "--direct" in sys.argv[5:])
