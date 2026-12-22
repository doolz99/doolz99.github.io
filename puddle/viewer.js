// viewer.js — the rotted.org player: starts the film (paused) and wires Play and fullscreen. No editing here.
import { start } from './film.js';
start({ playing: false });
import('./loop.js');

// The film starts paused, and the first Play also turns the sound on (there's no Sound button).
document.getElementById('play').addEventListener('click', () => setTimeout(() => {
  const s = document.getElementById('snd');
  if (document.getElementById('play').textContent === 'Pause' && s.textContent === 'Sound off') s.click();
}, 0));

// ---- fullscreen ----
// Real fullscreen where the viewer allows it. Where it doesn't (inside Claude's panel), "solo" mode hides
// everything but the film and its controls so it fills the panel, and offers to open the film in its own tab.
const stage = document.getElementById('stage'), fbtn = document.getElementById('full'), pop = document.getElementById('popout'), B = document.body;
const isFull = () => document.fullscreenElement === stage || B.classList.contains('solo');
function label() { fbtn.textContent = isFull() ? 'Exit fullscreen' : 'Fullscreen'; pop.hidden = !B.classList.contains('solo') }
async function toggle() {
  if (document.fullscreenElement) { await document.exitFullscreen().catch(() => { }); return }
  if (B.classList.contains('solo')) { B.classList.remove('solo'); label(); return }
  try { if (!stage.requestFullscreen) throw 0; await stage.requestFullscreen() } catch (e) { B.classList.add('solo'); scrollTo(0, 0) }
  label(); wake();
}
fbtn.addEventListener('click', toggle);
pop.addEventListener('click', () => {
  let w = null; try { w = window.open(location.href, '_blank') } catch (e) { }
  if (!w) { pop.textContent = 'This view can\'t open tabs'; setTimeout(() => pop.textContent = 'Open in new tab', 3000) }
});
document.addEventListener('fullscreenchange', () => { label(); wake() });
document.addEventListener('keydown', e => {
  if (e.target.closest && e.target.closest('textarea,select,[contenteditable],input:not([type=range]):not([type=checkbox])')) return;
  if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggle() }
  else if (e.key === ' ') { e.preventDefault(); document.getElementById('play').click() }
  else if (e.key === 'Escape' && B.classList.contains('solo')) { B.classList.remove('solo'); label() }
});
let idle;
function wake() { stage.classList.remove('idle'); clearTimeout(idle); if (isFull()) idle = setTimeout(() => stage.classList.add('idle'), 2500) }
stage.addEventListener('pointermove', wake); stage.addEventListener('pointerdown', wake);
