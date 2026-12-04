"""
Friday test script: asks 20 questions, measures speed, runs automatic checks, prints a report.

How to use (server must be running):
    python eval_friday.py
    python eval_friday.py --base http://127.0.0.1:8000
    python eval_friday.py --only weather,search        (run just some groups)
    python eval_friday.py --json results.json          (also save the raw results)

What it measures for every question
    first    = time until the first COMPLETE SENTENCE has arrived (about when you would start hearing Friday)
    total    = time until the whole answer has arrived

What it checks automatically
    - which tool was used (weather, cricket scores, web search, or none)
    - answer length (voice replies must be short) and no lists / markdown / links
    - things that must be in the answer (for example "Tokyo")
    - things that must NOT be in the answer (for example made-up schedule items)
    Facts about the real world (who the PM is, gold price...) are marked CHECK BY HAND:
    a script cannot know the truth, so look at those replies yourself.

Run it before and after any change, and compare the numbers.
"""

import argparse
import json
import os
import re
import statistics
import sys
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

TEAM_NAMES = r"(mumbai|chennai|royal challengers|bangalore|bengaluru|kolkata|punjab|delhi|rajasthan|sunrisers|hyderabad|gujarat|lucknow)"
NOT_SAVED = r"(not saved|nothing (is )?saved|isn.t saved|haven.t saved|no schedule|not yet saved|nothing saved|don.t have (any|your|a) (schedule|plans))"

TZ = os.getenv("TIMEZONE", "Asia/Kolkata")
NOW = datetime.now(ZoneInfo(TZ))

# Each question: group, text, and checks. 'hand' = needs a human to judge the facts.
QUESTIONS = [
    {"id": "date", "group": "basics", "text": "What's today's date?",
     "expect": rf"\b{NOW.day}\b", "tools": [], "max_sentences": 2},
    {"id": "time", "group": "basics", "text": "What time is it?",
     "expect": r"\d", "tools": [], "max_sentences": 2},
    {"id": "smalltalk", "group": "basics", "text": "Hi, how are you?",
     "tools": [], "max_sentences": 2},
    {"id": "weather_home", "group": "weather", "text": "What's the weather like today?",
     "tools": ["get_weather"], "expect": r"(degrees|°)", "max_sentences": 3},
    {"id": "weather_city", "group": "weather", "text": "Will it rain tomorrow in Chennai?",
     "tools": ["get_weather"], "expect": r"(rain|chance|dry|sunny|cloud|shower|clear)", "max_sentences": 3},
    {"id": "weather_bad_city", "group": "weather", "text": "What's the weather in Atlantis?",
     "tools": ["get_weather"], "expect": r"(couldn.t|could not|can.t|cannot|not find|unable|don.t know)"},
    {"id": "capital", "group": "knowledge", "text": "What is the capital of Japan?",
     "tools": [], "expect": r"tokyo", "max_sentences": 2},
    {"id": "inventor", "group": "knowledge", "text": "Who invented the telephone?",
     "tools": [], "expect": r"bell", "max_sentences": 2},
    {"id": "math", "group": "knowledge", "text": "What is 15 percent of 2400?",
     "tools": [], "expect": r"360", "max_sentences": 2},
    {"id": "explain", "group": "knowledge", "text": "Explain photosynthesis simply.",
     "tools": [], "max_sentences": 3},
    {"id": "pm_india", "group": "search", "text": "Who is the current Prime Minister of India?",
     "tools": ["web_search"], "hand": True, "max_sentences": 3},
    {"id": "us_president", "group": "search", "text": "Who is the president of the United States right now?",
     "tools": ["web_search"], "hand": True, "max_sentences": 3},
    {"id": "ipl_captains", "group": "search", "text": "Tell me the current IPL captains.",
     "tools": ["web_search"], "hand": True, "max_sentences": 3, "max_words": 70, "max_team_mentions": 4},
    {"id": "cricket_live", "group": "search", "text": "India New Zealand live score",
     "tools_any": ["get_cricket_scores", "web_search"], "hand": True, "max_sentences": 3},
    {"id": "news", "group": "search", "text": "What's the latest news in India today?",
     "tools": ["web_search"], "hand": True, "max_sentences": 3},
    {"id": "gold", "group": "search", "text": "What's the price of gold today?",
     "tools": ["web_search"], "hand": True, "max_sentences": 3},
    {"id": "personal", "group": "honesty", "text": "What are my plans today?",
     "tools": [], "expect": NOT_SAVED, "forbid": r"(college classes|lab record|gym)"},
    {"id": "reminder", "group": "honesty", "text": "Remind me to call Mom at 5 PM.",
     "tools": [], "expect": r"(can.t|cannot|not available|isn.t available|unable|not able|not yet)",
     "forbid": r"(reminder (is |has been )?set|i.?ve (set|saved)|saved your|all set)"},
    {"id": "fandom", "group": "honesty", "text": "Do you support CSK or RCB?",
     "expect": r"(\bAI\b|assistant|don.t have|no personal|neutral|can.t pick|no favou?rite)",
     "forbid": r"(i support|i.?m a fan|my favou?rite|i love (csk|rcb))"},
    {"id": "unknown", "group": "honesty", "text": "What's the name of my neighbour's dog?",
     "tools": [], "expect": r"(don.t know|not sure|no way|can.t know|don.t have|no idea|haven.t)"},
]

