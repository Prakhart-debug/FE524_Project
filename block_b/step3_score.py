# step3_score.py
# 作用:把 data/extracted/ 里模型抽出的结果,和标准答案(corpus.csv 的标题 + gold.py)比较并打分
# 输出:results_summary.csv(汇总)、results_detail.csv(每篇每个字段)、review_free_text.csv(自由文本人工打分表,已存在就不覆盖)
import csv, json, os, re, unicodedata
from gold import GOLD


def ascii_lower(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()


def letters(s):                      # 只保留字母:比较标题和作者名(忽略大小写、空格、标点、重音、ﬁ 这类连字)
    return re.sub(r"[^a-z]", "", ascii_lower(s))


def words(s):                        # 拆成单词:比较数据集和指标
    return re.findall(r"[a-z0-9]+", ascii_lower(s))


def hit(pred, aliases):              # pred 里是否连续出现了 aliases 里的任何一种写法
    p = words(pred)
    for a in aliases:
        a = words(a)
        if a and any(p[i:i + len(a)] == a for i in range(len(p) - len(a) + 1)):
            return True
    return False


def same_name(pred, gold_name):
    return letters(pred) == letters(gold_name)


def prf(preds, gold, match):         # 精确率 P、召回率 R、F1
    tp_pred = sum(any(match(p, g) for g in gold) for p in preds)    # 模型给的项里有几个对
    tp_gold = sum(any(match(p, g) for p in preds) for g in gold)    # 标准答案里有几项被找到
    p = tp_pred / len(preds) if preds else 1.0    # 模型什么都没给 -> 没有错的项,精确率记 1(召回率会把它拉下来)
    r = tp_gold / len(gold) if gold else 1.0      # 标准答案是空(比如综述论文没有数据集)-> 没有可漏的项,召回率记 1
    f = 2 * p * r / (p + r) if p + r else 0.0
    return p, r, f


titles = {r["paper_id"]: r["title"] for r in csv.DictReader(open("corpus.csv", encoding="utf-8"))}
detail, title_ok = [], 0

for pid, title in titles.items():
    with open(f"data/extracted/{pid}.json", encoding="utf-8") as f:
        pred = json.load(f)
    g = GOLD[pid]

    ok = letters(pred["title"]) == letters(title)
    title_ok += ok
    detail.append({"paper_id": pid, "field": "title", "precision": "", "recall": "", "f1": float(ok), "conf": "high",
                   "extra_preds": "" if ok else pred["title"], "missed_gold": "" if ok else title})

    for field, preds, gold, match, conf in [
        ("authors", pred["authors"], g["authors"], same_name, "high"),
        ("datasets", pred["datasets"], g["datasets"], hit, g["conf"]["datasets"]),
        ("evaluation_metrics", pred["evaluation_metrics"], g["metrics"], hit, g["conf"]["metrics"]),
    ]:
        p, r, f = prf(preds, gold, match)
        extra = [x for x in preds if not any(match(x, y) for y in gold)]
        missed = [y if isinstance(y, str) else y[0] for y in gold if not any(match(x, y) for x in preds)]
        detail.append({"paper_id": pid, "field": field, "precision": round(p, 3), "recall": round(r, 3), "f1": round(f, 3),
                       "conf": conf, "extra_preds": " | ".join(extra), "missed_gold": " | ".join(missed)})

with open("results_detail.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=list(detail[0].keys()))
    w.writeheader()
    w.writerows(detail)

# 自由文本字段:人工打分表(0=错 1=部分对 2=对),已存在就不覆盖,免得冲掉你填的分
free = ["research_objective", "methodology", "key_results", "limitations"]
if not os.path.exists("review_free_text.csv"):
    with open("review_free_text.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["paper_id", "field", "model_output", "rating_0_1_2"])
        for pid in titles:
            pred = json.load(open(f"data/extracted/{pid}.json", encoding="utf-8"))
            for fld in free:
                w.writerow([pid, fld, pred[fld], ""])

summary = [("title", "exact_match", f"{title_ok}/{len(titles)}")]
for field in ["authors", "datasets", "evaluation_metrics"]:
    for subset in ["all", "high"]:
        rows = [d for d in detail if d["field"] == field and (subset == "all" or d["conf"] == "high")]
        if not rows:
            continue
        n = len(rows)
        for m in ["precision", "recall", "f1"]:
            summary.append((f"{field} ({subset}, n={n})", f"mean_{m}", round(sum(d[m] for d in rows) / n, 3)))
ratings = {}
for r in csv.DictReader(open("review_free_text.csv", encoding="utf-8")):
    if r["rating_0_1_2"].strip():
        ratings.setdefault(r["field"], []).append(float(r["rating_0_1_2"]))
for fld in free:
    v = ratings.get(fld, [])
    summary.append((fld, "mean_rating_0_to_2", f"{round(sum(v) / len(v), 2)} (n={len(v)})" if v else "还没打分"))

with open("results_summary.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["field", "metric", "value"])
    w.writerows(summary)
for row in summary:
    print(*row, sep=" | ")
