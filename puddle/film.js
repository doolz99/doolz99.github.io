// film.js — the Puddle film's engine. Loaded by boot.js, which can swap in edited sections from the Ask box.
// Sections start with a '//@section name — description' line and run to the next marker. Everything shares one scope.
import * as THREE from 'three';
import {createDirector} from './director.js';
import {LineSegments2} from 'three/addons/lines/LineSegments2.js';
import {LineSegmentsGeometry} from 'three/addons/lines/LineSegmentsGeometry.js';
import {LineMaterial} from 'three/addons/lines/LineMaterial.js';
export function start(ctx={}){
const $=id=>document.getElementById(id);
//@section shots — shot list, beats, every shot time (T_* values), shotAt(t)
// ===================== edit: the shot list drives every time in the film =====================
// Each shot: { id, dur, beats:{name: seconds-from-shot-start | {p: 0..1 of dur}}, camera:{kind} }.
// Legacy shots are the hand-built ones; their order is fixed, but they can be retimed. Absolute
// times (T3, T_SPIT, ...) are derived here, never written by hand.
const DEFAULT_SHOTS=[
 {id:'night',dur:11.8,beats:{dive:7.2}},{id:'sunrise',dur:9.8,beats:{runIn:3.3}},{id:'skid',dur:3.0},{id:'spit',dur:3.0,beats:{spit:1.45}},
 {id:'reveal',dur:6.6},{id:'mouth',dur:4.5},{id:'bend',dur:1.4},{id:'pov-drink',dur:5.2,beats:{press:5.1}},{id:'silhouette',dur:4.05},
 {id:'under-face',dur:9.15},{id:'under-hold',dur:5.0},{id:'dart',dur:6.55,beats:{rush:3.5,face:4.3,eye:4.9,mouth:5.4,pull:6.4}},
 {id:'burst-side',dur:1.6},{id:'burst-wide',dur:2.2},{id:'burst-far',dur:2.0},{id:'look-up',dur:2.2},{id:'pov-fall',dur:1.9},{id:'kick',dur:.55},
 {id:'flight',dur:3.3,beats:{land:1.1,touchdown:2.4}},{id:'lips',dur:1.5},{id:'eyes-water',dur:1.4},{id:'water',dur:1.2},{id:'eyes-creature',dur:1.0},
 {id:'crawl',dur:2.6},{id:'sigh-run',dur:3.7,beats:{run:3.2}},{id:'run-front',dur:7.2,beats:{zoom:3}}
].map(x=>({beats:{},camera:{kind:'legacy'},...x}));
const LEGACY_IDS=DEFAULT_SHOTS.map(x=>x.id);
let EDIT=[],EDITBY=new Map(),DUR=0;
let T_SNAP,T_DIVE,T_RUNIN,T3,T4,T5,T6,T7,T8,T9,T10,T11,T_SPIT,T_PRESS,T_DART,T_RUSH,T_FACE,T_EYE,T_MOUTH,T_PULLQ,T14,T15,T16,T17,T18,T19,T20,T_LAND,T_FL,T_A,T_B,T_C,T_D,T_E,T_F,T_RUN,T_G,T_H,TSK,UW_T=1e9,T_IN=99,FG=5;
const FVX=9,FVY=12;
function beatOf(e,k,d){const v=e&&e.beats?e.beats[k]:undefined;return v==null?d:(typeof v==='object'?v.p*e.dur:v)}
function rebuildEdit(list){let a=0;EDIT=list.map((x,i)=>{const e={...x,i,start:a};a+=x.dur;return e});EDITBY=new Map(EDIT.map(e=>[e.id,e]));DUR=a;
 const S=id=>EDITBY.get(id).start,B=(id,k,d)=>S(id)+beatOf(EDITBY.get(id),k,d);
 T_SNAP=S('sunrise');T_DIVE=B('night','dive',7.2);T_RUNIN=B('sunrise','runIn',3.3);T3=S('skid');T4=S('spit');T_SPIT=B('spit','spit',1.45);T5=S('reveal');T6=S('mouth');T7=S('bend');
 T8=S('pov-drink');T_PRESS=B('pov-drink','press',5.1);T9=S('silhouette');T10=S('under-face');T11=S('under-hold');
 T_DART=S('dart');T_RUSH=B('dart','rush',3.5);T_FACE=B('dart','face',4.3);T_EYE=B('dart','eye',4.9);T_MOUTH=B('dart','mouth',5.4);T_PULLQ=B('dart','pull',6.4);
 T14=S('burst-side');T15=S('burst-wide');T16=S('burst-far');T17=S('look-up');T18=S('pov-fall');T19=S('kick');T20=S('flight');T_LAND=B('flight','land',1.1);T_FL=B('flight','touchdown',2.4);
 T_A=S('lips');T_B=S('eyes-water');T_C=S('water');T_D=S('eyes-creature');T_E=S('crawl');T_F=S('sigh-run');T_RUN=B('sigh-run','run',3.2);T_G=S('run-front');T_H=B('run-front','zoom',3);
 TSK=T3;UW_T=T10;FG=FVY/Math.max(.3,T_FL-T20)}
function shotAt(tt){if(!EDIT.length)return null;let lo=0,hi=EDIT.length-1;if(tt<=0)return{shot:EDIT[0],lt:Math.max(0,tt)};
 while(lo<hi){const m=(lo+hi+1)>>1;if(EDIT[m].start<=tt)lo=m;else hi=m-1}return{shot:EDIT[lo],lt:tt-EDIT[lo].start}}
function totalDur(){return DUR}
rebuildEdit(DEFAULT_SHOTS);

const cl=(x,a,b)=>Math.min(b,Math.max(a,x));
const ss=(a,b,x)=>{const u=cl((x-a)/(b-a),0,1);return u*u*(3-2*u)};
const lerp=(a,b,u)=>a+(b-a)*u;
//@section setup — helpers (V, C, lerp, cl, ss, rngF, flat), renderer, canvas sizing, heat-haze shader
const PI=Math.PI,HP=PI/2;
const V=(x=0,y=0,z=0)=>new THREE.Vector3(x,y,z);
function rngF(s){return()=>{s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const C=h=>new THREE.Color(h);
const flat=(col,o={})=>new THREE.MeshBasicMaterial({color:col,fog:false,...o});

const cv=$('c'),frame=$('frame');
const R=new THREE.WebGLRenderer({canvas:cv,antialias:true,preserveDrawingBuffer:true});
R.outputColorSpace=THREE.SRGBColorSpace;
const scene=new THREE.Scene();
const cam=new THREE.PerspectiveCamera(26,16/9,.25,20000);
let W=0,H=0;
// heat haze: render the scene to a texture, then wobble it on a full-screen quad
const HRT=new THREE.WebGLRenderTarget(4,4,{samples:4,colorSpace:THREE.SRGBColorSpace,stencilBuffer:true});
const HCAM=new THREE.OrthographicCamera(-1,1,1,-1,0,1),HSC=new THREE.Scene();
const HMAT=new THREE.ShaderMaterial({uniforms:{tex:{value:HRT.texture},time:{value:0},amt:{value:0},hy:{value:.5}},depthTest:false,depthWrite:false,
 vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:`uniform sampler2D tex;uniform float time,amt,hy;varying vec2 vUv;
 void main(){vec2 uv=vUv;float near=exp(-pow((uv.y-hy)/.22,2.));float b=amt*(.25+.75*near);
  float o=sin(uv.y*140.+time*6.3+sin(uv.x*9.+time*1.7)*2.)*.0022+sin(uv.y*53.-time*3.9+uv.x*5.)*.0016;
  uv.x+=o*b;uv.y+=sin(uv.x*70.+time*4.6)*.0011*b*(.5+.5*sin(uv.y*30.+time*2.));
  gl_FragColor=texture2D(tex,uv);
  #include <colorspace_fragment>
 }`});
HSC.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),HMAT));
const lineMat=new LineMaterial({color:0x07060b,linewidth:2.6,fog:true});
function size(){const w=frame.clientWidth,h=frame.clientHeight;if(w===W&&h===H)return;W=w;H=h;const pr=Math.min(2,devicePixelRatio||1);R.setPixelRatio(pr);R.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix();lineMat.resolution.set(w*pr,h*pr);HRT.setSize(w*pr,h*pr)}

const GRADGL=`uniform float mode;
float bay(vec2 p){ivec2 q=ivec2(mod(p,4.));int i=q.x+q.y*4;float m[16]=float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);return (m[i]+.5)/16.;}
vec3 grad(vec3 a,vec3 b,float f,vec3 flatc){
 if(mode<.5)return f<.5?a:b;
 if(mode<1.5)return flatc;
 if(mode<2.5)return mix(a,b,smoothstep(0.,1.,f));
 if(mode<3.5)return f>bay(floor(gl_FragCoord.xy/2.))?b:a;
 vec2 p=mat2(.7071,-.7071,.7071,.7071)*gl_FragCoord.xy/7.;vec2 g=fract(p)-.5;return length(g)<sqrt(f)*.62?b:a;}`;
//@section sky — night and dawn sky bands, stars, halos, moon
// ---------- sky: hard flat bands, shifting toward pre-dawn ----------
const NIGHT=['#0b0f26','#121a3a','#1f2c56','#3a4a7e'].map(C),DAWN=['#141638','#24275a','#3b3a78','#7a5c92'].map(C);
const sky=new THREE.Mesh(new THREE.SphereGeometry(9000,32,16),new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,
 uniforms:{mode:{value:0},c0:{value:NIGHT[0].clone()},c1:{value:NIGHT[1].clone()},c2:{value:NIGHT[2].clone()},c3:{value:NIGHT[3].clone()}},
 vertexShader:'varying vec3 p;void main(){p=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
 fragmentShader:GRADGL+'uniform vec3 c0,c1,c2,c3;varying vec3 p;vec3 col(float i){return i<.5?c3:i<1.5?c2:i<2.5?c1:c0;}void main(){float e=max(p.y,0.);float x=e<.021?e/.021:e<.045?1.+(e-.021)/.024:e<.08?2.+(e-.045)/.035:3.;float i=min(floor(x),2.),f=x-i;vec3 c=grad(col(i),col(i+1.),f,c1);gl_FragColor=vec4(c,1.);\n#include <colorspace_fragment>\n}'}));
scene.add(sky);
// stars
let STARM;const HALO=[],ROCKM=[],RIDGE=[];let MOONM;
{const r=rngF(9),P=[];for(let i=0;i<260;i++){const a=r()*PI*2,e=.05+Math.pow(r(),.6)*1.3;P.push(Math.cos(a)*Math.cos(e)*8000,Math.sin(e)*8000,Math.sin(a)*Math.cos(e)*8000)}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(P,3));
 scene.add(new THREE.Points(g,STARM=new THREE.PointsMaterial({color:0xe9e3c8,size:2,sizeAttenuation:false,fog:false,depthWrite:false})))}

// ---------- moon: flat crescent ----------
const moonG=new THREE.Group();scene.add(moonG);
{const s=new THREE.Shape();s.absarc(0,0,1,-PI*.62,PI*.62,true);s.absarc(.42,0,.82,PI*.56,-PI*.56,false);
 const m=new THREE.Mesh(new THREE.ShapeGeometry(s,40),flat(0xf2e5ad));MOONM=m.material;moonG.add(m);for(const [r,o] of [[1.9,.07],[2.9,.04],[4.2,.025]]){const h=new THREE.Mesh(new THREE.CircleGeometry(r,48),flat(0xbfc4ff,{transparent:true,opacity:o,depthWrite:false}));HALO.push(h.material);h.position.set(.2,0,-.5);moonG.add(h)}moonG.scale.setScalar(24)}

//@section ground — ground plane, dunes, ridges
// ---------- ground and dunes ----------
const GN=['#221e34','#2b2641','#35304e','#443c62','#55497a'].map(C),GD=['#2a2238','#352b45','#433553','#5a4568','#7a5a82'].map(C);
const ground=new THREE.Mesh(new THREE.PlaneGeometry(16000,16000,1,1),new THREE.ShaderMaterial({uniforms:{mode:{value:0},g0:{value:GN[0].clone()},g1:{value:GN[1].clone()},g2:{value:GN[2].clone()},g3:{value:GN[3].clone()},g4:{value:GN[4].clone()},cp:{value:V()}},
 vertexShader:'varying vec3 wp;void main(){vec4 w=modelMatrix*vec4(position,1.);wp=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}',
 fragmentShader:GRADGL+'uniform vec3 g0,g1,g2,g3,g4,cp;varying vec3 wp;vec3 col(float i){return i<.5?g0:i<1.5?g1:i<2.5?g2:i<3.5?g3:g4;}void main(){float d=length(wp.xz-cp.xz);float x=d<3.?0.:d<10.?(d-3.)/7.:d<40.?1.+(d-10.)/30.:d<200.?2.+(d-40.)/160.:d<1200.?3.+(d-200.)/1000.:4.;float i=min(floor(x),3.),f=x-i;vec3 c=grad(col(i),col(i+1.),f,g2);gl_FragColor=vec4(c,1.);\n#include <colorspace_fragment>\n}'}));
ground.rotation.x=-HP;scene.add(ground);
function dune(pts,col,z,y=0){const s=new THREE.Shape();s.moveTo(pts[0][0],-2);for(const [x,h] of pts)s.lineTo(x,h);s.lineTo(pts[pts.length-1][0],-2);const m=new THREE.Mesh(new THREE.ShapeGeometry(s),flat(col));m.position.set(0,y,z);scene.add(m);return m}
function ridge(x0,x1,base,amp,n,seed){const r=rngF(seed),p=[];for(let i=0;i<=n;i++){const u=i/n;p.push([lerp(x0,x1,u),base+amp*(Math.sin(u*PI*2.3+seed)*.5+.5)*(.6+.4*r())])}return p}
RIDGE.push(dune(ridge(-9000,9000,0,30,90,3),0x2f2948,-6500).material);
RIDGE.push(dune(ridge(-5000,5000,0,9,80,5),0x3a3354,-3200).material);
{const r=rngF(21);for(let i=0;i<0;i++){const z=-30-Math.pow(r(),1.6)*900,g=new THREE.Mesh(new THREE.DodecahedronGeometry(.3+r()*1.4,0),flat(r()<.5?0x231f37:0x2a2541));ROCKM.push(g.material);g.scale.y=.5;g.position.set((r()-.5)*z*.45,0,z);g.rotation.y=r()*6;scene.add(g)}}

//@section puddle — puddle shape and position (PX, PZ), wet sand, glints, rim, reflection meshes
// ---------- puddle ----------
const PX=25,PZ=-800,PSX=4.2,PSZ=1.5;
function blobGeo(seed,amp,n=72){const r=rngF(seed),ph=[r()*6.28,r()*6.28,r()*6.28,r()*6.28],sh=new THREE.Shape();
 for(let i=0;i<=n;i++){const a=i/n*PI*2,k=1+amp*(.5*Math.sin(3*a+ph[0])+.3*Math.sin(5*a+ph[1])+.2*Math.sin(9*a+ph[2])+.12*Math.sin(14*a+ph[3]));const x=Math.cos(a)*k,y=Math.sin(a)*k;i?sh.lineTo(x,y):sh.moveTo(x,y)}return new THREE.ShapeGeometry(sh)}
const puddle=new THREE.Mesh(blobGeo(7,.035),flat(0x48436c,{polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-4,stencilWrite:true,stencilRef:1,stencilFunc:THREE.AlwaysStencilFunc,stencilZPass:THREE.ReplaceStencilOp}));puddle.rotation.x=-HP;puddle.scale.set(PSX,PSZ,1);puddle.position.set(PX,.012,PZ);scene.add(puddle);
const rim=new THREE.Group();rim.visible=false;scene.add(rim);
const WETM=flat(0x9a7a55,{polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2}),GLINTM=flat(0xdfeaf2,{transparent:true,opacity:.55,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-6,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc}),DEEPM=flat(0x000000,{transparent:true,opacity:.18,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-5,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc});
{const add=(g,m,x,z,sx,sz,ro,y)=>{const b=new THREE.Mesh(g,m);b.rotation.x=-HP;b.rotation.z=ro;b.position.set(x,y,z);b.scale.set(sx,sz,1);b.renderOrder=m===WETM?0:1;rim.add(b);return b};
 add(blobGeo(11,.12),WETM,0,0,1.14,1.12,0,-.004);
 const r=rngF(33);for(let i=0;i<7;i++){const a=r()*6.28,d=1.02+r()*.12;add(blobGeo(40+i,.3,40),WETM,Math.cos(a)*d,Math.sin(a)*d,.12+r()*.16,.08+r()*.1,r()*6,-.004)}
 add(blobGeo(5,.25),DEEPM,.06,-.03,.62,.55,.4,.004);add(blobGeo(6,.3),DEEPM,-.1,.08,.36,.3,1.1,.005);
 for(let i=0;i<6;i++){const a=r()*6.28,d=r()*.75;add(blobGeo(60+i,.35,40),GLINTM,Math.cos(a)*d,Math.sin(a)*d,.08+r()*.2,.03+r()*.06,r()*6,.006)}}
const rings=[];for(let i=0;i<4;i++){const m=new THREE.Mesh(new THREE.RingGeometry(.92,1,40),flat(0x8d93c4,{transparent:true,opacity:0,depthWrite:false}));m.rotation.x=-HP;m.position.set(PX,.02,PZ);scene.add(m);rings.push(m)}
const drops=[];for(let i=0;i<9;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(.18,6,4),flat(0x8d93c4));m.visible=false;scene.add(m);drops.push({m,a:i/9*PI*2+.3,v:1.2+(i%3)*.5,s:.5+(i%4)*.25})}

