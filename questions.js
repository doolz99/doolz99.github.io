// questions.js - the LiveChallenge interviewer.
// Every question is written by AI. This file only decides WHAT KIND of question fits the moment
// (a "move"), which is passed to the AI as an instruction. There are no pre-written questions.

const MOVE_INSTRUCTIONS = {
  deepen:   "Ask why, or what is underneath what they just said.",
  concrete: "Ask for one specific, concrete example of what they just said.",
  now:      "Ask what they are aware of or feeling in this exact moment.",
  callback: "Connect the earlier thing they said with what they are saying now.",
  echo:     "Repeat a few of their own words back as a short, pointed question.",
  open:     "Ask an open, personal question that helps you understand them.",
};

// Pick the kind of question.
//   ctx.hour, ctx.wordsSinceLast, ctx.silentFor, ctx.oldLines (count of lines older than 15 min),
//   ctx.minutesSinceCallback
function chooseMove(ctx) {
  const phase = ctx.hour < 6 ? "early" : ctx.hour < 16 ? "middle" : "late";
  const w = {
    early:  { open: 4, now: 2, concrete: 2, deepen: 1, echo: 1, callback: 0 },
    middle: { open: 2, now: 1, concrete: 2, deepen: 3, echo: 1, callback: 2 },
    late:   { open: 1, now: 2, concrete: 1, deepen: 2, echo: 3, callback: 3 },
  }[phase];
  const m = { ...w };
  if (ctx.wordsSinceLast >= 40) { m.deepen += 3; m.concrete += 2; }
  if (ctx.wordsSinceLast < 8)   { m.echo += 2; m.now += 2; m.deepen = 0; m.concrete = 0; }
  if (ctx.silentFor >= 30)      { m.now += 3; m.open += 3; m.echo = 0; }
  if (ctx.oldLines < 3) m.callback = 0;
  else if (ctx.minutesSinceCallback >= 20) m.callback += 4;
  const total = Object.values(m).reduce((a, b) => a + b, 0) || 1;
  let r = Math.random() * total;
  for (const [k, v] of Object.entries(m)) { if ((r -= v) <= 0) return k; }
  return "open";
}

// Ask a local Ollama directly (only for someone running Ollama on their own computer).
async function ollamaAsk(url, model, move, recent, older, lastQuestion) {
  const prompt = `You are a calm, curious interviewer in a 24-hour live challenge where someone thinks out loud. You are not judging them. Be direct but human. The transcript may contain speech-to-text errors; ignore garbled words.
Recent speech: "${String(recent || "").slice(-900)}"
${older ? `Something they said earlier: "${String(older).slice(-300)}"\n` : ""}${lastQuestion ? `Do NOT repeat this previous question: "${lastQuestion}"\n` : ""}${MOVE_INSTRUCTIONS[move] || MOVE_INSTRUCTIONS.open}
Reply with exactly ONE short question. No preamble, no explanation, no quotes.`;
  try {
    const r = await fetch(url.replace(/\/+$/, "") + "/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false, options: { num_predict: 48, temperature: 0.8 } }),
    });
    const d = await r.json();
    let line = (d.response || "").split("\n").map(s => s.trim()).find(Boolean) || "";
    line = line.replace(/^(question|follow-?up question|q)\s*[:\-]\s*/i, "").replace(/^["'`]+|["'`]+$/g, "").trim();
    return line || null;
  } catch (e) {
    return null;
  }
}

window.LCQuestions = { chooseMove, ollamaAsk };
