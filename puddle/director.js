// director.js — the Director for "Puddle film": validated JSON payloads -> STATE -> live scene.
// The page owns the film (shot timing, sound, palettes, rendering) and hands it in as a host:
//   createDirector(host) with host = { THREE, scene, camera, renderer, presets, buses, cueNames, legacyIds,
//   defaultShots, entities, cameraKinds, units:{puddle:[x,y,z]}, shotAt(t), edit(), totalDur(), time(),
//   cues(), afterEdit(shots), applyLook(look), invalidateMotion(), invalidateSound(), redraw() }
// It returns { STATE, layer, dAssetFrame, api } and installs window.director = api.
export function createDirector(H){
const WORLD_KEYS={base:'preset',sky:4,ground:5,nightSky:4,nightGround:5,puddle:1,sun:1,dust:3,fog:1,figure:1};
const STATE={version:1,
 look:{flea:{body:'#ee9478',top:'#d24f38',ink:'#141210',lips:true},creature:{color:null,width:2.6},palette:'Dusk violet',haze:1},
 sound:{master:1,bus:{ambience:1,fx:1,creature:1},mute:[],solo:[],cue:{}},
 curves:[],shots:structuredClone(H.defaultShots),addons:[],clips:[]};
const D_PATHS={
 'look.flea.body':{type:'color',domain:'look'},'look.flea.top':{type:'color',domain:'look'},'look.flea.ink':{type:'color',domain:'look'},
 'look.flea.lips':{type:'bool',domain:'look'},'look.creature.color':{type:'color',nullable:true,domain:'look'},
 'look.creature.width':{type:'num',min:.5,max:12,domain:'look'},'look.palette':{type:'palette',domain:'look'},
 'sound.master':{type:'num',min:0,max:2,domain:'sound'},'sound.bus.ambience':{type:'num',min:0,max:2,domain:'sound'},'sound.bus.fx':{type:'num',min:0,max:2,domain:'sound'},
 'sound.bus.creature':{type:'num',min:0,max:2,domain:'sound'},'sound.mute':{type:'buslist',domain:'sound'},'sound.solo':{type:'buslist',domain:'sound'},
 'look.haze':{type:'num',min:0,max:3,domain:'look'}};
// channel -> [min,max] of the final value; a curve may replace / add / multiply the film's own value
const D_CHANNELS={
 'flea.lean':[-1.6,1.6],'flea.bend':[-1,2],'flea.crouch':[.3,1.5],'flea.yaw':[-7,7],'flea.y':[-1,40],'flea.sq':[.4,1.8],'flea.frown':[-1,2],
 'flea.legL':[-2,2],'flea.legR':[-2,2],'flea.armL.raise':[-3.2,3.2],'flea.armR.raise':[-3.2,3.2],'flea.armL.spread':[-3.2,3.2],'flea.armR.spread':[-3.2,3.2],
 'flea.elbowL':[-2.8,.3],'flea.elbowR':[-2.8,.3],
 'flea.eyes.open':[0,4],'flea.eyes.size':[.2,4],'flea.eyes.x':[-.2,.2],'flea.browL':[-3.2,3.2],'flea.browR':[-3.2,3.2],
 'flea.mouth.open':[0,.5],'flea.mouth.width':[0,.6],'flea.mouth.tilt':[-1,1],
 'flea.scale':[.2,4],'flea.width':[.3,3],'flea.height':[.3,3],'flea.legLen':[.2,3],
 'creature.stiffness':[.1,5],'creature.damping':[.1,5],'creature.carry':[0,1],'creature.wave':[0,4],'creature.limbs':[.3,3],
 'camera.x':[-1e4,1e4],'camera.y':[-1e4,1e4],'camera.z':[-1e4,1e4],'camera.tx':[-1e4,1e4],'camera.ty':[-1e4,1e4],'camera.tz':[-1e4,1e4],
 'camera.fov':[5,150],'camera.roll':[-3.2,3.2],
 'puddle.ripples':[0,2]};
const D_EASE={linear:u=>u,inOutSine:u=>.5-.5*Math.cos(Math.PI*u),outCubic:u=>1-(1-u)**3,inCubic:u=>u**3,step:u=>u<1?0:1};
const D_HIST=[],D_FUT=[],D_DIRTY=new Set(),D_LISTEN=new Set();
const D_DEFAULT=structuredClone(STATE);
function dCheckPalette(v){if(typeof v==='string')return H.presets[v]?'':`unknown palette ${v}; presets: ${Object.keys(H.presets).join(', ')}`;
 if(!v||typeof v!=='object'||Array.isArray(v))return 'palette must be a preset name or an object';const hex=x=>typeof x==='string'&&/^#[0-9a-f]{6}$/i.test(x);
 if(!Object.keys(v).length)return 'custom palette is empty';
 for(const [k,x] of Object.entries(v)){const n=WORLD_KEYS[k];if(n===undefined)return `unknown palette key ${k}; allowed: ${Object.keys(WORLD_KEYS).join(', ')}`;
  if(n==='preset'){if(!H.presets[x])return `base must be a preset: ${Object.keys(H.presets).join(', ')}`;continue}
  if(n===1){if(!hex(x))return `${k} must be a #rrggbb colour`;continue}
  if(!Array.isArray(x)||x.length!==n||!x.every(hex))return `${k} must be ${n} #rrggbb colours`}return ''}
function dCoerce(v,r){if(r.type==='palette')return dCheckPalette(v)?undefined:(typeof v==='string'?v:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,Array.isArray(x)?x.map(h=>h.toLowerCase()):(k==='base'?x:x.toLowerCase())])));
 if(r.type==='buslist')return Array.isArray(v)&&v.every(b=>H.buses.includes(b))&&new Set(v).size===v.length?v.slice():undefined;if(v===null&&r.nullable)return null;
 if(r.type==='num')return Number.isFinite(+v)&&v!==''&&v!==null?Math.min(r.max,Math.max(r.min,+v)):undefined;
 if(r.type==='bool')return typeof v==='boolean'?v:undefined;
 if(r.type==='color')return typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)?v.toLowerCase():undefined;
 if(r.type==='enum')return r.of().includes(v)?v:undefined}
