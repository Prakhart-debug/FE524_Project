# c4_app.py
# Block C, part 4: web page for the demo. Run:  python c4_app.py   then open http://127.0.0.1:5524
# It uses the same tools and instructions as c2_assistant.py and streams the answer to the browser.
import csv
import glob
import json
import os
import queue
import re
import threading
import time
from flask import Flask, Response, jsonify, request, send_from_directory
from c2_assistant import client, MODEL, tools, functions, instructions, chunks
from visits import visits

app = Flask(__name__, static_folder="app", static_url_path="")
app.register_blueprint(visits)
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 3600          # browser caching for static files
client = client.with_options(timeout=90)                # do not hang on a slow API call

baseline_instructions = ("You answer questions about NLP research papers from your own knowledge. "
                         "You cannot see the paper text and you have no tools.")

papers = []
for path in sorted(glob.glob("data/extracted/*.json")):
    with open(path, encoding="utf-8") as f:
        papers.append(json.load(f))


def passages_from(result):
    found = re.findall(r'<retrieved_knowledge paper_id="(.*?)" page="(\d+)">\n(.*?)\n</retrieved_knowledge>',
                       result, flags=re.S)
    return [{"paper_id": p, "page": int(page), "text": text} for p, page, text in found]


def run_assistant(input_list, out):
    try:
        for _ in range(8):
            stream = client.responses.create(
                model=MODEL,
                instructions=instructions,
                tools=tools,
                input=input_list,
                stream=True,
            )
            response = None
            for event in stream:
                if event.type == "response.output_text.delta":
                    out.put(("delta", {"text": event.delta}))
                elif event.type == "response.completed":
                    response = event.response
            input_list += response.output
            called_tool = False
            for item in response.output:
                if item.type == "function_call":
                    called_tool = True
                    arguments = json.loads(item.arguments)
                    out.put(("tool_call", {"id": item.call_id, "name": item.name, "args": arguments}))
                    start = time.time()
                    result = functions[item.name](**arguments)
                    out.put(("tool_result", {
                        "id": item.call_id,
                        "ms": round((time.time() - start) * 1000),
                        "passages": passages_from(result),
                        "preview": result[:600],
                        "chars": len(result),
                    }))
                    input_list.append({
                        "type": "function_call_output",
                        "call_id": item.call_id,
                        "output": result,
                    })
            if not called_tool:
                break
            out.put(("round", {}))
        if called_tool:                     # still asking for tools after 8 rounds: ask for the answer now
            stream = client.responses.create(
                model=MODEL,
                instructions=instructions,
                tools=tools,
                tool_choice="none",
                input=input_list,
                stream=True,
            )
            for event in stream:
                if event.type == "response.output_text.delta":
                    out.put(("delta", {"text": event.delta}))
    except Exception as error:
        out.put(("error", {"message": str(error)}))
    out.put(("assistant_done", {}))


def run_baseline(input_list, out):
    try:
        stream = client.responses.create(
            model=MODEL,
            instructions=baseline_instructions,
            input=input_list,
            stream=True,
        )
        for event in stream:
            if event.type == "response.output_text.delta":
                out.put(("baseline_delta", {"text": event.delta}))
    except Exception as error:
        out.put(("baseline_error", {"message": str(error)}))
    out.put(("baseline_done", {}))


@app.get("/")
def index():
    return send_from_directory("app", "index.html", max_age=0)      # always the newest page


@app.get("/api/papers")
def api_papers():
    return jsonify({"papers": papers, "n_chunks": len(chunks)})


@app.get("/api/project")
def api_project():
    # Numbers for the overview page: Block A scores, and any results files Blocks B and D add later.
    block_a = []
    if os.path.exists("results_summary.csv"):
        with open("results_summary.csv", encoding="utf-8", newline="") as f:
            for row in csv.DictReader(f):
                if row["metric"] in ("exact_match", "mean_f1") and "high" not in row["field"]:
                    block_a.append({"field": row["field"].split(" (")[0], "score": row["metric"].replace("mean_f1", "F1").replace("exact_match", "exact") + " " + row["value"]})
    files = []
    for letter in ["B", "D"]:
        for path in sorted(glob.glob(f"results_{letter}_*.csv")):
            with open(path, encoding="utf-8", newline="") as f:
                files.append({"block": letter, "name": path, "rows": list(csv.DictReader(f))[:8]})
    return jsonify({"block_a": block_a, "files": files})


@app.get("/api/passages")
def api_passages():
    paper_id = request.args.get("paper_id", "")
    page = int(request.args.get("page", 1))
    found = [c for c in chunks if c["paper_id"] == paper_id and c["page"] == page]
    return jsonify({"passages": found})


@app.get("/pdf/<paper_id>.pdf")
def pdf(paper_id):
    return send_from_directory("data/pdfs", paper_id + ".pdf")


@app.post("/api/ask")
def api_ask():
    body = request.get_json()
    input_list = []
    for turn in body.get("history", []):
        if turn["role"] in ("user", "assistant"):
            input_list.append({"role": turn["role"], "content": turn["content"]})
    input_list.append({"role": "user", "content": body["query"]})

    out = queue.Queue()
    waiting_for = 1
    threading.Thread(target=run_assistant, args=(list(input_list), out)).start()
    if body.get("baseline"):                      # both answers are produced in parallel
        waiting_for = 2
        threading.Thread(target=run_baseline, args=([input_list[-1]], out)).start()

    def events():
        left = waiting_for
        while left > 0:
            name, data = out.get()
            if name in ("assistant_done", "baseline_done"):
                left -= 1
            yield f"event: {name}\ndata: {json.dumps(data)}\n\n"
        yield "event: done\ndata: {}\n\n"

    return Response(events(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/results")
def api_results():
    if not os.path.exists("results_C_baseline_vs_assistant.csv"):
        return jsonify({"summary": [], "grid": [], "rows": [], "total": 0, "pages": 0})
    with open("results_C_baseline_vs_assistant.csv", encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    summary = []
    if os.path.exists("results_C_summary.csv"):
        with open("results_C_summary.csv", encoding="utf-8", newline="") as f:
            summary = list(csv.DictReader(f))
    grid = [[r["paper_id"], r["question"], r["assistant_f1"], r["baseline_f1"]] for r in rows]
    q = request.args.get("q", "").lower()
    answer_type = request.args.get("type", "")
    if q:
        rows = [r for r in rows if q in r["question"].lower() or q in r["paper_id"]]
    if answer_type:
        rows = [r for r in rows if r["answer_type"] == answer_type]
    page = int(request.args.get("page", 1))
    size = 12
    return jsonify({
        "summary": summary,
        "grid": grid,
        "total": len(rows),
        "pages": (len(rows) + size - 1) // size,
        "rows": rows[(page - 1) * size: page * size],
    })


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5524, threaded=True)