//@section creature-path — string guy: body part sizes, walk, dive arc, swim path
// ---------- string creature: the string guy, red, walking slowly then pouring head-first into the puddle ----------
const N=14,SC=6,D2R=PI/180,TAU=PI*2;
const SS={head:{len:.26},spine:{len:.42},armL:{len:.6},armR:{len:.62},legL:{len:1.15},legR:{len:1.15}};
for(const k in SS){SS[k].len*=SC;SS[k].len0=SS[k].len;SS[k].P=[];SS[k].Vv=[];SS[k].T=[]}
const XE=PX-9,X0=XE,TW0=-2,TW1=-1;
function walkX(t){const u=cl((t-TW0)/(TW1-TW0),0,1);return lerp(X0,XE,u*.85+ss(0,1,u)*.15)}
const STRIDE=15.5;
function rootAt(t){
 const x=walkX(t),ph=TAU*(x-X0)/STRIDE;
 let p=V(x,(1.3+.05*Math.cos(2*ph))*SC,PZ+.25);
 const still=ss(TW1-.5,TW1+.3,t);p.y=lerp(p.y,(1.3+.012*Math.sin(t*1.6))*SC,still);
 if(t>T_DIVE&&DPATH)p=DPATH.at(sNeck(t));
 if(t>=UW_T){const u=ss(T11+.8,DUR-1.6,t),hole=V(PX,0,PCZ),dir=uwDir(1),vv=dir.clone().negate(),upS=V(0,1,0).addScaledVector(vv,-vv.y).normalize();
  const drift=(tt)=>{const u=ss(T11+.8,T_DART,tt);return hole.clone().addScaledVector(dir,lerp(20,24,u)).addScaledVector(upS,lerp(16,5,u)).add(V(1.2*Math.sin(tt*.3),.6*Math.sin(tt*.5),1.2*Math.cos(tt*.27)))};
  if(t<T_DART)p=drift(t);
  else if(t<T14){const SP=swimPath(drift(T_DART)),u=cl((t-T_DART)/(T_RUSH+.3-T_DART),0,1);p=SP.getPointAt(Math.pow(u,1.35)*(1-.25*u)+.25*u*u).add(V(0,0,0))}
  else{const u=t-T14-.05,Lk=swimPath(drift(T_DART)).getPointAt(1),yr=u2=>-4+34*(1-Math.exp(-u2/1.9));p=Lk.clone().lerp(V(PX,0,PCZ),cl(u*3,0,1));p.y=u<0?Lk.y:yr(u);
   if(t>=T17){const Y=yr(T17-T14-.05),f=Math.pow(ss(T17,T_LAND,t),1.7),L=V(FXE,2.9,FZE);p=V(PX,Y,PCZ).lerp(L,f);p.y+=.8*Math.sin(ss(T17,T18,t)*PI);
    if(t>=T_LAND){const k=ss(T_LAND+.4,T_LAND+1.4,t);p=L.clone().lerp(V(FXE-.6,8.2,FZE),k);p.y-=1.1*Math.exp(-(t-T_LAND)*6)*Math.sin(Math.min(PI,(t-T_LAND)*9));
     if(t>=T_C){const c=ss(T_C,T_C+1,t);p.y=lerp(p.y,3.1+.12*Math.sin(crawlPh(t)*2),c);p.x+=crawlX(t)}}}}
  return{p,ph:0}}
 return{p,ph};
}
// the dive: one smooth arc from where he stands down into the puddle; his body follows the same arc like a diver
let DPATH=null;
function buildPath(){
 const z=rootAt(TW1+.6).p.z,Ls=SS.spine.len,Ll=SS.legL.len,d=PX-XE;
 const Nk=V(XE,1.3*SC,z),a=-112*D2R,H=Nk.clone().add(V(Math.cos(a)*Ls,Math.sin(a)*Ls,0)),F=H.clone().add(V(0,-Ll,0));
 const arc=new THREE.CatmullRomCurve3([Nk,V(XE+.3*d,1.36*SC,z),V(XE+.78*d,.8*SC,z),V(PX,0,z),V(PX+.03*d,-2*SC,z),V(PX+.04*d,-9*SC,z)]),L=arc.getLength(),end=arc.getPoint(1);
 const back=[[Nk,H,Ls],[H,F,Ll]];
 DPATH={L,total:L*.62+Ls+Ll+1.2*SC,at(s){if(s>=0){if(s<=L)return arc.getPointAt(s/L);return end.clone().add(V(0,-(s-L),0))}
  let r=-s;for(const [A,B,len] of back){if(r<=len)return A.clone().lerp(B,r/len);r-=len}return F.clone()}};
}
function sNeck(t){const u=cl((t-T_DIVE)/2.7,0,1);return DPATH.total*(u*u*(3-2*u))*(.85+.15*u)}
let _SP=null;
function swimPath(P0){if(_SP)return _SP;const h=V(PX,0,PCZ);_SP=new THREE.CatmullRomCurve3([P0.clone(),P0.clone().add(V(-6,-12,-3)),h.clone().add(V(-12,-19,4)),h.clone().add(V(-30,-15,2)),h.clone().add(V(-24,-6,1)),h.clone().add(V(-9,-5,.5)),h.clone().add(V(-1.5,-4,0))]);return _SP}
function uwDir(u){return V(.35,-1,.35).normalize().lerp(V(.85,-.62,.65).normalize(),ss(.15,1,u)).normalize()}
//@section creature-poses — string guy poses: sea, dart, burst, crawl, land, stance, fall, walk, dive
function A_sea(t){const d=Math.sin(t*.3);return{head:[100+20*Math.sin(t*.6),20,25,4,1.2,.3],spine:[-75+15*d,-30*d,22,4,1.1,.3],armL:[150+30*Math.sin(t*.4),40,45,5,1.3,.6],armR:[30-30*Math.sin(t*.4+1),-40,45,5,1.4,-.6],legL:[235+12*Math.sin(t*.5),30,35,5,1.2,.4],legR:[305-12*Math.sin(t*.5+1),-30,35,5,1.3,-.4]}}
function blendA(a,b,w){const o={};for(const k in a)o[k]=a[k].map((v,i)=>lerp(v,b[k][i],w));return o}
function A_dart(t,h){const b=h+180;return{head:[h,0,6,3,3,.05],spine:[b,5*Math.sin(t*9),10,4,8,.1],armL:[b+14,10,28,5,9,.35],armR:[b-14,-10,28,5,9.5,-.35],legL:[b+6,6,30,5,8,.25],legR:[b-6,-6,30,5,8.6,-.25]}}
function A_burst(t){const k=Math.sin(t*1.3);return{head:[92+6*k,8,10,3,.9,.15],spine:[-90,6*k,8,3,.8,.15],armL:[172+8*k,-30,30,4,1.8,.35],armR:[8-8*k,30,30,4,1.9,-.35],legL:[-105,-10,20,4,1.2,.2],legR:[-75,10,20,4,1.3,-.2]}}
function crawlX(t){const u=Math.max(0,t-T_C);return 1.9*u}
function crawlPh(t){return crawlX(t)*1.1}
function A_crawl(t,h){const ph=crawlPh(t),a=Math.sin(ph),b=Math.sin(ph+PI);return{head:[h,-6,3,3,1,.05],spine:[178,4,4,3,1.5,.1],armL:[-70+28*a,22,5,3,1.4,.7],armR:[-70+28*b,22,5,3,1.5,-.7],legL:[-108+26*b,-18,5,3,1.3,.7],legR:[-108+26*a,-18,5,3,1.4,-.7]}}
function A_land(t){return{head:[75,0,4,3,1,.05],spine:[-92,0,4,3,1,.1],armL:[-35,-25,5,3,1.2,.5],armR:[-145,25,5,3,1.3,-.5],legL:[-125,15,4,3,1,.35],legR:[-55,-15,4,3,1.1,-.35]}}
function A_stance(t,h){const b=Math.sin(t*2.2);return{head:[h,0,3,3,1,.05],spine:[-100+3*b,-6,3,3,1,.1],armL:[-10+4*b,70,6,3,1.2,.45],armR:[-35-4*b,60,6,3,1.3,-.45],legL:[-118,28,3,3,1,.35],legR:[-66,-28,3,3,1.1,-.35]}}
function A_fall(t){const k=Math.sin(t*1.5);return{head:[-90,0,8,3,1,.1],spine:[90,5*k,8,3,1,.1],armL:[-30+10*k,-25,30,4,1.8,.4],armR:[-150-10*k,25,30,4,1.9,-.4],legL:[100,15,22,4,1.3,.25],legR:[80,-15,22,4,1.4,-.25]}}
function A_walk(t,ph){const k=1-ss(TW1-.6,TW1+.2,t),sw=Math.sin(ph)*k,cp=Math.cos(ph)*k;return{
 head:[22+6*Math.sin(t*1.1),-28,5,3,1.4,.1],spine:[-112+4*Math.sin(2*ph),14,5,3,1.4,.1],
 armL:[-98+22*sw,24,16,4,1.4,.35],armR:[-82-22*sw,-20,16,4,1.5,-.35],
 legL:[-90+34*sw-4*(1-k),-26*Math.max(0,cp),6,3,1.4,.12],legR:[-90-34*sw+4*(1-k),-26*Math.max(0,-cp),6,3,1.4,-.12]}}
const A_DIVE={head:[-92,0,10,3,1.4,.1],spine:[86,0,22,3,1.2,.15],armL:[-60,-30,24,4,1.3,.4],armR:[-120,30,24,4,1.4,-.4],legL:[60,80,35,4,1.2,.3],legR:[120,-80,35,4,1.3,-.3]};
//@section creature-sim — string guy spring physics, which pose when (targets), line drawing
function targets(t){
 const {p,ph}=rootAt(t);{const cl=clipEval('creature',t);if(cl){p.x+=cl.by[0];p.y+=cl.by[1]-(cl.crouchW>0?cl.crouch*cl.crouchW:0);p.z+=cl.by[2]}}let A=t>=UW_T?A_sea(t):A_walk(t,ph);
 if(t>=T_DART-.3){const w=t<T14?ss(T_DART-.3,T_DART,t)*(1-ss(T_RUSH+.2,T_RUSH+1.2,t)):0;if(w>0){const q=rootAt(t+.02).p.sub(p);A=blendA(A,A_dart(t,Math.atan2(q.y,q.x)/D2R),w)}if(t>=T14-.4)A=blendA(A,A_burst(t),ss(T14-.4,T14+.3,t));if(t>=T17-.4)A=blendA(A,A_fall(t),ss(T17-.4,T17+.9,t));if(t>=T_LAND-1)A=blendA(A,A_land(t),ss(T_LAND-1,T_LAND-.25,t));if(t>=T_LAND-.15){const a=fleaAir(t),hp=SS.spine.P.length?SS.spine.P[0]:p,ang=Math.atan2(a.y+.8-hp.y,a.x-hp.x)/D2R;A=blendA(A,A_stance(t,ang),ss(T_LAND+.35,T_LAND+1.3,t));if(t>=T_C)A=blendA(A,A_crawl(t,Math.max(-25,Math.min(25,ang))),ss(T_C,T_C+.9,t))}}
 const lm=layer('creature.limbs',1,t);for(const k in SS)SS[k].len=SS[k].len0*lm*((k==='legL'||k==='legR')&&t>=T14&&t<T_LAND?1.35:1);const wm=layer('creature.wave',1,t);
 let hip=null;
 for(const k of ['head','spine','armL','armR','legL','legR']){const s=SS[k],[a0,bend,wa,wf,wsp,zz]=A[k];
  const start=(k==='legL'||k==='legR')?(SS.spine.P.length?SS.spine.P[N-1].clone():hip):p.clone();
  let pt=start.clone(),seg=s.len/(N-1);s.T[0]=pt.clone();
  for(let j=1;j<N;j++){const u=j/(N-1),a=(a0+bend*u+wa*wm*Math.sin(u*wf-t*wsp))*D2R;pt=pt.clone().addScaledVector(V(Math.cos(a),Math.sin(a),zz*Math.sin(u*PI)).normalize(),seg);s.T[j]=pt}
  if(k==='spine')hip=s.T[N-1].clone()}
 const wd=t>=UW_T?0:ss(T_DIVE,T_DIVE+.35,t);
 if(wd>0&&DPATH){const sn=sNeck(t),Ls=SS.spine.len,Ll=SS.legL.len;
  const put=(k,fn)=>{const s=SS[k];for(let j=0;j<N;j++){const q=fn(j/(N-1));s.T[j].lerp(q,wd)}};
  put('spine',u=>DPATH.at(sn-u*Ls));
  put('legL',u=>DPATH.at(sn-Ls-u*Ll).add(V(0,.05*SC*Math.sin(u*PI),.25*SC*Math.sin(u*HP))));
  put('legR',u=>DPATH.at(sn-Ls-u*Ll).add(V(0,-.05*SC*Math.sin(u*PI),-.25*SC*Math.sin(u*HP))));
  put('head',u=>DPATH.at(sn+u*SS.head.len));
  put('armL',u=>DPATH.at(sn+u*SS.armL.len*.85).add(V(0,.1*SC*Math.sin(u*PI),.3*SC*Math.sin(u*HP))));
  put('armR',u=>DPATH.at(sn+u*SS.armR.len*.85).add(V(0,-.06*SC*Math.sin(u*PI),-.3*SC*Math.sin(u*HP))))}
 return p;
}
let simT=-1;const LMARK=[];
let lastRoot=null;
function simStep(t,h){
 const p=targets(t);
 if(lastRoot){const d=p.clone().sub(lastRoot).multiplyScalar(layer('creature.carry',t>=T14?1:.85,t));for(const k in SS)for(const P of SS[k].P)P.add(d)}lastRoot=p.clone();
 const KST=layer('creature.stiffness',1,t),KDP=4.5*layer('creature.damping',1,t);
 for(const k in SS){const s=SS[k],seg=s.len/(N-1);
  if(!s.P.length){for(let j=0;j<N;j++){s.P[j]=s.T[j].clone();s.Vv[j]=V()}continue}
  s.P[0].copy((k==='legL'||k==='legR')?SS.spine.P[N-1]:p);
  for(let j=1;j<N;j++){const u=j/(N-1),kk=24*(1-.6*u)*KST,P=s.P[j],Vv=s.Vv[j],T=s.T[j];
   Vv.x+=((T.x-P.x)*kk-Vv.x*KDP)*h;Vv.y+=((T.y-P.y)*kk-Vv.y*KDP)*h;Vv.z+=((T.z-P.z)*kk-Vv.z*KDP)*h;P.addScaledVector(Vv,h);
   if(t<UW_T&&P.y<.004&&Math.hypot((P.x-PX)/PSX,(P.z-PZ)/PSZ)>1)P.y=.004;
   if(t>=T_LAND-.3&&P.y<.03){P.y=.03;Vv.y=Math.max(0,Vv.y);Vv.x*=.6;Vv.z*=.6}}
  for(let it=0;it<2;it++)for(let j=0;j<N-1;j++){const A=s.P[j],B=s.P[j+1],d=B.clone().sub(A),L=d.length()||1e-6,df=(L-seg)/L;if(j===0)B.addScaledVector(d,-df);else{A.addScaledVector(d,df*.5);B.addScaledVector(d,-df*.5)}}}
}
function simTo(t){if(t<T_LAND)LMARK.length=0;
 if(simT<0||t<simT-1e-6||t-simT>.5){for(const k in SS){SS[k].P=[];SS[k].Vv=[]}lastRoot=null;simT=0;simStep(0,1/60)}
 while(simT<t-1e-9){const h=Math.min(1/120,t-simT);simT+=h;simStep(simT,h);if(simT>=T_LAND+.12&&!LMARK.length)for(const k of ['armL','armR','legL','legR'])LMARK.push(SS[k].P[N-1].clone())}
}
buildPath();
function computeTIN(){T_IN=99;for(let q=T_DIVE;q<T_DIVE+7;q+=.01)if(rootAt(q).p.y<0){T_IN=q;break}}computeTIN();
const lineGeo=new LineSegmentsGeometry(),lines=new LineSegments2(lineGeo,lineMat);lines.frustumCulled=false;scene.add(lines);let arr=null;
function creature(t){
 simTo(t);
 const segs=[];for(const k in SS){const P=SS[k].P;for(let j=0;j<N-1;j++)segs.push(P[j],P[j+1])}
 if(!arr){arr=new Float32Array(segs.length*3);segs.forEach((v,i)=>{arr[i*3]=v.x;arr[i*3+1]=v.y;arr[i*3+2]=v.z});lineGeo.setPositions(arr)}
 else{const ib=lineGeo.attributes.instanceStart.data;segs.forEach((v,i)=>{ib.array[i*3]=v.x;ib.array[i*3+1]=v.y;ib.array[i*3+2]=v.z});ib.needsUpdate=true}
}

//@section sunrise — sun and halos, far flea running on the horizon, run dust puffs (shot 2)
// ---------- shot 2: sunrise, then the flea tears across the far horizon ----------
const sunM=flat(0xfff1c4);const sun=new THREE.Mesh(new THREE.CircleGeometry(1,64),sunM);sun.scale.setScalar(150);sun.position.set(1700,-300,-7000);scene.add(sun);
const SUN_HOT=C('#fffdf2');const SUNH=[[1.15,'#fff6c8',1],[1.42,'#ffd04a',.8],[1.85,'#ffa030',.45],[2.7,'#ff8a2a',.2],[4.2,'#ffb070',.1]].map(([k,c,o],i)=>{const m=new THREE.Mesh(new THREE.CircleGeometry(1,64),flat(c,{transparent:true,opacity:o,depthWrite:false}));m.userData.s=k;m.userData.c=C(c);m.scale.setScalar(k);m.position.z=-.5-i*.2;m.renderOrder=-1;sun.add(m);return m});
const FZ=PZ+.4;
function fleaX(t){const u=(t-T_RUNIN)/(T3-T_RUNIN);return lerp(560,PX+20.2,u)}
const fleaBody=flat(0xeeeeee);
const flea=new THREE.Group();scene.add(flea);
{const b=new THREE.Mesh(new THREE.BoxGeometry(.9,1.05,.7),fleaBody);b.position.y=1.15;flea.add(b);
 for(const S of [1,-1]){const l=new THREE.Mesh(new THREE.BoxGeometry(.09,.7,.09),flat(0x111111));l.geometry.translate(0,-.35,0);l.position.set(S*.22,.68,0);l.userData.S=S;flea.add(l)}}
const DUSTM=[flat(0xffffff),flat(0xeeeeee),flat(0xdddddd)];
const PUFFS=[];{const r=rngF(33);for(let te=15.15;te<21.6;te+=.045){const o=te-15.15;const m=new THREE.Mesh(new THREE.CircleGeometry(1,28),DUSTM[(r()*3)|0]);m.visible=false;scene.add(m);
 PUFFS.push({m,te,o,dx:(r()-.5)*6,dz:(r()-.5)*10,R:20+r()*30+(te-15)*3,L:9+r()*4,rise:3+r()*7,drift:6+r()*10})}}
function shot2(t){
 sun.visible=t>=T_SNAP;sun.position.set(1700,520,-7000);sunM.color.copy(PAL.sunOver||SUN_HOT);SUNH.forEach((h,i)=>{const p=1+.04*Math.sin(t*(3.1+i*1.7)+i);h.scale.setScalar(h.userData.s*p);h.material.color.copy(PAL.sunOver?PAL.sunOver.clone().multiplyScalar(1-.12*i):h.userData.c)});
 const fx=fleaX(t),on=t>=T_RUNIN&&t<=DUR;flea.visible=on;
 if(on){flea.position.set(fx,.08*Math.abs(Math.sin(t*38)),FZ);flea.children.forEach(c=>{if(c.userData.S)c.rotation.x=c.userData.S*1.1*Math.sin(t*38)})}
 for(const P of PUFFS){const a=t-P.te;if(a<0||a>P.L){P.m.visible=false;continue}
  const g=1-Math.exp(-a*1.7),fade=cl((P.L-a)/1.4,0,1),r=P.R*g*(.35+.65*fade)*(.3+.7*ss(0,2.5,a))*(t>=T3?.25:1);
  P.m.visible=r>.05;P.m.scale.setScalar(r);P.m.position.set(fleaX(P.te)+P.dx+P.drift*a,r*.72+P.rise*a,FZ+P.dz);P.m.quaternion.copy(cam.quaternion)}
}

