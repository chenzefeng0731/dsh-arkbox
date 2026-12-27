#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""干员头像本地缓存与内联（纯标准库）。

海报无头浏览器截图前，先把缺失头像并发拉到 ~/.arkbox/cache/avatars/，
再把 HTML 里的公开 CDN 头像地址替换为 data:image/png;base64,...：
- 国内网络不等 GitHub 超时、不触发 onerror 异步切换，截图不再出现空白头像；
- 分享产物不依赖外部头像可用性，离线打开 HTML 也能看到头像。
"""

import base64
import concurrent.futures
import os
import re
import tempfile
import urllib.request

AVATAR_DIR = os.path.expanduser("~/.arkbox/cache/avatars")
AVATAR_URLS = [
    "https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/{cid}.png",
    "https://cdn.jsdelivr.net/gh/yuanyan3060/ArknightsGameResource@main/avatar/{cid}.png",
]
_CDN_RE = re.compile(
    r"https://(?:raw\.githubusercontent\.com/yuanyan3060/ArknightsGameResource/main"
    r"|cdn\.jsdelivr\.net/gh/yuanyan3060/ArknightsGameResource@main)/avatar/(char_[a-z0-9_]+)\.png"
)
_VALID_CID = re.compile(r"^char_[a-z0-9_]{1,64}$")


def _fetch_one(cid, timeout=8):
    if not _VALID_CID.match(cid or ""):
        return cid, False
    path = os.path.join(AVATAR_DIR, cid + ".png")
    if os.path.isfile(path) and os.path.getsize(path) > 0:
        return cid, True
    for tpl in AVATAR_URLS:
        try:
            req = urllib.request.Request(tpl.format(cid=cid), headers={"User-Agent": "arkbox/0.7"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                ctype = resp.headers.get("content-type") or ""
                if "image" not in ctype:
                    continue
                data = resp.read(1024 * 1024 + 1)
            if not data.startswith(b"\x89PNG") or len(data) > 1024 * 1024:
                continue
            os.makedirs(AVATAR_DIR, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=AVATAR_DIR, prefix=".av-", suffix=".tmp")
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
                os.replace(tmp, path)
            except BaseException:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise
            return cid, True
        except Exception:
            continue
    return cid, False


def ensure_avatars(char_ids, timeout=8):
    """并发补齐缺失头像（单个失败不阻断，最多等待 20 秒）。"""
    ids = sorted({c for c in char_ids if c and _VALID_CID.match(str(c))})
    missing = [c for c in ids if not (os.path.isfile(os.path.join(AVATAR_DIR, c + ".png"))
                                      and os.path.getsize(os.path.join(AVATAR_DIR, c + ".png")) > 0)]
    if not missing:
        return
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda c: _fetch_one(c, timeout=timeout), missing, timeout=20))
    except Exception:
        pass


def data_uri(cid):
    if not cid or not _VALID_CID.match(str(cid)):
        return None
    path = os.path.join(AVATAR_DIR, cid + ".png")
    try:
        if os.path.isfile(path) and os.path.getsize(path) > 0:
            with open(path, "rb") as f:
                return "data:image/png;base64," + base64.b64encode(f.read()).decode("ascii")
    except OSError:
        pass
    return None


def inline_html_avatars(html_text):
    """把 HTML 中已缓存的 CDN 头像替换为 base64 data URI；未缓存的保留原 CDN 兜底。"""
    def repl(m):
        uri = data_uri(m.group(1))
        return uri if uri else m.group(0)

    return _CDN_RE.sub(repl, html_text)
