# step1b_save_qasper.py
# 作用:把这 15 篇论文在 QASPER 里的问题、答案、证据存成 data/qasper_15.json(给 B、D 用)
import csv, io, json, os, tarfile, urllib.request

URLS = [
    "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-train-dev-v0.3.tgz",
    "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-test-and-evaluator-v0.3.tgz",
]
FILES = ["qasper-dev-v0.3.json", "qasper-test-v0.3.json"]

with open("corpus.csv", encoding="utf-8") as f:
    ids = [r["paper_id"] for r in csv.DictReader(f)]

papers = {}
for url in URLS:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    tar = tarfile.open(fileobj=io.BytesIO(urllib.request.urlopen(req, timeout=120).read()))
    for m in tar.getmembers():
        if os.path.basename(m.name) in FILES:
            papers.update(json.load(tar.extractfile(m)))

subset = {pid: papers[pid] for pid in ids}
with open("data/qasper_15.json", "w", encoding="utf-8") as f:
    json.dump(subset, f, ensure_ascii=False)
print("已保存", len(subset), "篇论文,共", sum(len(p["qas"]) for p in subset.values()), "个问题 -> data/qasper_15.json")
