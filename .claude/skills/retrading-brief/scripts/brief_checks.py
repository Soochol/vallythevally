import re

import checks
from brief_shape import entries

FORECAST = re.compile(r"전망|관측|예상|가능성|기대(?:된|됩|감에)|주목|수혜|유망|이어질|할 수 있|될 수 있|(?<!사상 )(?<!역대 )최고치")
SESSION_TIME = re.compile(r"(?:0[8-9]|1[0-9]):[0-5][0-9]")


def problems(brief, texts, stock_names):
    found = []
    for entry in entries(brief):
        item, label = entry["item"], entry["label"]
        found += [(label, problem) for problem in checks.text_problems(entry["text"], entry["sources"], texts)]
        if forecast := FORECAST.search(entry["text"]):
            found.append((label, f"예상으로 읽히는 말 '{forecast.group(0)}'"))
        if moment := item.get("time"):
            if not SESSION_TIME.fullmatch(moment) or not any(moment in texts.get(key, "") for key in entry["sources"]):
                found.append((label, f"출처에 없는 시각 {moment}"))
        found += [(label, f"자료에 없는 종목 {name}") for name in item.get("stocks", []) if name not in stock_names]
    return found
