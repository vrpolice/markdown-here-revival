#!python
"""Build a file that's just the release notes for the current version."""

import json
import re
import sys
from pathlib import Path

TOP = Path(__file__).parent.parent
CHANGELOG = TOP / "extension/CHANGELOG.md"
NOTES_FILE = TOP / "web-ext-artifacts/notes.md"


def main():
    version = json.loads((TOP / "package.json").read_text(encoding="utf-8"))["version"]
    tag = f"v{version}"
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag) or sys.argv[1:] not in ([], [tag]):
        raise SystemExit(f"Expected stable release tag {tag}")

    sections = re.split(r"^## ", CHANGELOG.read_text(encoding="utf-8"), maxsplit=2, flags=re.M)
    heading, _, notes = sections[1].partition("\n") if len(sections) > 1 else ("", "", "")
    if heading.strip() != f"[{version}]" or not notes.strip():
        raise SystemExit(f"Missing release notes for {version} at the top of {CHANGELOG}")
    NOTES_FILE.parent.mkdir(exist_ok=True)
    NOTES_FILE.write_text(notes.strip() + "\n", encoding="utf-8")

    print(f"Wrote {NOTES_FILE}.")


if __name__ == "__main__":
    main()