//@section flea-body — flea body, face, eyes, brows, legs, arms, colours, shadows, skid dust and spit meshes
// ---------- shots 3-5: close up on the flea ----------
const INKF=flat(0x141210);
const FX0=PX+2.65,FZC=PZ+.4;
const FSH={px:.82,nx:.82,py:1.06,ny:.55,pz:.95,nz:.7};
let BURN='#ee9478',BURNTOP='#d24f38';const fleaMats=['px','nx','py','ny','pz','nz'].map(k=>flat(0xee9478));
function setFleaCol(c){const b=C(c);['px','nx','py','ny','pz','nz'].forEach((k,i)=>fleaMats[i].color.copy(k=='py'&&c==BURN?C(BURNTOP):b).multiplyScalar(k=='py'&&c==BURN?1:FSH[k]))}
setFleaCol(BURN);
const F={root:new THREE.Group(),tip:new THREE.Group(),hip:new THREE.Group(),body:new THREE.Group(),legs:{},anc:{}};
F.root.add(F.tip);F.tip.add(F.hip);F.hip.add(F.body);scene.add(F.root);
const FW=.9,FH=1.05,FD=.7,FL=.62;F.hip.position.y=FL;
F.body.add(new THREE.Mesh(new THREE.BoxGeometry(FW,FH,FD),fleaMats));F.body.position.y=FH/2;
{const f=new THREE.Group();f.position.z=FD/2+.014;F.body.add(f);
 const bar=(a,b,th)=>{const A=V(...a),B=V(...b),m=new THREE.Mesh(new THREE.BoxGeometry(A.distanceTo(B),th,.01),INKF);m.position.copy(A).add(B).multiplyScalar(.5);m.rotation.z=Math.atan2(B.y-A.y,B.x-A.x);m.userData.r0=m.rotation.z;f.add(m);return m};
 F.bL=bar([-FW*.46,FH*.41,0],[-FW*.03,FH*.09,0],FH*.085);F.bR=bar([FW*.46,FH*.41,0],[FW*.03,FH*.09,0],FH*.085);
 F.spitM=new THREE.Mesh(new THREE.CircleGeometry(1,24),INKF);F.spitM.position.set(0,-FH*.2,.003);F.spitM.scale.setScalar(.001);f.add(F.spitM);
 F.eyes=new THREE.Group();F.eyes.position.y=FH*.02;f.add(F.eyes);for(const S of [1,-1]){const e=new THREE.Mesh(new THREE.BoxGeometry(FW*.1,FH*.09,.01),INKF);e.position.x=S*FW*.2;F.eyes.add(e)}F.face=f}
for(const S of [1,-1]){const l=new THREE.Group();l.position.set(S*FW*.24,0,0);F.hip.add(l);const m=new THREE.Mesh(new THREE.BoxGeometry(.06,FL,.06),INKF);m.position.y=-FL/2;l.add(m);const ft=new THREE.Mesh(new THREE.BoxGeometry(.06,.05,.16),INKF);ft.position.set(0,-FL+.02,.05);l.add(ft);F.legs[S]=l;
 const a=new THREE.Group();a.position.set(S*FW/2,-FH*.12,0);F.body.add(a);const am=new THREE.Mesh(new THREE.BoxGeometry(.055,.31,.055),INKF);am.geometry.translate(0,-.155,0);a.add(am);const el=new THREE.Group();el.position.y=-.29;a.add(el);const fa=new THREE.Mesh(new THREE.BoxGeometry(.055,.28,.055),INKF);fa.geometry.translate(0,-.14,0);el.add(fa);F.anc[S]=a;(F.elb||(F.elb={}))[S]=el}
const ARM={ax:0,vx:0};
// hard shadow: every flea part projected flat onto the ground along the sun
const SUNDIR=V(-1.1,-1,.75).normalize(),SHM=flat(0x000000,{polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-8});
const SHP=new THREE.Matrix4().set(1,-SUNDIR.x/SUNDIR.y,0,0, 0,0,0,.004, 0,-SUNDIR.z/SUNDIR.y,1,0, 0,0,0,1);
const SHADOWS=[];
function addShadow(src){const m=new THREE.Mesh(src.geometry,SHM);m.matrixAutoUpdate=false;m.frustumCulled=false;m.renderOrder=2;scene.add(m);SHADOWS.push({m,src})}
F.root.traverse(o=>{if(o.isMesh&&o.parent!==F.eyes&&o.parent!==F.face)addShadow(o)});
// dust from the feet, and the spit
const SKD=[];{const r=rngF(55);for(let te=T3-.25;te<T3+1.2;te+=.022){const o=te-T3;const m=new THREE.Mesh(new THREE.CircleGeometry(1,20),DUSTM[(r()*3)|0]);m.visible=false;scene.add(m);SKD.push({m,te,o,R:.14+r()*.32,L:.9+r()*1,dx:(r()-.5)*.6,dz:(r()-.5)*.8,rise:.2+r()*.5,v:1+r()*2})}}
const spit=new THREE.Mesh(new THREE.SphereGeometry(.05,8,6),flat(0xffffff));scene.add(spit);
const SPL=[];for(let i=0;i<8;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(.022,6,4),spit.material);m.visible=false;scene.add(m);SPL.push({m,a:i/8*PI*2+.4*(i%2),v:.9+(i%3)*.45,up:1.2+(i%4)*.35})}
const SAT=[];for(let i=0;i<5;i++){const m=new THREE.Mesh(new THREE.CircleGeometry(1,12),flat(0x000000));m.rotation.x=-HP;m.visible=false;scene.add(m);SAT.push({m,a:i*1.3+.5,d:.16+(i%3)*.07,r:.025+(i%2)*.015})}
const splat=new THREE.Mesh(new THREE.CircleGeometry(1,20),flat(0x000000));splat.rotation.x=-HP;splat.visible=false;scene.add(splat);
const PCZ=FZC,DIRP=V(PX-FX0,0,PCZ-FZC).normalize(),YAWP=Math.atan2(DIRP.x,DIRP.z),FXE=FX0+DIRP.x*.45,FZE=FZC+DIRP.z*.45;
const SKL=1.1;
function fleaX2(t){ // already skidding when we first see him, then stops
 if(t<TSK)return FX0+16+(TSK-t)*29;
 const u=cl((t-TSK)/SKL,0,1);return lerp(FX0+16,FX0,1-(1-u)*(1-u))}
// heat on top of his head: faint wisps while he's dry and in the sun; HEADV (0..1) is how visible the top of his head is, and drives the sizzle sound
const HW=[];{const r=rngF(808);for(let i=0;i<7;i++){const m=new THREE.Mesh(new THREE.PlaneGeometry(.045,.45,1,8),flat(0xfff4dc,{transparent:true,opacity:0,depthWrite:false}));m.visible=false;scene.add(m);HW.push({m,i,ox:(r()-.5)*FW*.7,oz:(r()-.5)*FD*.6,base:m.geometry.attributes.position.array.slice()})}}
let HEADV=0;const _ht=V(),_hp=V();
function headDry(t){return t<T3?0:t<T_PRESS-.05?1:ss(T_PULLQ+3,T_PULLQ+6,t)}
function headFX(t){
 let v=0;const dry=headDry(t);
 if(dry>0&&F.root.visible&&!UW.visible){F.root.updateMatrixWorld(true);cam.updateMatrixWorld();F.body.localToWorld(_ht.set(0,FH/2,0));_hp.copy(_ht).project(cam);
  if(Math.abs(_hp.x)<1.05&&Math.abs(_hp.y)<1.05&&_hp.z<1&&_hp.z>-1)v=dry*cl(1.25-cam.position.distanceTo(_ht)/22,0,1)}
 HEADV=v;
 for(const w of HW){if(v<=.02){w.m.visible=false;continue}
  const p=(t*.32+w.i/7)%1,pa=w.m.geometry.attributes.position,b=w.base;
  for(let j=0;j<pa.count;j++){const yy=b[j*3+1];pa.array[j*3]=b[j*3]+Math.sin(yy*14+t*3.2+w.i*1.9)*.03*(.4+(yy+.22)*1.3)}pa.needsUpdate=true;
  const lp=F.body.localToWorld(V(w.ox,FH/2,w.oz));w.m.visible=true;w.m.position.set(lp.x+Math.sin(t*1.5+w.i*2)*.03,lp.y+.1+p*.5,lp.z+Math.cos(t*1.3+w.i)*.02);
  w.m.quaternion.copy(cam.quaternion);w.m.scale.set(1,.8+.4*p,1);w.m.material.opacity=.22*v*Math.sin(PI*p)}}
//@section flea-motion — flea movement and pose over time (fState), kick/flight arc, run, arm swing, applyF
const D_FCH=[['lean','lean'],['bend','bend'],['crouch','crouch'],['yaw','yaw'],['y','y'],['sq','sq'],['frown','frown'],['lL','legL'],['lR','legR']];
function fState(t){const s=fStateBase(t);if(STATE.curves.length)for(const [k,c] of D_FCH)s[k]=layer('flea.'+c,s[k],t);const cl=clipEval('flea',t);
 if(cl){const W=a=>Math.atan2(Math.sin(a),Math.cos(a)),aim=to=>{const q=clipPos(to);return Math.atan2(q.x-s.x,q.z-s.z)};
  if(cl.turnW>0)s.yaw+=W(aim(cl.turnTo)-s.yaw)*cl.turnW;
  if(cl.lookW>0){const d=W(aim(cl.lookTo)-s.yaw);s.yaw+=d*.35*cl.lookW;s.glance=Math.max(-.11,Math.min(.11,d*.15))*cl.lookW}
  if(cl.crouchW>0)s.crouch=lerp(s.crouch,cl.crouch,cl.crouchW);
  s.x+=cl.by[0];s.y+=cl.by[1];s.z+=cl.by[2]}
 return s}
function clipPos(to){if(Array.isArray(to))return V(...to);if(to==='camera')return cam.position.clone();return (CAM_ENT[to]||CAM_ENT.creature)()}
function fStateBase(t){
 const s={x:fleaX2(t),z:FZC,yaw:-HP,lean:0,crouch:1,lL:0,lR:0,sq:1,frown:.6,blink:1,y:0,roll:0};
 if(t<TSK+SKL){const u=cl((t-TSK)/SKL,0,1);s.lean=-.45*Math.sin(Math.min(1,u*1.3)*HP)*(1-u*.3);s.lL=s.lR=-.75;s.crouch=.8;s.frown=1;s.roll=.06*Math.sin(t*60)*(1-u)}
 else{const u=t-TSK-SKL;s.lean=-.32*Math.exp(-u*5)*Math.cos(u*13);s.crouch=1-.2*Math.exp(-u*7);s.sq=1-.12*Math.exp(-u*9)*Math.cos(u*30);s.frown=1}
 // shot 4: two twitchy looks, then the spit
 if(t>=T4){s.yaw=lerp(-HP,-1.716,ss(T4,T4+.25,t));for(const [tt,dy] of [[T4+.35,.55],[T4+.75,-.35]])s.yaw+=dy*ss(tt,tt+.12,t);
  s.yaw=lerp(s.yaw,-.35,ss(T_SPIT-.7,T_SPIT-.2,t));
  if(t>T_SPIT-.35&&t<T_SPIT){const u=(t-T_SPIT+.35)/.35;s.lean=-.28*u;s.sq=1+.08*u;s.frown=1.2}
  if(t>=T_SPIT){const u=t-T_SPIT;s.lean=.32*Math.exp(-u*6)*(1-u*.5)+(u>.3?0:0);s.sq=1-.12*Math.exp(-u*10);s.frown=1-.4*ss(0,.6,u)}}
 // shot 5: turns to face the puddle
 if(t>=T_SPIT+.25){s.yaw=lerp(-.35,YAWP,ss(T_SPIT+.25,T_SPIT+.95,t))}
 if(t>=T5){s.yaw=lerp(s.yaw,YAWP,ss(T5+1.7,T5+2.9,t))}
 s.bend=0;
 if(t>=T7){const pr=pressAmt(t),out=t>=T_PULLQ?1-pr:0,pk=.5*pr;s.x=lerp(FX0,FXE,ss(T7,T7+.6,t))+DIRP.x*pk;s.z=lerp(FZC,FZE,ss(T7,T7+.6,t))+DIRP.z*pk;if(t<T7+.6){const k=Math.sin(PI*(t-T7)/.6);s.lL=-.35*k;s.lR=.25*k;s.y=.03*k}s.yaw=YAWP;s.lean=0;s.sq=1;s.frown=.9;s.bend=(1.3*ss(T7+.3,T8+1.6,t)+.04*Math.sin(t*1.7)*ss(T8+1.6,T8+2.4,t)*(1-ss(T8+4.4,T8+4.7,t)))*(1-out)+.75*pr-.22*out;s.crouch=1-.12*ss(T7+.3,T8+1.6,t)*(1-out)-.45*pr;
  if(t>T_PRESS&&t<T_PULLQ){const g=Math.max(0,Math.sin((t-T_PRESS)*PI/1.0));s.bend+=.025*g;s.crouch-=.02*g}}
 if(t>=T17&&t<T19)s.lean=-.38;
 if(t>=T19){s.bend=0;s.yaw=YAWP;s.lean=-.15;const k1=ss(T19,T19+.22,t)*(1-ss(T19+.3,T19+.4,t));s.crouch=1-.3*k1;if(t<T20){s.y=.25*ss(T19+.32,T20,t);s.lL=s.lR=-.25*ss(T19+.32,T19+.4,t)}
  else{const a=fleaAir(t),u=t-T20;s.x=a.x;s.z=a.z;s.y=a.y;s.lean=-.3+.65*ss(.5,1.6,u)*(1-ss(T_FL-.5,T_FL,t));s.lL=-.45;s.lR=.35;s.crouch=1;
   if(t>=T_FL){const q=t-T_FL;s.crouch=1-.35*Math.exp(-q*5);s.lean=-.4*Math.exp(-q*3)+.05;s.lL=-.3*Math.exp(-q*3);s.lR=.2*Math.exp(-q*3);s.sq=1-.15*Math.exp(-q*8)*Math.cos(q*25)}}}
 if(t>=T_B)s.frown=1.35;
 if(t>=T_F){const q=t-T_F,si=Math.sin(PI*cl(q/1.2,0,1));s.sq=1-.08*si;s.lean=.12*si;s.crouch=1-.06*si;
  s.yaw=lerp(YAWP,0,ss(T_F+1.2,T_F+1.7,t));
  if(q>1.85&&q<2.3){const k=Math.sin(PI*(q-1.85)/.45);s.lean=-.18*k}
  const cr=ss(T_F+2.5,T_F+3.05,t);s.crouch=Math.min(s.crouch,1-.28*cr);s.lean=Math.max(s.lean,.38*cr);s.lL=-.3*cr;s.lR=.25*cr;
  if(t>=T_RUN){const ph=runD(t)*2.4,k=ss(T_RUN,T_RUN+.3,t);s.lL=.95*Math.sin(ph)*k;s.lR=-.95*Math.sin(ph)*k;s.lean=.42;s.crouch=.9;s.y=.06*Math.abs(Math.sin(ph))*k}}
 const bl=(t*.9)%3.3;if(bl<.07)s.blink=.1;
 return s;
}
let simF=-1;
function runD(t){const u=t-T_RUN;if(u<=0)return 0;return u<.5?40*u*u/2:5+20*(u-.5)}
function fleaAir(t){const u=Math.max(0,t-T20),tf=T_FL-T20;let d,y;if(u<tf){d=FVX*u;y=FVY*u-FG*u*u}else{d=FVX*tf+1.5*(1-Math.exp(-(u-tf)*4));y=0}return{x:FXE-DIRP.x*d,z:FZE-DIRP.z*d+runD(t),y}}
function puzz(t){return t>=T10&&t<T_EYE?ss(T10+.9,T10+2.3,t):0}
function pressAmt(t){if(t<T_PULLQ)return ss(T_PRESS-.6,T_PRESS,t);if(t<T14)return 1-ss(T_PULLQ,T_PULLQ+.3,t);const p0=1-ss(T_PULLQ,T_PULLQ+.3,T14);return p0*(1-ss(T14,T14+1.5,t))}
function fwdAcc(t){const h=.01,ax=(fleaX2(t+h)-2*fleaX2(t)+fleaX2(t-h))/(h*h);return -ax}
function stepArms(t,dt){const af=t<T6?cl(fwdAcc(t),-60,60):0,s=fState(t);ARM.vx+=(-70*(ARM.ax+s.bend*.85)-5*ARM.vx+2.4*af)*dt;ARM.ax+=ARM.vx*dt}
function applyF(t){const s=fState(t);
 F.root.position.set(s.x,0,s.z);F.root.rotation.y=s.yaw;F.tip.rotation.x=s.lean;F.tip.rotation.z=s.roll;F.tip.position.y=s.y;
 F.hip.position.y=FL*s.crouch;F.hip.rotation.x=s.bend;F.legs[1].rotation.x=s.lL-s.bend;F.legs[-1].rotation.x=s.lR-s.bend;F.legs[1].scale.y=F.legs[-1].scale.y=s.crouch;
 F.body.scale.set(1/Math.sqrt(s.sq),s.sq,1/Math.sqrt(s.sq));F.body.position.y=FH/2*s.sq;
 const we=t>=T_EYE&&t<T15?ss(T_EYE,T_EYE+.12,t):0,pz=puzz(t),sq=0;if(t>=T17)F.eyes.scale.set(1.45,2.3,1);F.eyes.scale.set(1+.45*we,s.blink*(1-we)+(1+1.3*we)*we,1);for(const S of [1,-1]){F.anc[S].rotation.x=ARM.ax;F.anc[S].rotation.z=S*(.42+.25*Math.min(1,Math.abs(ARM.ax)))}F.elb[1].rotation.x=F.elb[-1].rotation.x=0;
 if(t>=T19&&t<T_F+2.4){const air=t>=T20&&t<T_FL+.4;for(const S of [1,-1]){F.anc[S].rotation.set(air?-.55-.1*Math.sin(t*3+S):.9,0,S*(air?1.05:.35));F.elb[S].rotation.x=air?-1.75:-.2}}
 if(t>=T_F+2.4){const cr=ss(T_F+2.5,T_F+3.05,t);for(const S of [1,-1]){let ax=.7*cr,el=-.9*cr;if(t>=T_RUN){const ph=runD(t)*2.4;ax=-1.1*Math.sin(ph)*S;el=-1.4}F.anc[S].rotation.set(ax,0,S*.3);F.elb[S].rotation.x=el}}
 F.bL.rotation.z=F.bL.userData.r0-s.frown*.2+.66*pz;F.bR.rotation.z=F.bR.userData.r0+s.frown*.2-.42*pz;F.bL.position.y=(F.bL.userData.y0??(F.bL.userData.y0=F.bL.position.y))+.1*pz;F.bR.position.y=(F.bR.userData.y0??(F.bR.userData.y0=F.bR.position.y))+.04*pz;
 if(pz>0)F.eyes.scale.set(1+.12*pz,s.blink*(1+.3*pz),1);if(t>=T17&&t<T_B)F.eyes.scale.set(1.45,2.3,1);mouth.rotation.z=.12*pz;
 F.eyes.position.x=0;if(t>=T_B){let ey=.5;const q=t-T_F;if(q>0&&q<1.2)ey=.5*(1-Math.sin(PI*q/1.2)*.9);if(t>=T_F+2.4)ey=.75;F.eyes.scale.set(1.12,ey*Math.max(s.blink,.4),1);
  F.eyes.position.x=t<T_C?-.11*ss(T_B+.55,T_B+.7,t):t>=T_D&&t<T_E?.11*ss(T_D+.25,T_D+.38,t):0}
 LIPS.visible=t>=T_A&&STATE.look.flea.lips;
 if(STATE.curves.length){const L=(c,v)=>layer('flea.'+c,v,t);
  for(const [S,n] of [[1,'L'],[-1,'R']]){const a=F.anc[S];a.rotation.x=L('arm'+n+'.raise',a.rotation.x);a.rotation.z=L('arm'+n+'.spread',a.rotation.z);F.elb[S].rotation.x=L('elbow'+n,F.elb[S].rotation.x)}
  F.eyes.scale.y=L('eyes.open',F.eyes.scale.y);F.eyes.scale.x=L('eyes.size',F.eyes.scale.x);F.eyes.position.x=L('eyes.x',F.eyes.position.x);
  F.bL.rotation.z=L('browL',F.bL.rotation.z);F.bR.rotation.z=L('browR',F.bR.rotation.z);mouth.rotation.z=L('mouth.tilt',mouth.rotation.z);
  F.root.scale.setScalar(L('scale',1));const w=L('width',1),hh=L('height',1),ll=L('legLen',1);
  F.body.scale.x*=w;F.body.scale.z*=w;F.body.scale.y*=hh;F.body.position.y*=hh;F.hip.position.y*=ll;F.legs[1].scale.y*=ll;F.legs[-1].scale.y*=ll}
 else F.root.scale.setScalar(1);
 if(s.glance)F.eyes.position.x+=s.glance;
 F.root.updateMatrixWorld(true);}