function dSetPath(o,path,v){const k=path.split('.');let n=o;for(let i=0;i<k.length-1;i++)n=n[k[i]];n[k.at(-1)]=v}
function dApply(st,p,err){
 switch(p&&p.op){
  case 'batch':if(!Array.isArray(p.ops))return err.push('batch needs ops[]');for(const q of p.ops)dApply(st,q,err);return;
  case 'set':{let r=D_PATHS[p.path];const cm=typeof p.path==='string'&&/^sound\.cue\.([a-z0-9-]+)$/.exec(p.path);
   if(!r&&cm){if(!H.cueNames.includes(cm[1]))return err.push(`unknown cue ${cm[1]}; cues: ${H.cueNames.join(', ')}`);r={type:'num',min:-2,max:2,domain:'cues'}}
   if(!r)return err.push(`unknown path ${p.path}`);
   if(r.type==='palette'){const pe=dCheckPalette(p.value);if(pe)return err.push(pe)}
   if(r.type==='buslist'&&dCoerce(p.value,r)===undefined)return err.push(`${p.path} must be a list of buses: ${H.buses.join(', ')}`);
   if(r.type==='num'&&!(typeof p.value==='number'&&Number.isFinite(p.value)&&p.value>=r.min&&p.value<=r.max))return err.push(`${p.path} must be a number ${r.min}..${r.max} (got ${JSON.stringify(p.value)})`);
   const v=dCoerce(p.value,r);if(v===undefined)return err.push(`bad value for ${p.path}`);dSetPath(st,p.path,v);D_DIRTY.add(r.domain);return}
  case 'curve':{const c=p.curve||{};
   if(p.action==='remove'){st.curves=st.curves.filter(x=>x.id!==(c.id??p.id));D_DIRTY.add('motion');return}
   if(p.action!=='upsert')return err.push('curve action must be upsert|remove');
   if(!c.id)return err.push('curve needs an id');const rg=D_CHANNELS[c.channel];if(!rg)return err.push(`unknown channel ${c.channel}`);
   if(!['replace','add','mul'].includes(c.mode))return err.push('mode must be replace|add|mul');
   if(!Array.isArray(c.keys)||!c.keys.length)return err.push('keys required');
   const span=rg[1]-rg[0],okV=v=>c.mode==='replace'?v>=rg[0]&&v<=rg[1]:c.mode==='add'?Math.abs(v)<=span:v>=0&&v<=10;
   for(const k of c.keys){if(!Array.isArray(k)||!Number.isFinite(k[0])||k[0]<0||!Number.isFinite(k[1])||(k[2]&&!D_EASE[k[2]]))return err.push('bad key '+JSON.stringify(k));
    if(!okV(k[1]))return err.push(`key value ${k[1]} out of range for ${c.channel} (${c.mode}: ${c.mode==='replace'?rg.join('..'):c.mode==='add'?'±'+span:'0..10'})`)}
   const cc={id:c.id,channel:c.channel,mode:c.mode,keys:c.keys.map(k=>k.slice()).sort((a,b)=>a[0]-b[0])};if(c.shot)cc.shot=c.shot;
   st.curves=st.curves.filter(x=>x.id!==cc.id).concat([cc]);D_DIRTY.add('motion');return}
  case 'shots':return dShots(st,p,err);
  case 'addon':return dAddons(st,p,err);
  case 'load':return dLoad(st,p,err);
  case 'clip':return dClips(st,p,err);
  default:err.push(`unknown op ${p&&p.op}`)}}
const D_ID=/^[a-z0-9][a-z0-9-]{0,31}$/;
function dVec(v){return Array.isArray(v)&&v.length===3&&v.every(x=>Number.isFinite(x)&&Math.abs(x)<1e5)}
function dCheckShot(x,err,legacy){if(!x||typeof x!=='object')return err.push('shot must be an object'),false;
 if(typeof x.id!=='string'||!D_ID.test(x.id))return err.push('shot id must be lowercase letters, digits, dashes'),false;
 if(!Number.isFinite(x.dur)||x.dur<(legacy?.2:.1)||x.dur>60)return err.push(`shot ${x.id}: dur must be ${legacy?.2:.1}..60 s`),false;
 const b=x.beats??{};if(typeof b!=='object'||Array.isArray(b))return err.push(`shot ${x.id}: beats must be an object`),false;
 for(const [k,v] of Object.entries(b)){const ok=(Number.isFinite(v)&&v>=0&&v<=60)||(v&&typeof v==='object'&&Number.isFinite(v.p)&&v.p>=0&&v.p<=1);if(!ok)return err.push(`shot ${x.id}: beat ${k} must be seconds (0..60) or {p:0..1}`),false}
 const c=x.camera??{kind:'legacy'};
 const ce=dCheckCam(c);if(ce)return err.push(`shot ${x.id}: ${ce}`),false;
 return true}
const D_ENTS=H.entities;
function dCheckCam(c){if(!c||typeof c!=='object')return 'camera must be an object';
 const ent=v=>v==null||D_ENTS.includes(v)||dVec(v),num=(v,a,b)=>v==null||(Number.isFinite(v)&&v>=a&&v<=b),vec=v=>v==null||dVec(v);
 if(!num(c.fov,5,150))return 'fov must be 5..150';
 switch(c.kind){
  case 'legacy':return '';
  case 'fixed':return dVec(c.pos)&&dVec(c.look)?'':'fixed needs pos [x,y,z] and look [x,y,z]';
  case 'track':if(!ent(c.target))return 'target must be '+D_ENTS.join('|')+' or [x,y,z]';if(!vec(c.offset)||!vec(c.lookOffset))return 'offset/lookOffset must be [x,y,z]';
   if(!num(c.dolly,.05,40))return 'dolly must be .05..40';if(c.frame!=null&&!['world','local'].includes(c.frame))return 'frame must be world|local';return '';
  case 'orbit':if(!ent(c.target))return 'target must be '+D_ENTS.join('|')+' or [x,y,z]';if(!num(c.radius,.2,2000)||!num(c.height,-500,2000)||!num(c.from,-1440,1440)||!num(c.to,-1440,1440))return 'orbit radius .2..2000, height -500..2000, from/to degrees';
   if(!vec(c.lookOffset))return 'lookOffset must be [x,y,z]';return '';
  case 'pov':return ent(c.from)&&ent(c.at)?'':'pov from/at must be '+D_ENTS.join('|')+' or [x,y,z]';
  default:return 'camera kind must be legacy|fixed|track|orbit|pov'}}
function dNorm(x){return{id:x.id,dur:+x.dur,beats:structuredClone(x.beats??{}),camera:structuredClone(x.camera??{kind:'legacy'})}}
function dShots(st,p,err){const L=st.shots,i=L.findIndex(x=>x.id===p.id),isLeg=id=>H.legacyIds.includes(id);
 switch(p.action){
  case 'insert':{if(!dCheckShot(p.shot,err,false))return;if(L.some(x=>x.id===p.shot.id))return err.push(`shot id ${p.shot.id} already exists`);
   const at=p.at??L.length;if(!Number.isInteger(at)||at<1||at>L.length)return err.push(`insert at must be 1..${L.length} (the opening shot stays first)`);L.splice(at,0,dNorm(p.shot));break}
  case 'replace':{if(i<0)return err.push(`no shot ${p.id}`);if(!dCheckShot(p.shot,err,isLeg(p.id)))return;if(isLeg(p.id)&&p.shot.id!==p.id)return err.push('a hand-built shot keeps its id');
   if(p.shot.id!==p.id&&L.some(x=>x.id===p.shot.id))return err.push(`shot id ${p.shot.id} already exists`);L[i]=dNorm(p.shot);break}
  case 'remove':{if(i<0)return err.push(`no shot ${p.id}`);if(isLeg(p.id))return err.push(`${p.id} is hand-built and can be retimed but not removed yet`);const u=st.addons.find(a=>a.when&&a.when.shots.includes(p.id));if(u)return err.push(`addon ${u.id} is timed to ${p.id}; update or remove it first`);L.splice(i,1);break}
  case 'move':{if(i<0)return err.push(`no shot ${p.id}`);if(isLeg(p.id))return err.push(`${p.id} is hand-built; its place in the story is fixed`);
   if(!Number.isInteger(p.at)||p.at<1||p.at>=L.length)return err.push(`move at must be 1..${L.length-1}`);L.splice(p.at,0,L.splice(i,1)[0]);break}
  case 'retime':{if(i<0)return err.push(`no shot ${p.id}`);const mn=isLeg(p.id)?.2:.1;if(!Number.isFinite(p.dur)||p.dur<mn||p.dur>60)return err.push(`dur must be ${mn}..60 s`);L[i].dur=+p.dur;break}
  default:return err.push('shots action must be insert|replace|remove|move|retime')}
 D_DIRTY.add('edit').add('motion')}
