# c2_assistant.py
# Block C, part 2: the function-calling assistant the demo runs on.
# The model chooses between four tools:
#   list_papers     -> ids and titles of the 15 papers
#   get_paper_info  -> the 8 extracted fields of one paper
#   compare_papers  -> comparison table for several papers
#   search_papers   -> semantic search over the paper text (page-level citations)
import glob
import json
import os
import numpy as np
import tiktoken
from dotenv import load_dotenv
from openai import OpenAI
from c1_compare import table, FIELDS, compare_papers

load_dotenv()
client = OpenAI()
MODEL = "gpt-6-luna"

# Chunk and embed the page text once, then reuse the saved files.
if not os.path.exists("data/blockC_embeds.npy"):
    enc = tiktoken.encoding_for_model("gpt-4o")
    chunks = []
    embeds = []
    for path in sorted(glob.glob("data/text/*.json")):
        with open(path, encoding="utf-8") as f:
            paper = json.load(f)
        paper_chunks = []
        for page_number, page in enumerate(paper["pages"], start=1):
            t = enc.encode(page)
            for i in range(0, len(t), 150):          # 200 tokens per chunk, 50 overlap
                paper_chunks.append({
                    "paper_id": paper["paper_id"],
                    "page": page_number,
                    "text": enc.decode(t[i:i + 200]),
                })
        e = client.embeddings.create(
            model="text-embedding-3-small",
            input=[chunk["text"] for chunk in paper_chunks],
            encoding_format="float",
        )
        chunks += paper_chunks
        embeds += [x.embedding for x in e.data]
        print("embedded", paper["paper_id"], len(paper_chunks), "chunks")
    with open("data/blockC_chunks.json", "w", encoding="utf-8") as f:
        json.dump(chunks, f, ensure_ascii=False)
    np.save("data/blockC_embeds.npy", np.array(embeds))

with open("data/blockC_chunks.json", encoding="utf-8") as f:
    chunks = json.load(f)
embeds = np.load("data/blockC_embeds.npy")


def list_papers():
    return table[["paper_id", "title"]].to_csv(index=False)


def get_paper_info(paper_id):
    path = f"data/extracted/{paper_id}.json"
    if not os.path.exists(path):
        return "No paper with this id. Call list_papers to see the ids."
    with open(path, encoding="utf-8") as f:
        return f.read()


def search_papers(query, paper_id=""):
    e = client.embeddings.create(
        model="text-embedding-3-small",
        input=[query],
        encoding_format="float",
    )
    scores = np.dot(embeds, e.data[0].embedding)
    context = []
    for idx in np.argsort(scores)[::-1]:
        chunk = chunks[idx]
        if paper_id and chunk["paper_id"] != paper_id:
            continue
        context.append(f"""
<retrieved_knowledge paper_id="{chunk['paper_id']}" page="{chunk['page']}">
{chunk['text']}
</retrieved_knowledge>
""".strip())
        if len(context) == 5:
            break
    return "\n\n".join(context)


functions = {
    "list_papers": list_papers,
    "get_paper_info": get_paper_info,
    "compare_papers": compare_papers,
    "search_papers": search_papers,
}

tools = [
    {
        "type": "function",
        "name": "list_papers",
        "description": "List the paper_id and title of the 15 research papers in the collection.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
    {
        "type": "function",
        "name": "get_paper_info",
        "description": "Get the extracted fields of one paper: title, authors, research objective, "
                       "methodology, datasets, evaluation metrics, key results, limitations.",
        "parameters": {
            "type": "object",
            "properties": {
                "paper_id": {"type": "string", "description": "The arXiv id, for example 1902.09666."},
            },
            "required": ["paper_id"],
        },
    },
    {
        "type": "function",
        "name": "compare_papers",
        "description": "Get a comparison table of the chosen fields for two or more papers.",
        "parameters": {
            "type": "object",
            "properties": {
                "paper_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "The arXiv ids of the papers to compare.",
                },
                "fields": {
                    "type": "array",
                    "items": {"type": "string", "enum": FIELDS},
                    "description": "The fields to compare.",
                },
            },
            "required": ["paper_ids", "fields"],
        },
    },
    {
        "type": "function",
        "name": "search_papers",
        "description": "Semantic search over the full text of the papers. Returns the 5 best passages "
                       "with their paper_id and page number.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "What to search for, in plain English."},
                "paper_id": {"type": "string", "description": "Optional. Search only inside this paper."},
            },
            "required": ["query"],
        },
    },
]

instructions = """
You help users read and compare a collection of 15 NLP research papers.
Always use the tools. Do not answer from memory.
Use list_papers to find paper ids, get_paper_info for one paper,
compare_papers to compare papers, and search_papers for details in the paper text.
For a comparison question, call compare_papers first and show a table.
Cite the source of every claim: the paper_id, plus the page number for text from search_papers,
like [1902.09666 p.3].
If the tools do not give the answer, say that you could not find it.
"""


def ask(query, show=True):
    input_list = [{"role": "user", "content": query}]
    calls = []
    for _ in range(8):                      # at most 8 rounds of tool calls
        response = client.responses.create(
            model=MODEL,
            instructions=instructions,
            tools=tools,
            input=input_list,
        )
        input_list += response.output
        called_tool = False
        for item in response.output:
            if item.type == "function_call":
                called_tool = True
                calls.append(item.name)
                if show:
                    print(f"  [tool call] {item.name} {item.arguments}")
                result = functions[item.name](**json.loads(item.arguments))
                input_list.append({
                    "type": "function_call_output",
                    "call_id": item.call_id,
                    "output": result,
                })
        if not called_tool:
            break
    if called_tool:                         # still asking for tools after 8 rounds: ask for the answer now
        response = client.responses.create(
            model=MODEL,
            instructions=instructions,
            tools=tools,
            tool_choice="none",
            input=input_list,
        )
    return response.output_text, calls


if __name__ == "__main__":
    demo_queries = [
        "Which papers in the collection work on offensive language, hate speech or harassment?",
        "Compare the datasets and evaluation metrics of 1902.09666, 1909.13104 and 1910.12574.",
        "How does the FacTweet paper represent a Twitter account before classifying it?",
    ]
    for query in demo_queries:
        print(f"\nQ: {query}")
        answer, calls = ask(query)
        print(f"A: {answer}")
    while True:
        query = input("\nYour question (press Enter to quit): ")
        if query == "":
            break
        answer, calls = ask(query)
        print(f"A: {answer}")