//@section drink — mouth, drool, drops, small ripples, lips, reflection under his face, silhouette
// shots 6-9: mouth, drool, drinking, POV, silhouette
const mouth=new THREE.Mesh(new THREE.BoxGeometry(1,1,.01),INKF);mouth.position.set(0,-FH*.2,.001);mouth.visible=false;F.face.add(mouth);
const DROOLM=flat(0xffffff,{transparent:true,opacity:.95}),drool=new THREE.Mesh(new THREE.BufferGeometry(),DROOLM);drool.frustumCulled=false;drool.renderOrder=3;scene.add(drool);
const blob=new THREE.Mesh(new THREE.SphereGeometry(1,10,8),DROOLM);blob.renderOrder=3;scene.add(blob);
const drop=new THREE.Mesh(new THREE.SphereGeometry(1,10,8),DROOLM);drop.renderOrder=3;scene.add(drop);
const CR=[];for(let i=0;i<5;i++){const m=new THREE.Mesh(new THREE.RingGeometry(.9,1,48),flat(0xffffff,{transparent:true,opacity:0,depthWrite:false,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc}));m.rotation.x=-HP;m.renderOrder=2;scene.add(m);CR.push(m)}
const DROPS=[0,0];function retimeDrops(){DROPS[0]=T8+2.3;DROPS[1]=T8+4.0}retimeDrops();
const refl=new THREE.Group();refl.rotation.y=HP;scene.add(refl);
const reflIn=new THREE.Group();reflIn.rotation.x=-HP;refl.add(reflIn);
const reflBody=new THREE.Mesh(new THREE.PlaneGeometry(FW,FH),flat(0x888888,{transparent:true,opacity:.85,depthWrite:false,depthTest:false,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc}));reflBody.renderOrder=1;reflIn.add(reflBody);
const reflInk=flat(0x141210,{transparent:true,opacity:.75,depthWrite:false,depthTest:false,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc});
const RFX={eye:{},brow:{}};
{const bar=(a,b,th)=>{const A=V(...a),B=V(...b),m=new THREE.Mesh(new THREE.PlaneGeometry(A.distanceTo(B),th),reflInk);m.position.copy(A).add(B).multiplyScalar(.5);m.position.z=.002;m.rotation.z=Math.atan2(B.y-A.y,B.x-A.x);m.renderOrder=1;reflIn.add(m);return m};
 RFX.brow[-1]=bar([-FW*.46,FH*.41,0],[-FW*.03,FH*.09,0],FH*.085);RFX.brow[1]=bar([FW*.46,FH*.41,0],[FW*.03,FH*.09,0],FH*.085);
 for(const S of [1,-1]){const e=new THREE.Mesh(new THREE.PlaneGeometry(FW*.1,FH*.09),reflInk);e.position.set(S*FW*.2,FH*.02,.002);e.renderOrder=1;reflIn.add(e);RFX.eye[S]=e}
 const mo=new THREE.Mesh(new THREE.PlaneGeometry(FW*.42,FH*.045),reflInk);mo.position.set(0,-FH*.2,.002);mo.renderOrder=1;reflIn.add(mo);RFX.mo=mo;
 // a little cartoon glint by the smirk
 const stM=flat(0xffffff,{transparent:true,opacity:0,depthWrite:false,depthTest:false,stencilWrite:true,stencilRef:1,stencilFunc:THREE.EqualStencilFunc});RFX.star=new THREE.Group();RFX.star.position.set(-FW*.27,-FH*.13,.004);
 for(const r of [0,HP])for(const [w,h] of [[FW*.13,FH*.009]]){const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),stM);m.rotation.z=r+PI/4;m.renderOrder=2;RFX.star.add(m)}RFX.stM=stM;reflIn.add(RFX.star);
 RFX.base=[RFX.eye[1],RFX.eye[-1],RFX.brow[1],RFX.brow[-1],mo].map(m=>({m,p:m.position.clone(),r:m.rotation.z}))}
// the wink: in the reflection he closes one eye, cocks the other brow and smirks, like winking at himself in a mirror
function reflWink(t){for(const b of RFX.base){b.m.position.copy(b.p);b.m.rotation.z=b.r;b.m.scale.set(1,1,1)}
 const w=t-T8,cls=ss(1.6,1.7,w)*(1-ss(1.98,2.12,w)),smk=ss(1.45,1.7,w)*(1-ss(2.5,2.9,w));
 const e=RFX.eye[1];e.scale.set(1+.3*cls,1-.82*cls,1);e.position.y-=FH*.015*cls;
 RFX.brow[1].position.y-=FH*.04*cls;RFX.brow[-1].position.y+=FH*.045*smk;RFX.brow[-1].rotation.z+=.12*smk;
 RFX.mo.rotation.z-=.2*smk;RFX.mo.position.x-=FW*.03*smk;RFX.mo.position.y+=FH*.015*smk;RFX.mo.scale.x=1-.22*smk;
 const g=Math.max(0,Math.sin(PI*cl((w-1.68)/.22,0,1)));RFX.stM.opacity=.95*g;RFX.star.scale.setScalar(.2+g);RFX.star.rotation.z=w*2}
const LIPS=new THREE.Group();LIPS.visible=false;F.face.add(LIPS);
{const LM=flat(0xe9b9a4),CK=INKF;for(const [y,h] of [[.032,.03],[-.034,.034]]){const m=new THREE.Mesh(new THREE.BoxGeometry(FW*.5,h,.004),LM);m.position.set(0,-FH*.2+y,.0015);LIPS.add(m)}
 const r=rngF(17);for(let i=0;i<9;i++){const m=new THREE.Mesh(new THREE.BoxGeometry(.004,.014+r()*.014,.006),CK);m.position.set((r()-.5)*FW*.46,-FH*.2+(i%2?.034:-.036),.004);m.rotation.z=(r()-.5)*.6;LIPS.add(m)}}
function mouthSize(t){const pz=puzz(t);return{w:FW*.42*cl((t-T6-.5)/2.3,0,1)*(t<T6?0:1)*(1-.6*pz)+.06*pz,h:.012+.03*ss(T6+2.8,T6+3.4,t)+(t<T15?FH*.3*ss(T_MOUTH,T_MOUTH+.15,t):0)+.05*pz+(t>=T_A&&t<T_B?.025*Math.max(0,Math.sin((t-T_A)*7))*ss(T_A+.4,T_A+.6,t):0)}}
function droolLen(t){let L=.4*ss(T6+3.4,T7,t)+.3*ss(T8+.3,T8+2.1,t);for(const d of DROPS){const u=t-d;if(u>0)L=Math.max(.05,L-.55*ss(0,.08,u))+.25*ss(.3,1.6,u)}return t<T6?0:L}
function shots69(t){
 const ms=mouthSize(t);mouth.visible=ms.w>.002;if(STATE.curves.length){ms.w=layer('flea.mouth.width',ms.w,t);ms.h=layer('flea.mouth.open',ms.h,t)}mouth.visible=ms.w>.002;mouth.scale.set(Math.max(ms.w,.001),ms.h,1);mouth.position.x=-FW*.21+ms.w/2;
 const corner=F.face.localToWorld(V(-FW*.21+ms.w-.025,-FH*.2-ms.h*.4,.006));
 const L=droolLen(t),on=t>=T6&&t<T_PRESS&&L>.005;drool.visible=on;blob.visible=on;
 if(on){const m0=corner.clone(),pts=[];const sw=.03*Math.sin(t*2.3);
  for(let j=0;j<=6;j++){const u=j/6;pts.push(m0.clone().add(V(sw*u*u,-L*u,sw*.6*u*u)))}
  drool.geometry.dispose();drool.geometry=new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),12,.012,6,false);blob.position.copy(pts[6]);blob.scale.setScalar(.022+.012*ss(0,.4,L))}
 // falling drops and their ripples
 drop.visible=false;let ringT=-1,ringP=null;
 for(const d of DROPS){const u=t-d;const m0=corner.clone(),tip0=m0.clone().add(V(0,-.55,0));
  const fallT=Math.sqrt(Math.max(.01,tip0.y-.03)*2/9.8);
  if(u>0&&u<fallT){drop.visible=true;drop.scale.setScalar(.03);drop.position.set(tip0.x,tip0.y-4.9*u*u,tip0.z)}
  DROPHIT[d]=d+fallT;if(u>=fallT){ringT=u-fallT;ringP=V(tip0.x,.03,tip0.z)}}
 let rs=1.1;if(t>=T_PRESS&&t<T14){ringT=(t-T_PRESS)%2;ringP=V(FXE+DIRP.x*1.05,.03,FZE+DIRP.z*1.05)}
 if(t>=T14+.15){ringT=(t-T14-.15)*.5;ringP=V(PX,.03,PCZ);rs=3.4}
 const RIP=layer('puddle.ripples',t>=T8&&t<T9?0:1,t);
 CR.forEach((m,i)=>{const u=ringT<0?-1:(ringT-i*.22)/1.8;if(ringP&&u>0&&u<1&&t>=T6&&RIP>0){m.position.copy(ringP);m.scale.setScalar(.05+u*rs);m.material.opacity=Math.min(1,.75*(1-u)*RIP)}else m.material.opacity=0});
 // reflection in the puddle, under his face
 const showR=t>=T8&&t<T9;refl.visible=showR;F.face.visible=!showR;
 if(showR){const fc=F.face.getWorldPosition(V());refl.position.set(fc.x,-Math.max(fc.y,.34),fc.z);const wob=ringT>=0&&ringT<2?.06*Math.sin(ringT*24)*(1-ringT/2)*RIP:0;reflIn.scale.set(1+wob,1-wob,1);
  reflBody.material.color.copy(C(BURN)).lerp(puddle.material.color,.55);reflWink(t);const rb=ss(.85,1.2,fState(t).bend);reflBody.material.opacity=.8*rb;reflInk.opacity=.75*rb}
 DROOLM.color.copy(PAL.daySky[3]).lerp(C('#ffffff'),.4);
 // silhouette in shot 9
 const sil=t>=T9&&!(t>=T10&&t<T14)&&t<T17;setFleaCol(sil?'#121212':BURN);if(sil){DROOLM.color.set('#121212');puddle.material.color.set('#2a2a30')}
}
const camT=V();
// the douse: when his hot head goes into the water it bursts into steam, flicks up droplets and throws a ring
const DSTM=[],DDROP=[];let DRING;
{const r=rngF(4242);
 for(let i=0;i<30;i++){const m=new THREE.Mesh(new THREE.CircleGeometry(1,16),new THREE.MeshBasicMaterial({color:0xf6f6f2,transparent:true,opacity:0,depthWrite:false}));m.visible=false;m.renderOrder=3;scene.add(m);
  DSTM.push({m,te:i<18?i*.03:.55+(i-18)*.28,ox:(r()-.5)*.5,oz:(r()-.5)*.35,dr:(r()-.5)*.5,sz:.16+r()*.22,rise:1.1+r()*.9})}
 for(let i=0;i<24;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(1,6,4),flat(0xffffff));m.visible=false;scene.add(m);const a=r()*TAU;DDROP.push({m,a,h:.5+r()*1.1,vy:1.6+r()*2.2,R:.025+r()*.035,te:r()*.08})}
 DRING=new THREE.Mesh(new THREE.RingGeometry(.86,1,56),flat(0xffffff,{transparent:true,opacity:0,depthWrite:false}));DRING.rotation.x=-HP;DRING.visible=false;scene.add(DRING)}
function douseFX(t){
 const a=t-T_PRESS,on=a>=0&&t<T10;
 if(!on){for(const d of DSTM)d.m.visible=false;for(const d of DDROP)d.m.visible=false;DRING.visible=false;return}
 const o=V(FXE+DIRP.x*1.05,0,FZE+DIRP.z*1.05),wc=puddle.material.color;
 for(const d of DSTM){const u=(a-d.te)/1.7;if(u<0||u>1){d.m.visible=false;continue}const k=d.te<.55?1:.55;
  d.m.visible=true;d.m.position.set(o.x+d.ox+d.dr*u+.25*u*u,.08+d.rise*Math.pow(u,.8)*k,o.z+d.oz+d.dr*.5*u);d.m.quaternion.copy(cam.quaternion);
  d.m.scale.setScalar(d.sz*(.5+1.6*u)*(k<1?.8:1));d.m.material.opacity=.85*k*ss(0,.08,u)*(1-u)}
 for(const d of DDROP){const b=a-d.te,y=.03+d.vy*b-4.9*b*b;if(b<0||y<0){d.m.visible=false;continue}
  d.m.visible=true;d.m.material.color.copy(wc).lerp(C('#ffffff'),.35);d.m.position.set(o.x+Math.cos(d.a)*d.h*b,y,o.z+Math.sin(d.a)*d.h*b*.7);d.m.scale.setScalar(d.R)}
 const ru=a/.9;DRING.visible=ru<1;if(ru<1){DRING.position.set(o.x,.035,o.z);DRING.scale.set(.2+1.9*ru,.2+1.9*ru*.75,1);DRING.material.opacity=.8*(1-ru)}}
//@section cameras — camera rigs and the close-up shots camera moves, skid dust and spit motion
// camera rigs: each takes the shot's camera spec and progress u (0..1) and returns {pos, look, fov}
const CAM_ENT={flea:()=>F.root.position.clone().add(V(0,.9,0)),'flea.face':()=>F.face.getWorldPosition(V()),'flea.feet':()=>F.root.position.clone(),
 creature:()=>SS.spine.P.length?SS.spine.P[0].clone():V(PX,4,PCZ),'creature.head':()=>SS.head.P.length?SS.head.P[N-1].clone():V(PX,5,PCZ),puddle:()=>V(PX,0,PCZ)};
function camEnt(x){return Array.isArray(x)?V(...x):(CAM_ENT[x]||CAM_ENT.flea)()}
const CAM_EASE=u=>.5-.5*Math.cos(PI*cl(u,0,1));
const CAM_RIGS={
 fixed:(c)=>({pos:V(...c.pos),look:V(...c.look),fov:c.fov}),
 track:(c,u)=>{const tg=camEnt(c.target??'flea'),k=lerp(1,c.dolly??1,CAM_EASE(u)),o=V(...(c.offset??[0,1,4])).multiplyScalar(k);
  if(c.frame==='local'&&typeof c.target==='string'&&c.target.startsWith('flea'))o.applyAxisAngle(V(0,1,0),F.root.rotation.y);
  return{pos:tg.clone().add(o),look:tg.clone().add(V(...(c.lookOffset??[0,0,0]))),fov:c.fov}},
 orbit:(c,u)=>{const tg=camEnt(c.target??'flea'),a=lerp(c.from??0,c.to??90,CAM_EASE(u))*D2R,r=c.radius??4;
  return{pos:tg.clone().add(V(Math.sin(a)*r,c.height??1,Math.cos(a)*r)),look:tg.clone().add(V(...(c.lookOffset??[0,0,0]))),fov:c.fov}},
 pov:(c)=>{const from=camEnt(c.from??'flea.face'),at=camEnt(c.at??'creature');return{pos:from,look:at,fov:c.fov??60}}};let _fc2=null;function FACEC2(){if(!_fc2){const s0=t;applyF(T17+.5);_fc2=F.face.getWorldPosition(V());applyF(s0)}return _fc2.clone()}let _fc=null;function FACEC(){if(!_fc){const s0=t;applyF(T_FACE-.01);_fc=F.face.getWorldPosition(V());applyF(s0)}return _fc.clone()}
