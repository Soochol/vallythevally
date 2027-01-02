import json
import os
import pathlib
import sys

SHOWN, HIDDEN = "market-briefs", "market-briefs-withdrawn"


def withdraw(shared_dir, wanted):
    name = f"{wanted['date'].replace('-', '')}-{wanted['slot']}.json"
    shared = pathlib.Path(shared_dir)
    if not (shared / SHOWN / name).exists():
        return {"withdrawn": None}
    (shared / HIDDEN).mkdir(exist_ok=True)
    os.replace(shared / SHOWN / name, shared / HIDDEN / name)
    return {"withdrawn": name}


if __name__ == "__main__":
    print(json.dumps(withdraw(pathlib.Path.home() / sys.argv[1], json.load(sys.stdin))))
