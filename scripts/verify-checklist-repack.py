"""Verify the scoped compatibility patch in both packaged Meteor clients."""

import hashlib
import json
import subprocess
import tarfile
import tempfile
import zipfile
from pathlib import Path

from repack import repack, script_integrity


def checklist_client(legacy):
    callback = (
        '"click .js-open-inlined-form":function(e,t){t.$(".js-close-inlined-form").click()},'
        if legacy else '"click .js-open-inlined-form"(e,t){t.$(".js-close-inlined-form").click()},'
    )
    return (
        """const previous = {open:true}, checklist = {open:false};
const buttons = {
  'click .js-open-inlined-form'() { previous.open = false; checklist.open = true; },
  'click .js-close-inlined-form'() { checklist.open = false; }
};
let toggled = false, saved = false;
const parent = {"""
        + callback
        + """"click .js-toggle-hide-finished-checklist"() { toggled = true; },
  'submit .js-add-checklist'() { if (checklist.open) saved = true; }
};
// The native renderer may flush the new form before the parent click runs.
buttons['click .js-open-inlined-form']();
parent['click .js-open-inlined-form']?.({}, {
  $() { return {click() { buttons['click .js-close-inlined-form'](); }}; }
});
parent['submit .js-add-checklist']();
parent['click .js-toggle-hide-finished-checklist']();
const stayedOpen = checklist.open;
buttons['click .js-close-inlined-form']();
console.log(JSON.stringify([previous.open, stayedOpen, saved, toggled, checklist.open]));
"""
    ).encode()


def run_client(body):
    result = subprocess.run(["node"], input=body, capture_output=True, check=True)
    return json.loads(result.stdout)


with tempfile.TemporaryDirectory(prefix="wekan-checklist-repack-") as work:
    root = Path(work)
    zip_path = root / "release.zip"
    browsers = ("web.browser", "web.browser.legacy")
    with zipfile.ZipFile(zip_path, "w") as source:
        source.writestr("bundle/wekan-commit.txt", "test-pinned-commit")
        source.writestr("bundle/bun", b"fixture bun")
        for architecture in browsers:
            directory = f"bundle/programs/{architecture}"
            original = checklist_client(architecture.endswith(".legacy"))
            resource = {
                "type": "js", "path": "original.js", "hash": "original",
                "url": "/original.js?meteor_js_resource=true", "size": len(original),
                "sri": script_integrity(original),
            }
            source.writestr(f"{directory}/program.json", json.dumps({"manifest": [resource]}))
            source.writestr(f"{directory}/original.js", original)
            assert run_client(original) == [False, False, False, True, False]
    repack(zip_path, root, "bun", "test-pinned-commit")
    with tarfile.open(root / "wekan.tar.gz", "r:gz") as shipped:
        for architecture in browsers:
            directory = f"bundle/programs/{architecture}"
            program = json.load(shipped.extractfile(f"{directory}/program.json"))
            script = program["manifest"][0]
            body = shipped.extractfile(f'{directory}/{script["path"]}').read()
            assert f"{directory}/original.js" not in shipped.getnames()
            assert script["hash"] == hashlib.sha1(body).hexdigest()
            assert script["url"] == "/" + script["path"] + "?meteor_js_resource=true"
            assert script["sri"] == script_integrity(body)
            assert len(body) == script["size"]
            assert run_client(body) == [False, True, True, True, False]

print("PASS repacked checklist keeps the newly opened editor, submits, and still closes explicitly")
