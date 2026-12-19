// questions.js - the LiveChallenge interviewer. No AI needed.
// The code picks a "move" (what kind of question) from simple rules; each move only needs a line or two.
// Edit BANK freely: one question per line. Add your own.

const BANK = `
What's something you believe that most people around you don't?
What did you want to be when you were small?
When did you last change your mind about something important?
What are you avoiding thinking about right now?
Who do you think about more than you'd admit?
What's a place you remember better than it deserves?
What would you do tomorrow if nobody would ever find out?
What's the most honest thing you've said today?
What do people usually get wrong about you?
What's a sound that reminds you of being a kid?
What are you proud of that you never mention?
What does a normal day look like for you, honestly?
What's something you used to love and stopped doing? Why?
If you could ask one person one question, who and what?
What's a rule you follow that nobody taught you?
What scares you that seems small to other people?
When do you feel most like yourself?
What's something you're waiting for?
What would the younger you think of you now?
What's the last thing that made you laugh properly?
What's a mistake you keep making?
What do you do when nobody's watching?
What's something you've never said out loud?
Who was the first person you looked up to?
What's a smell you'd recognise anywhere?
What do you think happens in your head when you go quiet?
What's the kindest thing a stranger ever did for you?
What do you want more of in your life?
What do you want less of?
What's a memory you go back to on purpose?
Where do your thoughts go when you're falling asleep?
What do you owe someone that you haven't paid back?
What are you pretending not to know?
What's something you understand now that you didn't a year ago?
What does home mean to you?
What's a question you hope nobody asks you?
What's the longest you've gone without talking to anyone?
What makes a day feel wasted to you?
What would you build if you had unlimited time?
Who do you miss?
What's something small you'd fight for?
What's the most you've ever changed in one year?
What do you do with anger?
What's a thing you made that you're still proud of?
What do you think you're here for?
What's the strangest thing you believed as a child?
What's the difference between being alone and being lonely, for you?
If today was a chapter, what would it be called?
What would you tell someone starting this challenge?
What are you thinking right now that you haven't said?
`.trim().split("\n").map(s => s.trim()).filter(Boolean);

const MOVES = {
  deepen: [
    "Why do you think that is?",
    "What's underneath that?",
    "Say more about that.",
    "What would it mean if that wasn't true?",
    "Where do you think that comes from?",
    "How long have you felt that way?",
  ],
  concrete: [
    "Give me one specific example.",
    "When was the last time that actually happened?",
    "Describe exactly what that looked like.",
    "Who was there?",
    "What did it feel like in your body?",
  ],
  now: [
    "What are you aware of right now?",
    "What were you thinking just before this question?",
    "What can you hear right now?",
    "How does your body feel at this moment?",
    "What's the loudest thought in your head right now?",
  ],
  callback: [
    'Earlier you said: "{old}". Is that still true?',
    'A while ago you said: "{old}". Why did that come up?',
    'You said: "{old}". How does that connect to now?',
  ],
  echo: [
    '"{last}"?',
    'You said "{last}". What did you mean?',
  ],
};

const STOP = new Set("the a an and or but so to of in on at it is was i you he she they we that this with for be am are were just like um uh yeah okay ok really very".split(" "));

function pick(arr, avoid) {
  const options = arr.filter(q => q !== avoid);
  return (options.length ? options : arr)[Math.floor(Math.random() * (options.length || arr.length))];
}

function lastWords(text, n = 5) {
  const w = String(text || "").replace(/[^\w' ]/g, " ").split(/\s+/).filter(Boolean);
  return w.slice(-n).join(" ");
}

function goodOldLine(lines) {
  const pool = lines.filter(l => l.text.split(/\s+/).length >= 7 && l.text.split(/\s+/).some(w => !STOP.has(w.toLowerCase())));
  return pool.length ? pool[Math.floor(Math.random() * pool.length)].text : null;
}

// Decide the next question.
//   ctx.hour            hours into the run
//   ctx.wordsSinceLast  words spoken since the last question
//   ctx.silentFor       seconds of silence right now
//   ctx.recent          last caption text
//   ctx.transcript      [{t, text}] everything said so far
//   ctx.lastQuestion    previous question (not repeated)
//   ctx.minutesSinceCallback
function nextQuestion(ctx) {
  const phase = ctx.hour < 6 ? "early" : ctx.hour < 16 ? "middle" : "late";
  const weights = {
    early:  { bank: 4, now: 2, concrete: 2, deepen: 1, echo: 1, callback: 0 },
    middle: { bank: 2, now: 1, concrete: 2, deepen: 3, echo: 1, callback: 2 },
    late:   { bank: 1, now: 2, concrete: 1, deepen: 2, echo: 3, callback: 3 },
  }[phase];

  const w = { ...weights };
  if (ctx.wordsSinceLast >= 40) { w.deepen += 3; w.concrete += 2; }
  if (ctx.wordsSinceLast < 8)   { w.echo += 2; w.now += 2; w.deepen = 0; w.concrete = 0; }
  if (ctx.silentFor >= 30)      { w.now += 3; w.bank += 3; w.echo = 0; }
  const oldPool = ctx.transcript.filter(l => Date.now() / 1000 - l.t > 15 * 60);
  if (oldPool.length < 3) w.callback = 0;
  else if (ctx.minutesSinceCallback >= 20) w.callback += 4;
  if (lastWords(ctx.recent, 3).split(" ").length < 3) w.echo = 0;

  const total = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  let r = Math.random() * total, move = "bank";
  for (const [k, v] of Object.entries(w)) { if ((r -= v) <= 0) { move = k; break; } }

  let q;
  if (move === "bank") q = pick(BANK, ctx.lastQuestion);
  else if (move === "callback") {
    const old = goodOldLine(oldPool);
    q = old ? pick(MOVES.callback).replace("{old}", old.length > 90 ? old.slice(0, 87) + "…" : old) : pick(BANK, ctx.lastQuestion);
  } else if (move === "echo") q = pick(MOVES.echo).replace("{last}", lastWords(ctx.recent, 5));
  else q = pick(MOVES[move], ctx.lastQuestion);
  return { move, question: q };
}

// Optional: let a local Ollama phrase the question (only for whoever runs Ollama on their own PC).
async function ollamaRephrase(url, model, move, recent, fallback) {
  const instructions = {
    deepen: "Ask why, or what is underneath what they just said.",
    concrete: "Ask for one specific, concrete example of what they just said.",
    now: "Ask what they are aware of in this exact moment.",
    callback: "Connect what they said earlier with what they are saying now.",
    echo: "Repeat a few of their own words back as a short question.",
    bank: "Ask an open, personal question.",
  };
  const prompt = `You are a calm, curious interviewer. ${instructions[move] || instructions.bank}
They just said: "${String(recent || "").slice(-400)}"
Reply with exactly ONE short question. No preamble, no quotes.`;
  try {
    const r = await fetch(url.replace(/\/+$/, "") + "/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, stream: false }),
    });
    const d = await r.json();
    const line = (d.response || "").split("\n").map(s => s.trim()).find(Boolean) || "";
    return line.replace(/^["'`]+|["'`]+$/g, "") || fallback;
  } catch (e) {
    return fallback;
  }
}

window.LCQuestions = { nextQuestion, ollamaRephrase, BANK };
