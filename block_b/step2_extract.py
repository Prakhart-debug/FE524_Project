# step2_extract.py
# 作用:读 data/text/ 里每篇论文的文字 -> 让模型抽 8 个字段 -> 存到 data/extracted/<id>.json
import glob, json, os
from dotenv import load_dotenv
from openai import OpenAI
from pydantic import BaseModel


class PaperInfo(BaseModel):
    title: str
    authors: list[str]
    research_objective: str
    methodology: str
    datasets: list[str]
    evaluation_metrics: list[str]
    key_results: str
    limitations: str


load_dotenv()
client = OpenAI()

instructions = """
Extract information from this research paper.
title: the paper title.
authors: author names only, no affiliations.
research_objective: one or two sentences, the problem the paper tries to solve.
methodology: one or two sentences, the main method or model.
datasets: names of the datasets used in the experiments. Empty list if none.
evaluation_metrics: names of the metrics used, such as F1, accuracy, BLEU.
key_results: one or two sentences, the main numbers or findings.
limitations: one or two sentences, limitations stated by the authors. Write "not stated" if the paper does not say.
Use only the paper text. Do not guess.
"""

os.makedirs("data/extracted", exist_ok=True)

for path in sorted(glob.glob("data/text/*.json")):
    pid = os.path.basename(path)[:-5]
    out = f"data/extracted/{pid}.json"
    if os.path.exists(out):          # 已经抽过就跳过,重跑不会重复花钱
        continue
    with open(path, encoding="utf-8") as f:
        text = "\n".join(json.load(f)["pages"])
    i = text.rfind("References")
    if i > len(text) * 0.5:          # 去掉参考文献(只在它出现在后半部分时才去)
        text = text[:i]
    response = client.responses.parse(
        model="gpt-6-luna",
        instructions=instructions,
        input=text,
        text_format=PaperInfo,
    )
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"paper_id": pid, **response.output_parsed.model_dump()}, f, ensure_ascii=False, indent=2)
    print("完成:", pid)