function closeShots(t){
 const on=t>=T3;F.root.visible=on&&!(t>=T18&&t<T19);for(const sh of SHADOWS)sh.m.visible=on;puddle.visible=true;
 if(!on){F.face.visible=true;puddle.visible=true;puddle.position.z=PZ;rim.visible=false;mouth.visible=false;drool.visible=false;blob.visible=false;drop.visible=false;refl.visible=false;CR.forEach(m=>m.material.opacity=0);setFleaCol(BURN);for(const d of SKD)d.m.visible=false;spit.visible=false;splat.visible=false;cam.fov=26;cam.updateProjectionMatrix();puddle.scale.set(PSX,PSZ,1);return}
 flea.visible=false;if(t>=T4)for(const P of PUFFS)P.m.visible=false;
 puddle.scale.set(1.8,1.8,1);puddle.position.z=FZC;rim.visible=puddle.visible;rim.scale.set(1.8,1,1.8);rim.position.set(PX,.008,FZC);if(PAL.puddleOver)puddle.material.color.copy(PAL.puddleOver);else puddle.material.color.copy(PAL.daySky[1]).lerp(PAL.dayGround[3],.35);WETM.color.copy(PAL.dayGround[3]).multiplyScalar(.78);GLINTM.color.copy(PAL.daySky[2]||PAL.daySky[1]).lerp(C('#ffffff'),.55);GLINTM.opacity=t>=T9?0:.55;DEEPM.opacity=t>=T9?0:.18;
 // simulate arms from the start of shot 3 (so scrubbing works)
 if(simF<0||t<simF-1e-6||t-simF>.4){simF=T3;ARM.ax=-.2;ARM.vx=0}
 while(simF<t-1e-9){const h=Math.min(1/240,t-simF);simF+=h;stepArms(simF,h)}
 applyF(t);
 for(const sh of SHADOWS){sh.m.geometry=sh.src.geometry;sh.m.matrix.multiplyMatrices(SHP,sh.src.matrixWorld);sh.m.visible=sh.src.visible}
 SHM.color.copy(PAL.dayGround[1]).multiplyScalar(.62);splat.material.color.copy(PAL.dayGround[1]).multiplyScalar(.75);spit.material.color.copy(PAL.daySky[3]);
 // skid dust
 for(const d of SKD){const a=t-d.te;if(a<0||a>d.L){d.m.visible=false;continue}const fx=fleaX2(d.te),g=1-Math.exp(-a*4),r=d.R*g*cl((d.L-a)/.5,0,1);
  d.m.visible=r>.01;d.m.scale.setScalar(r);d.m.position.set(fx+d.dx-d.v*a*.6,r*.8+d.rise*a,FZC+d.dz);d.m.quaternion.copy(cam.quaternion)}
 // spit: flies from the face, lands, leaves a mark
 const su=t-T_SPIT;const face=F.face.getWorldPosition(V());const SY=-.35,SDX=Math.sin(SY),SDZ=Math.cos(SY),SX0=FX0+SDX*.55,SZ0=FZC+SDZ*.55;
 if(su>0&&su<.42){spit.visible=true;spit.position.set(SX0+SDX*su*3.4,face.y+su*1.1-su*su*6.5,SZ0+SDZ*su*3.4)}else spit.visible=false;
 const S2=T_F+2.0;F.spitM.scale.setScalar(Math.max(.001,.075*ss(T_SPIT-.2,T_SPIT-.02,t)*(1-ss(T_SPIT+.15,T_SPIT+.5,t))+.07*ss(S2-.2,S2-.02,t)*(1-ss(S2+.15,S2+.45,t))));F.spitM.visible=(t>=T_SPIT-.2&&t<T_SPIT+.55)||(t>=S2-.2&&t<S2+.5);
 const LX=SX0+SDX*.42*3.4,LZ=SZ0+SDZ*.42*3.4,ls=su-.42;
 for(const d of SPL){if(ls>0&&ls<.4&&t<T5){d.m.visible=true;d.m.position.set(LX+Math.cos(d.a)*d.v*ls*.8,.02+d.up*ls-5*ls*ls,LZ+Math.sin(d.a)*d.v*ls*.8);if(d.m.position.y<.01)d.m.visible=false}else d.m.visible=false}
 for(const q of SAT){q.m.visible=ls>.08&&t<T7&&Math.hypot(LX-PX,LZ-PCZ)>1.9;q.m.material.color.copy(splat.material.color);q.m.position.set(LX+Math.cos(q.a)*q.d*ss(.05,.3,ls),.007,LZ+Math.sin(q.a)*q.d*.7*ss(.05,.3,ls));q.m.scale.setScalar(q.r)}
 splat.visible=su>=.42&&t<T7&&Math.hypot(LX-PX,LZ-PCZ)>1.9;splat.position.set(LX,.006,LZ);splat.scale.set(.1+.09*ss(.42,.6,su),.07+.05*ss(.42,.6,su),1);
 shots69(t);
 // cameras
 let pos,look,fov=35;const fp=F.root.position;cam.up.set(0,1,0);
 if(t<T4){const u=ss(T3,T4,t);pos=V(FX0+.5,.55,FZC+6.5);look=V(lerp(fleaX2(t),FX0,.3)+1.3,.75,FZC);fov=20;
  const ts=TSK+SKL;if(t>ts-.05&&t<ts+.4){const k=(ts+.4-t)*.2;pos.x+=Math.sin(t*90)*k;pos.y+=Math.cos(t*77)*k}}
 else if(t<T5){const u=ss(T4,T5,t);pos=V(fp.x-2.4+u*.08,.6,fp.z-.35);look=V(fp.x,.9,fp.z);fov=50}
 else if(t<T6){const u=ss(T5+1.4,T5+4,t),a0=Math.atan2(-2.32,-.35),a1=Math.atan2(-DIRP.x,-DIRP.z)-2*PI,a=lerp(a0,a1,u),r=lerp(2.35,3.1,u);
  pos=V(fp.x+Math.sin(a)*r,lerp(.6,2.4,u),fp.z+Math.cos(a)*r);look=V(fp.x,.9,fp.z).lerp(V(fp.x+DIRP.x*1.4,.25,fp.z+DIRP.z*1.4),u);fov=lerp(50,44,u)}
 else if(t<T7){const u=ss(T6,T7,t),fc=F.face.getWorldPosition(V());pos=fc.clone().add(V(-lerp(1.25,1.0,u),-.08,.18));look=fc.clone().add(V(0,-.12,0));fov=30}
 else if(t<T8){const u=ss(T7,T8,t);pos=V(FXE-.7,lerp(1.25,1.15,u),FZE+4.6);look=V(FXE-.85,.6,FZE-.3);fov=36}
 else if(t<T9){const u=ss(T8,T8+3.6,t),fc=F.face.getWorldPosition(V()),q=F.face.getWorldQuaternion(new THREE.Quaternion()),n=V(0,0,1).applyQuaternion(q),hu=V(0,1,0).applyQuaternion(q);pos=fc.clone().addScaledVector(n,lerp(-.5,-.08,u));if(pos.y<.34)pos.y=.34;look=pos.clone().addScaledVector(n,1);fov=lerp(62,52,u);cam.up.copy(hu)}
 else if(t<T10){const k=Math.min(2,Math.floor((t-T9)/1.35)),D=[[11,1.3,22,.15],[55,.3,14,1.4],[260,.32,12,4.8]][k];pos=V(FXE-.3,D[1],FZE+D[0]);look=V(FXE-.3,D[3],FZE);fov=D[2]}
 else if(t<T14){const u=ss(T10+2.6,T11,t),hole=V(PX,0,PCZ),dir=uwDir(u),fc0=FACEC(),e=(Math.exp(u*3.2)-1)/(Math.exp(3.2)-1);pos=fc0.clone().add(V(0,-1.25,0)).lerp(hole.clone().addScaledVector(dir,44),e);look=fc0.clone().lerp(hole,ss(0,.35,u));fov=lerp(58,52,u);cam.up.copy(DIRP.clone().lerp(V(0,1,0),ss(.05,.45,u)).normalize());
  if(t>=T_DART){const fc=FACEC(),P1=fc.clone().add(V(0,-1.25,0)),follow=tt=>{const r=rootAt(tt).p,q=rootAt(tt+.15).p.sub(rootAt(tt-.15).p).normalize(),sd=V(-q.z,0,q.x).normalize();if(sd.z<0)sd.negate();return{pos:r.clone().addScaledVector(sd,3.2).addScaledVector(q,.6).add(V(0,-.7,0)),look:r.clone().addScaledVector(q,-1.6)}};
   const tf=Math.min(t,T_RUSH),F0=follow(tf);pos=F0.pos;look=F0.look;fov=52;cam.up.set(0,1,0);
   if(t>T_RUSH){const k=ss(T_RUSH,T_FACE,t);pos=pos.lerp(P1,k);look=look.lerp(fc,ss(T_RUSH,T_FACE-.25,t));fov=lerp(52,58,k);cam.up.copy(V(0,1,0).lerp(DIRP,ss(.3,.85,k)).normalize())}
   if(t>=T_PULLQ){const q=t-T_PULLQ;pos.x+=Math.sin(q*70)*.04*Math.exp(-q*4);pos.z+=Math.cos(q*63)*.04*Math.exp(-q*4)}}}
 else if(t<T15){pos=V(FXE-1.1,1.1,FZE+12.5);look=V(FXE-1.1,lerp(1.4,3.4,ss(T14,T15,t)),FZE);fov=34}
 else if(t<T16){const u=ss(T15,T16,t);pos=V(PX+1,3,PCZ+48);look=V(PX,lerp(13,19,u),PCZ);fov=40}
 else if(t<T17){const u=ss(T16,T17,t);pos=V(PX+2,4,PCZ+190);look=V(PX,lerp(20,24,u),PCZ);fov=16}
 else{const fc=FACEC2(),q=F.face.getWorldQuaternion(new THREE.Quaternion()),n=V(0,0,1).applyQuaternion(q);
  if(t<T18){pos=fc.clone().addScaledVector(n,1.45).add(V(0,-1.05,0));look=fc.clone().add(V(0,-.2,0));fov=44}
  else if(t>=T_A){const a=fleaAir(Math.min(t,T_F+3.1)),fp=V(a.x,0,a.z),qf=F.face.getWorldQuaternion(new THREE.Quaternion()),n=V(0,0,1).applyQuaternion(qf),fu=V(0,1,0).applyQuaternion(qf);
   if(t<T_B){const m=mouth.getWorldPosition(V());pos=m.clone().addScaledVector(n,.95).addScaledVector(fu,-.05);look=m;fov=30}
   else if(t<T_C||(t>=T_D&&t<T_E)){const e=F.eyes.getWorldPosition(V());e.addScaledVector(fu,.08);pos=e.clone().addScaledVector(n,1.35);look=e;fov=30}
   else if(t<T_D){const u=ss(T_C,T_D,t);pos=V(PX-1.2-.4*u,4.6-.3*u,PCZ+3.2);look=V(PX+.1,0,PCZ);fov=36}
   else if(t<T_F){const c=SS.spine.P.length?SS.spine.P[0]:V(FXE,3,FZE);pos=V(c.x+7.5,.5,FZE+3.2);look=c.clone().add(V(0,-.8,0));fov=34}
   else if(t<T_G){const f=fleaAir(Math.min(t,T_RUN+.15));pos=V(f.x-3.3,1.05,f.z+2.6);look=V(f.x,.85,f.z);fov=38}
   else{const f=fleaAir(t),k=t<T_H?0:ss(T_H,T_H+2.6,t);look=V(f.x,.8,f.z);pos=look.clone().add(V(.8,.7,3.3).multiplyScalar(1+3.6*k));fov=42;pos.y+=Math.sin(t*31)*.015}}
  else if(t>=T20){const a=fleaAir(t),fp2=V(a.x,a.y+.9,a.z),bk=DIRP.clone().negate(),z=ss(T_FL+.1,T_A,t)*.3;
   pos=fp2.clone().addScaledVector(bk,3.6+16*z).add(V(0,1.7+9*z,1.3+12*z));look=V(FXE,2.5,FZE).lerp(fp2,.4);fov=58;
   if(t>=T_FL){const q=t-T_FL;pos.y+=Math.sin(q*70)*.12*Math.exp(-q*6)}}
  else if(t>=T19){const ft=F.legs[1].localToWorld(V(0,-FL+.02,.05));pos=ft.clone().add(V(-.35,.1,.7));look=ft.clone().add(V(0,.18,0));fov=46;const q=t-T19-.34;if(q>0){pos.y+=Math.sin(q*90)*.03*Math.exp(-q*8);pos.x+=Math.cos(q*80)*.03*Math.exp(-q*8)}}
  else{const hd=SS.head.P.length?SS.head.P[N-1].clone():V(PX,20,PCZ),k=ss(T18,T19,t);pos=fc.clone().addScaledVector(n,.05);look=hd.clone().lerp(SS.spine.P[0]||hd,.3);fov=lerp(62,48,k);pos.x+=Math.sin(t*41)*.01*k;pos.y+=Math.cos(t*37)*.01*k}}
 {const sa=shotAt(t),cm=sa&&sa.shot.camera,rig=cm&&CAM_RIGS[cm.kind];if(rig){const r=rig(cm,sa.lt/sa.shot.dur,t);pos=r.pos;look=r.look;if(r.fov!=null)fov=r.fov;cam.up.set(0,1,0)}}
 if(STATE.curves.length){pos.set(layer('camera.x',pos.x,t),layer('camera.y',pos.y,t),layer('camera.z',pos.z,t));look=look.clone();look.set(layer('camera.tx',look.x,t),layer('camera.ty',look.y,t),layer('camera.tz',look.z,t))}
 {const cl=clipEval('camera',t);if(cl){pos=pos.clone();look=look.clone();if(cl.turnW>0)look.lerp(clipPos(cl.turnTo),cl.turnW);if(cl.lookW>0)look.lerp(clipPos(cl.lookTo),cl.lookW*.6);if(cl.crouchW>0)pos.y-=cl.crouch*cl.crouchW;pos.x+=cl.by[0];pos.y+=cl.by[1];pos.z+=cl.by[2]}}
 fov=layer('camera.fov',fov,t);cam.position.copy(pos);cam.lookAt(look);if(cam.fov!==fov){cam.fov=fov;cam.updateProjectionMatrix()}
 {const rl=STATE.curves.length?layer('camera.roll',0,t):0;if(rl)cam.rotateZ(rl)}
 for(const d of SKD)d.m.quaternion.copy(cam.quaternion);for(const P of PUFFS)P.m.quaternion.copy(cam.quaternion);
}


//@section underwater — underwater scene, big ripples, light rays, string guy underwater, bubbles, spray
// ---------- shots 10-11: under the puddle ----------
const UW=new THREE.Group();UW.visible=false;scene.add(UW);
const WATER=C('#1d4458'),UWFOG=new THREE.Fog(0x1d4458,8,95);
{const sh=new THREE.Shape();sh.moveTo(-400,-400);sh.lineTo(400,-400);sh.lineTo(400,400);sh.lineTo(-400,400);sh.lineTo(-400,-400);
 const hole=new THREE.Path();hole.absellipse(0,0,1.8,1.8,0,PI*2,true);sh.holes.push(hole);
 const ceil=new THREE.Mesh(new THREE.ShapeGeometry(sh,48),flat(0x2a2217,{fog:true}));ceil.rotation.x=HP;ceil.position.set(PX,-.06,PCZ);UW.add(ceil)}
const under=new THREE.Mesh(new THREE.CircleGeometry(1,48),flat(0xcfe3f0,{transparent:true,opacity:.72}));under.rotation.x=HP;under.scale.set(1.8,1.8,1);under.position.set(PX,-.03,PCZ);UW.add(under);
const BIGR=[];for(let i=0;i<8;i++){const m=new THREE.Mesh(new THREE.RingGeometry(.985,1,96),flat(0xd8ecf6,{transparent:true,opacity:0,depthWrite:false,fog:true,side:THREE.DoubleSide}));m.rotation.x=HP;m.position.set(PX,-.35,PCZ);UW.add(m);BIGR.push(m)}
const URING=[];for(let i=0;i<5;i++){const m=new THREE.Mesh(new THREE.RingGeometry(.93,1,48),flat(0xffffff,{transparent:true,opacity:0,depthWrite:false}));m.rotation.x=HP;m.position.set(PX,-.045,PCZ);UW.add(m);URING.push(m)}
const RAYM=flat(0xbfe0ff,{transparent:true,opacity:.07,depthWrite:false,side:THREE.DoubleSide,fog:true});
for(let i=0;i<5;i++){const g=new THREE.PlaneGeometry(1,1);g.translate(0,-.5,0);const m=new THREE.Mesh(g,RAYM);m.scale.set(.6+i*.25,60,1);m.position.set(PX-1.2+i*.6,-.05,PCZ+(i%2?.5:-.4));m.rotation.set(0,i*.7,.06*(i-2));UW.add(m)}
{const r=rngF(71),P=[];for(let i=0;i<500;i++)P.push(PX+(r()-.5)*120,-2-r()*70,PCZ+(r()-.5)*120);const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(P,3));UW.add(new THREE.Points(g,new THREE.PointsMaterial({color:0x6d8aa0,size:2,sizeAttenuation:false})))}
// the string creature, big and red, flowing in the depths
const CRM=new LineMaterial({color:0xb3122a,linewidth:3});
const crGeo=new LineSegmentsGeometry(),crLines=new LineSegments2(crGeo,CRM);crLines.frustumCulled=false;UW.add(crLines);let crArr=null;
const CRS=[];{const r=rngF(91);for(let i=0;i<14;i++)CRS.push({n:30+(r()*16|0),lag:.12+r()*.1,amp:.25+r()*.5,ph:r()*6.28,sp:.6+r()*.7,o:V((r()-.5)*1.6,(r()-.5)*1.6,(r()-.5)*1.6)})}
function crHead(t){const a=t*.3;let p=V(PX+Math.cos(a)*10,-46+3*Math.sin(t*.5),PCZ+Math.sin(a)*8);const rise=ss(T11+4.6,DUR,t);p.lerp(V(PX,-14,PCZ),rise*.7);return p}
function creature2(t){const segs=[];
 for(const s2 of CRS){let prev=null;for(let j=0;j<s2.n;j++){const k=j/s2.n,h=crHead(t-j*s2.lag);
  const p=h.add(s2.o.clone().multiplyScalar(.6+k*1.6)).add(V(Math.sin(j*.35-t*s2.sp+s2.ph)*s2.amp*k*2.2,Math.cos(j*.3-t*s2.sp*.8+s2.ph)*s2.amp*k*1.6,Math.sin(j*.28-t*s2.sp*.7+s2.ph*2)*s2.amp*k*2.2));
  if(prev)segs.push(prev,p);prev=p}}
 if(!crArr){crArr=new Float32Array(segs.length*3);segs.forEach((v,i)=>{crArr[i*3]=v.x;crArr[i*3+1]=v.y;crArr[i*3+2]=v.z});crGeo.setPositions(crArr)}
 else{const ib=crGeo.attributes.instanceStart.data;segs.forEach((v,i)=>{ib.array[i*3]=v.x;ib.array[i*3+1]=v.y;ib.array[i*3+2]=v.z});ib.needsUpdate=true}}
const SKYFOG=scene.fog;
// bubbles out of his mouth (underwater close-up) and slow-motion spray when the thing bursts out
const BUBM=flat(0xeaf6ff,{transparent:true,opacity:.85,depthWrite:false}),BUBR=new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.9,depthWrite:false});
const BUB=[];{const r=rngF(77);for(let i=0;i<34;i++){const g=new THREE.Group(),c=new THREE.Mesh(new THREE.CircleGeometry(1,20),BUBM),h=new THREE.Mesh(new THREE.CircleGeometry(.3,10),BUBR);h.position.set(-.35,.35,.01);g.add(c,h);g.visible=false;scene.add(g);
 const o=.06+i*.022+r()*.03;BUB.push({g,o,te:T_MOUTH+o,sp:1+r()*2.2,lx:(r()-.5)*2.4,lz:(r()-.5)*2.4,sz:.018+r()*.04,ph:r()*6})}}
