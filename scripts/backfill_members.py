"""Backfill team members from RankLand for contests whose upstream data has none.

Motivation: ~73 contests in xcpcio/board-data ship a team.json without a `members`
field (37.8% of all rows). RankLand usually still has member names, so this script
matches RankLand ranklists to our contests and writes scripts/extra/members.json.

Matching is deliberately conservative:
  * candidates are pre-filtered by date proximity or by the same station/city;
  * a candidate is only accepted when its team set overlaps ours by >=70%
    (placeholder dates upstream make date-only matching ambiguous);
  * build_dataset uses the map only when a team has no members of its own.

Usage:
    python scripts/backfill_members.py
"""
import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from import_rankland import _unescape_js_string, extract_json, fetch_page, text_of  # noqa: E402

OUT = os.path.join(HERE, "extra", "members.json")
DATA = os.path.join(ROOT, "docs", "data")
SKIP = re.compile(r"网络赛|热身|warmup|preliminary|online|world", re.I)


def norm(name):
    s = re.sub(r"[\s\-—–·・_]+", "", str(name or ""))
    return s.lower()


def site_of(contest_name):
    """从我们的赛事名里取站点/城市，用于和 RankLand 的「XX站」对齐。"""
    name = re.sub(r"[（(]\s*正式赛\s*[）)]", "", str(contest_name or ""))
    for pat in (r"[（(]([^）)]+)[）)]", r"([\u4e00-\u9fa5]{2,5})站", r"([\u4e00-\u9fa5]{2,5})赛区"):
        m = re.search(pat, name)
        if m:
            token = m.group(1).split("暨")[0].strip()
            if token and not re.fullmatch(r"[A-Za-z0-9 ]+", token):
                return token
    return ""


def get_html(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def rankland_leaves():
    page = get_html("https://rl.algoux.cn/collection/official")
    marker = "window.__INITIAL_STATE__="
    i = page.find(marker) + len(marker)
    quote = page[i]
    i += 1
    start = i
    while i < len(page):
        if page[i] == "\\":
            i += 2
            continue
        if page[i] == quote:
            break
        i += 1
    state = json.loads(_unescape_js_string(page[start:i]))
    out = []
    stack = [state]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            if node.get("uniqueKey") and not node.get("children"):
                m = re.match(r"^(\d{4}-\d{2}-\d{2})\s*(.*)$", node.get("name", ""))
                if m and not SKIP.search(m.group(2)):
                    out.append({"key": node["uniqueKey"], "date": m.group(1), "label": m.group(2)})
            stack.extend(node.values())
        elif isinstance(node, list):
            stack.extend(node)
    return out


def day_of(ts):
    from datetime import datetime, timezone
    seconds = ts / 1000 if ts > 1e11 else ts
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%d")


def main():
    idx = json.load(open(os.path.join(DATA, "index.json"), encoding="utf-8"))
    ours = {}
    for name in os.listdir(DATA):
        if not name.startswith("rows-"):
            continue
        for r in json.load(open(os.path.join(DATA, name), encoding="utf-8")):
            ours.setdefault(r[0], []).append(r)

    targets = []
    for i, c in enumerate(idx["contests"]):
        recs = ours.get(i) or []
        if not recs:
            continue
        if all(not r[6] or not str(r[6]).strip() for r in recs):
            teams = set()
            for r in recs:
                teams.add((idx["schools"][r[4]][0], norm(r[5])))
            targets.append({"c": c, "idx": i, "teams": teams})
    print("队员全空的场次:", len(targets))

    leaves = rankland_leaves()
    mapping = {}
    accepted = skipped = 0

    for t in targets:
        c = t["c"]
        day = day_of(c["date"])
        site = site_of(c["name"])
        year = day[:4]
        cands = []
        for leaf in leaves:
            if not leaf["key"].startswith(("ccpc", "icpc")):
                continue
            same_year = leaf["date"].startswith(year)
            near = abs((int(leaf["date"][8:10]) - int(day[8:10]))) <= 10 if same_year and leaf["date"][:7] == day[:7] else False
            if near or (site and site in leaf["label"] and same_year):
                cands.append(leaf)
        best = None
        for leaf in cands[:6]:
            try:
                srk = extract_json(fetch_page(leaf["key"]))
            except Exception:
                continue
            theirs = set()
            for row in srk.get("rows") or []:
                user = row.get("user") or {}
                their_school = text_of(user.get("organization"))
                their_name = text_of(user.get("name"))
                if their_school and their_name.startswith(their_school):
                    their_name = their_name[len(their_school):].lstrip("-—· 　") or their_name
                if their_school and their_name:
                    theirs.add((their_school, norm(their_name)))
            inter = len(t["teams"] & theirs)
            score = inter / max(1, min(len(t["teams"]), len(theirs)))
            if score >= 0.7 and (best is None or score > best[0]):
                best = (score, leaf, srk)

        if not best:
            skipped += 1
            continue

        score, leaf, srk = best
        got = 0
        for row in srk.get("rows") or []:
            user = row.get("user") or {}
            school = text_of(user.get("organization"))
            name = text_of(user.get("name"))
            if school and name.startswith(school):
                name = name[len(school):].lstrip("-—· 　") or name
            members = [text_of(m.get("name") or m) for m in (user.get("teamMembers") or [])
                       if (m.get("role") if isinstance(m, dict) else None) != "coach"]
            members = [m for m in members if m]
            key = (school, norm(name))
            if key in t["teams"] and members:
                mapping[school + "\u0000" + norm(name)] = "、".join(members)
                got += 1
        accepted += 1
        print("  %-30s <- %-24s 重合 %.0f%%  补 %d 队" % (c["name"][:28], leaf["key"], score * 100, got))

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    if os.path.exists(OUT):
        old = json.load(open(OUT, encoding="utf-8"))
        old.update(mapping)
        mapping = old
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(mapping, f, ensure_ascii=False, separators=(",", ":"))
    print("\n采用 %d 场，跳过 %d 场（匹配不上或只有占位日期）；共 %d 条队员记录 -> %s"
          % (accepted, skipped, len(mapping), OUT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
