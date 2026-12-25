#!/usr/bin/env python3
"""自動記事パイプラインの通しテスト（APIと出典取得はモック）。

サイトを一時ディレクトリへ複製し、テスト専用のキューで pipeline.py を実行してから
tools/site/check.py と品質ゲートが通ることを確認する。本番のキューや公開済み記事には依存しない。
実行: python3 tools/auto-publish/tests/test_pipeline.py
"""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / "tools/quality/tests"))
import fixtures as fx  # noqa: E402

SRC_URLS = [s["url"] for s in fx.SRC]
SLUGS = ["zz-test-sample-one", "zz-test-sample-two"]
QUEUE = [  # slug, 主キーワード, 補助キーワード（見本原稿に合わせる）
    (SLUGS[0], "コーヒー 粉 量 目安", "コーヒー 何グラム 一杯;濃さ 調整"),
    (SLUGS[1], "ドリップ 落ちるのが遅い", "ドリップ 詰まる;ペーパー 目詰まり"),
]
COVERAGE = [{"point": p, "covered": True, "note": "本文で扱った"} for p in ("基準の量", "計り方", "調整", "杯数", "道具")]


def sample_article(n, related=()):
    """n=1: 粉の量（形式=手順）、n=2: 落ちるのが遅い（形式=トラブル解決）。どちらも品質ゲートに合格する見本。"""
    art = fx.good_amount() if n == 1 else fx.good_slow_drip()
    art["related"] = list(related)
    return art


def review(article, verdict="PASS", ymyl="低", coverage=True):
    r = {"verdict": verdict, "ymyl": ymyl, "issues": ["テスト指摘"], "article": article}
    if coverage:
        r["coverage"] = copy.deepcopy(COVERAGE)
        r["unique_value"] = "出典の数値をまとめた早見表"
    return r


def broken(article):
    """品質ゲートに落ちる版（単位つきの数値に出典番号がない）。"""
    a = copy.deepcopy(article)
    a["lead"] += "粉は12g、お湯は180mlにします。"
    return a


EXTRA_URL = "https://www.example.com/unlisted"  # 取得はできるが、確認済み一覧には入っていない出典
BROKEN_URL = "https://www.example.org/broken"  # 取得できない出典（本番のボット拒否・404 にあたる）


def mock_sources_table():
    table = {u: f"出典本文（{u}）" + "粉10gに湯150ml。" * 60 for u in SRC_URLS}
    table[EXTRA_URL] = "一覧にない出典の本文" * 60
    return table


def write_fixtures(d, writer, reviews, research=()):
    d.mkdir(parents=True, exist_ok=True)
    (d / "openai_1.json").write_text(json.dumps(writer, ensure_ascii=False), encoding="utf-8")
    for i, r in enumerate(reviews, 1):
        (d / f"claude_{i}.json").write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
    for i, r in enumerate(research, 1):
        (d / f"research_{i}.json").write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
    (d / "sources.json").write_text(json.dumps(mock_sources_table(), ensure_ascii=False), encoding="utf-8")


class PipelineTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="coffee-auto-test-"))
        self.site = self.tmp / "site"
        shutil.copytree(REPO, self.site, ignore=shutil.ignore_patterns(".git", "__pycache__"))
        for p in (self.site / "content/articles").glob("*.json"):
            p.unlink()
        # 公開記事を除いたテスト環境では、生成物も空の状態にそろえる。
        subprocess.run([sys.executable, str(self.site / "tools/site/build.py")],
                       env=dict(os.environ, SITE_ROOT=str(self.site)), check=True, capture_output=True, text=True)
        (self.site / "docs/auto-queue.csv").write_text(
            "slug,テーマ,主キーワード,補助キーワード,想定読者,YMYL区分,状態,備考\n"
            + "".join(f"{s},試験テーマ{i},{kw},{sub},試験読者,低,待機,試験\n" for i, (s, kw, sub) in enumerate(QUEUE, 1)),
            encoding="utf-8")
        self.write_registry({slug: [dict(src, found_by="manual") for src in fx.SRC] for slug in SLUGS})
        # 見本原稿は短いので、文字数の下限だけテスト用に下げる（品質ゲートの他の基準はそのまま）
        cfg_path = self.site / "tools/auto-publish/config.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        cfg["min_body_chars"] = 1000
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_registry(self, reg):
        (self.site / "docs/sources.json").write_text(json.dumps(reg, ensure_ascii=False, indent=1), encoding="utf-8")

    def registry(self):
        return json.loads((self.site / "docs/sources.json").read_text(encoding="utf-8"))

    def write_queue(self, rows):
        (self.site / "docs/auto-queue.csv").write_text(
            "slug,テーマ,主キーワード,補助キーワード,想定読者,YMYL区分,状態,備考\n"
            + "".join(f"{s},試験テーマ{i},{kw},{sub},試験読者,低,待機,試験\n" for i, (s, kw, sub) in enumerate(rows, 1)),
            encoding="utf-8")

    def requests_log(self, n):
        p = self.tmp / f"fx{n}" / "requests.log"
        return p.read_text(encoding="utf-8") if p.exists() else ""

    def run_pipeline(self, n, writer, reviews, research=()):
        fx_dir = self.tmp / f"fx{n}"
        write_fixtures(fx_dir, writer, reviews, research)
        env = dict(os.environ, SITE_ROOT=str(self.site), AUTO_PUBLISH_MOCK=str(fx_dir), AUTO_PUBLISH_DATE=f"2026-11-1{n}",
                   PYTHONDONTWRITEBYTECODE="1")
        res = self.tmp / f"result{n}.json"
        subprocess.run([sys.executable, str(self.site / "tools/auto-publish/pipeline.py"), "--result", str(res)],
                       env=env, check=True, capture_output=True)
        return json.loads(res.read_text(encoding="utf-8"))

    def publish(self, n, related=(), **kw):
        art = sample_article(n, related)
        return self.run_pipeline(n, art, [review(art, **kw)])

    def check_site(self):
        env = dict(os.environ, SITE_ROOT=str(self.site))
        for script in ("tools/site/check.py", "tools/quality/article_quality.py"):
            p = subprocess.run([sys.executable, str(self.site / script)] + (["--all"] if "quality" in script else []),
                               capture_output=True, text=True, env=env)
            self.assertEqual(p.returncode, 0, script + "\n" + p.stdout + p.stderr)

    def queue(self):
        return (self.site / "docs/auto-queue.csv").read_text(encoding="utf-8")

    def runlog(self):
        return (self.site / "docs/run-log.md").read_text(encoding="utf-8")

    def test_two_articles_published_and_linked(self):
        r1 = self.publish(1)
        self.assertEqual(r1["status"], "created", r1)
        self.assertTrue(r1["auto_merge"])
        r2 = self.publish(2, related=[SLUGS[0]])
        self.assertEqual(r2["status"], "created", r2)
        page1 = (self.site / f"column/{SLUGS[0]}/index.html").read_text(encoding="utf-8")
        self.assertIn("生成AI（ChatGPT）で下書き", page1)
        self.assertIn('href="#source1"', page1)
        self.assertIn(f'href="../{SLUGS[1]}/"', page1, "関連記事が双方向にリンクされていない")
        self.assertIn('href="../../category/brew/"', page1, "パンくずにカテゴリがない")
        index = (self.site / "index.html").read_text(encoding="utf-8")
        self.assertLess(index.index(SLUGS[1]), index.index(SLUGS[0]), "新しい記事が先頭に来ていない")
        self.assertIn('href="category/brew/"', index)
        self.assertIn("公開(2026-11-12)", self.queue())
        saved = json.loads((self.site / f"content/articles/{SLUGS[0]}.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["sub_kw"], QUEUE[0][2])
        self.assertTrue(saved["pipeline"]["coverage"])
        self.assertIn("品質ゲート: 合格", self.runlog())
        # 自動記事にもアイキャッチ・OGP画像・図解動画が付き、記事ページと一覧に出る
        media = self.site / "images/articles" / SLUGS[0]
        for name in ("eyecatch.webp", "eyecatch-640.webp", "og.jpg", "explainer.mp4", "explainer-poster.webp", "media.json"):
            self.assertTrue((media / name).exists(), name)
        self.assertIn('<figure class="eyecatch">', page1)
        self.assertIn('<figure class="diagram', page1)
        self.assertIn("explainer.mp4", page1)
        self.assertIn('data-shop="amazon"', page1)
        self.assertIn(f"images/articles/{SLUGS[0]}/og.jpg", page1)
        self.assertIn('class="card-thumb"', index)
        self.check_site()

    def test_article_without_visual_or_shopping_is_held(self):
        art = sample_article(1)
        del art["visual"], art["shopping"]
        r = self.run_pipeline(1, art, [review(art), review(art)])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("visual", r["reason"])
        self.assertIn("shopping", r["reason"])
        self.assertFalse((self.site / "images/articles" / SLUGS[0]).exists())

    def test_recommendation_words_in_shopping_are_held(self):
        art = sample_article(1)
        art["shopping"][0]["reason"] = "人気のスケールで、使いやすいのでおすすめです。粉の量をそろえたいときに。"
        r = self.run_pipeline(1, art, [review(art), review(art)])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("推奨・順位づけの言葉", r["reason"])

    def test_high_ymyl_waits_for_review(self):
        r = self.publish(1, ymyl="高")
        self.assertEqual(r["status"], "created")
        self.assertFalse(r["auto_merge"])
        self.check_site()

    def test_block_creates_no_page(self):
        r = self.publish(1, verdict="BLOCK")
        self.assertEqual(r["status"], "blocked")
        self.assertFalse((self.site / "column" / SLUGS[0]).exists())
        self.assertIn("保留(2026-11-11)", self.queue())
        self.check_site()

    def prepare_retry(self, art):
        q = self.site / "docs/auto-queue.csv"
        lines = q.read_text(encoding="utf-8").splitlines()
        lines[2] = lines[2].replace(",待機,", ",再審査待ち,")
        q.write_text("\n".join(lines) + "\n", encoding="utf-8")
        path = self.site / "docs/retry-drafts" / f"{SLUGS[1]}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"slug": SLUGS[1], "article": art}, ensure_ascii=False), encoding="utf-8")

    def test_retry_draft_has_priority_and_requires_review(self):
        art = sample_article(2)
        self.prepare_retry(art)
        r = review(art)
        del r["article"]
        result = self.run_pipeline(1, {}, [r])
        self.assertEqual(result["status"], "created", result)
        self.assertEqual(result["slug"], SLUGS[1])
        self.assertIn("公開(2026-11-11)", self.queue())
        self.check_site()

    def test_retry_draft_block_does_not_publish(self):
        art = sample_article(2)
        self.prepare_retry(art)
        r = review(art, verdict="BLOCK")
        del r["article"]
        result = self.run_pipeline(1, {}, [r])
        self.assertEqual(result["status"], "blocked", result)
        self.assertEqual(result["slug"], SLUGS[1])
        self.assertFalse((self.site / "column" / SLUGS[1]).exists())

    def test_retry_draft_uses_its_own_sources_without_research(self):
        # 出典リストにないテーマでも、原稿の出典を取得して審査する（自動調査は呼ばない。呼ぶと research_1.json がなく失敗する）
        self.write_registry({})
        art = sample_article(2)
        self.prepare_retry(art)
        result = self.run_pipeline(1, {}, [review(art)])
        self.assertEqual(result["status"], "created", result)
        self.assertEqual(self.registry(), {})
        self.assertIn("出典の取得確認: 3/3件", self.runlog())

    def test_source_added_to_retry_draft_during_review_is_held(self):
        art = sample_article(2)
        self.prepare_retry(art)
        changed = copy.deepcopy(art)
        changed["sources"].append({"title": "審査で足された出典", "url": EXTRA_URL, "note": "追加"})
        result = self.run_pipeline(1, {}, [review(changed)])
        self.assertEqual(result["status"], "blocked", result)
        self.assertIn("確認済み一覧にない出典", result["reason"])

    def test_retry_draft_with_unfetchable_source_is_held(self):
        art = sample_article(2)
        art["sources"][0]["url"] = BROKEN_URL
        self.prepare_retry(art)
        result = self.run_pipeline(1, {}, [review(art)])
        self.assertEqual(result["status"], "blocked", result)
        self.assertIn("取得確認できない出典", result["reason"])

    def test_unknown_related_is_rejected(self):
        r = self.publish(1, related=["no-such-article"])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("存在しない関連記事", r["reason"])

    def test_unknown_link_in_body_is_rejected(self):
        art = sample_article(1)
        art["lead"] += "詳しくは[[no-such-article|別の記事]]で説明します。"
        r = self.run_pipeline(1, art, [review(art)])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("本文のリンク先の記事がない", r["reason"])

    # ---- キューの自動補充（D3）と本番の文字数（E6）
    def test_empty_queue_is_refilled_and_published_at_production_length(self):
        cfg_path = self.site / "tools/auto-publish/config.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        cfg["min_body_chars"] = json.loads((REPO / "tools/auto-publish/config.json").read_text(encoding="utf-8"))["min_body_chars"]
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        (self.site / "docs/auto-queue.csv").write_text(
            "slug,テーマ,主キーワード,補助キーワード,想定読者,YMYL区分,状態,備考\n"
            "old-topic,公開済みのテーマ,古い キーワード,古い,読者,低,公開(2026-11-01),\n", encoding="utf-8")
        topic = {"slug": "coffee-mill-types", "テーマ": "コーヒーミルの種類と選び方", "主キーワード": "コーヒーミル 種類 違い",
                 "補助キーワード": "手挽き 電動 比較;臼式 プロペラ式", "想定読者": "ミルを買う人", "YMYL区分": "低", "備考": "方式の違い"}
        art = fx.good_long_mill()
        d = self.tmp / "fx-refill"
        d.mkdir()
        files = {"openai_1.json": {"topics": [topic]}, "claude_1.json": {"topics": [topic], "rejected": []},
                 "openai_2.json": art, "claude_2.json": review(art),
                 "research_1.json": {"sources": copy.deepcopy(fx.SRC)}}
        for name, body in files.items():
            (d / name).write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
        (d / "sources.json").write_text(json.dumps(mock_sources_table(), ensure_ascii=False), encoding="utf-8")
        env = dict(os.environ, SITE_ROOT=str(self.site), AUTO_PUBLISH_MOCK=str(d), AUTO_PUBLISH_DATE="2026-11-24",
                   PYTHONDONTWRITEBYTECODE="1")
        res = self.tmp / "result-refill.json"
        subprocess.run([sys.executable, str(self.site / "tools/auto-publish/pipeline.py"), "--result", str(res)],
                       env=env, check=True, capture_output=True)
        r = json.loads(res.read_text(encoding="utf-8"))
        self.assertEqual(r["status"], "created", r)
        self.assertEqual(r["slug"], "coffee-mill-types")
        self.assertIn("coffee-mill-types,コーヒーミルの種類と選び方", self.queue())
        self.assertIn("公開(2026-11-24)", self.queue())
        self.assertTrue((self.site / "category/tools/index.html").exists())
        self.assertEqual([e["found_by"] for e in self.registry()["coffee-mill-types"]], ["auto"] * 3,
                         "自動調査で確認できた出典が出典リストに書き戻されていない")
        self.check_site()

    # ---- 品質ゲート（D2: 落ちたら指摘を渡して1回推敲し直す）
    def test_quality_failure_is_fixed_and_independently_reviewed(self):
        good = sample_article(1)
        bad = broken(good)
        r = self.run_pipeline(1, bad, [review(bad), review(good, verdict="REVISE"), review(good)])
        self.assertEqual(r["status"], "created", r)
        self.check_site()

    def test_quality_repair_pass_also_requires_an_independent_review(self):
        good = sample_article(1)
        # 修復応答が誤ってPASSでも、その応答だけでは公開しない。
        r = self.run_pipeline(1, broken(good), [review(broken(good)), review(good), review(good, verdict="BLOCK")])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("Claudeの審査結果が BLOCK", r["reason"])

    def test_quality_repair_stays_held_without_remaining_review_budget(self):
        good = sample_article(1)
        bad = broken(good)
        r = self.run_pipeline(1, bad, [review(bad, verdict="REVISE"), review(bad, verdict="REVISE"), review(bad),
                                         review(good, verdict="REVISE")])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("Claudeの審査結果が REVISE", r["reason"])
        self.assertFalse((self.site / "column" / SLUGS[0]).exists())

    def test_quality_repair_is_held_if_independent_review_revises_again(self):
        good = sample_article(1)
        r = self.run_pipeline(1, broken(good), [review(broken(good))] + [review(good, verdict="REVISE")] * 3)
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("Claudeの審査結果が REVISE", r["reason"])

    def test_quality_failure_after_fix_round_is_held(self):
        bad = broken(sample_article(1))
        r = self.run_pipeline(1, bad, [review(bad), review(bad)])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("品質ゲート: 出典番号のない数値", r["reason"])
        self.assertFalse((self.site / "column" / SLUGS[0]).exists())
        self.assertIn("保留(2026-11-11)", self.queue())

    def test_revise_even_with_valid_article_stays_held_at_round_limit(self):
        good = sample_article(1)
        r = self.run_pipeline(1, good, [review(good, verdict="REVISE")] * 3)
        self.assertEqual(r["status"], "blocked")
        self.assertIn("Claudeの審査結果が REVISE", r["reason"])
        self.assertFalse((self.site / "column" / SLUGS[0]).exists())

    def test_article_revised_twice_is_published_when_third_review_passes(self):
        # 2回目の審査で小さな直しが入っただけで保留になっていた（2026-12-22 のコーヒーミル記事など）
        good = sample_article(1)
        r = self.run_pipeline(1, good, [review(good, verdict="REVISE"), review(good, verdict="REVISE"), review(good)])
        self.assertEqual(r["status"], "created", r)
        self.check_site()

    def test_revised_article_must_pass_separate_next_review(self):
        good = sample_article(1)
        r = self.run_pipeline(1, broken(good), [review(good, verdict="REVISE"), review(good)])
        self.assertEqual(r["status"], "created", r)
        self.check_site()

    def test_thin_article_is_held(self):
        thin = fx.thin_amount()
        r = self.run_pipeline(1, thin, [review(thin), review(thin)])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("同じ文の繰り返し", r["reason"])

    def test_missing_competitor_check_is_held(self):
        art = sample_article(1)
        r = self.run_pipeline(1, art, [review(art, coverage=False), review(art, coverage=False)])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("競合との比較", r["reason"])

    def test_near_duplicate_of_existing_article_is_held(self):
        self.assertEqual(self.publish(1)["status"], "created")
        dup = fx.near_duplicate_of_amount()
        r = self.run_pipeline(2, dup, [review(dup), review(dup)])
        self.assertEqual(r["status"], "blocked")
        self.assertIn("似すぎている", r["reason"])

    # ---- 出典を先にそろえてから書く（docs/superpowers/specs/2026-11-23-source-registry-design.md）
    def test_writer_receives_verified_source_excerpts(self):
        self.assertEqual(self.publish(1)["status"], "created")
        sent = self.requests_log(1)
        self.assertIn(fx.SRC[0]["url"], sent)
        self.assertIn("粉10gに湯150ml。", sent, "ChatGPTへの依頼に出典の本文抜粋が入っていない")

    def test_registry_source_that_fails_falls_back_to_research_and_is_saved(self):
        self.write_registry({SLUGS[0]: [{"title": "取得できない", "url": BROKEN_URL, "note": "", "found_by": "manual"}]})
        found = copy.deepcopy(fx.SRC) + [copy.deepcopy(fx.SRC[0]), {"title": "同じページ", "url": fx.SRC[1]["url"] + "/", "note": ""},
                                         {"title": "取得できない", "url": "https://www.example.go.jp/missing", "note": ""}]
        art = sample_article(1)
        r = self.run_pipeline(1, art, [review(art)], research=[{"sources": found}])
        self.assertEqual(r["status"], "created", r)
        saved = self.registry()[SLUGS[0]]
        self.assertEqual([e["url"] for e in saved], [BROKEN_URL] + SRC_URLS, "重複や取得できない候補まで書き戻している")
        self.assertEqual([e["found_by"] for e in saved], ["manual", "auto", "auto", "auto"])

    def test_topic_without_sources_is_skipped_to_next_topic(self):
        self.write_registry({SLUGS[1]: [dict(src, found_by="manual") for src in fx.SRC]})
        art = sample_article(2)
        r = self.run_pipeline(1, art, [review(art)], research=[{"sources": [{"title": "x", "url": BROKEN_URL, "note": ""}]}])
        self.assertEqual(r["status"], "created", r)
        self.assertEqual(r["slug"], SLUGS[1])
        self.assertIn(f"{SLUGS[0]},試験テーマ1,", self.queue())
        self.assertIn("出典不足(2026-11-11)", self.queue())
        self.assertIn("出典がそろわない", self.runlog())

    def test_research_answer_without_sources_means_shortage(self):
        self.write_registry({})
        r = self.run_pipeline(1, sample_article(1), [], research=[{"note": "見つからない"}, {}])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("出典がそろわない", r["reason"])
        self.assertEqual(self.queue().count("出典不足(2026-11-11)"), 2)
        self.assertFalse((self.site / "column").exists() and any((self.site / "column").glob("zz-test-*")))

    def test_at_most_three_topics_are_tried_per_run(self):
        self.write_registry({})
        rows = [(f"zz-test-topic-{i}", f"試験 キーワード{i}", "補助") for i in range(1, 5)]
        self.write_queue(rows)
        r = self.run_pipeline(1, sample_article(1), [], research=[{"sources": []}] * 3)
        self.assertEqual(r["status"], "blocked", r)
        q = self.queue()
        self.assertEqual(q.count("出典不足(2026-11-11)"), 3)
        self.assertIn("zz-test-topic-4,試験テーマ4,試験 キーワード4,補助,試験読者,低,待機", q)

    def test_source_outside_verified_list_is_held(self):
        art = sample_article(1)
        art["sources"].append({"title": "一覧にない出典", "url": EXTRA_URL, "note": "追加"})
        r = self.run_pipeline(1, art, [review(art), review(art)])
        self.assertEqual(r["status"], "blocked", r)
        self.assertIn("確認済み一覧にない出典", r["reason"])


class SourceFetchTest(unittest.TestCase):
    """出典の取得確認（転送先が別ページか、本文の抜き出し）。"""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(REPO / "tools/auto-publish"))
        import sources
        cls.sources = sources

    def test_redirect_to_other_page_is_not_same_page(self):
        # 2026-11-23 の実例: NCA の旧URLは数値のない一覧ページへ転送されていた
        self.assertFalse(self.sources.same_page("https://www.ncausa.org/About-Coffee/How-to-Brew-Coffee",
                                                "https://www.aboutcoffee.org/brewing/"))
        self.assertFalse(self.sources.same_page("https://example.org/a", "https://example.org/b"))

    def test_scheme_www_and_trailing_slash_are_same_page(self):
        self.assertTrue(self.sources.same_page("http://example.org/a", "https://www.example.org/a/"))
        self.assertTrue(self.sources.same_page("https://www.example.org/a/", "https://example.org/a"))

    def test_extract_prefers_main_over_navigation(self):
        raw = ("<html><body><nav>" + "メニュー項目 " * 50 + "</nav><main><h1>淹れ方</h1><p>湯温は93℃</p></main>"
               "<footer>フッター</footer></body></html>")
        text = self.sources.extract_text(raw)
        self.assertIn("湯温は93℃", text)
        self.assertNotIn("メニュー項目", text)
        self.assertNotIn("フッター", text)

    def test_extract_falls_back_to_whole_page(self):
        text = self.sources.extract_text("<html><body><div>本文 15g</div><script>x=1</script></body></html>")
        self.assertEqual(text, "本文 15g")


class ShipNotificationTest(unittest.TestCase):
    """ship.sh が止まるときに Issue で知らせること（gh は記録するだけの偽物に差し替える）。"""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="coffee-ship-test-"))
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.log = self.tmp / "gh.log"
        (self.bin / "gh").write_text(f'#!/usr/bin/env bash\necho "$*" >> "{self.log}"\n', encoding="utf-8")
        (self.bin / "gh").chmod(0o755)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def ship(self, result_path):
        env = dict(os.environ, PATH=f"{self.bin}:{os.environ['PATH']}", GITHUB_OUTPUT=str(self.tmp / "out"))
        return subprocess.run(["bash", str(REPO / "tools/auto-publish/ship.sh"), str(result_path)], cwd=self.tmp,
                              env=env, capture_output=True, text=True)

    def calls(self):
        return self.log.read_text(encoding="utf-8") if self.log.exists() else ""

    def test_missing_result_file_is_notified(self):
        p = self.ship(self.tmp / "no-such-result.json")
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("issue create", self.calls())
        self.assertIn("途中で止まりました", self.calls())

    def test_empty_queue_is_notified(self):
        res = self.tmp / "result.json"
        res.write_text(json.dumps({"status": "skipped", "reason": "キューが空"}, ensure_ascii=False), encoding="utf-8")
        p = self.ship(res)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("テーマがありません", self.calls())


