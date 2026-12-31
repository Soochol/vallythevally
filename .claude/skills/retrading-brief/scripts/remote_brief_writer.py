import json
import os
import pathlib
import sys

FOLDER = "market-briefs"


def store(shared_dir, brief):
    folder = pathlib.Path(shared_dir) / FOLDER
    folder.mkdir(exist_ok=True)
    path = folder / f"{brief['date'].replace('-', '')}-{brief['board']['slot']}.json"
    draft = path.with_suffix(".next")
    draft.write_text(json.dumps(brief, ensure_ascii=False, separators=(",", ":")))
    os.replace(draft, path)
    return {"written": path.name}


if __name__ == "__main__":
    print(json.dumps(store(pathlib.Path.home() / sys.argv[1], json.load(sys.stdin))))
