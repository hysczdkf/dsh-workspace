"""Import RankLand (rl.algoux.cn) ranklists into the board-data layout.

Why this exists: xcpcio/board-data does not cover the 10th (2024) and 11th (2025)
CCPC 女生专场, while RankLand does. This script turns RankLand's `srk.json`
format into the same config/team/run trio the rest of the pipeline already
understands, writes it under scripts/extra/, and verifies that recomputing
solved/penalty from the synthesized runs reproduces RankLand's own score column.

Usage:
    python scripts/import_rankland.py                 # 抓取并写入 scripts/extra
    python scripts/import_rankland.py --check-only    # 只校验已有文件
"""
import argparse
import json
import os
import sys
import urllib.request
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# 需要补的赛事：RankLand uniqueKey -> (赛季目录, 场次目录)
TARGETS = {
    # 女生专场：上游只有 7th/8th/9th/12th，缺 10th、11th
    "ccpc2024ladies": ("10th", "girl"),
    "ccpc2025ladies": ("11th", "girl"),
    # CCPC 总决赛：上游缺 10th、11th
    "ccpc2024final": ("10th", "final"),
    "ccpc2025final": ("11th", "final"),
}

NON_PENALTY = {"CE", "?", "", None}


def fetch_page(key):
    url = "https://rl.algoux.cn/ranklist/" + key
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (dsh-agent)"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8")


