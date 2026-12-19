// golive-whisper.js - speech-to-text in the streamer's browser (runs as a Web Worker).
// Uses Whisper through Transformers.js. Graphics card (WebGPU) if available, otherwise CPU.
// Messages in:  { type: "load" }  |  { type: "transcribe", id, audio: Float32Array (16 kHz mono) }
// Messages out: { type: "status", text } | { type: "ready", device, model } | { type: "result", id, text } | { type: "error", text }

import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

env.allowLocalModels = false;

let asr = null;

// Tried in order until one loads. Bigger + better on a graphics card, small on CPU.
const GPU_MODELS = ["onnx-community/whisper-base.en", "Xenova/whisper-base.en", "Xenova/whisper-tiny.en"];
const CPU_MODELS = ["onnx-community/whisper-tiny.en", "Xenova/whisper-tiny.en"];

async function hasWebGPU() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { return false; }
}

async function load() {
  const gpu = await hasWebGPU();
  const attempts = gpu ? GPU_MODELS.map(m => [m, "webgpu"]).concat(CPU_MODELS.map(m => [m, "wasm"]))
                       : CPU_MODELS.map(m => [m, "wasm"]);
  let lastErr = null;
  for (const [model, device] of attempts) {
    try {
      postMessage({ type: "status", text: `Loading speech model (${device === "webgpu" ? "graphics card" : "CPU"})…` });
      asr = await pipeline("automatic-speech-recognition", model, {
        device,
        progress_callback: p => {
          if (p.status === "progress" && p.total) {
            postMessage({ type: "status", text: `Downloading speech model… ${Math.round(p.loaded / p.total * 100)}%` });
          }
        }
      });
      // Warm up so the first real caption isn't slow.
      await asr(new Float32Array(16000));
      postMessage({ type: "ready", device, model });
      return;
    } catch (e) {
      lastErr = e;
      asr = null;
    }
  }
  postMessage({ type: "error", text: "Speech model failed to load: " + (lastErr && lastErr.message || lastErr) });
}

onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === "load") return load();
  if (msg.type === "transcribe") {
    if (!asr) return postMessage({ type: "result", id: msg.id, text: "" });
    try {
      const out = await asr(msg.audio);
      postMessage({ type: "result", id: msg.id, text: (out && out.text || "").trim() });
    } catch (err) {
      postMessage({ type: "result", id: msg.id, text: "", error: String(err && err.message || err) });
    }
  }
};
