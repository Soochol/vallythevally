TEXT = {"type": "string"}
SOURCES = {"type": "array", "minItems": 1, "items": TEXT}
WHOLE_MARKET = "시장 전체"


def one(properties):
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def several(properties, least, most):
    return {"type": "array", "minItems": least, "maxItems": most, "items": one(properties)}


SENTENCE = one({"text": TEXT, "sources": SOURCES})
HEAD = {"headline": SENTENCE, "lines": several({"text": TEXT, "sources": SOURCES}, 3, 3)}


def schema(slot, themes):
    theme = {"type": "string", "enum": themes}
    wider = {"type": "string", "enum": [*themes, WHOLE_MARKET]}
    news = {"source": TEXT, "text": TEXT, "theme": wider}
    return one({**HEAD, **{
        "06": {
            "us": SENTENCE,
            "usStocks": several({"name": TEXT, "text": TEXT, "sources": SOURCES}, 0, 3),
            "news": several(news, 3, 8),
            "linked": several({"title": TEXT, "news": TEXT, "also": TEXT, "stocks": {"type": "array", "minItems": 1, "maxItems": 4, "items": TEXT}, "sources": SOURCES}, 0, 5),
        },
        "16": {
            "flow": SENTENCE,
            "events": several({"time": TEXT, "text": TEXT, "sources": SOURCES}, 3, 7),
            "reasons": several({"theme": theme, "text": TEXT, "sources": SOURCES}, 3, 8),
            "cooled": SENTENCE,
        },
        "20": {
            "streak": SENTENCE, "evening": SENTENCE, "flows": SENTENCE,
            "filings": several(news, 0, 7), "news": several({"source": TEXT, "text": TEXT}, 0, 4), "next": SENTENCE,
        },
    }[slot]})


def picks_schema(most):
    return one({"picks": {"type": "array", "maxItems": most, "items": {"type": "integer"}}})


def problems_schema(labels):
    return one({"problems": {"type": "array", "items": one({"where": {"type": "string", "enum": labels}, "quote": TEXT, "problem": TEXT})}})


def entries(brief):
    found = []
    for field, value in brief.items():
        for index, item in enumerate(value if isinstance(value, list) else [value]):
            words = [item[key] for key in ("name", "title", "news", "also", "text") if item.get(key)]
            found.append({
                "label": f"{field} {index + 1}" if isinstance(value, list) else field, "field": field, "index": index if isinstance(value, list) else None,
                "text": " ".join(words), "sources": item.get("sources") or [item["source"]], "item": item,
            })
    return found


def printed(brief):
    lines = []
    for entry in entries(brief):
        item = entry["item"]
        extra = " ".join(filter(None, (item.get("time"), item.get("theme"), ", ".join(item.get("stocks", [])))))
        lines.append(f"[{entry['label']}] {extra + ' | ' if extra else ''}{entry['text']} ({', '.join(entry['sources'])})")
    return "\n".join(lines)


def without(brief, labels):
    kept = {}
    for field, value in brief.items():
        kept[field] = [item for index, item in enumerate(value) if f"{field} {index + 1}" not in labels] if isinstance(value, list) else value
    return kept


def must_hold(brief, labels):
    return any(entry["label"] in labels and (entry["index"] is None or entry["field"] == "lines") for entry in entries(brief))