const SPRM=flat(0x121212);
const SPR=[];{const r=rngF(88);for(let i=0;i<170;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(1,8,6),SPRM);m.visible=false;scene.add(m);const a=r()*6.28,col=i<60;
 SPR.push({m,a,d:r()*(col?.5:1.3),vy:col?9+r()*14:3+r()*8,vh:col?.1+r()*.7:1.2+r()*4,te:r()*(col?.25:.4),sz:col?.025+r()*.06:.03+r()*.08})}}
//@section action-fx — kick dust, shockwave, sand grooves, crater, landing marks and dust, sand trails
const KD=[];{const r=rngF(99);for(let i=0;i<40;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(1,8,6),DUSTM[i%3]);m.visible=false;scene.add(m);KD.push({m,land:i>=14,a:r()*6.28,v:i<14?1.6+r()*3.5:.8+r()*2.2,up:i<14?.6+r()*2.2:.4+r()*1.4,sz:i<14?.07+r()*.14:.04+r()*.09,te:r()*.12})}}
function dustFX(t){for(const d of KD){const t0=d.land?T_LAND:T19+.34,a=t-t0-d.te,on=a>0&&a<(d.land?2.2:1.2)&&t>=T19;d.m.visible=on;if(!on)continue;
 const sc=d.land?3.5:1,o=d.land?V(FXE,0,FZE):V(FXE+.2,0,FZE+.25),e=1-Math.exp(-a*3);d.m.position.set(o.x+Math.cos(d.a)*d.v*e*sc,d.up*e*sc*.6+.03,o.z+Math.sin(d.a)*d.v*e*sc);d.m.scale.setScalar(d.sz*sc*(1+a*1.5)*(1-a/(d.land?2.2:1.2)))}}
const SHK=[];for(let i=0;i<3;i++){const m=new THREE.Mesh(new THREE.RingGeometry(.86,1,64),flat(0xfff6dc,{transparent:true,opacity:0,depthWrite:false}));m.rotation.x=-HP;m.position.y=.04;m.renderOrder=3;scene.add(m);SHK.push(m)}
const GROOVEM=flat(0x9a7a55,{polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2});
const GRV=[];function groove(){const m=new THREE.Mesh(new THREE.PlaneGeometry(1,1),GROOVEM);m.rotation.x=-HP;m.position.y=.006;m.visible=false;scene.add(m);GRV.push(m);return m}
const SKG=[groove(),groove()],LDG=[groove(),groove()],KCR=new THREE.Mesh(blobGeo(13,.35,40),GROOVEM);KCR.rotation.x=-HP;KCR.position.y=.007;KCR.visible=false;scene.add(KCR);
const LMM=[0,1,2,3].map(i=>{const m=new THREE.Mesh(blobGeo(20+i,.4,30),GROOVEM);m.rotation.x=-HP;m.position.y=.007;m.visible=false;scene.add(m);return m});
const LDUST=[];{const r=rngF(123);for(let i=0;i<60;i++){const m=new THREE.Mesh(new THREE.SphereGeometry(1,8,6),DUSTM[i%3]);m.visible=false;scene.add(m);LDUST.push({m,a:(r()-.5)*1.6,v:.6+r()*3.2,up:.3+r()*2.2,sz:.08+r()*.22,te:r()*.5})}}
function trailsFX(t){
 GROOVEM.color.copy(PAL.dayGround[3]).multiplyScalar(.74);
 const sx0=FX0+16,sx=fleaX2(Math.min(t,TSK+SKL));SKG.forEach((m,i)=>{const on=t>=TSK&&t<T10;m.visible=on&&sx0-sx>.05;if(!m.visible)return;m.scale.set(sx0-sx,.07,1);m.position.set((sx0+sx)/2,.006,FZC+(i?.22:-.22))});
 KCR.visible=t>=T19+.34;KCR.position.x=FXE;KCR.position.z=FZE;KCR.scale.set(.5,.38,1);
 SHK.forEach((m,i)=>{const a=t-T19-.34-i*.06;if(a<0||a>.55){m.material.opacity=0;return}const R=.2+a*9;m.scale.set(R,R,1);m.position.x=FXE;m.position.z=FZE;m.material.opacity=.9*(1-a/.55)});
 LMM.forEach((m,i)=>{const P=LMARK[i];m.visible=t>=T_LAND+.12&&!!P;if(m.visible){m.position.x=P.x;m.position.z=P.z;m.scale.setScalar(.55)}});
 const la=fleaAir(T_FL),lb=fleaAir(Math.max(t,T_FL));LDG.forEach((m,i)=>{const len=Math.hypot(lb.x-la.x,lb.z-la.z);m.visible=t>=T_FL&&len>.03;if(!m.visible)return;m.scale.set(len,.07,1);m.position.set((la.x+lb.x)/2,.006,(la.z+lb.z)/2+(i?.22:-.22))});
 for(const d of LDUST){const a=t-T_FL-d.te*.4,on=a>0&&a<3;d.m.visible=on;if(!on)continue;const e=1-Math.exp(-a*1.6),ang=Math.atan2(-DIRP.z,-DIRP.x)+d.a;
  d.m.position.set(lb.x+Math.cos(ang)*d.v*e*1.4,d.up*e+.05,lb.z+Math.sin(ang)*d.v*e*1.4);d.m.scale.setScalar(d.sz*(1+a*1.2)*(1-a/3))}
}
//@section run-fx — run dust trail, sand specks, strand reaching out of the dust, per-frame burst/underwater
const RD=[];{const r=rngF(321);for(let o=.05;o<16;o+=.028){const te=T_RUN+o;const m=new THREE.Mesh(new THREE.SphereGeometry(1,8,6),DUSTM[(r()*3)|0]);m.visible=false;scene.add(m);RD.push({m,te,o,dx:(r()-.5)*1,up:.6+r()*2.6,R:.45+r()*.9,L:3+r()*2,dr:(r()-.5)*3})}}
const SPEK=[];{const r=rngF(654);for(let i=0;i<260;i++){const m=new THREE.Mesh(new THREE.CircleGeometry(1,6),GROOVEM);m.rotation.x=-HP;m.visible=false;scene.add(m);SPEK.push({m,x:(r()-.5)*10,z:r()*170,s:.03+r()*.09})}}
const SP2=new THREE.Mesh(new THREE.SphereGeometry(1,10,8),DROOLM);SP2.visible=false;scene.add(SP2);const SP2S=new THREE.Mesh(blobGeo(77,.4,30),GROOVEM);SP2S.rotation.x=-HP;SP2S.visible=false;scene.add(SP2S);
const strandGeo=new LineSegmentsGeometry(),strand=new LineSegments2(strandGeo,lineMat);strand.frustumCulled=false;strand.visible=false;scene.add(strand);let stArr=null;
function runFX(t){
 const LP=fleaAir(T_RUN);
 for(const d of RD){const a=t-d.te,on=t>=T_RUN&&a>0&&a<d.L;d.m.visible=on;if(!on)continue;const f=fleaAir(d.te),g=1-Math.exp(-a*2.5);
  d.m.position.set(f.x+d.dx+d.dr*g,d.up*g*.8+.15,f.z-.4-a*.6);d.m.scale.setScalar(d.R*(.4+g*1.6)*cl((d.L-a)/.8,0,1))}
 for(const k of SPEK){k.m.visible=t>=T_F;if(!k.m.visible)continue;k.m.position.set(LP.x+k.x,.006,LP.z+k.z-6);k.m.scale.setScalar(k.s)}
 const S2=T_F+2.0,q=t-S2;SP2.visible=q>0&&q<.42;SP2S.visible=q>=.42&&t<T_G;
 {const a=fleaAir(S2),dir=V(.25,0,1).normalize(),st=V(a.x,.78,a.z+.42);if(SP2.visible){const qq=q;SP2.position.set(st.x+dir.x*qq*3.2,st.y+qq*1.2-4.9*qq*qq,st.z+dir.z*qq*3.2);SP2.scale.setScalar(.03)}
  SP2S.position.set(st.x+dir.x*1.35,.008,st.z+dir.z*1.35);SP2S.scale.setScalar(.09)}
 // a strand reaching out of the dust behind him
 const sOn=t>=T_H+.5;strand.visible=sOn;if(!sOn)return;const f=fleaAir(t),k=ss(T_H+.5,DUR-.2,t),M=26,pts=[];
 const base=V(f.x+.8,1.6,f.z-11),tip=V(f.x+.15,1.05,f.z-lerp(8.5,1.1,k));
 for(let i=0;i<M;i++){const u=i/(M-1);const p=base.clone().lerp(tip,u);p.x+=Math.sin(u*7-t*5)*.35*(1-u*.6);p.y+=Math.sin(u*5+t*3.3)*.25*(1-u*.5)+.6*Math.sin(u*PI);pts.push(p)}
 const segs=[];for(let i=0;i<M-1;i++)segs.push(pts[i],pts[i+1]);
 if(!stArr){stArr=new Float32Array(segs.length*3);segs.forEach((v,i)=>{stArr[i*3]=v.x;stArr[i*3+1]=v.y;stArr[i*3+2]=v.z});strandGeo.setPositions(stArr)}
 else{const ib=strandGeo.attributes.instanceStart.data;segs.forEach((v,i)=>{ib.array[i*3]=v.x;ib.array[i*3+1]=v.y;ib.array[i*3+2]=v.z});ib.needsUpdate=true}}
function burstFX(t){dustFX(t);trailsFX(t);runFX(t);for(const d of RD)if(d.m.visible)d.m.quaternion.copy(cam.quaternion);
 const mw=mouth.getWorldPosition(V()),q=F.face.getWorldQuaternion(new THREE.Quaternion()),n=V(0,0,1).applyQuaternion(q),ax=V(1,0,0).applyQuaternion(q),ay=V(0,1,0).applyQuaternion(q);
 for(const b of BUB){const a=t-b.te,on=t>=T_FACE&&t<T14&&a>0&&a<1.6;b.g.visible=on;if(!on)continue;
  const e=(1-Math.exp(-a*4))/4;const p=mw.clone().addScaledVector(n,b.sp*e*.55).addScaledVector(ax,b.lx*e+.04*Math.sin(a*9+b.ph)).addScaledVector(ay,b.lz*e+a*a*.25);
  b.g.position.copy(p);b.g.quaternion.copy(cam.quaternion);const sc=b.sz*(1+.12*Math.sin(a*14+b.ph))*(a>1.3?1-(a-1.3)/.3:1);b.g.scale.setScalar(Math.max(.001,sc))}
 for(const d of SPR){const a=(t-T14-.25-d.te)*.42,on=t>=T14&&t<T17&&a>0;let y=0;if(on){y=d.vy*a-4.9*a*a+(t>=T15?0:0)}d.m.visible=on&&y>0;if(!d.m.visible)continue;
  const r=d.d+d.vh*a;d.m.position.set(PX+Math.cos(d.a)*r,y,PCZ+Math.sin(d.a)*r);d.m.scale.setScalar(d.sz)}}
function underwater(t){
 const on=t>=T10&&t<T14;UW.visible=on;sky.visible=!on;ground.visible=!on;lines.visible=!on||t>=T11-1.5;RIDGE.forEach(m=>m.visible=!on);sun.visible=sun.visible&&!on;for(const sh of SHADOWS)if(on)sh.m.visible=false;
 if(on){puddle.visible=false;rim.visible=false;refl.visible=false;scene.fog=UWFOG;scene.background=WATER;CR.forEach(m=>m.material.opacity=0);
  URING.forEach((m,i)=>{const u=((t-T10)/1.4+i/5)%1;m.scale.set(1.75*(.08+u*.92),1.75*(.08+u*.92),1);m.material.opacity=.55*(1-u)});
  crLines.visible=false;
  BIGR.forEach(m=>m.material.opacity=0);under.material.opacity=t>=T_FACE-.4?.18:lerp(.18,.72,ss(T10+1.6,T10+3.2,t))}
 else{scene.fog=SKYFOG;scene.background=null}
 $('fade').style.opacity=Math.max(+$('fade').style.opacity||0,ss(DUR-.12,DUR,t),t<T10?ss(T10-.6,T10,t):1-ss(T10,T10+1.4,t));
}
//@section palettes — colour palettes, day colours, gradient styles, palette buttons
// ---------- palettes ----------
const PALS={
 'Dusk violet':{sky:[['#0b0f26','#121a3a','#1f2c56','#3a4a7e'],['#141638','#24275a','#3b3a78','#7a5c92']],ground:[['#221e34','#2b2641','#35304e','#443c62','#55497a'],['#2a2238','#352b45','#433553','#5a4568','#7a5a82']],ridge:['#2f2948','#3a3354'],rock:['#231f37','#2a2541'],moon:'#f2e5ad',halo:'#bfc4ff',star:'#e9e3c8',fig:'#07060b',puddle:['#48436c','#504a78'],ring:'#8d93c4'},
 'Blue + red':{sky:[['#050a1c','#0a1430','#132248','#1f3566'],['#08102a','#10204a','#1c3268','#2f4c8c']],ground:[['#040814','#071026','#0b1834','#112244','#1a3058'],['#060c1c','#0b1630','#112040','#192c54','#26406e']],ridge:['#081228','#0d1a36'],rock:['#030610','#050a18'],moon:'#dfe8ff',halo:'#6f8fd8',star:'#c8d6ff',fig:'#a3142a',puddle:['#14224a','#1a2c5a'],ring:'#4d6cb4'},
 'Warm desert':{sky:[['#140a12','#24121a','#3a1c22','#5c2c2a'],['#1e0e16','#3a1a20','#5e2c28','#a2502e']],ground:[['#1c120e','#2a1a12','#3a2416','#4e3018','#64401e'],['#24160e','#341f12','#482a16','#643a1a','#8a5220']],ridge:['#2a1410','#381c14'],rock:['#140c08','#1c120c'],moon:'#ffe7c2',halo:'#ffb070',star:'#ffe2c0',fig:'#0a0605',puddle:['#3a2a3a','#5a3a40'],ring:'#b07a62'},
 'Ink & paper':{sky:[['#d9d3c4','#e2ddcf','#ebe6da','#f3efe6'],['#ddd2c0','#e8dccb','#f0e6d6','#f8efe0']],ground:[['#b8b1a2','#c4bdae','#cfc9bb','#dad4c7','#e6e1d5'],['#bdb1a0','#c9beac','#d4cab9','#dfd6c6','#ebe3d3']],ridge:['#c9c2b3','#d3cdbf'],rock:['#8f887a','#9d9688'],moon:'#141210',halo:'#141210',star:'#a39d90',fig:'#141210',puddle:['#a9a6a4','#b0aca8'],ring:'#141210'},
 'Riso zine':{sky:[['#1d3b5e','#25507a','#2f6a92','#3d86a8'],['#26406a','#33588a','#4a72a0','#e46f8e']],ground:[['#c84a6a','#d65a78','#e26c86','#ec8094','#f496a4'],['#c8506a','#d86478','#e47a88','#f09298','#f8aaa8']],ridge:['#1d3b5e','#25507a'],rock:['#8c2e4a','#a33a56'],moon:'#ffe46a',halo:'#ffe46a',star:'#ffe46a',fig:'#121a2a',puddle:['#3d86a8','#4a92b0'],ring:'#ffe46a',grain:true},
 'Acid green':{sky:[['#040a06','#08140c','#0e2214','#18361e'],['#06100a','#0c1c10','#16301a','#2a5028']],ground:[['#060a04','#0a1208','#101a0c','#182612','#22341a'],['#080e06','#0e180a','#16240e','#203414','#2e4a1c']],ridge:['#0a140a','#0e1c0e'],rock:['#030602','#050a04'],moon:'#c8ff5a',halo:'#7ad83a',star:'#b6e88a',fig:'#000000',puddle:['#1a3a1a','#24502a'],ring:'#7ad83a'}
};
const DAYS={"Dusk violet": [["#7fb6e6", "#9cc7ec", "#bcd9f0", "#dcebf3"], ["#c9a774", "#d3b382", "#dcbf90", "#e5cb9f", "#eed8b0"]], "Blue + red": [["#3f7fd0", "#5a95dc", "#7aaee6", "#a3c8ef"], ["#2a4f8a", "#33609c", "#3f72ae", "#4d86c0", "#5f9cd0"]], "Warm desert": [["#e8a25c", "#f0b673", "#f6cb8e", "#fae0ad"], ["#b5652e", "#c47436", "#d08442", "#db9552", "#e6a866"]], "Ink & paper": [["#f4f0e6", "#f6f2e9", "#f8f5ee", "#fbf9f3"], ["#e0d9ca", "#e6e0d2", "#ebe6da", "#f0ece2", "#f5f2ea"]], "Riso zine": [["#5fb3d0", "#76c2da", "#93d1e3", "#b5e0ec"], ["#f06c8c", "#f47e98", "#f792a6", "#f9a8b6", "#fbbec6"]], "Acid green": [["#b8e86a", "#c8ef84", "#d8f4a2", "#e6f8c0"], ["#4a6a1e", "#577a24", "#64892c", "#729a36", "#82ac42"]]};
let PAL=null;const PALKEY='puddle-shot1-palette';
// custom palettes: a preset as the base, then any of these overrides on top
function applyWorld(o){if(!o)return;const set=(arr,v)=>v.forEach((h,i)=>arr[i].set(h));
 if(o.sky)set(PAL.daySky,o.sky);if(o.ground){set(PAL.dayGround,o.ground);PAL.ridgeD=[PAL.dayGround[4].clone().multiplyScalar(.86),PAL.dayGround[4].clone().multiplyScalar(.93)];PAL.rockD=[PAL.dayGround[1].clone().multiplyScalar(.7),PAL.dayGround[2].clone().multiplyScalar(.72)];if(!o.puddle)PAL.puddleD=PAL.dayGround[3].clone().lerp(PAL.daySky[1],.3)}
 if(o.nightSky)o.nightSky.forEach((h,i)=>{NIGHT[i].set(h);DAWN[i].set(h)});if(o.nightGround)o.nightGround.forEach((h,i)=>{GN[i].set(h);GD[i].set(h)});
 if(o.puddle)PAL.puddleOver=C(o.puddle);if(o.sun){PAL.sun=C(o.sun);PAL.sunOver=C(o.sun);sunM.color.copy(PAL.sun)}if(o.dust){PAL.dust=o.dust.map(C);DUSTM.forEach((m,i)=>m.color.copy(PAL.dust[i]))}
 if(o.fog){WATER.set(o.fog);UWFOG.color.set(o.fog)}if(o.figure)lineMat.color.set(o.figure)}
