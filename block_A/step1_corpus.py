# step1_corpus.py
# 作用:从 QASPER 选 15 篇论文 -> 下载 PDF -> 抽出每页文字 -> 生成 corpus.csv
# 只用标准库 + pymupdf,不需要 requests
import csv, io, json, os, tarfile, time, urllib.request
import pymupdf

N = 15                      # 要几篇论文
URLS = [
    "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-train-dev-v0.3.tgz",
    "https://qasper-dataset.s3.us-west-2.amazonaws.com/qasper-test-and-evaluator-v0.3.tgz",
]
FILES = ["qasper-dev-v0.3.json", "qasper-test-v0.3.json"]   # 只用验证集和测试集

os.makedirs("data/pdfs", exist_ok=True)
os.makedirs("data/text", exist_ok=True)


def download(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    return urllib.request.urlopen(req, timeout=120).read()


# 1. 读入 QASPER 的论文(字典:论文编号 -> 论文内容)
papers = {}
for url in URLS:
    tar = tarfile.open(fileobj=io.BytesIO(download(url)))
    for m in tar.getmembers():
        if os.path.basename(m.name) in FILES:
            papers.update(json.load(tar.extractfile(m)))


# 2. 数每篇论文有多少个"有答案、有证据"的问题
def count_questions(paper):
    n = 0
    for qa in paper["qas"]:
        if any(not a["answer"]["unanswerable"] and a["answer"]["evidence"] for a in qa["answers"]):
            n += 1
    return n


ranked = sorted(papers, key=lambda pid: (-count_questions(papers[pid]), pid))  # 问题多的排前面

# 3. 从排名靠前的开始下载,成功 N 篇为止(最多试 40 篇)
rows = []
for pid in ranked[:40]:
    if len(rows) == N:
        break
    url = f"https://arxiv.org/pdf/{pid}"
    time.sleep(3)                                   # arXiv 要求别请求太快
    try:
        data = download(url)
    except Exception as e:
        print("跳过(下载不到):", pid, e)
        continue
    if not data.startswith(b"%PDF"):
        print("跳过(不是PDF):", pid)
        continue
    with open(f"data/pdfs/{pid}.pdf", "wb") as f:
        f.write(data)
    doc = pymupdf.open(f"data/pdfs/{pid}.pdf")
    pages = [page.get_text("text", sort=True) for page in doc]   # 每页一段文字
    title = papers[pid]["title"]
    with open(f"data/text/{pid}.json", "w", encoding="utf-8") as f:
        json.dump({"paper_id": pid, "title": title, "pages": pages}, f, ensure_ascii=False)
    rows.append({"paper_id": pid, "title": title,
                 "n_questions": count_questions(papers[pid]), "pdf_url": url})
    print("完成:", pid, title)

# 4. 保存名单
with open("corpus.csv", "w", newline="", encoding="utf-8") as f:
    writer = csv.DictWriter(f, fieldnames=["paper_id", "title", "n_questions", "pdf_url"])
    writer.writeheader()
    writer.writerows(rows)
print("共", len(rows), "篇,名单已保存到 corpus.csv")