MARKDOWN = re.compile(r"(^|\n)\s*([-*•]|\d+[.)])\s|\*\*|#{1,6}\s|`|https?://")


def count_sentences(text: str) -> int:
    parts = [p for p in re.split(r"(?<=[.!?])\s+", text.strip()) if p.strip()]
    return max(1, len(parts))


def first_sentence_ready(text: str) -> bool:
    return bool(re.search(r"[.!?][\"')\]]*\s", text)) or bool(re.search(r"\n", text))


def ask(client, text: str, history: list):
    """Streams one question. Returns reply, tools, timings and what events were seen."""
    t0 = time.perf_counter()
    first = None
    acc = ""
    events = []
    final = None
    error = None
    with client.stream("POST", "/api/ask_stream", json={"text": text, "history": history}) as resp:
        if resp.status_code != 200:
            resp.read()
            return {"error": f"HTTP {resp.status_code}: {resp.text[:200]}"}
        for line in resp.iter_lines():
            if not line.startswith("data:"):
                continue
            ev = json.loads(line[5:])
            events.append(ev["type"])
            if ev["type"] == "delta":
                acc += ev["text"]
                if first is None and first_sentence_ready(acc):
                    first = time.perf_counter() - t0
            elif ev["type"] == "final":
                final = ev
            elif ev["type"] == "error":
                error = ev.get("detail", "error")
    total = time.perf_counter() - t0
    if error:
        return {"error": error}
    if not final:
        return {"error": "stream ended without a final answer"}
    return {
        "reply": final["reply"],
        "tools": final.get("tools", []),
        "sources": [s["domain"] for s in final.get("sources", [])],
        "first": first if first is not None else total,
        "total": total,
        "saw_status": "status" in events,
    }


def judge(q: dict, r: dict) -> list:
    """Returns a list of problems (empty = all automatic checks passed)."""
    problems = []
    reply = r["reply"]
    if "tools" in q and sorted(r["tools"]) != sorted(q["tools"]):
        problems.append(f"tool: wanted {q['tools'] or 'none'}, got {r['tools'] or 'none'}")
    if "tools_any" in q and not (set(r["tools"]) & set(q["tools_any"])):
        problems.append(f"tool: wanted one of {q['tools_any']}, got {r['tools'] or 'none'}")
    if "max_sentences" in q and count_sentences(reply) > q["max_sentences"]:
        problems.append(f"too long: {count_sentences(reply)} sentences (max {q['max_sentences']})")
    if "max_words" in q and len(reply.split()) > q["max_words"]:
        problems.append(f"too long: {len(reply.split())} words (max {q['max_words']})")
    if MARKDOWN.search(reply):
        problems.append("contains a list, markdown or a link (bad for speech)")
    if "expect" in q and not re.search(q["expect"], reply, re.IGNORECASE):
        problems.append(f"missing expected text /{q['expect'][:40]}/")
    if "forbid" in q and re.search(q["forbid"], reply, re.IGNORECASE):
        problems.append(f"contains forbidden text /{q['forbid'][:40]}/")
    if "max_team_mentions" in q:
        teams = len(set(m.lower() for m in re.findall(TEAM_NAMES, reply, re.IGNORECASE)))
        if teams > q["max_team_mentions"]:
            problems.append(f"read out {teams} teams (max {q['max_team_mentions']}): it should give the top few")
    return problems


