from block_b import retrieve

results = retrieve("What models are used in the experiment?", "1902.09666", k=3)
for chunk_id, page, text in results:
    print(f"chunk {chunk_id}, page {page}: {text[:200]}\n")