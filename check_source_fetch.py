import json, re, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, "tools/auto-publish")
import sources as S
reg = json.load(open("docs/sources.json", encoding="utf-8"))
owners = {}
for k, v in reg.items():
    for s in v: owners.setdefault(s["url"], []).append(k)
def f(u):
    try:
        with urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0 (home-coffee-guide source check)"}), timeout=30) as r: fin = r.geturl()
    except Exception as ex: fin = repr(ex)[:120]
    return u, S.fetch_source(u), fin
KEYS = {"ucc": ["2〜3分", "何杯分", "回転", "挽く時間", "月に1回", "水洗い", "錆び", "プラグ", "ケガ", "コーンミル", "均一"],
        "delonghi": ["blade", "burr", "chop", "crush", "spice", "espresso", "louder", "noise"],
        "melitta": ["コニカル", "フラット", "プロペラ", "微粉", "隙間", "素早く"],
        "hario": ["24g", "400g", "丸洗い", "ハンドル", "150", "220"],
        "kalita": ["50g", "15秒", "60秒", "750g", "830g", "99"]}
with ThreadPoolExecutor(6) as ex:
    for u, (ok, t), fin in ex.map(f, owners):
        print("RESULT", ok, len(t), u, "" if ok else t, "" if S.same_page(u, fin) else "FINAL=" + fin, owners[u])
        for h, ks in KEYS.items():
            if h in u:
                print("KEYS", h, {k: (k.lower() in t.lower()) for k in ks})
                if ok: print("TEXT", h, t[:9500])
