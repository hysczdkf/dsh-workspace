"""Stage only the curated contests from a board-data checkout into raw/.

Why: xcpcio/board-data is ~200 MB and keeps every region/season. The site only
publishes the contests listed in scripts/targets.json, so CI clones upstream
shallowly and this script copies just those directories. That keeps
build_dataset.py working on the curated set instead of the whole upstream tree.

Usage:
    python scripts/stage_targets.py --src /path/to/board-data --dest raw
"""
import argparse
import json
import os
import shutil
import sys

FILES = ("config.json", "team.json", "run.json", "organizations.json")
GROUPS = ("icpc", "ccpc")


def locate(root, rel):
    """Accept either the repo root or its data/ directory as --src."""
    direct = os.path.join(root, rel)
    if os.path.isdir(direct):
        return direct
    if rel.startswith("data/"):
        alt = os.path.join(root, rel[len("data/"):])
        if os.path.isdir(alt):
            return alt
    return None


def discover(root):
    """List upstream contest dirs that carry run.json, grouped by season."""
    found = set()
    for group in GROUPS:
        gdir = locate(root, "data/" + group) or os.path.join(root, group)
        if not os.path.isdir(gdir):
            continue
        for season in sorted(os.listdir(gdir)):
            sdir = os.path.join(gdir, season)
            if not os.path.isdir(sdir):
                continue
            for contest in sorted(os.listdir(sdir)):
                cdir = os.path.join(sdir, contest)
                if os.path.isfile(os.path.join(cdir, "run.json")):
                    found.add("data/%s/%s/%s" % (group, season, contest))
    return found


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="board-data checkout (repo root or its data/)")
    ap.add_argument("--dest", default="raw")
    ap.add_argument("--targets", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "targets.json"))
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--allow-missing", action="store_true",
                    help="有赛站缺失时仍返回成功（默认返回 1，避免上游重构后静默缩水）")
    args = ap.parse_args()

    targets = json.load(open(args.targets, encoding="utf-8"))
    wanted = []
    for group in GROUPS:
        wanted.extend(targets.get(group, []))

    staged = 0
    copied = 0
    missing = []
    for rel in wanted:
        srcdir = locate(args.src, rel)
        if not srcdir:
            missing.append(rel + " (上游不存在)")
            continue
        destdir = os.path.join(args.dest, rel)
        os.makedirs(destdir, exist_ok=True)
        got = 0
        for name in FILES:
            src_file = os.path.join(srcdir, name)
            if os.path.isfile(src_file):
                shutil.copy2(src_file, os.path.join(destdir, name))
                got += 1
        copied += got
        if got >= 3:                      # config + team + run 是必需的
            staged += 1
        else:
            missing.append("%s (只有 %d 个文件)" % (rel, got))

    print("staged %d/%d contests, %d files -> %s"
          % (staged, len(wanted), copied, args.dest), flush=True)
    if missing:
        print("missing %d:" % len(missing), flush=True)
        for item in missing[:25]:
            print("  -", item, flush=True)

    # 上游有、targets 里没有的赛站：提示可新增的候选项
    upstream = discover(args.src)
    if upstream:
        extra = sorted(upstream - set(wanted))
        new = [p for p in extra if "warmup" not in p and "assets" not in p]
        if new and not args.quiet:
            print("\nupstream %d 个未收录赛站（已排除 warmup/assets），可按需加入 targets.json:"
                  % len(new), flush=True)
            for p in new[:40]:
                print("  +", p, flush=True)

    if staged < len(wanted) and not args.allow_missing:
        print("\nERROR: %d/%d 个赛站在上游找不到，拒绝继续（修复 targets.json 或加 --allow-missing）"
              % (len(wanted) - staged, len(wanted)), file=sys.stderr, flush=True)
        return 1
    return 0 if staged else 1


if __name__ == "__main__":
    sys.exit(main())
