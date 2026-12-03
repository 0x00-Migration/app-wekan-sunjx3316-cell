"""Repack the pinned WeKan ZIP without materializing its 53,000+ files during build."""
import base64
import gzip
import hashlib
import io
import json
import shutil
import stat
import sys
import tarfile
import zipfile
from pathlib import Path, PurePosixPath


CHECKLIST_CLOSE = {
    "web.browser": b'"click .js-open-inlined-form"(e,t){t.$(".js-close-inlined-form").click()},',
    "web.browser.legacy": b'"click .js-open-inlined-form":function(e,t){t.$(".js-close-inlined-form").click()},',
}


def script_integrity(body):
    return base64.b64encode(hashlib.sha512(body).digest()).decode("ascii")


def patch_checklist_clients(source):
    rewrites = {}
    for architecture, handler in CHECKLIST_CLOSE.items():
        directory = PurePosixPath("bundle/programs", architecture)
        manifest_path = (directory / "program.json").as_posix()
        program = json.loads(source.read(manifest_path))
        scripts = [entry for entry in program["manifest"] if entry["type"] == "js" and not entry.get("lazy")]
        if len(scripts) != 1:
            raise ValueError(f"Expected one boot script in {manifest_path}")
        script = scripts[0]
        original_name = f'{script["hash"]}.js'
        route, separator, query = script["url"].partition("?")
        if script["path"] != original_name or route != "/" + original_name:
            raise ValueError(f"Unexpected boot script path in {manifest_path}")
        original_path = (directory / original_name).as_posix()
        body = source.read(original_path)
        if script["size"] != len(body) or script["sri"] != script_integrity(body):
            raise ValueError(f"Boot script integrity does not match {manifest_path}")
        following_handler = b'"click .js-toggle-hide-finished-checklist"'
        if body.count(handler + following_handler) != 1:
            raise ValueError(f"Expected one redundant checklist close handler in {original_path}")
        # The shared inline-form manager already closes the previous editor.
        # Leave its handler and the compiled source-map offsets intact.
        updated = body.replace(handler + following_handler, b" " * len(handler) + following_handler, 1)
        script["hash"] = hashlib.sha1(updated).hexdigest()
        script["sri"] = script_integrity(updated)
        script["path"] = f'{script["hash"]}.js'
        script["url"] = "/" + script["path"] + separator + query
        rewrites[original_path] = ((directory / script["path"]).as_posix(), updated)
        rewrites[manifest_path] = (manifest_path, json.dumps(program).encode("utf-8"))
    return rewrites


def repack(archive, destination, binary, revision):
    with zipfile.ZipFile(archive) as source:
        if source.read("bundle/wekan-commit.txt").decode().strip() != revision:
            raise ValueError("The WeKan archive does not match the pinned revision")
        rewrites = patch_checklist_clients(source)
        with source.open("bundle/" + binary) as src, (destination / binary).open("xb") as out:
            shutil.copyfileobj(src, out)
        with (destination / "wekan.tar.gz").open("xb") as raw:
            # Both the gzip and tar timestamps are fixed so identical ZIPs give identical payloads.
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=3) as compressed:
                with tarfile.open(fileobj=compressed, mode="w|", format=tarfile.PAX_FORMAT) as target:
                    for entry in sorted(source.infolist(), key=lambda item: item.filename):
                        path = PurePosixPath(entry.filename)
                        if not path.parts or path.parts[0] != "bundle" or ".." in path.parts:
                            raise ValueError("Unexpected path in the pinned release")
                        if entry.filename == "bundle/" + binary:
                            continue
                        mode = entry.external_attr >> 16
                        if stat.S_ISLNK(mode):
                            raise ValueError("Unexpected link in the pinned release")
                        info = tarfile.TarInfo(path.as_posix())
                        info.mode = (mode & 0o777) or (0o755 if entry.is_dir() else 0o644)
                        replacement = rewrites.get(entry.filename)
                        if replacement is not None:
                            info.name, body = replacement
                            info.size = len(body)
                            target.addfile(info, io.BytesIO(body))
                        elif entry.is_dir():
                            info.type = tarfile.DIRTYPE
                            target.addfile(info)
                        else:
                            info.size = entry.file_size
                            with source.open(entry) as body:
                                target.addfile(info, body)


if __name__ == "__main__":
    repack(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], sys.argv[4])