function dispatch(payload){
 if(typeof payload==='string'){try{payload=JSON.parse(payload)}catch(e){return{ok:false,errors:['not valid JSON: '+e.message]}}}
 const errors=[],next=structuredClone(STATE);D_DIRTY.clear();dApply(next,payload,errors);
 if(errors.length){D_DIRTY.clear();return{ok:false,errors}}
 if(payload.dryRun){D_DIRTY.clear();return{ok:true,dryRun:true}}
 D_HIST.push(structuredClone(STATE));if(D_HIST.length>100)D_HIST.shift();D_FUT.length=0;
 Object.assign(STATE,next);const changed=[...D_DIRTY];dFlush();dNotify();return{ok:true,changed}}
function dNotify(){for(const f of D_LISTEN){try{f()}catch(e){console.error('[director] listener failed',e)}}}
function dRestore(from,to){if(!from.length)return false;to.push(structuredClone(STATE));Object.assign(STATE,from.pop());D_DIRTY.add('look').add('motion').add('edit').add('cues').add('addons');dFlush();dNotify();return true}
function dFlush(){
 if(D_DIRTY.has('cues'))H.invalidateSound();
 if(D_DIRTY.has('addons'))addonReconcile();
 if(D_DIRTY.has('look'))H.applyLook(STATE.look);
 if(D_DIRTY.has('edit'))H.afterEdit(STATE.shots);
 if(D_DIRTY.has('motion')||D_DIRTY.has('edit'))H.invalidateMotion();
 D_DIRTY.clear();H.redraw()}
// curve layer: procedural value in, overridden value out (absolute seconds until the shot list is wired)
function dSample(keys,x){if(x<=keys[0][0])return keys[0][1];
 for(let i=1;i<keys.length;i++){const [t1,v1,e='linear']=keys[i],[t0,v0]=keys[i-1];if(x<=t1)return v0+(v1-v0)*D_EASE[e]((x-t0)/((t1-t0)||1))}
 return keys[keys.length-1][1]}
function layer(ch,base,tt){let v=base;if(!STATE.curves.length)return v;
 let sa,hit=0;for(const c of STATE.curves){if(c.channel!==ch)continue;let x;if(c.shot){sa=sa||H.shotAt(tt);if(!sa||sa.shot.id!==c.shot)continue;x=dSample(c.keys,sa.lt)}else x=dSample(c.keys,tt);v=c.mode==='replace'?x:c.mode==='add'?v+x:v*x;hit=1}
 return hit?Math.min(D_CHANNELS[ch][1],Math.max(D_CHANNELS[ch][0],v)):v}
// ===== action clips: short, editable lists of engine-owned actions for one target over a time range =====
// STATE.clips: [{id, target:'flea'|'camera'|'creature', start, end, actions:[{type, duration, to?, amount?, by?}]}]
// The engine interpolates; the model (or the user) only supplies the list. Same validation/undo as everything else.
const CLIP_TYPES={flea:['turn','lookAt','hold','crouch','move'],camera:['turn','lookAt','hold','crouch','move'],creature:['hold','crouch','move']};
const CLIP_AMOUNT={flea:[.3,1,.72],camera:[0,20,.6],creature:[0,20,1.5]};   // [min,max,default]
const CLIP_MOVE={flea:20,camera:200,creature:200},CLIP_REL=.35,CLIP_MAXACT=12;
let CLIP_PREVIEW=null;
function clipTos(target){return [...D_ENTS,'camera'].filter(x=>!(target==='flea'&&x.startsWith('flea')))}
function dNormClip(c,err,st,ignoreId){
 if(!c||typeof c!=='object')return err.push('clip must be an object'),null;
 if(typeof c.id!=='string'||!D_ID.test(c.id))return err.push('clip id must be lowercase letters, digits, dashes'),null;
 const tg=c.target;if(!CLIP_TYPES[tg])return err.push(`clip target must be ${Object.keys(CLIP_TYPES).join('|')}`),null;
 const dur=H.totalDur();if(typeof c.start!=='number'||!(c.start>=0&&c.start<dur))return err.push(`clip start must be 0..${dur.toFixed(2)} s`),null;
 if(!Array.isArray(c.actions)||!c.actions.length||c.actions.length>CLIP_MAXACT)return err.push(`clip needs 1..${CLIP_MAXACT} actions`),null;
 const acts=[];let sum=0;
 for(const [i,a] of c.actions.entries()){const at=`action ${i+1}`;
  if(!a||typeof a!=='object')return err.push(`${at} must be an object`),null;
  if(!CLIP_TYPES[tg].includes(a.type))return err.push(`${at}: ${tg} actions are ${CLIP_TYPES[tg].join(', ')} (got ${JSON.stringify(a.type)})`),null;
  if(typeof a.duration!=='number'||!(a.duration>=.05&&a.duration<=10))return err.push(`${at}: duration must be .05..10 s`),null;
  const o={type:a.type,duration:+a.duration.toFixed(3)};sum+=o.duration;
  if(a.type==='turn'||a.type==='lookAt'){const to=a.to??(tg==='flea'?'creature':'flea');if(!(clipTos(tg).includes(to)||dVec(to)))return err.push(`${at}: to must be ${clipTos(tg).join('|')} or [x,y,z]`),null;o.to=Array.isArray(to)?to.slice():to}
  if(a.type==='crouch'){const [lo,hi,df]=CLIP_AMOUNT[tg],v=a.amount??df;if(typeof v!=='number'||v<lo||v>hi)return err.push(`${at}: amount must be ${lo}..${hi}${tg==='flea'?' (leg length factor; lower = deeper)':' (units down)'}`),null;o.amount=v}
  if(a.type==='move'){const lim=CLIP_MOVE[tg];if(!(Array.isArray(a.by)&&a.by.length===3&&a.by.every(x=>typeof x==='number'&&Math.abs(x)<=lim)))return err.push(`${at}: by must be [x,y,z] within ±${lim}`),null;o.by=a.by.slice()}
  acts.push(o)}
 let end=typeof c.end==='number'?c.end:c.start+sum;if(!(end>c.start))return err.push('clip end must be after start'),null;end=Math.max(end,c.start+sum);
 if(end>dur+1e-9)return err.push(`clip runs past the end of the film (${end.toFixed(2)} > ${dur.toFixed(2)} s)`),null;
 const n={id:c.id,target:tg,start:+c.start.toFixed(3),end:+end.toFixed(3),actions:acts};
 const clash=(st?st.clips:[]).find(x=>x.id!==n.id&&x.id!==ignoreId&&x.target===tg&&x.start<n.end&&n.start<x.end);if(clash)return err.push(`overlaps clip ${clash.id} on ${tg} (${clash.start}-${clash.end} s)`),null;
 return n}
function dClips(st,p,err){
 if(p.action==='remove'){const i=st.clips.findIndex(x=>x.id===(p.id??p.clip?.id));if(i<0)return err.push(`no clip ${p.id??p.clip?.id}`);st.clips.splice(i,1)}
 else if(p.action==='upsert'){const n=dNormClip(p.clip,err,st);if(!n)return;const i=st.clips.findIndex(x=>x.id===n.id);if(i>=0)st.clips[i]=n;else st.clips.push(n)}
 else return err.push('clip action must be upsert|remove');
 D_DIRTY.add('motion')}
