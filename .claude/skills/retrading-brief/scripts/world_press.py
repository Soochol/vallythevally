import datetime
import email.utils
import html
import re
import urllib.request

KST = datetime.timezone(datetime.timedelta(hours=9))
SUMMARY_CHARS = 900
FEEDS = {
    "FT": (
        "https://www.ft.com/rss/home",
        "https://www.ft.com/markets?format=rss",
        "https://www.ft.com/commodities?format=rss",
        "https://www.ft.com/world?format=rss",
        "https://www.ft.com/companies?format=rss",
    ),
    "WSJ": (
        "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain",
        "https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness",
    ),
    "마켓워치": (
        "https://feeds.content.dowjones.io/public/rss/mw_topstories",
    ),
    "CNBC": (
        "https://www.cnbc.com/id/100003114/device/rss/rss.html",
        "https://www.cnbc.com/id/20910258/device/rss/rss.html",
        "https://www.cnbc.com/id/10000664/device/rss/rss.html",
    ),
    "블룸버그": (
        "https://feeds.bloomberg.com/markets/news.rss",
        "https://feeds.bloomberg.com/economics/news.rss",
    ),
    "뉴욕타임스": (
        "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml",
        "https://rss.nytimes.com/services/xml/rss/nyt/Economy.xml",
    ),
    "백악관": (
        "https://www.whitehouse.gov/fact-sheets/feed/",
    ),
}
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")


def plain(text):
    unwrapped = html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", text))
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", unwrapped))).strip()


def field(item, tag):
    found = re.search(rf"(?s)<{tag}[^>]*>(.*?)</{tag}>", item)
    return plain(found[1]) if found else ""


def korean_months(text):
    said = [f"{number}월" for number, month in enumerate(MONTHS, 1) if re.search(rf"\b{month}\b", text)]
    return f" (달: {', '.join(said)})" if said else ""


def entries(press, feed):
    found = []
    for item in re.findall(r"(?s)<item.*?</item>", feed):
        title, summary, link = field(item, "title"), field(item, "description")[:SUMMARY_CHARS], field(item, "link")
        try:
            at = email.utils.parsedate_to_datetime(field(item, "pubDate")).astimezone(KST)
        except (TypeError, ValueError):
            continue
        if title and link.startswith("https://") and not title.startswith("Opinion"):
            found.append({"date": at.date().isoformat(), "time": at.strftime("%H:%M"), "pressName": press, "title": title, "body": summary + korean_months(f"{title} {summary}"), "link": link})
    return found


def feed_text(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "brief-reader/1.0"}), timeout=20) as reply:
        return reply.read().decode("utf-8", "replace")


def read(first, last):
    found, failed = {}, []
    for press, urls in FEEDS.items():
        for url in urls:
            try:
                listed = entries(press, feed_text(url))
            except OSError:
                failed.append(press)
                continue
            found.update({(press, item["title"]): item for item in listed if first <= f"{item['date']} {item['time']}" <= last})
    return sorted(found.values(), key=lambda item: (item["date"], item["time"])), sorted(set(failed))