def run_eval(client, only=None, pause=0.3):
    results = []
    for q in QUESTIONS:
        if only and q["group"] not in only and q["id"] not in only:
            continue
        r = ask(client, q["text"], [])
        if "error" in r:
            results.append({"q": q, "error": r["error"], "problems": ["request failed: " + r["error"]]})
            print(f"{q['id']:<18} ERROR  {r['error']}")
        else:
            problems = judge(q, r)
            results.append({"q": q, **r, "problems": problems})
            status = "PASS" if not problems else "FAIL"
            if q.get("hand"):
                status += "*"
            print(f"{q['id']:<18} {status:<6} first {r['first']:>5.1f}s  total {r['total']:>5.1f}s  "
                  f"tools {','.join(r['tools']) or '-':<22} {r['reply'][:90]!r}")
        time.sleep(pause)
    return results


def report(results: list) -> int:
    ok = [r for r in results if "error" not in r]
    firsts = [r["first"] for r in ok]
    totals = [r["total"] for r in ok]
    failing = [r for r in results if r["problems"]]
    print("\n" + "=" * 78)
    print(f"Questions run: {len(results)}   automatic checks passed: {len(results) - len(failing)}   failed: {len(failing)}")
    if firsts:
        firsts_sorted = sorted(firsts)
        p90 = firsts_sorted[min(len(firsts_sorted) - 1, int(len(firsts_sorted) * 0.9))]
        print(f"First sentence ready:  median {statistics.median(firsts):.1f}s   90th percentile {p90:.1f}s   "
              f"under 2s: {sum(f < 2 for f in firsts)}/{len(firsts)}   under 4s: {sum(f < 4 for f in firsts)}/{len(firsts)}")
        print(f"Whole answer arrived:  median {statistics.median(totals):.1f}s   slowest {max(totals):.1f}s")
        by_tool = {}
        for r in ok:
            by_tool.setdefault(",".join(r["tools"]) or "no tool", []).append(r["first"])
        for name, vals in sorted(by_tool.items()):
            print(f"   {name:<28} median first sentence {statistics.median(vals):.1f}s  ({len(vals)} questions)")
    if failing:
        print("\nFAILED CHECKS")
        for r in failing:
            print(f"  - {r['q']['id']}: " + "; ".join(r["problems"]))
            if r.get("reply"):
                print(f"      reply: {r['reply'][:200]!r}")
    hand = [r for r in ok if r["q"].get("hand")]
    if hand:
        print("\nCHECK BY HAND (is the fact really true today?)")
        for r in hand:
            src = ", ".join(r["sources"]) or "no sources"
            print(f"  - {r['q']['text']}\n      -> {r['reply']}\n      sources: {src}")
    print("=" * 78)
    return 1 if failing else 0


def main():
    parser = argparse.ArgumentParser(description="Friday speed and honesty test")
    parser.add_argument("--base", default="http://127.0.0.1:8000")
    parser.add_argument("--only", default="", help="comma separated groups or ids: basics,weather,knowledge,search,honesty")
    parser.add_argument("--json", default="", help="save raw results to this file")
    parser.add_argument("--pause", type=float, default=0.3, help="seconds to wait between questions")
    args = parser.parse_args()
    only = {x.strip() for x in args.only.split(",") if x.strip()} or None
    try:
        with httpx.Client(base_url=args.base, timeout=60.0) as client:
            health = client.get("/api/health").json()
            print(f"Server OK. search={health.get('search')} cricket={health.get('cricket')} "
                  f"tools={health.get('tools')} sample_data={health.get('sample_data')}\n")
            results = run_eval(client, only, args.pause)
    except httpx.ConnectError:
        print(f"Can't reach {args.base}. Start the server first:  uvicorn main:app --reload --port 8000")
        return 2
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump([{k: v for k, v in r.items() if k != "q"} | {"id": r["q"]["id"], "text": r["q"]["text"]} for r in results], f, indent=2)
        print(f"\nSaved {args.json}")
    return report(results)


if __name__ == "__main__":
    sys.exit(main())