const cEase=u=>u<=0?0:u>=1?1:u*u*(3-2*u);
// what the clips ask of `target` at film time tt; null when none applies
function clipEval(target,tt){
 let c=null;const pv=CLIP_PREVIEW&&CLIP_PREVIEW.target===target?CLIP_PREVIEW:null;
 if(pv&&tt>=pv.start&&tt<=pv.end+CLIP_REL)c=pv;
 else for(const x of STATE.clips){if(x.target!==target||(pv&&x.id===pv.id))continue;if(tt>=x.start&&tt<=x.end+CLIP_REL){c=x;break}}
 if(!c)return null;
 const r=tt<=c.end?1:1-cEase((tt-c.end)/CLIP_REL),lt=tt-c.start;
 const o={id:c.id,turnTo:null,turnW:0,lookTo:null,lookW:0,crouch:null,crouchW:0,by:[0,0,0]};let acc=0;
 for(const a of c.actions){const k=cEase((lt-acc)/a.duration);acc+=a.duration;if(k<=0)break;
  if(a.type==='turn'){o.turnTo=a.to;o.turnW=k}
  else if(a.type==='lookAt'){o.lookTo=a.to;o.lookW=k}
  else if(a.type==='crouch'){o.crouch=a.amount;o.crouchW=k}
  else if(a.type==='move'){for(let i=0;i<3;i++)o.by[i]+=a.by[i]*k}}
 o.turnW*=r;o.lookW*=r;o.crouchW*=r;o.by=o.by.map(x=>x*r);return o}
function previewClip(c){const err=[];if(c==null){CLIP_PREVIEW=null;H.invalidateMotion();H.redraw();return{ok:true}}
 const n=dNormClip(c,err,STATE,c&&c.id);if(!n)return{ok:false,errors:err};CLIP_PREVIEW=n;H.invalidateMotion();H.redraw();return{ok:true,clip:structuredClone(n)}}
function acceptPreview(){if(!CLIP_PREVIEW)return{ok:false,errors:['nothing to accept']};const c=CLIP_PREVIEW;CLIP_PREVIEW=null;const r=dispatch({op:'clip',action:'upsert',clip:c});if(!r.ok){CLIP_PREVIEW=c;H.redraw()}return r}
// ===== film handles: what add-ons may touch in the hand-built film =====
// Named groups of the film's own objects (host.filmTargets). Add-ons change them only through these
// calls, only while their update() runs, and every change is undone before the next frame, so the
// film's own state (and its timing, which is not reachable here at all) can never be corrupted.
const OVR=[],OVR_KEYS=new Set();let OVR_OPEN=false,OVR_WARNED=false;
const FILM_NAMES=()=>Object.keys(H.filmTargets);
function filmObjs(n){const f=H.filmTargets[n];if(!f)throw new Error(`unknown film name "${n}" (see film.names())`);return f().filter(Boolean)}
function filmMats(objs){const s=new Set();for(const o of objs)o.traverse(x=>{const m=x.material;(Array.isArray(m)?m:m?[m]:[]).forEach(y=>s.add(y))});return [...s]}
function remember(o,prop){const k=o.uuid+'|'+prop;if(OVR_KEYS.has(k))return;OVR_KEYS.add(k);
 if(prop==='visible'){const v=o.visible;OVR.push(()=>{o.visible=v})}
 else if(prop==='position'){const v=o.position.clone();OVR.push(()=>o.position.copy(v))}
 else if(prop==='scale'){const v=o.scale.clone();OVR.push(()=>o.scale.copy(v))}
 else if(prop==='rotation'){const v=o.rotation.clone();OVR.push(()=>o.rotation.copy(v))}
 else if(prop==='color'){const v=o.color.clone();OVR.push(()=>o.color.copy(v))}
 else if(prop==='opacity'){const op=o.opacity,tr=o.transparent;OVR.push(()=>{o.opacity=op;if(o.transparent!==tr){o.transparent=tr;o.needsUpdate=true}})}}
