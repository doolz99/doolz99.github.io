// loop.js — loop a stretch of the film. One button: "Loop from here" → "Loop to here" → "Stop loop".
// The Ask box also calls window.filmLoop.section(a, b) to loop the part it just changed.
const D = () => window.director;
const btn = document.getElementById('loopBtn'), mark = document.querySelector('#loopMark span'), scrub = document.getElementById('scrub');
let A = null, LOOP = null;
function draw() {
  const T = D()?.totalDur?.() || 100;
  const r = LOOP || (A != null ? [A, A] : null);
  mark.style.display = r ? 'block' : 'none';
  if (r) { mark.style.left = (r[0] / T * 100) + '%'; mark.style.width = Math.max(.4, (r[1] - r[0]) / T * 100) + '%' }
  btn.textContent = LOOP ? 'Stop loop' : A != null ? 'Loop to here' : 'Loop from here';
}
function set(r) { LOOP = r; D()?.playback.loop(r); draw() }
function section(a, b) {
  const T = D().totalDur(); a = Math.max(0, a); b = Math.min(T - .05, b);
  if (!(b > a + .2)) return;
  A = null; set([a, b]); D().playback.seek(a); D().playback.play(true);
}
btn.addEventListener('click', () => {
  const t = D().playback.time();
  if (LOOP) { set(null); return }
  if (A == null) { A = t; draw(); return }
  const a = Math.min(A, t), b = Math.max(A, t); A = null;
  if (b - a < .3) { draw(); return }   // too short: start over
  set([a, b]); D().playback.seek(a);
});
// dragging the timeline outside the loop ends the loop
scrub.addEventListener('input', () => { const x = +scrub.value; if (LOOP && (x < LOOP[0] - .05 || x > LOOP[1] + .05)) set(null) });
// the Claude copy can swap in new film code: keep the loop on the new copy
window.addEventListener('director-ready', () => { if (LOOP) D().playback.loop(LOOP); draw() });
window.filmLoop = { section, stop: () => set(null), get range() { return LOOP } };
draw();