class ReviewFeedbackTest(unittest.TestCase):
    def test_initial_review_receives_all_twelve_diagnostics_without_mutating_draft(self):
        import importlib.util
        from unittest.mock import patch
        spec = importlib.util.spec_from_file_location("pipeline_feedback_test", REPO / "tools/auto-publish/pipeline.py")
        p = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(p)
        d = REPO / "docs/proposals/coffee-storage-20261126"
        article = json.loads((d / "original-article.json").read_text())
        before = copy.deepcopy(article)
        task = {"主キーワード": "コーヒー豆 保存方法", "補助キーワード": "コーヒー豆 冷凍;粉 保存 期間"}
        with patch.object(p, "categories", return_value=["storage"]):
            feedback = p.review_quality_feedback(article, task, [])
        self.assertEqual(feedback.count("数値の出典位置候補"), 12)
        self.assertIn("body_units[0]", feedback)
        self.assertEqual(article, before)
        prompt = p.prompts.REVIEWER_USER.format(theme="保存", main_kw="保存", existing="なし",
                                               quality_errors=feedback, article=json.dumps(article), sources="取得本文")
        self.assertIn(feedback, prompt)
        self.assertIn("取得本文", prompt)

    def test_feedback_does_not_treat_citation_as_evidence(self):
        import importlib.util
        from unittest.mock import patch
        spec = importlib.util.spec_from_file_location("pipeline_feedback_limits", REPO / "tools/auto-publish/pipeline.py")
        p = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(p)
        article = json.loads((REPO / "docs/proposals/coffee-storage-20261126/article.json").read_text())
        # 保存時の原稿には図解と商品の検索リンクがなかった（後から必須にした）。公開版のものを足す
        published = json.loads((REPO / "content/articles/coffee-bean-storage.json").read_text())["article"]
        article["visual"], article["shopping"] = published["visual"], published["shopping"]
        article["lead"] += "保存できる期間は99週間です [1]。"
        with patch.object(p, "categories", return_value=["storage"]):
            feedback = p.review_quality_feedback(article, {"主キーワード": "", "補助キーワード": ""}, [])
        # 番号は実在しても内容は保証しない。ここで PASS のお墨付きを返さない。
        self.assertIn("根拠の照合は別途必要", feedback)
        self.assertIn("sources.note は証拠として扱わない", p.prompts.REVIEWER_SYSTEM)



class MediaRuleTest(unittest.TestCase):
    """自動記事にはアイキャッチ・図解動画が必ず付く。visual のない原稿は品質ゲートで保留になる。"""

    def test_writer_and_reviewer_are_told_to_write_visual_and_shopping(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("prompts_media", REPO / "tools/auto-publish/prompts.py")
        pr = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pr)
        for key in ('"visual"', '"diagram"', '"shopping"', '"cite"'):
            self.assertIn(key, pr.ARTICLE_SCHEMA)
        self.assertIn("visual", pr.REVIEWER_SYSTEM)
        self.assertIn("shopping", pr.REVIEWER_SYSTEM)


if __name__ == "__main__":
    unittest.main(verbosity=2)
