#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主线 → 插件 core/ 单向同步（arknights-arkbox 只读，永不回写）。

把主线 skill/arkbox 的 Python 核心与资产复制进本仓库 core/，并写
core/MANIFEST.json（源 commit、时间、文件清单 + sha256）。
幂等：重复运行结果一致；主线删文件时同步删除 core/ 里「上次由本脚本
写入」的文件；core/ 中本脚本不认识的手写文件一律不碰。

用法：python3 tools/sync_core.py --src ../arknights-arkbox
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

COPIED = [
    # (主线相对路径, core 相对路径)
    ("skill/arkbox/scripts", "scripts"),
    ("skill/arkbox/assets/terra_silhouette.paths", "assets/terra_silhouette.paths"),
]

MANIFEST = "MANIFEST.json"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def git_commit(src):
    try:
        out = subprocess.run(
            ["git", "-C", src, "rev-parse", "HEAD"],
            capture_output=True, text=True, timeout=15,
        )
        commit = out.stdout.strip()
        return commit or None
    except Exception:
        return None


def write_atomic(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".sync-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def collect(src_root, rel):
    """列出一个源（文件或目录）下所有相对路径。"""
    base = os.path.join(src_root, rel)
    if os.path.isfile(base):
        return [rel]
    out = []
    for dirpath, _dirnames, filenames in os.walk(base):
        for name in sorted(filenames):
            if name.startswith(".") or name == "__pycache__":
                continue
            full = os.path.join(dirpath, name)
            out.append(os.path.relpath(full, src_root))
    return out


def main():
    ap = argparse.ArgumentParser(description="同步主线 skill/arkbox → core/")
    ap.add_argument("--src", default=os.path.join("..", "arknights-arkbox"),
                    help="主线仓库路径（只读）")
    ap.add_argument("--dest", default=os.path.join(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))), "core"), help="core 输出目录")
    args = ap.parse_args()

    src_root = os.path.abspath(args.src)
    dest_root = os.path.abspath(args.dest)
    if not os.path.isdir(os.path.join(src_root, "skill", "arkbox")):
        sys.exit(f"主线仓库不存在或结构不符：{src_root}")

    wanted = {}  # core 相对路径 -> 主线相对路径
    for s_rel, d_rel in COPIED:
        for p in collect(src_root, s_rel):
            if os.path.isdir(os.path.join(src_root, s_rel)):
                wanted[os.path.join(d_rel, os.path.relpath(p, s_rel))] = p
            else:
                wanted[d_rel] = p

    manifest_path = os.path.join(dest_root, MANIFEST)
    prev = {}
    if os.path.isfile(manifest_path):
        try:
            prev = {f["path"]: f for f in
                    json.load(open(manifest_path, encoding="utf-8")).get("files", [])}
        except Exception:
            prev = {}

    copied, removed, changed = [], [], []
    for d_rel, s_rel in sorted(wanted.items()):
        s_full, d_full = os.path.join(src_root, s_rel), os.path.join(dest_root, d_rel)
        digest = sha256(s_full)
        old = prev.get(d_rel)
        os.makedirs(os.path.dirname(d_full), exist_ok=True)
        if old and old.get("sha256") == digest and os.path.isfile(d_full):
            copied.append(d_rel)  # 未变化，跳过写入
            continue
        shutil.copyfile(s_full, d_full)
        (changed if old else copied).append(d_rel)
    # 主线已删除的文件：只删「上次清单里登记过」的
    for d_rel in sorted(set(prev) - set(wanted)):
        d_full = os.path.join(dest_root, d_rel)
        if os.path.isfile(d_full) and sha256(d_full) == prev[d_rel].get("sha256"):
            os.unlink(d_full)
            removed.append(d_rel)

    files = []
    for d_rel in sorted(wanted):
        full = os.path.join(dest_root, d_rel)
        files.append({"path": d_rel, "sha256": sha256(full),
                      "bytes": os.path.getsize(full)})

    manifest = {
        "source": "arknights-arkbox",
        "source_commit": git_commit(src_root),
        "synced_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
        "files": files,
    }
    write_atomic(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2))
    print(f"sync_core: {len(changed)} 更新 / {len(removed)} 删除 / "
          f"{len(files)} 总计 → {dest_root}")
    print(f"source_commit: {manifest['source_commit']}")


if __name__ == "__main__":
    main()
