"""PR #48 の保留原稿のみ、既存設定・プロンプトで独立再審査する。一時スクリプト。
公開・キュー変更・本文保存・OpenAI API 呼び出しは行わない。
"""
import csv
import hashlib
import json
import os
from pathlib import Path
import pipeline as p

SLUG = "coffee-grinder-types"
DIR = p.ROOT / "docs/quality/coffee-grinder-20261222"
CANDIDATE_SHA = "c072b5317351e828fa2574154ff71280d9c52f817312c9acc26b0cd48ceda212"

def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def main():
    out = Path(os.environ["REVIEW_OUTPUT"])
    (out / "sources").mkdir(parents=True, exist_ok=True)
    candidate = DIR / "initial-article.json"
    raw = candidate.read_bytes()
    result = {"pass": False, "candidate_sha256": hashlib.sha256(raw).hexdigest()}
    history, fetched = [], {}
    try:
        if result["candidate_sha256"] != CANDIDATE_SHA:
            raise ValueError("対象原稿のハッシュが一致しない")
        article = json.loads(raw)
        cfg = json.loads((p.HERE / "config.json").read_text(encoding="utf-8"))
        with (p.ROOT / cfg["queue_file"]).open(encoding="utf-8", newline="") as f:
            task = next(x for x in csv.DictReader(f) if x["slug"] == SLUG)
        prior_record = json.loads((p.ROOT / "docs/last-rejected.json").read_text(encoding="utf-8"))
        if prior_record["slug"] != SLUG or not task["状態"].startswith("保留"):
            raise ValueError("PR #48 の保留対象と一致しない")
        existing = p.existing_articles()
        existing_slugs = {a["slug"] for a in existing}
        if SLUG in existing_slugs or any(a.get("main_kw") == task["主キーワード"] for a in existing):
            raise ValueError("既存記事と重複")
        for n in range(1, cfg["max_review_rounds"] + 1):
            source_lines = []
            for i, source in enumerate(article.get("sources", []), 1):
                url = source["url"]
                if url not in fetched:
                    fetched[url] = p.fetch_source(url)
                    ok, body = fetched[url]
                    name = hashlib.sha256(url.encode()).hexdigest()[:12]
                    (out / "sources" / f"{name}.txt").write_text(f"{url}\nverified={ok}\n\n{body}", encoding="utf-8")
                ok, body = fetched[url]
                source_lines.append(f"### [{i}] {source['title']} {url}\nverified={ok}\n{body}")
            if sum(bool(fetched[s["url"]][0]) for s in article.get("sources", [])) < cfg["min_verified_sources"]:
                result.update({"verdict": "BLOCK", "errors": ["確認済み出典が既存基準未満"]})
                break
            user = p.prompts.REVIEWER_USER.format(theme=task["テーマ"], main_kw=task["主キーワード"],
                existing=p.existing_text(), article=json.dumps(article, ensure_ascii=False, indent=1),
                sources="\n\n".join(source_lines), quality_errors=p.review_quality_feedback(article, task, existing))
            user += "\n\n## PR #48 の保留理由と前回までの指摘（解決済みか本文と照合）\n"
            user += json.dumps(prior_record["errors"] + prior_record["issues"] +
                [x for r in history for x in r.get("issues", [])], ensure_ascii=False)
            review = p.ask_claude(p.prompts.REVIEWER_SYSTEM, user)
            history.append(review)
            write(out / f"round-{n}.json", review)
            reviewed = review.get("article")
            if not isinstance(reviewed, dict):
                result.update({"verdict": "BLOCK", "errors": ["審査応答に原稿がない"]})
                break
            unchanged = reviewed == article
            article = reviewed
            write(out / "article.json", article)
            verdict = str(review.get("verdict", "BLOCK")).strip().upper()
            if verdict == "PASS" and not unchanged:
                result.update({"verdict": "REVISE", "errors": ["変更された原稿は独立した再審査が必要"]})
                continue
            if verdict == "PASS":
                quality = p.quality_check(article, task, existing)
                errors = p.validate(article, cfg, existing_slugs) + quality["errors"] + p.coverage_errors(review)
                errors += [f"未取得出典: {s.get('url')}" for s in article.get("sources", [])
                           if not fetched.get(s.get("url"), (False,))[0]]
                if review.get("ymyl") not in cfg["auto_merge_ymyl_levels"]:
                    errors.append("YMYLが自動公開許容範囲外")
                result.update({"pass": not errors, "errors": errors, "verdict": verdict,
                               "ymyl": review.get("ymyl"), "quality": quality})
                break
            if verdict != "REVISE":
                result.update({"verdict": verdict, "errors": ["審査結果がPASSではない"]})
                break
        else:
            result.update({"verdict": "REVISE", "errors": ["既存の通常審査上限内に独立PASSとならなかった"]})
    except Exception as exc:
        result.update({"verdict": "UNVERIFIED", "errors": [f"{type(exc).__name__}: {str(exc)[:500]}"]})
    result["rounds"] = len(history)
    result["sources"] = [{"url": u, "verified": ok, "text_chars": len(t)} for u, (ok,t) in fetched.items()]
    if (out / "article.json").exists():
        result["reviewed_article_sha256"] = hashlib.sha256((out / "article.json").read_bytes()).hexdigest()
    write(out / "result.json", result)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["pass"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
