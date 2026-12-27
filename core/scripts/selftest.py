#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ArkBox P0 自测：不联网、不读凭证、不碰真实档案。

覆盖：
- 99 抽硬保底模型与 95.3% 口径
- 限定/联动/标准池型判定（单 UP 不再推断成限定）
- 294/10/23.4/29.4/60/41/17/2 口径
- 欧皇评级主称号（事件降为 caption/候选/副签）、UP 7/10、十连双金、重复六星
- UID 默认遮挡与三种隐私模式
- 三形态不泄露完整 UID
"""

import os
import sys
import re
import json
import tempfile
import unittest
from unittest import mock

from ark_odds import expected_gap, gap_report, six_star_cdf
from ark_pools import PoolUpIndex, parse_pool_table
from ark_report import build_report, verify_report
from ark_archive import coverage_report
from ark_domains import build_pool_stats, apply_pool_meta
from ark_gacha import analyze_records, render_html, render_markdown, _load_records_file
from ark_site import build_site
from ark_profile import build_tenure
from skland_core import _qr_render, mask_uid
from ark_poster import render_poster

# Windows 终端默认编码（cp1252/GBK）无法输出 ⚠/✓ 等符号：统一强制 UTF-8 输出
for _stdio in (sys.stdout, sys.stderr):
    try:
        _stdio.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


TEST_UID = "123456789"


def _pool_table():
    return {
        "LIMITED_TEST": {
            "six_up": ["char_a", "char_c"],
            "limited": True,
            "pool_type": "limited",
            "pool_type_label": "限定",
            "rate_up_label": "限定寻访",
        },
        "LINKAGE_TEST": {
            "six_up": ["char_e"],
            "limited": False,
            "pool_type": "linkage",
            "pool_type_label": "联动",
            "rate_up_label": "联动寻访",
        },
        "SINGLE_TEST": {
            "six_up": ["char_g"],
            "limited": False,
            "pool_type": "standard",
            "pool_type_label": "标准",
            "rate_up_label": "标准寻访",
        },
    }


def _fake_index():
    idx = PoolUpIndex.__new__(PoolUpIndex)
    idx.table = _pool_table()
    return idx


def _records():
    """构造 294 条合成记录，复现真实档案的间隔结构，但不含真实昵称/UID。"""
    recs = []
    base = 1785556944842

    def add(pool_id, pool_name, i, ts, six=None, pos=0):
        if six:
            cid, name = six
            rarity = 5
            is_new = False
        else:
            cid, name, rarity, is_new = "char_123_fang", "芬", 3, False
        recs.append({
            "poolId": pool_id, "poolName": pool_name,
            "charId": cid, "charName": name, "rarity": rarity,
            "isNew": is_new, "gachaTs": str(ts), "pos": pos,
        })

    six_a = {
        18: ("char_a", "珊比"), 58: ("char_b", "引星棘刺"),
        75: ("char_a", "珊比"), 93: ("char_c", "予愿安洁莉娜"),
        151: ("char_d", "Mon3tr"), 160: ("char_a", "珊比"),
    }
    for i in range(1, 202):
        add("LIMITED_TEST", "车辙与风的归所", i, base + i * 1000,
            six=six_a.get(i))
    base_b = base + 3_000_000
    six_b = {60: ("char_e", "结城理"), 66: ("char_f", "谬因")}
    for i in range(1, 84):
        add("LINKAGE_TEST", "石白深蓝之夜", i, base_b + i * 1000,
            six=six_b.get(i))
    # 海渊：同一时间戳的十连，第 1、8 抽为六星（两种同角色）
    base_c = base + 6_000_000
    for pos in range(10):
        six = ("char_g", "克莱门莎") if pos in (0, 7) else None
        add("SINGLE_TEST", "海渊巡游", pos + 1, base_c, six=six, pos=pos)
    return recs


class P0Test(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.records = _records()
        idx = _fake_index()
        cls.stats, _ = analyze_records(cls.records, idx)
        cls.pool_data = build_pool_stats(cls.records, idx)
        apply_pool_meta(cls.stats, cls.pool_data)
        cls.coverage = coverage_report(cls.records)
        cls.report = build_report(
            cls.stats, "测试博士", cls.coverage,
            domain=cls.pool_data,
        )

    def test_model(self):
        self.assertAlmostEqual(expected_gap(), 34.5946, places=3)
        self.assertAlmostEqual(six_star_cdf(99), 1.0, places=9)
        self.assertLess(six_star_cdf(98), 1.0)
        gr = gap_report([18, 40, 17, 18, 58, 9, 60, 6, 1, 7])
        self.assertEqual(gr["avg_gap"], 23.4)
        self.assertEqual(gr["sum"], 234)
        self.assertAlmostEqual(gr["better_than"], 95.3, places=1)

    def test_pool_types_and_up(self):
        types = {p["pool"]: p["pool_type_label"] for p in self.stats}
        self.assertEqual(types["车辙与风的归所"], "限定")
        self.assertEqual(types["石白深蓝之夜"], "联动")
        self.assertEqual(types["海渊巡游"], "标准")
        up = {p["pool"]: p["up_verdict"] for p in self.stats}
        self.assertEqual(up["车辙与风的归所"]["hit_count"], 4)
        self.assertEqual(up["车辙与风的归所"]["total"], 6)
        self.assertEqual(up["石白深蓝之夜"]["hit_count"], 1)
        self.assertEqual(up["海渊巡游"]["hit_count"], 2)
        self.assertEqual(up["石白深蓝之夜"]["limited"], False)

    def test_parse_pool_table_single_up_not_limited(self):
        raw = {"gachaPoolClient": [
            {"gachaPoolId": "LINKAGE_X", "gachaPoolDetail": {"detailInfo": {
                "limitedChar": None,
                "upCharInfo": {"perCharList": [
                    {"rarityRank": 5, "charIdList": ["char_x"]}
                ]},
                "gachaObjList": [
                    {"gachaObject": "RATE_UP_6", "param": "联动寻访"}
                ],
            }}},
            {"gachaPoolId": "LIMITED_X", "gachaPoolDetail": {"detailInfo": {
                "limitedChar": ["char_y"],
                "upCharInfo": {"perCharList": [
                    {"rarityRank": 5, "charIdList": ["char_y"]}
                ]},
                "gachaObjList": [
                    {"gachaObject": "RATE_UP_6", "param": "限定寻访"}
                ],
            }}},
        ]}
        table = parse_pool_table(raw)
        self.assertFalse(table["LINKAGE_X"]["limited"])
        self.assertEqual(table["LINKAGE_X"]["pool_type"], "linkage")
        self.assertTrue(table["LIMITED_X"]["limited"])
        self.assertEqual(table["LIMITED_X"]["pool_type"], "limited")

    def test_report_metrics_and_title(self):
        m = self.report["metrics"]
        luck = self.report["luck"]
        self.assertEqual(self.report["totals"]["pulls"], 294)
        self.assertEqual(self.report["totals"]["six"], 10)
        self.assertEqual(m["gap_count"], 10)
        self.assertEqual(m["gap_sum"], 234)
        self.assertEqual(m["mean_gap"], 23.4)
        self.assertEqual(luck["better_than"], 95.3)
        self.assertEqual(m["overall_efficiency"], 29.4)
        self.assertEqual(m["current_pity_total"], 60)
        self.assertEqual(m["max_gap"], 60)
        self.assertEqual(m["best_gap"], 1)
        self.assertTrue(m["best_gap_first"])
        self.assertTrue(m["max_gap_first"])
        self.assertFalse(m["cross_pool_applied"])
        self.assertEqual(len(self.report["pool_stats"]), 3)
        self.assertEqual(m["up_hits"], 7)
        self.assertEqual(m["up_total"], 10)
        self.assertEqual(self.report["title"]["label"], "欧皇")
        self.assertIn("海渊巡游", self.report["title"]["caption"])
        self.assertEqual(self.report["pools"]["other_line"],
                         "重点 2 / 共 3 池 · 另有 1 池 10 抽 2 名六星（海渊巡游，未展开）")
        self.assertEqual(self.report["verification"], [])
        self.assertEqual(verify_report(self.report), [])

    def test_no_cross_pool_merge(self):
        """两个标准池首尾相接，间隔和垫抽都不能合并。"""
        idx = _fake_index()
        idx.table = dict(idx.table)
        for pid, name in (("STANDARD_A", "标准甲"), ("STANDARD_B", "标准乙")):
            idx.table[pid] = {
                "six_up": ["char_a"], "limited": False,
                "pool_type": "standard", "pool_type_label": "标准",
                "rate_up_label": "标准寻访",
            }
        recs = []
        base = 1785556944842

        def add(pid, pname, i, six=False):
            recs.append({
                "poolId": pid, "poolName": pname,
                "charId": "char_a" if six else "char_123_fang",
                "charName": "珊比" if six else "芬",
                "rarity": 5 if six else 3, "isNew": False,
                "gachaTs": str(base + i * 1000), "pos": i,
            })

        for i in range(1, 11):
            add("STANDARD_A", "标准甲", i, six=(i == 5))
        for i in range(1, 11):
            add("STANDARD_B", "标准乙", i, six=(i == 3))

        stats, _ = analyze_records(recs, idx)
        pool_data = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pool_data)
        self.assertEqual(pool_data["all_gaps"], [5, 3])
        self.assertNotIn(8, pool_data["all_gaps"])  # 没有把两池首尾拼成 8
        pity = {x["pool"]: x["current"] for x in pool_data["current_by_pool"]}
        self.assertEqual(pity, {"标准甲": 5, "标准乙": 7})
        report = build_report(stats, "测试博士",
                              coverage_report(recs), domain=pool_data)
        self.assertFalse(report["metrics"]["cross_pool_applied"])
        self.assertEqual(report["metrics"]["mean_gap"], 4.0)
        self.assertEqual(report["verification"], [])

    def test_p1p2_model(self):
        labels = [x["label"] for x in self.report["title_candidates"]]
        self.assertEqual(labels[0], "欧皇")
        self.assertIn("双金，但 60 抽才出", labels)
        self.assertIn("三顾茅庐", labels)
        self.assertIn("保底人", labels)
        types = {t["label"]: t for t in self.report["pool_types"]}
        self.assertEqual(types["限定"]["pulls"], 201)
        self.assertEqual(types["联动"]["mean_gap"], 33.0)
        self.assertEqual(sum(t["pulls"] for t in self.report["pool_types"]), 294)
        sparks = {p["pool"]: p["spark"] for p in self.report["pool_stats"] if p["spark"]}
        self.assertEqual(sparks["车辙与风的归所"]["remaining"], 99)
        self.assertEqual(sparks["石白深蓝之夜"]["remaining"], 37)
        self.assertTrue(any("标准" in g["title"] for g in self.report["data_gaps"]))
        self.assertIn("欧皇", self.report["share"]["text"])
        self.assertNotIn(TEST_UID, self.report["share"]["text"])
        self.assertIn("#明日方舟", self.report["share"]["text"])
        self.assertEqual(len(self.report["share"]["variants"]), 3)
        cmp = self.report["period_compare"]
        self.assertEqual(cmp["latest"]["pool"], "海渊巡游")
        self.assertEqual(cmp["latest"]["mean_gap"], 4.0)
        self.assertEqual(cmp["earlier"]["pools"], 2)

    def test_offline_loader(self):
        with tempfile.TemporaryDirectory() as td:
            p1 = os.path.join(td, "records.jsonl")
            with open(p1, "w", encoding="utf-8") as f:
                for r in self.records[:5]:
                    f.write(__import__("json").dumps(r, ensure_ascii=False) + "\n")
            self.assertEqual(len(_load_records_file(p1)), 5)
            p2 = os.path.join(td, "records.json")
            with open(p2, "w", encoding="utf-8") as f:
                __import__("json").dump(self.records[:3], f, ensure_ascii=False)
            self.assertEqual(len(_load_records_file(p2)), 3)

    def test_zero_six_and_current_pity_title(self):
        idx = _fake_index()
        idx.table = dict(idx.table)
        idx.table["ZERO_TEST"] = {
            "six_up": [], "limited": False, "pool_type": "standard",
            "pool_type_label": "标准", "rate_up_label": "标准寻访",
        }
        base = 1790000000000
        recs = [{
            "poolId": "ZERO_TEST", "poolName": "零金测试",
            "charId": "char_123_fang", "charName": "芬", "rarity": 3,
            "isNew": False, "gachaTs": str(base + i * 1000), "pos": i,
        } for i in range(1, 11)]
        stats, _ = analyze_records(recs, idx)
        pd = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pd)
        report = build_report(stats, "零金博士",
                              coverage_report(recs), domain=pd)
        self.assertEqual(report["title"]["label"], "零金")
        self.assertEqual(report["verification"], [])
        with tempfile.TemporaryDirectory() as td:
            html_path = os.path.join(td, "zero.html")
            poster_path = os.path.join(td, "zero.html")
            render_html(report, stats, html_path)
            render_poster(report, poster_path)
            for path in (html_path, poster_path):
                with open(path, encoding="utf-8") as f:
                    text = f.read()
                self.assertNotIn("None%", text)
                self.assertNotIn("整体 None", text)
                self.assertNotIn("0/0", text)
            render_poster(report, os.path.join(td, "zero_a.html"), theme="A")

        # 当前垫 98、最长间隔 1：不能把“保底人”写成“最长 1 抽才出”
        idx.table["PITY_TEST"] = {
            "six_up": ["char_a"], "limited": False, "pool_type": "standard",
            "pool_type_label": "标准", "rate_up_label": "标准寻访",
        }
        recs = []
        for i in range(1, 100):
            six = i == 1
            recs.append({
                "poolId": "PITY_TEST", "poolName": "长垫测试",
                "charId": "char_a" if six else "char_123_fang",
                "charName": "珊比" if six else "芬",
                "rarity": 5 if six else 3, "isNew": False,
                "gachaTs": str(base + i * 1000), "pos": i,
            })
        stats, _ = analyze_records(recs, idx)
        pd = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pd)
        report = build_report(stats, "测试博士",
                              coverage_report(recs), domain=pd)
        # 主称号固定为评级（该档 1 段均值 1 抽，落在欧/小欧档）；
        # “保底人”降级为候选，caption 讲“当前垫 98”而不是误写“最长 1”
        self.assertIn(report["title"]["label"], ("欧皇", "小欧"))
        cand = [x["label"] for x in report["title_candidates"]]
        self.assertIn("保底人", cand)
        self.assertIn("当前垫 98", report["title"]["caption"])
        self.assertNotIn("最长 1", report["title"]["caption"])
        self.assertEqual(report["verification"], [])

    def test_tenure_and_no_assist_module(self):
        profile = {"status": {"registerTs": 1720920881}}
        tenure = build_tenure(profile)
        self.assertEqual(tenure["register_date"], "2024-07-14")
        self.assertGreater(tenure["days"], 700)
        report = build_report(self.stats, "测试博士",
                              self.coverage, domain=self.pool_data, tenure=tenure)
        self.assertEqual(report["verification"], [])
        self.assertNotIn("namecard", report)
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "tenure.html")
            render_html(report, self.stats, out)
            with open(out, encoding="utf-8") as f:
                page = f.read()
            self.assertIn("入职 2024-07-14", page)
            self.assertNotIn("当前助战", page)
            self.assertNotIn("namecard", page)

    def test_site_bundle_privacy(self):
        with tempfile.TemporaryDirectory() as td:
            site = build_site(self.stats, self.pool_data, self.coverage, td)
            with open(os.path.join(td, "dist", "index.html"), encoding="utf-8") as f:
                page = f.read()
            self.assertIn('name="robots" content="noindex,nofollow,noarchive"', page)
            self.assertIn("公开分享页", page)
            self.assertIn("博士", page)
            self.assertNotIn("测试博士", page)
            self.assertIsNone(re.search(r"UID[^\n<]{0,4}\d{3,}", page))
            with open(os.path.join(td, "dist", "robots.txt"), encoding="utf-8") as f:
                self.assertIn("Disallow: /", f.read())
            self.assertTrue(os.path.exists(os.path.join(td, ".arkbox-site.json")))
            self.assertTrue(os.path.exists(site["index"]))

    def test_qr_fallback(self):
        with tempfile.TemporaryDirectory() as td:
            path = _qr_render("test-scan-id", os.path.join(td, "qr.png"))
            self.assertTrue(os.path.exists(path))
            self.assertTrue(path.endswith((".png", ".html")))
            if path.endswith(".html"):
                with open(path, encoding="utf-8") as f:
                    self.assertIn("scan_login", f.read())

    def test_privacy(self):
        # 本地诊断用遮挡展示；分享产物不出现 UID 字样
        self.assertEqual(mask_uid(TEST_UID), "123****89")
        self.assertNotIn("uid", self.report["doctor"])
        self.assertFalse(self.report["privacy"]["shows_uid"])

    def test_three_outputs_do_not_leak_uid(self):
        # “UID 后紧跟数字”才算展示；口径说明文字允许出现 UID 一词
        uid_shown = re.compile(r"UID[^\n<]{0,4}\d{3,}")
        with tempfile.TemporaryDirectory() as td:
            poster = os.path.join(td, "poster.html")
            report_html = os.path.join(td, "report.html")
            render_poster(self.report, poster)
            render_html(self.report, self.stats, report_html)
            for path in (poster, report_html):
                with open(path, encoding="utf-8") as f:
                    text = f.read()
                self.assertNotIn(TEST_UID, text)
                self.assertIsNone(uid_shown.search(text), uid_shown.search(text))
                self.assertIn("测试博士", text)
            md = render_markdown(self.report, self.stats, detail=True, with_audit=True)
            self.assertNotIn(TEST_UID, md)
            self.assertIsNone(uid_shown.search(md))
            self.assertIn("欧皇", md)
            self.assertIn("95.3", md)
            self.assertIn("按池独立", md)
            self.assertIn("不跨池合并", md)
            self.assertIn("29.4", md)
            self.assertIn("联动", md)
            self.assertIn("称号候选", md)
            self.assertIn("兑换井", md)
            with open(report_html, encoding="utf-8") as f:
                page = f.read()
            self.assertIn("title-chip", page)
            self.assertIn("复制文案", page)
            self.assertIn("按池独立", page)
            self.assertIn("分享文案", page)


class ArchivePageTest(unittest.TestCase):
    """全能档案页（v1.0）：两页签结构 / 泰拉口径 / 降级 / 隐私。离线合成数据。"""

    FAKE_META = {
        "char_a": {"name": "测试甲", "rarity": 6, "profession": "近卫", "sub": "",
                   "nation": "rhodes", "group": "", "team": "", "dn": "R001"},
        "char_b": {"name": "测试乙", "rarity": 6, "profession": "狙击", "sub": "",
                   "nation": "yan", "group": "", "team": "", "dn": "YD01"},
        "char_c": {"name": "测试丙", "rarity": 5, "profession": "术师", "sub": "",
                   "nation": "columbia", "group": "", "team": "", "dn": "CB01"},
        "char_d": {"name": "测试丁", "rarity": 6, "profession": "辅助", "sub": "",
                   "nation": "", "group": "babel", "team": "", "dn": "KZ01"},
        "char_e": {"name": "测试戊", "rarity": 6, "profession": "医疗", "sub": "",
                   "nation": "", "group": "", "team": "laios", "dn": "LT01"},
    }

    @classmethod
    def setUpClass(cls):
        cls.report = build_report(
            analyze_records(_records(), _fake_index())[0], "测试博士",
            coverage_report(_records()),
            domain=build_pool_stats(_records(), _fake_index()),
        )

    def _chars(self, owned_ids):
        return [{"char_id": cid, "name": m["name"], "rarity": m["rarity"],
                 "profession": m["profession"], "level": 50, "evolve": 2,
                 "potential": 1, "skill": 7, "mastery": 3, "mod": False, "skin_id": ""}
                for cid, m in self.FAKE_META.items() if cid in owned_ids]

    def test_four_tabs_and_terra(self):
        from ark_archive_html import build_archive_html
        with tempfile.TemporaryDirectory() as td:
            path = build_archive_html(self.report, self._chars({"char_a", "char_c", "char_d"}),
                                      os.path.join(td, "archive.html"),
                                      meta=self.FAKE_META)
            with open(path, encoding="utf-8") as f:
                page = f.read()
            for tab in ("ab-gacha", "ab-terra"):
                self.assertIn(f'id="{tab}"', page)
            self.assertIn('id="abt-gacha" data-tab="gacha"', page)
            self.assertIn("寻访分析", page)
            self.assertIn("泰拉图鉴", page)
            self.assertIn("id=\"tc-map\"", page)
            # 4 名六星（甲/乙/丁/戊）→ 4 hex；持有甲+丁 → 2 归档；乙/戊为缺口
            self.assertEqual(page.count('class="hx '), 4)
            self.assertIn('"sixTotal":4', page.replace(" ", ""))
            self.assertIn('"sixOwned":2', page.replace(" ", ""))
            # babel → 卡兹戴尔、laios → 联动（归属兜底）
            self.assertIn('"kazdel"', page)
            self.assertIn('"collab"', page)
            # 干员筛选页签已并入泰拉页（看板娘/助战 + 干员池特征），不再单开页签
            self.assertNotIn('id="ab-box"', page)
            self.assertIn('id="to-grid"', page)
            self.assertIn('id="sh-canvas"', page)
            self.assertIn('id="fab-top"', page)
            self.assertIn('id="fab-share"', page)
            self.assertNotIn('id="ab-share"', page)
            self.assertIn("window.ARK", page)
            # 内嵌 JSON 不应携带布局格与剪影（瘦身断言）
            self.assertNotIn('"cells"', page)
            self.assertNotIn('"silhouette"', page)

    def test_share_card_canvas_contract(self):
        """分享卡是 Canvas 现画的，纯 DOM 断言抓不到"画歪了"，这里锁住三条已知坑。"""
        from ark_archive_html import build_archive_html
        with tempfile.TemporaryDirectory() as td:
            path = build_archive_html(self.report, self._chars({"char_a"}),
                                      os.path.join(td, "share.html"),
                                      meta=self.FAKE_META)
            with open(path, encoding="utf-8") as f:
                page = f.read()
            # 1) 警示条必须是 10px 细条（曾误写成 500px，把标题和页脚整块盖成黑底黑字）
            self.assertIn("var HAZ_H=10", page)
            self.assertNotIn("fillRect(0,y,1080,500)", page)
            # 2) 地图 SVG 必须自带内联样式：序列化成图片画进 Canvas 时页面 CSS 不跟随，
            #    否则整张泰拉图退化成纯黑剪影
            self.assertIn("<style>", page)
            self.assertIn(".landmass{fill:#E8E4DA", page)
            self.assertIn(".hx-o{fill:#C9A25E", page)
            # 3) 分享卡页头要能写"记录截至 X"，payload 里必须带 date（曾渲染成 undefined）
            self.assertIn('"date":', page)
            self.assertNotIn("记录截至 undefined", page)

    def test_degrade_to_single_page_without_chars(self):
        from ark_archive_html import build_archive_html
        with tempfile.TemporaryDirectory() as td:
            path = build_archive_html(self.report, None, os.path.join(td, "plain.html"))
            with open(path, encoding="utf-8") as f:
                page = f.read()
            self.assertNotIn("ab-nav", page)
            self.assertNotIn("tc-map", page)

    def test_site_mode_nick_and_no_uid(self):
        from ark_archive_html import build_archive_html
        with tempfile.TemporaryDirectory() as td:
            path = build_archive_html(self.report, self._chars({"char_a"}),
                                      os.path.join(td, "site.html"),
                                      site_mode=True, meta=self.FAKE_META)
            with open(path, encoding="utf-8") as f:
                page = f.read()
            self.assertIn('content="noindex', page)
            # site_mode：内嵌数据昵称强制"博士"，不携带原昵称/UID
            self.assertIn('"nick":"博士"', page.replace(" ", ""))
            self.assertNotIn('"nick":"测试博士"', page.replace(" ", ""))
            self.assertNotIn(TEST_UID, page)


class P0RegressionTest(unittest.TestCase):
    """2026-12-13 测评 P0 修复回归：二维码零依赖、元数据 TTL/缺失刷新、垫抽池名、--pool 与空账号协议。"""

    def test_pure_stdlib_qr_png_and_no_third_party_fallback(self):
        import ark_qr
        from unittest import mock
        text = "hypergryph://scan_login?scanId=0123456789abcdef0123456789abcdef"
        grid = ark_qr.encode_matrix(text)
        self.assertEqual(len(grid), 37)  # 62 字节落在 v5 (37×37)，M 级纠错
        # 即使环境装了 qrcode，也强制走纯标准库分支，验证不依赖 Pillow/qrcode
        real_import = __builtins__["__import__"] if isinstance(__builtins__, dict) else __builtins__.__import__

        def blocked(name, *a, **kw):
            if name == "qrcode":
                raise ImportError("blocked in test")
            return real_import(name, *a, **kw)

        with tempfile.TemporaryDirectory() as td, mock.patch("builtins.__import__", side_effect=blocked):
            out = _qr_render("0123456789abcdef0123456789abcdef", os.path.join(td, "qr.png"))
            self.assertTrue(out.endswith("qr.png"))
            with open(out, "rb") as f:
                data = f.read()
            self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
            w, h = int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
            self.assertEqual(w, h)
            self.assertGreaterEqual(w, 200)
            # 若本机恰好有 qrcode 参考库，逐格核对同掩码矩阵
            try:
                import qrcode
                from qrcode.constants import ERROR_CORRECT_M
                q = qrcode.QRCode(version=5, error_correction=ERROR_CORRECT_M, mask_pattern=0, border=0)
                q.add_data(text, optimize=0)
                q.make(fit=False)
                ref = [[bool(v) for v in row] for row in q.modules]
                base_grid, func = ark_qr._build_base(5)
                ark_qr._place_data(base_grid, ark_qr._encode_codewords(text.encode(), 5))
                for r in range(37):
                    for c in range(37):
                        if not func[r][c] and ark_qr._mask_bit(0, r, c):
                            base_grid[r][c] = not base_grid[r][c]
                ark_qr._write_format(base_grid, 0)
                self.assertEqual(ref, base_grid)
            except ImportError:
                pass

    def test_pool_table_ttl_and_missing_pool_refresh(self):
        import time
        import ark_pools
        from unittest import mock
        with tempfile.TemporaryDirectory() as td:
            cache = os.path.join(td, "pools.json")
            old_table = _pool_table()
            with mock.patch.object(ark_pools, "CACHE_PATH", cache):
                ark_pools._write_cache(old_table)
                # 新鲜缓存：不触发网络
                with mock.patch.object(ark_pools, "_fetch", side_effect=AssertionError("不应联网")):
                    self.assertIn("LIMITED_TEST", ark_pools.load_pool_table())
                # 过期缓存：触发重拉
                raw = ark_pools._read_cache()
                raw["_meta"]["fetched_at"] = int(time.time()) - ark_pools.CACHE_TTL_SECONDS - 10
                with open(cache, "w", encoding="utf-8") as f:
                    json.dump(raw, f)
                fresh = {**old_table, "NEW_POOL": {"six_up": ["char_new"], "pool_type": "standard", "pool_type_label": "标准"}}
                with mock.patch.object(ark_pools, "_fetch", return_value=fresh) as fetch:
                    idx = ark_pools.PoolUpIndex()
                    self.assertIn("NEW_POOL", idx.table)
                    # 遇到缓存外的新池：ensure_pools 再补拉一次
                    with mock.patch.object(ark_pools, "_fetch", return_value={**fresh, "ANOTHER": fresh["NEW_POOL"]}) as fetch2:
                        idx.ensure_pools(["LIMITED_TEST", "ANOTHER"])
                        self.assertIn("ANOTHER", idx.table)
                        fetch2.assert_called_once()
                # 断网时回落旧缓存，不抛异常
                with mock.patch.object(ark_pools, "_fetch", side_effect=OSError("offline")):
                    self.assertIn("LIMITED_TEST", ark_pools.load_pool_table(force_refresh=True))

    def test_operator_meta_ttl_and_missing_char_refresh(self):
        import ark_meta
        from unittest import mock
        raw_table = {
            "char_a": {"name": "干员A", "rarity": "TIER_6", "profession": "CASTER", "displayNumber": "R001"},
            "char_new": {"name": "新干员", "rarity": "TIER_6", "profession": "SNIPER", "displayNumber": "R002"},
        }
        with tempfile.TemporaryDirectory() as td, \
                mock.patch.object(ark_meta, "CACHE_PATH", os.path.join(td, "meta.json")), \
                mock.patch.object(ark_meta, "META_URLS", ["https://example.invalid/meta.json"]):
            class _Resp:
                def read(self):
                    return json.dumps(raw_table).encode("utf-8")
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False
            with mock.patch("urllib.request.urlopen", return_value=_Resp()):
                meta = ark_meta.load_meta(force_refresh=True)
                self.assertIn("char_new", meta)
            ark_meta._tried_missing_meta = False
            with mock.patch.object(ark_meta, "load_meta", wraps=ark_meta.load_meta) as lm:
                ark_meta.ensure_chars(["char_a"])
                lm.assert_not_called()
                ark_meta.ensure_chars(["char_missing"])
                lm.assert_called_once_with(force_refresh=True)

    def test_pity_line_falls_back_to_pool_name(self):
        from ark_report import _type_pity_line
        line = _type_pity_line([
            {"pool": "将雪投火", "domain_label": "池型待核", "current": 58},
            {"pool": "海渊巡游", "domain_label": "标准", "current": 2},
        ])
        self.assertIn("将雪投火 58", line)
        self.assertNotIn("池型待核 58", line)

    def test_pool_filter_consistent_and_no_match_exit_2(self):
        import subprocess
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ark_gacha.py")
        fixture = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "fixtures", "demo-records.jsonl")
        if not os.path.exists(fixture):
            fixture = os.path.join(os.getcwd(), "fixtures", "demo-records.jsonl")
        r = subprocess.run([sys.executable, script, "analyze", "--records", fixture,
                            "--pool", "不存在的卡池", "--json"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn("没有匹配", r.stderr)
        self.assertNotIn("Traceback", r.stderr)

    def test_archive_atomic_write_leaves_no_tmp(self):
        import ark_archive
        with tempfile.TemporaryDirectory() as td, mock.patch.object(ark_archive, "ARCHIVE_ROOT", td):
            rec = [{"poolId": "P1", "poolName": "测试池", "gachaTs": 1785556944842, "pos": 0, "charId": "char_a", "rarity": 5}]
            merged, added = ark_archive.merge("u1", rec)
            self.assertEqual((len(merged), added), (1, 1))
            files = [f for f in os.listdir(os.path.join(td, "u1")) if not f.startswith(".")]
            self.assertEqual(sorted(files), ["meta.json", "records.jsonl"])


class P1RegressionTest(unittest.TestCase):
    """2026-12-13 测评 P1 修复回归：海报口径/角标/时间线、头像内联、并发归档合并。"""

    def test_poster_v4_no_hardcoded_closed_and_has_dup_and_unified_terms(self):
        import ark_poster_v4
        from ark_domains import build_pool_stats, apply_pool_meta
        recs = _records()
        idx = _fake_index()
        stats, _ = analyze_records(recs, idx)
        pd = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pd)
        rep = build_report(stats, "测试博士", coverage_report(recs), domain=pd)
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "b.html")
            ark_poster_v4.render_poster_v4(rep, rep["pools"]["all"], out)
            with open(out, encoding="utf-8") as f:
                page = f.read()
            self.assertNotIn("已关池", page)
            self.assertNotIn("closed=True", page)
            self.assertNotIn("同抽数样本", page)
            self.assertIn("同段数理论样本", page)
            self.assertIn("×3", page)  # 三顾茅庐重复角标
            self.assertIn('class="tl"', page)  # 主卡内含时间线

    def test_poster_theme_a_shows_overflow_chip(self):
        import ark_poster
        from ark_domains import build_pool_stats, apply_pool_meta
        recs = _records()
        idx = _fake_index()
        stats, _ = analyze_records(recs, idx)
        pd = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pd)
        rep = build_report(stats, "测试博士", coverage_report(recs), domain=pd)
        # 给首个展示池塞入 8 个六星，验证 +2 角标
        p0 = rep["pools"]["all"][0]
        for i in range(5):
            extra = dict(p0["six_stars"][0], at_pull=200 + i)
            p0["six_stars"].append(extra)
        p0["six_count"] = len(p0["six_stars"])
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "a.html")
            ark_poster.render_poster(rep, out, theme="A")
            with open(out, encoding="utf-8") as f:
                page = f.read()
            self.assertIn("+2", page)
            self.assertIn("同段数理论样本", page)

    def test_inline_html_avatars_uses_local_cache(self):
        import ark_avatars
        with tempfile.TemporaryDirectory() as td, mock.patch.object(ark_avatars, "AVATAR_DIR", td):
            png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
            with open(os.path.join(td, "char_test.png"), "wb") as f:
                f.write(png)
            html = '<img src="https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/char_test.png">' \
                   '<img src="https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/char_missing.png">'
            out = ark_avatars.inline_html_avatars(html)
            self.assertIn("data:image/png;base64,", out)
            self.assertIn("char_missing.png", out)  # 未缓存保留 CDN 兜底

    def test_concurrent_archive_merge_preserves_both_writers(self):
        import threading
        import ark_archive
        with tempfile.TemporaryDirectory() as td, mock.patch.object(ark_archive, "ARCHIVE_ROOT", td):
            def worker(k):
                recs = [{"poolId": "P1", "poolName": "池", "gachaTs": 1785556944000 + i,
                         "pos": k * 100 + i, "charId": "char_a", "rarity": 5} for i in range(20)]
                ark_archive.merge("u1", recs)
            # 注意：merge 内部读-改-写若并发交叉，后写会覆盖先写；用串行锁保护读-改-写
            t1, t2 = threading.Thread(target=worker, args=(1,)), threading.Thread(target=worker, args=(2,))
            t1.start(); t2.start(); t1.join(); t2.join()
            all_recs = ark_archive.load("u1")
            self.assertEqual(len(all_recs), 40)
            self.assertFalse(any(f.endswith(".tmp") for f in os.listdir(os.path.join(td, "u1"))))


class P2RegressionTest(unittest.TestCase):
    """2026-12-13 测评 P2 修复回归：HTML 内嵌 JSON 防 </script> 截断、头像 onerror 守卫。"""

    def test_inline_json_escapes_script_breakout(self):
        import json as _json
        import ark_archive_html
        from ark_domains import build_pool_stats, apply_pool_meta
        recs = _records()
        idx = _fake_index()
        stats, _ = analyze_records(recs, idx)
        pd = build_pool_stats(recs, idx)
        apply_pool_meta(stats, pd)
        evil_nick = "博士</script><script>alert(1)</script>"
        rep = build_report(stats, evil_nick, coverage_report(recs), domain=pd)
        encoded = ark_archive_html._json_for_script({"nick": evil_nick})
        self.assertNotIn("<", encoded)
        self.assertNotIn(">", encoded)
        self.assertEqual(_json.loads(encoded)["nick"], evil_nick)  # JS 解析后仍还原原字符
        fake_chars = [{"char_id": "char_a", "name": "测试干员", "rarity": 6, "profession": "CASTER",
                       "evolve": 2, "level": 90, "potential": 1}]
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "evil.html")
            ark_archive_html.build_archive_html(rep, fake_chars, out)
            with open(out, encoding="utf-8") as f:
                page = f.read()
            self.assertNotIn("</script><script>alert(1)", page)
            self.assertIn("window.ARK = ", page)
            self.assertIn("\\u003c/script\\u003e", page)

    def test_avatar_onerror_guard(self):
        import ark_archive_html
        tag = ark_archive_html._avatar("char_test")
        self.assertIn("if(!this.dataset.f)", tag)
        self.assertIn("else{this.style.display=", tag)
        self.assertIn("noimg", tag)


class TestArkQrAscii(unittest.TestCase):
    """print_ascii 终端半块输出：任何二维码版本（奇数边长）都不得越界（奇偶行配对）。"""

    def test_print_ascii_even_rows_and_full_width(self):
        import ark_qr
        for payload in ("a", "https://skland.com/login?scan=arkbox-test", "y" * 200):
            out = ark_qr.print_ascii(payload)
            lines = out.split("\n")
            self.assertEqual(len(lines) % 2, 0, f"行数为奇，末行半块越界: {len(lines)}")
            width = len(lines[0])
            self.assertTrue(all(len(l) == width for l in lines), "各行宽度不一致")
            self.assertTrue(all(set(l) <= set("█▀▄ ") for l in lines))


if __name__ == "__main__":
    unittest.main(verbosity=2)
