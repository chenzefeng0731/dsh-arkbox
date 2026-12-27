#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ArkBox DSH 插件 · 面板数据助手（插件侧，非主线文件）。

只输出派生状态与统计，绝不输出凭证内容 / UID / token。
core/scripts 需在 sys.path（由调用方注入 PYTHONPATH）。

子命令：
  status       纯离线：本地凭证存在性 + 档案覆盖区间（绝不发网络请求，断网不踢人）
  check-auth   在线健康检查（短超时）：区分凭证失效与网络不可达
  terra        联网：拉取干员持有 → build_terra → 供面板图鉴页渲染
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
CORE = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                     "..", "core", "scripts"))
if CORE not in sys.path:
    sys.path.insert(0, CORE)

ARKBOX = os.path.expanduser("~/.arkbox")
CRED = os.path.join(ARKBOX, "credentials.json")
TERRA_CACHE = os.path.join(ARKBOX, "cache", "dsh_terra.json")

for _stdio in (sys.stdout, sys.stderr):
    try:
        _stdio.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".dsh-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _cred_summary():
    """只取展示层最小字段；凭证文件本身永不经路由伺服。

    纯本地读取，不做在线请求：healthy 缺省表示未在线核验（面板保持打开），
    只有明确的凭证失效才由 check-auth / 同步失败路径标记 healthy=False。
    """
    if not os.path.isfile(CRED):
        return {"logged_in": False}
    try:
        with open(CRED, encoding="utf-8") as f:
            c = json.load(f)
    except Exception:
        return {"logged_in": False, "broken": True}
    if not c.get("hg_token") or not c.get("cred"):
        return {"logged_in": False, "broken": True}
    nick = c.get("nick_name") or "博士"
    if str(nick) == str(c.get("uid")):
        nick = "博士"
    out = {"logged_in": True, "nick": nick, "saved_at": c.get("saved_at") or ""}
    try:
        with open(CRED + ".health.json", encoding="utf-8") as hf:
            h = json.load(hf)
        if h.get("broken") is True:
            out["healthy"] = False
    except (OSError, json.JSONDecodeError):
        pass
    return out


def _check_auth_online():
    """短超时在线核验：网络错误不算凭证失效，避免弱网/断网误踢用户。"""
    base = _cred_summary()
    if not base.get("logged_in"):
        return base
    try:
        from skland_core import load_creds, ensure_auth
    except Exception as e:
        return {**base, "healthy": None, "detail": str(e)}
    try:
        creds = load_creds()
        ensure_auth(creds, uid=creds.get("uid"))
        _write_json(CRED + ".health.json", {"broken": False})
        return {**base, "healthy": True}
    except Exception as e:
        msg = str(e)
        # 网络层失败（超时/断网/DNS）不代表凭证失效
        network_fail = msg.startswith("网络请求失败") or isinstance(e, (TimeoutError, OSError))
        broken = not network_fail
        _write_json(CRED + ".health.json", {"broken": broken, "reason": msg[:120]})
        return {**base, "healthy": False if broken else None, "detail": msg[:120]}


def _archive():
    try:
        import ark_archive
    except Exception as e:
        return {"error": f"ark_archive 不可用: {e}"}
    try:
        from skland_core import load_creds
        creds = load_creds(required=False) or {}
        uid = creds.get("uid")
    except Exception:
        uid = None
    if not uid:
        root = os.path.join(ARKBOX, "archive")
        try:
            dirs = [d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d))]
        except OSError:
            dirs = []
        uid = dirs[0] if dirs else None
    if not uid:
        return None
    try:
        recs = ark_archive.load(uid)
        meta = ark_archive._read_meta(uid) or {}
    except Exception as e:
        return {"error": f"档案读取失败: {e}"}
    cov = ark_archive.coverage_report(recs)
    return {
        "total": cov["count"], "earliest": cov["earliest"], "latest": cov["latest"],
        "status": cov["status"], "label": cov["label"], "line": cov["line"],
        "failed_pools": cov["failed_pools"], "truncated_pools": cov["truncated_pools"],
        "updated_at": meta.get("updated_at") or "",
    }


def cmd_status():
    json.dump({"auth": _cred_summary(), "archive": _archive()},
              sys.stdout, ensure_ascii=False)


def cmd_terra():
    from skland_core import load_creds, ensure_auth
    from ark_box import fetch_chars
    from ark_meta import load_meta
    from ark_terra import build_terra

    creds = ensure_auth(load_creds())
    uid = creds["uid"]
    chars, _pdata = fetch_chars(creds, uid)
    owned = {c["char_id"] for c in chars}
    meta = load_meta()
    nick = creds.get("nick_name") or "博士"
    if str(nick) == str(uid):
        nick = "博士"
    terra = build_terra(meta, owned, nick=nick)
    out = {"uid": str(uid),
           "generated_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
           "terra": terra}
    _write_json(TERRA_CACHE, out)
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] == "status":
        cmd_status()
    elif sys.argv[1] == "check-auth":
        json.dump({"auth": _check_auth_online()}, sys.stdout, ensure_ascii=False)
    elif sys.argv[1] == "terra":
        cmd_terra()
    else:
        sys.exit("用法: dsh_status.py [status|check-auth|terra]")
