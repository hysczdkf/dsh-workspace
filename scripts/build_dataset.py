"""Aggregate raw contest JSON (xcpcio board-data) into a lazy-loadable dataset.

Input : raw/data/<group>/<season>/<contest>/{config,team,run,organizations}.json
Output:
  docs/data/index.json          比赛列表、学校汇总、赛季索引
  docs/data/rows-<season>.json  该赛季的全部参赛记录（学校用索引引用）
  docs/data/careers-<shard>.json 队伍生涯（按学校分片，点开队伍时才加载对应分片）

Ranking follows ICPC rules: solved desc, penalty asc.
Penalty per solved problem = minutes to first AC + 20 * wrong tries before AC.
"""
import argparse
import json
import os
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def text_of(node, default=""):
    """xcpcio stores i18n text as {fallback_lang, texts:{lang: str}}."""
    if node is None:
        return default
    if isinstance(node, str):
        return node
    if isinstance(node, dict):
        texts = node.get("texts") or {}
        fallback = node.get("fallback_lang")
        if fallback and texts.get(fallback):
            return texts[fallback]
        for key in ("zh-CN", "en", "en-US"):
            if texts.get(key):
                return texts[key]
        for value in texts.values():
            if value:
                return value
    return default


def name_of_person(person):
    if isinstance(person, dict):
        return text_of(person.get("name")).strip()
    return text_of(person).strip()


SEAT_PREFIX = re.compile(r"^(?:.*?)\(([A-Z]\d{2})\)(.+)$")


def clean_school(name):
    """上游部分老赛站把「队名(座位号)」写进了 organization 字段。

    例如 BOMB(E23)首都师范大学、SKD-31347(C09)山东科技大学，
    只保留座位号后面的学校名；正常带括号的校名（如 ... (Wuhan)）不受影响。
    """
    m = SEAT_PREFIX.match(name or "")
    if m:
        tail = m.group(2).strip()
        if tail:
            return tail
    return name


ORDINAL = re.compile(r"^(\d+)(st|nd|rd|th)$")


def ts_seconds(value):
    """上游 start_time 混用秒与毫秒（46th 用秒，49th/50th 用毫秒）。"""
    if not value:
        return 0.0
    value = float(value)
    return value / 1000.0 if value > 1e11 else value


def season_year(group, season, parsed):
    """赛季按起始年份命名。

    一个赛季通常跨两个自然年（区域赛在秋季，总决赛在次年春季），所以取该赛季
    最早一场比赛的年份作为赛季名。ICPC 和 CCPC 同一年的赛事会归入同一个赛季。
    """
    years = [datetime.fromtimestamp(ts_seconds(e["date"]), timezone.utc).year
             for e in parsed if e["date"]]
    if years:
        return min(years)
    # 兜底：目录名本身就是年份，或是届次（ICPC 34th = 2009，CCPC 7th = 2021）
    m = re.match(r"^(\d{4})$", season)
    if m:
        return int(season)
    m = ORDINAL.match(season)
    if m:
        n = int(m.group(1))
        return 1975 + n if group == "icpc" else 2014 + n
    return 0


def parse_medal(config):
    """上游 config.medal 给出各档奖牌的累计名次（如 金30 银60 铜90）。

    也可能只有 unofficial/其它分组，取 official 优先。
    """
    medal = config.get("medal")
    if isinstance(medal, dict):
        medal = medal.get("official") or medal.get("all")
    if isinstance(medal, dict):
        try:
            return [int(medal.get("gold", 0)), int(medal.get("silver", 0)), int(medal.get("bronze", 0))]
        except (TypeError, ValueError):
            return None
    if isinstance(medal, (list, tuple)) and len(medal) >= 3:
        try:
            return [int(medal[0]), int(medal[1]), int(medal[2])]
        except (TypeError, ValueError):
            return None
    return None


CAREER_SHARDS = 16

MEMBERS = {}          # (学校 \0 归一队名) -> "队员1、队员2"，来自 backfill_members.py


def norm_member_name(name):
    """与 backfill_members.norm 一致的队名归一化。"""
    return re.sub(r"[\s\-—–·・_]+", "", str(name or "")).lower()


def stable_hash(text):
    """与前端保持一致的 32 位哈希，用来把队伍生涯按学校分片。"""
    h = 0
    for ch in text:
        h = (h * 31 + ord(ch)) & 0xFFFFFFFF
    return h


