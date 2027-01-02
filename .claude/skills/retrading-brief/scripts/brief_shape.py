TEXT = {"type": "string"}
SOURCES = {"type": "array", "minItems": 1, "items": TEXT}
ONE_SOURCE = {**SOURCES, "maxItems": 1}
AREAS = ["금리·환율", "원자재", "정책·국제", "아시아·유럽", "산업·기업"]
GROUPS = ["주의할 일", "계약·투자", "주주환원·자금", "실적·사업", "경제·정책"]
IN_ORDER = ("story", "beats")
LEAST_KEPT = {"story": 3, "issues": 2, "korea": 3}


def one(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def several(properties, least, most):
    return {"type": "array", "minItems": least, "maxItems": most, "items": one(properties)}


def names(most, known=None):
    return {"type": "array", "maxItems": most, "items": {"type": "string", "enum": known} if known else TEXT}


SENTENCE = one({"text": TEXT, "sources": SOURCES})
TITLED = {"title": TEXT, "text": TEXT, "sources": SOURCES}
HEAD = {"headline": SENTENCE, "summary": SENTENCE}


def without_steps(brief, labels):
    gone = {index + 1 for index in range(len(brief["story"])) if f"story {index + 1}" in labels}
    place = {old: new for new, old in enumerate((step for step in range(1, len(brief["story"]) + 1) if step not in gone), 1)}
    return [{**item, "step": place[item["step"]]} for index, item in enumerate(brief["abroad"]) if f"abroad {index + 1}" not in labels and item["step"] in place]


def schema(slot, themes, has_flow=True, figures=None):
    company = {**TITLED, "stocks": names(2)}
    return one({**HEAD, **{
        "06": {
            "story": several({"when": TEXT, **TITLED, "figures": names(2, figures)}, 4, 5),
            "abroad": several({"step": {"type": "integer", "minimum": 1, "maximum": 5}, "text": TEXT, "sources": ONE_SOURCE}, 0, 8),
            "korea": several({**TITLED, "us": names(1, figures), "stocks": {**names(4), "minItems": 1}}, 4, 6),
            "company": several(company, 0, 8), "rest": several({"area": {"type": "string", "enum": AREAS}, **TITLED}, 5, 12),
        },
        "16": {
            "beats": several({"time": TEXT, "text": TEXT, "sources": SOURCES}, 0, 4 if has_flow else 0),
            "issues": several({**TITLED, "themes": names(2, themes), "stocks": names(5)}, 3, 3),
            "causes": several({"name": {"type": "string", "enum": themes}, "text": TEXT, "sources": SOURCES}, 0, 10), "company": several(company, 0, 6),
            "surges": several({"name": TEXT, "text": TEXT, "sources": SOURCES}, 0, 20),
        },
        "20": {"headline": one({"text": TEXT, "sources": SOURCES, "stocks": names(1)}), "issues": several({**TITLED, "stocks": names(4)}, 3, 3), "rest": several({"group": {"type": "string", "enum": GROUPS}, **company}, 0, 14)},
    }[slot]})


def picks_schema(most):
    return one({"picks": {"type": "array", "maxItems": most, "items": {"type": "integer"}}})


def verdict_schema(labels, with_missed=True):
    problems = {"type": "array", "items": one({"where": {"type": "string", "enum": labels}, "quote": TEXT, "problem": TEXT})}
    return one({"problems": problems, **({"missed": several({"source": TEXT, "why": TEXT}, 0, 2)} if with_missed else {})})


def removable(whole, field):
    return whole["properties"][field].get("minItems") == 0


def patch_schema(whole, brief):
    places = {}
    for field, shape in whole["properties"].items():
        if shape.get("maxItems") == 0:
            continue
        if field in HEAD:
            places[field] = several(shape["properties"], 0, 1)
            continue
        at = {"type": "integer", "minimum": 1 if field in IN_ORDER or shape["minItems"] == shape["maxItems"] else 0, "maximum": len(brief[field])}
        places[field] = several({"at": at, **shape["items"]["properties"]}, 0, shape["maxItems"])
    labels = [entry["label"] for entry in entries(brief) if entry["field"] not in HEAD and removable(whole, entry["field"])]
    return one({**places, **({"removed": {"type": "array", "items": {"type": "string", "enum": labels}}} if labels else {})})


def patched(brief, patch, whole):
    fixed, added = dict(brief), {}
    for field, changes in patch.items():
        if field == "removed" or not changes:
            continue
        if field in HEAD:
            fixed[field] = changes[0]
            continue
        items = list(brief[field])
        for change in changes:
            item = {key: value for key, value in change.items() if key != "at"}
            if 1 <= change["at"] <= len(items):
                items[change["at"] - 1] = item
            elif change["at"] == 0:
                added.setdefault(field, []).append(item)
        fixed[field] = items
    kept = without(fixed, set(patch.get("removed", [])))
    return {field: [*value, *added.get(field, [])][:whole["properties"][field]["maxItems"]] if isinstance(value, list) else value for field, value in kept.items()}


def entries(brief):
    found = []
    for field, value in brief.items():
        for index, item in enumerate(value if isinstance(value, list) else [value]):
            found.append({
                "label": f"{field} {index + 1}" if isinstance(value, list) else field, "field": field, "index": index if isinstance(value, list) else None,
                "text": " ".join(item[key] for key in ("name", "firm", "title", "text") if item.get(key)), "sources": item["sources"], "item": item,
            })
    return found


def linked_names(item):
    return [name for key in ("themes", "figures", "us", "stocks") for name in item.get(key, [])]


def printed(listed):
    lines = []
    for entry in listed:
        item = entry["item"]
        extra = " ".join(filter(None, (item.get("time"), item.get("when"), item.get("group"), f"{item['step']}번째 줄" if "step" in item else None, ", ".join(linked_names(item)))))
        lines.append(f"[{entry['label']}] {extra + ' | ' if extra else ''}{entry['text']} ({', '.join(entry['sources'])})")
    return "\n".join(lines)


def without(brief, labels):
    kept = {}
    for field, value in brief.items():
        kept[field] = [item for index, item in enumerate(value) if f"{field} {index + 1}" not in labels] if isinstance(value, list) else value
    return {**kept, "abroad": without_steps(brief, labels)} if "abroad" in brief else kept


def must_hold(brief, labels):
    if labels & set(HEAD):
        return True
    kept = without(brief, labels)
    return any(len(kept[field]) < least for field, least in LEAST_KEPT.items() if field in kept)
