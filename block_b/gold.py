# gold.py  标准答案(AI 起草的草稿,需要你人工核对)
# title:   不在这里,直接用 corpus.csv 里的 QASPER 标题
# authors: 论文第一页上的作者名
# datasets / metrics: 每个元素是"同一个东西的几种写法",模型输出里出现其中任何一种就算命中
# conf:    "high" = 论文里写得很明确;"check" = 我不太确定,请你重点核对
# 规则:datasets = 实验里用到的数据集(包括论文自己新建的);metrics = 报告模型表现的指标(不含标注者一致性 kappa)
F1 = ["f1", "f score", "f measure"]

GOLD = {
    "1902.09666": {
        "authors": ["Marcos Zampieri", "Shervin Malmasi", "Preslav Nakov", "Sara Rosenthal", "Noura Farra", "Ritesh Kumar"],
        "datasets": [["olid", "offensive language identification dataset"]],
        "metrics": [["precision"], ["recall"], F1],
        "conf": {"datasets": "high", "metrics": "high"},
    },
    "1908.05828": {
        "authors": ["Oyesh Mann Singh", "Ankur Padia", "Anupam Joshi"],
        "datasets": [["ournepali"], ["ilprl"]],   # Nepali National Corpus 只用来训练词向量,没算数据集
        "metrics": [["precision"], ["recall"], F1],
        "conf": {"datasets": "check", "metrics": "high"},
    },
    "1910.06592": {
        "authors": ["Bilal Ghanem", "Simone Paolo Ponzetto", "Paolo Rosso"],
        "datasets": [["twitter accounts", "accounts", "tweets"]],   # 论文自建,没有正式名字
        "metrics": [["accuracy", "acc"], F1],
        "conf": {"datasets": "check", "metrics": "high"},
    },
    "1605.05156": {
        "authors": ["Soroush Vosoughi", "Deb Roy"],
        "datasets": [["tweets", "twitter", "speech act"]],   # 论文自建的人工标注推文,没有正式名字
        "metrics": [F1],
        "conf": {"datasets": "check", "metrics": "high"},
    },
    "1708.01065": {
        "authors": ["Piji Li", "Lidong Bing", "Wai Lam"],
        "datasets": [["ra mds", "reader aware"]],
        "metrics": [["rouge"]],
        "conf": {"datasets": "check", "metrics": "high"},
    },
    "1803.08419": {   # 综述论文,自己没做实验
        "authors": ["Vinayak Mathur", "Arpit Singh"],
        "datasets": [],
        "metrics": [],
        "conf": {"datasets": "high", "metrics": "high"},
    },
    "1809.08899": {
        "authors": ["Christopher M. Ormerod", "Amy E. Harris"],
        "datasets": [["student responses", "responses", "alerts"]],   # 私有数据,没有正式名字
        "metrics": [["probability", "flagged", "held out alert"]],    # 论文自定义的指标
        "conf": {"datasets": "check", "metrics": "check"},
    },
    "1901.05389": {
        "authors": ["Jacob Levy Abitbol", "Márton Karsai", "Eric Fleury"],
        "datasets": [["twitter"], ["linkedin", "occupation"], ["census", "insee"], ["expert annotated", "expert"]],
        "metrics": [["auc", "area under"], ["precision"], ["recall"], F1],   # 修订1:看了模型输出后核实原文,补上 P/R/F1
        "conf": {"datasets": "check", "metrics": "high"},
    },
    "1908.07491": {
        "authors": ["Benjamin Sznajder", "Ariel Gera", "Yonatan Bilu", "Dafna Sheinwald", "Ella Rabinovich",
                    "Ranit Aharonov", "David Konopnicki", "Noam Slonim"],
        "datasets": [["dataset i", "480 concepts"], ["dataset ii", "608 concepts"], ["dataset iii", "3561 concepts"]],
        "metrics": [["accuracy"], ["pearson"]],   # 修订2:原文 Table 3 报了 Pearson correlation
        "conf": {"datasets": "check", "metrics": "check"},
    },
    "1909.13104": {
        "authors": ["Christos Karatsalos", "Yannis Panagiotakis"],
        "datasets": [["ecml pkdd", "harassment competition", "online harassment"]],   # 修订3:原来写的 SemEval2018 是相关工作里别人用的数据集,我读错了
        "metrics": [F1, ["auc", "area under"]],
        "conf": {"datasets": "check", "metrics": "check"},
    },
    "1910.12574": {
        "authors": ["Marzieh Mozafari", "Reza Farahbakhsh", "Noël Crespi"],
        "datasets": [["waseem"], ["davidson"]],
        "metrics": [["precision"], ["recall"], F1],
        "conf": {"datasets": "high", "metrics": "high"},
    },
    "1911.01214": {
        "authors": ["Andreas Hanselowski", "Christian Stab", "Claudia Schulz", "Zile Li", "Iryna Gurevych"],
        "datasets": [["snopes", "claims corpus", "annotated corpus"]],
        "metrics": [["precision"], ["recall"], F1],
        "conf": {"datasets": "check", "metrics": "check"},
    },
    "1911.07555": {
        "authors": ["Bernardt Duvenhage"],
        "datasets": [["nchlt"], ["dsl 2015", "dsl 15", "dsl2015"], ["dsl 2017", "dsl 17", "dsl2017"]],
        "metrics": [["accuracy"], ["requests per second", "requests sec"]],   # 修订4:原文 Table 3 报了 requests/sec(速度)
        "conf": {"datasets": "high", "metrics": "high"},
    },
    "2004.03090": {
        "authors": ["Bodhisattwa Prasad Majumder", "Shuyang Li", "Jianmo Ni", "Julian McAuley"],
        "datasets": [["interview"], ["dailydialog", "daily dialog"], ["callhome"]],
        "metrics": [["perplexity", "ppl"], ["bleu"], ["npo", "noun phrase overlap"],
                    ["hma", "host matching accuracy"], ["mrr", "mean reciprocal rank"],
                    ["words"], ["q rate", "question asking rate"], F1],   # 修订5:Table 3 的 # Words、Q Rate 和角色切换的 F1
        "conf": {"datasets": "high", "metrics": "check"},
    },
    "1603.01514": {
        "authors": ["Nikhil Garg", "James Henderson"],
        "datasets": [["conll"], ["europarl"]],
        "metrics": [["purity", "pu"], ["collocation", "co"], F1],
        "conf": {"datasets": "high", "metrics": "high"},
    },
}