def looks_placeholder(date):
    """上游部分赛站缺开始时间，用 9 月 1 日占位。"""
    if not date:
        return True
    dt = datetime.fromtimestamp(ts_seconds(date), timezone.utc)
    return dt.month == 9 and dt.day == 1


def contest_signature(entry):
    """用「学校|队名」集合识别同一场比赛：上游把部分赛事复制到了多个目录。"""
    sig = set()
    for item in entry["scored"]:
        team = item["team"]
        school = text_of(team.get("organization"))
        if not school:
            school = entry["org_map"].get(str(team.get("organization_id")), "")
        school = clean_school(school)
        tname = text_of(team.get("name")).strip()
        if school and tname:
            sig.add(school + "|" + tname)
    return tuple(sorted(sig))


def entry_score(item):
    """重复赛事里挑更可信的一份：有明确届次 > 有真实日期 > ICPC > 名字更完整。"""
    entry = item["entry"]
    return (
        1 if re.search(r"第\s*\d+\s*届", entry["name"]) else 0,
        0 if looks_placeholder(entry["date"]) else 1,
        1 if item["group"] == "icpc" else 0,
        -len(entry["name"]),
    )


def scan_tree(root, pending, min_teams):
    """扫描一个 raw 根目录（data/<group>/<season>/<contest>），把赛事收集进 pending。"""
    for group in ("icpc", "ccpc"):
        gdir = os.path.join(root, group)
        if not os.path.isdir(gdir):
            continue
        for season in sorted(os.listdir(gdir)):
            sdir = os.path.join(gdir, season)
            if not os.path.isdir(sdir):
                continue
            parsed = []          # 先收集，算完赛季年份再统一写入
            for contest in sorted(os.listdir(sdir)):
                cdir = os.path.join(sdir, contest)
                need = [os.path.join(cdir, f) for f in ("config.json", "team.json", "run.json")]
                if not all(os.path.exists(p) for p in need):
                    continue
                try:
                    config = json.load(open(need[0], encoding="utf-8"))
                    teams = json.load(open(need[1], encoding="utf-8"))
                    runs = json.load(open(need[2], encoding="utf-8"))
                except (ValueError, OSError) as exc:
                    print("skip %s: %s" % (cdir, exc), file=sys.stderr)
                    continue

                if len(teams) < min_teams:
                    continue
                # 世界总决赛的学校字段上游普遍缺失，且不属于「中国赛区」范围
                if "world-finals" in contest:
                    continue

                # 新赛站把学校名放在独立的 organizations.json，用 organization_id 关联
                org_map = {}
                org_file = os.path.join(cdir, "organizations.json")
                if os.path.exists(org_file):
                    try:
                        for org in json.load(open(org_file, encoding="utf-8")):
                            org_map[str(org.get("id"))] = text_of(org.get("name"))
                    except (ValueError, OSError):
                        pass

                penalty_seconds = int(config.get("penalty", 1200) or 1200)
                problems = config.get("problems") or []

                # 时间戳单位不随 config 走：46th 用秒，49th/50th 用毫秒，
                # 用最大值判断（一场比赛不可能超过 86400 秒）
                max_ts = max([(r.get("timestamp") or 0) for r in runs], default=0)
                ts_in_ms = max_ts > 86400

                per_team = defaultdict(lambda: {"solved": set(), "penalty": 0, "wrong": defaultdict(int)})
                for run in runs:
                    tid = str(run.get("team_id"))
                    pid = str(run.get("problem_id"))
                    state = per_team[tid]
                    if pid in state["solved"]:
                        continue
                    status = (run.get("status") or "").upper()
                    if status in ("ACCEPTED", "AC", "CORRECT"):
                        state["solved"].add(pid)
                        ts = run.get("timestamp") or 0
                        minutes = ts // 60000 if ts_in_ms else ts // 60
                        state["penalty"] += minutes + state["wrong"][pid] * (penalty_seconds // 60)
                    else:
                        state["wrong"][pid] += 1

                scored = []
                for team in teams:
                    tid = str(team.get("id") or team.get("team_id") or "")
                    st = per_team.get(tid, {"solved": set(), "penalty": 0})
                    groups = team.get("group") or []
                    official = ("official" in groups) or not groups
                    if team.get("unofficial"):
                        official = False
                    scored.append({
                        "team": team,
                        "solved": len(st["solved"]),
                        "penalty": st["penalty"],
                        "official": official,
                    })

                scored.sort(key=lambda x: (-x["solved"], x["penalty"]))
                entry = {
                    "dir": contest,
                    "org_map": org_map,
                    "scored": scored,
                    "name": text_of(config.get("contest_name")) or contest,
                    "date": config.get("start_time") or 0,
                    "problems": len(problems),
                    "women": "girl" in contest.lower(),
                    "medal": parse_medal(config),
                }
                entry["sig"] = contest_signature(entry)
                parsed.append(entry)

            if not parsed:
                continue
            # 年份在收集完全部数据源后按「组+赛季目录」统一计算，见 main()
            for entry in parsed:
                pending.append({"group": group, "season": season, "entry": entry})

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default=os.path.join(ROOT, "raw"))
    ap.add_argument("--out", default=os.path.join(ROOT, "docs", "data"))
    ap.add_argument("--min-teams", type=int, default=8)
    ap.add_argument("--force", action="store_true",
                    help="允许比赛场次比现有 index.json 减少超过 10%%（默认拒绝，防上游重构导致数据缩水）")
    ap.add_argument("--extra", default=os.path.join(HERE, "extra"),
                    help="补充数据目录（上游没有的赛事，如 RankLand 导入的女生赛），结构与 raw 相同")
    args = ap.parse_args()

    members_path = os.path.join(args.extra, "members.json") if args.extra else ""
    if members_path and os.path.isfile(members_path):
        with open(members_path, encoding="utf-8") as f:
            MEMBERS.update(json.load(f))
        print("member backfill: %d rows" % len(MEMBERS), flush=True)

    raw_root = args.raw
    nested = os.path.join(raw_root, "data")
    if os.path.isdir(nested):
        raw_root = nested

    contests = []
    rows = []                       # [cidx, rank, solved, penalty, school_idx, team, members, official]
    school_index = {}               # name -> idx
    school_list = []
    career_hist = defaultdict(list)  # (school, team) -> [[cidx, rank, solved, penalty]]
    season_rows = defaultdict(list)  # season_key (年份) -> rows

    def emit_contest(group, season, entry, year):
        """把一场比赛写进 contests / rows / season_rows / career_hist。"""
        cidx = len(contests)
        contests.append({
            "id": "%s/%s/%s" % (group, season, entry["dir"]),
            "group": group,
            "season": str(year),
            "key": str(year),
            "name": entry["name"],
            "date": entry["date"],
            "problems": entry["problems"],
            "teams": len(entry["scored"]),
            "official": sum(1 for x in entry["scored"] if x["official"]),
            "medal": entry["medal"],
            "women": entry["women"],
        })

        rank = 0
        prev = None
        for pos, item in enumerate(entry["scored"], 1):
            key = (-item["solved"], item["penalty"])
            if key != prev:
                rank = pos
                prev = key
            team = item["team"]
            members = [name_of_person(m) for m in (team.get("members") or [])]
            members = [m for m in members if m]
            school = text_of(team.get("organization"))
            if not school:
                school = entry["org_map"].get(str(team.get("organization_id")), "")
            school = clean_school(school)
            tname = text_of(team.get("name")).strip()
            if not school or not tname:
                continue  # 上游缺学校/队名的记录会直接丢弃，不污染统计
            if not members:
                # 上游多数老赛站没有 members 字段，用 RankLand 回填的映射补
                filled = MEMBERS.get(school + "\u0000" + norm_member_name(tname))
                if filled:
                    members = [m for m in filled.split("、") if m]

            si = school_index.get(school)
            if si is None:
                si = len(school_list)
                school_index[school] = si
                school_list.append([school, 0, set(), None])

            rec = [cidx, rank, item["solved"], item["penalty"],
                   si, tname, "、".join(members), 1 if item["official"] else 0]
            rows.append(rec)
            season_rows[str(year)].append(rec)
            career_hist[(school, tname)].append([cidx, rank, item["solved"], item["penalty"]])

    pending = []        # 先收集所有赛事，去重后再写入

    roots = [raw_root]
    extra_root = args.extra
    if extra_root:
        nested_extra = os.path.join(extra_root, "data")
        roots.append(nested_extra if os.path.isdir(nested_extra) else extra_root)

    seen_roots = set()
    for root in roots:
        key = os.path.abspath(root)
        if key in seen_roots or not os.path.isdir(root):
            continue
        seen_roots.add(key)
        scan_tree(root, pending, args.min_teams)

    # 同一「组+赛季目录」可能横跨 raw 与 extra 两个数据源（例如 10th 的总决赛
    # 只在 RankLand 有），年份必须合并后统一计算，否则会被拆进下一个赛季。
    by_season = defaultdict(list)
    for item in pending:
        by_season[(item["group"], item["season"])].append(item)
    for (group, season), items in by_season.items():
        year = season_year(group, season, [i["entry"] for i in items])
        for item in items:
            item["year"] = year

    # --- 去重：上游把同一场比赛复制到多个目录，且常有「子集版」---
    # 用队伍集合的重合度判定（同一事件有 90% 以上重合即视为重复），
    # 同一簇里保留队伍最全的那份。
    clusters = []
    for item in pending:
        sig = set(item["entry"]["sig"])
        if len(sig) < 8:
            clusters.append({"sig": sig, "items": [item]})
            continue
        hit = None
        for cl in clusters:
            rep = cl["sig"]
            if len(rep) < 8:
                continue
            if len(sig & rep) >= 0.9 * min(len(sig), len(rep)):
                hit = cl
                break
        if hit is None:
            clusters.append({"sig": sig, "items": [item]})
        else:
            hit["items"].append(item)

    kept, dropped = [], []
    for cl in clusters:
        winner = max(cl["items"], key=lambda x: (len(x["entry"]["sig"]), entry_score(x)))
        kept.append(winner)
        for item in cl["items"]:
            if item is not winner:
                dropped.append((item, winner))

    if dropped:
        print("duplicate contests dropped: %d" % len(dropped), flush=True)
        for item, winner in dropped:
            print("  - %s  [%s]  (保留: %s)" % (
                item["entry"]["name"], item["entry"]["dir"], winner["entry"]["name"]), flush=True)

    for item in sorted(kept, key=pending.index):
        emit_contest(item["group"], item["season"], item["entry"], item["year"])

    # --- school aggregation (rows already reference schools by index) ---
    for rec in rows:
        entry = school_list[rec[4]]
        entry[1] += 1                      # appearances
        entry[2].add(rec[5])               # distinct teams
        if entry[3] is None or rec[1] < entry[3]:
            entry[3] = rec[1]              # best rank

    # --- 学校按出场次数重排：必须先算出「旧下标 -> 新下标」的映射，
    #     并把 rows / people 里引用学校的下标一起改掉，否则学校和队伍会整体错位。
    order = sorted(range(len(school_list)),
                   key=lambda i: (-school_list[i][1], school_list[i][0]))
    newpos = [0] * len(school_list)
    for pos, old in enumerate(order):
        newpos[old] = pos
    for rec in rows:
        rec[4] = newpos[rec[4]]

    schools_out = [[school_list[i][0], school_list[i][1],
                    len(school_list[i][2]), school_list[i][3]] for i in order]

    # --- 选手索引：姓名 -> 学校 -> 参赛记录 ---
    # 同名不同校视为不同的人，同名同校合并为同一人
    people = defaultdict(lambda: defaultdict(list))
    for rec in rows:
        cidx, rank, solved, si, team, members = rec[0], rec[1], rec[2], rec[4], rec[5], rec[6]
        for person in members.split("、"):
            person = person.strip()
            if person:
                people[person][si].append([cidx, rank, solved, team])

    shards = defaultdict(dict)
    for person, schools in people.items():
        bucket = ord(person[0]) % 16
        shards[bucket][person] = [[si, hist] for si, hist in schools.items()]

    people_count = len(people)
    people_conflicts = sum(1 for _, schools in people.items() if len(schools) > 1)

    seasons_out = []
    for key, recs in season_rows.items():
        label = next(c["season"] for c in contests if c["key"] == key)
        seasons_out.append({
            "key": key,
            "label": label,
            "rows": len(recs),
            "contests": len({r[0] for r in recs}),
        })
    seasons_out.sort(key=lambda s: -max([ts_seconds(c["date"]) for c in contests if c["key"] == s["key"]] or [0]))

    index = {
        # 每次构建的唯一标记：前端用它给 data/*.json 加 ?v=，避免浏览器缓存
        # 旧的 rows/index 混用（学校下标变化时尤其重要）
        "generated": datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S"),
        "contests": contests,
        "schools": schools_out,
        "seasons": seasons_out,
        "counts": {
            "contests": len(contests),
            "rows": len(rows),
            "schools": len(schools_out),
            "teams": len(career_hist),
            "people": people_count,
            "people_conflicts": people_conflicts,
            "women_contests": sum(1 for c in contests if c["women"]),
        },
    }

    careers_out = []
    for (school, tname), hist in career_hist.items():
        hist.sort(key=lambda h: -h[0])
        careers_out.append([school, tname, len(hist), min(h[1] for h in hist),
                            sum(h[2] for h in hist), hist])
    careers_out.sort(key=lambda c: (-c[2], -c[4]))

    # 护栏：上游重构目录时，之前会「静默成功」但场次大幅缩水，这里直接拒绝写入。
    prev_path = os.path.join(args.out, "index.json")
    if os.path.exists(prev_path) and not args.force:
        try:
            prev = json.load(open(prev_path, encoding="utf-8"))
            prev_n = int(prev.get("counts", {}).get("contests", 0) or 0)
        except (ValueError, OSError):
            prev_n = 0
        if prev_n and len(contests) < prev_n * 0.9:
            print("REFUSING: contests %d -> %d (-%.0f%%)，上游可能重构了目录，"
                  "请检查 scripts/targets.json；确认无误可加 --force"
                  % (prev_n, len(contests), 100.0 * (prev_n - len(contests)) / prev_n),
                  file=sys.stderr)
            return 2

    os.makedirs(args.out, exist_ok=True)
    # 赛季重命名后旧的 rows-<旧赛季>.json 会残留，先清掉不再生成的那些
    for name in os.listdir(args.out):
        if name.startswith("rows-") and name.endswith(".json") and name[5:-5] not in season_rows:
            os.remove(os.path.join(args.out, name))
    legacy_careers = os.path.join(args.out, "careers.json")
    if os.path.exists(legacy_careers):
        os.remove(legacy_careers)          # 改成分片存储后不再需要整份文件
    with open(os.path.join(args.out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, separators=(",", ":"))
    for key, recs in season_rows.items():
        with open(os.path.join(args.out, "rows-%s.json" % key), "w", encoding="utf-8") as f:
            json.dump(recs, f, ensure_ascii=False, separators=(",", ":"))
    # 队伍生涯按学校分片：点开某支队伍 / 某所学校时只需取一个分片
    career_buckets = defaultdict(list)
    for item in careers_out:
        career_buckets[stable_hash(item[0]) % CAREER_SHARDS].append(item)
    career_files = []
    for bucket in range(CAREER_SHARDS):
        fname = "careers-%02d.json" % bucket
        with open(os.path.join(args.out, fname), "w", encoding="utf-8") as f:
            json.dump(career_buckets.get(bucket, []), f, ensure_ascii=False, separators=(",", ":"))
        career_files.append((fname, os.path.getsize(os.path.join(args.out, fname))))
    for bucket, payload in shards.items():
        with open(os.path.join(args.out, "people-%02d.json" % bucket), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    print("contests: %d  rows: %d  schools: %d  teams: %d  people: %d（同名跨校 %d）"
          % (index["counts"]["contests"], index["counts"]["rows"],
             index["counts"]["schools"], index["counts"]["teams"],
             people_count, people_conflicts))
    print("women contests:", index["counts"]["women_contests"])
    shown = [("index.json", os.path.getsize(os.path.join(args.out, "index.json")))]
    shown += career_files
    shown += [("rows-%s.json" % k, os.path.getsize(os.path.join(args.out, "rows-%s.json" % k)))
              for k in season_rows]
    shown += [("people-%02d.json" % b, os.path.getsize(os.path.join(args.out, "people-%02d.json" % b)))
              for b in shards]
    for name, size in shown:
        print("  %-26s %7.1f KB" % (name, size / 1024))
    return 0


if __name__ == "__main__":
    sys.exit(main())