function filmRestore(){for(let i=OVR.length-1;i>=0;i--)OVR[i]();OVR.length=0;OVR_KEYS.clear()}
function guard(){if(OVR_OPEN)return true;if(!OVR_WARNED){OVR_WARNED=true;console.warn('[director] film.* changes only work inside an add-on\'s update(); ignored')}return false}
const num=(v,a,b,what)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<a||v>b)throw new Error(`${what} must be a number ${a}..${b}`);return v};
const vec3=(v,lim,what)=>{if(!Array.isArray(v)||v.length!==3||!v.every(x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=lim))throw new Error(`${what} must be [x,y,z] within ±${lim}`);return v};
const film=Object.freeze({
 names:()=>FILM_NAMES(),
 hide(n){const os=filmObjs(n);if(!guard())return;for(const o of os){remember(o,'visible');o.visible=false}},
 show(n){const os=filmObjs(n);if(!guard())return;for(const o of os){remember(o,'visible');o.visible=true}},
 fade(n,k){num(k,0,1,'fade amount');const ms=filmMats(filmObjs(n));if(!guard())return;for(const m of ms){remember(m,'opacity');if(!m.transparent){m.transparent=true;m.needsUpdate=true}m.opacity*=k}},
 color(n,hex){if(typeof hex!=='string'||!/^#[0-9a-f]{6}$/i.test(hex))throw new Error('color must be "#rrggbb"');const ms=filmMats(filmObjs(n)).filter(m=>m.color);if(!guard())return;for(const m of ms){remember(m,'color');m.color.set(hex)}},
 offset(n,d){vec3(d,1e4,'offset');const os=filmObjs(n);if(!guard())return;for(const o of os){remember(o,'position');o.position.x+=d[0];o.position.y+=d[1];o.position.z+=d[2]}},
 scale(n,k){num(k,.01,100,'scale');const os=filmObjs(n);if(!guard())return;for(const o of os){remember(o,'scale');o.scale.multiplyScalar(k)}},
 rotate(n,r){vec3(r,25.2,'rotate');const os=filmObjs(n);if(!guard())return;for(const o of os){remember(o,'rotation');o.rotation.x+=r[0];o.rotation.y+=r[1];o.rotation.z+=r[2]}},
 // read-only
 position(n){const o=filmObjs(n)[0];return o?o.getWorldPosition(new H.THREE.Vector3()).toArray():null},
 isVisible(n){return filmObjs(n).some(o=>o.visible)},
 shotAt:x=>api.shotAt(x),shots:()=>api.shots,time:()=>H.time()});
// ===== engine misses: requests the Director could not express, kept for a later engine pass =====
const MISS_KEY='puddle-film-engine-misses';
function missRead(){try{return JSON.parse(localStorage.getItem(MISS_KEY)||'[]')}catch(e){return[]}}
function missWrite(a){try{localStorage.setItem(MISS_KEY,JSON.stringify(a.slice(-200)))}catch(e){}missUI()}
function logMiss(request,note){const a=missRead();a.push({at:new Date().toISOString(),request:String(request||'(pasted router reply)').slice(0,500),note:String(note||'').slice(0,800)});missWrite(a)}
function missText(){const a=missRead();if(!a.length)return 'No engine misses logged.';
 return `Puddle film: ${a.length} request${a.length>1?'s':''} the Director could not do (needs engine changes)\n\n`+a.map((m,i)=>`${i+1}. "${m.request}"\n   router note: ${m.note}\n   (${m.at.slice(0,16).replace('T',' ')})`).join('\n\n')}
async function copyMisses(){const txt=missText();try{await navigator.clipboard.writeText(txt);return{ok:true,count:missRead().length,text:txt}}catch(e){return{ok:false,count:missRead().length,text:txt}}}
function clearMisses(){missWrite([]);return true}
function missUI(){const b=document.getElementById('missCopy');if(b)b.textContent=`Copy engine misses (${missRead().length})`}
// ===== add-ons: declared in STATE.addons (plain JSON), run by a reconciler that owns the live objects =====
// STATE entry: {id, slot, url | src, params, transform:{pos,rot,scale}, when:{shots:[ids]}, enabled}
// Live side (never in STATE): ADDON_RT id -> {key, inst, root, status, error, token}
const ADDON_SLOTS=['prop','fx','overlay','character','environment','camera-fx','sky','tweak','tweak-2','tweak-3','tweak-4'];
const ADDON_RT=new Map();let ADDON_TOKEN=0,ADDON_SETTLE=Promise.resolve();
function dCheckJSON(v,depth=0){if(depth>4)return 'params nest too deep (max 4)';if(v===null||typeof v==='boolean'||typeof v==='string')return typeof v==='string'&&v.length>2000?'param strings max 2000 chars':'';
 if(typeof v==='number')return Number.isFinite(v)?'':'param numbers must be finite';
 if(Array.isArray(v)){if(v.length>256)return 'param arrays max 256 items';for(const x of v){const e=dCheckJSON(x,depth+1);if(e)return e}return ''}
 if(typeof v==='object'){const k=Object.keys(v);if(k.length>64)return 'param objects max 64 keys';for(const x of k){if(!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(x))return `bad param key ${x}`;const e=dCheckJSON(v[x],depth+1);if(e)return e}return ''}
 return 'params must be plain JSON'}
function dCheckAddon(a,st){if(!a||typeof a!=='object')return 'addon must be an object';
 if(typeof a.id!=='string'||!D_ID.test(a.id))return 'addon id must be lowercase letters, digits, dashes';
 if(!ADDON_SLOTS.includes(a.slot))return `slot must be one of ${ADDON_SLOTS.join(', ')}`;
 const hasU=a.url!=null,hasS=a.src!=null;if(hasU===hasS)return 'give exactly one of url or src';
 if(hasU){if(typeof a.url!=='string'||a.url.length>300)return 'url must be a short string';let u;try{u=new URL(a.url,location.href)}catch(e){return 'url is not valid'}
  if(u.origin!==location.origin)return 'url must be on this page\'s own origin (a relative path like ./addons/x.js)';if(!/\.m?js$/.test(u.pathname))return 'url must point to a .js module'}
 if(hasS&&(typeof a.src!=='string'||a.src.length>100000||!/export\s+default/.test(a.src)))return 'src must be an ES module string (max 100 KB) with export default';
 if(a.params!=null){if(typeof a.params!=='object'||Array.isArray(a.params))return 'params must be an object';const e=dCheckJSON(a.params);if(e)return e;if(JSON.stringify(a.params).length>8192)return 'params max 8 KB'}
 const tr=a.transform;if(tr!=null){if(typeof tr!=='object')return 'transform must be an object';for(const k of Object.keys(tr))if(!['pos','rot','scale'].includes(k))return `unknown transform key ${k}`;
  if(tr.pos!=null&&!dVec(tr.pos))return 'transform.pos must be [x,y,z]';if(tr.rot!=null&&!(dVec(tr.rot)&&tr.rot.every(x=>Math.abs(x)<=25.2)))return 'transform.rot must be [x,y,z] radians (|x| ≤ 25.2)';
  if(tr.scale!=null&&!(typeof tr.scale==='number'&&tr.scale>=.01&&tr.scale<=100))return 'transform.scale must be .01..100'}
 if(a.when!=null){if(typeof a.when!=='object'||!Array.isArray(a.when.shots)||!a.when.shots.length)return 'when must be {shots:[shot ids]}';const ids=new Set(st.shots.map(x=>x.id));for(const x of a.when.shots)if(!ids.has(x))return `when.shots: no shot ${x}`}
 if(a.enabled!=null&&typeof a.enabled!=='boolean')return 'enabled must be true or false';
 return ''}
function dNormAddon(a){const o={id:a.id,slot:a.slot,params:structuredClone(a.params??{}),transform:{pos:a.transform?.pos?.slice()??[0,0,0],rot:a.transform?.rot?.slice()??[0,0,0],scale:a.transform?.scale??1},enabled:a.enabled??true};
 if(a.url!=null)o.url=a.url;else o.src=a.src;if(a.when)o.when={shots:a.when.shots.slice()};return o}
// a whole saved state, rebuilt from the defaults through the same checks as single edits
function dLoad(st,p,err){const v=p.state;if(!v||typeof v!=='object')return err.push('load needs a state object');if(v.version!==1)return err.push('saved state has an unknown version');
 const fresh=structuredClone(D_DEFAULT);for(const k of Object.keys(st))delete st[k];Object.assign(st,fresh);const n0=err.length;
 const L=v.look||{},S=v.sound||{};
 const sets=[['look.flea.body',L.flea?.body],['look.flea.top',L.flea?.top],['look.flea.ink',L.flea?.ink],['look.flea.lips',L.flea?.lips],['look.creature.color',L.creature?.color],['look.creature.width',L.creature?.width],['look.palette',L.palette],['look.haze',L.haze],
  ['sound.master',S.master],['sound.bus.ambience',S.bus?.ambience],['sound.bus.fx',S.bus?.fx],['sound.bus.creature',S.bus?.creature],['sound.mute',S.mute],['sound.solo',S.solo]];
 for(const [path,val] of sets)if(val!==undefined)dApply(st,{op:'set',path,value:val},err);
 for(const [k,val] of Object.entries(S.cue||{}))dApply(st,{op:'set',path:'sound.cue.'+k,value:val},err);
 if(Array.isArray(v.shots)){const ids=v.shots.map(x=>x&&x.id),leg=ids.filter(x=>H.legacyIds.includes(x));
  if(leg.join()!==H.legacyIds.join())err.push('saved shots must keep every hand-built shot, in order');
  else if(ids[0]!==H.legacyIds[0])err.push('saved shots must start with '+H.legacyIds[0]);
  else if(new Set(ids).size!==ids.length)err.push('saved shots have a repeated id');
  else{const out=[];for(const x of v.shots){if(!dCheckShot(x,err,H.legacyIds.includes(x.id)))break;out.push(dNorm(x))}if(err.length===n0)st.shots=out}}
 for(const c of v.curves||[])dApply(st,{op:'curve',action:'upsert',curve:c},err);
 for(const c of v.clips||[])dApply(st,{op:'clip',action:'upsert',clip:c},err);
 for(const a of v.addons||[]){if(st.addons.some(x=>x.slot===a?.slot))err.push(`saved add-ons share slot ${a?.slot}`);else dApply(st,{op:'addon',action:'add',addon:a},err)}
 if(err.length>n0)err.unshift('saved state could not be loaded:');
 D_DIRTY.add('look').add('motion').add('edit').add('cues').add('addons').add('sound')}
function dAddons(st,p,err){const L=st.addons;
 switch(p.action){
  case 'add':{const e=dCheckAddon(p.addon,st);if(e)return err.push(e);if(L.some(x=>x.id===p.addon.id))return err.push(`addon ${p.addon.id} already exists (use update)`);
   const occ=L.findIndex(x=>x.slot===p.addon.slot);if(occ>=0)L.splice(occ,1);L.push(dNormAddon(p.addon));break}
  case 'update':{const i=L.findIndex(x=>x.id===(p.id??p.addon?.id));if(i<0)return err.push(`no addon ${p.id??p.addon?.id}`);
   const m={...L[i],...p.addon,id:L[i].id};if(p.addon&&('url' in p.addon))delete m.src;if(p.addon&&('src' in p.addon))delete m.url;
   const e=dCheckAddon(m,st);if(e)return err.push(e);if(L.some((x,j)=>j!==i&&x.slot===m.slot))return err.push(`slot ${m.slot} is taken by ${L.find((x,j)=>j!==i&&x.slot===m.slot).id}`);L[i]=dNormAddon(m);break}
  case 'remove':{const i=L.findIndex(x=>x.id===p.id);if(i<0)return err.push(`no addon ${p.id}`);L.splice(i,1);break}
  default:return err.push('addon action must be add|update|remove')}
 D_DIRTY.add('addons')}
function addonKey(a){return JSON.stringify([a.slot,a.url??null,a.src??null])}
function addonDispose(id,why){const r=ADDON_RT.get(id);if(!r)return;ADDON_RT.delete(id);r.token=-1;
 if(r.inst&&typeof r.inst.dispose==='function'){try{r.inst.dispose()}catch(e){console.error(`[director] addon ${id}: dispose failed`,e)}}
 if(r.root){H.scene.remove(r.root);r.root.traverse(o=>{o.geometry?.dispose?.();const m=o.material;(Array.isArray(m)?m:m?[m]:[]).forEach(x=>x.dispose?.())})}}
function addonApply(r,a){r.root.position.set(...a.transform.pos);r.root.rotation.set(...a.transform.rot);r.root.scale.setScalar(a.transform.scale);r.params=a.params;r.when=a.when?.shots??null;r.enabled=a.enabled}
async function addonStart(a){const key=addonKey(a),root=new H.THREE.Group();root.name='addon:'+a.id;const r={key,inst:null,root,status:'loading',error:null,token:++ADDON_TOKEN};ADDON_RT.set(a.id,r);addonApply(r,a);H.scene.add(root);
 let url=a.url,blob=null;if(a.src!=null){blob=URL.createObjectURL(new Blob([a.src],{type:'text/javascript'}));url=blob}
 try{const mod=await import(/* @vite-ignore */url);if(r.token<0)return;const def=mod.default;if(!def||typeof def.install!=='function')throw new Error('module must export default { install(ctx) }');
  r.inst=def.install({THREE:H.THREE,root,film,scene:H.scene,camera:H.camera,renderer:H.renderer,params:structuredClone(a.params),id:a.id,slot:a.slot,layer,shotAt:x=>window.director.shotAt(x),shots:()=>window.director.shots,time:H.time})||{};
  if(r.token<0){try{r.inst.dispose?.()}catch(e){}return}r.status='running';H.redraw()}
 catch(e){console.error(`[director] addon ${a.id}: failed to start`,e);r.status='failed';r.error=e.message;H.scene.remove(root)}
 finally{if(blob)URL.revokeObjectURL(blob)}}
function addonReconcile(){const want=new Map(STATE.addons.map(a=>[a.id,a])),jobs=[];
 for(const [id,r] of [...ADDON_RT])if(!want.has(id)||want.get(id)&&addonKey(want.get(id))!==r.key)addonDispose(id);
 for(const a of STATE.addons){const r=ADDON_RT.get(a.id);
  if(!r)jobs.push(addonStart(a));
  else{const pc=JSON.stringify(r.params)!==JSON.stringify(a.params);addonApply(r,a);
   if(pc&&r.status==='running'){if(typeof r.inst.configure==='function'){try{r.inst.configure(structuredClone(a.params))}catch(e){console.error(`[director] addon ${a.id}: configure failed`,e)}}else{addonDispose(a.id);jobs.push(addonStart(a))}}}}
 ADDON_SETTLE=Promise.all(jobs);return ADDON_SETTLE}
function dAssetFrame(tt){if(!ADDON_RT.size)return;const sa=H.shotAt(tt);
 for(const [id,r] of ADDON_RT){if(r.status!=='running')continue;const on=r.enabled&&(!r.when||(sa&&r.when.includes(sa.shot.id)));r.root.visible=on;if(!on||typeof r.inst.update!=='function')continue;
  OVR_OPEN=true;try{r.inst.update(tt,{lt:sa?sa.lt:0,shot:sa?sa.shot.id:null,u:sa?sa.lt/sa.shot.dur:0,params:r.params,film})}
  catch(e){console.error(`[director] addon ${id}: update threw, unloading it (its STATE entry stays; edit or remove it to retry)`,e);r.status='failed';r.error=e.message;
   try{r.inst.dispose?.()}catch(_){}H.scene.remove(r.root)}
  finally{OVR_OPEN=false}}}
// convenience wrappers: they go through dispatch, so they are validated and undoable
function load(url,o={}){const id=o.id||('addon-'+(STATE.addons.length+1)),res=dispatch({op:'addon',action:'add',addon:{id,slot:o.slot||'prop',url,params:o.params,transform:o.transform,when:o.when}});return res.ok?ADDON_SETTLE.then(()=>({...res,id,status:ADDON_RT.get(id)?.status,error:ADDON_RT.get(id)?.error})):Promise.resolve(res)}
function loadSource(src,o={}){const id=o.id||('addon-'+(STATE.addons.length+1)),res=dispatch({op:'addon',action:'add',addon:{id,slot:o.slot||'prop',src,params:o.params,transform:o.transform,when:o.when}});return res.ok?ADDON_SETTLE.then(()=>({...res,id,status:ADDON_RT.get(id)?.status,error:ADDON_RT.get(id)?.error})):Promise.resolve(res)}
function unload(id){if(id==null)return dispatch({op:'batch',ops:STATE.addons.map(a=>({op:'addon',action:'remove',id:a.id}))});return dispatch({op:'addon',action:'remove',id})}
// ===== router prompt: built from the live whitelists, for a front-end that turns plain English into one Director reply =====
function routerPrompt(){
 const P=[],ln=x=>P.push(x);
 const paths=Object.entries(D_PATHS).map(([k,r])=>`  ${k}: ${r.type==='num'?`number ${r.min}..${r.max}`:r.type==='color'?'"#rrggbb"'+(r.nullable?' or null':''):r.type==='bool'?'true|false':r.type==='buslist'?`array of ${H.buses.join('|')} (no repeats)`:r.type==='palette'?'preset name or custom palette object (see PALETTE)':r.type}`);
 const chans=Object.entries(D_CHANNELS).map(([k,[a,b]])=>`  ${k}: final value ${a}..${b}`);
 const {EDIT,DUR}=H.edit(),shots=EDIT.map(e=>`  ${e.id}${H.legacyIds.includes(e.id)?' (hand-built)':''}: start ${e.start.toFixed(2)}s, dur ${e.dur}s, camera ${e.camera.kind}${Object.keys(e.beats||{}).length?', beats '+JSON.stringify(e.beats):''}`);
 ln(`You are the router for "Puddle film", a Three.js animation controlled by a Director. Turn the user's plain-English request into exactly ONE JSON object and nothing else (no prose, no code fences).`);
 ln(``);ln(`REPLY SHAPES (pick one):`);
 ln(`  {"kind":"payload","payload":<Director payload>}  - any change the schema below can express. Prefer this.`);
 ln(`  {"kind":"module","addon":{"id":"...","slot":"...","src":"<ES module source>","params":{...},"transform":{...},"when":{"shots":[...]}}}  - only when the request needs NEW geometry, a new shader or a new effect the schema cannot express.`);
 ln(`  {"kind":"engine","note":"<one or two sentences>"}  - the request needs a change to the film's core code: new motion or animation, new story beats, changing HOW a hand-built thing moves over time, reordering hand-built shots. Hiding, recolouring, fading, moving or scaling an existing thing at certain moments is NOT engine: use a film-handle add-on.`);
 ln(`  {"kind":"reject","reason":"<one sentence>"}  - the request is unclear, unsafe, or not about this film. Ask what you need in the reason.`);
 ln(`Never invent paths, channels, shot ids, entities, cue names, slots or keys that are not listed below. If a value would be out of range, do not clamp it silently: use the nearest allowed value only if the user's intent clearly allows it, otherwise reply "reject" and give the range.`);
 ln(``);ln(`DIRECTOR PAYLOADS:`);
 ln(`  {"op":"set","path":<PATH>,"value":<value>}`);
 ln(`  {"op":"curve","action":"upsert","curve":{"id":"<lowercase-id>","channel":<CHANNEL>,"mode":"replace"|"add"|"mul","keys":[[time,value,ease?],...],"shot":"<shot id, optional>"}}`);
 ln(`     time is seconds (shot-local when "shot" is given, else film time, >= 0). ease: ${Object.keys(D_EASE).join('|')}. replace keys must be inside the channel range; add keys within ± the range width; mul keys 0..10.`);
 ln(`  {"op":"curve","action":"remove","id":"<curve id>"}`);
 ln(`  {"op":"shots","action":"insert","at":<1..${EDIT.length}>,"shot":{"id":"...","dur":<0.1..60>,"beats":{},"camera":<CAMERA>}}`);
 ln(`  {"op":"shots","action":"replace","id":"<id>","shot":{...same id...}} | {"op":"shots","action":"retime","id":"<id>","dur":<s>} | {"op":"shots","action":"move","id":"<new shot>","at":<n>} | {"op":"shots","action":"remove","id":"<new shot>"}`);
 ln(`     Hand-built shots can be retimed (dur 0.2..60), given new beats or a new camera, but not removed, moved or renamed. Shots you insert can do anything. Insert "at" is never 0.`);
 ln(`  {"op":"addon","action":"add"|"update"|"remove", "addon":{...}, "id":"<for update/remove>"}`);
 ln(`  {"op":"clip","action":"upsert","clip":{"id":"<id>","target":"flea"|"camera"|"creature","start":<s>,"actions":[{"type":"turn"|"lookAt"|"hold"|"crouch"|"move","duration":<s>,"to":<entity>,"amount":<n>,"by":[x,y,z]}]}} | {"op":"clip","action":"remove","id":"<id>"}  - short engine-animated moves.`);
 ln(`  {"op":"batch","ops":[...]}  - several changes as one undo step. Add "dryRun":true to any payload to only validate.`);
 ln(``);ln(`PATHS (for "set"):`);P.push(...paths);
 ln(`  sound.cue.<name>: number -2..2 seconds (nudges a sound cue). Cue names: ${H.cueNames.join(', ')}`);
 ln(``);ln(`CHANNELS (for curves):`);P.push(...chans);
 ln(`  puddle.ripples scales the ripple rings on the puddle surface (0 = none, 1 = normal; the film itself has none during pov-drink).
  flea L/R are the flea's own left/right. creature.* changes the string guy's simulation (stiffness, damping, carry 0..1, wave, limb length).`);
 ln(``);ln(`CAMERA (shot.camera):`);
 ln(`  {"kind":"legacy"} hand-built camera (hand-built shots only make sense with this)`);
 ln(`  {"kind":"fixed","pos":[x,y,z],"look":[x,y,z],"fov":5..150}`);
 ln(`  {"kind":"track","target":<ENTITY>,"offset":[x,y,z],"lookOffset":[x,y,z],"dolly":0.05..40,"frame":"world"|"local","fov":5..150}`);
 ln(`  {"kind":"orbit","target":<ENTITY>,"radius":0.2..2000,"height":-500..2000,"from":deg,"to":deg,"lookOffset":[x,y,z],"fov":5..150}`);
 ln(`  {"kind":"pov","from":<ENTITY>,"at":<ENTITY>,"fov":5..150}`);
 ln(`  ENTITY: ${D_ENTS.map(x=>'"'+x+'"').join(', ')} or a point [x,y,z]. Kinds: ${H.cameraKinds.join(', ')}.`);
 ln(``);ln(`PALETTE (value of look.palette):`);
 ln(`  a preset: ${Object.keys(H.presets).map(x=>'"'+x+'"').join(', ')}`);
 ln(`  or an object with any of: ${Object.entries(WORLD_KEYS).map(([k,n])=>n==='preset'?`${k} (preset name)`:n===1?`${k} ("#rrggbb")`:`${k} (${n} colours, dark to light)`).join(', ')}. Not empty.`);
 ln(``);ln(`SOUND: buses ${H.buses.join(', ')} (ambience = wind, heat, drone, water; fx = one-off sounds; creature = the string guy's groan).`);
 ln(``);ln(`SHOTS NOW (${EDIT.length} shots, ${DUR.toFixed(2)}s):`);P.push(...shots);
 ln(``);ln(`ADD-ONS: slots ${ADDON_SLOTS.join(', ')}; one add-on per slot (adding into a taken slot replaces it). Current: ${STATE.addons.length?STATE.addons.map(a=>`${a.id} in ${a.slot}`).join(', '):'none'}.`);
 ln(`  addon fields: id (lowercase-dashes), slot, src (ES module source) or url (same-origin .js path), params (plain JSON, max 8 KB), transform {pos:[x,y,z], rot:[x,y,z] radians, scale .01..100}, when {shots:[existing shot ids]}, enabled.`);
 ln(`  Module contract: export default { id, install(ctx){ ... return { update(t, info){}, configure(params){}, dispose(){} } } }.`);
 ln(`  ctx = {THREE, root (a Group to add your objects to; the Director applies transform/visibility and removes it), scene, camera, renderer, params, id, slot, layer, shotAt, shots, time}. info = {lt, shot, u (0..1 through the shot), params}.`);
 ln(`  Module rules: no imports (use ctx.THREE), no network, no DOM, no timers; add objects only under ctx.root; dispose every geometry/material/texture you create; keep it deterministic in t (scrubbing jumps around).`);
 ln(``);ln(`FILM HANDLES (for add-ons that change the hand-built film, slots tweak..tweak-4):`);
 ln(`  info.film / ctx.film: hide(name), show(name), fade(name, 0..1), color(name,"#rrggbb"), offset(name,[x,y,z]), scale(name, .01..100), rotate(name,[x,y,z] radians); read-only: position(name), isVisible(name), names(), shotAt(t), shots(), time().`);
 ln(`  Changes only work inside update() and are undone automatically before the next frame, so set them every frame you want them. Use "when":{"shots":[...]} or info.shot / info.u to limit them in time.`);
 ln(`  Names: ${FILM_NAMES().join(', ')}.`);
 ln(`  Example (no ripples in pov-drink): {"kind":"module","addon":{"id":"no-pov-ripples","slot":"tweak","when":{"shots":["pov-drink"]},"src":"export default {install(){return{update(t,info){info.film.hide('puddle.ripples')}}}}"}}`);
 ln(`  Only answer "engine" when neither a payload nor a film-handle add-on can do it (new motion, new story beats, changing how a hand-built thing moves over time).`);
 ln(`  Scene units: the flea is about 1.7 tall; the puddle centre is [${H.units.puddle.map(x=>+x.toFixed(1)).join(',')}] with radius about 1.8; y is up.`);
 return P.join('\n')}
window.addEventListener('message',e=>{if(e.origin!==location.origin||!e.data||e.data.type!=='director')return;
 Promise.resolve(e.data.url?load(e.data.url):dispatch(e.data.payload)).then(r=>e.source&&e.source.postMessage({type:'director:result',result:r},e.origin))});

// router reply box: one JSON object from the router -> dispatch, add-on, or a note
function stripFence(s){s=String(s).trim();const m=/^```[a-z]*\s*([\s\S]*?)\s*```$/i.exec(s);return m?m[1]:s}
async function applyRouterReply(text,meta={}){let o;try{o=typeof text==='string'?JSON.parse(stripFence(text)):text}catch(e){return{ok:false,kind:null,message:'Not valid JSON: '+e.message}}
 if(!o||typeof o!=='object'||Array.isArray(o))return{ok:false,kind:null,message:'Expected one JSON object with "kind"'};
 switch(o.kind){
  case 'payload':{if(!o.payload||typeof o.payload!=='object')return{ok:false,kind:'payload',message:'payload reply needs a "payload" object'};
   const r=dispatch(o.payload);if(!r.ok)return{ok:false,kind:'payload',message:'Rejected: '+r.errors.join('; '),result:r};
   if(r.changed&&r.changed.includes('addons'))await ADDON_SETTLE;return{ok:true,kind:'payload',message:r.dryRun?'Valid (dry run, nothing applied)':'Applied'+(r.changed&&r.changed.length?' ('+r.changed.join(', ')+')':''),result:r}}
  case 'module':{const a=o.addon;if(!a||typeof a!=='object')return{ok:false,kind:'module',message:'module reply needs an "addon" object'};
   if(a.src==null)return{ok:false,kind:'module',message:'module reply needs addon.src (the ES module source)'};
   const r=dispatch({op:'addon',action:'add',addon:a});if(!r.ok)return{ok:false,kind:'module',message:'Rejected: '+r.errors.join('; '),result:r};
   await ADDON_SETTLE;const st=ADDON_RT.get(a.id);return st&&st.status==='running'?{ok:true,kind:'module',message:`Add-on ${a.id} running in slot ${a.slot}`,result:r}:{ok:false,kind:'module',message:`Add-on ${a.id} added but failed to start: ${st?st.error:'unknown error'} (undo to remove it)`,result:r}}
  case 'engine':{const note=typeof o.note==='string'&&o.note?o.note:'(no note given)';logMiss(meta.request,note);return{ok:true,kind:'engine',message:'Needs an engine change: '+note+' (logged for later)'}}
  case 'reject':return{ok:true,kind:'reject',message:'Router declined: '+(typeof o.reason==='string'&&o.reason?o.reason:'(no reason given)')};
  default:return{ok:false,kind:null,message:'Unknown kind '+JSON.stringify(o.kind)+': expected payload, module, engine or reject'}}}
const api={shotAt:x=>{const r=H.shotAt(x);return r&&{id:r.shot.id,index:r.shot.i,start:r.shot.start,dur:r.shot.dur,lt:r.lt}},totalDur:H.totalDur,
 get channels(){return structuredClone(D_CHANNELS)},cueNames:H.cueNames,buses:H.buses,paletteKeys:WORLD_KEYS,
 get cues(){return H.cues().filter(e=>e.name).map(e=>({name:e.name,shot:e.shot,offset:e.offset,nudge:STATE.sound.cue[e.name]||0}))},cameraKinds:H.cameraKinds,entities:D_ENTS,
 get shots(){return H.edit().EDIT.map(e=>({id:e.id,start:+e.start.toFixed(3),dur:e.dur,beats:e.beats,camera:e.camera}))},dispatch,undo:()=>dRestore(D_HIST,D_FUT),redo:()=>dRestore(D_FUT,D_HIST),load,loadSource,unload,
 get state(){return structuredClone(STATE)},previewClip,acceptPreview,get preview(){return CLIP_PREVIEW&&structuredClone(CLIP_PREVIEW)},clipTypes:CLIP_TYPES,clipAmounts:CLIP_AMOUNT,clipTargets:t=>clipTos(t),
 playback:{seek:x=>H.seek(x),play:b=>H.setPlaying(b),loop:r=>H.setLoop(r),time:()=>H.time(),isPlaying:()=>H.isPlaying()},
 film,filmNames:FILM_NAMES,misses:missRead,missesText:missText,copyMisses,clearMisses,logMiss,
 onChange(f){D_LISTEN.add(f);return()=>D_LISTEN.delete(f)},
 replaceState(state){const r=dispatch({op:'load',state});if(r.ok){D_HIST.length=0;D_FUT.length=0}return r},
 resetToOriginal(){return dispatch({op:'load',state:structuredClone(D_DEFAULT)})},routerPrompt,applyRouterReply,slots:ADDON_SLOTS,settled:()=>ADDON_SETTLE,
 get addons(){return STATE.addons.map(a=>({id:a.id,slot:a.slot,enabled:a.enabled,status:ADDON_RT.get(a.id)?.status??'stopped',error:ADDON_RT.get(a.id)?.error??null}))},
 get active(){return [...ADDON_RT.keys()]},
 // used when the film's code is swapped from the Ask box: carry undo history across, and stop add-ons without touching STATE
 history:{get(){return{h:structuredClone(D_HIST),f:structuredClone(D_FUT)}},set(x){if(!x)return;D_HIST.length=0;D_FUT.length=0;D_HIST.push(...(x.h||[]));D_FUT.push(...(x.f||[]))}},
 _disposeAll(){for(const [,r] of ADDON_RT){r.token=-1;try{r.inst?.dispose?.()}catch(e){}}ADDON_RT.clear()}};
window.director=api;
// Director panel under the film
{const $=id=>document.getElementById(id),say=(id,msg,ok)=>{$(id).textContent=msg;$(id).dataset.ok=ok};
 if($('dirGo')){
  $('dirGo').addEventListener('click',()=>{const r=dispatch($('dirIn').value);say('dirOut',r.ok?'Applied'+(r.changed&&r.changed.length?' ('+r.changed.join(', ')+')':''):'Rejected: '+r.errors.join('; '),r.ok)});
  $('dirPrompt').addEventListener('click',async()=>{const txt=routerPrompt();let ok=false;try{await navigator.clipboard.writeText(txt);ok=true}catch(e){}
   if(!ok){$('dirIn').value=txt;$('dirIn').select()}say('dirOut',ok?'Router prompt copied ('+txt.length+' characters)':'Clipboard blocked: the prompt is in the box above, selected',true)});
  $('dirUndo').addEventListener('click',()=>say('dirOut',api.undo()?'Undone':'Nothing to undo',true))}
 if($('missCopy')){missUI();$('missCopy').addEventListener('click',async()=>{const r=await copyMisses();say('missOut',r.count?(r.ok?`Copied ${r.count} to the clipboard. Paste it to Claude in the chat.`:'Clipboard blocked: run director.missesText() in the console.'):'Nothing logged yet.',r.ok||!r.count)});
  $('missClear').addEventListener('click',()=>{if(!missRead().length)return say('missOut','Nothing to clear.',true);if(confirm('Clear the logged engine misses?')){clearMisses();say('missOut','Cleared.',true)}})}
 if($('dirRouterGo'))$('dirRouterGo').addEventListener('click',async()=>{say('dirRouterOut','Working…',true);const r=await applyRouterReply($('dirRouterIn').value);say('dirRouterOut',r.message,r.ok)})}
return{STATE,layer,dAssetFrame,filmRestore,clipEval,api}}