function applyPalette(name){WATER.set('#1d4458');UWFOG.color.set('#1d4458');const P=PALS[name]||PALS['Dusk violet'];const D=DAYS[name]||DAYS['Dusk violet'];PAL={puddle:P.puddle.map(C),daySky:D[0].map(C),dayGround:D[1].map(C),ridgeN:P.ridge.map(C),rockN:P.rock.map(C)};PAL.ridgeD=[PAL.dayGround[4].clone().multiplyScalar(.86),PAL.dayGround[4].clone().multiplyScalar(.93)];PAL.rockD=[PAL.dayGround[1].clone().multiplyScalar(.7),PAL.dayGround[2].clone().multiplyScalar(.72)];PAL.sun=C(({'Dusk violet':'#fff1c4','Blue + red':'#ffffff','Warm desert':'#fff3d6','Ink & paper':'#141210','Riso zine':'#ffe46a','Acid green':'#f4ffd0'})[name]||'#fff1c4');PAL.dust=[PAL.dayGround[4].clone().lerp(C('#ffffff'),.3),PAL.dayGround[4].clone(),PAL.dayGround[3].clone()];PAL.puddleD=PAL.dayGround[3].clone().lerp(PAL.daySky[1],.3);PAL.puddleOver=null;PAL.sunOver=null;
 for(let i=0;i<4;i++){NIGHT[i].set(P.sky[0][i]);DAWN[i].set(P.sky[1][i])}
 for(let i=0;i<5;i++){GN[i].set(P.ground[0][i]);GD[i].set(P.ground[1][i])}
 RIDGE.forEach((m,i)=>m.color.set(P.ridge[i]));ROCKM.forEach((m,i)=>m.color.set(P.rock[i%2]));
 MOONM.color.set(P.moon);HALO.forEach(m=>m.color.set(P.halo));STARM.color.set(P.star);lineMat.color.set(P.fig);
 rings.forEach(r=>r.material.color.set(P.ring));drops.forEach(d=>d.m.material.color.set(P.ring));
 frame.classList.toggle('grain',!!P.grain);sunM.color.copy(PAL.sun);DUSTM.forEach((m,i)=>m.color.copy(PAL.dust[i]));fleaBody.color.copy(PAL.dayGround[0]).multiplyScalar(.6);
 document.querySelectorAll('#pal button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.p===name));
 try{localStorage.setItem(PALKEY,name)}catch(e){}
}
$('pal').innerHTML=Object.keys(PALS).map(n=>`<button data-p="${n}" style="--a:${PALS[n].sky[0][3]};--b:${PALS[n].ground[0][3]};--c:${PALS[n].fig}">${n}</button>`).join('');
const GRADS=['Bands','Flat','Smooth','Dither','Halftone'],GKEY='puddle-shot1-grad';
function applyGrad(n){const m=Math.max(0,GRADS.indexOf(n));sky.material.uniforms.mode.value=m;ground.material.uniforms.mode.value=m;HALO.forEach(h=>h.visible=n!=='Flat');document.querySelectorAll('#grad button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.g===n));try{localStorage.setItem(GKEY,n)}catch(e){}}
$('grad').innerHTML=GRADS.map(n=>`<button data-g="${n}" class="g">${n}</button>`).join('');
$('grad').addEventListener('click',e=>{const b=e.target.closest('button');if(b){applyGrad(b.dataset.g);if(!playing)render(t)}});
$('pal').addEventListener('click',e=>{const b=e.target.closest('button');if(b)window.director?window.director.dispatch({op:'set',path:'look.palette',value:b.dataset.p}):applyPalette(b.dataset.p)});

//@section render — main per-frame render (night shot, splash, heat haze), playback loop and controls
// ---------- shot ----------
$('scrub').max=DUR.toFixed(2);
function render(t){
 filmRestore();
 size();
 // moon sets: from high-centre to below the horizon
 const day=t>=T_SNAP;moonG.position.set(42,58,-1100);moonG.rotation.z=.25;moonG.visible=false;STARM.visible=false;
 for(let i=0;i<5;i++)ground.material.uniforms['g'+i].value.copy(day?PAL.dayGround[i]:GN[i]);ground.material.uniforms.cp.value.copy(cam.position);for(let i=0;i<4;i++)sky.material.uniforms['c'+i].value.copy(day?PAL.daySky[i]:NIGHT[i]);
 RIDGE.forEach((m,i)=>m.color.copy(day?PAL.ridgeD[i]:PAL.ridgeN[i]));ROCKM.forEach((m,i)=>m.color.copy(day?PAL.rockD[i%2]:PAL.rockN[i%2]));
 puddle.material.color.copy(day?(PAL.puddleOver||PAL.puddleD):PAL.puddle[0]);
 creature(t);
 // splash + ripples
 for(let i=0;i<rings.length;i++){const u=(t-(T_IN-.15)-i*.32)/1.6;const m=rings[i];if(u>0&&u<1){m.visible=true;m.material.opacity=.45*(1-u);m.scale.set(PSX*(.2+u*1.2),PSZ*(.2+u*1.2),1)}else{m.material.opacity=0;m.visible=false}}
 for(const d of drops){const u=t-(T_IN-.1);if(u>0&&u<.55){d.m.visible=true;d.m.position.set(PX+Math.cos(d.a)*d.s*u*4,(d.v*u-4.5*u*u)*3.2+.1,PZ+Math.sin(d.a)*d.s*u*2)}else d.m.visible=false}
 // camera: low, still, a slow creep forward
 const cu=ss(0,DUR,t);cam.position.set(0,.32,1);cam.lookAt(-6,36,-800);
 $('fade').style.opacity=1-ss(0,1,t);
 shot2(t);{const sa=shotAt(t);$('shotlbl').textContent=sa?'Shot '+(sa.shot.i+1)+' · '+sa.shot.id:'';}closeShots(t);underwater(t);burstFX(t);if(t>=T3)ground.material.uniforms.cp.value.set(PX+60,0,FZC);else ground.material.uniforms.cp.value.set(0,.32,1);
 headFX(t);douseFX(t);if(PREVIEW)try{PREVIEW(t)}catch(e){console.error('preview',e)}dAssetFrame(t);extrasFrame(t);const hz=heatAmt(t);if(hz>.001){HMAT.uniforms.time.value=t;HMAT.uniforms.amt.value=hz;
{const d=new THREE.Vector3();cam.getWorldDirection(d);d.y=0;if(d.lengthSq()<1e-6)d.set(0,0,-1);d.normalize();const far=cam.position.clone().addScaledVector(d,5000);far.y=0;far.project(cam);HMAT.uniforms.hy.value=cl(far.y*.5+.5,-.5,1.5)}
  R.setRenderTarget(HRT);R.render(scene,cam);R.setRenderTarget(null);R.render(HSC,HCAM)}
 else R.render(scene,cam);
}
function heatAmt(t){return heatAmtBase(t)*STATE.look.haze}
function heatAmtBase(t){if(t>=T14)return .7;if(t<T_SNAP+.05||t>=T10)return 0;if(t<T3)return 1;if(t<T5)return .55;if(t<T8)return .35;if(t<T9)return .15;return 1}
let t=0,playing=true,last=performance.now();
const q=new URLSearchParams(location.search),still=q.has('still');if(q.has('t'))t=+q.get('t');if(still)playing=false;if(ctx.t!=null)t=ctx.t;if(ctx.playing!=null)playing=ctx.playing;
function sync(){$('scrub').value=t;$('time').textContent=t.toFixed(1)+'s';$('play').textContent=playing?'Pause':'Play';$('play').classList.toggle('on',playing)}
$('play').addEventListener('click',()=>{playing=!playing;sync()});
$('replay').addEventListener('click',()=>{t=0;playing=true;sync()});
$('scrub').addEventListener('input',e=>{t=+e.target.value;SND.prev=-1;sync()});
let LOOP=null;
let ERRSEEN=false,LISTEN=null,PREVIEW=null;function report(e,where){if(ERRSEEN)return;ERRSEEN=true;playing=false;try{sync()}catch(_){}if(ctx.onError)ctx.onError(e,where,t)}
function loop(now){if(ctx.signal&&ctx.signal.aborted)return;try{const dt=Math.min(.1,(now-last)/1000);last=now;if(playing){t+=dt*(LISTEN?1:$('slow').checked?.25:1);if(LOOP&&(t>LOOP[1]||t<LOOP[0])){t=LOOP[0];SND.prev=-1}if(t>=DUR)t=0}render(t);sndFrame(t,playing);sync()}catch(e){report(e,'playing')}requestAnimationFrame(loop)}
//@section sound — sound setup: layers, buses, synth helpers, sound FX
// ===== sound: everything is synthesised live and driven by the timeline =====
const SND={on:false,ctx:null,prev:-1};
const SND_BUSES=['ambience','fx','creature'];
const SND_BUSOF={wind:'ambience',whistle:'ambience',sizzle:'ambience',crackle:'ambience',hum:'ambience',drone:'ambience',under:'ambience',lap:'ambience',rumble:'fx',scrape:'fx',tear:'fx',groan:'creature'};
const CUE_NAMES=['dive','dive-splash','day','skid-stop','spit','spit-land','reveal','mouth-open','drink','plunge','dart','rush','bubbles','pull','burst','kick','creature-land','flea-land','sigh','spit-2','run'];
const DROPHIT={};
function sndInit(){
 const C=new (window.AudioContext||window.webkitAudioContext)();SND.ctx=C;
 const nb=(sec,brown)=>{const b=C.createBuffer(1,C.sampleRate*sec,C.sampleRate),d=b.getChannelData(0);let l=0;for(let i=0;i<d.length;i++){const w=Math.random()*2-1;if(brown){l=(l+.02*w)/1.02;d[i]=l*3.5}else d[i]=w}return b};
 SND.white=nb(2,false);SND.brown=nb(4,true);
 const master=C.createGain();master.gain.value=0;const lp=C.createBiquadFilter();lp.type='lowpass';lp.frequency.value=18000;
 const comp=C.createDynamicsCompressor();comp.threshold.value=-14;comp.ratio.value=4;
 lp.connect(master);master.connect(comp);comp.connect(C.destination);SND.master=master;SND.lp=lp;
 SND.B={};for(const b of SND_BUSES){const g=C.createGain();g.connect(lp);SND.B[b]=g}SND.bus=SND.B.fx;
 // continuous layers
 const loopSrc=(buf,rate=1)=>{const s=C.createBufferSource();s.buffer=buf;s.loop=true;s.playbackRate.value=rate;s.start();return s};
 const layer=(src,type,f,Q)=>{const fl=C.createBiquadFilter();fl.type=type;fl.frequency.value=f;fl.Q.value=Q;const am=C.createGain();am.gain.value=1;const g=C.createGain();g.gain.value=0;src.connect(fl);fl.connect(am);am.connect(g);g.connect(lp);return{f:fl,g,am}};
 SND.L={
  wind:layer(loopSrc(SND.brown),'bandpass',380,.6),
  whistle:layer(loopSrc(SND.white),'bandpass',1300,9),
  rumble:layer(loopSrc(SND.brown,.6),'lowpass',140,.7),
  scrape:layer(loopSrc(SND.white),'bandpass',900,1.2),
  tear:layer(loopSrc(SND.white),'bandpass',3200,5),
  lap:layer(loopSrc(SND.brown,1.4),'bandpass',650,1.5),
  under:layer(loopSrc(SND.brown,.5),'lowpass',260,.7),
 };
 // heat: a thin high sizzle and a low hum
 SND.L.sizzle=layer(loopSrc(SND.white),'highpass',8500,.7);
 // crackle: sparse pops over a hiss, for the sizzle on top of his head
 {const b=C.createBuffer(1,C.sampleRate*3,C.sampleRate),d=b.getChannelData(0);let e=0;for(let i=0;i<d.length;i++){if(Math.random()<.0009)e=.5+Math.random()*.5;e*=.992;d[i]=(Math.random()*2-1)*(.12+e)}SND.L.crackle=layer(loopSrc(b),'highpass',2600,.7)}

 {const o=C.createOscillator();o.frequency.value=96;const g=C.createGain();g.gain.value=0;o.connect(g);g.connect(lp);o.start();SND.L.hum={g}}
 // send every continuous layer to its bus
 for(const k in SND.L){SND.L[k].g.disconnect();SND.L[k].g.connect(SND.B[SND_BUSOF[k]||'fx'])}
 // grit on the skid: chop it with a fast square wave
 {const o=C.createOscillator();o.type='square';o.frequency.value=34;const d=C.createGain();d.gain.value=.5;o.connect(d);d.connect(SND.L.scrape.am.gain);o.start()}
 // low drone (night + underwater)
 {const g=C.createGain();g.gain.value=0;const f=C.createBiquadFilter();f.type='lowpass';f.frequency.value=400;
  for(const [hz,v] of [[55,.5],[55.6,.4],[82.4,.25],[110.3,.12]]){const o=C.createOscillator();o.type='sawtooth';o.frequency.value=hz;const a=C.createGain();a.gain.value=v;o.connect(a);a.connect(f);o.start()}
  f.connect(g);g.connect(SND.B.ambience);SND.L.drone={f,g}}
 // the string thing's groan: slow detuned saws with a wobbling filter
 {const g=C.createGain();g.gain.value=0;const f=C.createBiquadFilter();f.type='lowpass';f.frequency.value=180;f.Q.value=6;const os=[];
  for(const hz of [36,36.7,54.3]){const o=C.createOscillator();o.type='sawtooth';o.frequency.value=hz;o.connect(f);o.start();os.push(o)}
  const lfo=C.createOscillator();lfo.frequency.value=.13;const la=C.createGain();la.gain.value=90;lfo.connect(la);la.connect(f.frequency);lfo.start();
  f.connect(g);g.connect(SND.B.creature);SND.L.groan={f,g,os}}
}
const sNow=()=>SND.ctx.currentTime;
function env(g,at,a,peak,d){g.gain.setValueAtTime(0,at);g.gain.linearRampToValueAtTime(peak,at+a);g.gain.exponentialRampToValueAtTime(.0001,at+a+d);g.gain.setValueAtTime(0,at+a+d+.01)}
function nz(at,dur,type,f0,f1,Q,peak,a=.005,buf){const C=SND.ctx,s=C.createBufferSource();s.buffer=buf||SND.white;const fl=C.createBiquadFilter();fl.type=type;fl.Q.value=Q;fl.frequency.setValueAtTime(f0,at);fl.frequency.exponentialRampToValueAtTime(f1,at+dur);const g=C.createGain();env(g,at,a,peak,dur);s.connect(fl);fl.connect(g);g.connect(SND.bus);s.start(at,Math.random()*1.5);s.stop(at+a+dur+.05)}
function tone(at,dur,type,f0,f1,peak,a=.004){const C=SND.ctx,o=C.createOscillator();o.type=type;o.frequency.setValueAtTime(f0,at);o.frequency.exponentialRampToValueAtTime(f1,at+dur);const g=C.createGain();env(g,at,a,peak,dur);o.connect(g);g.connect(SND.bus);o.start(at);o.stop(at+a+dur+.05)}
const FX={
 tick:(v)=>{const n=sNow();nz(n,.025,'bandpass',2600+Math.random()*1500,1800,2,v)},
 step:(v)=>{const n=sNow();nz(n,.07,'lowpass',1600,500,1,v);tone(n,.05,'sine',140,80,v*.6)},
 thud:(v,f=95)=>{const n=sNow();tone(n,.28,'sine',f,f*.45,v);nz(n,.18,'lowpass',500,120,1,v*.6,.004,SND.brown)},
 whoosh:(dur,f0,f1,v)=>{const n=sNow();nz(n,dur,'bandpass',f0,f1,1.4,v,dur*.6)},
 cut:()=>{const n=sNow();nz(n,.06,'highpass',5000,3000,1,.18);tone(n,.35,'sine',70,40,.35)},
 gloop:(v)=>{const n=sNow();tone(n,.45,'sine',210,55,v);nz(n,.35,'lowpass',900,150,2,v*.7,.01,SND.brown);
  for(let i=0;i<7;i++){const a=n+.12+Math.random()*.9,f=300+Math.random()*500;tone(a,.06+Math.random()*.05,'sine',f,f*2.2,v*.25*(1-i/9))}},
 ptoo:()=>{const n=sNow();nz(n,.02,'lowpass',2500,1200,1,.5);nz(n+.03,.18,'bandpass',2600,1700,2.5,.32,.01);tone(n+.04,.05,'sine',700,1200,.12)},
 splat:(v)=>{const n=sNow();nz(n,.09,'lowpass',2200,500,1.5,v);tone(n,.07,'sine',320,110,v*.6);for(let i=0;i<4;i++)nz(n+.04+Math.random()*.15,.02,'bandpass',3000+Math.random()*2000,2000,3,v*.25)},
 wet:()=>{const n=sNow();for(const d of [0,.07])tone(n+d,.04,'sine',500,1400,.16),nz(n+d,.03,'bandpass',2400,1500,3,.12)},
 plink:(v)=>{const n=sNow();tone(n,.09,'sine',850,1700,v,.002);tone(n+.02,.25,'sine',1250,1100,v*.25);nz(n,.04,'bandpass',3500,2500,3,v*.25)},
 whum:(v)=>{const n=sNow();tone(n,1.6,'sine',62,44,v,.35)},
 douse:(v)=>{const n=sNow();nz(n,2.2,'bandpass',5200,3600,.8,v,.012);nz(n,1.4,'highpass',7500,5200,.7,v*.6,.01);nz(n+.04,.7,'bandpass',1700,700,1,v*.4,.02);
  for(let i=0;i<14;i++){const a=n+Math.random()*1.8;nz(a,.018,'bandpass',3500+Math.random()*4000,2500,4,v*.35*(1-i/16))}},
 ting:(v)=>{const n=sNow();tone(n,.5,'sine',2350,2400,v,.003);tone(n,.35,'sine',4700,4760,v*.35,.003);tone(n+.06,.4,'sine',3130,3150,v*.4,.003)},
};
//@section sound-events — timed sound events, per-frame sound mix, sound button
// timed one-shots
function sndEvents(){const E=sndEventsRaw(),NAMED=[['dive',T_DIVE+.45],['dive-splash',T_IN],['day',T_SNAP],['skid-stop',T3+1.05],['spit',T_SPIT+.03],['spit-land',T_SPIT+.42],['reveal',T5+1.4],['mouth-open',T6+2.8],['drink',T_PRESS],['plunge',T10-.1],['dart',T_DART],['rush',T_RUSH],['bubbles',T_MOUTH+.06],['pull',T_PULLQ],['burst',T14+.1],['kick',T19+.34],['creature-land',T_LAND],['flea-land',T_FL],['sigh',T_F],['spit-2',T_F+2.0],['run',T_RUN]];
 return E.map(([w,f])=>{const n=typeof w==='number'?NAMED.find(([,x])=>Math.abs(x-w)<1e-9):null,sa=typeof w==='number'?shotAt(w):null;return{w,f,name:n?n[0]:null,shot:sa?sa.shot.id:null,offset:sa?+sa.lt.toFixed(3):null}})}
function sndEventsRaw(){
 const E=[[.0,()=>{}]];
 E.push([T_DIVE+.45,()=>FX.whoosh(Math.max(.4,T_IN-T_DIVE-.45),300,1100,.18)]);
 E.push([T_IN,()=>FX.gloop(.55)]);
 E.push([T_SNAP,FX.cut]);
 for(let x=T_RUNIN;x<T3;x+=.052){const v=.015+.07*ss(T_RUNIN,T3,x);E.push([x,()=>FX.tick(v)])}
 for(let x=T3;x<T3+.5;x+=.07)E.push([x,()=>FX.tick(.12)]);
 E.push([T3+1.05,()=>FX.thud(.5)]);
 E.push([T4+.02,()=>FX.whoosh(.2,900,2400,.12)]);
 for(const x of [T4+.35,T4+.75])E.push([x,()=>FX.whoosh(.12,1200,2800,.08)]);
 E.push([T_SPIT+.03,FX.ptoo]);E.push([T_SPIT+.42,()=>FX.splat(.3)]);
 E.push([T5+1.4,()=>FX.whoosh(2.4,250,700,.1)]);
 E.push([T6+2.8,FX.wet]);
 for(const x of [T7+.12,T7+.42])E.push([x,()=>FX.step(.25)]);
 for(const d of DROPS)E.push([()=>DROPHIT[d]??d+.3,()=>FX.plink(.35)]);
 for(let k=0;k<3;k++)E.push([T9+k*1.35,()=>{FX.cut();}]);
 E.push([T_PRESS,()=>{FX.gloop(.3);FX.splat(.2);FX.douse(.34)}]);E.push([T8+1.68,()=>FX.ting(.09)]);for(let k=1;k<3;k++)E.push([T_PRESS+k*2,()=>FX.gloop(.12)]);
 E.push([T10-.1,()=>FX.gloop(.35)]);
 E.push([T_DART,()=>{FX.whoosh(3.3,120,700,.35);FX.thud(.35,70)}]);E.push([T_RUSH,()=>FX.whoosh(.8,300,1400,.3)]);E.push([T15,FX.cut]);E.push([T16,FX.cut]);E.push([T17,FX.cut]);E.push([T18,()=>{FX.cut();FX.whoosh(T19-T18,150,2600,.45)}]);E.push([T19,FX.cut]);E.push([T19+.34,()=>{const n=sNow();tone(n,1.4,'sine',90,24,1,.003);tone(n,.5,'square',55,30,.25,.003);nz(n,.12,'highpass',3000,1500,1,.6,.001);nz(n,1.6,'lowpass',1800,120,1,.7,.005,SND.brown);FX.whoosh(1,200,2400,.35)}]);E.push([T_FL,()=>{FX.thud(.8,70);nz(sNow(),.6,'bandpass',900,300,1.2,.35,.01)}]);E.push([T20,()=>{FX.cut();FX.whoosh(T_FL-T20,1400,300,.32)}]);
 E.push([T_A,()=>{FX.cut();const n=sNow();for(const d of [.45,.62,.95])nz(n+d,.03,'bandpass',2600,1600,3,.18)}]);
 E.push([T_B,()=>{FX.cut();nz(sNow()+.2,.35,'bandpass',500,300,1.5,.12,.05)}]);E.push([T_C,FX.cut]);E.push([T_D,FX.cut]);
 E.push([T_E,()=>{FX.cut();}]);for(let x=T_E+.15;x<T_F;x+=.42)E.push([x,()=>FX.thud(.22,70)]);
 E.push([T_F,()=>{FX.cut();const n=sNow();nz(n+.1,1.1,'bandpass',900,320,1.3,.2,.35)}]);
 E.push([T_F+2.0,FX.ptoo]);E.push([T_F+2.42,()=>FX.splat(.2)]);E.push([T_F+2.5,()=>FX.step(.3)]);
 E.push([T_RUN,()=>{FX.thud(.6,85);FX.whoosh(.8,300,2000,.35)}]);for(let x=T_RUN+.05;x<DUR;x+=.055)E.push([x,()=>FX.tick(.09)]);
 E.push([T_G,FX.cut]);E.push([T_LAND,()=>{FX.thud(1,50);FX.thud(.6,90);FX.whoosh(.9,600,150,.3)}]);
 E.push([T_MOUTH+.06,()=>{FX.gloop(.45);FX.gloop(.3)}]);
 E.push([T_PULLQ,()=>{FX.whoosh(.25,500,2200,.3);FX.splat(.3)}]);
 E.push([T14+.1,()=>{const n=sNow();tone(n,3,'sine',110,26,.8,.03);nz(n,3.6,'lowpass',1400,90,1,.8,.04,SND.brown);nz(n,1.2,'bandpass',900,200,.8,.5,.02);for(let i=0;i<14;i++){const a=n+.3+Math.random()*3,f=120+Math.random()*200;tone(a,.25,'sine',f,f*1.6,.12)}}]);
 return E}
let SEV=null;
function sndFrame(t,playing){
 if(!SND.on||!SND.ctx)return;
 const n=sNow(),L=SND.L,set=(p,v,k=.06)=>p.setTargetAtTime(v,n,k);
 if(!SEV)SEV=sndEvents();
 const p=SND.prev;
 if(playing&&p>=0&&t>p&&t-p<.5)for(const e of SEV){const x=(typeof e.w=='function'?e.w():e.w)+(e.name?(STATE.sound.cue[e.name]||0):0);if(x>p&&x<=t)e.f()}
 SND.prev=playing?t:-1;
 const live=playing?1:0;
 const fadeIn=ss(0,1,t),fadeOut=1-ss(DUR-1.2,DUR,t);
 set(SND.master.gain,LISTEN?0:live*fadeIn*fadeOut*.9*STATE.sound.master,.08);
 {const so=STATE.sound;for(const b of SND_BUSES)set(SND.B[b].gain,so.mute.includes(b)||(so.solo.length&&!so.solo.includes(b))?0:so.bus[b],.05)}
 const uw=t>=T10-.15&&t<T14,slo=t>=T14&&t<T17,run=t>=T_RUN;
 set(SND.lp.frequency,uw?650:slo?1800:18000,uw?.25:.02);
 const night=t<T_SNAP,k9=t>=T9&&t<T10?Math.min(2,Math.floor((t-T9)/1.35)):-1;
 let w=night?.55:0;if(uw)w=0;
 const day=!night&&!uw,hv=day?(t<T3?1:t<T8?.75:t<T9?.45:[.8,1,1.2][Math.max(0,k9)]):0;
 
 // sizzle only while the top of his head is on screen (HEADV), plus steam hissing off his head after the douse
 const steam=t>=T_PRESS&&t<T10?.05*(1-ss(T_PRESS,T_PRESS+3.6,t)):0;
 set(L.sizzle.g.gain,HEADV*.028+steam,.12);set(L.crackle.g.gain,HEADV*.07+steam*.8,.12);set(L.hum.g.gain,hv*.035,.3);
 set(L.wind.g.gain,w);set(L.wind.f.frequency,night?300:420+80*Math.sin(t*.4));
 set(L.whistle.g.gain,night?.012*(1+Math.sin(t*.31)*.6):0);set(L.whistle.f.frequency,1100+300*Math.sin(t*.23));
 set(L.drone.g.gain,night?.05:uw?.12*ss(T10,T10+3,t):0,.3);
 const sk=t>=T3&&t<T3+1.1?1-(t-T3)/1.1:0;
 set(L.rumble.g.gain,t>=T_RUNIN&&t<T3?.5*ss(T_RUNIN,T3,t):run?.3:sk*.7,.1);
 set(L.scrape.g.gain,sk*.32,.02);set(L.scrape.f.frequency,500+700*sk);
 set(L.tear.g.gain,t>=T6+.5&&t<T6+2.8?.02+.015*Math.sin(t*23):0,.03);set(L.tear.f.frequency,2600+(t-T6-.5)*400);
 set(L.lap.g.gain,t>=T5+1.4&&t<T9?(t>=T8?.14:.06)*(1+.5*Math.sin(t*1.3)):0,.2);
 set(L.under.g.gain,uw?.42*ss(T10,T10+1.5,t)*(1+.25*Math.sin(t*.7)):0,.2);
 const gr=t>=T11+.6?ss(T11+.6,T11+6,t)*(1+1.6*ss(T_DART-.2,T_DART+.3,t)*(1-ss(T_RUSH,T_FACE,t))-.5*(t>=T_FACE&&t<T14?1:0)+.6*(slo?ss(T14+.3,T14+2,t):0)):0;
 set(L.groan.g.gain,.22*gr*(.8+.2*Math.sin(t*.9)),.4);L.groan.os.forEach((o,i)=>set(o.frequency,[36,36.7,54.3][i]*(1-.08*ss(T11,T_DART,t))*(1+.5*ss(T_DART-.2,T_DART+.4,t)*(1-ss(T_RUSH,T_FACE,t)))*(slo?.62:1)+Math.sin(t*.37+i)*.6,.5));
}
function sndToggle(){
 if(!SND.ctx)sndInit();
 SND.on=!SND.on;if(SND.on)SND.ctx.resume();else SND.master.gain.setTargetAtTime(0,sNow(),.03);
 SND.prev=-1;$('snd').textContent=SND.on?'Sound on':'Sound off';$('snd').classList.toggle('on',SND.on)}
$('snd').addEventListener('click',sndToggle);

//@section extras — new things added from the Ask box: create them here, update them in extrasFrame(t), which runs every frame
function extrasFrame(t){}
//@end
// ===================== director: lives in director.js; the film hands it this host =====================
let FILM_TARGETS;
const DIRECTOR=createDirector({THREE,scene,camera:cam,renderer:R,presets:PALS,buses:SND_BUSES,cueNames:CUE_NAMES,legacyIds:LEGACY_IDS,defaultShots:DEFAULT_SHOTS,
 entities:Object.keys(CAM_ENT),cameraKinds:['legacy',...Object.keys(CAM_RIGS)],units:{puddle:[PX,0,PCZ]},
 shotAt,edit:()=>({EDIT,DUR}),totalDur,time:()=>t,cues:()=>{if(!SEV)SEV=sndEvents();return SEV},
 afterEdit(shots){rebuildEdit(shots);computeTIN();retimeDrops();_SP=null;
  for(const P of PUFFS)P.te=T_RUNIN+.05+P.o;for(const d of SKD)d.te=T3+d.o;for(const b of BUB)b.te=T_MOUTH+b.o;for(const d of RD)d.te=T_RUN+d.o;
  $('scrub').max=DUR.toFixed(2);if(t>DUR)t=0},
 applyLook(look){const f=look.flea;BURN=f.body;BURNTOP=f.top;INKF.color.set(f.ink);
  {const pl=look.palette;if(typeof pl==='string')applyPalette(pl);else{applyPalette(pl.base||'Dusk violet');applyWorld(pl)}}if(look.creature.color)lineMat.color.set(look.creature.color);lineMat.linewidth=look.creature.width},
 filmTargets:FILM_TARGETS=({
  'sky':()=>[sky],'ground':()=>[ground],'sun':()=>[sun],'sun.glow':()=>SUNH,
  'puddle':()=>[puddle],'puddle.edge':()=>[rim],'puddle.ripples':()=>CR,'puddle.reflection':()=>[refl],'night.ripples':()=>rings,'night.splash':()=>drops.map(d=>d.m),
  'flea':()=>[F.root],'flea.body':()=>[F.body],'flea.face':()=>[F.face],'flea.eyes':()=>[F.eyes],'flea.brows':()=>[F.bL,F.bR],'flea.mouth':()=>[mouth],'flea.lips':()=>[LIPS],
  'flea.armL':()=>[F.anc[1]],'flea.armR':()=>[F.anc[-1]],'flea.legL':()=>[F.legs[1]],'flea.legR':()=>[F.legs[-1]],'flea.shadow':()=>SHADOWS.map(x=>x.m),'flea.far':()=>[flea],
  'creature':()=>[lines],'strand':()=>[strand],
  'drool':()=>[drool,blob,drop],'spit':()=>[spit,splat,SP2,SP2S],'bubbles':()=>BUB.map(b=>b.g),
  'dust.run':()=>PUFFS.map(p=>p.m),'dust.skid':()=>SKD.map(d=>d.m),'dust.kick':()=>KD.map(d=>d.m),'dust.landing':()=>LDUST.map(d=>d.m),'dust.trail':()=>RD.map(d=>d.m),
  'spray':()=>SPR.map(d=>d.m),'shockwave':()=>SHK,'sand.marks':()=>[...SKG,...LDG,KCR,...LMM,...SPEK.map(k=>k.m)],'underwater':()=>[UW]}),
 seek(x){t=Math.max(0,Math.min(DUR-.01,x));SND.prev=-1;render(t);sync()},setPlaying(b){playing=!!b;sync()},setLoop(r){LOOP=r},isPlaying:()=>playing,
 invalidateMotion(){simT=-1;simF=-1;_fc=null;_fc2=null;SEV=null;SND.prev=-1},invalidateSound(){SEV=null},redraw(){if(!playing)render(t)}});
const {STATE,layer,dAssetFrame,filmRestore,clipEval}=DIRECTOR;
window.__setT=x=>{t=x;render(t)};window.__headv=()=>HEADV;
let saved=null;try{saved=localStorage.getItem(PALKEY)}catch(e){}{const pn=q.get('pal')||saved;STATE.look.palette=PALS[pn]?pn:'Dusk violet';applyPalette(STATE.look.palette)}let sg=null;try{sg=localStorage.getItem(GKEY)}catch(e){}applyGrad(q.get('grad')||sg||'Bands');
try{render(t)}catch(e){report(e,'start')}sync();if(!still)requestAnimationFrame(loop);
// what boot.js gets back: stop this copy, carry sound, self-test, click-to-pick
// listening: play a stretch silently and measure the sound (for the in-app assistant, which can't hear)
for(const k of Object.keys(FX)){const f=FX[k];FX[k]=(...a)=>{if(LISTEN)LISTEN.log.push({t:+t.toFixed(2),sound:k,vol:typeof a[0]==='number'?+a[0].toFixed(3):null});return f(...a)}}
async function listen(a,b){
 if(LISTEN)return{error:'already listening'};
 if(!SND.ctx)sndInit();try{await SND.ctx.resume()}catch(e){}
 const C=SND.ctx;if(C.state!=='running')return{error:'the browser blocked audio (click the page once, then try again)'};
 const mk=n=>{const x=C.createAnalyser();x.fftSize=n;x.smoothingTimeConstant=0;return x};
 const all=mk(2048);SND.lp.connect(all);const bus={};for(const k of SND_BUSES){bus[k]=mk(512);SND.B[k].connect(bus[k])}
 const wasOn=SND.on,wasPlaying=playing,t0=t;LISTEN={log:[]};SND.on=true;t=a;SND.prev=-1;playing=true;try{sync()}catch(e){}
 const frames=[],fd=new Float32Array(all.frequencyBinCount),td=new Float32Array(512),ny=C.sampleRate/2;
 const bandOf=i=>{const f0=40*Math.pow(16000/40,i/48),f1=40*Math.pow(16000/40,(i+1)/48);let m=-140;for(let j=Math.floor(f0/ny*fd.length);j<=Math.min(fd.length-1,Math.ceil(f1/ny*fd.length));j++)m=Math.max(m,fd[j]);return Math.round(m)};
 await new Promise(res=>{const start=performance.now();const iv=setInterval(()=>{all.getFloatFrequencyData(fd);const fr={t:+t.toFixed(2),bands:Array.from({length:48},(_,i)=>bandOf(i)),bus:{}};
   for(const k of SND_BUSES){bus[k].getFloatTimeDomainData(td);let r=0;for(const v of td)r+=v*v;fr.bus[k]=Math.round(20*Math.log10(Math.sqrt(r/td.length)+1e-6))}frames.push(fr);
   if(t>=b||t<a-.01||performance.now()-start>(b-a+3)*1000){clearInterval(iv);res()}},50)});
 const log=LISTEN.log;LISTEN=null;SND.on=wasOn;if(!wasOn)SND.master.gain.setTargetAtTime(0,sNow(),.01);playing=wasPlaying;t=a;SND.prev=-1;
 try{SND.lp.disconnect(all);for(const k of SND_BUSES)SND.B[k].disconnect(bus[k])}catch(e){}try{render(t);sync()}catch(e){}
 return{from:a,to:b,frames,log}}
const RC=new THREE.Raycaster();RC.params.Line={threshold:.15};
// where things are: for planning (bounding boxes of the flea, string guy, puddle, and the camera)
const _bx=new THREE.Box3(),r2=v=>[+v.x.toFixed(2),+v.y.toFixed(2),+v.z.toFixed(2)];
function boxOf(name){let objs;try{objs=FILM_TARGETS[name]()}catch(e){return null}_bx.makeEmpty();for(const o of objs){let v=true;for(let q=o;q;q=q.parent)if(!q.visible){v=false;break}if(v)_bx.expandByObject(o)}
 if(_bx.isEmpty())return null;const c=V(),z=V();_bx.getCenter(c);_bx.getSize(z);return{centre:r2(c),size:r2(z)}}
function probe(times){const t0=t,out=[];for(const x of times){t=x;render(x);cam.updateMatrixWorld();const d=cam.getWorldDirection(V());
  out.push({t:+x.toFixed(2),shot:(shotAt(x)||{}).id,camera:{pos:r2(cam.position),looking:r2(d),fov:+cam.fov.toFixed(1)},flea:boxOf('flea'),stringGuy:boxOf('creature'),puddle:boxOf('puddle')})}
 t=t0;SND.prev=-1;render(t0);return out}
function groundAt(nx,ny){RC.setFromCamera({x:nx,y:ny},cam);const o=V();return RC.ray.intersectPlane(new THREE.Plane(V(0,1,0),0),o)&&o.distanceTo(cam.position)<400?[+o.x.toFixed(2),+o.z.toFixed(2)]:null}
const HANDLE={director:window.director,THREE,scene,cam,probe,ground:groundAt,setPreview(f){PREVIEW=f;try{render(t)}catch(e){}},
 time:()=>t,isPlaying:()=>playing,listen,soundOn:()=>SND.on,setSound(b){if(!!b!==SND.on)sndToggle()},
 stop(){playing=false;try{SND.ctx&&SND.ctx.close()}catch(e){}try{R.dispose();R.forceContextLoss()}catch(e){}},
 test(times){const t0=t;let at=t0;try{for(const x of times){at=x;t=x;render(x)}t=t0;SND.prev=-1;render(t0);return null}catch(e){t=t0;try{render(t0)}catch(_){}return{error:e,at:+at.toFixed(2)}}},
 pick(nx,ny){RC.camera=cam;RC.setFromCamera({x:nx,y:ny},cam);const vis=o=>{for(let p=o;p;p=p.parent)if(!p.visible)return false;return true};
  const hits=[];scene.traverse(o=>{if(!(o.isMesh||o.isLine2||o.isLineSegments2)||!vis(o))return;try{RC.intersectObject(o,false,hits)}catch(e){}});hits.sort((a,b)=>a.distance-b.distance);if(!hits.length)return null;
  for(const h of hits){let best=null,bd=1e9;for(const [name,f] of Object.entries(FILM_TARGETS)){let objs;try{objs=f()}catch(e){continue}
   for(const o of objs){let d=0;for(let p=h.object;p;p=p.parent,d++)if(p===o){if(d<bd){bd=d;best=name}break}}}if(best)return best}return null}};
return HANDLE;
}