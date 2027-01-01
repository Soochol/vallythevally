TEXT = {"type": "string"}
SOURCES = {"type": "array", "minItems": 1, "items": TEXT}
LEAST_KEPT = {"why": 2, "issues": 2, "korea": 3}


def one(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def several(properties, least, most):
    return {"type": "array", "minItems": least, "maxItems": most, "items": one(properties)}


def names(most, known=None):
    return {"type": "array", "maxItems": most, "items": {"type": "string", "enum": known} if known else TEXT}


SENTENCE = one({"text": TEXT, "sources": SOURCES})
TITLED = {"title": TEXT, "text": TEXT, "sources": SOURCES}
HEAD = {"headline": SENTENCE, "summary": SENTENCE}


def schema(slot, themes, has_flow=True):
    beats = several({"time": TEXT, "text": TEXT, "sources": SOURCES}, *((4, 5) if has_flow else (0, 0)))
    rest = several({**TITLED, "themes": names(2, themes)}, 0, 10) if slot == "16" else several(TITLED, 0, 7)
    return one({**HEAD, **{
        "06": {
            "why": several({**TITLED, "us": names(4)}, 3, 4),
            "korea": several({**TITLED, "us": names(3), "stocks": {**names(5), "minItems": 1}}, 4, 6),
            "beats": beats, "voices": several({"name": TEXT, "firm": TEXT, "text": TEXT, "sources": SOURCES}, 0, 3), "rest": rest,
        },
        "16": {
            "beats": beats, "issues": several({**TITLED, "themes": names(2, themes), "stocks": names(5)}, 3, 3), "rest": rest,
            "surges": several({"name": TEXT, "text": TEXT, "sources": SOURCES}, 0, 14),
        },
        "20": {"issues": several({**TITLED, "stocks": names(4)}, 3, 3), "rest": rest},
    }[slot]})


def picks_schema(most):
    return one({"picks": {"type": "array", "maxItems": most, "items": {"type": "integer"}}})


def verdict_schema(labels):
    return one({
        "problems": {"type": "array", "items": one({"where": {"type": "string", "enum": labels}, "quote": TEXT, "problem": TEXT})},
        "missed": several({"source": TEXT, "why": TEXT}, 0, 2),
    })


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
    return [name for key in ("themes", "us", "stocks") for name in item.get(key, [])]


def printed(brief):
    lines = []
    for entry in entries(brief):
        item = entry["item"]
        extra = " ".join(filter(None, (item.get("time"), ", ".join(linked_names(item)))))
        lines.append(f"[{entry['label']}] {extra + ' | ' if extra else ''}{entry['text']} ({', '.join(entry['sources'])})")
    return "\n".join(lines)


def without(brief, labels):
    kept = {}
    for field, value in brief.items():
        kept[field] = [item for index, item in enumerate(value) if f"{field} {index + 1}" not in labels] if isinstance(value, list) else value
    return kept


def must_hold(brief, labels):
    if labels & set(HEAD):
        return True
    kept = without(brief, labels)
    return any(len(kept[field]) < least for field, least in LEAST_KEPT.items() if field in kept)