def _unescape_js_string(text):
    """把 JS 字符串字面量里的转义还原成原始 JSON 文本。"""
    out = []
    i, n = 0, len(text)
    simple = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f",
              "\\": "\\", "'": "'", '"': '"', "/": "/", "`": "`"}
    while i < n:
        c = text[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        i += 1
        if i >= n:
            break
        e = text[i]
        if e in simple:
            out.append(simple[e])
            i += 1
        elif e == "u" and i + 4 < n:
            out.append(chr(int(text[i + 1:i + 5], 16)))
            i += 5
        elif e == "x" and i + 2 < n:
            out.append(chr(int(text[i + 1:i + 3], 16)))
            i += 3
        elif e == "\n":
            i += 1
        else:
            out.append(e)
            i += 1
    return "".join(out)


def _find_ranklist(node):
    """在 INITIAL_STATE 里递归找到含 type/rows 的榜单对象。"""
    if isinstance(node, dict):
        if node.get("type") == "general" and isinstance(node.get("rows"), list):
            return node
        for v in node.values():
            hit = _find_ranklist(v)
            if hit is not None:
                return hit
    elif isinstance(node, list):
        for v in node:
            hit = _find_ranklist(v)
            if hit is not None:
                return hit
    return None


def extract_json(html):
    """页面把 ranklist 内联成 window.__INITIAL_STATE__='<json 字符串>'。"""
    marker = "window.__INITIAL_STATE__="
    pos = html.find(marker)
    if pos >= 0:
        i = pos + len(marker)
        quote = html[i]
        i += 1
        start = i
        while i < len(html):
            if html[i] == "\\":
                i += 2
                continue
            if html[i] == quote:
                break
            i += 1
        raw = _unescape_js_string(html[start:i])
        try:
            hit = _find_ranklist(json.loads(raw))
            if hit is not None:
                return hit
        except ValueError:
            pass

    start = html.find('{"type":"general"')
    if start < 0:
        raise ValueError("找不到内联榜单 JSON")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(html)):
        c = html[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return json.loads(html[start:i + 1])
    raise ValueError("榜单 JSON 没有闭合")


def text_of(node, default=""):
    if isinstance(node, str):
        return node
    if isinstance(node, dict):
        texts = node.get("texts") or {}
        for k in ("zh-CN", "fallback"):
            v = node.get(k)
            if isinstance(v, str) and v:
                return v
        for v in texts.values():
            if v:
                return v
    return default


def iso_to_ms(value):
    from datetime import datetime
    dt = datetime.fromisoformat(value)
    return int(dt.timestamp() * 1000)


def medal_rule(srk):
    """返回 ('count', [g,s,b]) 或 ('ratio', [g,s,b])；没有则 None。"""
    for series in srk.get("series") or []:
        options = (series.get("rule") or {}).get("options") or {}
        for kind in ("count", "ratio"):
            value = (options.get(kind) or {}).get("value")
            if isinstance(value, list) and len(value) >= 3:
                return kind, value[:3]
    return None


def medal_of(srk, official_count):
    rule = medal_rule(srk)
    if not rule:
        return None
    kind, value = rule
    if kind == "ratio":
        import math
        counts = [int(math.ceil(official_count * v)) for v in value]
    else:
        counts = [int(v) for v in value]
    return {"official": {"gold": counts[0], "silver": counts[1], "bronze": counts[2]}}


def strip_school_prefix(team_name, school):
    """RankLand 的队名常带「学校-」前缀，和学校列重复，这里去掉。"""
    if not school or not team_name.startswith(school):
        return team_name
    rest = team_name[len(school):].lstrip("-—· 　")
    return rest or team_name


def convert(srk, out_dir):
    contest = srk["contest"]
    title = text_of(contest.get("title"))
    problems = srk.get("problems") or []
    aliases = [p.get("alias") or p.get("title") for p in problems]

    penalty_min = 20
    for k, v in ((srk.get("sorter") or {}).get("config") or {}).items():
        if k == "penalty" and isinstance(v, list) and v:
            penalty_min = int(v[0])

    config = {
        "contest_name": title,
        "start_time": iso_to_ms(contest["startAt"]),
        "penalty": penalty_min * 60,
        "problem_quantity": len(problems),
        "problems": [{"id": a, "label": a} for a in aliases],
    }

    teams, runs = [], []
    for row in srk.get("rows") or []:
        user = row.get("user") or {}
        members = [m.get("name") for m in (user.get("teamMembers") or [])
                   if m.get("name") and m.get("role") != "coach"]
        school = text_of(user.get("organization"))
        name = strip_school_prefix(text_of(user.get("name")), school)
        official = bool(user.get("official"))
        tid = str(user.get("id") or name)
        teams.append({
            "id": tid,
            "name": name,
            "organization": school,
            "members": [{"name": m} for m in members],
            "group": ["official"] if official else ["unofficial"],
        })

        for idx, status in enumerate(row.get("statuses") or []):
            if idx >= len(aliases):
                break
            result = status.get("result")
            if result not in ("AC", "FB"):
                continue                          # 未通过的题不计罚时
            tries = int(status.get("tries") or 1)
            t = status.get("time")
            seconds = int(t[0]) if isinstance(t, list) and t else 0
            # solutions 明细可能被截断，用 tries 还原「通过前的错误次数」
            for _ in range(max(0, tries - 1)):
                runs.append({"team_id": tid, "problem_id": aliases[idx],
                             "status": "WA", "timestamp": 0})
            runs.append({"team_id": tid, "problem_id": aliases[idx],
                         "status": "ACCEPTED", "timestamp": seconds})

    config["medal"] = medal_of(srk, sum(1 for t in teams if t["group"] == ["official"]))

    os.makedirs(out_dir, exist_ok=True)
    for name, payload in (("config.json", config), ("team.json", teams), ("run.json", runs)):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    return config, teams, runs


def verify(srk, config, teams, runs):
    """用与 build_dataset 相同的规则重算，必须和 RankLand 的 score 一致。"""
    penalty_minutes = config["penalty"] // 60
    per_team = defaultdict(lambda: {"solved": set(), "penalty": 0, "wrong": defaultdict(int)})
    for run in runs:
        st = per_team[run["team_id"]]
        pid = run["problem_id"]
        if pid in st["solved"]:
            continue
        if run["status"] == "ACCEPTED":
            st["solved"].add(pid)
            st["penalty"] += run["timestamp"] // 60 + st["wrong"][pid] * penalty_minutes
        else:
            st["wrong"][pid] += 1

    bad = 0
    for row, team in zip(srk.get("rows") or [], teams):
        st = per_team[team["id"]]
        solved = len(st["solved"])
        penalty = st["penalty"]
        want = row.get("score") or {}
        ws, wp = want.get("value"), (want.get("time") or [None])[0]
        if solved != ws or (wp is not None and penalty != wp):
            bad += 1
            if bad <= 5:
                print("  MISMATCH %s: 重算 %d题/%d分, RankLand %s题/%s分"
                      % (team["name"], solved, penalty, ws, wp))
    return bad


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "extra"))
    ap.add_argument("--check-only", action="store_true")
    ap.add_argument("--keys", nargs="*", default=None)
    args = ap.parse_args()

    keys = args.keys or list(TARGETS)
    failures = 0
    for key in keys:
        season, contest = TARGETS[key]
        out_dir = os.path.join(args.out, "data", "ccpc", season, contest)
        if args.check_only:
            cfg = json.load(open(os.path.join(out_dir, "config.json"), encoding="utf-8"))
            teams = json.load(open(os.path.join(out_dir, "team.json"), encoding="utf-8"))
            runs = json.load(open(os.path.join(out_dir, "run.json"), encoding="utf-8"))
            srk = None
        else:
            try:
                srk = extract_json(fetch_page(key))
            except Exception as exc:
                print("抓取 %s 失败: %s" % (key, exc), file=sys.stderr)
                failures += 1
                continue
            cfg, teams, runs = convert(srk, out_dir)
            print("%s -> %s" % (key, out_dir))
        if srk is not None:
            bad = verify(srk, cfg, teams, runs)
            failures += bad
            print("  %s：%d 队 / %d 题 / %d 条提交 / 奖牌 %s / 校验不一致 %d"
                  % (cfg["contest_name"], len(teams), cfg["problem_quantity"], len(runs),
                     cfg["medal"], bad))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
