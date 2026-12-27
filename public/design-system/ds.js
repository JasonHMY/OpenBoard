// Design system optional behaviour for components.css. Zero external runtime dependencies (bundles pinned MIT motion-dom +
// number-flow kernel; see THIRD_PARTY_NOTICES.md). Load it as a module script (type="module", src="ds.js"):
// it wires up the page on load and sets window.ds. Or import { toast, number, spring, flip, keepAnchor, autoHeight, toastStack, drawer, numberFlow } from './ds.js'.
// Ref-05/12/15/16/17 craft & motion layer: swapText, morphButton, checkRing, progressRing, flyDot, glide, flip, pillTabs,
// otp, toggleSecretMask, wireAccordion, setRange, inlineBar, scrub, curveScrub, streamText, spring, autoHeight, toastStack, drawer, numberFlow.
// Everything here only adds to the CSS components: the page still reads and works without it.
// What stands between DS-MORE-START and DS-MORE-END is used on few pages: the slim build (scripts/gen/25-slim.mjs) puts it in a file of its own.

/*DS-MOTION-KERNEL-START*/
/* Vendored MIT motion kernel: motion@15.0.3 + number-flow@0.6.2 (see THIRD_PARTY_NOTICES.md) */
var __DS_MOTION_KERNEL__=(()=>{var Tt=Object.defineProperty;var Oe=Object.getOwnPropertyDescriptor;var Fe=Object.getOwnPropertyNames;var Le=Object.prototype.hasOwnProperty;var je=(e,t)=>{for(var i in t)Tt(e,i,{get:t[i],enumerable:!0})},Ge=(e,t,i,o)=>{if(t&&typeof t=="object"||typeof t=="function")for(let r of Fe(t))!Le.call(e,r)&&r!==i&&Tt(e,r,{get:()=>t[r],enumerable:!(o=Oe(t,r))||o.enumerable});return e};var We=e=>Ge(Tt({},"__esModule",{value:!0}),e);var gi={};je(gi,{NumberFlow:()=>X,animate:()=>Kt,canAnimate:()=>z,continuous:()=>ht,define:()=>bt,formatToData:()=>St,spring:()=>Nt,stagger:()=>zt});var Z=class{constructor(t){this.stop=()=>{for(let o of this.animations)o.stop()};let i=new Set;for(let o of t)o&&i.add(o.grouped||o);this.animations=[...i]}get finished(){return Promise.all(this.animations.map(t=>t.finished))}getAll(t){return this.animations[0][t]}attachTimeline(t){let i=this.animations.map(o=>o.attachTimeline(t));return()=>{i.forEach((o,r)=>{o&&o(),this.animations[r].stop()})}}get time(){return this.getAll("time")}set time(t){for(let i of this.animations)i.time=t}get speed(){return this.getAll("speed")}set speed(t){for(let i of this.animations)i.speed=t}get state(){return this.getAll("state")}get startTime(){return this.getAll("startTime")}get duration(){return Jt(this.animations,"duration")}get iterationDuration(){return Jt(this.animations,"iterationDuration")}play(){for(let t of this.animations)t.play()}pause(){for(let t of this.animations)t.pause()}cancel(){for(let t of this.animations)t.cancel()}complete(){for(let t of this.animations)t.complete()}};function Jt(e,t){let i=0;for(let o=0;o<e.length;o++){let r=e[o][t];r!==null&&r>i&&(i=r)}return i}var F=class extends Z{then(t,i){return this.finished.finally(t).then(()=>{})}};var _t=(e,t,i)=>i>t?t:i<e?e:i;var Et={};function Mt(e){let t;return()=>(t===void 0&&(t=e()),t)}var k=e=>e;var w=e=>e*1e3,T=e=>e/1e3;var Vt=(e,t,i)=>e*(3*(1-e)*((1-e)*t+e*i)+e*e);function V(e,t,i,o){return e===t&&i===o?k:r=>{let n=0,a=1,s=r;for(let m=0;;m++){s>=n&&s<=a||(s=(n+a)/2);let l=Vt(s,e,i)-r;if(l*l<1e-28||m===40)break;l>0?a=s:n=s,s-=l*1e-7/(Vt(s+1e-7,e,i)-r-l)}return Vt(s,t,o)}}var J=e=>t=>t<=.5?e(2*t)/2:(2-e(2*(1-t)))/2;var Q=e=>t=>1-e(1-t);var At=V(.33,1.53,.69,.99),L=Q(At),Qt=J(L);var te=e=>e>=1?1:(e*=2)<1?.5*L(e):.5*(2-Math.pow(2,-10*(e-1)));var tt=e=>1-Math.sin(Math.acos(e)),ee=Q(tt),ie=J(tt);var oe=V(.42,0,1,1),re=V(0,0,.58,1),ne=V(.42,0,.58,1);var j=e=>Array.isArray(e)&&typeof e[0]=="number";var Ue={linear:k,easeIn:oe,easeInOut:ne,easeOut:re,circIn:tt,circInOut:ie,circOut:ee,backIn:L,backInOut:Qt,backOut:At,anticipate:te},ze=e=>typeof e=="string",Dt=e=>{if(j(e)){typeof process<"u";let[t,i,o,r]=e;return V(t,i,o,r)}else if(ze(e))return typeof process<"u",Ue[e];return e};var O={delta:0,timestamp:0,isProcessing:!1};var et;function Ke(){et=void 0}var Ct={now:()=>(et===void 0&&Ct.set(O.isProcessing||Et.useManualTiming?O.timestamp:performance.now()),et),set:e=>{et=e,queueMicrotask(Ke)}};var it=e=>e.startsWith("--");function se(e,t,i){it(t)?e.style.setProperty(t,i):e.style[t]=i}var ae=(e,t,i)=>e.animate(t,i);function le(e,{repeat:t,repeatType:i="loop"},o,r=1){let n,a,s=0;for(let c=0;c<e.length;c++){let u=e[c];u!==null&&(s++||(n=u),a=u)}let l=r<0||t&&i!=="loop"&&t%2===1?0:s-1;return!l||o===void 0?l?a:n:o}var ot=(e,t,i=10)=>{let o="",r=Math.max(Math.round(t/i),2);for(let n=0;n<r;n++)o+=Math.round(e(n/(r-1))*1e4)/1e4+", ";return`linear(${o.substring(0,o.length-2)})`};function rt(e,t=50,i=2e4,o){let r=0,n=e.next(r);for(o?.push(n.value);!n.done&&r<i;)r+=t,n=e.next(r),o?.push(n.value);return r>=i?1/0:r}function pe(e,t=100,i){let{keyframes:o,velocity:r}=e,n=o&&o[o.length-1]-o[0],a=i({...e,velocity:r&&n?r*t/n:r,keyframes:[0,t]}),s=Math.min(rt(a),2e4);return{type:"keyframes",ease:m=>a.next(s*m).value/t,duration:T(s)}}var me=100,ce=10,He=1,qe=800,de=.3,Xe=.3,Ye=.01,Ze=2,Je=.005,Qe=.5,ti=.01,ei=10,fe=.05,he=e=>e<0?1/Math.max(1+e,fe):Math.max(1-e,fe);function ge(e,t){if(!(e>1))return 1;let i=Math.sqrt(e*e-1),o=e-i,r=e+i,n=2*i*Math.exp(-t)*(1+t);return xe(a=>r*Math.exp(-o*a)-o*Math.exp(-r*a)-n,a=>Math.exp(-r*a)-Math.exp(-o*a),t)/t}function It(e,t){return e*Math.sqrt(1-t*t)}var ii=12;function xe(e,t,i){let o=i;for(let r=1;r<ii;r++)o=o-e(o)/t(o);return o}var kt=.001;function oi({duration:e=qe,bounce:t=de}){let i,o,r=he(t);e=_t(ti,ei,T(e)),r<1?(i=l=>{let c=l*r,u=c*e,g=It(l,r),x=Math.exp(-u);return kt-c/g*x},o=l=>{let u=l*r*e,g=r*r*l*l*e,x=Math.exp(-u),y=It(l*l,r);return(-i(l)+kt>0?-1:1)*-g*x/y}):(i=l=>{let c=Math.exp(-l*e),u=l*e+1;return-kt+c*u},o=l=>{let c=Math.exp(-l*e),u=-l*(e*e);return c*u});let n=5/e,a=xe(i,o,n),s=a*ge(r,a*e),m=s*s;return{stiffness:m,damping:r*2*Math.sqrt(m),duration:w(e)}}var $t=(e,t)=>(t?e>=0:e>0)&&e<1/0;function Rt(e,t){if($t(e,t))return e}function ye(e){let t=Rt(e.stiffness),i=Rt(e.damping,!0),o=Rt(e.mass),r={...e,stiffness:t??me,damping:i??ce,mass:o??He,isResolvedFromDuration:!1,isTimeDefined:(t??i??o)===void 0&&(e.duration!==void 0||e.bounce!==void 0)};if(r.isTimeDefined){if(e.visualDuration){let n=he(e.bounce||0),a=2*Math.PI/(e.visualDuration*1.2)*ge(n,2*Math.PI/1.2);r.stiffness=a*a,r.damping=2*n*Math.sqrt(r.stiffness)}else Object.assign(r,oi(r)),r.isResolvedFromDuration=!0;(!$t(r.stiffness)||!$t(r.damping,!0))&&(r.stiffness=me,r.damping=ce)}return r}function ue(e=Xe,t=de){let i=typeof e!="object"?{visualDuration:e,keyframes:[0,1],bounce:t}:e,o=i.keyframes[0],r=i.keyframes[i.keyframes.length-1],n={done:!1,value:o},{stiffness:a,damping:s,mass:m,duration:l,isResolvedFromDuration:c,isTimeDefined:u}=ye(i),g=d=>c?0:-T(d),x=s/(2*Math.sqrt(a*m)),y=T(Math.sqrt(a/m)),h=x*y,p={target:r,delta:r-o,velocity:g(i.velocity)||0,restSpeed:0,restDelta:0},M=()=>{let d=Math.abs(p.delta)<5;p.restSpeed=i.restSpeed||(d?Ye:Ze),p.restDelta=i.restDelta||(d?Je:Qe)};M();let $,v,E;if(x<1){let d=It(y,x),f={A:0,sinC:0,cosC:0,t:-1,env:0,sin:0,cos:0};E=()=>{f.A=(p.velocity+h*p.delta)/d,f.sinC=h*f.A+p.delta*d,f.cosC=h*p.delta-f.A*d};let _=b=>{b!==f.t&&(f.t=b,f.env=Math.exp(-h*b),f.sin=Math.sin(d*b),f.cos=Math.cos(d*b))};$=b=>(_(b),p.target-f.env*(f.A*f.sin+p.delta*f.cos)),v=b=>(_(b),f.env*(f.sinC*f.sin+f.cosC*f.cos))}else if(x===1){let d={C:0};E=()=>{d.C=p.velocity+y*p.delta},$=f=>p.target-Math.exp(-y*f)*(p.delta+d.C*f),v=f=>Math.exp(-y*f)*(y*d.C*f-p.velocity)}else{let d=y*Math.sqrt(x*x-1),f=h-d,_=h+d,b=d<1||u?1/0:300/d,Y=(S,wt)=>Math.exp(wt>b?(h-S)*b-h*wt:-S*wt),B={S:0,F:0};E=()=>{let S=(p.velocity+h*p.delta)/d;B.S=(p.delta+S)/2,B.F=(p.delta-S)/2},$=S=>p.target-B.S*Y(f,S)-B.F*Y(_,S),v=S=>f*B.S*Y(f,S)+_*B.F*Y(_,S)}E();let N=c&&l||null,P={calculatedDuration:N,retarget:(d,f)=>{p.target=d[d.length-1],p.delta=p.target-d[0],p.velocity=g(f),i.restSpeed&&i.restDelta||M(),P.calculatedDuration=N,n.done=!1,E()},velocity:d=>w(v(d)),next:d=>{let f=$(d);if(c)n.done=d>=l;else{let _=w(v(d));n.done=Math.abs(_)<=p.restSpeed&&Math.abs(p.target-f)<=p.restDelta}return n.value=n.done?p.target:f,n},toString:()=>{let d=Math.min(rt(P),2e4),f=ot(_=>P.next(d*_).value,d,30);return d+"ms "+f}};return P}var Nt=Object.assign(ue,{applyToOptions:e=>{let t=pe(e,100,ue);return e.ease=t.ease,e.duration=w(t.duration),e.type="keyframes",e}});function ri(e,t){return{kind:e,animation:t,timestamp:Ct.now(),frameTimestamp:O.timestamp,frameIsProcessing:O.isProcessing}}function ve(e,t,i){let o=globalThis.__MOTION_INSPECT__;if(o)try{o({...ri("animation-start",e),options:i?{...t,...i}:t})}catch{}}var nt=class{constructor(){this.isResolved=!1}get finished(){return this._finished||(this._finished=this.isResolved?Promise.resolve():new Promise(t=>{this._resolve=t}))}updateFinished(){this._finished=this._resolve=void 0,this.isResolved=!1}notifyFinished(){this.isResolved=!0,this._resolve?.()}then(t,i){return this.finished.then(t,i)}};var be={};function st(e,t){let i=Mt(e);return()=>be[t]??i()}var Se=st(()=>window.ScrollTimeline!==void 0,"scrollTimeline");function Bt(e){for(let t=1;t<e.length;t++)e[t]??(e[t]=e[t-1])}var R=([e,t,i,o])=>`cubic-bezier(${e}, ${t}, ${i}, ${o})`;var Ot={linear:"linear",ease:"ease",easeIn:"ease-in",easeOut:"ease-out",easeInOut:"ease-in-out",circIn:R([0,.65,.55,1]),circOut:R([.55,0,1,.45]),backIn:R([.31,.01,.66,-.59]),backOut:R([.33,1.53,.69,.99])};var at=st(()=>{try{document.createElement("div").animate({opacity:0},{easing:"linear(0, 1)"})}catch{return!1}return!0},"linearEasing");function Ft(e,t){if(e)return typeof e=="function"?at()?ot(e,t):"ease-out":j(e)?R(e):Array.isArray(e)?e.map(i=>Ft(i,t)||Ot.easeOut):Ot[e]}function we(e,t,i,{delay:o=0,duration:r=300,repeat:n=0,repeatType:a,ease:s="easeOut",times:m}={},l){let c={[t]:i};m&&(c.offset=m);let u=Ft(s,r);Array.isArray(u)&&(c.easing=u);let g={delay:o,duration:r,easing:Array.isArray(u)?"linear":u,fill:"both",iterations:n+1,direction:a==="reverse"?"alternate":"normal"};return l&&(g.pseudoElement=l),ae(e,c,g)}function Te(e){return typeof e=="function"&&"applyToOptions"in e}function _e({type:e,...t}){return Te(e)&&at()?e.applyToOptions(t):(t.duration??(t.duration=300),t.ease??(t.ease="easeOut"),t)}var G=class extends nt{constructor(t){if(super(),this.finishedTime=null,this.isStopped=!1,this.manualStartTime=null,!t)return;let{element:i,name:o,keyframes:r,pseudoElement:n,allowFlatten:a=!1,finalKeyframe:s,onComplete:m}=t;this.isPseudoElement=!!n,this.allowFlatten=a,this.options=t,typeof process<"u";let l=_e(t);this.animation=we(i,o,r,l,n),l.autoplay===!1&&this.animation.pause(),this.animation.onfinish=this.onFinish=()=>{if(this.animation.onfinish=null,this.finishedTime=this.time,!n){let c=le(r,this.options,s,this.speed);this.updateMotionValue?.(c),se(i,o,c),this.animation.cancel()}m?.(),this.notifyFinished()},ve(this,t,l)}play(){this.isStopped||(this.manualStartTime=null,this.animation.onfinish=this.onFinish,this.animation.play(),this.state==="finished"&&this.updateFinished())}pause(){this.animation.pause()}complete(){this.isStopped||(this.animation.onfinish=this.onFinish),this.animation.finish?.()}cancel(){this.animation.onfinish=null;try{this.animation.cancel()}catch{}}stop(){this.isStopped||(this.isStopped=!0,!(this.state==="idle"||this.finishedTime!==null)&&(this.updateMotionValue?this.updateMotionValue():this.commitStyles(),this.isPseudoElement||this.cancel()))}commitStyles(){let t=this.options?.element;!this.isPseudoElement&&t?.isConnected&&this.animation.commitStyles?.()}get duration(){let t=this.animation.effect?.getComputedTiming?.().duration||0;return T(Number(t))}get iterationDuration(){let{delay:t=0}=this.options||{};return this.duration+T(t)}get time(){return T(Number(this.animation.currentTime)||0)}set time(t){let i=this.finishedTime!==null;this.manualStartTime=null,this.finishedTime=null,this.animation.currentTime=w(t),i&&(this.animation.pause(),this.updateFinished())}get speed(){return this.animation.playbackRate}set speed(t){t<0&&(this.finishedTime=null),this.animation.playbackRate=t}get state(){return this.finishedTime!==null?"finished":this.animation.playState}get startTime(){return this.manualStartTime??Number(this.animation.startTime)}set startTime(t){this.manualStartTime=this.animation.startTime=t}attachTimeline({timeline:t,onAttach:i,observe:o}){return this.allowFlatten&&this.animation.effect?.updateTiming({easing:"linear"}),this.animation.onfinish=this.onFinish=null,t&&Se()?(this.animation.timeline=t,i?.(this.animation),k):o(this)}};var Ee=new WeakMap,Lt=(e,t="")=>`${e}:${t}`;function jt(e){let t=Ee.get(e);return t||(t=new Map,Ee.set(e,t)),t}function Me(e,t){if(e?.inherit&&t){let{inherit:i,...o}=e;return{...t,...o}}return e}function Gt(e,t){let i=e?.[t]??e?.default??e;return i!==e?Me(i,e):i}var Ve=new Set(["borderWidth","borderTopWidth","borderRightWidth","borderBottomWidth","borderLeftWidth","borderRadius","borderTopLeftRadius","borderTopRightRadius","borderBottomRightRadius","borderBottomLeftRadius","width","maxWidth","height","maxHeight","top","right","bottom","left","inset","insetBlock","insetBlockStart","insetBlockEnd","insetInline","insetInlineStart","insetInlineEnd","padding","paddingTop","paddingRight","paddingBottom","paddingLeft","paddingBlock","paddingBlockStart","paddingBlockEnd","paddingInline","paddingInlineStart","paddingInlineEnd","margin","marginTop","marginRight","marginBottom","marginLeft","marginBlock","marginBlockStart","marginBlockEnd","marginInline","marginInlineStart","marginInlineEnd","fontSize","backgroundPositionX","backgroundPositionY"]);function Wt(e,t){for(let i=0;i<e.length;i++)typeof e[i]=="number"&&Ve.has(t)&&(e[i]=e[i]+"px")}var Ae={};function Ut(e,t,i){if(e==null)return[];if(e instanceof EventTarget)return[e];if(typeof e=="string"){let o=t?t.current:Ae.current?.root||document,r=i?.[e]??o.querySelectorAll(e);return r?Array.from(r):[]}return Array.from(e).filter(o=>o!=null)}function lt(e,t){let i=window.getComputedStyle(e);return it(t)?i.getPropertyValue(t):i[t]}function zt(e=.1,{startDelay:t=0,from:i=0,ease:o,grid:r}={}){let n={};return(a,s)=>{let m=n[s];if(!m){let[u,g]=r||[1/0,1],x=Math.min(u,s)-1,y=Math.max(g,Math.ceil(s/u))-1,h=typeof i=="number",p=i==="first"?0:i==="last"?1:.5,M=h?i%u:x*p,$=h?Math.floor(i/u):y*p;m=n[s]=[];for(let v=0;v<s;v++){let E=v%u,N=Math.floor(v/u),P=Math.min(E,x-E),d=Math.min(N,y-N);if(i==="random"){let f=Math.random()*(v+1)|0;m[v]=m[f],m[f]=v}else m[v]=i==="edges"?Math.min(x?P:d,y?d:P):Math.hypot(E-M,N-$)}m.push(r?Math.max(...m):s)}let l=e*m[a],c=e*m[s];return o&&c&&(l=Dt(o)(l/c)*c),t+l}}function De(e,t,i,o){let r=[];return ni(r,e,t,i,o),si(r)}function ni(e,t,i,o,r){if(t==null)return;let n=Ut(t,r),a=n.length;typeof process<"u";for(let s=0;s<a;s++){let m=n[s],l={...o};typeof l.delay=="function"&&(l.delay=l.delay(s,a));for(let c in i){let u=i[c];Array.isArray(u)||(u=[u]);let g={...Gt(l,c)};g.duration&&(g.duration=w(g.duration)),g.delay&&(g.delay=w(g.delay));let x=jt(m),y=Lt(c,g.pseudoElement||""),h=x.get(y);h&&h.stop(),e.push({map:x,key:y,unresolvedKeyframes:u,options:{...g,element:m,name:c,allowFlatten:!l.type&&!l.ease}})}}}function si(e){for(let i=0;i<e.length;i++){let{unresolvedKeyframes:o,options:r}=e[i],{element:n,name:a,pseudoElement:s}=r;!s&&o[0]===null&&(o[0]=lt(n,a)),Bt(o),Wt(o,a),!s&&o.length<2&&o.unshift(lt(n,a)),r.keyframes=o}let t=[];for(let i=0;i<e.length;i++){let{map:o,key:r,options:n}=e[i],a=new G(n);o.set(r,a),a.finished.finally(()=>o.delete(r)),t.push(a)}return t}var ai=e=>{function t(i,o,r){return new F(De(i,o,r,e))}return t},Kt=ai();var A=!0;var Ce=globalThis.process?.env?.NODE_ENV,li=Ce&&!Ce.toLowerCase().startsWith("prod");var Qr=String.raw,qt=String.raw,Pe=A&&(()=>{try{document.createElement("div").animate({opacity:0},{easing:"linear(0, 1)"})}catch{return!1}return!0})(),ke=A&&typeof CSS<"u"&&CSS.supports&&CSS.supports("line-height","mod(1,1)"),ct=A&&typeof matchMedia<"u"?matchMedia("(prefers-reduced-motion: reduce)"):null,U="--_number-flow-d-opacity",ft="--_number-flow-d-width",W="--_number-flow-dx",ut="--_number-flow-d",Re=(()=>{try{return CSS.registerProperty({name:U,syntax:"<number>",inherits:!1,initialValue:"0"}),CSS.registerProperty({name:W,syntax:"<length>",inherits:!0,initialValue:"0px"}),CSS.registerProperty({name:ft,syntax:"<number>",inherits:!1,initialValue:"0"}),CSS.registerProperty({name:ut,syntax:"<number>",inherits:!0,initialValue:"0"}),!0}catch{return!1}})(),mt="round(nearest, calc(var(--number-flow-mask-height, 0.25em) / 2), 1px)",D=`calc(${mt} * 2)`,Ht="var(--number-flow-mask-width, 0.5em)",I=`calc(${Ht} / var(--scale-x))`,pt="#000 0, transparent 71%",dt=qt`:host{display:inline-block;direction:ltr;white-space:nowrap;isolation:isolate;line-height:1}.number,.number__inner{display:inline-block;transform-origin:left top}:host([data-will-change]) :is(.number,.number__inner,.section,.digit,.digit__num,.symbol){will-change:transform}.number{--scale-x:calc(1 + var(${ft}) / var(--width));transform:translateX(var(${W})) scaleX(var(--scale-x));margin:0 calc(-1 * ${Ht});position:relative;-webkit-mask-image:linear-gradient(to right,transparent 0,#000 ${I},#000 calc(100% - ${I}),transparent ),linear-gradient(to bottom,transparent 0,#000 ${D},#000 calc(100% - ${D}),transparent 100% ),radial-gradient(at bottom right,${pt}),radial-gradient(at bottom left,${pt}),radial-gradient(at top left,${pt}),radial-gradient(at top right,${pt});-webkit-mask-size:100% calc(100% - ${D} * 2),calc(100% - ${I} * 2) 100%,${I} ${D},${I} ${D},${I} ${D},${I} ${D};-webkit-mask-position:center,center,top left,top right,bottom right,bottom left;-webkit-mask-repeat:no-repeat}.number__inner{padding:${mt} ${Ht};transform:scaleX(calc(1 / var(--scale-x))) translateX(calc(-1 * var(${W})))}:host > :not(.number){z-index:5}.section,.symbol{display:inline-block;position:relative;isolation:isolate}.section::after{content:'\200b';display:inline-block}.section--justify-left{transform-origin:center left}.section--justify-right{transform-origin:center right}.section > [inert],.symbol > [inert]{margin:0 !important;position:absolute !important;z-index:-1}.digit{display:inline-block;position:relative;--c:var(--current) + var(${ut})}.digit__num,.number .section::after{padding:${mt} 0}.digit__num{display:inline-block;--offset-raw:mod(var(--length) + var(--n) - mod(var(--c),var(--length)),var(--length));--offset:calc( var(--offset-raw) - var(--length) * round(down,var(--offset-raw) / (var(--length) / 2),1) );--y:clamp(-100%,var(--offset) * 100%,100%);transform:translateY(var(--y))}.digit__num[inert]{position:absolute;top:0;left:50%;transform:translateX(-50%) translateY(var(--y))}.digit:not(.is-spinning) .digit__num[inert]{display:none}.symbol__value{display:inline-block;mix-blend-mode:plus-lighter;white-space:pre}.section--justify-left .symbol > [inert]{left:0}.section--justify-right .symbol > [inert]{right:0}.animate-presence{opacity:calc(1 + var(${U}))}`,Ie=A&&typeof HTMLElement<"u"?HTMLElement:class{},$e=qt`:host{display:inline-block;direction:ltr;white-space:nowrap;line-height:1}span{display:inline-block}:host([data-will-change]) span{will-change:transform}.number,.digit{padding:${mt} 0}.symbol{white-space:pre}`;var Ne=(e="")=>qt`:where(number-flow${e}){line-height:1}number-flow${e} > span{font-kerning:none;display:inline-block;padding:${D} 0}`;var pi=(e,t)=>e==null?t:t==null?e:Math.max(e,t),Xt=new WeakMap,ht={onUpdate(e,t,i){if(Xt.set(i,void 0),!i.computedTrend)return;let o=t.integer.concat(t.fraction).filter(s=>s.type==="integer"||s.type==="fraction"),r=e.integer.concat(e.fraction).filter(s=>s.type==="integer"||s.type==="fraction"),n=o.find(s=>!r.find(m=>m.pos===s.pos&&m.value===s.value)),a=r.find(s=>!o.find(m=>s.pos===m.pos&&s.value===m.value));Xt.set(i,pi(n?.pos,a?.pos))},getDelta(e,t,i){let o=e-t,r=Xt.get(i.flow);if(!o&&r!=null&&r>=i.pos)return i.length*i.flow.computedTrend}};var C=(e,t,i)=>{let o=document.createElement(e),[r,n]=Array.isArray(t)?[void 0,t]:[t,i];return r&&Object.assign(o,r),n?.forEach(a=>o.appendChild(a)),o},ci=(e,t)=>{var i;return t==="left"?e.offsetLeft:(((i=e.offsetParent instanceof HTMLElement?e.offsetParent:null)==null?void 0:i.offsetWidth)??0)-e.offsetWidth-e.offsetLeft},fi=e=>e.offsetWidth>0&&e.offsetHeight>0,bt=(e,t)=>{A&&typeof HTMLElement<"u"&&typeof customElements<"u"&&!customElements.get(e)&&customElements.define(e,t)};function ui(e,t,{reverse:i=!1}={}){let o=e.length;for(let r=i?o-1:0;i?r>=0:r<o;i?r--:r++)t(e[r],r)}function St(e,t,i,o){let r=t.formatToParts(e);i&&r.unshift({type:"prefix",value:i}),o&&r.push({type:"suffix",value:o});let n=[],a=[],s=[],m=[],l={},c=h=>`${h}:${l[h]=(l[h]??-1)+1}`,u="",g=!1,x=!1;for(let h of r){u+=h.value;let p=h.type==="minusSign"||h.type==="plusSign"?"sign":h.type;p==="integer"?(g=!0,a.push(...h.value.split("").map(M=>({type:p,value:parseInt(M)})))):p==="group"?a.push({type:p,value:h.value}):p==="decimal"?(x=!0,s.push({type:p,value:h.value,key:c(p)})):p==="fraction"?s.push(...h.value.split("").map(M=>({type:p,value:parseInt(M),key:c(p),pos:-1-l[p]}))):(g||x?m:n).push({type:p,value:h.value,key:c(p)})}let y=[];for(let h=a.length-1;h>=0;h--){let p=a[h];y.unshift(p.type==="integer"?{...p,key:c(p.type),pos:l[p.type]}:{...p,key:c(p.type)})}return{pre:n,integer:y,fraction:s,post:m,valueAsString:u,value:typeof e=="string"?parseFloat(e):e}}var z=ke&&Pe&&Re,K=class extends Ie{constructor(){super(),this.created=!1,this.batched=!1,this._preUpdated=!1;let{animated:t,...i}=this.constructor.defaultProps;this._animated=this.computedAnimated=t,Object.assign(this,i)}get animated(){return this._animated}set animated(t){var i;this.animated!==t&&(this._animated=t,(i=this.shadowRoot)==null||i.getAnimations().forEach(o=>o.finish()))}set data(t){var i,o;if(t==null||t===this._data)return;let{pre:r,integer:n,fraction:a,post:s,value:m}=t;if(this.created){let l=this._data;this._data=t,this.computedTrend=typeof this.trend=="function"?this.trend(l.value,m):this.trend,this.computedAnimated=z&&this._animated&&(!this.respectMotionPreference||!((i=ct)!=null&&i.matches))&&fi(this)&&this.ownerDocument.visibilityState==="visible",(o=this.plugins)==null||o.forEach(c=>{var u;return(u=c.onUpdate)==null?void 0:u.call(c,t,l,this)}),this.batched||this.willUpdate(),this._pre.update(r),this._num.update({integer:n,fraction:a}),this._post.update(s),this.batched||this.didUpdate()}else{this._data=t,this.attachShadow({mode:"open"});try{this._internals??(this._internals=this.attachInternals()),this._internals.role="img"}catch{}let l=document.createElement("style");this.nonce&&(l.nonce=this.nonce),l.textContent=dt,this.shadowRoot.appendChild(l),this._pre=new yt(this,r,{justify:"right",part:"left"}),this.shadowRoot.appendChild(this._pre.el),this._num=new Yt(this,n,a),this.shadowRoot.appendChild(this._num.el),this._post=new yt(this,s,{justify:"left",part:"right"}),this.shadowRoot.appendChild(this._post.el),this.created=!0}try{this._internals.ariaLabel=t.valueAsString}catch{}}willUpdate(){var t;this._preUpdated=z&&this._animated&&(!this.respectMotionPreference||!((t=ct)!=null&&t.matches))&&this.ownerDocument.visibilityState==="visible",this._preUpdated&&(this._pre.willUpdate(),this._num.willUpdate(),this._post.willUpdate())}didUpdate(){if(!this.computedAnimated||!this._preUpdated)return;this._abortAnimationsFinish?this._abortAnimationsFinish.abort():this.dispatchEvent(new Event("animationsstart")),this._pre.didUpdate(),this._num.didUpdate(),this._post.didUpdate();let t=new AbortController;Promise.all(this.shadowRoot.getAnimations().map(i=>i.finished)).then(()=>{t.signal.aborted||(this.dispatchEvent(new Event("animationsfinish")),this._abortAnimationsFinish=void 0)}),this._abortAnimationsFinish=t}};K.defaultProps={transformTiming:{duration:900,easing:"linear(0,.005,.019,.039,.066,.096,.129,.165,.202,.24,.278,.316,.354,.39,.426,.461,.494,.526,.557,.586,.614,.64,.665,.689,.711,.731,.751,.769,.786,.802,.817,.831,.844,.856,.867,.877,.887,.896,.904,.912,.919,.925,.931,.937,.942,.947,.951,.955,.959,.962,.965,.968,.971,.973,.976,.978,.98,.981,.983,.984,.986,.987,.988,.989,.99,.991,.992,.992,.993,.994,.994,.995,.995,.996,.996,.9963,.9967,.9969,.9972,.9975,.9977,.9979,.9981,.9982,.9984,.9985,.9987,.9988,.9989,1)"},spinTiming:void 0,opacityTiming:{duration:450,easing:"ease-out"},animated:!0,trend:(e,t)=>Math.sign(t-e),respectMotionPreference:!0,plugins:void 0,digits:void 0};var Yt=class{constructor(t,i,o,{className:r,...n}={}){this.flow=t,this._integer=new xt(t,i,{justify:"right",part:"integer"}),this._fraction=new xt(t,o,{justify:"left",part:"fraction"}),this._inner=C("span",{className:"number__inner"},[this._integer.el,this._fraction.el]),this.el=C("span",{...n,part:"number",className:`number ${r??""}`},[this._inner])}willUpdate(){this._prevWidth=this.el.offsetWidth,this._prevLeft=this.el.getBoundingClientRect().left,this._integer.willUpdate(),this._fraction.willUpdate()}update({integer:t,fraction:i}){this._integer.update(t),this._fraction.update(i)}didUpdate(){let t=this.el.getBoundingClientRect();this._integer.didUpdate(),this._fraction.didUpdate();let i=this._prevLeft-t.left,o=this.el.offsetWidth,r=this._prevWidth-o;this.el.style.setProperty("--width",String(o)),this.el.animate({[W]:[`${i}px`,"0px"],[ft]:[r,0]},{...this.flow.transformTiming,composite:"accumulate"})}},gt=class{constructor(t,i,{justify:o,className:r,...n},a){this.flow=t,this.children=new Map,this.onCharRemove=m=>()=>{this.children.delete(m)},this.justify=o;let s=i.map(m=>this.addChar(m).el);this.el=C("span",{...n,className:`section section--justify-${o} ${r??""}`},a?a(s):s)}addChar(t,{startDigitsAtZero:i=!1,...o}={}){let r=t.type==="integer"||t.type==="fraction"?new q(this,t.type,i?0:t.value,t.pos,{...o,onRemove:this.onCharRemove(t.key)}):new Zt(this,t.type,t.value,{...o,onRemove:this.onCharRemove(t.key)});return this.children.set(t.key,r),r}unpop(t){t.el.removeAttribute("inert"),t.el.style.top="",t.el.style[this.justify]=""}pop(t){t.forEach(i=>{i.el.style.top=`${i.el.offsetTop}px`,i.el.style[this.justify]=`${ci(i.el,this.justify)}px`}),t.forEach(i=>{i.el.setAttribute("inert",""),i.present=!1})}addNewAndUpdateExisting(t){let i=new Map,o=new Map,r=this.justify==="left",n=r?"prepend":"append";if(ui(t,a=>{let s;this.children.has(a.key)?(s=this.children.get(a.key),o.set(a,s),this.unpop(s),s.present=!0):(s=this.addChar(a,{startDigitsAtZero:!0,animateIn:!0}),i.set(a,s)),this.el[n](s.el)},{reverse:r}),this.flow.computedAnimated){let a=this.el.getBoundingClientRect();i.forEach(s=>{s.willUpdate(a)})}i.forEach((a,s)=>{a.update(s.value)}),o.forEach((a,s)=>{a.update(s.value)})}willUpdate(){let t=this.el.getBoundingClientRect();this._prevOffset=t[this.justify],this.children.forEach(i=>i.willUpdate(t))}didUpdate(){let t=this.el.getBoundingClientRect();this.children.forEach(r=>r.didUpdate(t));let i=t[this.justify],o=this._prevOffset-i;o&&this.children.size&&this.el.animate({transform:[`translateX(${o}px)`,"none"]},{...this.flow.transformTiming,composite:"accumulate"})}},xt=class extends gt{update(t){let i=new Map;this.children.forEach((o,r)=>{t.find(n=>n.key===r)||i.set(r,o),this.unpop(o)}),this.addNewAndUpdateExisting(t),i.forEach(o=>{o instanceof q&&o.update(0)}),this.pop(i)}},yt=class extends gt{update(t){let i=new Map;this.children.forEach((o,r)=>{t.find(n=>n.key===r)||i.set(r,o)}),this.pop(i),this.addNewAndUpdateExisting(t)}},H=class{constructor(t,i,{onRemove:o,animateIn:r=!1}={}){this.flow=t,this.el=i,this._present=!0,this._remove=()=>{var n;this.el.remove(),(n=this._onRemove)==null||n.call(this)},this.el.classList.add("animate-presence"),this.flow.computedAnimated&&r&&this.el.animate({[U]:[-.9999,0]},{...this.flow.opacityTiming,composite:"accumulate"}),this._onRemove=o}get present(){return this._present}set present(t){if(this._present!==t){if(this._present=t,t?this.el.removeAttribute("inert"):this.el.setAttribute("inert",""),!this.flow.computedAnimated){t||this._remove();return}this.el.style.setProperty("--_number-flow-d-opacity",t?"0":"-.999"),this.el.animate({[U]:t?[-.9999,0]:[.999,0]},{...this.flow.opacityTiming,composite:"accumulate"}),t?this.flow.removeEventListener("animationsfinish",this._remove):this.flow.addEventListener("animationsfinish",this._remove,{once:!0})}}},vt=class extends H{constructor(t,i,o,r){super(t.flow,o,r),this.section=t,this.value=i,this.el=o}},q=class extends vt{constructor(t,i,o,r,n){var a,s;let m=(((s=(a=t.flow.digits)==null?void 0:a[r])==null?void 0:s.max)??9)+1,l=Array.from({length:m}).map((u,g)=>{let x=C("span",{className:"digit__num"},[document.createTextNode(String(g))]);return g!==o&&x.setAttribute("inert",""),x.style.setProperty("--n",String(g)),x}),c=C("span",{part:`digit ${i}-digit`,className:"digit"},l);c.style.setProperty("--current",String(o)),c.style.setProperty("--length",String(m)),super(t,o,c,n),this.pos=r,this._onAnimationsFinish=()=>{this.el.classList.remove("is-spinning")},this._numbers=l,this.length=m}willUpdate(t){let i=this.el.getBoundingClientRect();this._prevValue=this.value;let o=i[this.section.justify]-t[this.section.justify],r=i.width/2;this._prevCenter=this.section.justify==="left"?o+r:o-r}update(t){this.el.style.setProperty("--current",String(t)),this._numbers.forEach((i,o)=>o===t?i.removeAttribute("inert"):i.setAttribute("inert","")),this.value=t}didUpdate(t){let i=this.el.getBoundingClientRect(),o=i[this.section.justify]-t[this.section.justify],r=i.width/2,n=this.section.justify==="left"?o+r:o-r,a=this._prevCenter-n;a&&this.el.animate({transform:[`translateX(${a}px)`,"none"]},{...this.flow.transformTiming,composite:"accumulate"});let s=this.getDelta();s&&(this.el.classList.add("is-spinning"),this.el.animate({[ut]:[-s,0]},{...this.flow.spinTiming??this.flow.transformTiming,composite:"accumulate"}),this.flow.addEventListener("animationsfinish",this._onAnimationsFinish,{once:!0}))}getDelta(){var t;if(this.flow.plugins)for(let r of this.flow.plugins){let n=(t=r.getDelta)==null?void 0:t.call(r,this.value,this._prevValue,this);if(n!=null)return n}let i=this.value-this._prevValue,o=this.flow.computedTrend||Math.sign(i);return o<0&&this.value>this._prevValue?this.value-this.length-this._prevValue:o>0&&this.value<this._prevValue?this.length-this._prevValue+this.value:i}},Zt=class extends vt{constructor(t,i,o,r){let n=C("span",{className:"symbol__value",textContent:o});super(t,o,C("span",{part:`symbol ${i}`,className:"symbol"},[n]),r),this.type=i,this._children=new Map,this._onChildRemove=a=>()=>{this._children.delete(a)},this._children.set(o,new H(this.flow,n,{onRemove:this._onChildRemove(o)}))}willUpdate(t){if(this.type==="decimal")return;let i=this.el.getBoundingClientRect();this._prevOffset=i[this.section.justify]-t[this.section.justify]}update(t){if(this.value!==t){let i=this._children.get(this.value);i&&(i.present=!1);let o=this._children.get(t);if(o)o.present=!0;else{let r=C("span",{className:"symbol__value",textContent:t});this.el.appendChild(r),this._children.set(t,new H(this.flow,r,{animateIn:!0,onRemove:this._onChildRemove(t)}))}}this.value=t}didUpdate(t){if(this.type==="decimal")return;let i=this.el.getBoundingClientRect()[this.section.justify]-t[this.section.justify],o=this._prevOffset-i;o&&this.el.animate({transform:[`translateX(${o}px)`,"none"]},{...this.flow.transformTiming,composite:"accumulate"})}};var Be=e=>[$e,Ne(e),dt];var xn=Be(),di="number-flow-connect",hi="number-flow-update";var X=class extends K{constructor(){super(...arguments),this.connected=!1}connectedCallback(){this.connected=!0,this.dispatchEvent(new Event(di,{bubbles:!0}))}disconnectedCallback(){this.connected=!1}get value(){return this._value}update(t){(!this._formatter||this._prevFormat!==this.format||this._prevLocales!==this.locales)&&(this._formatter=new Intl.NumberFormat(this.locales,this.format),this._prevFormat=this.format,this._prevLocales=this.locales),t!=null&&(this._value=t),this.dispatchEvent(new Event(hi,{bubbles:!0})),this.data=St(this._value,this._formatter,this.numberPrefix,this.numberSuffix)}};bt("number-flow",X);return We(gi);})();
/*DS-MOTION-KERNEL-END*/

let cachedMotionKernel = null;
/** Returns the bundled MIT motion kernel ({ animate, spring, stagger, NumberFlow, continuous, canAnimate }). */
export function motionKernel() {
  if (cachedMotionKernel) return cachedMotionKernel;
  const k = typeof __DS_MOTION_KERNEL__ !== 'undefined' ? __DS_MOTION_KERNEL__ : {};
  cachedMotionKernel = Object.freeze({
    animate: k.animate ?? null,
    spring: k.spring ?? null,
    stagger: k.stagger ?? null,
    NumberFlow: k.NumberFlow ?? null,
    continuous: k.continuous ?? null,
    canAnimate: Boolean(k.canAnimate),
  });
  return cachedMotionKernel;
}

const reduce = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function parseCssNumber(raw, fallback) {
  if (!raw) return fallback;
  const v = String(raw).trim();
  if (/^calc\(/i.test(v)) {
    // Only products are read, so calcs inside each other come to the same.
    const parts = v.replace(/calc|[()]/gi, '').split('*').map((p) => p.trim()).filter(Boolean);
    if (parts.length && parts.every((p) => /^-?[\d.]+(?:ms|s)?$/i.test(p))) {
      let prod = 1;
      for (const p of parts) {
        const n = parseFloat(p);
        prod *= p.endsWith('s') && !p.endsWith('ms') ? n * 1000 : n;
      }
      return Number.isFinite(prod) ? prod : fallback;
    }
  }
  const n = parseFloat(v);
  return Number.isFinite(n) ? (v.endsWith('s') && !v.endsWith('ms') ? n * 1000 : n) : fallback;
}
const msVar = (el, name, fallback) => {
  if (typeof getComputedStyle !== 'function') return fallback;
  return parseCssNumber(getComputedStyle(el).getPropertyValue(name), fallback);
};
/** Waits until every animation and transition on the element itself has ended (the longest one, not the first), or `ms` at most. */
const settle = (el, ms) => new Promise((done) => {
  setTimeout(done, ms + 50);
  if (el.getAnimations) Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(done);
});

// ---------- number roll ----------

const NUMBER_SHIFT = '0.62em';
const springCache = new Map();
/** --ds-ease-out for the Web Animations API, which takes no var(). */
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
/** The token spring as a WAAPI easing (the linear() curve from tokens.css), or a close cubic where linear() is missing. */
function springEase(name = 'standard') {
  if (springCache.has(name)) return springCache.get(name);
  let ease = EASE_OUT;
  try {
    const raw = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement).getPropertyValue(`--motion-spring-${name}-easing`).trim() : '';
    if (raw && (typeof CSS === 'undefined' || CSS.supports?.('animation-timing-function', raw))) ease = raw;
  } catch { /* keep the cubic */ }
  springCache.set(name, ease);
  return ease;
}
const springStops = new Map();
/** The same spring for a script that steps its own frames: progress 0–1 in, how far along the way out. */
function springAt(p, name = 'standard') {
  if (!springStops.has(name)) {
    const stops = springEase(name).match(/^linear\((.+)\)$/)?.[1].split(',').map((stop) => stop.trim().split(/\s+/).map(parseFloat));
    springStops.set(name, stops?.map(([v, pct], i) => [v, (pct ?? (i / (stops.length - 1)) * 100) / 100]));
  }
  const stops = springStops.get(name);
  if (!stops) return 1 - (1 - p) ** 3.4;
  const i = Math.max(1, stops.findIndex(([, at]) => at >= p));
  const [[a, from], [b, to]] = [stops[i - 1], stops[i]];
  return a + (b - a) * ((p - from) / (to - from));
}
function numericValue(text) {
  if (text == null) return NaN;
  const digits = String(text).replace(/[^\d.-]/g, '');
  return digits ? parseFloat(digits) : NaN;
}
function makeNumberNode(ch) {
  const outer = document.createElement('span');
  outer.setAttribute('aria-hidden', 'true');
  if (/\d/.test(ch)) {
    outer.className = 'ds-number__digit';
    const glyph = document.createElement('span');
    glyph.style.setProperty('--d', ch);
    glyph.textContent = ch;
    outer.append(glyph);
  } else {
    outer.className = 'ds-number__char';
    outer.textContent = ch;
  }
  return outer;
}
function markNumberEnter(node) {
  node.classList.add('ds-number__enter');
  const clear = () => node.classList.remove('ds-number__enter');
  node.addEventListener?.('animationend', clear, { once: true });
  setTimeout(clear, 700);
}
/** Rolls one digit column on from `old`, the glyph it showed: that one leaves as a ghost, the new one slides in from the other side. */
function rollDigit(col, old, dir, delay, { outMs, inMs, ease }) {
  const glyph = col.firstElementChild;
  const ghost = document.createElement('span');
  ghost.className = 'ds-number__ghost';
  ghost.textContent = old;
  col.append(ghost);
  const up = dir >= 0;
  try {
    const out = ghost.animate(
      [
        { transform: 'translateY(0)', opacity: 1, filter: 'blur(0px)' },
        { transform: `translateY(${up ? '-' : ''}${NUMBER_SHIFT})`, opacity: 0, filter: 'blur(3px)' },
      ],
      { duration: outMs, delay, easing: 'cubic-bezier(0.4, 0, 0.7, 1)', fill: 'both' },
    );
    const enter = glyph.animate(
      [
        { transform: `translateY(${up ? '' : '-'}${NUMBER_SHIFT})`, opacity: 0, filter: 'blur(3px)' },
        { transform: 'translateY(0)', opacity: 1, filter: 'blur(0px)' },
      ],
      { duration: inMs, delay, easing: ease, fill: 'backwards' },
    );
    const drop = () => ghost.remove();
    out.finished.then(drop, drop);
    col._dsRoll = [out, enter];
  } catch {
    ghost.remove();
  }
}

/** el -> what it showed before this tick's first ds.number call; flushNumbers starts the motion for all of them together. */
const numberQueue = new Map();
/** More characters coming, going or rolling than this at once is a whole screen changing: each number then fades as one instead of rolling. */
const NUMBER_ROLLS_MAX = 60;
/** Ends what is still moving in a number, so it shows its value plainly. */
function landNumber(parts) {
  for (const k of parts) {
    if (k._dsLeaving) { k.remove(); continue; }
    for (const a of [...(k._dsRoll || []), k._dsNumShift]) a?.cancel();
    k._dsRoll = k._dsNumShift = null;
    k.classList.remove('ds-number__enter');
    k.querySelectorAll(':scope > .ds-number__ghost').forEach((g) => g.remove());
  }
}
const numberParts = (el) => [...el.children].filter((k) => !k.classList.contains('ds-sr'));

/**
 * Starts the motion of every number changed in this tick: all reads first, then all writes, so forty numbers cost one layout.
 * A change that comes sooner than one roll takes, or off screen, lands on the new value at once; so does the roll under way.
 */
function flushNumbers() {
  const queue = [...numberQueue];
  numberQueue.clear();
  const now = performance.now();
  const plans = queue.map(([el, before]) => {
    const inMs = Math.max(160, Math.round(msVar(el, '--ds-standard', 510) * 0.9));
    const box = el.getBoundingClientRect();
    const unseen = !box.width || box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth;
    const swap = unseen || now - (el._dsNumberAt ?? -Infinity) < inMs;
    el._dsNumberAt = now;
    const changed = [...before.glyphs].filter(([k, old]) => k.isConnected && !k.classList.contains('ds-number__leaving') && k.firstElementChild?.textContent !== old);
    const parts = numberParts(el);
    const comeOrGo = parts.filter((k) => k.classList.contains('ds-number__leaving') === before.parts.includes(k)).length;
    return { el, before, swap, changed: new Map(changed), inMs, shifts: [], parts, moving: changed.length + comeOrGo };
  });
  const crowded = plans.reduce((n, plan) => n + (plan.swap ? 0 : plan.moving), 0) > NUMBER_ROLLS_MAX;
  for (const plan of plans) {
    const { el, before, parts } = plan;
    if (crowded && !plan.swap) {
      plan.swap = true;
      plan.fadeMs = msVar(el, '--ds-fade', 200);
    }
    const { swap } = plan;
    if (!swap) {
      plan.outMs = Math.max(120, Math.round(msVar(el, '--ds-quick', 360) * 0.8));
      plan.leaveMs = Math.round(msVar(el, '--ds-quick-exit', 260));
    }
    if (!swap && (parts.length !== before.parts.length || parts.some((k, i) => k !== before.parts[i]))) {
      // Digits are all as wide as each other, so where a part stood before is the sum of the widths that were in front of it.
      const width = new Map([...new Set([...before.parts, ...parts])].map((k) => [k, k.getBoundingClientRect().width]));
      const centers = (list) => {
        let x = 0;
        return new Map(list.map((k) => { const w = width.get(k); x += w; return [k, x - w / 2]; }));
      };
      const was = centers(before.parts);
      plan.shiftMs = msVar(el, '--ds-standard', 510);
      for (const [k, x] of centers(parts)) {
        const from = (was.get(k) ?? x) - x;
        if (Math.abs(from) >= 0.5 && !k.classList.contains('ds-number__leaving')) plan.shifts.push([k, from]);
      }
    }
  }
  const ease = springEase('standard');
  for (const { el, before, parts, swap, changed, shifts, shiftMs, inMs, outMs, leaveMs, fadeMs } of plans) {
    landNumber(parts);
    if (fadeMs) el.animate([{ opacity: 0.4, offset: 0 }], { duration: fadeMs, easing: 'ease-in-out' });
    let { dir } = before;
    if (!dir) {
      const a = numericValue(before.text);
      const b = numericValue(el._dsNumberText);
      dir = Number.isFinite(a) && Number.isFinite(b) && b < a ? -1 : 1;
    }
    let order = 0;
    for (const k of parts) {
      if (k.classList.contains('ds-number__leaving')) {
        // One that came and went within this tick was never seen.
        if (swap || !before.parts.includes(k)) { k.remove(); continue; }
        k._dsLeaving = true;
        const done = () => k.remove();
        k.addEventListener?.('animationend', done, { once: true });
        setTimeout(done, leaveMs + 60);
      } else if (swap) {
        continue;
      } else if (!before.parts.includes(k)) {
        markNumberEnter(k);
      } else if (changed.has(k)) {
        rollDigit(k, changed.get(k), dir, order * before.stagger, { outMs, inMs, ease });
        order += 1;
      }
    }
    for (const [k, from] of shifts) {
      try {
        k._dsNumShift = k.animate([{ transform: `translateX(${from.toFixed(2)}px)` }, { transform: 'none' }], { duration: shiftMs, easing: ease });
      } catch { /* ignore */ }
    }
  }
}

/**
 * Shows `text` in a .ds-number. Only the digits that change move: the old glyph slides out with a 3px micro-blur and the new
 * one slides in (up when the value grows, down when it shrinks; `direction: 'up' | 'down'` forces it), 28ms apart left to
 * right. Called again before a roll could finish, it lands on the new value at once, so a value that keeps changing stays readable.
 * Shape-aware: when the digit count or separators change (9 -> 10, $99 -> $100, 8:56 AM -> 10:05 AM) digit columns
 * stay anchored right to left and keep their DOM identity, added columns ease in and removed ones ease out in width.
 * Screen readers read only a visually hidden copy of the final value. Text and data-value are new when the call returns;
 * the motion starts right after the current script, before the next frame.
 */
export function number(el, text, { direction = 'auto', stagger = 28 } = {}) {
  text = String(text);
  const chars = [...text];
  let label = el.querySelector(':scope > .ds-sr');
  const kids = numberParts(el).filter((k) => !k.classList.contains('ds-number__leaving'));
  const prev = el._dsNumberText ?? (kids.length ? el.dataset.value : undefined);
  if (kids.length && el._dsNumberText === text) return;
  if (!label) { label = document.createElement('span'); label.className = 'ds-sr'; }
  label.textContent = text;
  el.dataset.value = text;
  el._dsNumberText = text;
  if (!kids.length) {
    el.replaceChildren(label, ...chars.map(makeNumberNode));
    return;
  }
  const motion = !reduce() && typeof el.animate === 'function';
  const oldDigits = kids.filter((k) => k.classList.contains('ds-number__digit'));
  if (motion) {
    if (!numberQueue.size) queueMicrotask(flushNumbers);
    const before = numberQueue.get(el) ?? { text: prev, parts: numberParts(el), glyphs: new Map(oldDigits.map((k) => [k, k.firstElementChild?.textContent])) };
    numberQueue.set(el, Object.assign(before, { stagger, dir: direction === 'up' ? 1 : direction === 'down' ? -1 : 0 }));
  }
  // Reconcile digit columns right-to-left so retained columns keep their DOM identity and roll in place.
  const newDigitTotal = chars.filter((ch) => /\d/.test(ch)).length;
  const oldCharPool = new Map();
  for (const k of kids) {
    if (!k.classList.contains('ds-number__char')) continue;
    const key = k.textContent;
    if (!oldCharPool.has(key)) oldCharPool.set(key, []);
    oldCharPool.get(key).push(k);
  }
  let seenDigits = 0;
  const desired = chars.map((ch) => {
    if (!/\d/.test(ch)) return oldCharPool.get(ch)?.shift() ?? makeNumberNode(ch);
    const col = oldDigits[oldDigits.length - newDigitTotal + seenDigits];
    seenDigits += 1;
    if (!col) return makeNumberNode(ch);
    const glyph = col.firstElementChild;
    if (glyph && glyph.textContent !== ch) {
      glyph.style.setProperty('--d', ch);
      glyph.textContent = ch;
    }
    return col;
  });
  const kept = new Set(desired);
  for (const k of kids) {
    if (kept.has(k)) continue;
    if (!motion) { k.remove(); continue; }
    k.className = 'ds-number__leaving';
    k.setAttribute('aria-hidden', 'true');
  }
  if (el.firstChild !== label) el.insertBefore(label, el.firstChild);
  let cursor = label.nextSibling;
  for (const node of desired) {
    while (cursor && cursor.classList?.contains('ds-number__leaving')) cursor = cursor.nextSibling;
    if (node === cursor) cursor = cursor.nextSibling;
    else el.insertBefore(node, cursor);
  }
}

// ---------- shake ----------

/** One short shake of a refused value (nothing with reduced motion: say what was wrong in words as well). */
export function shake(el) {
  if (reduce()) return;
  el.classList.remove('ds-shake');
  void el.offsetWidth;
  el.classList.add('ds-shake');
  el.addEventListener('animationend', () => el.classList.remove('ds-shake'), { once: true });
}

// ---------- stage recession & pointer gesture helpers ----------

const stageRefs = new WeakMap();

function resolveStage(stageOpt) {
  if (stageOpt === false || stageOpt === 'false' || typeof document === 'undefined') return null;
  let el = null;
  if (typeof stageOpt === 'string') {
    const sel = stageOpt.trim();
    if (!sel) el = document.querySelector('[data-ds-drawer-stage]');
    else { try { el = document.querySelector(sel); } catch { return null; } }
  } else if (stageOpt && typeof stageOpt === 'object' && stageOpt.nodeType === 1) {
    el = stageOpt;
  } else {
    el = document.querySelector('[data-ds-drawer-stage]');
  }
  if (!el || el === document.body || el === document.documentElement || el.classList?.contains('ds-page')) return null;
  return el;
}

function stageAcquire(stage) {
  if (!stage) return;
  const next = (stageRefs.get(stage) || 0) + 1;
  stageRefs.set(stage, next);
  if (reduce()) return;
  stage.removeAttribute('data-ds-stage-dragging');
  stage.dataset.dsStageReceded = 'true';
  stage.style.transform = 'scale(0.985)';
  stage.style.borderRadius = '14px';
}

function stageScrub(stage, progress) {
  if (!stage || reduce()) return;
  const p = Math.max(0, Math.min(1, progress));
  const sc = 0.985 + 0.015 * p;
  const rad = 14 * (1 - p);
  stage.dataset.dsStageDragging = 'true';
  stage.style.transform = `scale(${sc.toFixed(4)})`;
  stage.style.borderRadius = `${rad.toFixed(2)}px`;
}

function stageEndDrag(stage, restoredOpen) {
  if (!stage) return;
  stage.removeAttribute('data-ds-stage-dragging');
  if (restoredOpen && !reduce()) {
    stage.dataset.dsStageReceded = 'true';
    stage.style.transform = 'scale(0.985)';
    stage.style.borderRadius = '14px';
  }
}

function stageRelease(stage) {
  if (!stage) return;
  const cur = stageRefs.get(stage) || 0;
  if (cur <= 1) {
    stageRefs.delete(stage);
    stage.removeAttribute('data-ds-stage-receded');
    stage.removeAttribute('data-ds-stage-dragging');
    stage.style.transform = '';
    stage.style.borderRadius = '';
  } else {
    stageRefs.set(stage, cur - 1);
    stageEndDrag(stage, true);
  }
}

function pushPointerSample(samples, pos, t) {
  samples.push({ pos, t });
  const cutoff = t - 80;
  while (samples.length > 2 && samples[0].t < cutoff) samples.shift();
}

function recentPointerVelocity(samples, fallbackPos, now) {
  if (!samples.length) return 0;
  const last = samples[samples.length - 1];
  const cutoff = now - 80;
  let first = samples[0];
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    first = samples[i];
    if (first.t <= cutoff) break;
  }
  // Held still first and only then flicked: the rest before the first step is not part of the flick.
  const next = samples[samples.indexOf(first) + 1];
  const since = next && next.t - first.t > 100 ? next.t - 16 : first.t;
  const dt = Math.max(1, (now > last.t ? now : last.t) - since);
  const endPos = now > last.t ? fallbackPos : last.pos;
  return (endPos - first.pos) / dt;
}

function isScrollableAxis(el, axis) {
  if (typeof getComputedStyle !== 'function') return true;
  const ov = getComputedStyle(el)[axis === 'x' ? 'overflowX' : 'overflowY'];
  return ov === 'auto' || ov === 'scroll' || ov === 'overlay';
}

function hasScrollTopAbove(target, boundary) {
  let cur = target;
  while (cur && cur.nodeType === 1) {
    if (isScrollableAxis(cur, 'y') && cur.scrollHeight > cur.clientHeight + 1 && cur.scrollTop > 0) return true;
    if (cur === boundary) break;
    cur = cur.parentElement;
  }
  return false;
}

function hasVerticalOverflow(target, boundary) {
  let cur = target;
  while (cur && cur.nodeType === 1) {
    if (isScrollableAxis(cur, 'y') && cur.scrollHeight > cur.clientHeight + 1) return true;
    if (cur === boundary) break;
    cur = cur.parentElement;
  }
  return false;
}

function canScrollHorizontally(target, boundary, dragDeltaX) {
  let cur = target;
  while (cur && cur.nodeType === 1) {
    if (isScrollableAxis(cur, 'x') && cur.scrollWidth > cur.clientWidth + 1) {
      if (dragDeltaX > 0 && cur.scrollLeft > 0) return true;
      if (dragDeltaX < 0 && cur.scrollLeft + cur.clientWidth < cur.scrollWidth - 1) return true;
    }
    if (cur === boundary) break;
    cur = cur.parentElement;
  }
  return false;
}

// ---------- interruptible moves & the one drag behind sheets, drawers and toasts ----------

/** Where an element is and how fast it is going this very frame, whatever moves it: keyframes, a transition or a script. Speeds are per second. */
function liveMotion(el) {
  const read = () => {
    const cs = getComputedStyle(el);
    const m = cs.transform && cs.transform !== 'none' ? new DOMMatrixReadOnly(cs.transform) : null;
    return { x: m?.m41 ?? 0, y: m?.m42 ?? 0, scale: m?.a ?? 1, opacity: parseFloat(cs.opacity), blur: parseFloat(/blur\(([\d.]+)px/.exec(cs.filter)?.[1] ?? 0) };
  };
  const now = read();
  const speed = { x: 0, y: 0, scale: 0, opacity: 0 };
  const runs = (el.getAnimations?.() ?? []).filter((a) => a.playState === 'running' && Number(a.currentTime) > 0);
  if (!runs.length) return { ...now, speed, moving: false };
  // One step back in time and forward again, inside this frame: nothing of it is painted.
  const at = runs.map((a) => Number(a.currentTime));
  const step = Math.min(8, Math.max(...at));
  try {
    runs.forEach((a, i) => { a.currentTime = Math.max(0, at[i] - step); });
    const before = read();
    for (const k of Object.keys(speed)) speed[k] = ((now[k] - before[k]) / step) * 1000;
  } finally {
    runs.forEach((a, i) => { a.currentTime = at[i]; });
  }
  return { ...now, speed, moving: true };
}

const moves = new WeakMap();
/** Lets go of an element moved by `springTo`: from here on its own styles say where it is. */
function stopMove(el) {
  const run = moves.get(el);
  moves.delete(el);
  try { run?.cancel(); } catch { /* ignore */ }
}

/**
 * Moves an element from `from` to `to` on a spring without bounce that starts at `velocity` (units per second), and holds it there
 * until `stopMove`. `frame(value)` gives the styles for a value. Resolves true once it has arrived, false when something took over.
 */
function springTo(el, from, to, { velocity = 0, duration, rest = 0.05, frame }) {
  stopMove(el);
  const kernel = motionKernel();
  if (typeof el.animate !== 'function' || typeof kernel.spring !== 'function') return Promise.resolve(true);
  const phys = resolveSpringPhysics({ duration, bounce: 0 });
  const entry = {
    gen: kernel.spring({ keyframes: [from, to], stiffness: phys.stiffness, damping: phys.damping, mass: phys.mass, velocity, restDelta: rest, restSpeed: rest * 10 }),
    target: to,
    timeScale: phys.timeScale,
  };
  const ms = measureSpringSettleMs(entry.gen, phys.timeScale);
  const steps = Math.max(24, Math.min(60, Math.ceil(ms / 12)));
  const frames = Array.from({ length: steps + 1 }, (_, i) => frame(i === steps ? to : sampleSpringChannel(entry, (i / steps) * ms).value));
  const run = el.animate(frames, { duration: ms, easing: 'linear', fill: 'both' });
  // Started by hand, not a frame later: a pending animation stands still, and lets a CSS one that starts with it through.
  try { run.startTime = document.timeline.currentTime; } catch { /* it starts by itself */ }
  moves.set(el, run);
  return run.finished.then(() => moves.get(el) === run, () => false);
}

/** How far something pulled past its end gives: 1:1 the way it can go, less and less the other way. */
const soften = (d, give) => (d >= 0 ? d : -give * Math.log1p(-d / give));
/** And back: how far it was pulled to sit there. */
const harden = (at, give) => (at >= 0 ? at : -give * Math.expm1(-at / give));
/** How long the standard spring is felt on this element, in or out: what `--ds-standard` says there, without the page's own scale. */
const feltMs = (el, name) => (msVar(el, name, 511) / msVar(el, '--motion-spring-standard-ms', 511)) * msVar(el, '--motion-spring-standard-duration', 380) / Math.max(0.2, msVar(document.documentElement, '--motion-scale', 1));

/** The length of the spring that carries on at the speed it was let go with, so it neither lurches nor crawls. */
function throwMs(el, distance, velocity) {
  const usual = msVar(el, '--motion-spring-standard-duration', 380);
  const shortest = usual * msVar(el, '--motion-exit-scale', 0.67);
  // A fifth longer than standard at most: any shorter and an ordinary flick visibly speeds up as it leaves the finger.
  const ms = velocity > 0 ? Math.min(usual * 1.2, (Math.PI * 500 * distance) / velocity) : usual;
  return Math.max(shortest, ms) / Math.max(0.2, msVar(document.documentElement, '--motion-scale', 1));
}

/**
 * Dragging something away: it follows the finger from the pixel where the drag begins (the `slop` that told a drag from a tap is
 * taken off), and let go it keeps the finger's speed, away or back. Touched on its way it stands still under the finger until that
 * turns out to be a drag, a tap or a scroll. A second finger is a pinch: it lets go. Distances count towards the way out.
 * `start(e)` says whether this pointer may drag; `lock(dx, dy, e)` answers 1 or -1 (the way the drag begins), 0 (too early to tell)
 * or null (not a drag of ours). `shift(value)` is the transform for a distance; `live(motion)` reads the distance out of
 * `liveMotion`. `away(from, velocity)` lets it go for good.
 */
function dragAway(el, { axis = 'y', dir = () => 1, slop = 0, far, near = 16, give = 12, start, lock, shift, live, size, onGrab, onDrag, away, onBack }) {
  let id = null, x0 = 0, y0 = 0, base = 0, cut = 0, skip = 0, at = 0, went = 0, still = false, held = false;
  const samples = [];
  const along = (e) => (axis === 'x' ? e.clientX - x0 : e.clientY - y0) * dir();
  const put = (v) => { at = v; el.style.transform = shift(soften(v, give)); onDrag?.(soften(v, give), size()); };
  const stand = (from) => {
    still = true;
    base = from;
    onGrab?.(from);
    el.setAttribute('data-dragging', '');
    stopMove(el);
    put(from);
  };
  const take = () => {
    held = true;
    try { el.setPointerCapture(id); } catch { /* ignore */ }
  };
  /** Forgets the finger: the thing is going for another reason. */
  const drop = () => {
    id = null;
    still = held = false;
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
  };
  const home = (v = 0) => {
    drop();
    el.style.transform = '';
    onBack?.();
    // With reduced motion it is simply there: laid out before its transitions are back on.
    if (reduce()) void el.offsetWidth;
    el.removeAttribute('data-dragging');
    if (reduce()) return;
    springTo(el, at, 0, { velocity: v, frame: (y) => ({ transform: shift(soften(y, give)) }) }).then((there) => { if (there) stopMove(el); });
  };
  const leave = () => { if (still) home(); else drop(); };
  const down = (e) => {
    if (id !== null && e.pointerId !== id) { leave(); return; }
    if (still || e.button !== 0 || !start(e)) return;
    id = e.pointerId;
    x0 = e.clientX;
    y0 = e.clientY;
    cut = skip = went = 0;
    samples.length = 0;
    pushPointerSample(samples, 0, e.timeStamp);
    // Not captured before it is a drag, so it may end anywhere.
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    const now = liveMotion(el);
    const from = now.moving && !reduce() ? harden(live(now), give) : 0;
    if (Math.abs(from) > 0.5) stand(from);
    if (!slop) { if (!still) stand(0); take(); }
  };
  const move = (e) => {
    if (id === null || e.pointerId !== id) return;
    // A mouse that moves with nothing pressed was let go where we could not see it.
    if (e.pointerType === 'mouse' && !e.buttons) { leave(); return; }
    const d = along(e);
    const before = samples.at(-1)?.pos ?? 0;
    pushPointerSample(samples, d, e.timeStamp);
    went = Math.max(went, Math.abs(d));
    if (!held) {
      const way = lock(e.clientX - x0, e.clientY - y0, e);
      if (way === null) leave();
      if (!way) return;
      // How far it went before it was a drag (a long way sideways first, then down) does not count.
      skip = way * Math.max(0, way * before - slop);
      cut = skip + way * Math.min(slop, Math.abs(d));
      if (!still) stand(0);
      take();
    }
    put(base + d - cut);
  };
  function up(e) {
    if (id === null || e.pointerId !== id) return;
    if (!held) { leave(); return; }
    const d = along(e);
    const v = recentPointerVelocity(samples, d, e.timeStamp);
    // Where the finger went decides, not where the thing happened to be when it was caught.
    if (e.type === 'pointerup' && ((d - skip > far && v > -0.4) || (d - skip >= near && v > 0.4))) { drop(); away(at, v * 1000); } else home(v * 1000);
    if (went < 4) return;
    // The click that ends a drag is not a tap on what happens to lie there. The next press is a new one, however busy the page is.
    const quiet = (c) => c.stopPropagation();
    const over = () => { window.removeEventListener('click', quiet, true); window.removeEventListener('pointerdown', over, true); };
    window.addEventListener('click', quiet, true);
    window.addEventListener('pointerdown', over, true);
    setTimeout(over);
  }
  // Once the finger means the drag, the page under it must not start scrolling and take the pointer away. Two fingers zoom.
  const touch = (e) => { if (held && e.touches.length < 2 && e.cancelable) e.preventDefault(); };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('touchmove', touch, { passive: false });
  const destroy = () => {
    drop();
    stopMove(el);
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('touchmove', touch, { passive: false });
  };
  return { drop, destroy };
}

// ---------- the way out where a closed dialog is gone at once ----------

/** Safari and Firefox know no `overlay`: what closes leaves the top layer, and with it the page, before its way out can be seen. */
const GONE_AT_ONCE = typeof CSS !== 'undefined' && !CSS.supports?.('overlay', 'auto');

/** The dialogs the stylesheet gives a way out. */
const OUR_DIALOGS = 'dialog:is(.ds-sheet, .ds-drawer, .ds-confirm, .ds-cmd, .ds-spotlight)';

/** The longest of the times a style gives its transitions, in ms. */
const longest = (cs) => Math.max(0, ...cs.transitionDuration.split(',').map(parseFloat)) * 1000;

/** What nothing can be pressed through while it is up: the panes, and scrims on their way out. None is in the way of a scroll. */
const shields = new Set();
/** Their fingers and mouse buttons that went down under one and are not up yet, and whether the last press of all was one of them. */
const lost = new Set();
let astray = false;
/** Whether the click of the last press was let through. */
let clicked = false;

/** Whether a press here would go through something on its way out: a shield is hit for as long as it takes to ask. */
function isUnder({ target, clientX, clientY }) {
  // A toast raised above a departing dialog is not held with the dialog underneath it.
  if (target.closest?.('dialog:modal')?.hasAttribute('data-ds-held') && !target.closest('.ds-toast[data-open], .ds-toast-stack[data-open]')) return true;
  for (const el of shields) el.style.pointerEvents = 'auto';
  const top = document.elementFromPoint(clientX, clientY);
  for (const el of shields) el.style.pointerEvents = '';
  return [...shields].some((el) => el.contains(top));
}

/**
 * A press under one goes nowhere, from going down to its click, be the shield gone by then. The browser sees it land where it does, so
 * that a wheel or a finger scrolls what is there; the page hears nothing of it. A press that was there first keeps all but its click.
 */
function sift(e) {
  if (!e.isTrusted) return;
  const { type } = e;
  if (type === 'pointerdown') clicked = false;
  if (!(shields.size || lost.size || astray)) { clicked ||= type === 'click'; return; }
  let mine;
  if (type === 'pointerdown') {
    // Over a page in a frame, or on what has been taken away, they go up unheard: with the first finger down all others are up.
    if (e.isPrimary) lost.clear();
    astray = isUnder(e);
    mine = astray;
    if (mine) {
      lost.add(e.pointerId);
      // A popover that a press elsewhere closes is open by now: let go over it, this one is not.
      const over = [...document.querySelectorAll('[popover]:popover-open')].filter((p) => p.popover !== 'manual' && !p.closest('dialog:not([open])')).at(-1);
      try { over?.setPointerCapture(e.pointerId); } catch { /* up again already */ }
    }
  } else if (type.startsWith('pointer')) {
    if (type === 'pointermove' && !e.buttons) lost.delete(e.pointerId);
    mine = lost.has(e.pointerId);
    if (type !== 'pointermove') lost.delete(e.pointerId);
  } else if (type.startsWith('touch')) {
    const ids = [...e.changedTouches].map((t) => `touch ${t.identifier}`);
    if (type === 'touchstart') ids.forEach((id) => (astray ? lost.add(id) : lost.delete(id)));
    mine = ids.every((id) => lost.has(id));
    if (type === 'touchend' || type === 'touchcancel') ids.forEach((id) => lost.delete(id));
  } else {
    // Enter and Space click too.
    if (!e.detail && !e.pointerType) return;
    // A click on a label is followed by one on its box, when the first may have sent away what both are in.
    mine = astray || (type !== 'mouseup' && !clicked && isUnder(e));
    if (type === 'click') clicked ||= !mine;
    if (type === 'mousedown') astray = mine;
    // Nor does it take the focus, mark words, or open a link or a list.
    if (mine) e.preventDefault();
  }
  if (mine) e.stopImmediatePropagation();
}

/** What takes a press without the page hearing of it. */
const DEAF = 'iframe, embed, object, input[type="range"]';

/**
 * Puts `el` up as a shield, until the function it returns is called. Over what is deaf there is a patch in it that does take a press,
 * looked at in every frame: the page scrolls and changes meanwhile. None over what is in `home`, if that is what leaves.
 */
function shield(el, home) {
  const spared = (x) => x.closest('dialog:not([open])') || home?.contains(x);
  const trees = (root) => [root, ...[...root.querySelectorAll('*')].flatMap((x) => (x.shadowRoot && !spared(x) ? trees(x.shadowRoot) : []))];
  const roots = trees(document);
  const patches = [];
  let next;
  const patch = () => {
    const pane = el.getBoundingClientRect();
    let n = 0;
    for (const x of roots.flatMap((root) => [...root.querySelectorAll(DEAF)])) {
      const r = x.getBoundingClientRect();
      const [left, top] = [Math.max(r.left, pane.left), Math.max(r.top, pane.top)];
      const [width, height] = [Math.min(r.right, pane.right) - left, Math.min(r.bottom, pane.bottom) - top];
      if (width <= 0 || height <= 0 || spared(x) || x.checkVisibility?.({ visibilityProperty: true }) === false) continue;
      patches[n] ??= el.appendChild(Object.assign(document.createElement('i'), { className: 'ds-leaving__patch' }));
      Object.assign(patches[n].style, { left: `${left - pane.left}px`, top: `${top - pane.top}px`, width: `${width}px`, height: `${height}px` });
      n += 1;
    }
    for (const p of patches.splice(n)) p.remove();
    next = requestAnimationFrame(patch);
  };
  shields.add(el);
  patch();
  return () => {
    // Asked again, it may be up anew by now, for another way out.
    if (!next) return;
    cancelAnimationFrame(next);
    next = 0;
    shields.delete(el);
    for (const p of patches.splice(0)) p.remove();
  };
}

/**
 * What lies under something on its way out cannot be pressed through it, by the second tap of two for one: a clear pane is over it, or
 * over `rect` of it. It takes no focus, and is in nobody's way but a press's: what is under it scrolls. `leaving`: it is `home` that
 * leaves. Take it away with `remove()`, put it above what came since with `raise()`.
 */
function cover(home, rect, leaving = false) {
  if (!home?.isConnected || !('popover' in home) || (rect && !rect.width)) return null;
  const pane = document.createElement('div');
  pane.className = 'ds-leaving';
  pane.setAttribute('aria-hidden', 'true');
  pane.popover = 'manual';
  if (rect) Object.assign(pane.style, { inset: `${rect.top}px auto auto ${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  home.insertBefore(pane, home.localName === 'dialog' ? home.lastElementChild : null);
  pane.showPopover();
  const drop = shield(pane, leaving ? home : null);
  if (leaving) home.setAttribute('data-ds-leaving', '');
  return Object.assign(pane, {
    remove() {
      drop();
      Element.prototype.remove.call(pane);
      if (leaving && !home.querySelector(':scope > .ds-leaving')) home.removeAttribute('data-ds-leaving');
    },
    raise() { pane.hidePopover(); pane.showPopover(); },
  });
}

/** The order in which dialogs were opened: a later one stands over an earlier one. One opened in this very task is not in it yet. */
const openedAt = new WeakMap();
let opens = 0;

/** What holds a dialog that is open: those over it that are on their way out. */
const heldBy = new WeakMap();

/** The dialogs still open under `el` as it leaves cannot be pressed either, until the function it returns is called. */
function holdDialogs(el) {
  const when = (d) => openedAt.get(d) ?? Infinity;
  const under = [...document.querySelectorAll('dialog:modal')].filter((d) => when(d) < when(el));
  const me = {};
  for (const d of under) {
    heldBy.set(d, (heldBy.get(d) ?? new Set()).add(me));
    d.setAttribute('data-ds-held', '');
  }
  return () => {
    for (const d of under) {
      heldBy.get(d)?.delete(me);
      if (!heldBy.get(d)?.size) d.removeAttribute('data-ds-held');
    }
  };
}

/** A dialog that opens stands over all others, and nothing on its way out holds it. */
function noteOpen(el) {
  openedAt.set(el, opens += 1);
  heldBy.delete(el);
  el.removeAttribute('data-ds-held');
}

// A popover over a modal is still inert unless it belongs to that modal. Focus also
// identifies a dialog opened in this task, before its open mutation is delivered.
function modalHost() {
  return document.activeElement?.closest('dialog:modal') ??
    [...document.querySelectorAll('dialog:modal')].sort((a, b) => (openedAt.get(a) ?? Infinity) - (openedAt.get(b) ?? Infinity)).at(-1) ??
    document.body;
}

function placeToast(el, host = modalHost()) {
  // A page can unmount a dialog without closing it, or redraw all it holds. Watch only the links up
  // to the document while this toast is in a modal, not the whole page subtree.
  el._dsHostWatch?.disconnect();
  if (host !== document.body) {
    el._dsHostWatch ??= new MutationObserver(() => { if (!el.isConnected) placeToast(el); });
    for (let parent = host; parent; parent = parent.parentNode) el._dsHostWatch.observe(parent, { childList: true });
  }
  if (el.parentNode === host) return;
  // Before the last thing in a dialog: what its own style says of the first and the last stays with them.
  host.insertBefore(el, host === document.body ? null : host.lastElementChild);
  if (!el.hasAttribute('data-open') || !el.showPopover) return;
  // Reparenting closes a popover. Keep the same buttons and clocks, without a second entrance.
  const transition = el.style.transition;
  el.style.transition = 'none';
  el.showPopover();
  void el.offsetWidth;
  el.style.transition = transition;
}

/** A press on a toast is the toast's alone: the dialog that holds it does not drag along, nor take it for one outside. */
function keepPresses(el) {
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
    el.addEventListener(type, (e) => {
      // Where it was when pressed: with reduced motion Undo has already sent it home by now.
      if (e.composedPath().some((n) => n.localName === 'dialog') && (type !== 'keydown' || e.key === 'Enter' || e.key === ' ')) e.stopPropagation();
    }, { passive: true });
  }
}

/** Toasts stay above what has just been put over the page. */
function raiseToasts() {
  const host = modalHost();
  document.querySelectorAll('.ds-toast:popover-open, .ds-toast-stack:popover-open').forEach(t => {
    if (t.inert) return;
    if (t.parentNode !== host) placeToast(t, host);
    else { t.hidePopover(); t.showPopover(); }
  });
}

/**
 * Where a closed dialog can still be seen on its way out, it lets every tap through from the moment it closes: until it is gone they
 * go nowhere. Opened again half way, its way out is called off, and this with it.
 */
function holdTaps(el) {
  if (el.open || !el.isConnected || getComputedStyle(el).overlay !== 'auto') return;
  const free = holdDialogs(el);
  // Over an open dialog the page is out of reach already, and the pane with it, until that one goes as well.
  const pane = cover(document.body);
  const end = () => {
    removed.disconnect();
    pane?.remove();
    free();
  };
  const removed = new MutationObserver(() => { if (!el.isConnected) end(); });
  removed.observe(document, { childList: true, subtree: true });
  settle(el, longest(getComputedStyle(el))).then(end);
  if (!document.querySelector('dialog:modal')) raiseToasts();
}

/** What a scrim looks like, less how much of it there is. */
const SHADE = ['backgroundColor', 'backgroundImage', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat', 'backgroundOrigin', 'backgroundClip', 'backdropFilter'];

/** The dialogs that stand over the page, the last on top, open or on their way out: `{ el, raise }`. */
const standing = [];

/**
 * There, a modal dialog that has closed (it is not open, the focus is back, the page is free) is still shown, as a popover nobody can
 * touch, until its styles have taken it out. It stands on a scrim of its own, which fades with it and keeps the second tap of two off
 * the page. Ours, `close()`, a form, a command button and Escape all come through here. A tab without frames ends it by the clock.
 */
function seeOut(el) {
  if (!GONE_AT_ONCE || !('popover' in el) || el._dsSeeOut) return;
  el._dsSeeOut = true;
  const own = HTMLDialogElement.prototype;
  let held = null, scrim = null, free = null, wasInert = false, wasPopover = null, again = false, quiet = false;
  // `toggle` comes later, one for a show and a hide close together: what is still to be said about the popover.
  let saysOpen = false, saysClosed = 0;
  const hush = (act) => { quiet = true; try { act(); } finally { quiet = false; } };
  const up = () => { hush(() => el.showPopover()); saysOpen = true; };
  const me = {
    el,
    raise() {
      if (!scrim || !el.isConnected) return;
      scrim.raise();
      hush(() => el.hidePopover());
      up();
    },
  };
  const stands = (yes) => {
    // One that was taken off the page while open is no longer above anything.
    for (let i = standing.length - 1; i >= 0; i -= 1) if (standing[i] === me || !standing[i].el.isConnected) standing.splice(i, 1);
    if (yes) standing.push(me);
  };
  // Before it closes: what it looks like, and its place kept, or its transitions would start from nothing.
  const hold = () => {
    const top = document.activeElement?.closest?.('dialog:modal');
    // Under another dialog it cannot be seen leaving.
    const under = (top && !top.contains(el) && !el.contains(top)) || standing.slice(standing.indexOf(me) + 1).some((other) => other.el.matches(':modal'));
    if (!el.matches(':modal') || under) return;
    const { display, maxWidth, maxHeight } = getComputedStyle(el);
    const shade = getComputedStyle(el, '::backdrop');
    held ??= { was: Object.fromEntries(['display', 'maxWidth', 'maxHeight'].map((k) => [k, el.style[k]])) };
    held.shade = Object.fromEntries(SHADE.map((k) => [k, shade[k]]));
    held.opacity = shade.opacity;
    Object.assign(el.style, { display, maxWidth, maxHeight });
  };
  const shadeTiming = () => {
    const cs = getComputedStyle(el, '::backdrop');
    return { duration: longest(cs), easing: cs.transitionTimingFunction.match(/^[\w-]+(?:\([^)]*\))?/)?.[0] ?? 'ease' };
  };
  const letGo = () => {
    if (!held) return;
    Object.assign(el.style, held.was);
    held = null;
  };
  const down = () => {
    if (!scrim) return;
    scrim.remove();
    scrim = null;
    free();
    removed.disconnect();
    if (isPopoverOpen(el)) { hush(() => el.hidePopover()); saysOpen = false; saysClosed += 1; }
    if (wasPopover === null) el.removeAttribute('popover'); else el.setAttribute('popover', wasPopover);
    if (locked.takeRecords().length) wasInert = el.inert;
    locked.disconnect();
    el.inert = wasInert;
  };
  // The page may lock or unlock it meanwhile: that counts once it has left. Told off once, not for ever: the page may be watching too.
  const locked = new MutationObserver(() => {
    wasInert = el.inert;
    if (wasInert || !again) return;
    again = false;
    el.inert = true;
    locked.takeRecords();
  });
  const removed = new MutationObserver(() => { if (!el.isConnected) { down(); letGo(); stands(false); } });
  const show = () => {
    if (scrim) return;
    if (!held || !el.isConnected) { letGo(); stands(false); return; }
    free = holdDialogs(el);
    const mine = cover(document.body);
    scrim = mine;
    Object.assign(mine.style, held.shade);
    // Its buttons have done their work, and shown as a popover it would take the focus.
    wasInert = el.inert;
    wasPopover = el.getAttribute('popover');
    again = true;
    el.inert = true;
    el.popover = 'manual';
    locked.observe(el, { attributes: true, attributeFilter: ['inert'] });
    try { up(); } catch { down(); letGo(); stands(false); return; }
    removed.observe(document, { childList: true, subtree: true });
    const shade = shadeTiming();
    mine.animate([{ opacity: held.opacity }, { opacity: 0 }], { ...shade, fill: 'forwards' });
    Promise.all([settle(el, longest(getComputedStyle(el))), settle(mine, shade.duration)]).then(() => {
      if (scrim !== mine) return;
      // Gone for good, not once more through a transition of `display`, which Firefox has.
      const { transition } = el.style;
      el.style.transition = 'none';
      down();
      letGo();
      stands(false);
      void el.offsetWidth;
      el.style.transition = transition;
    });
    // What was above it stays above it: a question it was asked, on its way out too, and toasts. Last, so nothing here can keep the scrim up.
    standing.slice(standing.indexOf(me) + 1).forEach((other) => other.raise());
    raiseToasts();
  };
  el.close = (value) => { if (!el.open) return; hold(); own.close.call(el, value); show(); };
  // Opened again on its way out, it never left: its transitions turn round where they are, and the page gets no lighter in between.
  for (const name of ['show', 'showModal']) {
    el[name] = () => {
      const shade = scrim && getComputedStyle(scrim).opacity;
      down();
      try { own[name].call(el); } finally { letGo(); }
      stands(true);
      if (shade && el.matches(':modal')) el.animate([{ opacity: shade }, { opacity: 1 }], { ...shadeTiming(), pseudoElement: '::backdrop' });
    };
  }
  // What the browser does by itself comes right after its event, unless the page says no.
  const soon = (ready) => { ready(); setTimeout(() => { if (el.open || !scrim) letGo(); }); };
  el.addEventListener('submit', (e) => {
    if ((e.submitter?.getAttribute('formmethod') ?? e.target.getAttribute('method'))?.toLowerCase() === 'dialog') soon(hold);
  }, true);
  el.addEventListener('cancel', (e) => { if (e.target === el) soon(hold); }, true);
  el.addEventListener('command', (e) => {
    if (e.target !== el) return;
    if (e.command === 'show-modal') soon(down); else if (e.command === 'close') soon(hold);
  }, true);
  new MutationObserver(() => {
    if (!el.open) { show(); return; }
    letGo();
    if (!standing.includes(me)) stands(true);
  }).observe(el, { attributes: true, attributeFilter: ['open'] });
  // To the page it has closed, once; that it is shown, and then no more, is nobody's business.
  let told = el.open ? 'open' : 'closed';
  el.addEventListener('beforetoggle', (e) => { if (quiet && e.target === el) e.stopImmediatePropagation(); }, true);
  el.addEventListener('toggle', (e) => {
    if (e.target !== el) return;
    if (e.newState === 'open' && saysOpen && !el.open) saysOpen = false;
    else if (e.newState === 'closed' && saysClosed && (told === 'closed' || e.oldState === 'closed')) saysClosed -= 1;
    else { told = e.newState; return; }
    e.stopImmediatePropagation();
  }, true);
  if (el.open) stands(true);
}

/** What sheets and drawers share: a modal `<dialog>` that comes in from one side and can be turned round or dragged at any moment. */
function sidePanel(el, { axis = 'y', dir = () => 1, shift, stage = () => null, ...drag }) {
  seeOut(el);
  const live = (m) => (axis === 'x' ? m.x : m.y) * dir();
  const size = () => (axis === 'x' ? el.offsetWidth : el.offsetHeight) || 400;
  const frame = (v) => ({ transform: shift(soften(v, 12)) });
  let from = 0, dim = 1, leaving = false;
  const undim = () => el.style.removeProperty('--ds-dim');
  const drags = dragAway(el, {
    axis, dir, shift, live, size, ...drag,
    onGrab: (pos) => { from = pos; dim = pos > 0 ? parseFloat(getComputedStyle(el, '::backdrop').opacity) : 1; if (!Number.isFinite(dim)) dim = 1; },
    // The page behind gets lighter with the drag; caught half way in, it goes on from the light it had.
    onDrag: (pos, whole) => {
      const p = Math.max(0, pos);
      const shade = p < from ? dim + (1 - dim) * (1 - p / from) : dim * Math.max(0, 1 - (p - from) / Math.max(1, whole - from));
      el.style.setProperty('--ds-dim', shade.toFixed(3));
      stageScrub(stage(), p / Math.max(200, whole));
    },
    onBack: () => { undim(); stageEndDrag(stage(), true); },
  });
  const clear = () => {
    drags.drop();
    stopMove(el);
    undim();
    el.removeAttribute('data-dragging');
    el.style.transform = '';
  };
  // Closed by something else (a form, its owner): nothing of a move or a drag stays on it.
  const closed = () => { if (!leaving && !el.open) clear(); };
  el.addEventListener('close', closed);
  // Opened again by the page itself (showModal), while its way out still holds it off screen: it turns round as openSheet does.
  const reopened = new MutationObserver(() => { if (el.open && leaving) panel.enter(moves.has(el) ? liveMotion(el) : null); });
  reopened.observe(el, { attributes: true, attributeFilter: ['open'] });
  const panel = {
    destroy() { drags.destroy(); clear(); reopened.disconnect(); el.removeEventListener('close', closed); },
    /** Call right after showModal() with what `motion()` said before it: still on its way out, it turns round where it is. */
    enter(was) {
      leaving = false;
      stopMove(el);
      el.style.transform = '';
      el.style.removeProperty('--ds-standard-exit');
      undim();
      if (was?.moving && live(was) > 0.5 && !reduce()) {
        springTo(el, live(was), 0, { velocity: live(was.speed), frame }).then((there) => { if (there) stopMove(el); });
      }
    },
    /** What it is doing; null when it is not on the page at all. */
    motion() {
      if (el.getClientRects().length) return liveMotion(el);
      stopMove(el);
      return null;
    },
    /** Closes the dialog; from the middle of a move, or let go of by a finger (`pos`, `velocity`), it carries on from there. */
    leave(pos, velocity) {
      const still = reduce();
      const out = size() * 1.05;
      let duration = feltMs(el, '--ds-standard-exit');
      if (pos !== undefined) duration = throwMs(el, Math.max(1, out - pos), velocity);
      else {
        const was = liveMotion(el);
        if (was.moving) { pos = harden(live(was), 12); velocity = live(was.speed); }
      }
      drags.drop();
      stopMove(el);
      el.removeAttribute('data-dragging');
      // With reduced motion it fades where the finger left it.
      if (!still) el.style.transform = '';
      if (pos !== undefined && !still) {
        el.style.setProperty('--ds-standard-exit', `calc(${Math.round(duration * 1.35)}ms * var(--motion-scale, 1))`);
        springTo(el, pos, out, { velocity, duration, rest: 1, frame }).then((there) => { if (there) { stopMove(el); el.style.removeProperty('--ds-standard-exit'); } });
      }
      leaving = true;
      el.close();
      undim();
      if (still) settle(el, msVar(el, '--ds-fade', 150)).then(() => { if (!el.open) el.style.transform = ''; });
    },
  };
  return panel;
}

// ---------- sheet ----------

/** Opens a dialog.ds-sheet as a modal and remembers what opened it; focus goes to its [autofocus] element or title. */
export function openSheet(sheet, trigger = document.activeElement) {
  if (typeof sheet === 'string') sheet = document.querySelector(sheet);
  if (!sheet || sheet.open) return;
  wireSheet(sheet);
  const was = sheet._dsPanel.motion();
  sheet._dsTrigger = trigger;
  sheet.showModal();
  // Native close() queues its event. A reopen can get here before that event releases the old stage.
  stageRelease(sheet._dsActiveStage);
  sheet._dsActiveStage = null;
  if (!sheet.open || !sheet.isConnected) { sheet._dsTrigger = null; return; }
  sheet._dsPanel.enter(was);
  const stage = resolveStage(sheet.dataset.dsStage);
  sheet._dsActiveStage = stage;
  stageAcquire(stage);
  const first = sheet.querySelector('[autofocus]') || sheet.querySelector('.ds-sheet__title');
  if (first) { if (!first.hasAttribute('tabindex') && !first.matches('button, input, select, textarea, a[href]')) first.tabIndex = -1; first.focus({ preventScroll: true }); }
}

/** Closes a sheet with its motion back down; focus returns to the element that opened it. */
export function closeSheet(sheet) {
  if (typeof sheet === 'string') sheet = document.querySelector(sheet);
  if (!sheet?.open) return;
  wireSheet(sheet);
  endSheet(sheet);
}

function endSheet(sheet, pos, velocity) {
  if (sheet._dsActiveStage) {
    stageRelease(sheet._dsActiveStage);
    sheet._dsActiveStage = null;
  }
  sheet._dsPanel.leave(pos, velocity);
  sheet._dsTrigger?.focus?.({ preventScroll: true });
}

function wireSheet(sheet) {
  if (sheet._dsWired) return;
  sheet._dsWired = true;
  let composing = false;
  sheet.addEventListener('compositionstart', () => { composing = true; });
  sheet.addEventListener('compositionend', () => { composing = false; });
  sheet.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (composing || e.isComposing || e.keyCode === 229)) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  // A tap on the dimmed page (the dialog's own box outside its content) closes it.
  sheet.addEventListener('click', (e) => {
    if (e.target !== sheet) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeSheet(sheet);
  });
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (composing) return;
    closeSheet(sheet);
  });
  sheet.addEventListener('close', () => {
    if (!sheet.open && sheet._dsActiveStage) {
      stageRelease(sheet._dsActiveStage);
      sheet._dsActiveStage = null;
    }
  });
  // Drag down from the top (Vaul-style): over-pull rubber-band on handle/no-overflow, flick >= 0.40 px/ms + >= 16px closes.
  let fromHandle = false, noOverflow = false;
  sheet._dsPanel = sidePanel(sheet, {
    slop: 6,
    far: 90,
    shift: (y) => `translateY(${y.toFixed(2)}px)`,
    stage: () => sheet._dsActiveStage,
    start: (e) => {
      if (!sheet.open || e.target.closest('button, a, input, select, textarea, label, [role="switch"]')) return false;
      if (e.target === sheet) {
        const r = sheet.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return false;
      }
      if (hasScrollTopAbove(e.target, sheet)) return false;
      fromHandle = Boolean(e.target.closest('.ds-sheet__grabber, [data-ds-sheet-handle]'));
      noOverflow = !hasVerticalOverflow(e.target, sheet);
      return true;
    },
    // Upward over-pull only from grabber/handle or when content has no vertical overflow.
    // More sideways than down belongs to what scrolls sideways there.
    lock: (dx, dy, e) => {
      if (Math.abs(dx) > Math.abs(dy)) return Math.abs(dx) >= 6 && canScrollHorizontally(e.target, sheet, dx) ? null : 0;
      return dy >= 6 ? 1 : dy <= -6 && (fromHandle || noOverflow) ? -1 : 0;
    },
    away: (pos, velocity) => endSheet(sheet, pos, velocity),
  });
}

// ---------- menu ----------

/**
 * Grows a floating panel (a menu, a popover) out of its `transform-origin`, or takes it back in, from the size and at the speed
 * it has right now: called again half way, it turns round without a jump. Resolves true when it got there, false when it was
 * turned round first. Taken back in it stays tiny and clear until it is hidden, removed or grown again. Its own CSS keyframes are
 * switched off from the first call on, so a panel that is kept and shown again is grown again too.
 */
export async function growPanel(panel, open) {
  if (!panel) return false;
  const was = liveMotion(panel);
  // Nothing under it can be pressed until it is in.
  const pane = open ? null : cover(panel, panel.getBoundingClientRect(), true);
  // Something else in flight on it (its colour) does not make it half open.
  const between = was.moving && (was.scale !== 1 || was.opacity !== 1 || was.speed.scale !== 0 || was.speed.opacity !== 0);
  const ms = feltMs(panel, open ? '--ds-standard' : '--ds-standard-exit');
  const from = between || !open ? was : { ...was, scale: 0.12, opacity: 0, blur: 0, speed: { scale: 0, opacity: 0 } };
  let there;
  if (!reduce() && ms < 1) {
    stopMove(panel);
    there = Promise.resolve(true);
  } else if (reduce()) {
    stopMove(panel);
    const run = panel.animate?.([{ opacity: from.opacity, transform: 'none', filter: 'none' }, { opacity: open ? 1 : 0, transform: 'none', filter: 'none' }], { duration: msVar(panel, '--ds-fade', 150), easing: 'ease', fill: 'both' });
    if (!run) { pane?.remove(); return true; }
    moves.set(panel, run);
    there = run.finished.then(() => moves.get(panel) === run, () => false);
  } else {
    const to = open ? 1 : 0.12;
    const span = to - from.scale || 1;
    const mix = (a, b, p) => a + (b - a) * p;
    const blur = open ? 0 : msVar(panel, '--motion-exit-blur', 2);
    there = springTo(panel, from.scale, to, {
      velocity: from.speed.scale,
      duration: ms,
      rest: 0.0005,
      frame: (scale) => {
        const p = Math.max(0, Math.min(1, (scale - from.scale) / span));
        return { transform: `scale(${scale.toFixed(4)})`, opacity: mix(from.opacity, open ? 1 : 0, p), filter: `blur(${mix(from.blur, blur, p).toFixed(2)}px)` };
      },
    });
  }
  // Its own opening and closing keyframes stay out of it from here on: switched on half way, they show their first frame.
  panel.style.animation = 'none';
  const arrived = await Promise.race([there, new Promise((ok) => setTimeout(ok, 2100, null))]);
  pane?.remove();
  if (arrived && open) stopMove(panel);
  return arrived !== false;
}

/** Closes an open details.ds-menu with its motion back into the trigger (faster than it opened). */
export async function closeMenu(menu, { focus = false } = {}) {
  if (!menu.open) return;
  // At once, not when it is gone: Escape also counts while it is already on its way out.
  if (focus) menu.querySelector('summary')?.focus({ preventScroll: true });
  if (menu.hasAttribute('data-closing')) return;
  const panel = menu.querySelector('.ds-menu__panel');
  const gone = growPanel(panel, false);
  menu.setAttribute('data-closing', '');
  if (panel && !(await gone)) return;
  menu.removeAttribute('data-closing');
  menu.open = false;
  restMenu(panel);
}

/** Shut, the panel is its stylesheet's again and opens with its own keyframes. */
function restMenu(panel) {
  if (!panel) return;
  stopMove(panel);
  panel.style.animation = '';
}

function wireMenu(menu) {
  if (menu._dsWired) return;
  menu._dsWired = true;
  menu.addEventListener('toggle', () => { if (!menu.open) { menu.removeAttribute('data-closing'); restMenu(menu.querySelector('.ds-menu__panel')); } });
  const summary = menu.querySelector('summary');
  summary?.addEventListener('click', (e) => {
    if (!menu.open) return;
    e.preventDefault();
    // Tapped again on its way in: it opens again from where it is.
    if (menu.hasAttribute('data-closing')) { growPanel(menu.querySelector('.ds-menu__panel'), true); menu.removeAttribute('data-closing'); }
    else closeMenu(menu);
  });
  menu.addEventListener('click', (e) => { if (e.target.closest('.ds-menu__item')) closeMenu(menu); });
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.open) { e.preventDefault(); closeMenu(menu, { focus: true }); } });
  document.addEventListener('pointerdown', (e) => { if (menu.open && !menu.contains(e.target)) closeMenu(menu); });
}

// ---------- expanding card ----------

function wireExpand(box) {
  if (box._dsWired) return;
  box._dsWired = true;
  const card = box.querySelector('.ds-expand__card');
  // Closed, the card is one button; open, it is a panel whose own collapse button takes the focus (no button inside a button).
  const set = (open) => {
    box.dataset.open = String(open);
    if (card) {
      if (open) { card.removeAttribute('role'); card.removeAttribute('tabindex'); card.removeAttribute('aria-expanded'); }
      else { card.setAttribute('role', 'button'); card.tabIndex = 0; card.setAttribute('aria-expanded', 'false'); }
    }
    (open ? box.querySelector('[data-ds-collapse]') : card)?.focus({ preventScroll: true });
  };
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-ds-collapse]')) { e.stopPropagation(); set(false); return; }
    if (box.dataset.open !== 'true' && e.target.closest('.ds-expand__card')) set(true);
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && box.dataset.open === 'true') { set(false); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target === card && box.dataset.open !== 'true') { e.preventDefault(); set(true); }
  });
}

// ---------- toast ----------

let toastEl = null;
let toastBack = null;
let toastSeq = 0;
let toastDrag = null;
let toastHovered = false;
let toastLeft = null;
// One feel for the single toast and the stack.
const TOAST_DRAG = { far: 30, near: 12, give: 24 };
const toastShift = (y) => `translate(-50%, ${y.toFixed(2)}px)`;
let activeToast = null;
const deferredToasts = [];

function clearToastTimer(entry) {
  if (!entry || !entry.timer) return;
  clearTimeout(entry.timer);
  entry.timer = 0;
}

function settleToast(entry, reason) {
  if (!entry || entry.settled) return;
  entry.settled = true;
  clearToastTimer(entry);
  if (typeof entry.onDismiss === 'function') entry.onDismiss(reason);
}

function flushDeferredToast() {
  if (activeToast) return;
  let next;
  while ((next = deferredToasts.shift()) && next.options.stale?.());
  if (next) toast(next.message, next.options);
}

function offsetToastStack(stack) {
  const height = toastEl?.getBoundingClientRect().height;
  if (height) stack.style.setProperty('--ds-toast-offset', `calc(${height}px + var(--space-8))`);
  else stack.style.removeProperty('--ds-toast-offset');
}

function toastNode() {
  if (toastEl) return toastEl;
  toastEl = document.createElement('div');
  toastEl.className = 'ds-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  if ('popover' in HTMLElement.prototype) toastEl.popover = 'manual';
  keepPresses(toastEl);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => document.querySelectorAll('.ds-toast-stack[data-open]').forEach(offsetToastStack)).observe(toastEl);
  }
  const pause = () => {
    const cur = activeToast;
    if (!cur || !cur.timer) return;
    clearToastTimer(cur);
    cur.left -= performance.now() - cur.started;
  };
  const resume = () => {
    const cur = activeToast;
    if (!cur || cur.timer || !isOpen()) return;
    cur.started = performance.now();
    cur.timer = setTimeout(() => hideToast('timeout', cur.id), Math.max(cur.left, 1500));
  };
  toastEl.addEventListener('pointerenter', () => { toastHovered = true; pause(); });
  toastEl.addEventListener('pointerleave', () => {
    toastHovered = false;
    if (!toastEl.contains(document.activeElement)) resume();
  });
  toastEl.addEventListener('focusin', pause);
  toastEl.addEventListener('focusout', (e) => {
    // On window blur the browser can keep the button as activeElement.
    const windowBlur = document.activeElement === e.target && !document.hasFocus();
    if (windowBlur || (!toastHovered && !toastEl.contains(e.relatedTarget))) resume();
  });
  // Remember where a keyboard user came from, so closing the toast (an undo pressed with Enter) hands the focus back there.
  // Tabbing round through the browser's own bar comes from nowhere: then it is what had the focus last. A pointer from nowhere is just that.
  let last = document.activeElement;
  document.addEventListener('focusin', (e) => { if (!toastEl.contains(e.target)) last = e.target; });
  toastEl.addEventListener('focusin', (e) => { if (!toastEl.contains(e.relatedTarget)) toastBack = e.relatedTarget || (document.documentElement.dataset.dsInput ? last : null); });
  // Swipe down: 1:1 downward, a rubber band upward; past 30 px or a flick and it goes.
  toastDrag = dragAway(toastEl, {
    ...TOAST_DRAG,
    start: (e) => isOpen() && !e.target.closest('button'),
    shift: toastShift,
    live: (m) => m.y,
    size: () => toastEl.offsetHeight,
    away: (pos, velocity) => {
      const out = toastEl.offsetHeight * 1.4;
      toastEl.removeAttribute('data-dragging');
      if (!reduce()) {
        toastEl.style.transform = '';
        springTo(toastEl, pos, Math.max(out, pos + 40), { velocity, duration: throwMs(toastEl, out, velocity), rest: 1, frame: (y) => ({ transform: toastShift(y) }) });
      }
      hideToast('swipe');
      // With reduced motion it fades where the finger left it.
      if (reduce()) settle(toastEl, msVar(toastEl, '--ds-fade', 150)).then(() => { if (!isOpen()) toastEl.style.transform = ''; });
    },
  });
  return toastEl;
}
let popoverShown = false;
function isPopoverOpen(el) {
  if (!el || typeof el.showPopover !== 'function') return false;
  try {
    return !!el.matches?.(':popover-open');
  } catch {
    return false;
  }
}
const isOpen = () => toastEl?.hasAttribute('data-open');

/** A new message in a toast that is already up: the capsule eases to its size, the old words leave and the new ones come in. */
function swapToast(el, from, old) {
  el._dsSwap?.cancel();
  const next = [...el.childNodes].filter((n) => n.nodeType === 1);
  const to = el.getBoundingClientRect();
  const words = el.querySelector(':scope > .ds-toast__message');
  words.style.minWidth = `${words.getBoundingClientRect().width + 0.5}px`;
  // The old words are only a picture now: its button can be neither pressed nor reached.
  const ghost = document.createElement('span');
  ghost.className = 'ds-toast__ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.style.width = `${from.width + 0.5}px`;
  ghost.append(...old);
  el.append(ghost);
  el.setAttribute('data-swapping', '');
  const fade = msVar(el, '--ds-fade', 200);
  const gone = { opacity: 0, filter: 'blur(2.5px)' };
  ghost.animate([{ opacity: 1, filter: 'blur(0px)' }, { ...gone, transform: 'translateY(-4px)' }], { duration: fade * 0.4, easing: 'ease-in', fill: 'forwards' });
  for (const n of next) n.animate([{ ...gone, transform: 'translateY(4px)' }, { opacity: 1, filter: 'blur(0px)', transform: 'none' }], { duration: fade * 0.6, delay: fade * 0.4, easing: springEase('quick'), fill: 'backwards' });
  const run = el.animate([from, to].map((r) => ({ width: `${r.width}px`, height: `${r.height}px` })), { duration: msVar(el, '--ds-quick', 360), easing: springEase('quick') });
  el._dsSwap = run;
  const done = () => {
    ghost.remove();
    if (words.parentNode === el) words.style.minWidth = '';
    if (el._dsSwap === run) { el._dsSwap = null; el.removeAttribute('data-swapping'); }
  };
  run.finished.then(done, done);
}

/**
 * Shows one short message at the bottom; each toast owns its own timer and settlement callback so re-entrant calls
 * inside `onDismiss('replace')` never clobber the newer toast. `action: { label, run }` adds a button (defaulting to
 * 5 s vs 4 s for plain toasts); `preserveUndo: true` queues this toast behind an active Undo toast instead of
 * interrupting it. Returns the toast id.
 */
export function toast(message, { action, symbol, duration, onDismiss, preserveUndo = false, isUndo = false, stack = false, stale } = {}) {
  if (stack) {
    return getDefaultToastStack().push(message, { action, symbol, duration, onDismiss });
  }
  if (preserveUndo && activeToast?.isUndo && !activeToast.settled) {
    deferredToasts.push({ message, options: { action, symbol, duration, onDismiss, preserveUndo: false, isUndo, stale } });
    return 0;
  }
  const prev = activeToast;
  if (prev) clearToastTimer(prev);

  const el = toastNode();
  placeToast(el);
  const swap = isOpen() && !reduce() && typeof el.animate === 'function';
  const from = swap ? el.getBoundingClientRect() : null;
  const old = swap ? [...el.childNodes].filter((n) => !n.classList?.contains('ds-toast__ghost')) : [];
  const was = !isOpen() && el.getClientRects().length ? liveMotion(el) : null;
  el.replaceChildren();
  if (symbol instanceof Node) el.append(symbol.cloneNode(true));
  const text = document.createElement('span');
  text.className = 'ds-toast__message';
  text.textContent = message;
  el.append(text);

  const left = duration ?? (action ? 5000 : msVar(document.documentElement, '--component-toast-duration', 4000));
  const entry = {
    id: ++toastSeq,
    onDismiss: typeof onDismiss === 'function' ? onDismiss : null,
    settled: false,
    isUndo: !!isUndo,
    stale, // true once what it says no longer holds
    left,
    started: performance.now(),
    timer: 0,
  };
  activeToast = entry;

  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ds-toast__action';
    b.textContent = action.label;
    b.addEventListener('click', () => {
      if (entry !== activeToast) return;
      hideToast('action', entry.id, { flushDeferred: false });
      action.run?.();
      if (!activeToast) flushDeferredToast();
    });
    el.append(b);
  }
  if (!isOpen()) {
    toastLeft = null;
    toastEl.inert = false;
    el.setAttribute('data-open', '');
    if (typeof el.showPopover === 'function') {
      // One still up from its exit goes over the pane that exit left.
      try { if (isPopoverOpen(el)) el.hidePopover(); el.showPopover(); popoverShown = true; } catch { popoverShown = false; }
    }
  }
  if (swap) swapToast(el, from, old);
  else {
    // Still on its way out: it turns round where it is.
    el._dsSwap?.cancel();
    stopMove(el);
    el.style.transform = '';
    if (was?.moving && was.y > 0.5 && !reduce()) springTo(el, was.y, 0, { velocity: was.speed.y, frame: (y) => ({ transform: toastShift(y) }) }).then((there) => { if (there) stopMove(el); });
  }
  // Replaced under a resting pointer it waits like the last one did; the pointer leaving starts its clock.
  if (!toastHovered) entry.timer = setTimeout(() => hideToast('timeout', entry.id), entry.left);

  // Settle previous toast AFTER the new entry is live so re-entrant toast()/undoAction() calls cannot be overwritten.
  if (prev) settleToast(prev, 'replace');
  return entry.id;
}

export function hideToast(reason = 'hide', targetId = null, { flushDeferred = true } = {}) {
  const cur = activeToast;
  if (targetId !== null && cur?.id !== targetId) return;
  activeToast = null;
  if (cur) clearToastTimer(cur);
  if (isOpen()) {
    if (toastEl.hasAttribute('data-dragging')) {
      toastDrag.drop();
      toastEl.removeAttribute('data-dragging');
      toastEl.style.transform = '';
    }
    const hadFocus = toastEl.contains(document.activeElement);
    const host = toastEl.parentElement;
    const pane = cover(host, toastEl.getBoundingClientRect());
    // What Undo draws anew in its dialog, now or a frame later, takes the pane with it: it goes back, for as long as the exit would have been.
    let redrawn = false;
    const redraw = pane && host !== document.body && new MutationObserver(() => {
      if (pane.isConnected || !host.open || !host.isConnected) return;
      redrawn = true;
      host.insertBefore(pane, host.lastElementChild);
      pane.showPopover();
      raiseToasts();
    });
    if (redraw) redraw.observe(host, { childList: true });
    toastEl._dsHostWatch?.disconnect();
    // Stay in the top layer until the exit ends. A transformed dialog would
    // otherwise become the fixed toast's containing block halfway through.
    const hold = GONE_AT_ONCE && toastEl.parentNode !== document.body && isPopoverOpen(toastEl);
    if (hold) toastEl.inert = true;
    else if (typeof toastEl.hidePopover === 'function' && (popoverShown || isPopoverOpen(toastEl))) {
      try { toastEl.hidePopover(); } catch {}
    }
    popoverShown = false;
    toastHovered = false;
    // Where it would be gone at once it keeps its box until it has moved out.
    if (GONE_AT_ONCE) toastEl.style.display = getComputedStyle(toastEl).display;
    toastEl.removeAttribute('data-open');
    const mine = (toastLeft = {});
    const duration = msVar(toastEl, '--ds-standard-exit', 343);
    const until = performance.now() + duration;
    settle(toastEl, duration).then(() => {
      // A shorter reply, or a dialog drawn anew, ends the exit at once. Still guard the old button's rectangle.
      const uncover = () => { if (redraw) redraw.disconnect(); pane?.remove(); };
      if (pane && host.open && (redrawn || toastLeft !== mine)) setTimeout(uncover, until - performance.now());
      else uncover();
      if (toastLeft !== mine || isOpen()) return;
      if (hold && isPopoverOpen(toastEl)) toastEl.hidePopover();
      if (GONE_AT_ONCE) toastEl.style.display = '';
      toastEl.inert = false;
      if (toastEl.parentNode !== document.body) document.body.append(toastEl);
    });
    if (hadFocus && toastBack?.isConnected) toastBack.focus({ preventScroll: true });
  }
  if (cur) settleToast(cur, reason);
  if (flushDeferred && !activeToast && reason !== 'replace') flushDeferredToast();
}

// ---------- confirm ----------

/**
 * Asks before something that cannot be taken back. Builds a dialog.ds-confirm with a plain question (`title`), one or two
 * sentences on what goes and what stays (`message`), the action named by what it does (`action`, e.g. "Clear 3") and one
 * `cancel`. Resolves true for the action and false for cancel, Escape or a tap outside. A destructive one (the default) starts
 * with the focus on cancel; focus goes back to what had it before. All text is set as text.
 */
export function confirm({ title, message = '', action, cancel = 'Cancel', danger = true } = {}) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const d = document.createElement('dialog');
    d.className = 'ds-confirm';
    d.setAttribute('role', 'alertdialog');
    const id = `ds-confirm-${Math.random().toString(36).slice(2, 8)}`;
    d.setAttribute('aria-labelledby', `${id}-t`);
    const h = document.createElement('h2');
    h.className = 'ds-confirm__title';
    h.id = `${id}-t`;
    h.textContent = title;
    d.append(h);
    if (message) {
      const p = document.createElement('p');
      p.className = 'ds-confirm__message';
      p.id = `${id}-m`;
      p.textContent = message;
      d.setAttribute('aria-describedby', p.id);
      d.append(p);
    }
    const row = document.createElement('div');
    row.className = 'ds-confirm__actions';
    const make = (label, cls) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label; return b; };
    const yes = make(action, danger ? 'ds-btn ds-btn--danger' : 'ds-btn ds-btn--primary');
    const no = make(cancel, 'ds-btn');
    row.append(yes, no);
    d.append(row);
    seeOut(d);
    let done = false;
    const finish = async (answer) => {
      if (done) return;
      done = true;
      d.close();
      back?.focus?.({ preventScroll: true });
      resolve(answer);
      await settle(d, msVar(d, '--ds-quick', 360));
      d.remove();
    };
    yes.addEventListener('click', () => finish(true));
    no.addEventListener('click', () => finish(false));
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    d.addEventListener('click', (e) => {
      if (e.target !== d) return;
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) finish(false);
    });
    document.body.append(d);
    d.showModal();
    (danger ? no : yes).focus({ preventScroll: true });
  });
}

// ---------- busy ----------

const busyStateMap = new WeakMap();

function findAdoptableLabelSpan(button) {
  for (const el of button.children) {
    if (el.tagName !== 'SPAN') continue;
    if (el.classList.contains('ds-btn__indicator') || el.classList.contains('ds-icon-swap')) continue;
    if (el.getAttribute('aria-hidden') === 'true') continue;
    if (el.querySelector('svg')) continue;
    return el;
  }
  return null;
}

function readButtonIdleText(button) {
  const existingLabel = button.querySelector(':scope > .ds-btn__label') || findAdoptableLabelSpan(button);
  if (existingLabel) return (existingLabel.dataset.dsSwapTarget ?? existingLabel.textContent ?? '').trim();
  let text = '';
  for (const node of button.childNodes) {
    if (node.nodeType === 3) text += node.nodeValue || '';
  }
  return text.trim();
}

/**
 * Marks a button as sent and waiting while `work` (a promise or a function returning one) runs.
 * Overlapping programmatic calls, with or without `indicator`, share one run: every call runs and returns its own result,
 * and the button restores only once the last call finishes, even when it was taken out of the page meanwhile. With an indicator
 * call in the run it goes back to the words it had when the first call started, whatever was written on it since (a progress
 * count, say). The original disabled state is restored in either case.
 * When `opts.indicator` is true, drives `morphButton` with Rule 7 timing: delays the spinner by
 * `--ds-feedback-delay` (300 ms) so fast work never flickers and shows the result or the failure as soon as it is there
 * (`minDuration`, or `--ds-feedback-min`, holds a spinner longer before a success; a failure never waits), keeps keyboard focus via `aria-busy` + `aria-disabled` (never native
 * `disabled`), and runs optional background `doneHold` without delaying the caller's resolved value. The done label is the
 * newest indicator call's, and shows only when the last call started (plain or indicator) succeeded.
 */
export async function busy(button, work, opts = {}) {
  if (!button) return typeof work === 'function' ? work() : work;
  let st = busyStateMap.get(button);
  if (!st) {
    // `running` spans from the first call until the button is restored, so it still holds while a visible spinner waits out its minimum.
    st = { count: 0, seq: 0, running: false, newest: null, wasDisabled: false, wasOff: false, idleLabel: null, delayTimer: 0, shownAt: null, endDone: null };
    busyStateMap.set(button, st);
  }
  const show = (state, label) => {
    morphButton(button, { state, label });
    if (st.wasDisabled) button.disabled = true;
    if (st.wasOff) button.setAttribute('aria-disabled', 'true');
  };
  const callSeq = ++st.seq;
  st.endDone?.();
  if (!st.running) {
    st.running = true;
    st.newest = null;
    st.wasDisabled = Boolean(button.disabled);
    st.wasOff = button.getAttribute('aria-disabled') === 'true';
    // The words of a resting button, read before the work can change them; a button still showing done or busy keeps the ones known.
    if (!['done', 'busy'].includes(button.dataset.state)) st.idleLabel = readButtonIdleText(button);
  }

  if (opts?.indicator === true) {
    const joins = st.newest !== null;
    st.newest = {
      failed: false,
      doneLabel: opts.doneLabel,
      doneHold: opts.doneHold ?? 1100,
      minDuration: opts.minDuration ?? msVar(button, '--ds-feedback-min', 0),
    };
    if (!joins) {
      st.idleLabel ??= readButtonIdleText(button);
      // Initialize morph structure + capture guard and clear any lingering done checkmark BEFORE setting aria-busy/aria-disabled.
      // This also lifts the native `disabled` of a plain call already running: aria-disabled and the guard take over.
      morphButton(button, { state: 'idle', label: st.idleLabel });
      button.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-disabled', 'true');
      st.shownAt = null;
      const showBusy = () => {
        st.delayTimer = 0;
        st.shownAt = performance.now();
        morphButton(button, { state: 'busy', label: opts.busyLabel ?? st.idleLabel });
      };
      const delay = opts.delay ?? msVar(button, '--ds-feedback-delay', 300);
      if (delay <= 0) showBusy();
      else st.delayTimer = setTimeout(showBusy, delay);
    }
  } else if (st.count === 0 && !st.newest) {
    button.setAttribute('aria-busy', 'true');
    if ('disabled' in button) button.disabled = true;
  }

  st.count += 1;
  let result;
  let failed = false;
  let err;
  try {
    result = await (typeof work === 'function' ? work() : work);
  } catch (e) {
    failed = true;
    err = e;
  }
  if (callSeq === st.seq && st.newest) st.newest.failed = failed;

  st.count = Math.max(0, st.count - 1);
  if (st.count === 0) {
    // Snapshot sequence at settle time (not start time) so overlapping calls that finish out-of-order still settle cleanly.
    const settleSeq = st.seq;
    const { newest, idleLabel, shownAt } = st;
    clearTimeout(st.delayTimer);
    st.delayTimer = 0;
    if (newest && shownAt !== null && newest.minDuration > 0) {
      const wait = Math.max(0, newest.minDuration - (performance.now() - shownAt));
      if (wait > 0 && !failed && !newest.failed) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (st.seq === settleSeq) {
      st.running = false;
      st.shownAt = null;
      button.removeAttribute('aria-busy');
      if (!newest) {
        if ('disabled' in button) button.disabled = st.wasDisabled;
      } else {
        button.removeAttribute('aria-disabled');
        const doneLabel = newest.doneLabel ?? idleLabel;
        if (newest.failed) {
          show('idle', idleLabel);
        } else if (newest.doneHold > 0) {
          show('done', doneLabel);
          const endDone = () => {
            clearTimeout(timer);
            st.endDone = null;
            const curLabelEl = button.querySelector(':scope > .ds-btn__label');
            const curText = (curLabelEl?.dataset.dsSwapTarget ?? curLabelEl?.textContent ?? '').trim();
            if (button.dataset.state === 'done' && curText === doneLabel) show('idle', idleLabel);
          };
          const timer = setTimeout(endDone, newest.doneHold);
          st.endDone = endDone;
        } else if (shownAt !== null || button.dataset.state !== 'idle') {
          show('idle', idleLabel);
        } else {
          if (st.wasDisabled) button.disabled = true;
          if (st.wasOff) button.setAttribute('aria-disabled', 'true');
        }
      }
    }
  }

  if (failed) throw err;
  return result;
}

// ---------- copy ----------

/**
 * Copies the text of a .ds-copy box (its <pre>) and shows a tick on its button for a moment; resolves false if it could not.
 * A panel with code split into .ds-copy__ln lines gets a text-selection sweep; a .ds-copy__label swaps to "Copied".
 * Where the async clipboard is missing or refused, the copy command still works inside the click; when that fails too the
 * text is left selected, so a manual copy takes it in one go.
 */
export async function copy(box, { write = true } = {}) {
  const btn = box.querySelector('.ds-copy__btn');
  const pre = box.querySelector('pre') || box;
  const pendingSwap = pre.matches?.('[data-ds-swap-target]') ? pre : pre.querySelector?.('[data-ds-swap-target]');
  const raw = box.dataset.copyText ?? pre.dataset.copyText ?? pendingSwap?.dataset.dsSwapTarget ?? pre.innerText;
  const text = String(raw).replace(/\n$/, '');
  // write: false plays only the feedback (an autoplaying demo must never overwrite someone's clipboard).
  if (write && !(await writeText(text))) {
    const range = document.createRange();
    range.selectNodeContents(pre);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    toast('Selected; press copy to copy manually');
    return false;
  }
  if (btn) {
    clearTimeout(btn._dsCopied);
    const label = btn.querySelector('.ds-copy__label');
    if (label) {
      // A visible label ("Copy" -> "Copied") speaks for itself; it swaps with the micro-blur and comes back after 1.6s.
      if (!btn.dataset.idleLabel) btn.dataset.idleLabel = label.textContent;
      btn.setAttribute('data-copied', '');
      swapText(label, btn.dataset.copiedLabel || 'Copied', { duration: 200 });
      btn._dsCopied = setTimeout(() => { btn.removeAttribute('data-copied'); swapText(label, btn.dataset.idleLabel, { duration: 200 }); }, 1600);
    } else {
      if (!btn.dataset.label) btn.dataset.label = btn.getAttribute('aria-label') || 'Copy';
      btn.setAttribute('data-copied', '');
      btn.setAttribute('aria-label', 'Copied');
      btn._dsCopied = setTimeout(() => { btn.removeAttribute('data-copied'); btn.setAttribute('aria-label', btn.dataset.label); }, 1600);
    }
  }
  if (!reduce()) {
    const seq = (box._dsSweepSeq || 0) + 1;
    box._dsSweepSeq = seq;
    clearTimeout(box._dsSweepTimer);
    delete box.dataset.swept;
    void box.offsetWidth;
    box.dataset.swept = 'true';
    // Line-by-line selection sweeps hold the highlight a beat before fading; the plain gradient is gone in 460ms.
    const hold = box.querySelector('.ds-copy__ln') ? 1700 : 460;
    box._dsSweepTimer = setTimeout(() => {
      if (box._dsSweepSeq === seq) delete box.dataset.swept;
    }, hold);
  }
  return true;
}

async function writeText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const back = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0; pointer-events: none;';
    modalHost().append(area);
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, area.value.length);
    let done = false;
    if (document.activeElement === area && area.value && area.selectionStart === 0 && area.selectionEnd === area.value.length) {
      try { done = document.execCommand('copy'); } catch { /* not supported */ }
    }
    area.remove();
    back?.focus?.({ preventScroll: true });
    return done;
  }
}

// ---------- keyboard ----------

/** Motion a key started runs shorter (motion.keyboard-scale): the page is marked on a key press, unmarked on a pointer press. */
function watchInput() {
  const root = document.documentElement;
  const KEYS = new Set(['Enter', ' ', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
  document.addEventListener('keydown', (e) => { if (KEYS.has(e.key)) root.dataset.dsInput = 'keyboard'; }, true);
  document.addEventListener('pointerdown', () => { if (root.dataset.dsInput) delete root.dataset.dsInput; }, true);
}

// ---------- press ----------

/**
 * A press answers at once, from where the finger went down (docs/04): an action card grows around that point and a menu opened
 * by a tap grows out of it; from a key, a menu grows out of its corner. iOS Safari shows :active only on a page that listens for
 * touches, hence the empty listener.
 */
function watchPress() {
  let activePressedEl = null;
  const clearPressed = () => {
    if (activePressedEl) {
      delete activePressedEl.dataset.pressed;
      activePressedEl = null;
    }
  };
  document.addEventListener('touchstart', () => {}, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    clearPressed();
    const card = e.target.closest?.('.ds-card--action');
    if (card) {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--ds-press-origin', `${e.clientX - r.left}px ${e.clientY - r.top}px`);
    }
    const menu = e.target.closest?.('.ds-menu > summary')?.parentElement;
    if (menu && !menu.open) {
      // The panel hangs var(--space-6) below the menu's box, from its right edge (or its left one with .ds-menu--start).
      const r = menu.getBoundingClientRect();
      const x = menu.classList.contains('ds-menu--start') ? `${e.clientX - r.left}px` : `calc(100% - ${r.right - e.clientX}px)`;
      menu.style.setProperty('--ds-menu-origin', `${x} calc(${e.clientY - r.bottom}px - var(--space-6))`);
    }
  }, true);
  document.addEventListener('keydown', (e) => {
    const menu = e.target.closest?.('.ds-menu');
    if (menu && !menu.open) menu.style.removeProperty('--ds-menu-origin');
    e.target.closest?.('.ds-card--action')?.style.removeProperty('--ds-press-origin');
    if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
    const btn = e.target?.closest?.('.ds-btn');
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true' || btn.getAttribute('aria-busy') === 'true') return;
    const isLink = btn.tagName === 'A' && btn.getAttribute('role') !== 'button';
    if (e.key === ' ' && isLink) return;
    if (btn.tagName !== 'BUTTON' && btn.getAttribute('role') !== 'button' && !isLink) return;
    clearPressed();
    activePressedEl = btn;
    btn.dataset.pressed = 'true';
  }, true);
  document.addEventListener('keyup', clearPressed, true);
  window.addEventListener('blur', clearPressed);
  document.addEventListener('visibilitychange', clearPressed);
}

/*DS-MORE-START*/
// ---------- spotlight & iridescent button ----------

const SPOTLIGHT_FLIP_COOLDOWN_MS = 120;
const FOCUSABLE_SELECTOR = 'button:not([disabled]), a[href], area[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function cancelSpotlightFlip(badge) {
  if (!badge) return;
  badge._dsFlipSeq = (badge._dsFlipSeq || 0) + 1;
  badge._dsFlipCleanup?.();
  badge._dsFlipCleanup = null;
  delete badge.dataset.flipping;
  badge._dsFlipUntil = 0;
}

function getLinkedSpotlight(btn) {
  return btn.dataset.dsSpotlightTarget
    ? document.querySelector(btn.dataset.dsSpotlightTarget)
    : btn.closest('.ds-spotlight');
}

/**
 * Triggers one crisp 360° 3D flip on a spotlight emblem (or the badge inside a .ds-spotlight card).
 * Uses a generational re-entry lock bound to this flip's own CSSAnimation instance and a short
 * cooldown so sliding across the primary button or rapidly closing and reopening never jitters
 * or lets a stale animationcancel end a newer flip.
 * Does nothing when prefers-reduced-motion: reduce is active.
 */
export function triggerSpotlightFlip(target) {
  if (!target || reduce()) return false;
  const badge = target.classList?.contains('ds-spotlight__badge')
    ? target
    : target.querySelector?.('.ds-spotlight__badge') || target.querySelector?.('.ds-spotlight__emblem') || target;
  if (!badge || badge.dataset.flipping === 'true') return false;
  const now = performance.now();
  if (now < (badge._dsFlipUntil || 0)) return false;
  const seq = (badge._dsFlipSeq || 0) + 1;
  badge._dsFlipSeq = seq;
  badge._dsFlipCleanup?.();
  delete badge.dataset.flipping;
  void badge.offsetWidth;
  badge.dataset.flipping = 'true';
  const scale = msVar(badge, '--motion-scale', 1);
  const maxMs = Math.round(680 * scale) + 80;
  let timer = 0;
  const finish = () => {
    if (badge._dsFlipSeq !== seq) return;
    cleanup();
    delete badge.dataset.flipping;
    badge._dsFlipUntil = performance.now() + SPOTLIGHT_FLIP_COOLDOWN_MS;
  };
  const cleanup = () => {
    clearTimeout(timer);
    if (badge._dsFlipCleanup === cleanup) badge._dsFlipCleanup = null;
  };
  timer = setTimeout(finish, maxMs);
  badge._dsFlipCleanup = cleanup;
  // Bind exclusively to this flip's own CSSAnimation instance; when Web Animations is unavailable,
  // rely solely on the generational timeout so stale DOM animationcancel events can never end a newer flip.
  const anim = badge.getAnimations?.().find((a) => a.animationName === 'ds-spotlight-flip');
  if (anim) anim.finished.then(finish, finish);
  return true;
}

/** Opens a dialog.ds-spotlight as a modal; focus goes to [autofocus] or the title and returns to trigger on close. */
export function openSpotlight(dialog, trigger = document.activeElement) {
  if (typeof dialog === 'string') dialog = document.querySelector(dialog);
  if (!dialog || dialog.open) return;
  wireSpotlight(dialog);
  dialog._dsTrigger = trigger;
  cancelSpotlightFlip(dialog.querySelector('.ds-spotlight__badge'));
  dialog.showModal();
  const first = dialog.querySelector('[autofocus]') || dialog.querySelector('.ds-spotlight__title');
  if (first) {
    if (!first.hasAttribute('tabindex') && !first.matches('button, input, select, textarea, a[href]')) first.tabIndex = -1;
    first.focus({ preventScroll: true });
  }
  dialog.scrollTop = 0;
  if (first) {
    const dlgRect = dialog.getBoundingClientRect();
    const firstRect = first.getBoundingClientRect();
    if (firstRect.bottom > dlgRect.bottom || firstRect.top < dlgRect.top) {
      first.scrollIntoView({ block: 'nearest' });
    }
  }
}

/** Closes a dialog.ds-spotlight cleanly and hands focus back to the element that opened it. */
export function closeSpotlight(dialog) {
  if (typeof dialog === 'string') dialog = document.querySelector(dialog);
  if (!dialog?.open) return;
  cancelSpotlightFlip(dialog.querySelector('.ds-spotlight__badge'));
  dialog.close();
  dialog._dsTrigger?.focus?.({ preventScroll: true });
}

function wireSpotlight(dialog) {
  if (dialog._dsWired) return;
  dialog._dsWired = true;
  seeOut(dialog);
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeSpotlight(dialog);
  });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); closeSpotlight(dialog); });
  dialog.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !dialog.open) return;
    const focusables = [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)].filter((el) => (
      !el.hidden && el.getAttribute('aria-disabled') !== 'true' && !el.closest('[inert]') && el.getClientRects().length > 0
    ));
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === dialog || !dialog.contains(active) || active?.tabIndex === -1) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

function wireIridescent(btn) {
  if (btn._dsIridescentWired) return;
  btn._dsIridescentWired = true;
  const updateSpot = (e) => {
    if (reduce()) return;
    const r = btn.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
    const y = Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100));
    btn.style.setProperty('--ds-spot-x', `${x.toFixed(1)}%`);
    btn.style.setProperty('--ds-spot-y', `${y.toFixed(1)}%`);
  };
  btn.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    updateSpot(e);
    const linked = getLinkedSpotlight(btn);
    if (linked) triggerSpotlightFlip(linked);
  });
  btn.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    updateSpot(e);
  });
  btn.addEventListener('focus', () => {
    let keyboardFocus = false;
    try { keyboardFocus = btn.matches(':focus-visible'); } catch { keyboardFocus = document.documentElement.dataset.dsInput === 'keyboard'; }
    if (!keyboardFocus) return;
    if (!reduce()) {
      btn.style.setProperty('--ds-spot-x', '50%');
      btn.style.setProperty('--ds-spot-y', '50%');
    }
    const linked = getLinkedSpotlight(btn);
    if (linked) triggerSpotlightFlip(linked);
  });
}
/*DS-MORE-END*/

// ---------- shortcuts, optimistic updates, undo & command palette (docs/18) ----------

function isEditableNode(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function') {
    return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
  }
  return false;
}

function isEditableEvent(e) {
  if (typeof e?.composedPath === 'function') {
    for (const node of e.composedPath()) {
      if (isEditableNode(node)) return true;
    }
    return false;
  }
  return isEditableNode(e?.target);
}

function parseShortcut(spec) {
  const parts = String(spec).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  const key = parts.pop() || '';
  const mods = new Set(parts);
  return {
    key: key === 'esc' ? 'escape' : key === 'space' ? ' ' : key,
    mod: mods.has('mod'),
    ctrl: mods.has('ctrl'),
    meta: mods.has('meta') || mods.has('cmd'),
    alt: mods.has('alt') || mods.has('option'),
    shift: mods.has('shift'),
  };
}

function matchesShortcut(e, parsed) {
  const key = (e.key || '').toLowerCase();
  if (key !== parsed.key) return false;
  if (parsed.mod) {
    if (!(e.metaKey || e.ctrlKey)) return false;
  } else {
    if (!!e.ctrlKey !== parsed.ctrl) return false;
    if (!!e.metaKey !== parsed.meta) return false;
  }
  if (!!e.altKey !== parsed.alt) return false;
  // Shifted punctuation ("?", "/") reports shiftKey=true on many layouts; enforce shift for letters/named keys or explicit shift+.
  if (parsed.shift && !e.shiftKey) return false;
  if (!parsed.shift && e.shiftKey && (/^[a-z]$/.test(parsed.key) || parsed.key.length > 1)) return false;
  return true;
}

/**
 * Registers keyboard shortcuts with automatic editable-field and IME composition protection.
 * Binding keys support `mod+k`, `/`, `j`, `k`, `Escape`, `mod+Enter`, etc.; values may be a function or
 * `{ run, allowInInput }`. Single-key shortcuts and plain `mod+z` are skipped inside inputs unless `allowInInput: true`.
 * Returns an unbind function.
 */
export function shortcuts(bindings, { target = typeof document !== 'undefined' ? document : null } = {}) {
  if (!target || !bindings) return () => {};
  const list = Object.entries(bindings).map(([spec, entry]) => {
    const parsed = parseShortcut(spec);
    const fn = typeof entry === 'function' ? entry : entry?.run;
    const allowInInput = typeof entry === 'object' && entry !== null ? !!entry.allowInInput : false;
    return { parsed, fn, allowInInput };
  }).filter((item) => typeof item.fn === 'function');

  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const inEditable = isEditableEvent(e);
    for (const item of list) {
      if (!matchesShortcut(e, item.parsed)) continue;
      if (inEditable && !item.allowInInput && item.parsed.key !== 'escape') continue;
      const res = item.fn(e);
      if (res !== false && typeof e.preventDefault === 'function') e.preventDefault();
      return;
    }
  };
  target.addEventListener('keydown', onKey);
  return () => target.removeEventListener('keydown', onKey);
}

const optimisticStates = new Map();

function getOptimisticState(key) {
  let st = optimisticStates.get(key);
  if (!st) {
    st = { version: 0, confirmed: 0, hasBaseline: false, baseline: undefined, entries: new Map(), pending: new Map() };
    optimisticStates.set(key, st);
  }
  return st;
}

/**
 * Runs an optimistic UI update keyed by resource (`key`, defaulting to `'__default__'`).
 * Invokes `apply()` immediately (returning a rollback snapshot), awaits `commit(snapshot)`, and keeps UI aligned
 * with confirmed server state across all overlap orderings (including B failing before A succeeds) while blocking
 * stale rollbacks and stale retries.
 */
export async function optimistic({
  key = '__default__',
  apply,
  commit,
  rollback,
  errorMessage = 'Could not save; restored previous state',
  retryLabel = 'Retry',
} = {}) {
  const st = getOptimisticState(key);
  const version = ++st.version;
  // Trying again by the page's own button: the last failure and its Retry are history.
  if (activeToast?.stale?.()) hideToast('hide', activeToast.id);
  const snapshot = typeof apply === 'function' ? apply() : undefined;
  if (!st.hasBaseline) {
    st.baseline = snapshot;
    st.hasBaseline = true;
  }
  st.entries.set(version, snapshot);

  let settleDone;
  const donePromise = new Promise((r) => { settleDone = r; });
  st.pending.set(version, donePromise);

  try {
    const value = typeof commit === 'function' ? await commit(snapshot) : undefined;
    const stale = st.version !== version;
    if (!stale) {
      st.hasBaseline = false;
      st.baseline = undefined;
      st.entries.clear();
    } else if (version > st.confirmed && st.entries.has(version + 1)) {
      st.confirmed = version;
      st.baseline = st.entries.get(version + 1);
    }
    st.entries.delete(version);
    st.pending.delete(version);
    settleDone();
    return { ok: true, value, stale };
  } catch (error) {
    st.pending.delete(version);
    settleDone();
    if (st.version !== version) {
      return { ok: false, error, stale: true };
    }
    // Wait for strictly older in-flight commits on this key so baseline reflects whether an earlier commit succeeded.
    const older = [...st.pending.entries()].filter(([v]) => v < version).map(([, p]) => p);
    if (older.length) await Promise.allSettled(older);
    if (st.version !== version) {
      return { ok: false, error, stale: true };
    }
    const targetRollback = st.hasBaseline ? st.baseline : snapshot;
    st.hasBaseline = false;
    st.baseline = undefined;
    st.entries.clear();
    if (typeof rollback === 'function') rollback(targetRollback, error);
    const msg = typeof errorMessage === 'function' ? errorMessage(error) : errorMessage;
    if (typeof document !== 'undefined' && msg) {
      toast(msg, {
        duration: 5000,
        preserveUndo: true,
        stale: () => st.version !== version,
        action: retryLabel
          ? {
              label: retryLabel,
              run: () => {
                if (st.version !== version) return;
                optimistic({ key, apply, commit, rollback, errorMessage, retryLabel });
              },
            }
          : undefined,
      });
    }
    return { ok: false, error, stale: false };
  }
}

const silentReset = Symbol('silent reset');
const restoreOnReturn = Symbol('restore on return');
let activeUndo = null;
const inFlightUndos = new Set();
let pageUnloading = false;
let unloadEpoch = 0;
const inFlightUndoIds = new Set();

const UNDO_LEASE_MS = 15000;
const UNDO_LEASE_RENEW_MS = 5000;
const UNDO_LOCK_RETRY_MS = 500;
const pendingDrainTimers = new Map();

function getStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

function undoItemKey(storageKey, id) {
  return `${storageKey}:${id}`;
}

function readLegacyStorageList(storageKey) {
  if (!storageKey) return [];
  const store = getStorage();
  if (!store) return [];
  try {
    const raw = store.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function writeLegacyStorageList(storageKey, items) {
  if (!storageKey) return false;
  const store = getStorage();
  if (!store) return false;
  try {
    if (!items.length) store.removeItem(storageKey);
    else store.setItem(storageKey, JSON.stringify(items));
    return true;
  } catch { return false; }
}

function readAllStorageEntries(storageKey) {
  if (!storageKey) return [];
  const store = getStorage();
  if (!store) return [];
  const entries = [];
  const prefix = `${storageKey}:`;
  try {
    const keys = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) {
      try {
        const parsed = JSON.parse(store.getItem(k) || 'null');
        if (parsed && parsed.id) entries.push({ source: 'item', item: parsed });
      } catch { /* ignore malformed entry */ }
    }
  } catch { /* ignore storage enumeration error */ }
  for (const item of readLegacyStorageList(storageKey)) {
    if (item && item.id) entries.push({ source: 'legacy', item });
  }
  return entries;
}

function writePersistedItem(storageKey, id, payload, readyAt) {
  if (!storageKey || !id) return false;
  const store = getStorage();
  if (!store) return false;
  try {
    store.setItem(undoItemKey(storageKey, id), JSON.stringify({ id, payload, readyAt }));
    return true;
  } catch { return false; }
}

function readPersistedItem(storageKey, id, source = 'both') {
  if (!storageKey || !id) return null;
  const store = getStorage();
  if (!store) return null;
  if (source === 'item' || source === 'both') {
    try {
      const raw = store.getItem(undoItemKey(storageKey, id));
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.id === id) return parsed;
      }
    } catch { /* ignore */ }
  }
  if (source === 'legacy' || source === 'both') {
    const found = readLegacyStorageList(storageKey).find((it) => it && it.id === id);
    if (found) return found;
  }
  return null;
}

function readPersistedPresence(storageKey, id) {
  if (!storageKey || !id) return 'missing';
  const store = getStorage();
  if (!store) return 'unavailable';
  try {
    if (store.getItem(undoItemKey(storageKey, id)) !== null) return 'present';
    if (readLegacyStorageList(storageKey).some((it) => it && it.id === id)) return 'present';
    return 'missing';
  } catch { return 'unavailable'; }
}

function updatePersistedReadyAt(storageKey, id, readyAt) {
  if (!storageKey || !id) return false;
  const store = getStorage();
  if (!store) return false;
  const k = undoItemKey(storageKey, id);
  try {
    const raw = store.getItem(k);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.id !== id) return false;
    parsed.readyAt = readyAt;
    store.setItem(k, JSON.stringify(parsed));
    return true;
  } catch { return false; }
}

function removePersistedItem(storageKey, id, source = 'both') {
  if (!storageKey || !id) return false;
  const store = getStorage();
  if (!store) return false;
  let ok = false;
  if (source === 'item' || source === 'both') {
    try { store.removeItem(undoItemKey(storageKey, id)); ok = true; } catch { /* ignore */ }
  }
  if (source === 'legacy' || source === 'both') {
    const legacy = readLegacyStorageList(storageKey);
    if (legacy.length) {
      ok = writeLegacyStorageList(storageKey, legacy.filter((it) => it && it.id !== id)) || ok;
    }
  }
  return ok;
}

async function withDrainLock(lockKey, fn) {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    let executed = false;
    try {
      await navigator.locks.request(lockKey, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        executed = true;
        await fn();
      });
      return executed;
    } catch (err) {
      if (executed) throw err;
      // Opaque origins (e.g. file://) reject navigator.locks with SecurityError; fall back to in-tab lock.
    }
  }
  await fn();
  return true;
}

function scheduleDrainRetry(storageKey, commit, targetMs) {
  if (typeof setTimeout !== 'function') return;
  const existing = pendingDrainTimers.get(storageKey);
  if (existing) {
    clearTimeout(existing);
    pendingDrainTimers.delete(storageKey);
  }
  const waitMs = Math.max(50, targetMs - Date.now() + 50);
  const t = setTimeout(() => {
    if (pendingDrainTimers.get(storageKey) === t) pendingDrainTimers.delete(storageKey);
    drainPendingUndos(storageKey, commit);
  }, waitMs);
  t.unref?.();
  pendingDrainTimers.set(storageKey, t);
}

/**
 * Replays pending undoAction intents via commit(payload, { id }). Deduplicate by id: the first request may have arrived.
 * Stores each record under its own per-item key (`${storageKey}:${id}`), never mutates an item's lease from a
 * drainer (so a failed drain can never clobber a renewed owner lease), serializes cross-tab commits with the
 * Web Locks API (`navigator.locks`) when available, re-reads each record's live lease (`readyAt`) immediately
 * before committing, and schedules at most one deduplicated follow-up retry when active leases expire.
 */
export async function drainPendingUndos(storageKey, commit) {
  if (!storageKey || typeof commit !== 'function') return 0;
  const prevTimer = pendingDrainTimers.get(storageKey);
  if (prevTimer) { clearTimeout(prevTimer); pendingDrainTimers.delete(storageKey); }
  const snapshotEntries = readAllStorageEntries(storageKey);
  if (!snapshotEntries.length) return 0;
  let done = 0;
  const skippedFutureIds = new Set();
  const busyLockIds = new Set();
  const failedIds = new Set();
  for (const { source, item } of snapshotEntries) {
    if (!item || !item.id) continue;
    const lockKey = `${storageKey}:${item.id}`;
    if (inFlightUndoIds.has(lockKey)) continue;
    inFlightUndoIds.add(lockKey);
    try {
      const acquired = await withDrainLock(lockKey, async () => {
        // Always re-read live record inside the lock right before committing so a renewed lease is respected.
        const live = readPersistedItem(storageKey, item.id, source);
        if (!live) return;
        if (typeof live.readyAt === 'number' && live.readyAt > Date.now()) {
          skippedFutureIds.add(item.id);
          return;
        }
        try {
          await commit(live.payload, { id: live.id });
          removePersistedItem(storageKey, item.id, source);
          done += 1;
        } catch {
          failedIds.add(item.id);
          // Leave the stored record untouched so we never overwrite a newer owner lease.
        }
      });
      if (!acquired) busyLockIds.add(item.id);
    } finally {
      inFlightUndoIds.delete(lockKey);
    }
  }
  let nextRetryAt = Infinity;
  const nowAfter = Date.now();
  for (const { item } of readAllStorageEntries(storageKey)) {
    if (!item || !item.id || failedIds.has(item.id)) continue;
    const lockKey = `${storageKey}:${item.id}`;
    if (inFlightUndoIds.has(lockKey)) continue;
    if (typeof item.readyAt === 'number' && item.readyAt > nowAfter) {
      if (item.readyAt < nextRetryAt) nextRetryAt = item.readyAt;
    } else if (skippedFutureIds.has(item.id)) {
      nextRetryAt = Math.min(nextRetryAt, nowAfter);
    } else if (busyLockIds.has(item.id)) {
      nextRetryAt = Math.min(nextRetryAt, nowAfter + UNDO_LOCK_RETRY_MS);
    }
  }
  if (nextRetryAt < Infinity) {
    scheduleDrainRetry(storageKey, commit, nextRetryAt);
  }
  return done;
}

/**
 * Executes a reversible action immediately and presents an Undo toast instead of a blocking confirm dialog.
 * Calls commit(snapshot, { id, unloading }) on dismissal (timeout, swipe, replacement) or on `pagehide` (unloading: true so
 * callers can use `keepalive: true` / `sendBeacon`). Pass `storageKey` + `payload` to persist each pending commit
 * under its own key (`${storageKey}:${id}`) with a renewing cross-tab lease (`readyAt`), preventing other open tabs
 * from stealing an active Undo window or clobbering sibling deletions while recovering after an abrupt mobile kill.
 * Async commit errors queue behind any newer active Undo toast.
 */
export function undoAction({
  [restoreOnReturn]: stillCurrent,
  apply,
  commit,
  undo,
  message = 'Done',
  undoLabel = 'Undo',
  undoneMessage = 'Undone',
  errorMessage = 'Action failed; restored previous state',
  delay = 5000,
  storageKey,
  payload,
} = {}) {
  if (activeUndo) activeUndo.flush({ replacing: true });

  const snapshot = typeof apply === 'function' ? apply() : undefined;
  let state = 'pending'; // pending | undone | committed
  let toastId = 0;
  let nodeTimer = 0;
  let leaseTimer = 0;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lockKey = storageKey ? undoItemKey(storageKey, id) : null;

  const stopLease = () => {
    if (leaseTimer) { clearInterval(leaseTimer); leaseTimer = 0; }
  };

  let persisted = false;
  if (storageKey) {
    persisted = writePersistedItem(
      storageKey,
      id,
      payload !== undefined ? payload : snapshot,
      Date.now() + UNDO_LEASE_MS,
    );
    if (persisted && typeof setInterval === 'function') {
      leaseTimer = setInterval(() => {
        if (!persisted || pageUnloading) { stopLease(); return; }
        updatePersistedReadyAt(storageKey, id, Date.now() + UNDO_LEASE_MS);
      }, UNDO_LEASE_RENEW_MS);
      leaseTimer.unref?.();
    }
  }

  const releaseLeaseForUnload = () => {
    stopLease();
    if (persisted) {
      updatePersistedReadyAt(storageKey, id, 0);
    }
  };
  const clearPersisted = () => {
    stopLease();
    if (persisted) {
      removePersistedItem(storageKey, id, 'item');
      persisted = false;
    }
  };

  const runCommit = (meta = {}) => {
    if (state !== 'pending') return Promise.resolve(false);
    state = 'committed';
    if (nodeTimer) { clearTimeout(nodeTimer); nodeTimer = 0; }
    if (activeUndo === handle) activeUndo = null;
    if (typeof document !== 'undefined' && toastId) {
      hideToast('flush', toastId, { flushDeferred: !meta.replacing });
    }
    if (typeof commit !== 'function') {
      clearPersisted();
      return Promise.resolve(true);
    }
    const unloadingNow = !!(meta.unloading || pageUnloading);
    if (unloadingNow) releaseLeaseForUnload();
    // Skip only when we can confirm storage is accessible and another drain already removed our key;
    // storage SecurityError/unavailability must never trick flush() into skipping commit().
    const presence = persisted && lockKey ? readPersistedPresence(storageKey, id) : 'unavailable';
    if (persisted && lockKey && (inFlightUndoIds.has(lockKey) || presence === 'missing')) {
      stopLease();
      persisted = false;
      return Promise.resolve(true);
    }
    const startEpoch = unloadEpoch;
    const flight = { releaseLeaseForUnload };
    inFlightUndos.add(flight);
    if (lockKey) inFlightUndoIds.add(lockKey);
    const releaseFlight = () => {
      inFlightUndos.delete(flight);
      if (lockKey) inFlightUndoIds.delete(lockKey);
    };
    const rollback = (error) => {
      if (stillCurrent && !stillCurrent()) return false;
      try {
        if (typeof undo === 'function') undo(snapshot, error);
      } finally {
        if (typeof document !== 'undefined' && errorMessage) {
          toast(typeof errorMessage === 'function' ? errorMessage(error) : errorMessage, {
            duration: 5000,
            preserveUndo: true,
          });
        }
      }
      return false;
    };
    const onFail = (error) => {
      releaseFlight();
      stopLease();
      if (meta.unloading || pageUnloading || unloadEpoch !== startEpoch) {
        if (storageKey || !stillCurrent) return false;
        if (pageUnloading) {
          window.addEventListener('pageshow', () => rollback(error), { once: true });
          return false;
        }
      }
      clearPersisted();
      return rollback(error);
    };
    let result;
    try {
      result = commit(snapshot, { id, unloading: unloadingNow });
    } catch (error) {
      return Promise.resolve(onFail(error));
    }
    return Promise.resolve(result)
      .then(() => { releaseFlight(); clearPersisted(); return true; })
      .catch(onFail);
  };

  const runUndo = (mode) => {
    if (state !== 'pending') return false;
    const replayed = persisted && readPersistedPresence(storageKey, id) === 'missing';
    state = replayed ? 'committed' : 'undone';
    if (nodeTimer) { clearTimeout(nodeTimer); nodeTimer = 0; }
    if (activeUndo === handle) activeUndo = null;
    if (replayed) stopLease(); else clearPersisted();
    if (typeof document !== 'undefined' && toastId) hideToast('action', toastId, { flushDeferred: replayed });
    if (replayed) return false;
    if (typeof undo === 'function') undo(snapshot);
    if (typeof document !== 'undefined' && undoneMessage && mode !== silentReset) toast(undoneMessage, { duration: 2400 });
    else if (typeof document !== 'undefined' && !activeToast) flushDeferredToast();
    return true;
  };

  const handle = {
    get state() { return state; },
    undo: runUndo,
    flush: runCommit,
  };
  activeUndo = handle;

  if (typeof document !== 'undefined') {
    toastId = toast(message, {
      duration: delay,
      isUndo: true,
      action: { label: undoLabel, run: runUndo },
      onDismiss: (reason) => {
        if (reason !== 'action' && reason !== 'flush') runCommit();
      },
    });
  } else {
    nodeTimer = setTimeout(() => runCommit(), delay);
  }

  return handle;
}

/**
 * Wires a keyboard-first command palette (`dialog.ds-cmd`) with live filtering, arrow navigation, Enter execution,
 * and Escape focus restoration. `items` may be an array or a function returning context-aware items on each open:
 * `{ label, id?, group?, keywords?, shortcut?, hint?, run }`. Items that arrive while it is open: `refresh()` reads
 * `items` again and leaves the chosen row chosen and where it was. A function that returns new objects needs an `id` on
 * each for that; a row that is gone gives way to the first.
 */
export function commandPalette({
  dialog: existingDialog,
  items = [],
  placeholder = 'Search commands or pages…',
  emptyText = 'No matching commands',
  shortcut = 'mod+k',
  trigger,
} = {}) {
  const idBase = `ds-cmd-${Math.random().toString(36).slice(2, 8)}`;
  const d = existingDialog || document.createElement('dialog');
  d.classList.add('ds-cmd');
  d.setAttribute('aria-label', placeholder);

  let input = d.querySelector('.ds-cmd__input');
  let listEl = d.querySelector('.ds-cmd__list');
  if (!input || !listEl) {
    d.replaceChildren();
    const head = document.createElement('div');
    head.className = 'ds-cmd__head';
    head.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
    input = document.createElement('input');
    input.type = 'search';
    input.className = 'ds-cmd__input';
    input.placeholder = placeholder;
    input.setAttribute('aria-label', placeholder);
    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', `${idBase}-list`);
    const esc = document.createElement('kbd');
    esc.className = 'ds-kbd ds-kbd--desktop';
    esc.textContent = 'Esc';
    head.append(input, esc);
    listEl = document.createElement('div');
    listEl.id = `${idBase}-list`;
    listEl.className = 'ds-cmd__list';
    listEl.setAttribute('role', 'listbox');
    d.append(head, listEl);
    if (!d.isConnected) document.body.append(d);
  } else {
    if (!listEl.id) listEl.id = `${idBase}-list`;
    if (!input.getAttribute('aria-label')) input.setAttribute('aria-label', placeholder);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', listEl.id);
    listEl.setAttribute('role', 'listbox');
  }

  seeOut(d);
  let back = null;
  let visible = [];
  let active = 0;
  let destroyed = false;

  // Rows slide under a still mouse while scrolling, filtering or opening. Browsers report that as entering a row, and
  // Safari as moving too, so only a new place counts.
  let mouse;
  const mouseMoved = (e) => {
    const was = mouse;
    mouse = `${e.screenX},${e.screenY}`;
    return was === undefined ? !!(e.movementX || e.movementY) : was !== mouse;
  };

  const resolveItems = () => (typeof items === 'function' ? items() : items) || [];

  const updateActive = (next) => {
    if (destroyed) return;
    const btns = [...listEl.querySelectorAll('.ds-cmd__item')];
    if (!btns.length) {
      active = 0;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    active = ((next % btns.length) + btns.length) % btns.length;
    btns.forEach((b, idx) => {
      const sel = idx === active;
      b.setAttribute('aria-selected', sel ? 'true' : 'false');
      if (sel) {
        input.setAttribute('aria-activedescendant', b.id);
        b.scrollIntoView?.({ block: 'nearest' });
      }
    });
  };

  const close = () => {
    if (!d.open) return;
    if (document.activeElement && d.contains(document.activeElement)) {
      document.activeElement.blur?.();
    }
    d.close();
    if (back?.isConnected && back !== document.body && back !== document.documentElement && !d.contains(back)) {
      back.focus?.({ preventScroll: true });
    }
    back = null;
  };

  const runItem = (item) => {
    if (destroyed) return;
    close();
    item?.run?.();
  };

  const render = () => {
    if (destroyed) return;
    const q = input.value.trim().toLowerCase();
    const all = resolveItems();
    visible = q
      ? all.filter((it) => `${it.label || ''} ${it.group || ''} ${it.keywords || ''}`.toLowerCase().includes(q))
      : all.slice();
    listEl.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement('div');
      empty.className = 'ds-cmd__empty';
      empty.setAttribute('role', 'status');
      empty.setAttribute('aria-live', 'polite');
      empty.textContent = emptyText;
      listEl.append(empty);
      input.removeAttribute('aria-activedescendant');
      return;
    }
    let lastGroup = null;
    visible.forEach((it, idx) => {
      if (it.group && it.group !== lastGroup) {
        lastGroup = it.group;
        const g = document.createElement('div');
        g.className = 'ds-cmd__group';
        g.textContent = it.group;
        listEl.append(g);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.tabIndex = -1;
      btn.id = `${idBase}-opt-${idx}`;
      btn.className = 'ds-cmd__item';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
      const label = document.createElement('span');
      label.textContent = it.label;
      btn.append(label);
      if (it.shortcut || it.hint) {
        const meta = document.createElement('span');
        meta.className = 'ds-cmd__meta';
        if (it.hint) {
          const h = document.createElement('span');
          h.textContent = it.hint;
          meta.append(h);
        }
        if (it.shortcut) {
          const k = document.createElement('kbd');
          k.className = 'ds-kbd ds-kbd--desktop';
          k.textContent = it.shortcut;
          meta.append(k);
        }
        btn.append(meta);
      }
      btn.addEventListener('pointermove', (e) => { if (mouseMoved(e) && idx !== active) updateActive(idx); });
      btn.addEventListener('click', () => runItem(it));
      listEl.append(btn);
    });
    updateActive(0);
  };

  const refresh = () => {
    if (!d.open) return;   // on its way out it keeps what it showed; opening reads `items` anyway
    const was = visible[active];
    const place = () => listEl.querySelector('[aria-selected="true"]')?.offsetTop - listEl.scrollTop;
    const before = place();
    render();
    const at = was ? visible.findIndex((it) => it === was || (it.id != null && it.id === was.id)) : -1;
    if (at < 0) return;
    updateActive(at);
    listEl.scrollTop += place() - before;
  };

  const open = (from) => {
    if (destroyed) return;
    if (d.open) { input.focus({ preventScroll: true }); return; }
    back = from || document.activeElement;
    input.value = '';
    mouse = undefined;
    render();
    d.showModal();
    input.focus({ preventScroll: true });
  };

  const toggle = (from) => { if (destroyed) return; if (d.open) close(); else open(from); };

  const onInput = () => render();
  const onInputKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); updateActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); updateActive(active - 1); }
    else if (e.key === 'Home') { e.preventDefault(); updateActive(0); }
    else if (e.key === 'End') { e.preventDefault(); updateActive(visible.length - 1); }
    else if (e.key === 'Enter' && visible[active]) { e.preventDefault(); runItem(visible[active]); }
  };
  const onCancel = (e) => { e.preventDefault(); close(); };
  const onDialogClick = (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  };

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onInputKey);
  d.addEventListener('cancel', onCancel);
  d.addEventListener('click', onDialogClick);

  const cleanups = [
    () => input.removeEventListener('input', onInput),
    () => input.removeEventListener('keydown', onInputKey),
    () => d.removeEventListener('cancel', onCancel),
    () => d.removeEventListener('click', onDialogClick),
  ];
  if (shortcut) {
    cleanups.push(shortcuts({ [shortcut]: { allowInInput: true, run: () => toggle() } }));
  }
  const triggers = trigger ? (Array.isArray(trigger) ? trigger : [trigger]) : [];
  triggers.forEach((t) => {
    const onClick = () => open(t);
    t.addEventListener('click', onClick);
    cleanups.push(() => t.removeEventListener('click', onClick));
  });

  return {
    dialog: d,
    open,
    toggle,
    close,
    refresh,
    destroy: () => {
      destroyed = true;
      close();
      cleanups.forEach((fn) => fn());
      listEl.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      if (!existingDialog && d.isConnected) d.remove();
    },
  };
}

// ---------- craft micro-interactions (Ref-05) ----------

/**
 * Swaps short label/status text in place with a crisp 2-3px micro-blur cross-dissolve (default 180ms).
 * Generational lock captures the live visual frame before cancelling so mid-flight interruptions hand off
 * seamlessly without jumping back to opacity 1 or reverting to stale text. Records `data-ds-swap-target`
 * synchronously so actions like `ds.copy` read the latest value even mid-animation.
 */
export async function swapText(el, nextText, { duration } = {}) {
  if (!el) return false;
  const target = String(nextText);
  if (el.textContent === target && !el._dsSwapPending) return false;
  const seq = (el._dsSwapSeq || 0) + 1;
  el._dsSwapSeq = seq;
  el._dsSwapPending = true;
  el.dataset.dsSwapTarget = target;

  // Snapshot live interpolated visual state before cancelling an active animation for smooth mid-flight handoff.
  let startOpacity = 1;
  let startFilter = 'blur(0px)';
  let startTransform = 'translateY(0px)';
  if (el._dsSwapAnim && typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(el);
    const op = parseFloat(cs.opacity);
    if (Number.isFinite(op)) startOpacity = op;
    if (cs.filter && cs.filter !== 'none') startFilter = cs.filter;
    if (cs.transform && cs.transform !== 'none') startTransform = cs.transform;
  }
  try { el._dsSwapAnim?.cancel?.(); } catch { /* ignore */ }
  el._dsSwapAnim = null;

  if (reduce() || typeof el.animate !== 'function') {
    el.textContent = target;
    delete el.dataset.dsSwapTarget;
    el._dsSwapPending = false;
    if (typeof el.animate === 'function') {
      try {
        el._dsSwapAnim = el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 150, easing: 'ease-in-out' });
      } catch { /* ignore */ }
    }
    return true;
  }

  const totalBase = duration ?? 180;
  const scale = msVar(el, '--motion-scale', 1);
  const outMs = Math.max(30, Math.round(totalBase * 0.39 * scale));
  const inMs = Math.max(50, Math.round(totalBase * 0.61 * scale));

  try {
    const outAnim = el.animate(
      [
        { opacity: startOpacity, filter: startFilter, transform: startTransform },
        { opacity: 0, filter: 'blur(2.5px)', transform: 'translateY(-4px)' },
      ],
      { duration: outMs, easing: 'ease-in', fill: 'forwards' },
    );
    el._dsSwapAnim = outAnim;
    await outAnim.finished.catch(() => {});
  } catch { /* ignore */ }

  if (el._dsSwapSeq !== seq) return false;
  el.textContent = target;

  try {
    const inAnim = el.animate(
      [
        { opacity: 0, filter: 'blur(2.5px)', transform: 'translateY(4px)' },
        { opacity: 1, filter: 'blur(0px)', transform: 'translateY(0)' },
      ],
      { duration: inMs, easing: EASE_OUT, fill: 'both' },
    );
    el._dsSwapAnim = inAnim;
    await inAnim.finished.catch(() => {});
    if (el._dsSwapSeq === seq) inAnim.cancel?.();
  } catch { /* ignore */ }

  if (el._dsSwapSeq === seq) {
    delete el.dataset.dsSwapTarget;
    el._dsSwapPending = false;
    el._dsSwapAnim = null;
  }
  return true;
}

/**
 * In-place button state morph: idle -> busy -> done / error without layout jumps or focus loss: the width eases between
 * labels and the label swaps with a micro-blur. Busy keeps keyboard focus via aria-busy + aria-disabled + a capture guard
 * instead of native disabled.
 */
export function morphButton(btn, { state = 'idle', label, disabled } = {}) {
  if (!btn) return null;
  btn.classList.add('ds-btn--morph');
  if (!btn._dsMorphGuard) {
    const guard = (e) => {
      if (btn.dataset.state === 'busy' || btn.getAttribute('aria-disabled') === 'true') {
        if (e.type === 'click' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }
    };
    btn.addEventListener('click', guard, true);
    btn.addEventListener('keydown', guard, true);
    btn._dsMorphGuard = guard;
  }
  let indicator = btn.querySelector(':scope > .ds-btn__indicator');
  let labelEl = btn.querySelector(':scope > .ds-btn__label');
  if (!labelEl) {
    const existingSpan = findAdoptableLabelSpan(btn);
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'ds-btn__indicator';
      indicator.setAttribute('aria-hidden', 'true');
      btn.prepend(indicator);
    }
    if (existingSpan) {
      existingSpan.classList.add('ds-btn__label', 'ds-blur-swap');
      labelEl = existingSpan;
      for (const node of [...btn.childNodes]) {
        if (node.nodeType === 3 && !node.nodeValue.trim()) node.remove();
      }
    } else {
      let initial = '';
      const textNodes = [];
      for (const node of btn.childNodes) {
        if (node.nodeType === 3) {
          initial += node.nodeValue || '';
          textNodes.push(node);
        }
      }
      for (const node of textNodes) node.remove();
      labelEl = document.createElement('span');
      labelEl.className = 'ds-btn__label ds-blur-swap';
      labelEl.textContent = initial.trim();
      btn.append(labelEl);
    }
  } else if (!indicator) {
    indicator = document.createElement('span');
    indicator.className = 'ds-btn__indicator';
    indicator.setAttribute('aria-hidden', 'true');
    btn.prepend(indicator);
  }
  const nextLabel = label !== undefined ? String(label) : null;
  const widthFrom = nextLabel !== null && nextLabel !== (labelEl.dataset.dsSwapTarget ?? labelEl.textContent);
  if (widthFrom) {
    // Capture current visual width, cancel any in-flight width animation so we measure the true target width, then ease into it.
    const from = btn.getBoundingClientRect().width;
    try { btn._dsWidthAnim?.cancel(); } catch { /* ignore */ }
    btn._dsWidthAnim = null;
    btn.dataset.state = state;
    const prevText = labelEl.textContent;
    labelEl.textContent = nextLabel;
    const to = btn.getBoundingClientRect().width;
    labelEl.textContent = prevText;
    if (!reduce() && typeof btn.animate === 'function' && from && to && Math.abs(to - from) >= 1) {
      btn._dsWidthAnim = btn.animate([{ width: `${from}px` }, { width: `${to}px` }], {
        duration: msVar(btn, '--ds-quick', 360),
        easing: springEase('quick'),
      });
    }
  }
  btn.dataset.state = state;
  if (state === 'busy') {
    btn.setAttribute('aria-busy', 'true');
    btn.setAttribute('aria-disabled', 'true');
    // Keep keyboard focus on the button while busy instead of dropping focus to BODY via native disabled.
    if ('disabled' in btn && disabled === undefined) btn.disabled = false;
  } else {
    btn.removeAttribute('aria-busy');
    if (disabled === true) {
      btn.setAttribute('aria-disabled', 'true');
      if ('disabled' in btn && state !== 'done') btn.disabled = true;
      else if ('disabled' in btn) btn.disabled = false;
    } else {
      btn.removeAttribute('aria-disabled');
      if ('disabled' in btn) btn.disabled = false;
    }
  }
  if (nextLabel !== null) swapText(labelEl, nextLabel);
  if (state === 'error') shake(btn);
  return { state, label: nextLabel ?? labelEl.textContent };
}

/*DS-MORE-START*/
/**
 * Toggles an in-place API secret (.ds-secret-mask) between plaintext and a middle folded into dots. The first call splits
 * the middle into chars that collapse from the centre outwards (12ms apart), so prefix and suffix never jump.
 */
export function toggleSecretMask(el, revealed) {
  if (!el) return false;
  const next = revealed === undefined ? el.dataset.revealed !== 'true' : Boolean(revealed);
  const raw = el.querySelector('.ds-secret-mask__raw');
  const dots = el.querySelector('.ds-secret-mask__dots');
  if (raw && !raw.dataset.split) {
    const inner = raw.firstElementChild || raw;
    const text = inner.textContent || '';
    const mid = (text.length - 1) / 2;
    const chars = [...text].map((c, i) => {
      const s = document.createElement('span');
      s.className = 'ds-secret-mask__c';
      s.textContent = c;
      s.style.setProperty('--cd', `${Math.round(Math.abs(i - mid) * 12)}ms`);
      return s;
    });
    inner.replaceChildren(...chars);
    raw.dataset.split = 'true';
  }
  el.dataset.revealed = String(next);
  if (raw) {
    if (next) raw.removeAttribute('aria-hidden');
    else raw.setAttribute('aria-hidden', 'true');
  }
  if (dots) {
    if (next) dots.setAttribute('aria-hidden', 'true');
    else {
      dots.removeAttribute('aria-hidden');
      if (!dots.getAttribute('aria-label')) dots.setAttribute('aria-label', 'Hidden');
    }
  }
  return next;
}
/*DS-MORE-END*/

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

/**
 * Status ring (.ds-check-ring): 'todo' dashed circle, 'busy' green arc that grows while it spins, 'done' filled disc with
 * a drawn tick. Builds its SVG once; returns the state.
 */
export function checkRing(el, state) {
  if (!el) return null;
  el.classList.add('ds-check-ring');
  if (!el.querySelector(':scope > svg')) {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
    svg.append(
      svgEl('circle', { class: 'ds-check-ring__dash', cx: 12, cy: 12, r: 10.2 }),
      svgEl('circle', { class: 'ds-check-ring__arc', cx: 12, cy: 12, r: 10.2, pathLength: 100 }),
      svgEl('circle', { class: 'ds-check-ring__disc', cx: 12, cy: 12, r: 11.2 }),
      svgEl('path', { class: 'ds-check-ring__tick', d: 'M7.6 12.4l3 3 5.9-6.2', pathLength: 20 }),
    );
    el.replaceChildren(svg);
  }
  if (state) el.dataset.state = state;
  else if (!el.dataset.state) el.dataset.state = 'todo';
  return el.dataset.state;
}

/**
 * Segmented progress ring (.ds-ring): N arcs with real gaps; finished arcs draw in green; at N/N the gaps close and the
 * ring turns into a filled check. Writes per-arc --len / --off / --full / --off-full for the CSS.
 */
export function progressRing(el, { value = 0, total = 1 } = {}) {
  if (!el) return { value: 0, total: 1, complete: false };
  const t = Math.max(1, Math.round(Number(total) || 1));
  const v = Math.max(0, Math.min(t, Math.round(Number(value) || 0)));
  el.classList.add('ds-ring');

  if (el.dataset.total !== String(t) || !el.querySelector('svg .ds-ring__seg')) {
    const svg = svgEl('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true', focusable: 'false' });
    const r = 17;
    const c = 2 * Math.PI * r;
    const step = c / t;
    const gap = t > 1 ? Math.min(7.2, step * 0.36) : 0;
    const len = Math.max(0.5, step - gap);
    for (let i = 0; i < t; i += 1) {
      for (const cls of ['ds-ring__track', 'ds-ring__seg']) {
        const arc = svgEl('circle', { class: cls, cx: 20, cy: 20, r });
        arc.style.setProperty('--len', len.toFixed(2));
        arc.style.setProperty('--off', (-(i * step + gap / 2)).toFixed(2));
        arc.style.setProperty('--full', (step + 0.02).toFixed(2));
        arc.style.setProperty('--off-full', (-(i * step)).toFixed(2));
        svg.append(arc);
      }
    }
    const check = document.createElement('span');
    check.className = 'ds-ring__check';
    check.setAttribute('aria-hidden', 'true');
    const tick = svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    tick.append(svgEl('path', { d: 'M5 12.5l4.5 4.5L19 7.5', pathLength: 24 }));
    check.append(tick);
    el.replaceChildren(svg, check);
    el.dataset.total = String(t);
  }

  el.querySelectorAll('.ds-ring__seg').forEach((seg, idx) => { seg.dataset.filled = idx < v ? 'true' : 'false'; });
  const complete = v >= t;
  el.dataset.value = String(v);
  el.dataset.complete = String(complete);
  el.setAttribute('role', 'progressbar');
  el.setAttribute('aria-valuemin', '0');
  el.setAttribute('aria-valuemax', String(t));
  el.setAttribute('aria-valuenow', String(v));
  return { value: v, total: t, complete };
}

/*DS-MORE-START*/
/**
 * Dispatches one small particle from `fromEl` to `toEl` along a soft arc (causal completion feedback). `at: [fx, fy]` lands
 * it on a point of the target box (e.g. the arc a ring is about to fill) instead of its centre. No-op under reduced motion.
 */
export async function flyDot(fromEl, toEl, { color = 'var(--craft-green, var(--color-success))', duration = 460, size = 8, at } = {}) {
  if (reduce() || !fromEl || !toEl || typeof document === 'undefined' || !document.body) return false;
  const a = fromEl.getBoundingClientRect?.();
  const b = toEl.getBoundingClientRect?.();
  if (!a || !b || (!a.width && !a.height) || (!b.width && !b.height)) return false;
  const x0 = a.left + a.width / 2;
  const y0 = a.top + a.height / 2;
  const x1 = b.left + b.width * (at ? at[0] : 0.5);
  const y1 = b.top + b.height * (at ? at[1] : 0.5);
  const cx = (x0 + x1) / 2 - Math.min(60, Math.abs(x1 - x0) * 0.12);
  const cy = Math.min(y0, y1) - Math.min(56, Math.max(18, Math.hypot(x1 - x0, y1 - y0) * 0.2));

  const dot = document.createElement('span');
  dot.setAttribute('aria-hidden', 'true');
  dot.style.cssText = `position:fixed;top:0;left:0;width:${size}px;height:${size}px;margin:${-size / 2}px 0 0 ${-size / 2}px;border-radius:50%;pointer-events:none;z-index:9999;background:${color};will-change:transform,opacity;`;
  document.body.append(dot);
  if (typeof dot.animate !== 'function') { dot.remove(); return false; }

  const steps = 10;
  const frames = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    const x = inv * inv * x0 + 2 * inv * t * cx + t * t * x1;
    const y = inv * inv * y0 + 2 * inv * t * cy + t * t * y1;
    const sc = i === 0 ? 1.4 : i === steps ? 0.6 : 1;
    frames.push({ transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${sc})`, opacity: i === steps ? 0 : 1 });
  }
  const scale = typeof getComputedStyle === 'function' ? msVar(document.documentElement, '--motion-scale', 1) : 1;
  try {
    const anim = dot.animate(frames, { duration: Math.max(200, Math.round(duration * scale)), easing: 'cubic-bezier(0.45, 0.05, 0.25, 1)' });
    await anim.finished.catch(() => {});
  } finally {
    dot.remove();
  }
  return true;
}
/*DS-MORE-END*/

const glideState = new WeakMap();
/**
 * Shared gliding highlight (.ds-glide): moves one layer onto `target` and keeps tracking it for `follow` ms, so it stays
 * glued to a row that is itself growing, collapsing or sliding. Pass `null` to fade it out. Reduced motion: it snaps.
 */
export function glide(layer, target, { duration, follow = 760 } = {}) {
  if (!layer) return null;
  const host = layer.offsetParent || layer.parentElement;
  const st = glideState.get(layer) || { raf: 0, box: null };
  glideState.set(layer, st);
  cancelAnimationFrame(st.raf);
  if (!target || !host) {
    layer.dataset.visible = 'false';
    st.box = null;
    return null;
  }
  const read = () => {
    const h = host.getBoundingClientRect();
    const r = target.getBoundingClientRect();
    return { x: r.left - h.left - host.clientLeft + host.scrollLeft, y: r.top - h.top - host.clientTop + host.scrollTop, w: r.width, h: r.height };
  };
  const paint = (b) => {
    layer.style.transform = `translate(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px)`;
    layer.style.width = `${b.w.toFixed(2)}px`;
    layer.style.height = `${b.h.toFixed(2)}px`;
    st.box = b;
  };
  const dur = duration ?? msVar(layer, '--ds-standard', 510);
  const start = st.box;
  const snap = reduce() || !start || layer.dataset.visible !== 'true';
  layer.dataset.visible = 'true';
  const t0 = performance.now();
  const tick = (now) => {
    const live = read();
    const p = snap ? 1 : Math.min(1, (now - t0) / dur);
    if (p >= 1) paint(live);
    else {
      const e = springAt(p);
      paint({ x: start.x + (live.x - start.x) * e, y: start.y + (live.y - start.y) * e, w: start.w + (live.w - start.w) * e, h: start.h + (live.h - start.h) * e });
    }
    if (now - t0 < dur + follow) st.raf = requestAnimationFrame(tick);
  };
  tick(t0);
  return { sync: () => paint(read()) };
}

const flipRuns = new WeakMap();
const flipSeq = new WeakMap();
const flipAborts = new WeakMap();

function parseCornerRadius(raw, boxW, boxH) {
  const tokens = String(raw || '0px').trim().split(/\s+/);
  const parseAxis = (tok, ref) => {
    if (!tok) return 0;
    const v = parseFloat(tok) || 0;
    return tok.endsWith('%') ? (v / 100) * ref : v;
  };
  const rx = parseAxis(tokens[0], boxW);
  const ry = tokens.length > 1 ? parseAxis(tokens[1], boxH) : parseAxis(tokens[0], boxH);
  return [Math.max(0, rx), Math.max(0, ry)];
}

function compensatedRadiusKeyframes(el, box, sx, sy) {
  if (typeof getComputedStyle !== 'function') return null;
  const cs = getComputedStyle(el);
  const corners = [
    parseCornerRadius(cs.borderTopLeftRadius, box.width, box.height),
    parseCornerRadius(cs.borderTopRightRadius, box.width, box.height),
    parseCornerRadius(cs.borderBottomRightRadius, box.width, box.height),
    parseCornerRadius(cs.borderBottomLeftRadius, box.width, box.height),
  ];
  // CSS Backgrounds Level 3 §5.5 uniform proportional corner clamping so pills (999px) and circles (50%) stay exact.
  const [tl, tr, br, bl] = corners;
  const ratios = [1];
  if (tl[0] + tr[0] > 0) ratios.push(box.width / (tl[0] + tr[0]));
  if (bl[0] + br[0] > 0) ratios.push(box.width / (bl[0] + br[0]));
  if (tl[1] + bl[1] > 0) ratios.push(box.height / (tl[1] + bl[1]));
  if (tr[1] + br[1] > 0) ratios.push(box.height / (tr[1] + br[1]));
  const f = Math.min(...ratios);
  const fmt = (n) => `${Number(n.toFixed(2))}px`;
  const endX = [];
  const endY = [];
  const startX = [];
  const startY = [];
  let anyRadius = false;
  for (const [rawX, rawY] of corners) {
    const rx = rawX * f;
    const ry = rawY * f;
    if (rx > 0.1 || ry > 0.1) anyRadius = true;
    endX.push(fmt(rx));
    endY.push(fmt(ry));
    startX.push(fmt(rx > 0.1 ? rx / sx : 0));
    startY.push(fmt(ry > 0.1 ? ry / sy : 0));
  }
  if (!anyRadius) return null;
  return {
    start: `${startX.join(' ')} / ${startY.join(' ')}`,
    end: `${endX.join(' ')} / ${endY.join(' ')}`,
  };
}

function directFlipKeepChildren(el, targetSet) {
  const found = el.querySelectorAll('[data-ds-flip-keep]');
  const out = [];
  for (const child of found) {
    let nested = false;
    let cur = child.parentElement;
    while (cur && cur !== el) {
      if (cur.hasAttribute('data-ds-flip-keep') || targetSet.has(cur)) {
        nested = true;
        break;
      }
      cur = cur.parentElement;
    }
    if (!nested) out.push(child);
  }
  return out;
}

/**
 * FLIP: records where `targets` are, runs `mutate({ signal })` (sync or async), then animates each one from its old box to
 * its new one with the standard spring. Interruptible: a second flip cancels the prior run's signal and skips animations for
 * any element claimed by a newer flip. When `scale && scaleCorrect`, compensates 4-corner border-radius (clamped for pills)
 * and inverse-scales direct `[data-ds-flip-keep]` children so text and corners never distort.
 */
export async function flip(targets, mutate, { duration, easing, scale = true, scaleCorrect = true, stagger = 0 } = {}) {
  const els = [...(targets || [])].filter(Boolean);
  const targetSet = new Set(els);
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const first = new Map();
  const tokens = new Map();
  for (const el of els) {
    first.set(el, el.getBoundingClientRect());
    try { flipAborts.get(el)?.abort(); } catch { /* ignore */ }
    if (ac) flipAborts.set(el, ac);
    const nextSeq = (flipSeq.get(el) || 0) + 1;
    flipSeq.set(el, nextSeq);
    tokens.set(el, nextSeq);
  }
  for (const el of els) {
    const prevAnims = flipRuns.get(el);
    if (Array.isArray(prevAnims)) {
      for (const a of prevAnims) { try { a.cancel(); } catch { /* ignore */ } }
    } else if (prevAnims) {
      try { prevAnims.cancel(); } catch { /* ignore */ }
    }
    flipRuns.delete(el);
  }
  try {
    await mutate?.({ signal: ac?.signal });
  } catch (err) {
    if (ac?.signal.aborted && err?.name === 'AbortError') return false;
    throw err;
  }
  if (ac?.signal.aborted) return false;
  if (reduce() || typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false;
  const dur = duration ?? msVar(document.documentElement, '--ds-standard', 510);
  const ease = easing ?? springEase('standard');
  const runs = [];
  els.forEach((el, i) => {
    if (flipSeq.get(el) !== tokens.get(el)) return;
    const a = first.get(el);
    if (!el.isConnected || !a) return;
    const b = el.getBoundingClientRect();
    if (!a.width || !a.height || !b.width || !b.height) return;
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    const sx = scale ? a.width / b.width : 1;
    const sy = scale ? a.height / b.height : 1;
    const scaled = scale && (Math.abs(sx - 1) >= 0.004 || Math.abs(sy - 1) >= 0.004);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && !scaled) return;
    const fromFrame = { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` };
    const toFrame = { transformOrigin: '0 0', transform: 'none' };
    if (scaled && scaleCorrect) {
      const radii = compensatedRadiusKeyframes(el, b, sx, sy);
      if (radii) {
        fromFrame.borderRadius = radii.start;
        toFrame.borderRadius = radii.end;
      }
    }
    const animOpts = { duration: dur, easing: ease, delay: i * stagger, fill: 'backwards' };
    const anim = el.animate([fromFrame, toFrame], animOpts);
    const activeList = [anim];
    runs.push(anim.finished.catch(() => {}));
    if (scaled && scaleCorrect) {
      const invX = 1 / sx;
      const invY = 1 / sy;
      for (const child of directFlipKeepChildren(el, targetSet)) {
        if (typeof child.animate !== 'function') continue;
        try {
          const childAnim = child.animate(
            [
              { transformOrigin: '0 0', transform: `scale(${invX.toFixed(4)}, ${invY.toFixed(4)})` },
              { transformOrigin: '0 0', transform: 'scale(1, 1)' },
            ],
            { ...animOpts, composite: 'add' },
          );
          activeList.push(childAnim);
          runs.push(childAnim.finished.catch(() => {}));
        } catch { /* ignore */ }
      }
    }
    flipRuns.set(el, activeList);
  });
  await Promise.all(runs);
  return true;
}

/** Where each scroller stood when keepAnchor() was done with it, and what it said was left: anything else now, and the reader has scrolled. */
const leftAt = new WeakMap();

/**
 * Hold what someone is reading where it is while the page changes around it (a banner, a new card, another language).
 * `find` names it by id, not by node: it is asked again after `update`, which may rebuild everything. `update` runs once,
 * now, and the difference is scrolled away before the next paint, under reduced motion too, on top of what the browser has
 * already made up. Call it when the data is there, not around the request. Returns the pixels that could not be scrolled
 * away (minus: it now sits higher, plus: lower), or null when `find` has nothing on screen to give, before or after.
 * Browsers scroll by whole pixels, so up to half a pixel is nearly always left. A change that comes in many parts adds those
 * up, unless each call is handed what the last one returned, as `owed`. What was owed for want of room is made up that way as
 * well, but not once the reader has scrolled on since. Without `scroller` it is the window.
 */
export function keepAnchor({ scroller, find, owed = 0 }, update) {
  // `<body>` hands its scrolling to the window, unless the page has cut it off from there.
  const own = (el) => el !== document.body || (getComputedStyle(document.documentElement).overflowY !== 'visible' && getComputedStyle(el).overflowY !== 'visible');
  const box = scroller?.scrollBy && own(scroller) ? scroller : window;
  const top = () => { const el = find(); return el?.getClientRects().length ? el.getBoundingClientRect().top : null; };
  const place = () => (box === window ? scrollY : box.scrollTop);
  if (Math.abs(owed) >= 1) {
    const [stood, said] = leftAt.get(box) ?? [];
    if (stood !== place() || said !== owed) owed = 0;
  }
  const was = top();
  update();
  let off = was === null ? null : top();
  if (off === null) return null;
  const at = was - owed;
  off -= at;
  // Inside something drawn bigger or smaller, a scrolled pixel is not one on screen: each go tells how much it is.
  for (let i = 0, per = 1; i < 4; i++) {
    // To a place, in whole pixels: what `scrollBy` could not do, a part of a pixel or the end of the page, Safari adds to it later.
    const ask = Math.round(off * per);
    if (!ask) break;
    box.scrollTo({ top: place() + ask, behavior: 'instant' });
    const went = off - (top() - at);
    off -= went;
    if (went / ask < 0.01) break;
    per = ask / went;
  }
  leftAt.set(box, [place(), off]);
  return off;
}

/**
 * Pill tabs (.ds-pill-tabs with .ds-pill-tabs__tab buttons, role="tab" or role="radio"): one white pill glides to the
 * chosen option; arrows / Home / End move and choose (focus follows), click chooses. onChange(index, value, tab).
 */
export function pillTabs(root, { onChange, select } = {}) {
  if (!root) return null;
  if (root._dsPillTabs) {
    if (onChange) root._dsPillTabs._setHandler(onChange);
    if (select !== undefined) root._dsPillTabs.select(select, { silent: true });
    return root._dsPillTabs;
  }
  const tabs = [...root.querySelectorAll('.ds-pill-tabs__tab')];
  let thumb = root.querySelector(':scope > .ds-pill-tabs__thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'ds-pill-tabs__thumb';
    thumb.setAttribute('aria-hidden', 'true');
    root.prepend(thumb);
  }
  const attrOf = (tab) => (tab.getAttribute('role') === 'radio' ? 'aria-checked' : 'aria-selected');
  let idx = Math.max(0, tabs.findIndex((tab) => tab.getAttribute(attrOf(tab)) === 'true'));
  let handler = typeof onChange === 'function' ? onChange : null;
  let hasLayout = false;
  let paintGen = 0;
  const paint = ({ instant = false } = {}) => {
    const tab = tabs[idx];
    if (!tab || tab.offsetWidth <= 0) return;
    if (instant || !hasLayout) {
      const gen = ++paintGen;
      delete root.dataset.ready;
      root.style.setProperty('--tx', `${tab.offsetLeft}px`);
      root.style.setProperty('--ty', `${tab.offsetTop}px`);
      root.style.setProperty('--tw', `${tab.offsetWidth}px`);
      root.style.setProperty('--th', `${tab.offsetHeight}px`);
      hasLayout = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (root._dsPillTabs === api && paintGen === gen) root.dataset.ready = 'true';
      }));
      return;
    }
    root.style.setProperty('--tx', `${tab.offsetLeft}px`);
    root.style.setProperty('--ty', `${tab.offsetTop}px`);
    root.style.setProperty('--tw', `${tab.offsetWidth}px`);
    root.style.setProperty('--th', `${tab.offsetHeight}px`);
  };
  const apply = (i, { silent = false, focus = false } = {}) => {
    const n = tabs.length;
    if (!n) return -1;
    const next = ((i % n) + n) % n;
    const changed = next !== idx;
    idx = next;
    if (changed) root.style.removeProperty('--_slide');
    tabs.forEach((tab, k) => {
      tab.setAttribute(attrOf(tab), String(k === idx));
      tab.tabIndex = k === idx ? 0 : -1;
    });
    paint();
    if (focus) tabs[idx].focus({ preventScroll: true });
    if (changed && !silent) handler?.(idx, tabs[idx].dataset.value ?? tabs[idx].textContent.trim(), tabs[idx]);
    return idx;
  };
  const onClick = (e) => {
    const tab = e.target.closest?.('.ds-pill-tabs__tab');
    if (!tab || !root.contains(tab)) return;
    const k = tabs.indexOf(tab);
    if (k >= 0) apply(k);
  };
  const onKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const k = tabs.indexOf(e.target.closest?.('.ds-pill-tabs__tab'));
    if (k < 0) return;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = k + 1;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = k - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    e.preventDefault();
    apply(next, { focus: true });
  };
  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKey);
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    // A new size puts the pill straight on its tab. While it slides to a new choice it goes on to where that tab is now, in the time left.
    ro = new ResizeObserver(() => {
      const left = Math.max(0, ...thumb.getAnimations().map((a) => a.effect.getComputedTiming().endTime - (Number(a.currentTime) || 0)));
      if (left) root.style.setProperty('--_slide', `${left}ms`);
      paint({ instant: !left });
    });
    ro.observe(root);
  }
  const api = {
    select: (i, opts) => apply(i, opts),
    get: () => idx,
    value: () => tabs[idx]?.dataset.value ?? tabs[idx]?.textContent.trim(),
    sync: (opts) => paint(opts),
    _setHandler: (fn) => { handler = typeof fn === 'function' ? fn : null; },
    destroy: () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKey);
      ro?.disconnect();
      delete root.dataset.ready;
      delete root._dsPillTabs;
    },
  };
  root._dsPillTabs = api;
  apply(select ?? idx, { silent: true });
  return api;
}

/*DS-MORE-START*/
/**
 * Wires a 6-slot (or N-slot) OTP input (.ds-otp) with typing, paste, backspace, arrow navigation, one focus ring that slides
 * between slots (.ds-otp__caret), a blur-in for each typed digit, the 40ms staggered verification wave, generational
 * stale-result protection, ok / error states, and seal(label): the slots fill, close their gaps and merge into one pill.
 */
export function otp(root, { onComplete, onChange } = {}) {
  if (!root) return null;
  if (root._dsOtp) return root._dsOtp;
  const slots = [...root.querySelectorAll('.ds-otp__slot')];
  const slotsWrap = root.querySelector('.ds-otp__slots') || root;
  const msgEl = root.querySelector('.ds-otp__msg');
  const caret = root.querySelector('.ds-otp__caret');
  slots.forEach((slot, i) => slot.style.setProperty('--i', String(i)));

  let verifySeq = 0;
  let destroyed = false;
  const getValue = () => slots.map((s) => s.value || '').join('');
  const placeCaret = (slot) => {
    if (!caret || !slot) return;
    caret.style.setProperty('--caret-x', `${slot.offsetLeft}px`);
    caret.style.setProperty('--caret-w', `${slot.offsetWidth}px`);
    slotsWrap.toggleAttribute('data-focus-filled', Boolean(slot.value));
  };
  const invalidate = () => {
    if (destroyed) return verifySeq;
    verifySeq += 1;
    if (root.dataset.state === 'verifying' || root.dataset.state === 'error' || root.dataset.state === 'ok') {
      root.dataset.state = 'idle';
      if (msgEl) msgEl.textContent = '';
      slots.forEach((s) => s.removeAttribute('aria-invalid'));
    }
    return verifySeq;
  };
  const setResult = (state, message = '', { seq, expectedValue } = {}) => {
    if (destroyed) return false;
    if (seq !== undefined && seq !== verifySeq) return false;
    if (expectedValue !== undefined && getValue() !== String(expectedValue)) return false;
    if (state === 'ok' && (slots.length === 0 || getValue().length !== slots.length || !slots.every((s) => /^\d$/.test(s.value)))) {
      return false;
    }
    root.dataset.state = state;
    if (msgEl) msgEl.textContent = message;
    slots.forEach((s) => {
      if (state === 'error') s.setAttribute('aria-invalid', 'true');
      else s.removeAttribute('aria-invalid');
    });
    if (state === 'error') shake(slotsWrap);
    return true;
  };
  const wave = () => {
    if (destroyed) return false;
    delete root.dataset.state;
    void root.offsetWidth;
    root.dataset.state = 'verifying';
    return true;
  };
  const typed = (slot) => {
    if (!slot.value || reduce()) return;
    slot.classList.remove('is-typed');
    void slot.offsetWidth;
    slot.classList.add('is-typed');
  };
  const emit = () => {
    if (destroyed) return;
    const seq = ++verifySeq;
    const val = getValue();
    onChange?.(val, { seq });
    if (slots.length > 0 && val.length === slots.length && slots.every((s) => /^\d$/.test(s.value))) {
      onComplete?.(val, { seq, isCurrent: () => !destroyed && seq === verifySeq && getValue() === val });
    }
  };
  const unseal = () => {
    if (root.dataset.sealed !== 'true') return;
    delete root.dataset.sealed;
    slots.forEach((s) => { s.readOnly = false; s.removeAttribute('tabindex'); });
  };
  const setValue = (str, { silent = false } = {}) => {
    if (destroyed) return '';
    invalidate();
    unseal();
    const digits = String(str || '').replace(/\D/g, '').slice(0, slots.length);
    let changed = 0;
    slots.forEach((s, i) => {
      const before = s.value;
      s.value = digits[i] || '';
      if (!s.value || s.value === before) return;
      // Stagger only across the digits this call adds: one new digit lands at once, a pasted code ripples in.
      const delay = changed * 45;
      changed += 1;
      if (delay) setTimeout(() => typed(s), delay); else typed(s);
    });
    if (!silent) emit();
    return getValue();
  };
  const clear = ({ focus = false } = {}) => {
    if (destroyed) return;
    verifySeq += 1;
    unseal();
    slots.forEach((s) => { s.value = ''; s.removeAttribute('aria-invalid'); s.classList.remove('is-typed'); });
    root.dataset.state = 'idle';
    if (msgEl) msgEl.textContent = '';
    if (focus) slots[0]?.focus?.({ preventScroll: true });
    onChange?.('', { seq: verifySeq });
  };
  const seal = (label = 'Verified') => {
    if (destroyed) return false;
    let pill = root.querySelector('.ds-otp__seal');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'ds-otp__seal';
      pill.setAttribute('aria-hidden', 'true');
      const tick = svgEl('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      tick.append(svgEl('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
      pill.append(tick, document.createElement('span'));
      slotsWrap.append(pill);
    }
    pill.lastElementChild.textContent = label;
    const hadFocus = slotsWrap.contains(document.activeElement);
    root.dataset.sealed = 'true';
    slotsWrap.removeAttribute('data-focus');
    slots.forEach((s) => { s.readOnly = true; s.tabIndex = -1; });
    if (hadFocus) {
      if (!root.hasAttribute('tabindex')) root.tabIndex = -1;
      root.focus({ preventScroll: true });
    }
    return true;
  };

  const cleanups = [];
  slots.forEach((slot, idx) => {
    const onInput = () => {
      const digits = slot.value.replace(/\D/g, '');
      invalidate();
      if (digits.length > 1) {
        for (let k = 0; k < digits.length && idx + k < slots.length; k += 1) {
          slots[idx + k].value = digits[k];
          typed(slots[idx + k]);
        }
        const nextIdx = Math.min(slots.length - 1, idx + digits.length);
        slots[nextIdx]?.focus?.({ preventScroll: true });
      } else {
        slot.value = digits.slice(-1);
        typed(slot);
        if (slot.value && idx + 1 < slots.length) slots[idx + 1]?.focus?.({ preventScroll: true });
      }
      placeCaret(document.activeElement && slots.includes(document.activeElement) ? document.activeElement : slot);
      emit();
    };
    const onKeyDown = (e) => {
      if (slot.readOnly) return;
      if (e.key === 'Backspace') {
        if (!slot.value && idx > 0) {
          e.preventDefault();
          invalidate();
          slots[idx - 1].value = '';
          slots[idx - 1].focus?.({ preventScroll: true });
          emit();
        } else if (slot.value) {
          invalidate();
        }
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        e.preventDefault();
        slots[idx - 1].focus?.({ preventScroll: true });
      } else if (e.key === 'ArrowRight' && idx + 1 < slots.length) {
        e.preventDefault();
        slots[idx + 1].focus?.({ preventScroll: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        slots[0]?.focus?.({ preventScroll: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        slots[slots.length - 1]?.focus?.({ preventScroll: true });
      }
    };
    const onPaste = (e) => {
      const raw = e.clipboardData?.getData('text') || '';
      const digits = raw.replace(/\D/g, '');
      if (!digits || slot.readOnly) return;
      e.preventDefault();
      invalidate();
      const start = digits.length >= slots.length ? 0 : idx;
      for (let k = 0; k < digits.length && start + k < slots.length; k += 1) {
        slots[start + k].value = digits[k];
        setTimeout(() => typed(slots[start + k]), k * 40);
      }
      const focusIdx = Math.min(slots.length - 1, start + digits.length);
      slots[focusIdx]?.focus?.({ preventScroll: true });
      emit();
    };
    const onFocus = () => {
      if (root.dataset.sealed === 'true') return;
      slotsWrap.dataset.focus = String(idx);
      placeCaret(slot);
      // Select the digit so typing replaces it.
      try { slot.select(); } catch { /* ignore */ }
    };
    const onBlur = (e) => {
      if (e.relatedTarget && slots.includes(e.relatedTarget)) return;
      slotsWrap.removeAttribute('data-focus');
    };
    slot.addEventListener('input', onInput);
    slot.addEventListener('keydown', onKeyDown);
    slot.addEventListener('paste', onPaste);
    slot.addEventListener('focus', onFocus);
    slot.addEventListener('blur', onBlur);
    cleanups.push(() => {
      slot.removeEventListener('input', onInput);
      slot.removeEventListener('keydown', onKeyDown);
      slot.removeEventListener('paste', onPaste);
      slot.removeEventListener('focus', onFocus);
      slot.removeEventListener('blur', onBlur);
    });
  });
  if (typeof ResizeObserver !== 'undefined' && caret) {
    const ro = new ResizeObserver(() => {
      const i = Number(slotsWrap.dataset.focus);
      if (Number.isFinite(i) && slots[i]) placeCaret(slots[i]);
    });
    ro.observe(slotsWrap);
    cleanups.push(() => ro.disconnect());
  }

  const api = {
    getValue,
    getSeq: () => verifySeq,
    setValue,
    clear,
    wave,
    seal,
    setResult,
    destroy: () => {
      destroyed = true;
      verifySeq += 1;
      cleanups.forEach((fn) => fn());
      delete root._dsOtp;
    },
  };
  root._dsOtp = api;
  return api;
}
/*DS-MORE-END*/

/**
 * Shared-frame accordion (.ds-accordion): one rounded stone frame glides and resizes via clip-path around whichever item is
 * open, interruptible mid-flight with full keyboard navigation. Explicit options passed after `init()` update the live
 * controller cleanly. The frame's final height uses the open body padding from --ds-acc-pad.
 */
export function wireAccordion(root, options) {
  if (!root) return null;
  if (root._dsAccordion) {
    if (options && typeof options === 'object') root._dsAccordion._configure(options);
    return root._dsAccordion;
  }
  const cfg = {
    collapsible: Boolean(options?.collapsible),
    onChange: typeof options?.onChange === 'function' ? options.onChange : null,
  };
  let frame = root.querySelector(':scope > .ds-accordion__frame');
  if (!frame) {
    frame = document.createElement('div');
    frame.className = 'ds-accordion__frame';
    frame.setAttribute('aria-hidden', 'true');
    root.prepend(frame);
  }
  const items = [...root.querySelectorAll(':scope > .ds-accordion__item')];
  const triggers = items.map((item) => item.querySelector('.ds-accordion__trigger'));
  let openIdx = items.findIndex((it) => it.dataset.open === 'true');

  const syncFrame = () => {
    if (openIdx < 0 || !items[openIdx]) {
      frame.dataset.visible = 'false';
      return;
    }
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
    const gap = cs ? (parseFloat(cs.rowGap) || parseFloat(cs.gap) || 0) : 0;
    const padTop = cs ? (parseFloat(cs.paddingTop) || 0) : 0;
    const padVar = cs ? parseFloat(cs.getPropertyValue('--ds-acc-pad')) : NaN;
    const finalPad = Number.isFinite(padVar) ? padVar : 12;
    let y = padTop;
    let canProject = true;
    for (let i = 0; i < openIdx; i += 1) {
      const h = triggers[i]?.offsetHeight || 0;
      if (!h) { canProject = false; break; }
      y += h + gap;
    }
    const active = items[openIdx];
    const activeTrig = triggers[openIdx];
    const body = active.querySelector('.ds-accordion__body');
    let top = active.offsetTop || 0;
    let height = active.offsetHeight || 0;
    if (canProject && activeTrig?.offsetHeight) {
      top = y;
      const bodyH = body ? (body.scrollHeight || body.offsetHeight || 0) : 0;
      const bodyCs = body && typeof getComputedStyle === 'function' ? getComputedStyle(body) : null;
      const livePad = bodyCs ? (parseFloat(bodyCs.paddingBottom) || 0) : 0;
      height = activeTrig.offsetHeight + (body ? Math.max(0, bodyH - livePad) + finalPad : 0);
    }
    frame.style.setProperty('--f-top', `${top}px`);
    frame.style.setProperty('--f-bottom-y', `${top + height}px`);
    frame.dataset.visible = 'true';
  };

  const applyOpen = (idx, { silent = false } = {}) => {
    let next = idx;
    if (next >= items.length) next = items.length - 1;
    if (next < -1) next = -1;
    openIdx = next;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    items.forEach((item, i) => {
      const isOpen = i === openIdx;
      const panel = item.querySelector('.ds-accordion__panel');
      if (!isOpen && panel && activeEl && panel.contains(activeEl)) {
        const targetTrigger = (openIdx >= 0 ? triggers[openIdx] : triggers[i]) || triggers[0];
        targetTrigger?.focus?.({ preventScroll: true });
      }
      item.dataset.open = String(isOpen);
      const trig = triggers[i];
      if (trig) trig.setAttribute('aria-expanded', String(isOpen));
      if (panel) panel.inert = !isOpen;
    });
    syncFrame();
    if (!silent) cfg.onChange?.(openIdx);
    return openIdx;
  };

  const toggle = (idx, opts) => {
    const next = (idx === openIdx && cfg.collapsible) ? -1 : idx;
    return applyOpen(next, opts);
  };

  const cleanups = [];
  triggers.forEach((trig, i) => {
    if (!trig) return;
    const onClick = () => toggle(i);
    const onKeyDown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); triggers[(i + 1) % triggers.length]?.focus?.({ preventScroll: true }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); triggers[(i - 1 + triggers.length) % triggers.length]?.focus?.({ preventScroll: true }); }
      else if (e.key === 'Home') { e.preventDefault(); triggers[0]?.focus?.({ preventScroll: true }); }
      else if (e.key === 'End') { e.preventDefault(); triggers[triggers.length - 1]?.focus?.({ preventScroll: true }); }
    };
    trig.addEventListener('click', onClick);
    trig.addEventListener('keydown', onKeyDown);
    cleanups.push(() => {
      trig.removeEventListener('click', onClick);
      trig.removeEventListener('keydown', onKeyDown);
    });
  });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => syncFrame());
    ro.observe(root);
    cleanups.push(() => ro.disconnect());
  }

  applyOpen(openIdx, { silent: true });

  const api = {
    open: (idx, opts) => applyOpen(idx, opts),
    toggle,
    getOpenIndex: () => openIdx,
    sync: syncFrame,
    _configure: (nextOpts) => {
      if (nextOpts.collapsible !== undefined) cfg.collapsible = Boolean(nextOpts.collapsible);
      if (nextOpts.onChange !== undefined) cfg.onChange = typeof nextOpts.onChange === 'function' ? nextOpts.onChange : null;
    },
    destroy: () => {
      cleanups.forEach((fn) => fn());
      delete root._dsAccordion;
    },
  };
  root._dsAccordion = api;
  return api;
}

/*DS-MORE-START*/
/**
 * Updates a range grid (.ds-range-grid) so its single outline glides and stretches across [startIdx, endIdx].
 * Computes physical LTR/RTL-safe bounds across the cells and observes both root and cells for layout changes.
 */
export function setRange(root, startIdx, endIdx = startIdx) {
  if (!root) return null;
  const cells = [...root.querySelectorAll('.ds-range-grid__cell')];
  if (!cells.length) return null;
  let pill = root.querySelector(':scope > .ds-range-grid__pill');
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'ds-range-grid__pill';
    pill.setAttribute('aria-hidden', 'true');
    root.prepend(pill);
  }
  const a = Math.max(0, Math.min(cells.length - 1, Math.round(Number(startIdx) || 0)));
  const b = Math.max(0, Math.min(cells.length - 1, Math.round(Number(endIdx) || 0)));
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  root.dataset.range = `${lo},${hi}`;

  cells.forEach((cell, i) => {
    const inRange = i >= lo && i <= hi;
    cell.dataset.inRange = String(inRange);
    cell.setAttribute('aria-pressed', String(inRange));
    if (!inRange) delete cell.dataset.edge;
    else if (lo === hi) cell.dataset.edge = 'single';
    else if (i === lo) cell.dataset.edge = 'start';
    else if (i === hi) cell.dataset.edge = 'end';
    else cell.dataset.edge = 'mid';
  });

  const syncPill = () => {
    const liveCells = [...root.querySelectorAll('.ds-range-grid__cell')];
    const parts = (root.dataset.range || `${lo},${hi}`).split(',').map(Number);
    const s = Math.max(0, Math.min(liveCells.length - 1, Number.isFinite(parts[0]) ? parts[0] : lo));
    const e = Math.max(0, Math.min(liveCells.length - 1, Number.isFinite(parts[1]) ? parts[1] : hi));
    const spanCells = liveCells.slice(Math.min(s, e), Math.max(s, e) + 1);
    if (!spanCells.length) return;
    const rootRect = root.getBoundingClientRect?.();
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    if (rootRect && (rootRect.width || rootRect.height)) {
      for (const cell of spanCells) {
        const r = cell.getBoundingClientRect();
        left = Math.min(left, r.left - rootRect.left);
        top = Math.min(top, r.top - rootRect.top);
        right = Math.max(right, r.right - rootRect.left);
        bottom = Math.max(bottom, r.bottom - rootRect.top);
      }
    } else {
      for (const cell of spanCells) {
        left = Math.min(left, cell.offsetLeft);
        top = Math.min(top, cell.offsetTop);
        right = Math.max(right, cell.offsetLeft + cell.offsetWidth);
        bottom = Math.max(bottom, cell.offsetTop + cell.offsetHeight);
      }
    }
    if (!Number.isFinite(left) || !Number.isFinite(right)) return;
    pill.style.setProperty('--r-left', `${left}px`);
    pill.style.setProperty('--r-top', `${top}px`);
    pill.style.setProperty('--r-right', `${right}px`);
    pill.style.setProperty('--r-bottom', `${bottom}px`);
    pill.dataset.visible = 'true';
  };
  syncPill();
  if (!root.dataset.ready) requestAnimationFrame(() => requestAnimationFrame(() => { root.dataset.ready = 'true'; }));

  if (typeof ResizeObserver !== 'undefined') {
    if (!root._dsRangeRo) {
      const ro = new ResizeObserver(() => syncPill());
      ro.observe(root);
      root._dsRangeRo = ro;
      root._dsRangeObserved = new WeakSet([root]);
    }
    for (const cell of cells) {
      if (!root._dsRangeObserved.has(cell)) {
        root._dsRangeRo.observe(cell);
        root._dsRangeObserved.add(cell);
      }
    }
  }
  const destroy = () => {
    root._dsRangeRo?.disconnect?.();
    delete root._dsRangeRo;
    delete root._dsRangeObserved;
    delete root._dsRangeDestroy;
  };
  root._dsRangeDestroy = destroy;
  return { start: lo, end: hi, sync: syncPill, destroy };
}

const inlineUndoStack = [];
let unbindGlobalInlineUndo = null;

function registerInlineUndo(item) {
  const idx = inlineUndoStack.indexOf(item);
  if (idx >= 0) inlineUndoStack.splice(idx, 1);
  inlineUndoStack.push(item);
  if (!unbindGlobalInlineUndo && typeof document !== 'undefined') {
    unbindGlobalInlineUndo = shortcuts({
      'mod+z': () => {
        if (!inlineUndoStack.length) return false;
        const activeEl = document.activeElement;
        // Prefer the bar holding focus if any, else the most recently shown undo bar (LIFO).
        for (let i = inlineUndoStack.length - 1; i >= 0; i -= 1) {
          if (activeEl && inlineUndoStack[i].root.contains(activeEl)) {
            inlineUndoStack[i].undo();
            return true;
          }
        }
        inlineUndoStack[inlineUndoStack.length - 1].undo();
        return true;
      },
    });
  }
}

function unregisterInlineUndo(item) {
  const idx = inlineUndoStack.indexOf(item);
  if (idx >= 0) inlineUndoStack.splice(idx, 1);
  if (!inlineUndoStack.length && unbindGlobalInlineUndo) {
    unbindGlobalInlineUndo();
    unbindGlobalInlineUndo = null;
  }
}

/**
 * In-place contextual header bar (.ds-inline-bar) that morphs between default, selection, and a local high-contrast undo
 * capsule. Each undo entry owns its timer and handle; a shared LIFO stack routes mod+z to the focused or most recently
 * shown bar; destroy() blocks re-entrant showUndo. showUndo({ message, detail, stack }) shows "3 files" + muted "deleted"
 * and a deck edge for what folded in; a [data-inline-commit] button in the capsule commits at once.
 */
export function inlineBar(root, { undoDuration = 5000 } = {}) {
  if (!root) return null;
  if (root._dsInlineBar) return root._dsInlineBar;
  const defLayer = root.querySelector('.ds-inline-bar__default');
  const selLayer = root.querySelector('.ds-inline-bar__selection');
  const undoLayer = root.querySelector('.ds-inline-bar__undo');
  const msgEl = undoLayer?.querySelector('.ds-inline-bar__msg');
  const undoBtn = undoLayer?.querySelector('.ds-inline-bar__undo-btn');
  const commitBtn = undoLayer?.querySelector('[data-inline-commit]');
  const countEl = selLayer?.querySelector('.ds-inline-bar__count');

  let active = null;
  let hovered = false;
  let focused = false;
  let destroyed = false;
  let barSeq = 0;

  const focusFirstIn = (layer) => {
    const target = layer?.querySelector?.(FOCUSABLE_SELECTOR);
    if (target) { target.focus({ preventScroll: true }); return; }
    if (!root.hasAttribute('tabindex')) root.tabIndex = -1;
    root.focus({ preventScroll: true });
  };

  const setMode = (mode) => {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const hadFocusInBar = Boolean(activeEl && root.contains(activeEl));
    let keyboardFocus = typeof document !== 'undefined' && document.documentElement?.dataset.dsInput === 'keyboard';
    if (!keyboardFocus && activeEl) {
      try { keyboardFocus = Boolean(activeEl.matches?.(':focus-visible')); } catch { /* ignore */ }
    }
    root.dataset.mode = mode;
    if (defLayer) defLayer.hidden = mode !== 'default';
    if (selLayer) selLayer.hidden = mode !== 'selection';
    if (undoLayer) undoLayer.hidden = mode !== 'undo';
    if (hadFocusInBar) {
      const nextLayer = mode === 'undo' ? undoLayer : (mode === 'selection' ? selLayer : defLayer);
      if (!nextLayer || !nextLayer.contains(activeEl)) {
        if (keyboardFocus) {
          focusFirstIn(nextLayer);
        } else {
          activeEl.blur?.();
          focused = false;
        }
      }
    }
  };

  const clearEntryTimers = (entry) => {
    if (!entry) return;
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = 0; }
    if (entry.stackToken) {
      unregisterInlineUndo(entry.stackToken);
      entry.stackToken = null;
    }
  };

  const startTimer = (entry) => {
    if (destroyed || !entry || entry.settled || entry.timer || hovered || focused || active !== entry) return;
    entry.started = performance.now();
    const wait = entry.everStarted ? Math.max(entry.left, 1200) : entry.left;
    entry.everStarted = true;
    entry.timer = setTimeout(() => settleEntry(entry, 'timeout'), wait);
  };

  const pauseEntry = (entry) => {
    if (!entry || entry.settled || !entry.timer) return;
    clearTimeout(entry.timer);
    entry.timer = 0;
    entry.left = Math.max(0, entry.left - (performance.now() - entry.started));
  };

  const settleEntry = (entry, outcome, { runCallback = true } = {}) => {
    if (!entry || entry.settled) return false;
    entry.settled = true;
    clearEntryTimers(entry);
    const wasActive = active === entry;
    if (wasActive) active = null;
    if (wasActive && (outcome === 'undo' || outcome === 'timeout' || outcome === 'destroy')) {
      setMode('default');
    }
    if (!runCallback) return true;
    if (outcome === 'undo') entry.onUndo?.();
    else entry.onCommit?.();
    return true;
  };

  const onPointerEnter = () => { hovered = true; pauseEntry(active); };
  const onPointerLeave = () => { hovered = false; if (!focused) startTimer(active); };
  const onFocusIn = () => { focused = true; pauseEntry(active); };
  const onFocusOut = (e) => {
    if (e.relatedTarget && root.contains(e.relatedTarget)) return;
    focused = false;
    if (!hovered) startTimer(active);
  };
  const onUndoClick = () => settleEntry(active, 'undo');
  const onCommitClick = () => settleEntry(active, 'timeout');

  undoBtn?.addEventListener('click', onUndoClick);
  commitBtn?.addEventListener('click', onCommitClick);
  root.addEventListener('pointerenter', onPointerEnter);
  root.addEventListener('pointerleave', onPointerLeave);
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('focusout', onFocusOut);

  const setDefault = () => {
    if (destroyed) return;
    const prev = active;
    if (prev) clearEntryTimers(prev);
    active = null;
    setMode('default');
    if (prev && !prev.settled) settleEntry(prev, 'replace');
  };

  const setSelection = (count, text) => {
    if (destroyed) return;
    const prev = active;
    if (prev) clearEntryTimers(prev);
    active = null;
    if (count <= 0) {
      setMode('default');
    } else {
      setMode('selection');
      if (countEl) {
        const display = text !== undefined ? String(text) : String(count);
        if (countEl.classList.contains('ds-number')) number(countEl, display);
        else countEl.textContent = display;
      }
    }
    if (prev && !prev.settled) settleEntry(prev, 'replace');
  };

  const showUndo = ({ message, detail, undoLabel = 'Undo', duration = undoDuration, stack, onUndo, onCommit } = {}) => {
    if (destroyed) return { undo: () => false, commit: () => false };
    const prev = active;
    if (prev) clearEntryTimers(prev);

    const entry = {
      id: ++barSeq,
      settled: false,
      everStarted: false,
      left: Math.max(400, Number(duration) || undoDuration),
      started: 0,
      timer: 0,
      stackToken: null,
      onUndo,
      onCommit,
    };
    active = entry;
    if (msgEl) {
      msgEl.textContent = message || 'Applied';
      if (detail) {
        const muted = document.createElement('span');
        muted.className = 'ds-inline-bar__msg-2';
        muted.textContent = ` ${detail}`;
        msgEl.append(muted);
      }
    }
    if (undoBtn) undoBtn.textContent = undoLabel;
    if (undoLayer) {
      if (stack) undoLayer.dataset.stack = String(stack);
      else delete undoLayer.dataset.stack;
    }
    setMode('undo');

    try { if (root.matches?.(':hover')) hovered = true; } catch { /* ignore */ }
    if (typeof document !== 'undefined' && document.activeElement && root.contains(document.activeElement)) focused = true;

    entry.stackToken = { root, undo: () => settleEntry(entry, 'undo') };
    registerInlineUndo(entry.stackToken);
    startTimer(entry);

    if (prev && !prev.settled) {
      prev.settled = true;
      prev.onCommit?.();
    }

    return {
      undo: () => settleEntry(entry, 'undo'),
      commit: () => settleEntry(entry, 'timeout'),
    };
  };

  setMode(root.dataset.mode || 'default');

  const api = {
    setDefault,
    setSelection,
    showUndo,
    getMode: () => root.dataset.mode || 'default',
    destroy: ({ commit = true } = {}) => {
      if (destroyed) return;
      destroyed = true;
      const pending = active;
      active = null;
      if (pending) clearEntryTimers(pending);
      undoBtn?.removeEventListener('click', onUndoClick);
      commitBtn?.removeEventListener('click', onCommitClick);
      root.removeEventListener('pointerenter', onPointerEnter);
      root.removeEventListener('pointerleave', onPointerLeave);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      delete root._dsInlineBar;
      setMode('default');
      if (pending && !pending.settled) {
        pending.settled = true;
        if (commit) pending.onCommit?.();
      }
    },
  };
  root._dsInlineBar = api;
  return api;
}

/**
 * 1:1 direct-manipulation scrubber (.ds-scrub): zero lag while pointer drags, standard spring settle on release,
 * clean cancellation on pointercancel / lostpointercapture / destroy, and exact min/max endpoint reachability.
 */
export function scrub(root, { min = 0, max = 100, step = 1, value = min, formatValue, onInput, onCommit } = {}) {
  if (!root) return null;
  if (root._dsScrub) return root._dsScrub;
  const lo = Number.isFinite(Number(min)) ? Number(min) : 0;
  const hi = Number.isFinite(Number(max)) && Number(max) > lo ? Number(max) : lo + 100;
  const st = Math.max(1e-6, Number.isFinite(Number(step)) && Number(step) > 0 ? Number(step) : 1);
  const span = Math.max(1e-6, hi - lo);
  let cur = lo;
  const clamp = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return cur;
    if (n <= lo) return lo;
    if (n >= hi) return hi;
    const snapped = lo + Math.round((n - lo) / st) * st;
    return Math.max(lo, Math.min(hi, Number(snapped.toFixed(6))));
  };

  cur = clamp(value);
  let pointerId = null;

  root.setAttribute('role', 'slider');
  if (!root.hasAttribute('tabindex')) root.tabIndex = 0;
  root.setAttribute('aria-valuemin', String(lo));
  root.setAttribute('aria-valuemax', String(hi));

  const paint = () => {
    const ratio = (cur - lo) / span;
    root.style.setProperty('--scrub-p', ratio.toFixed(4));
    root.setAttribute('aria-valuenow', String(cur));
    if (typeof formatValue === 'function') root.setAttribute('aria-valuetext', String(formatValue(cur)));
    return ratio;
  };

  const setValue = (next, { silent = false, commit = false } = {}) => {
    const clamped = clamp(next);
    const changed = clamped !== cur;
    cur = clamped;
    const ratio = paint();
    if (!silent && changed) onInput?.(cur, ratio);
    if (!silent && commit) onCommit?.(cur, ratio);
    return cur;
  };

  const fromClientX = (clientX) => {
    const r = root.getBoundingClientRect();
    if (!r.width) return cur;
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return lo + ratio * span;
  };

  const endDrag = ({ commit = false } = {}) => {
    if (pointerId === null) return;
    const pid = pointerId;
    pointerId = null;
    delete root.dataset.dragging;
    try {
      if (root.hasPointerCapture?.(pid)) root.releasePointerCapture(pid);
    } catch { /* ignore */ }
    if (commit) onCommit?.(cur, (cur - lo) / span);
  };

  const onPointerDown = (e) => {
    if (pointerId !== null) return;
    if (e.button !== undefined && e.button !== 0) return;
    pointerId = e.pointerId ?? 1;
    root.dataset.dragging = 'true';
    try { root.setPointerCapture?.(pointerId); } catch { /* ignore */ }
    root.focus?.({ preventScroll: true });
    setValue(fromClientX(e.clientX));
  };
  const onPointerMove = (e) => {
    if (pointerId === null || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
    setValue(fromClientX(e.clientX));
  };
  const onPointerUp = (e) => {
    if (pointerId === null || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
    endDrag({ commit: true });
  };
  const onPointerCancel = (e) => {
    if (pointerId === null || (e.pointerId !== undefined && e.pointerId !== pointerId)) return;
    endDrag({ commit: false });
  };
  const onKeyDown = (e) => {
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = cur + st;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = cur - st;
    else if (e.key === 'PageUp') next = cur + st * 5;
    else if (e.key === 'PageDown') next = cur - st * 5;
    else if (e.key === 'Home') next = lo;
    else if (e.key === 'End') next = hi;
    if (next === null) return;
    e.preventDefault();
    setValue(next, { commit: true });
  };

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerCancel);
  root.addEventListener('lostpointercapture', onPointerCancel);
  root.addEventListener('keydown', onKeyDown);
  paint();

  const api = {
    getValue: () => cur,
    setValue,
    destroy: () => {
      endDrag({ commit: false });
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('pointercancel', onPointerCancel);
      root.removeEventListener('lostpointercapture', onPointerCancel);
      root.removeEventListener('keydown', onKeyDown);
      delete root._dsScrub;
    },
  };
  root._dsScrub = api;
  return api;
}

/**
 * Curve scrubber (.ds-curve): a ds.scrub whose value rides a smooth curve y = fn(value). Draws the path (sampled, Catmull-Rom
 * smoothed), and keeps a stem, a glowing dot and a glass tip glued to the value 1:1 (--cx / --cy). Same keyboard, ARIA and
 * pointer rules as ds.scrub; `pad` keeps the curve inside the box.
 */
export function curveScrub(root, { min = 0, max = 100, step = 1, value = min, fn = () => 0, formatValue, onInput, onCommit, samples = 72, pad = [18, 18] } = {}) {
  if (!root) return null;
  if (root._dsCurve) return root._dsCurve;
  root.classList.add('ds-curve');
  let svg = root.querySelector(':scope > .ds-curve__svg');
  if (!svg) {
    svg = svgEl('svg', { class: 'ds-curve__svg', 'aria-hidden': 'true', focusable: 'false', preserveAspectRatio: 'none' });
    svg.append(svgEl('path', { class: 'ds-curve__path' }));
    root.prepend(svg);
  }
  const path = svg.querySelector('.ds-curve__path');
  const ensure = (cls) => {
    let n = root.querySelector(`:scope > .${cls}`);
    if (!n) { n = document.createElement('span'); n.className = cls; n.setAttribute('aria-hidden', 'true'); root.append(n); }
    return n;
  };
  ensure('ds-curve__stem');
  ensure('ds-curve__dot');
  const tip = ensure('ds-curve__tip');
  const span = Math.max(1e-6, max - min);
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k <= samples; k += 1) {
    const y = fn(min + (span * k) / samples);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y);
  }
  if (hi - lo < 1e-6) hi = lo + 1;
  let w = 0;
  let h = 0;
  const yOf = (v) => {
    const t = (fn(v) - lo) / (hi - lo);
    return pad[0] + (1 - t) * Math.max(0, h - pad[0] - pad[1]);
  };
  const xOf = (v) => ((v - min) / span) * w;
  const layout = () => {
    w = root.clientWidth;
    h = root.clientHeight;
    if (!w || !h) return;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const pts = [];
    for (let k = 0; k <= samples; k += 1) {
      const v = min + (span * k) / samples;
      pts.push([xOf(v), yOf(v)]);
    }
    let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
    for (let k = 0; k < pts.length - 1; k += 1) {
      const p0 = pts[Math.max(0, k - 1)];
      const p1 = pts[k];
      const p2 = pts[k + 1];
      const p3 = pts[Math.min(pts.length - 1, k + 2)];
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${c1[0].toFixed(2)} ${c1[1].toFixed(2)} ${c2[0].toFixed(2)} ${c2[1].toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
    }
    path.setAttribute('d', d);
  };
  const place = (v) => {
    const cx = xOf(v);
    root.style.setProperty('--cx', `${cx.toFixed(2)}px`);
    root.style.setProperty('--cy', `${yOf(v).toFixed(2)}px`);
    tip.textContent = typeof formatValue === 'function' ? String(formatValue(v)) : String(v);
    const half = (tip.offsetWidth || 56) / 2;
    const tx = w > half * 2 ? Math.max(half, Math.min(w - half, cx)) : w / 2;
    root.style.setProperty('--tip-x', `${tx.toFixed(2)}px`);
  };
  layout();
  const sc = scrub(root, {
    min, max, step, value, formatValue,
    onInput: (v, ratio) => { place(v); onInput?.(v, ratio); },
    onCommit,
  });
  place(sc.getValue());
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { layout(); place(sc.getValue()); });
    ro.observe(root);
  }
  const api = {
    getValue: sc.getValue,
    setValue: (v, opts) => { const out = sc.setValue(v, opts); place(out); return out; },
    layout: () => { layout(); place(sc.getValue()); },
    destroy: () => {
      ro?.disconnect();
      sc.destroy();
      delete root._dsCurve;
    },
  };
  root._dsCurve = api;
  return api;
}

const FRESH_INK = ['#3f9d6c', '#2f9a8f', '#3b88b5', '#5f78d0', '#8a68c6', '#b0619f', '#c0715a'];
/**
 * Streams an answer into `box`: words land blurred in a fresh tint and settle into ink (.ds-stream-word), citations bloom in
 * place as .ds-cite-pill buttons ({ cite: { label, letter, bg, fg } }); onCite(pill, cite) lets the page fly a source avatar
 * in. Generational: a newer stream on the same box stops the old one. Reduced motion writes it all at once.
 */
export function streamText(box, parts, { interval = 38, onCite, onDone } = {}) {
  if (!box) return Promise.resolve(false);
  box._dsStreamCancel?.();
  clearTimeout(box._dsStreamTimer);
  const seq = (box._dsStreamSeq || 0) + 1;
  box._dsStreamSeq = seq;
  box.replaceChildren();
  const instant = reduce();
  const queue = [];
  for (const part of parts || []) {
    if (part && part.cite) queue.push({ cite: part.cite });
    else for (const w of String(part?.text ?? part ?? '').split(/(\s+)/)) if (w) queue.push({ word: w });
  }
  let words = 0;
  const makeCite = (cite) => {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'ds-cite-pill';
    if (cite.id) pill.dataset.source = cite.id;
    const av = document.createElement('span');
    av.className = 'ds-av';
    av.setAttribute('aria-hidden', 'true');
    av.textContent = cite.letter || (cite.label || '?').slice(0, 1).toUpperCase();
    if (cite.bg) av.style.setProperty('--av-bg', cite.bg);
    if (cite.fg) av.style.setProperty('--av-fg', cite.fg);
    pill.append(av, document.createTextNode(cite.label || ''));
    if (cite.title) pill.title = cite.title;
    return pill;
  };
  const appendWord = (target, text) => {
    const w = document.createElement('span');
    w.className = 'ds-stream-word';
    w.textContent = text;
    w.style.setProperty('--fresh', FRESH_INK[Math.floor(words / 3) % FRESH_INK.length]);
    words += 1;
    target.append(w);
  };
  if (instant) {
    const frag = document.createDocumentFragment();
    const pendingCites = [];
    for (const item of queue) {
      if (item.word !== undefined) {
        if (/^\s+$/.test(item.word)) frag.append(document.createTextNode(item.word));
        else appendWord(frag, item.word);
      } else {
        const pill = makeCite(item.cite);
        frag.append(pill);
        pendingCites.push([pill, item.cite]);
      }
    }
    box.append(frag);
    for (const [pill, cite] of pendingCites) {
      if (box._dsStreamSeq !== seq) return Promise.resolve(false);
      onCite?.(pill, cite);
    }
    if (box._dsStreamSeq !== seq) return Promise.resolve(false);
    onDone?.();
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (box._dsStreamSeq === seq) {
        clearTimeout(box._dsStreamTimer);
        box._dsStreamTimer = null;
        box._dsStreamCancel = null;
      }
      resolve(ok);
    };
    box._dsStreamCancel = () => {
      if (box._dsStreamSeq === seq) box._dsStreamSeq = seq + 1;
      clearTimeout(box._dsStreamTimer);
      box._dsStreamTimer = null;
      box._dsStreamCancel = null;
      finish(false);
    };
    let i = 0;
    const step = () => {
      if (box._dsStreamSeq !== seq) { finish(false); return; }
      while (i < queue.length && queue[i].word !== undefined && /^\s+$/.test(queue[i].word)) {
        box.append(document.createTextNode(queue[i++].word));
      }
      if (i >= queue.length) { onDone?.(); finish(true); return; }
      const item = queue[i++];
      if (item.word !== undefined) {
        appendWord(box, item.word);
      } else {
        const pill = makeCite(item.cite);
        box.append(pill);
        onCite?.(pill, item.cite);
      }
      if (settled || box._dsStreamSeq !== seq) return;
      box._dsStreamTimer = setTimeout(step, item.cite ? interval * 3 : interval);
    };
    step();
  });
}

// ---------- AI & agent visualizations (Ref-12) ----------

/**
 * Wires a `.ds-wait-lanes` blocked-on-you swimlane timeline: clicking a waiting span opens the in-place drawer,
 * Escape closes and restores focus to the trigger span, and approving resolves the wait through `undoAction` (5 s undo).
 */
export function waitLanes(root, { onResolve, undoDelay = 5000 } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const drawer = el.querySelector('.ds-wait-lanes__drawer');
  const titleEl = el.querySelector('[data-ds-wait-title]');
  const descEl = el.querySelector('[data-ds-wait-desc]');
  const approveBtn = el.querySelector('[data-ds-wait-approve]');
  const closeBtn = el.querySelector('[data-ds-wait-close]');
  const countEl = el.querySelector('[data-ds-wait-count]');
  const totalEl = el.querySelector('[data-ds-wait-total]');
  let activeId = null;
  let lastTrigger = null;
  let destroyed = false;
  let pendingHandle = null;

  const formatMins = (mins) => {
    if (!mins) return 'Clear';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h ? `Total ${h}h ${m}m` : `Total ${m}m`;
  };

  const syncSummary = () => {
    const openSpans = [...el.querySelectorAll('.ds-wait-lanes__span--wait:not([data-resolved="true"])')];
    if (countEl) {
      countEl.textContent = openSpans.length ? `${openSpans.length} waiting` : 'All clear';
      countEl.classList.toggle('ds-tint-you', openSpans.length > 0);
      countEl.classList.toggle('ds-tint-done', openSpans.length === 0);
    }
    if (totalEl) {
      const mins = openSpans.reduce((sum, s) => sum + Math.max(0, Number(s.dataset.waitMins || 0)), 0);
      totalEl.textContent = formatMins(mins);
    }
  };

  const closeDrawer = ({ restoreFocus = false } = {}) => {
    activeId = null;
    el.querySelectorAll('.ds-wait-lanes__span--wait').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    const shouldFocus = restoreFocus || (drawer && drawer.contains(document.activeElement));
    if (drawer) drawer.hidden = true;
    if (shouldFocus && lastTrigger && lastTrigger.isConnected) lastTrigger.focus();
  };

  const close = (opts) => {
    if (destroyed) return;
    closeDrawer(opts);
  };

  const findWait = (id) => [...el.querySelectorAll('.ds-wait-lanes__span--wait')].find((b) => b.dataset.waitId === id);
  const findTotal = (id) => [...el.querySelectorAll('[data-wait-total-for]')].find((b) => b.dataset.waitTotalFor === id);

  const open = (id) => {
    if (destroyed) return false;
    const btn = findWait(id);
    if (!btn || btn.dataset.resolved === 'true') return false;
    activeId = id;
    lastTrigger = btn;
    el.querySelectorAll('.ds-wait-lanes__span--wait').forEach((b) => b.setAttribute('aria-expanded', String(b === btn)));
    if (titleEl) titleEl.textContent = btn.dataset.waitTitle || btn.textContent.trim();
    if (descEl) descEl.textContent = btn.dataset.waitDesc || '';
    if (drawer) drawer.hidden = false;
    (approveBtn || closeBtn)?.focus();
    return true;
  };

  const resolve = (id) => {
    if (destroyed) return false;
    const btn = findWait(id);
    if (!btn || btn.dataset.resolved === 'true') return false;
    const tot = findTotal(id);
    if (activeId === id) {
      lastTrigger = btn;
      close({ restoreFocus: true });
    }
    const approval = document.createElement('span');
    approval.textContent = '✓ Approved';
    let handle;
    handle = undoAction({
      [restoreOnReturn]: () => !destroyed && btn.isConnected && findWait(id) === btn && btn.firstChild === approval,
      message: btn.dataset.waitResolvedToast || 'Approved, continuing',
      undoneMessage: 'Restored waiting state',
      delay: undoDelay,
      apply: () => {
        const snap = { html: btn.innerHTML, live: btn.dataset.live || '', totText: tot?.textContent || '' };
        btn.dataset.resolved = 'true';
        delete btn.dataset.live;
        btn.replaceChildren(approval);
        if (tot) tot.textContent = 'Resolved';
        syncSummary();
        return snap;
      },
      commit: () => {
        if (pendingHandle === handle) pendingHandle = null;
        return onResolve?.(id);
      },
      undo: (snap) => {
        if (pendingHandle === handle) pendingHandle = null;
        if (destroyed || !btn.isConnected) return;
        delete btn.dataset.resolved;
        if (snap.live) btn.dataset.live = snap.live;
        btn.innerHTML = snap.html;
        if (tot) tot.textContent = snap.totText;
        syncSummary();
      },
    });
    pendingHandle = handle;
    return true;
  };

  const onClick = (e) => {
    if (destroyed) return;
    const waitBtn = e.target.closest('.ds-wait-lanes__span--wait');
    if (waitBtn && el.contains(waitBtn)) {
      const id = waitBtn.dataset.waitId;
      if (activeId === id) close({ restoreFocus: true });
      else open(id);
      return;
    }
    if (approveBtn && e.target.closest('[data-ds-wait-approve]') === approveBtn && activeId) {
      resolve(activeId);
      return;
    }
    if (closeBtn && e.target.closest('[data-ds-wait-close]') === closeBtn) {
      close({ restoreFocus: true });
    }
  };

  const onKeydown = (e) => {
    if (!destroyed && e.key === 'Escape' && activeId) {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  };

  const destroy = registerAgentViz(el, 'waitLanes', () => {
    if (activeId) closeDrawer({ restoreFocus: false });
    destroyed = true;
    el.removeEventListener('click', onClick);
    el.removeEventListener('keydown', onKeydown);
    const pending = pendingHandle;
    pendingHandle = null;
    if (pending?.state === 'pending') pending.flush();
  });

  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKeydown);
  syncSummary();
  return { open, close, resolve, destroy };
}

const foldRuns = new WeakMap();
/**
 * Runs `change()`, which puts `box` in its final state at once (hidden, inert, focus), and eases the height from what is on
 * screen now to the new one while `leaving` fades out over the top and `entering` fades in, so it can turn back at any frame.
 * What is inside may grow or shrink on the way: the height goes on from where it is, at the speed it has, to the new end.
 */
function foldHeight(box, change, { leaving, entering } = {}) {
  const look = (el) => (el?.getClientRects().length ? { rect: el.getBoundingClientRect(), opacity: getComputedStyle(el).opacity, display: getComputedStyle(el).display } : null);
  const from = look(box);
  const out = look(leaving);
  const back = look(entering);
  foldRuns.get(box)?.();
  change();
  if (!from || reduce() || typeof box.animate !== 'function') return;
  const to = box.getBoundingClientRect().height;
  // Small blocks only: a list taller than the screen is laid out at once.
  if (Math.max(from.rect.height, to) > innerHeight) return;
  const anims = [];
  const undo = [];
  const hold = (el, styles) => {
    for (const [k, v] of Object.entries(styles)) {
      const was = el.style[k];
      el.style[k] = v;
      undo.push(() => { el.style[k] = was; });
    }
  };
  hold(box, { boxSizing: 'border-box', clipPath: 'inset(-4px -8px 0)', ...(getComputedStyle(box).position === 'static' && { position: 'relative' }) });
  // Every change of the end is a spring of its own that starts when it happens; their sum neither jumps nor stops.
  const ms = msVar(box, '--ds-standard', 510);
  const legs = [{ at: 0, by: to - from.rect.height }];
  let [run, began, end] = [null, 0, to];
  const heightAt = (t) => legs.reduce((h, { at, by }) => h + by * springAt(Math.min(1, (t - at) / ms)), from.rect.height);
  const play = () => {
    const mine = box.animate(Array.from({ length: 31 }, (_, i) => ({ height: `${Math.max(0, heightAt(began + (i / 30) * ms)).toFixed(2)}px` })), { duration: ms });
    run?.cancel();
    run = mine;
    const over = () => { if (run === mine) stop(); };
    mine.finished.then(over, over);
  };
  const inside = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    const was = box.style.height;
    box.style.setProperty('height', 'auto', 'important');
    const next = box.getBoundingClientRect().height;
    box.style.height = was;
    if (Math.abs(next - end) < 0.5) return;
    began += Number(run.currentTime) || 0;
    legs.push({ at: began, by: next - end });
    end = next;
    play();
  });
  for (const kid of box.children) if (kid !== leaving) inside?.observe(kid);
  const fade = (el, a, b, ms) => anims.push(el.animate([{ opacity: a }, { opacity: b }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' }));
  if (out) {
    const wasInert = leaving.inert;
    leaving.inert = true;
    undo.push(() => { leaving.inert = wasInert; });
    hold(leaving, {
      display: out.display, position: 'absolute', margin: '0', boxSizing: 'border-box',
      top: `${out.rect.top - from.rect.top - box.clientTop}px`, left: `${out.rect.left - from.rect.left - box.clientLeft}px`, right: `${from.rect.right - out.rect.right - box.clientLeft}px`,
    });
    fade(leaving, out.opacity, 0, msVar(box, '--ds-fade-exit', 134));
  }
  if (entering) fade(entering, back?.opacity ?? 0, 1, msVar(box, '--ds-fade', 200));
  const stop = () => {
    if (foldRuns.get(box) !== stop) return;
    foldRuns.delete(box);
    inside?.disconnect();
    [run, ...anims].forEach((a) => a.cancel());
    undo.reverse().forEach((fn) => fn());
  };
  foldRuns.set(box, stop);
  play();
}

// A replacement controller inherits pending results, but only it may restore a failed row.
const decisionInboxes = new WeakMap();

/**
 * Wires a `.ds-decision-inbox`: choosing an answer transitions the row to a compact green confirmation and folds it
 * away, backed by `undoAction` (5 s undo) so accidental taps recover cleanly without a confirmation dialog.
 */
export function decisionInbox(root, { onDecide, undoDelay = 5000 } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const countEl = el.querySelector('[data-ds-inbox-count]');
  const inbox = decisionInboxes.get(el) ?? { choices: new Map() };
  decisionInboxes.set(el, inbox);
  const { choices } = inbox;
  let destroyed = false;

  const syncCount = () => {
    if (!countEl) return;
    const left = el.querySelectorAll('.ds-decision-inbox__item:not([data-state="resolved"])').length;
    countEl.textContent = left ? `${left} pending` : 'All handled';
  };

  const findItem = (itemId) => [...el.querySelectorAll('.ds-decision-inbox__item')].find((n) => n.dataset.decisionId === itemId);

  const fold = (item, resolved, also) => {
    const body = item.querySelector('.ds-decision-inbox__body');
    const doneEl = item.querySelector('.ds-decision-inbox__done');
    foldHeight(item, () => {
      if (resolved) item.dataset.state = 'resolved';
      else delete item.dataset.state;
      if (doneEl) doneEl.hidden = !resolved;
      also?.();
    }, resolved ? { leaving: body, entering: doneEl } : { leaving: doneEl, entering: body });
  };

  const decide = (itemId, choice) => {
    if (destroyed) return false;
    const item = findItem(itemId);
    if (!item || item.dataset.state === 'resolved') return false;
    const doneEl = item.querySelector('.ds-decision-inbox__done');
    const doneLabel = item.querySelector('[data-ds-decision-label]');
    const hadFocus = item.contains(document.activeElement);
    let handle;
    handle = undoAction({
      message: `Selected "${choice}"`,
      undoneMessage: 'Restored pending item',
      delay: undoDelay,
      apply: () => {
        const prevText = doneLabel?.textContent || '';
        fold(item, true, () => { if (doneLabel) doneLabel.textContent = `✓ Selected: ${choice}`; });
        syncCount();
        if (hadFocus) {
          const nextBtn = el.querySelector('.ds-decision-inbox__item:not([data-state="resolved"]) [data-ds-choice]');
          if (nextBtn) nextBtn.focus();
          else if (doneEl) { doneEl.tabIndex = -1; doneEl.focus(); }
        }
        return prevText;
      },
      commit: async () => {
        try { await onDecide?.(itemId, choice); }
        catch (error) { if (choices.get(itemId) === handle) throw error; }
        if (choices.get(itemId) === handle) choices.delete(itemId);
      },
      undo: (prevText) => {
        if (choices.get(itemId) !== handle) return;
        choices.delete(itemId);
        inbox.restore?.(itemId, prevText);
      },
    });
    choices.set(itemId, handle);
    return true;
  };

  const reset = (itemId) => {
    if (destroyed) return;
    const handle = choices.get(itemId);
    choices.delete(itemId);
    if (handle?.state === 'pending') handle.undo(silentReset);
    const item = findItem(itemId);
    if (item?.dataset.state === 'resolved') fold(item, false);
    syncCount();
  };

  const onClick = (e) => {
    if (destroyed) return;
    const btn = e.target.closest('[data-ds-choice]');
    if (!btn || !el.contains(btn)) return;
    const item = btn.closest('.ds-decision-inbox__item');
    if (!item) return;
    decide(item.dataset.decisionId, btn.dataset.dsChoice);
  };

  const destroy = registerAgentViz(el, 'decisionInbox', () => {
    if (destroyed) return;
    destroyed = true;
    inbox.restore = null;
    el.removeEventListener('click', onClick);
    for (const handle of choices.values()) if (handle.state === 'pending') handle.flush();
  });

  inbox.restore = (itemId, prevText) => {
    const current = findItem(itemId);
    if (!current?.isConnected) return;
    fold(current, false, () => {
      const label = current.querySelector('[data-ds-decision-label]');
      if (label && !current.querySelector('.ds-decision-inbox__done')) label.textContent = prevText;
    });
    syncCount();
  };
  el.addEventListener('click', onClick);
  syncCount();
  return { decide, reset, destroy };
}

/**
 * Wires a `.ds-ai-trail` collapsible AI thinking & tool-call rail. Supports live running state, auto-collapse on
 * completion so the answer stays primary, per-step detail expansion and error retry callbacks.
 */
export function aiTrail(root, { autoCollapse = true, onRetry } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const toggleBtn = el.querySelector('.ds-ai-trail__toggle');
  const stepsEl = el.querySelector('.ds-ai-trail__steps');
  const summaryEl = el.querySelector('.ds-ai-trail__summary');
  const timerEl = el.querySelector('.ds-ai-trail__timer');
  const dotEl = el.querySelector('[data-ds-trail-dot]');
  let destroyed = false;
  let wired = false; // the first state is set without motion

  const setExpanded = (expanded) => {
    if (destroyed) return;
    if (!expanded && stepsEl?.contains(document.activeElement)) {
      toggleBtn?.focus();
    }
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(expanded));
    if (stepsEl) {
      const set = () => { stepsEl.hidden = !expanded; stepsEl.inert = !expanded; };
      if (wired && stepsEl.hidden === expanded) foldHeight(el, set, expanded ? { entering: stepsEl } : { leaving: stepsEl });
      else set();
    }
  };

  const setRunning = (label = 'Loading data…', elapsed = '0.0s') => {
    if (destroyed) return;
    if (summaryEl) summaryEl.textContent = label;
    if (timerEl) timerEl.textContent = elapsed;
    if (dotEl) {
      dotEl.classList.remove('ds-tint-done', 'ds-tint-stop');
      dotEl.classList.add('ds-tint-doing', 'ds-status--live');
    }
    setExpanded(true);
  };

  const complete = ({ summary, elapsed, hasError = false } = {}) => {
    if (destroyed) return;
    if (summary && summaryEl) summaryEl.textContent = summary;
    if (elapsed && timerEl) timerEl.textContent = elapsed;
    if (dotEl) {
      dotEl.classList.remove('ds-status--live', 'ds-tint-doing', 'ds-tint-done', 'ds-tint-stop');
      dotEl.classList.add(hasError ? 'ds-tint-stop' : 'ds-tint-done');
    }
    if (autoCollapse && !hasError) setExpanded(false);
  };

  const onClick = (e) => {
    if (destroyed) return;
    if (toggleBtn && e.target.closest('.ds-ai-trail__toggle') === toggleBtn) {
      const open = toggleBtn.getAttribute('aria-expanded') === 'true';
      setExpanded(!open);
      return;
    }
    const retryBtn = e.target.closest('[data-ds-step-retry]');
    if (retryBtn && el.contains(retryBtn)) {
      const step = retryBtn.closest('.ds-ai-trail__step');
      onRetry?.(step?.dataset.stepId || '', step);
      return;
    }
    const detailBtn = e.target.closest('[data-ds-step-toggle]');
    if (detailBtn && el.contains(detailBtn)) {
      const step = detailBtn.closest('.ds-ai-trail__step');
      const detail = step?.querySelector('.ds-ai-trail__detail');
      if (detail) {
        const nextOpen = detail.hidden;
        detail.hidden = !nextOpen;
        detailBtn.setAttribute('aria-expanded', String(nextOpen));
      }
    }
  };

  const destroy = registerAgentViz(el, 'aiTrail', () => {
    destroyed = true;
    el.removeEventListener('click', onClick);
  });

  el.addEventListener('click', onClick);
  if (toggleBtn && stepsEl) setExpanded(toggleBtn.getAttribute('aria-expanded') === 'true');
  wired = true;
  return { setExpanded, setRunning, complete, destroy };
}

/**
 * Wires a `.ds-rec-card` smart recommendation card with alternative switching, signal strength bars (1..3),
 * and one-click accept backed by `undoAction` (5 s undo).
 */
export function recommendation(root, { options = [], onAccept, onUndo, undoDelay = 5000 } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el || !options.length) return null;
  const reasonEl = el.querySelector('.ds-rec-card__reason');
  const acceptBtn = el.querySelector('[data-ds-rec-accept]');
  const altBtn = el.querySelector('[data-ds-rec-alt]');
  const signalEl = el.querySelector('.ds-rec-card__signal');
  let index = 0;
  let accepted = false;
  let destroyed = false;
  let pendingHandle = null;

  const cancelSwap = () => {
    if (!reasonEl) return;
    reasonEl._dsSwapSeq = (reasonEl._dsSwapSeq || 0) + 1;
    try { reasonEl._dsSwapAnim?.cancel?.(); } catch { /* ignore */ }
    reasonEl._dsSwapAnim = null;
    reasonEl._dsSwapPending = false;
    delete reasonEl.dataset.dsSwapTarget;
  };

  const paint = (animate = false) => {
    const opt = options[index];
    if (!opt) return;
    if (reasonEl) {
      if (animate) swapText(reasonEl, opt.reason);
      else {
        cancelSwap();
        reasonEl.textContent = opt.reason;
      }
    }
    if (acceptBtn) {
      acceptBtn.textContent = accepted ? `✓ Accepted: ${opt.label}` : opt.label;
      acceptBtn.disabled = accepted;
    }
    if (altBtn) {
      altBtn.hidden = options.length <= 1;
      altBtn.disabled = accepted;
    }
    if (signalEl) {
      const level = Math.max(1, Math.min(3, Number(opt.signal ?? 3)));
      const labels = ['Suggestion', 'Moderate confidence', 'High confidence'];
      signalEl.setAttribute('aria-label', labels[level - 1]);
      [...signalEl.children].forEach((bar, i) => {
        bar.dataset.off = String(i >= level);
      });
    }
  };

  const nextAlternative = () => {
    if (destroyed || accepted || options.length <= 1) return index;
    index = (index + 1) % options.length;
    paint(true);
    return index;
  };

  const accept = () => {
    if (destroyed || accepted) return false;
    const chosen = options[index];
    let handle;
    handle = undoAction({
      [restoreOnReturn]: () => !destroyed && accepted && el.isConnected && (!acceptBtn || el.contains(acceptBtn)),
      message: `Accepted: ${chosen.label}`,
      undoneMessage: 'Undid selection',
      delay: undoDelay,
      apply: () => {
        accepted = true;
        paint(false);
        return chosen;
      },
      commit: (opt) => {
        if (pendingHandle === handle) pendingHandle = null;
        return onAccept?.(opt);
      },
      undo: (opt) => {
        if (pendingHandle === handle) pendingHandle = null;
        if (destroyed) return;
        accepted = false;
        if (el.isConnected) paint(false);
        onUndo?.(opt);
      },
    });
    pendingHandle = handle;
    return true;
  };

  const onClick = (e) => {
    if (destroyed) return;
    if (acceptBtn && e.target.closest('[data-ds-rec-accept]') === acceptBtn) { accept(); return; }
    if (altBtn && e.target.closest('[data-ds-rec-alt]') === altBtn) { nextAlternative(); }
  };

  const destroy = registerAgentViz(el, 'recommendation', () => {
    destroyed = true;
    cancelSwap();
    el.removeEventListener('click', onClick);
    const pending = pendingHandle;
    pendingHandle = null;
    if (pending?.state === 'pending') pending.flush();
  });

  el.addEventListener('click', onClick);
  paint(false);
  return {
    nextAlternative,
    accept,
    current: () => options[index],
    destroy,
  };
}

// ---------- Continuous morphing tray (Ref-15) ----------

function cancelSwapOn(node) {
  if (!node) return;
  node._dsSwapSeq = (node._dsSwapSeq || 0) + 1;
  try { node._dsSwapAnim?.cancel?.(); } catch { /* ignore */ }
  node._dsSwapAnim = null;
  node._dsSwapPending = false;
  delete node.dataset.dsSwapTarget;
}

/**
 * Wires a `.ds-morph-tray` single-surface morphing container: FAB -> menu -> multi-step tray -> fullscreen -> FAB.
 * Re-initializing on the same root automatically tears down the prior instance. Supports live backdrop coupling,
 * gliding step indicators, in-place CTA swapText, Esc/scrim dismissal with focus restoration, and shared-element
 * handoff flight on close (disabled cleanly under prefers-reduced-motion).
 */
export function morphTray(root, { initial = 'fab', backdrop, onMode, onDismiss } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const surface = el.querySelector('.ds-morph-tray__surface');
  const scrim = el.querySelector('.ds-morph-tray__scrim');
  const fabBtn = el.querySelector('.ds-morph-tray__fab');
  const backdropEl = typeof backdrop === 'string'
    ? document.querySelector(backdrop)
    : (backdrop || el.closest('.ds-morph-stage')?.querySelector('.ds-morph-backdrop') || null);

  let current = initial;
  let destroyed = false;
  let seq = 0;
  let activeFlights = new Set();
  let unshield = null;
  const panes = () => [...el.querySelectorAll('.ds-morph-tray__pane[data-pane]')];
  const findPane = (name) => panes().find((p) => p.dataset.pane === name) || null;
  const focusableIn = (node) => node?.querySelector(
    '[autofocus], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  ) || null;

  const syncBackdrop = (mode) => {
    if (!backdropEl) return;
    const dimmed = mode !== initial && mode !== 'full';
    backdropEl.dataset.dimmed = String(dimmed);
  };

  const applyMode = (nextMode, { focus = false, notify = true } = {}) => {
    const targetPane = findPane(nextMode);
    if (!targetPane) return false;
    const prev = current;
    const closing = nextMode === initial && prev !== initial;
    seq += 1;
    current = nextMode;
    el.dataset.mode = nextMode;
    el.dataset.open = String(nextMode !== initial);
    el.dataset.closing = String(closing);
    syncBackdrop(nextMode);
    // The page under it cannot be pressed until the tray is back in its button.
    unshield?.();
    unshield = closing && scrim ? shield(scrim) : null;
    if (unshield) Promise.all([surface, scrim].map((x) => settle(x, msVar(el, '--ds-standard-exit', 343)))).then(unshield);

    const prevHadFocus = el.contains(document.activeElement);
    for (const p of panes()) {
      const on = p === targetPane;
      p.dataset.active = String(on);
      p.inert = !on;
      if (on) p.hidden = false;
    }

    if (focus || prevHadFocus) {
      const nextFocus = nextMode === initial
        ? (fabBtn && targetPane.contains(fabBtn) ? fabBtn : focusableIn(targetPane))
        : (focusableIn(targetPane) || surface);
      if (nextFocus) {
        if (nextFocus === surface && !surface.hasAttribute('tabindex')) surface.tabIndex = -1;
        nextFocus.focus({ preventScroll: true });
      }
    }

    if (notify && prev !== nextMode) {
      onMode?.(nextMode, prev);
      if (closing) onDismiss?.(prev);
    }
    return true;
  };

  const go = (nextMode, opts = {}) => {
    if (destroyed) return false;
    return applyMode(nextMode, { focus: opts.focus !== false, notify: true });
  };

  const close = ({ restoreFocus = true } = {}) => {
    if (destroyed) return false;
    if (current === initial) return false;
    return applyMode(initial, { focus: restoreFocus, notify: true });
  };

  const setStep = (index) => {
    if (destroyed) return;
    const bars = el.querySelectorAll('.ds-morph-tray__steps');
    bars.forEach((bar) => {
      const dots = [...bar.children];
      if (dots.length === 0) return;
      const clamped = Math.max(0, Math.min(dots.length - 1, Number(index) || 0));
      dots.forEach((dot, i) => { dot.dataset.active = String(i === clamped); });
      bar.setAttribute('aria-label', `Step ${clamped + 1} of ${dots.length}`);
    });
  };

  const setCta = (label, { disabled, busy, target } = {}) => {
    if (destroyed) return;
    const activePane = findPane(current);
    const btn = target
      || activePane?.querySelector('.ds-morph-tray__cta')
      || el.querySelector('.ds-morph-tray__cta');
    if (!btn) return;
    if (label !== undefined) {
      const span = btn.querySelector('.ds-blur-swap') || btn;
      swapText(span, String(label));
    }
    if (disabled !== undefined) btn.disabled = Boolean(disabled);
    if (busy !== undefined) btn.setAttribute('aria-busy', String(Boolean(busy)));
  };

  const handoff = (fromEl, toEl, { duration = 420 } = {}) => {
    if (destroyed) return Promise.resolve(false);
    // Cancel prior in-flight clones before measuring rects/opacity so toEl is never stuck at opacity: 0.
    for (const f of [...activeFlights]) f.cancel();
    activeFlights.clear();

    const fromRect = fromEl?.getBoundingClientRect?.();
    const toRect = toEl?.getBoundingClientRect?.();
    const shouldFly = !reduce()
      && fromEl && toEl && fromRect && toRect
      && fromRect.width > 0 && fromRect.height > 0 && toRect.width > 0 && toRect.height > 0
      && typeof document !== 'undefined' && typeof fromEl.cloneNode === 'function';

    if (!shouldFly) {
      close({ restoreFocus: true });
      return Promise.resolve(!destroyed);
    }

    const clone = fromEl.cloneNode(true);
    clone.removeAttribute?.('id');
    clone.classList.add('ds-morph-tray__fly');
    clone.setAttribute('aria-hidden', 'true');
    const cs = getComputedStyle(fromEl);
    clone.style.left = `${fromRect.left}px`;
    clone.style.top = `${fromRect.top}px`;
    clone.style.width = `${fromRect.width}px`;
    clone.style.height = `${fromRect.height}px`;
    clone.style.borderRadius = cs.borderRadius;
    clone.style.background = cs.background;
    clone.style.color = cs.color;
    clone.style.font = cs.font;
    clone.style.display = cs.display;
    clone.style.alignItems = cs.alignItems;
    clone.style.justifyContent = cs.justifyContent;
    clone.style.placeItems = cs.placeItems;

    close({ restoreFocus: true });
    if (destroyed) return Promise.resolve(false);
    const runSeq = seq;

    const prevOpacity = toEl.style.opacity;
    toEl.style.opacity = '0';
    document.body.append(clone);

    const dx = (toRect.left + toRect.width / 2) - (fromRect.left + fromRect.width / 2);
    const dy = (toRect.top + toRect.height / 2) - (fromRect.top + fromRect.height / 2);
    const sx = toRect.width / fromRect.width;
    const sy = toRect.height / fromRect.height;
    const easing = springEase('standard');
    const scale = msVar(el, '--motion-scale', 1);
    const flightMs = Math.max(120, Math.round(duration * scale));

    const finish = () => {
      activeFlights.delete(flight);
      clone.remove();
      if (toEl.isConnected) toEl.style.opacity = prevOpacity;
    };
    let anim = null;
    let cancelled = false;
    const flight = {
      cancel: () => {
        cancelled = true;
        try { anim?.cancel?.(); } catch { /* ignore */ }
        finish();
      },
    };
    activeFlights.add(flight);

    if (typeof clone.animate !== 'function') {
      finish();
      return Promise.resolve(!cancelled && !destroyed && seq === runSeq);
    }
    try {
      anim = clone.animate(
        [
          { transform: 'translate(0, 0) scale(1, 1)' },
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        ],
        { duration: flightMs, easing, fill: 'forwards' },
      );
    } catch {
      finish();
      return Promise.resolve(false);
    }
    return anim.finished.catch(() => {}).then(() => {
      if (activeFlights.has(flight)) finish();
      return !cancelled && !destroyed && seq === runSeq;
    });
  };

  const onClick = (e) => {
    if (destroyed) return;
    if (scrim && e.target === scrim) { close({ restoreFocus: true }); return; }
    const closeBtn = e.target.closest('[data-ds-tray-close]');
    if (closeBtn && el.contains(closeBtn)) { close({ restoreFocus: true }); return; }
    const goBtn = e.target.closest('[data-ds-tray-go]');
    if (goBtn && el.contains(goBtn)) { go(goBtn.dataset.dsTrayGo); }
  };

  const onKeydown = (e) => {
    if (!destroyed && !e.isComposing && e.keyCode !== 229 && e.key === 'Escape' && current !== initial) {
      e.preventDefault();
      close({ restoreFocus: true });
    }
  };

  const destroy = registerAgentViz(el, 'morphTray', () => {
    if (destroyed) return;
    destroyed = true;
    unshield?.();
    el.removeEventListener('click', onClick);
    el.removeEventListener('keydown', onKeydown);
    for (const f of [...activeFlights]) f.cancel();
    activeFlights.clear();
    el.querySelectorAll('.ds-morph-tray__cta, .ds-morph-tray__cta .ds-blur-swap').forEach(cancelSwapOn);
    if (backdropEl) backdropEl.dataset.dimmed = 'false';
  });

  el.addEventListener('click', onClick);
  el.addEventListener('keydown', onKeydown);
  applyMode(initial, { focus: false, notify: false });
  return {
    go,
    close,
    setStep,
    setCta,
    handoff,
    mode: () => current,
    destroy,
  };
}

// ---------- Slide-to-confirm & Top async pill (Ref-16) ----------

/**
 * Wires a `.ds-slide-confirm` 1:1 tactile slide-to-confirm capsule (Ref-16).
 * Supports pointer drag with spring snap-back below threshold, keyboard Enter/Space confirmation (IME-safe),
 * direct tap activation under prefers-reduced-motion, async onConfirm resolution/error recovery, and clean re-init/destroy.
 */
export function slideConfirm(root, {
  threshold = 0.72,
  idleLabel,
  busyLabel = 'Submitting…',
  doneLabel = 'Done',
  errorLabel = 'Failed, try again',
  idleIcon = '→',
  doneIcon = '✓',
  errorIcon = '!',
  resetDelay = 1600,
  onConfirm,
  onState,
} = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const thumb = el.querySelector('.ds-slide-confirm__thumb');
  const fill = el.querySelector('.ds-slide-confirm__fill');
  const labelWrap = el.querySelector('.ds-slide-confirm__label');
  const labelNode = labelWrap?.querySelector('.ds-blur-swap') || labelWrap;
  if (!thumb) return null;

  const baseIdleLabel = idleLabel ?? (labelNode?.textContent?.trim() || 'Slide to confirm');
  const rawThreshold = Number(threshold);
  const clampedThreshold = Math.max(0.1, Math.min(1, Number.isFinite(rawThreshold) ? rawThreshold : 0.72));
  let state = 'idle';
  let destroyed = false;
  let dragging = false;
  let pointerId = null;
  let startX = 0;
  let offset = 0;
  let seq = 0;
  let resetTimer = null;

  const isInteractive = () => state === 'idle' || state === 'error';

  const clearTimer = () => {
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  };

  const releaseCapture = () => {
    const id = pointerId;
    pointerId = null;
    try {
      if (id !== null && thumb.hasPointerCapture?.(id)) {
        thumb.releasePointerCapture(id);
      }
    } catch { /* ignore */ }
  };

  const maxTravel = () => Math.max(0, el.clientWidth - thumb.offsetWidth - 8);

  const setTrack = (x, isDragging) => {
    const travel = maxTravel();
    const clamped = Math.max(0, Math.min(travel, x));
    offset = clamped;
    el.dataset.dragging = String(Boolean(isDragging));
    thumb.style.transform = `translate(${clamped}px, -50%)`;
    if (fill) {
      fill.style.width = clamped > 0 ? `${Math.min(el.clientWidth, clamped + thumb.offsetWidth + 4)}px` : '0px';
    }
    if (labelWrap && isInteractive()) {
      const progress = travel > 0 ? clamped / travel : 0;
      labelWrap.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
    }
  };

  const setLabel = (text) => {
    if (!labelNode) return;
    if (labelNode.classList?.contains('ds-blur-swap')) swapText(labelNode, String(text));
    else {
      cancelSwapOn(labelNode);
      labelNode.textContent = String(text);
    }
  };

  const setState = (next, { label, icon } = {}) => {
    const prev = state;
    state = next;
    el.dataset.state = next;
    const locked = next === 'busy' || next === 'done';
    thumb.setAttribute('aria-disabled', String(locked));
    el.setAttribute('aria-busy', String(next === 'busy'));
    if (labelWrap) labelWrap.style.opacity = '1';
    if (label !== undefined) setLabel(label);
    if (icon !== undefined) thumb.textContent = icon;
    if (prev !== next) onState?.(next, prev);
  };

  const reset = () => {
    if (destroyed) return;
    clearTimer();
    seq += 1;
    dragging = false;
    releaseCapture();
    setState('idle', { label: baseIdleLabel, icon: idleIcon });
    setTrack(0, false);
  };

  const confirm = async () => {
    if (destroyed || !isInteractive()) return false;
    clearTimer();
    const runSeq = ++seq;
    dragging = false;
    releaseCapture();
    setTrack(maxTravel(), false);
    setState('busy', { label: busyLabel, icon: '…' });

    let ok = true;
    try {
      const res = await onConfirm?.();
      if (res === false) ok = false;
    } catch {
      ok = false;
    }
    if (destroyed || seq !== runSeq) return false;

    if (ok) {
      setState('done', { label: doneLabel, icon: doneIcon });
      if (resetDelay > 0) {
        resetTimer = setTimeout(() => {
          resetTimer = null;
          if (!destroyed && seq === runSeq) reset();
        }, resetDelay);
      }
      return true;
    }

    setState('error', { label: errorLabel, icon: errorIcon });
    setTrack(0, false);
    if (!reduce()) shake(el);
    const errDelay = resetDelay > 0 ? resetDelay : 1600;
    resetTimer = setTimeout(() => {
      resetTimer = null;
      if (!destroyed && seq === runSeq) reset();
    }, errDelay);
    return false;
  };

  const onPointerDown = (e) => {
    if (destroyed || !isInteractive() || dragging) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (reduce()) return; // Under Reduce Motion, click activates cleanly so pointer-out cancels.
    dragging = true;
    pointerId = e.pointerId;
    startX = e.clientX;
    offset = 0;
    try { thumb.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    setTrack(0, true);
  };

  const onPointerMove = (e) => {
    if (!dragging || destroyed || !isInteractive()) return;
    if (pointerId !== null && e.pointerId !== pointerId) return;
    setTrack(e.clientX - startX, true);
  };

  const finishDrag = (e, cancelled = false) => {
    if (!dragging) return;
    if (pointerId !== null && e.pointerId !== undefined && e.pointerId !== pointerId) return;
    dragging = false;
    releaseCapture();
    if (destroyed || !isInteractive()) return;
    const travel = maxTravel();
    if (!cancelled && travel > 0 && offset >= travel * clampedThreshold) {
      confirm();
    } else {
      setTrack(0, false);
    }
  };

  const onPointerUp = (e) => finishDrag(e, false);
  const onPointerCancel = (e) => finishDrag(e, true);

  const onClick = (e) => {
    if (destroyed || !isInteractive()) return;
    // Allow direct click under Reduce Motion or synthetic assistive/keyboard activation (detail === 0).
    if (reduce() || e.detail === 0) confirm();
  };

  const onKeydown = (e) => {
    if (destroyed || !isInteractive()) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      confirm();
    }
  };

  const ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (destroyed) return;
      if (state === 'busy' || state === 'done') setTrack(maxTravel(), false);
      else if (!dragging) setTrack(0, false);
    })
    : null;
  ro?.observe(el);

  const destroy = registerAgentViz(el, 'slideConfirm', () => {
    if (destroyed) return;
    destroyed = true;
    clearTimer();
    dragging = false;
    releaseCapture();
    ro?.disconnect();
    thumb.removeEventListener('pointerdown', onPointerDown);
    thumb.removeEventListener('pointermove', onPointerMove);
    thumb.removeEventListener('pointerup', onPointerUp);
    thumb.removeEventListener('pointercancel', onPointerCancel);
    thumb.removeEventListener('lostpointercapture', onPointerCancel);
    thumb.removeEventListener('click', onClick);
    thumb.removeEventListener('keydown', onKeydown);
    cancelSwapOn(labelNode);
  });

  thumb.addEventListener('pointerdown', onPointerDown);
  thumb.addEventListener('pointermove', onPointerMove);
  thumb.addEventListener('pointerup', onPointerUp);
  thumb.addEventListener('pointercancel', onPointerCancel);
  thumb.addEventListener('lostpointercapture', onPointerCancel);
  thumb.addEventListener('click', onClick);
  thumb.addEventListener('keydown', onKeydown);

  el.dataset.state = 'idle';
  el.dataset.dragging = 'false';
  el.setAttribute('aria-busy', 'false');
  thumb.disabled = false;
  thumb.setAttribute('aria-disabled', 'false');
  thumb.textContent = idleIcon;
  setTrack(0, false);

  return {
    confirm,
    reset,
    state: () => state,
    destroy,
  };
}

/**
 * Wires a `.ds-async-pill` top async status capsule (Ref-16): morphs in place from busy -> done/error with
 * optional tabular-nums delta, hover/focus-paused auto-dismiss, generation-safe overlapping run(), and clean re-init.
 */
export function asyncPill(root, { onState } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const textNode = el.querySelector('.ds-async-pill__text');
  const deltaNode = el.querySelector('.ds-async-pill__delta');
  if (!el.hasAttribute('role')) el.setAttribute('role', 'status');
  if (!el.hasAttribute('aria-live')) el.setAttribute('aria-live', 'polite');

  let state = 'idle';
  let destroyed = false;
  let seq = 0;
  let timer = null;
  let remainingMs = 0;
  let timerStartedAt = 0;
  let hovered = false;
  let focused = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    remainingMs = 0;
    timerStartedAt = 0;
  };

  const scheduleDismiss = (ms, runSeq) => {
    clearTimer();
    if (!(ms > 0)) return;
    remainingMs = ms;
    if (hovered || focused) return;
    timerStartedAt = performance.now();
    timer = setTimeout(() => {
      timer = null;
      remainingMs = 0;
      if (!destroyed && seq === runSeq) dismiss();
    }, ms);
  };

  const pauseTimer = () => {
    if (timer === null) return;
    const elapsed = Math.max(0, performance.now() - timerStartedAt);
    remainingMs = Math.max(200, remainingMs - elapsed);
    clearTimeout(timer);
    timer = null;
  };

  const resumeTimer = () => {
    if (destroyed || hovered || focused || timer !== null || remainingMs <= 0) return;
    const runSeq = seq;
    const ms = remainingMs;
    timerStartedAt = performance.now();
    timer = setTimeout(() => {
      timer = null;
      remainingMs = 0;
      if (!destroyed && seq === runSeq) dismiss();
    }, ms);
  };

  const setText = (text) => {
    if (!textNode) return;
    if (textNode.classList?.contains('ds-blur-swap') && state !== 'idle') {
      swapText(textNode, String(text));
    } else {
      cancelSwapOn(textNode);
      textNode.textContent = String(text);
    }
  };

  const setDelta = (delta) => {
    if (!deltaNode) return;
    deltaNode.textContent = delta ? String(delta) : '';
  };

  const applyState = (next) => {
    const prev = state;
    state = next;
    el.dataset.state = next;
    el.setAttribute('aria-busy', String(next === 'busy'));
    if (prev !== next) onState?.(next, prev);
  };

  const busy = (text) => {
    if (destroyed) return 0;
    clearTimer();
    const runSeq = ++seq;
    setText(text ?? 'Working…');
    setDelta('');
    applyState('busy');
    return runSeq;
  };

  const done = (text, { delta = '', autoDismiss = 2400 } = {}) => {
    if (destroyed) return 0;
    clearTimer();
    const runSeq = ++seq;
    setText(text ?? 'Done');
    setDelta(delta);
    applyState('done');
    scheduleDismiss(autoDismiss, runSeq);
    return runSeq;
  };

  const error = (text, { autoDismiss = 3200 } = {}) => {
    if (destroyed) return 0;
    clearTimer();
    const runSeq = ++seq;
    setText(text ?? 'Action failed');
    setDelta('');
    applyState('error');
    scheduleDismiss(autoDismiss, runSeq);
    return runSeq;
  };

  const dismiss = () => {
    if (destroyed) return;
    clearTimer();
    cancelSwapOn(textNode);
    hovered = false;
    focused = false;
    seq += 1;
    applyState('idle');
  };

  const run = async (busyText, taskFn, {
    doneText = 'Done',
    delta = '',
    errorText = 'Action failed',
    autoDismiss = 2400,
  } = {}) => {
    if (destroyed) return { ok: false };
    const runSeq = busy(busyText);
    try {
      const value = await taskFn?.();
      if (destroyed || seq !== runSeq) return { ok: false, stale: true };
      const finalText = typeof doneText === 'function' ? doneText(value) : doneText;
      const finalDelta = typeof delta === 'function' ? delta(value) : delta;
      done(finalText, { delta: finalDelta, autoDismiss });
      return { ok: true, value };
    } catch (err) {
      if (destroyed || seq !== runSeq) return { ok: false, stale: true };
      const finalErr = typeof errorText === 'function' ? errorText(err) : errorText;
      error(finalErr, { autoDismiss: autoDismiss > 0 ? Math.max(autoDismiss, 3000) : 0 });
      return { ok: false, error: err };
    }
  };

  const onEnter = () => { hovered = true; pauseTimer(); };
  const onLeave = () => { hovered = false; resumeTimer(); };
  const onFocusIn = () => { focused = true; pauseTimer(); };
  const onFocusOut = (e) => {
    if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
    focused = false;
    resumeTimer();
  };

  const destroy = registerAgentViz(el, 'asyncPill', () => {
    if (destroyed) return;
    destroyed = true;
    clearTimer();
    hovered = false;
    focused = false;
    el.removeEventListener('pointerenter', onEnter);
    el.removeEventListener('pointerleave', onLeave);
    el.removeEventListener('focusin', onFocusIn);
    el.removeEventListener('focusout', onFocusOut);
    cancelSwapOn(textNode);
  });

  el.addEventListener('pointerenter', onEnter);
  el.addEventListener('pointerleave', onLeave);
  el.addEventListener('focusin', onFocusIn);
  el.addEventListener('focusout', onFocusOut);
  el.dataset.state = 'idle';
  el.setAttribute('aria-busy', 'false');

  return {
    busy,
    done,
    error,
    run,
    dismiss,
    state: () => state,
    destroy,
  };
}
/*DS-MORE-END*/

// One active controller per (root, kind): re-initializing tears down the prior binding first.
// destroy() flushes any pending undoAction commit and isolates destroyed instances from mutating DOM.
const agentVizInstances = new WeakMap();
function registerAgentViz(el, kind, destroy) {
  let map = agentVizInstances.get(el);
  if (!map) { map = new Map(); agentVizInstances.set(el, map); }
  const prev = map.get(kind);
  if (prev) prev();
  const teardown = () => {
    if (map.get(kind) === teardown) map.delete(kind);
    destroy();
  };
  map.set(kind, teardown);
  return teardown;
}

// ---------- Ref-17: velocity-preserving spring, two-layer autoHeight, Sonner toastStack, Vaul drawer, NumberFlow ----------

const SPRING_TIER_DEFAULTS = {
  quick: { duration: 270, bounce: 0 },
  standard: { duration: 380, bounce: 0 },
  pop: { duration: 450, bounce: 0.25 },
  reveal: { duration: 600, bounce: 0 },
};
const SPRING_TRANSFORM_KEYS = ['x', 'y', 'scale', 'rotate'];
const SPRING_DEFAULTS = { x: 0, y: 0, scale: 1, rotate: 0, opacity: 1 };
const springStates = new WeakMap();

function resolveSpringPhysics({ stiffness, damping, mass, duration, bounce, tier = 'standard' }) {
  const motionScale = typeof document !== 'undefined'
    ? Math.max(0.2, msVar(document.documentElement, '--motion-scale', 1))
    : 1;
  if (Number.isFinite(stiffness) || Number.isFinite(damping)) {
    const k = Number.isFinite(stiffness) ? Math.max(1, stiffness) : 300;
    const d = Number.isFinite(damping) ? Math.max(1, damping) : 2 * Math.sqrt(k);
    return { stiffness: k, damping: d, mass: Number.isFinite(mass) ? Math.max(0.1, mass) : 1, timeScale: motionScale };
  }
  const preset = SPRING_TIER_DEFAULTS[tier] || SPRING_TIER_DEFAULTS.standard;
  const rawDurMs = Number.isFinite(duration)
    ? duration
    : (typeof document !== 'undefined'
      ? msVar(document.documentElement, `--motion-spring-${tier}-duration`, preset.duration)
      : preset.duration);
  const rawBounce = Number.isFinite(bounce)
    ? bounce
    : (typeof document !== 'undefined'
      ? msVar(document.documentElement, `--motion-spring-${tier}-bounce`, preset.bounce)
      : preset.bounce);
  const durSec = Math.max(0.08, (rawDurMs * motionScale) / 1000);
  const b = Math.max(-0.5, Math.min(0.85, rawBounce));
  // Matches scripts/lib/tokens.mjs SwiftUI spring formula so stiffness/damping never triggers motion-dom's velocity-dropping duration mode.
  const k = (2 * Math.PI / durSec) ** 2;
  const d = 2 * (1 - b) * Math.sqrt(k);
  return { stiffness: k, damping: d, mass: 1, timeScale: 1 };
}

function buildSpringTransform(vals) {
  const parts = [];
  if (vals.x !== 0 || vals.y !== 0) parts.push(`translate3d(${vals.x.toFixed(2)}px, ${vals.y.toFixed(2)}px, 0)`);
  if (vals.scale !== 1) parts.push(`scale(${vals.scale.toFixed(4)})`);
  if (vals.rotate !== 0) parts.push(`rotate(${vals.rotate.toFixed(2)}deg)`);
  return parts.length ? parts.join(' ') : 'none';
}

function sampleSpringChannel(entry, elapsedMs) {
  const scaledT = elapsedMs / entry.timeScale;
  const snap = entry.gen.next(scaledT);
  const done = Boolean(snap.done);
  const value = done ? entry.target : Number(snap.value);
  const velocity = done
    ? 0
    : (typeof entry.gen.velocity === 'function' ? Number(entry.gen.velocity(scaledT)) / entry.timeScale : 0);
  return { value, velocity, done };
}

function measureSpringSettleMs(gen, timeScale) {
  let t = 0;
  while (t < 2000) {
    const snap = gen.next(t / timeScale);
    if (snap.done) break;
    t += 16;
  }
  return Math.min(2000, Math.max(60, t));
}

function springElapsedMs(run) {
  const raw = run?.anim?.currentTime;
  if (raw != null) {
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.max(0, n);
  }
  return Math.max(0, performance.now() - run.startTime);
}

/**
 * Interruptible velocity-preserving spring powered by the vendored MIT `motion-dom` analytical spring solver.
 * Animates multi-axis transform channels (`x`, `y`, `scale`, `rotate`) in one compositor-thread WAAPI animation
 * and `opacity` independently. Mid-flight interruptions sample live compositor `currentTime` + analytical velocity
 * and preserve momentum smoothly without jumping backward or cancelling untouched channels.
 */
export function spring(el, targetProps = {}, { stiffness, damping, mass, duration, bounce, tier = 'standard', velocity, onComplete } = {}) {
  const targetEl = typeof el === 'string' ? document.querySelector(el) : el;
  if (!targetEl) {
    return { finished: Promise.resolve(false), cancel() {}, value: () => ({ ...SPRING_DEFAULTS }) };
  }
  const kernel = motionKernel();
  let st = springStates.get(targetEl);
  if (!st) {
    st = {
      values: { ...SPRING_DEFAULTS },
      transformRun: null,
      opacityRun: null,
      reducedFadeAnim: null,
      seq: 0,
    };
    springStates.set(targetEl, st);
  }
  const runSeq = ++st.seq;
  const velOverrides = typeof velocity === 'number' ? null : (velocity && typeof velocity === 'object' ? velocity : null);
  const scalarVel = typeof velocity === 'number' ? velocity : null;

  const nextTargets = {};
  for (const k of [...SPRING_TRANSFORM_KEYS, 'opacity']) {
    if (Number.isFinite(targetProps[k])) nextTargets[k] = Number(targetProps[k]);
  }
  const transformRequested = SPRING_TRANSFORM_KEYS.filter((k) => k in nextTargets);
  const opacityRequested = 'opacity' in nextTargets;

  // Only sample and cancel the channel group actually being updated, preserving untouched active channels & targets.
  const liveVel = { x: 0, y: 0, scale: 0, rotate: 0, opacity: 0 };
  const inheritedTransformTargets = {};
  if (transformRequested.length && st.transformRun) {
    const run = st.transformRun;
    const elapsed = springElapsedMs(run);
    for (const [k, entry] of run.gens) {
      const s = sampleSpringChannel(entry, elapsed);
      st.values[k] = s.value;
      liveVel[k] = s.velocity;
      if (!s.done && !(k in nextTargets)) inheritedTransformTargets[k] = entry.target;
    }
    try { run.anim?.cancel(); } catch { /* ignore */ }
    st.transformRun = null;
  }
  if (opacityRequested) {
    if (st.reducedFadeAnim) {
      try { st.reducedFadeAnim.cancel(); } catch { /* ignore */ }
      st.reducedFadeAnim = null;
    }
    if (st.opacityRun) {
      const run = st.opacityRun;
      const elapsed = springElapsedMs(run);
      const s = sampleSpringChannel(run.entry, elapsed);
      st.values.opacity = s.value;
      liveVel.opacity = s.velocity;
      try { run.anim?.cancel(); } catch { /* ignore */ }
      st.opacityRun = null;
    }
  }

  const commitFinal = () => {
    if (transformRequested.length) {
      for (const k of Object.keys(inheritedTransformTargets)) st.values[k] = inheritedTransformTargets[k];
      for (const k of transformRequested) st.values[k] = nextTargets[k];
      targetEl.style.transform = buildSpringTransform(st.values);
    }
    if (opacityRequested) {
      st.values.opacity = Math.max(0, Math.min(1, nextTargets.opacity));
      targetEl.style.opacity = String(st.values.opacity);
    }
  };

  if (reduce() || typeof targetEl.animate !== 'function' || typeof kernel.spring !== 'function') {
    const prevOpacity = st.values.opacity;
    commitFinal();
    if (reduce() && opacityRequested && typeof targetEl.animate === 'function' && Math.abs(st.values.opacity - prevOpacity) > 0.001) {
      const fadeAnim = targetEl.animate(
        [{ opacity: prevOpacity }, { opacity: st.values.opacity }],
        { duration: Math.min(120, msVar(targetEl, '--ds-fade', 120)), easing: 'ease-out' },
      );
      st.reducedFadeAnim = fadeAnim;
      const finished = fadeAnim.finished.then(() => {
        const active = st.reducedFadeAnim === fadeAnim;
        if (active) st.reducedFadeAnim = null;
        if (active) onComplete?.();
        return active;
      }, () => false);
      return {
        finished,
        cancel: () => {
          if (st.reducedFadeAnim === fadeAnim) st.reducedFadeAnim = null;
          try { fadeAnim.cancel(); } catch { /* ignore */ }
        },
        value: () => ({ ...st.values }),
      };
    }
    onComplete?.();
    return { finished: Promise.resolve(true), cancel() {}, value: () => ({ ...st.values }) };
  }

  const phys = resolveSpringPhysics({ stiffness, damping, mass, duration, bounce, tier });
  const promises = [];
  const activeAnims = [];
  let cancelled = false;

  // Build unified multi-axis transform WAAPI keyframes only when transform channels are requested.
  const activeTransformKeys = transformRequested.length
    ? SPRING_TRANSFORM_KEYS.filter((k) => k in nextTargets || k in inheritedTransformTargets || Math.abs(liveVel[k]) > 0.5)
    : [];
  if (activeTransformKeys.length) {
    const gens = new Map();
    let maxT = 0;
    for (const k of activeTransformKeys) {
      const from = st.values[k];
      const to = k in nextTargets ? nextTargets[k] : (k in inheritedTransformTargets ? inheritedTransformTargets[k] : from);
      const v0 = velOverrides && Number.isFinite(velOverrides[k])
        ? velOverrides[k]
        : (scalarVel !== null && k in nextTargets ? scalarVel : liveVel[k]);
      const isScale = k === 'scale';
      const gen = kernel.spring({
        keyframes: [from, to],
        stiffness: phys.stiffness,
        damping: phys.damping,
        mass: phys.mass,
        velocity: v0 * phys.timeScale,
        restDelta: isScale ? 0.0005 : 0.05,
        restSpeed: isScale ? 0.005 : 0.5,
      });
      gens.set(k, { gen, target: to, timeScale: phys.timeScale });
      maxT = Math.max(maxT, measureSpringSettleMs(gen, phys.timeScale));
    }
    const steps = Math.max(24, Math.min(60, Math.ceil(maxT / 16)));
    const frames = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * maxT;
      const frameVals = { ...st.values };
      for (const [k, entry] of gens) {
        frameVals[k] = i === steps ? entry.target : sampleSpringChannel(entry, t).value;
      }
      frames.push({ transform: buildSpringTransform(frameVals) });
    }
    const anim = targetEl.animate(frames, { duration: maxT, easing: 'linear' });
    const runObj = { gens, anim, startTime: performance.now(), duration: maxT };
    st.transformRun = runObj;
    activeAnims.push(anim);
    promises.push(anim.finished.then(() => {
      if (cancelled || st.transformRun !== runObj) return false;
      for (const [k, entry] of gens) st.values[k] = entry.target;
      targetEl.style.transform = buildSpringTransform(st.values);
      st.transformRun = null;
      return true;
    }, () => false));
  }

  // Independent opacity channel so opacity never collides with transform keyframes.
  if (opacityRequested) {
    const from = st.values.opacity;
    const to = Math.max(0, Math.min(1, nextTargets.opacity));
    const v0 = velOverrides && Number.isFinite(velOverrides.opacity)
      ? velOverrides.opacity
      : (scalarVel !== null && !transformRequested.length ? scalarVel : liveVel.opacity);
    const gen = kernel.spring({
      keyframes: [from, to],
      stiffness: phys.stiffness,
      damping: phys.damping,
      mass: phys.mass,
      velocity: v0 * phys.timeScale,
      restDelta: 0.001,
      restSpeed: 0.01,
    });
    const entry = { gen, target: to, timeScale: phys.timeScale };
    const maxT = measureSpringSettleMs(gen, phys.timeScale);
    const steps = Math.max(16, Math.min(48, Math.ceil(maxT / 16)));
    const frames = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * maxT;
      const val = i === steps ? to : Math.max(0, Math.min(1, sampleSpringChannel(entry, t).value));
      frames.push({ opacity: val });
    }
    const anim = targetEl.animate(frames, { duration: maxT, easing: 'linear' });
    const runObj = { entry, anim, startTime: performance.now(), duration: maxT };
    st.opacityRun = runObj;
    activeAnims.push(anim);
    promises.push(anim.finished.then(() => {
      if (cancelled || st.opacityRun !== runObj) return false;
      st.values.opacity = to;
      targetEl.style.opacity = String(to);
      st.opacityRun = null;
      return true;
    }, () => false));
  }

  const finished = promises.length
    ? Promise.all(promises).then((res) => {
      const ok = !cancelled && res.every(Boolean);
      if (ok) onComplete?.();
      return ok;
    })
    : Promise.resolve(true);

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    if (st.transformRun && activeAnims.includes(st.transformRun.anim)) {
      const run = st.transformRun;
      const elapsed = springElapsedMs(run);
      for (const [k, entry] of run.gens) st.values[k] = sampleSpringChannel(entry, elapsed).value;
      targetEl.style.transform = buildSpringTransform(st.values);
      st.transformRun = null;
    }
    if (st.opacityRun && activeAnims.includes(st.opacityRun.anim)) {
      const run = st.opacityRun;
      const elapsed = springElapsedMs(run);
      st.values.opacity = Math.max(0, Math.min(1, sampleSpringChannel(run.entry, elapsed).value));
      targetEl.style.opacity = String(st.values.opacity);
      st.opacityRun = null;
    }
    for (const a of activeAnims) { try { a.cancel(); } catch { /* ignore */ } }
  };

  const value = () => {
    const out = { ...st.values };
    if (st.transformRun) {
      const run = st.transformRun;
      const elapsed = springElapsedMs(run);
      for (const [k, entry] of run.gens) out[k] = sampleSpringChannel(entry, elapsed).value;
    }
    if (st.opacityRun) {
      const run = st.opacityRun;
      const elapsed = springElapsedMs(run);
      out.opacity = Math.max(0, Math.min(1, sampleSpringChannel(run.entry, elapsed).value));
    }
    return out;
  };

  return { finished, cancel, value };
}

/**
 * Smooth auto-height container using a strict two-layer DOM contract: `root` is the outer clipping/height wrapper,
 * while ResizeObserver ONLY observes the inner natural-flow content element (`content` option, `:scope > [data-ds-auto-height-content]`,
 * or `root.firstElementChild` — never `root` itself) so animating height never triggers a ResizeObserver feedback loop.
 */
export function autoHeight(root, { content, duration, easing, clip = true } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const inner = content || el.querySelector(':scope > [data-ds-auto-height-content]') || el.firstElementChild;
  if (!inner || inner === el || typeof ResizeObserver === 'undefined') {
    return { measure: () => el.getBoundingClientRect?.().height || 0, destroy() {} };
  }

  let destroyed = false;
  let initialized = false;
  let lastHeight = 0;
  let activeAnim = null;
  let animSeq = 0;
  let savedOverflow = null;

  const extraVerticalBox = () => {
    if (typeof getComputedStyle !== 'function') return { isBorderBox: false, extra: 0 };
    const cs = getComputedStyle(el);
    const extra = (parseFloat(cs.paddingTop) || 0)
      + (parseFloat(cs.paddingBottom) || 0)
      + (parseFloat(cs.borderTopWidth) || 0)
      + (parseFloat(cs.borderBottomWidth) || 0);
    return { isBorderBox: cs.boxSizing === 'border-box', extra };
  };

  const measureTarget = () => {
    const { isBorderBox, extra } = extraVerticalBox();
    return inner.getBoundingClientRect().height + (isBorderBox ? extra : 0);
  };

  const measureCurrentElHeight = () => {
    const { isBorderBox, extra } = extraVerticalBox();
    const h = el.getBoundingClientRect().height;
    return isBorderBox ? h : Math.max(0, h - extra);
  };

  const restoreStyles = () => {
    el.style.height = '';
    if (savedOverflow !== null) {
      el.style.overflow = savedOverflow;
      savedOverflow = null;
    }
  };

  const ro = new ResizeObserver(() => {
    if (destroyed) return;
    // Hidden element (display: none): reset baseline so showing again never triggers a spurious 0 -> H animation.
    if (typeof inner.getClientRects === 'function' && inner.getClientRects().length === 0) {
      if (activeAnim) {
        try { activeAnim.cancel(); } catch { /* ignore */ }
        activeAnim = null;
      }
      restoreStyles();
      initialized = false;
      lastHeight = 0;
      return;
    }
    const toH = measureTarget();
    if (!initialized) {
      initialized = true;
      lastHeight = toH;
      return;
    }
    if (Math.abs(toH - lastHeight) < 1) return;
    // When idle (height: auto), layout has already grown to toH before RO fires, so start from lastHeight;
    // when interrupting an in-flight animation, capture the live animated height in the matching box-sizing model.
    const fromH = activeAnim ? measureCurrentElHeight() : lastHeight;
    lastHeight = toH;
    if (activeAnim) {
      try { activeAnim.cancel(); } catch { /* ignore */ }
      activeAnim = null;
    }
    if (reduce() || typeof el.animate !== 'function' || Math.abs(toH - fromH) < 1) {
      restoreStyles();
      return;
    }
    const seq = ++animSeq;
    if (clip && savedOverflow === null) {
      savedOverflow = el.style.overflow;
      el.style.overflow = 'hidden';
    }
    const dur = duration ?? msVar(el, '--ds-standard', 510);
    const ease = easing ?? springEase('standard');
    const anim = el.animate(
      [{ height: `${fromH.toFixed(2)}px` }, { height: `${toH.toFixed(2)}px` }],
      { duration: dur, easing: ease },
    );
    activeAnim = anim;
    anim.finished.then(() => {
      if (destroyed || animSeq !== seq) return;
      activeAnim = null;
      restoreStyles();
    }, () => {
      if (destroyed || animSeq !== seq) return;
      activeAnim = null;
      restoreStyles();
    });
  });

  ro.observe(inner);

  const destroy = registerAgentViz(el, 'autoHeight', () => {
    if (destroyed) return;
    destroyed = true;
    ro.disconnect();
    if (activeAnim) {
      try { activeAnim.cancel(); } catch { /* ignore */ }
      activeAnim = null;
    }
    restoreStyles();
  });

  return {
    measure: measureTarget,
    destroy,
  };
}

let sharedToastStack = null;
function getDefaultToastStack() {
  if (!sharedToastStack || !sharedToastStack.el?.isConnected) {
    sharedToastStack = toastStack();
  }
  return sharedToastStack;
}

/**
 * Sonner-style Top-Layer stacked depth toast controller (`popover="manual"` with Safari 16 `data-open` fallback).
 * Keeps up to `maxVisible` toasts cascaded at the bottom; hovering or focusing expands every visible card by its
 * measured height and pauses auto-dismiss timers; directed downward swipe (`dy >= 48` or `dy >= 12 && vel > 0.11`)
 * dismisses smoothly while upward pulls rubber-band back.
 */
export function toastStack({ maxVisible = 3, gap = 10, duration = 4500 } = {}) {
  const stackEl = document.createElement('div');
  stackEl.className = 'ds-toast-stack';
  stackEl.setAttribute('role', 'region');
  stackEl.setAttribute('aria-label', 'Notifications');
  if ('popover' in HTMLElement.prototype) stackEl.popover = 'manual';
  keepPresses(stackEl);
  document.body.append(stackEl);

  let seq = 0;
  let items = [];
  let expanded = false;
  let hovered = false;
  let destroyed = false;
  let popShown = false;
  let leavingCount = 0;
  let focusBack = null;

  const pauseAll = () => {
    const now = performance.now();
    for (const item of items) {
      if (!item.timer) continue;
      clearTimeout(item.timer);
      item.timer = 0;
      item.left = Math.max(0, item.left - (now - item.started));
    }
  };

  const resumeAll = () => {
    if (expanded || destroyed) return;
    const now = performance.now();
    for (const item of items) {
      if (item.leaving || item.timer || item.duration <= 0) continue;
      item.started = now;
      item.timer = setTimeout(() => dismiss(item.id, 'timeout'), Math.max(item.left, 1200));
    }
  };

  const syncPopover = () => {
    if (items.length || leavingCount > 0) {
      if (!stackEl.hasAttribute('data-open')) {
        placeToast(stackEl);
        offsetToastStack(stackEl);
        stackEl.setAttribute('data-open', '');
        if (typeof stackEl.showPopover === 'function') {
          try { stackEl.showPopover(); popShown = true; } catch { popShown = false; }
        }
      }
    } else if (stackEl.hasAttribute('data-open') || popShown) {
      stackEl._dsHostWatch?.disconnect();
      if (typeof stackEl.hidePopover === 'function' && (popShown || isPopoverOpen(stackEl))) {
        try { stackEl.hidePopover(); } catch { /* ignore */ }
      }
      popShown = false;
      hovered = false;
      expanded = false;
      stackEl.removeAttribute('data-open');
      if (stackEl.parentNode !== document.body) document.body.append(stackEl);
    }
  };

  const layout = () => {
    if (destroyed) return;
    syncPopover();
    stackEl.dataset.expanded = String(expanded);
    let accY = 0;
    items.forEach((item, idx) => {
      const visible = idx < maxVisible;
      item.el.dataset.index = String(idx);
      item.el.dataset.visible = String(visible);
      if (!visible && item.el.contains(document.activeElement)) {
        const next = stackEl.querySelector('[data-visible="true"]:not([data-leaving]) button') || items[0].el;
        if (next === items[0].el) next.tabIndex = -1;
        next.focus({ preventScroll: true });
      }
      item.el.inert = !visible;
      item.el.dataset.behind = String(idx > 0);
      item.el.style.zIndex = String(items.length - idx);
      if (!visible) {
        item.el.style.setProperty('--stack-y', `${-10 * maxVisible}px`);
        item.el.style.setProperty('--stack-scale', String(Math.max(0.8, 1 - 0.05 * maxVisible)));
        item.el.style.setProperty('--stack-opacity', '0');
        return;
      }
      if (expanded) {
        item.el.style.setProperty('--stack-y', `${-accY}px`);
        item.el.style.setProperty('--stack-scale', '1');
        item.el.style.setProperty('--stack-opacity', '1');
        accY += (item.el.offsetHeight || 48) + gap;
      } else {
        item.el.style.setProperty('--stack-y', `${-10 * idx}px`);
        item.el.style.setProperty('--stack-scale', String(Math.max(0.85, 1 - 0.05 * idx)));
        item.el.style.setProperty('--stack-opacity', String(Math.max(0.55, 1 - 0.14 * idx)));
      }
    });
    const totalH = expanded && accY > 0 ? Math.max(0, accY - gap) : 0;
    stackEl.style.setProperty('--stack-height', `${totalH}px`);
  };

  const setExpanded = (next) => {
    if (destroyed || expanded === next) return;
    expanded = next;
    if (expanded) pauseAll();
    else resumeAll();
    layout();
  };

  const onEnter = () => { hovered = true; setExpanded(true); };
  const onLeave = () => {
    hovered = false;
    if (!stackEl.contains(document.activeElement)) setExpanded(false);
  };
  const onFocusIn = (e) => {
    if (e.relatedTarget && !stackEl.contains(e.relatedTarget)) focusBack = e.relatedTarget;
    setExpanded(true);
  };
  const onFocusOut = (e) => {
    if (!stackEl.contains(e.relatedTarget) && !hovered) setExpanded(false);
  };
  stackEl.addEventListener('pointerenter', onEnter);
  stackEl.addEventListener('pointerleave', onLeave);
  stackEl.addEventListener('focusin', onFocusIn);
  stackEl.addEventListener('focusout', onFocusOut);

  const removeItemNode = (item) => {
    if (item._removed) return;
    item._removed = true;
    item.el.remove();
    if (item.leaving) {
      leavingCount = Math.max(0, leavingCount - 1);
      if (!destroyed) syncPopover();
    }
  };

  const dismiss = (id, reason = 'dismiss') => {
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    const [item] = items.splice(idx, 1);
    if (item.timer) { clearTimeout(item.timer); item.timer = 0; }
    const hadFocus = item.el.contains(document.activeElement);
    // One behind the front one takes no taps, and its pane would lie over the front one.
    const pane = reduce() || (idx > 0 && !expanded) ? null : cover(stackEl, item.el.getBoundingClientRect());
    item.leaving = true;
    leavingCount += 1;
    item.el.dataset.leaving = 'true';
    item.el.inert = true;
    if (!items.length) {
      expanded = false;
      hovered = false;
    }
    layout();
    if (hadFocus) {
      const nextBtn = items[0]?.el.querySelector('button, [href], [tabindex]');
      if (nextBtn) nextBtn.focus({ preventScroll: true });
      else if (focusBack?.isConnected) focusBack.focus({ preventScroll: true });
    }
    try {
      if (typeof item.onDismiss === 'function') item.onDismiss(reason);
    } finally {
      if (reduce()) {
        removeItemNode(item);
      } else {
        settle(item.el, msVar(item.el, '--ds-standard-exit', 260)).then(() => { pane?.remove(); removeItemNode(item); });
      }
    }
    return true;
  };

  const wireItemDrag = (item) => {
    const { el } = item;
    const shift = (y) => `translate3d(0, calc(var(--stack-y, 0px) + ${y.toFixed(2)}px), 0) scale(var(--stack-scale, 1))`;
    dragAway(el, {
      ...TOAST_DRAG,
      start: (e) => !item.leaving && !e.target.closest('button, a'),
      shift,
      live: (m) => m.y - (parseFloat(el.style.getPropertyValue('--stack-y')) || 0),
      size: () => el.offsetHeight,
      away: (pos, velocity) => {
        const out = el.offsetHeight * 1.4;
        el.removeAttribute('data-dragging');
        el.style.transform = '';
        if (!reduce()) springTo(el, pos, Math.max(out, pos + 40), { velocity, duration: throwMs(el, out, velocity), rest: 1, frame: (y) => ({ transform: shift(y) }) });
        dismiss(item.id, 'swipe');
      },
    });
  };

  const push = (message, { action, symbol, duration: itemDur, onDismiss } = {}) => {
    if (destroyed) return 0;
    const id = ++seq;
    const el = document.createElement('div');
    el.className = 'ds-toast-stack__item';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (!reduce()) el.dataset.entering = 'true';
    if (symbol instanceof Node) el.append(symbol.cloneNode(true));
    const msg = document.createElement('span');
    msg.className = 'ds-toast-stack__msg';
    msg.textContent = String(message ?? '');
    el.append(msg);
    const dur = itemDur ?? (action ? Math.max(5000, duration) : duration);
    const item = {
      id,
      el,
      duration: dur,
      left: dur,
      started: performance.now(),
      timer: 0,
      leaving: false,
      onDismiss: typeof onDismiss === 'function' ? onDismiss : null,
    };
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ds-toast-stack__action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        if (dismiss(id, 'action')) action.run?.();
      });
      el.append(btn);
    }
    wireItemDrag(item);
    items.unshift(item);
    stackEl.append(el);
    layout();
    if (!reduce()) {
      requestAnimationFrame(() => {
        if (!destroyed && !item.leaving) el.removeAttribute('data-entering');
      });
    }
    if (!expanded && dur > 0) {
      item.timer = setTimeout(() => dismiss(id, 'timeout'), dur);
    }
    return id;
  };

  const clear = () => {
    for (const item of [...items]) dismiss(item.id, 'clear');
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    for (const item of items) {
      if (item.timer) clearTimeout(item.timer);
      item.el.remove();
    }
    items = [];
    stackEl._dsHostWatch?.disconnect();
    stackEl.removeEventListener('pointerenter', onEnter);
    stackEl.removeEventListener('pointerleave', onLeave);
    stackEl.removeEventListener('focusin', onFocusIn);
    stackEl.removeEventListener('focusout', onFocusOut);
    if (typeof stackEl.hidePopover === 'function' && (popShown || isPopoverOpen(stackEl))) {
      try { stackEl.hidePopover(); } catch { /* ignore */ }
    }
    stackEl.remove();
    if (sharedToastStack && sharedToastStack.el === stackEl) sharedToastStack = null;
  };

  return {
    el: stackEl,
    push,
    dismiss,
    clear,
    destroy,
    count: () => items.length,
    isExpanded: () => expanded,
  };
}

/**
 * Vaul-style native Top-Layer side drawer (`<dialog class="ds-drawer">`).
 * Supports directional velocity swipe-to-dismiss (touch/pen anywhere or mouse on handle/leading edge, 8px directional
 * lock, horizontal scroll-chain preservation, `0.40 px/ms` flick threshold + `>= 16px`), optional reference-counted
 * `[data-ds-drawer-stage]` recession, IME-safe Escape, backdrop click, and full focus restoration.
 */
export function drawer(root, { stage, side, onOpen, onClose } = {}) {
  const el = typeof root === 'string' ? document.querySelector(root) : root;
  if (!el) return null;
  const resolvedSide = side || (el.dataset.side === 'left' ? 'left' : 'right');
  el.dataset.side = resolvedSide;

  let destroyed = false;
  let composing = false;
  let lastTrigger = null;
  let activeStage = null;

  const releaseStage = () => {
    if (!activeStage) return;
    stageRelease(activeStage);
    activeStage = null;
  };

  const open = (trigger = document.activeElement) => {
    if (destroyed || el.open) return false;
    const was = panel.motion();
    lastTrigger = trigger;
    el.showModal();
    releaseStage();
    if (destroyed || !el.open || !el.isConnected) { lastTrigger = null; return false; }
    panel.enter(was);
    activeStage = resolveStage(stage !== undefined ? stage : el.dataset.dsStage);
    stageAcquire(activeStage);
    const first = el.querySelector('[autofocus]') || el.querySelector('.ds-drawer__title');
    if (first) {
      if (!first.hasAttribute('tabindex') && !first.matches('button, input, select, textarea, a[href]')) first.tabIndex = -1;
      first.focus({ preventScroll: true });
    }
    onOpen?.();
    return true;
  };

  const close = ({ restoreFocus = true } = {}, pos, velocity) => {
    if (destroyed || !el.open) return false;
    releaseStage();
    panel.leave(pos, velocity);
    if (restoreFocus && lastTrigger?.isConnected) lastTrigger.focus({ preventScroll: true });
    onClose?.();
    return true;
  };

  const onCompStart = () => { composing = true; };
  const onCompEnd = () => { composing = false; };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && (composing || e.isComposing || e.keyCode === 229)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onCancel = (e) => {
    e.preventDefault();
    if (composing) return;
    close();
  };
  const onNativeClose = () => { if (!el.open) releaseStage(); };
  const onBackdropClick = (e) => {
    if (e.target !== el) return;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  };

  const panel = sidePanel(el, {
    axis: 'x',
    dir: () => (resolvedSide === 'right' ? 1 : -1),
    slop: 8,
    far: 96,
    shift: (d) => `translate3d(${(resolvedSide === 'right' ? d : -d).toFixed(2)}px, 0, 0)`,
    stage: () => activeStage,
    start: (e) => {
      if (destroyed || !el.open || e.target.closest('button, a, input, select, textarea, label, [role="switch"]')) return false;
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (e.target === el && !inside) return false;
      if (e.pointerType !== 'mouse' || e.target.closest('.ds-drawer__handle, [data-ds-drawer-handle]')) return true;
      return inside && (resolvedSide === 'right' ? e.clientX - r.left <= 16 : r.right - e.clientX <= 16);
    },
    lock: (dx, dy, e) => {
      if (Math.hypot(dx, dy) < 8) return 0;
      if (Math.abs(dx) <= Math.abs(dy) * 1.2 || canScrollHorizontally(e.target, el, dx)) return null;
      return (resolvedSide === 'right' ? dx : -dx) >= 0 ? 1 : -1;
    },
    away: (pos, velocity) => close({}, pos, velocity),
  });

  el.addEventListener('compositionstart', onCompStart);
  el.addEventListener('compositionend', onCompEnd);
  el.addEventListener('keydown', onKeyDown);
  el.addEventListener('cancel', onCancel);
  el.addEventListener('close', onNativeClose);
  el.addEventListener('click', onBackdropClick);

  const destroy = registerAgentViz(el, 'drawer', () => {
    if (destroyed) return;
    destroyed = true;
    el.removeEventListener('compositionstart', onCompStart);
    el.removeEventListener('compositionend', onCompEnd);
    el.removeEventListener('keydown', onKeyDown);
    el.removeEventListener('cancel', onCancel);
    el.removeEventListener('close', onNativeClose);
    el.removeEventListener('click', onBackdropClick);
    panel.destroy();
    el.removeAttribute('data-dragging');
    el.style.transform = '';
    if (el.open) el.close();
    releaseStage();
    if (el._dsDrawer === api) delete el._dsDrawer;
  });

  const api = {
    el,
    open,
    close: (opts) => close(opts),
    isOpen: () => Boolean(el.open),
    destroy,
  };
  el._dsDrawer = api;
  return api;
}

/** Opens a dialog.ds-drawer (lazily initializing via `drawer()` if not already wired). */
export function openDrawer(elOrSelector, trigger = document.activeElement, opts) {
  const el = typeof elOrSelector === 'string' ? document.querySelector(elOrSelector) : elOrSelector;
  if (!el) return null;
  const api = el._dsDrawer || drawer(el, opts);
  api?.open(trigger);
  return api;
}

/** Closes an open dialog.ds-drawer cleanly and releases stage recession. */
export function closeDrawer(elOrSelector, opts) {
  const el = typeof elOrSelector === 'string' ? document.querySelector(elOrSelector) : elOrSelector;
  if (!el) return false;
  if (el._dsDrawer) return el._dsDrawer.close(opts);
  if (el.open) { el.close(); return true; }
  return false;
}

/*DS-MORE-START*/
/**
 * Mounts or updates a vendored MIT `<number-flow>` continuous spinning counter inside `root`, configured with
 * spring timings, `respectMotionPreference = true`, `tabular-nums`, optional `continuous` plugin,
 * and optional CSP `nonce` (applied BEFORE the first `update()` so Shadow DOM `<style>` carries the nonce).
 */
export function numberFlow(root, value, { format, locales, prefix, suffix, trend, continuous = true, nonce } = {}) {
  const host = typeof root === 'string' ? document.querySelector(root) : root;
  if (!host) return null;
  const kernel = motionKernel();
  const hasCE = typeof customElements !== 'undefined' && Boolean(customElements.get('number-flow'));

  if (!hasCE) {
    let fallback = host.querySelector(':scope > .ds-number-flow-fallback');
    if (!fallback) {
      fallback = document.createElement('span');
      fallback.className = 'ds-number-flow-fallback ds-tabular';
      host.replaceChildren(fallback);
    }
    const state = { format, locales, prefix: prefix ?? '', suffix: suffix ?? '' };
    const fmt = (v, o) => {
      if (o) {
        if (o.format !== undefined) state.format = o.format;
        if (o.locales !== undefined) state.locales = o.locales;
        if (o.prefix !== undefined) state.prefix = o.prefix;
        if (o.suffix !== undefined) state.suffix = o.suffix;
      }
      const n = Number(v);
      const body = Number.isFinite(n) ? new Intl.NumberFormat(state.locales, state.format).format(n) : String(v ?? '');
      return `${state.prefix}${body}${state.suffix}`;
    };
    fallback.textContent = fmt(value);
    return {
      el: fallback,
      update(nextVal, nextOpts) { fallback.textContent = fmt(nextVal, nextOpts); },
      destroy() { fallback.remove(); },
    };
  }

  let nf = host.tagName?.toLowerCase() === 'number-flow' ? host : host.querySelector(':scope > number-flow');
  const created = !nf;
  if (!nf) {
    nf = document.createElement('number-flow');
    host.replaceChildren(nf);
  }

  const applyOptions = (opts, isInit = false) => {
    // Nonce must be set BEFORE the very first update() call so number-flow's Shadow DOM <style> inherits it.
    if (opts.nonce !== undefined && !nf.created) nf.nonce = opts.nonce;
    if (opts.prefix !== undefined) nf.numberPrefix = opts.prefix;
    else if (isInit && created) nf.numberPrefix = '';
    if (opts.suffix !== undefined) nf.numberSuffix = opts.suffix;
    else if (isInit && created) nf.numberSuffix = '';
    if (opts.format !== undefined) nf.format = opts.format;
    if (opts.locales !== undefined) nf.locales = opts.locales;
    if (opts.trend !== undefined) nf.trend = opts.trend;
    nf.respectMotionPreference = true;
    const useCont = opts.continuous !== undefined ? opts.continuous : continuous;
    nf.plugins = useCont && kernel.continuous ? [kernel.continuous] : [];
    const dur = msVar(document.documentElement, '--ds-standard', 510);
    const ease = springEase('standard');
    nf.transformTiming = { duration: dur, easing: ease };
    nf.spinTiming = { duration: dur, easing: ease };
    nf.opacityTiming = { duration: Math.min(240, Math.round(dur * 0.55)), easing: 'ease-out' };
  };

  applyOptions({ format, locales, prefix, suffix, trend, continuous, nonce }, true);
  if (value !== undefined) nf.update(value);

  return {
    el: nf,
    update(nextVal, nextOpts) {
      if (nextOpts) applyOptions(nextOpts, false);
      nf.update(nextVal);
    },
    destroy() {
      if (nf !== host) nf.remove();
    },
  };
}

// ---------- Ref-18 Intelligent UI declarative cross-platform primitives (v1.0) ----------

const IUI_SAFE_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const IUI_CARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const IUI_FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const IUI_TONES = new Set(['neutral', 'accent', 'positive', 'warning', 'danger']);
const IUI_GAPS = new Set(['sm', 'md', 'lg']);
const IUI_TYPES = new Set([
  'stack', 'columns', 'tabs', 'disclosure',
  'metric', 'progress', 'chart', 'diff', 'timeline', 'callout',
  'segmented_toggle', 'linear_stepper', 'option_choice',
]);
const IUI_MAX_DEPTH = 6;
const IUI_MAX_NODES = 64;
const iuiStateStore = new WeakMap();

function iuiIsPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function iuiIsSafeKey(k) {
  return typeof k === 'string' && IUI_SAFE_KEY_RE.test(k) && !IUI_FORBIDDEN_KEYS.has(k);
}

function iuiIsFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function iuiIsStateValue(v) {
  if (typeof v === 'string') return !iuiTooLong(v, 120);
  return iuiIsFiniteNumber(v);
}

// Read the shortest decimal, including scientific notation, before rounding to billionths.
function iuiUnits(value) {
  const [coefficient, exponent = 0] = String(Math.abs(value)).split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = BigInt(whole + fraction);
  const shift = 9 + Number(exponent) - fraction.length;
  const factor = 10n ** BigInt(Math.abs(shift));
  const units = shift >= 0 ? digits * factor : (digits + factor / 2n) / factor;
  return value < 0 ? -units : units;
}

function iuiRoundPrecision(val, decimals) {
  const d = Math.max(0, Math.min(6, Math.round(decimals)));
  const factor = 10 ** d;
  const r = Math.sign(val) * Math.round(Math.abs(val) * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

function iuiTicks(min, max, step) {
  // Beyond the safe integer range the original floating-point track also handles ±1e308.
  if (Math.max(-min, max, step) > Number.MAX_SAFE_INTEGER) {
    const pos = v => Number.isFinite(v - min) ? (v - min) / step : v / step - min / step;
    const last = BigInt(Math.min(Number.MAX_VALUE, Math.floor(pos(max))));
    const index = v => Number.isFinite(v) ? BigInt(Math.min(Number(last), Math.max(0, Math.round(pos(v))))) : 0n;
    return { index, last, at: i => Math.min(max, min + Number(i) * step), places: 0 };
  }
  const base = iuiUnits(min), stride = iuiUnits(step) || 1n;
  const number = units => Number(units + 'e-9');
  const placesOf = units => units === 0n ? 0 : Math.max(0, 9 - String(units).match(/0*$/)[0].length);
  const places = Math.max(placesOf(base), placesOf(stride));
  const top = iuiUnits(max);
  const limit = top - (number(top) > max ? 1n : 0n);
  const last = limit > base ? (limit - base) / stride : 0n;
  const index = v => {
    if (!Number.isFinite(v) || v <= min) return 0n;
    if (v >= max) return last;
    const i = (iuiUnits(v) - base + stride / 2n) / stride;
    return i > last ? last : i;
  };
  const at = i => Math.max(min, Math.min(max, number(base + i * stride)));
  return { at, index, last, places };
}

function iuiClampStep(val, min, max, step) {
  const ticks = iuiTicks(min, max, step);
  return ticks.at(ticks.index(val));
}

function iuiFormatNumber(val, decimals) {
  if (!Number.isFinite(val)) return String(val ?? '');
  if (Number.isInteger(decimals)) {
    const rounded = iuiRoundPrecision(val, decimals);
    return decimals > 0 ? rounded.toFixed(decimals) : String(rounded);
  }
  const rounded = iuiRoundPrecision(val, Math.abs(val - Math.round(val)) < 1e-6 ? 0 : 1);
  return String(rounded);
}

function iuiProgressNumber(value, decimals) {
  const text = iuiFormatNumber(value, decimals);
  return decimals == null && value !== 0 && Number(text) === 0 ? String(value) : text;
}

function iuiEvalFormula(formula, stateMap, fallbackValue) {
  if (!formula) return fallbackValue;
  const rawRef = stateMap.get(formula.ref);
  if (!iuiIsFiniteNumber(rawRef)) return fallbackValue;
  let out = (formula.base ?? 0) + formula.factor * rawRef;
  if (!Number.isFinite(out)) return fallbackValue;
  if (iuiIsFiniteNumber(formula.min)) out = Math.max(formula.min, out);
  if (iuiIsFiniteNumber(formula.max)) out = Math.min(formula.max, out);
  return Number.isInteger(formula.decimals) ? iuiRoundPrecision(out, formula.decimals) : out;
}

function iuiCheckCondition(when, stateMap) {
  if (!when) return true;
  if (!stateMap.has(when.ref)) return false;
  const cur = stateMap.get(when.ref);
  return typeof cur === typeof when.equals && cur === when.equals;
}

// JSON Schema counts Unicode code points. Stop at the limit even for a very long invalid field.
function iuiTrimString(val, maxLen) {
  if (val.length <= maxLen) return val;
  let end = 0;
  for (const point of val) {
    if (maxLen-- === 0) break;
    end += point.length;
  }
  return val.slice(0, end);
}

function iuiTooLong(val, maxLen) {
  return iuiTrimString(val, maxLen).length < val.length;
}

function iuiStateMapToObject(stateMap) {
  const out = {};
  for (const [k, v] of stateMap.entries()) {
    if (iuiIsSafeKey(k)) out[k] = v;
  }
  return out;
}

/**
 * Validates and normalizes an Intelligent UI v1.0 declarative card spec against the closed 13-primitive whitelist,
 * depth/node/collection DoS caps, safe-key anti-prototype-pollution rules, and numeric bounds. Zero DOM required.
 */
export function validateIntelligentUI(spec) {
  const errors = [];
  const pushErr = (path, msg) => errors.push(`${path}: ${msg}`);

  if (!iuiIsPlainObject(spec)) {
    return { ok: false, errors: ['root: spec must be an object'], normalized: null };
  }
  if (spec.version !== undefined && spec.version !== '1.0') {
    pushErr('version', 'must be "1.0"');
  }
  if (typeof spec.id !== 'string' || !IUI_CARD_ID_RE.test(spec.id)) {
    pushErr('id', 'must be a non-empty safe identifier (1-80 chars)');
  }
  if (spec.title !== undefined && (typeof spec.title !== 'string' || !spec.title.trim() || iuiTooLong(spec.title, 80))) {
    pushErr('title', 'must be a non-empty string <= 80 chars');
  }
  if (typeof spec.fallback !== 'string' || !spec.fallback.trim() || iuiTooLong(spec.fallback, 600)) {
    pushErr('fallback', 'must be a non-empty string <= 600 chars');
  }

  const initState = new Map();
  if (spec.state !== undefined) {
    if (!iuiIsPlainObject(spec.state)) {
      pushErr('state', 'must be a plain object');
    } else {
      const keys = Object.keys(spec.state);
      if (keys.length > 32) pushErr('state', 'max 32 keys');
      for (const k of keys) {
        if (!iuiIsSafeKey(k)) { pushErr(`state.${k}`, 'unsafe or invalid key'); continue; }
        const v = spec.state[k];
        if (!iuiIsStateValue(v)) { pushErr(`state.${k}`, 'must be string (<=120) or finite number'); continue; }
        initState.set(k, v);
      }
    }
  }

  let rawRoot = spec.body;
  if (Array.isArray(rawRoot)) {
    if (rawRoot.length < 1 || rawRoot.length > 32) {
      pushErr('body', 'array body must contain 1..32 nodes');
      rawRoot = null;
    } else {
      rawRoot = { type: 'stack', gap: 'md', children: rawRoot };
    }
  } else if (!iuiIsPlainObject(rawRoot)) {
    pushErr('body', 'must be a node object or non-empty node array');
    rawRoot = null;
  }

  let nodeCount = 0;

  const validateFormula = (f, path) => {
    if (f === undefined) return undefined;
    if (!iuiIsPlainObject(f)) { pushErr(path, 'must be an object'); return undefined; }
    if (!iuiIsSafeKey(f.ref)) pushErr(`${path}.ref`, 'invalid safe key');
    const base = f.base === undefined ? 0 : f.base;
    if (!iuiIsFiniteNumber(base)) pushErr(`${path}.base`, 'must be finite number');
    if (!iuiIsFiniteNumber(f.factor)) pushErr(`${path}.factor`, 'must be finite number');
    if (f.min !== undefined && !iuiIsFiniteNumber(f.min)) pushErr(`${path}.min`, 'must be finite number');
    if (f.max !== undefined && !iuiIsFiniteNumber(f.max)) pushErr(`${path}.max`, 'must be finite number');
    if (iuiIsFiniteNumber(f.min) && iuiIsFiniteNumber(f.max) && f.min > f.max) pushErr(path, 'min must be <= max');
    if (f.decimals !== undefined && (!Number.isInteger(f.decimals) || f.decimals < 0 || f.decimals > 6)) {
      pushErr(`${path}.decimals`, 'must be integer 0..6');
    }
    return { ref: f.ref, base, factor: f.factor, min: f.min, max: f.max, decimals: f.decimals };
  };

  const validateCondition = (w, path, isRoot) => {
    if (w === undefined) return undefined;
    if (isRoot) { pushErr(path, 'when is not allowed on root node'); return undefined; }
    if (!iuiIsPlainObject(w)) { pushErr(path, 'must be an object'); return undefined; }
    if (!iuiIsSafeKey(w.ref)) pushErr(`${path}.ref`, 'invalid safe key');
    if (!iuiIsStateValue(w.equals)) pushErr(`${path}.equals`, 'must be string or finite number');
    return { ref: w.ref, equals: w.equals };
  };

  const validateTone = (tone, path) => {
    if (tone === undefined) return 'neutral';
    if (typeof tone !== 'string' || !IUI_TONES.has(tone)) {
      pushErr(path, 'must be neutral|accent|positive|warning|danger');
      return 'neutral';
    }
    return tone;
  };

  const validateGap = (gap, path) => {
    if (gap === undefined) return 'md';
    if (typeof gap !== 'string' || !IUI_GAPS.has(gap)) {
      pushErr(path, 'must be sm|md|lg');
      return 'md';
    }
    return gap;
  };

  const walk = (node, depth, path, isRoot) => {
    if (!iuiIsPlainObject(node)) { pushErr(path, 'node must be an object'); return null; }
    nodeCount += 1;
    if (nodeCount > IUI_MAX_NODES) { pushErr(path, `exceeds max ${IUI_MAX_NODES} nodes`); return null; }
    if (depth > IUI_MAX_DEPTH) { pushErr(path, `exceeds max depth ${IUI_MAX_DEPTH}`); return null; }
    if (typeof node.type !== 'string' || !IUI_TYPES.has(node.type)) {
      pushErr(`${path}.type`, `unsupported primitive type "${String(node.type)}"`);
      return null;
    }
    if (node.id !== undefined && !iuiIsSafeKey(node.id)) pushErr(`${path}.id`, 'invalid safe key');
    const when = validateCondition(node.when, `${path}.when`, isRoot);
    const baseNode = { type: node.type, id: node.id, when, _path: path };

    switch (node.type) {
      case 'stack': {
        if (node.label !== undefined && (typeof node.label !== 'string' || !node.label.trim() || iuiTooLong(node.label, 80))) {
          pushErr(`${path}.label`, 'must be non-empty string <= 80 chars');
        }
        const gap = validateGap(node.gap, `${path}.gap`);
        if (!Array.isArray(node.children) || node.children.length < 1 || node.children.length > 32) {
          pushErr(`${path}.children`, 'must have 1..32 items');
          return null;
        }
        const children = node.children.map((c, i) => walk(c, depth + 1, `${path}.c${i}`, false)).filter(Boolean);
        return { ...baseNode, label: node.label, gap, children };
      }
      case 'columns': {
        const gap = validateGap(node.gap, `${path}.gap`);
        const minWidth = node.minWidth === undefined ? 148 : node.minWidth;
        if (!iuiIsFiniteNumber(minWidth) || minWidth < 120 || minWidth > 240) {
          pushErr(`${path}.minWidth`, 'must be finite number 120..240');
        }
        if (!Array.isArray(node.children) || node.children.length < 1 || node.children.length > 8) {
          pushErr(`${path}.children`, 'must have 1..8 items');
          return null;
        }
        const children = node.children.map((c, i) => walk(c, depth + 1, `${path}.c${i}`, false)).filter(Boolean);
        return { ...baseNode, gap, minWidth: Math.max(120, Math.min(240, Number(minWidth) || 148)), children };
      }
      case 'tabs': {
        if (!iuiIsSafeKey(node.stateKey)) pushErr(`${path}.stateKey`, 'invalid safe key');
        if (!Array.isArray(node.items) || node.items.length < 2 || node.items.length > 5) {
          pushErr(`${path}.items`, 'must have 2..5 items');
          return null;
        }
        const seen = new Set();
        const items = [];
        node.items.forEach((it, i) => {
          if (!iuiIsPlainObject(it)) { pushErr(`${path}.items[${i}]`, 'must be object'); return; }
          if (!iuiIsSafeKey(it.id) || seen.has(it.id)) pushErr(`${path}.items[${i}].id`, 'must be unique safe key');
          seen.add(it.id);
          if (typeof it.label !== 'string' || !it.label.trim() || iuiTooLong(it.label, 40)) pushErr(`${path}.items[${i}].label`, 'invalid label');
          const content = walk(it.content, depth + 1, `${path}.t${i}`, false);
          items.push({ id: it.id, label: it.label, content });
        });
        if (node.defaultValue !== undefined && (typeof node.defaultValue !== 'string' || !node.defaultValue.length || iuiTooLong(node.defaultValue, 64))) {
          pushErr(`${path}.defaultValue`, 'must be string 1..64 chars');
        }
        const defVal = typeof node.defaultValue === 'string' && seen.has(node.defaultValue) ? node.defaultValue : items[0]?.id;
        return { ...baseNode, stateKey: node.stateKey, defaultValue: defVal, items };
      }
      case 'disclosure': {
        if (!iuiIsSafeKey(node.stateKey)) pushErr(`${path}.stateKey`, 'invalid safe key');
        if (typeof node.label !== 'string' || !node.label.trim() || iuiTooLong(node.label, 120)) pushErr(`${path}.label`, 'invalid label');
        if (node.summary !== undefined && (typeof node.summary !== 'string' || iuiTooLong(node.summary, 120))) pushErr(`${path}.summary`, 'invalid summary');
        if (node.defaultOpen !== undefined && typeof node.defaultOpen !== 'boolean') pushErr(`${path}.defaultOpen`, 'must be boolean');
        const content = walk(node.content, depth + 1, `${path}.d`, false);
        return { ...baseNode, stateKey: node.stateKey, label: node.label, summary: node.summary, defaultOpen: Boolean(node.defaultOpen), content };
      }
      case 'metric': {
        if (typeof node.label !== 'string' || !node.label.trim() || iuiTooLong(node.label, 120)) pushErr(`${path}.label`, 'invalid label');
        if (!iuiIsStateValue(node.value)) pushErr(`${path}.value`, 'must be string or finite number');
        if (node.unit !== undefined && (typeof node.unit !== 'string' || iuiTooLong(node.unit, 24))) pushErr(`${path}.unit`, 'invalid unit');
        if (node.delta !== undefined && (typeof node.delta !== 'string' || iuiTooLong(node.delta, 48))) pushErr(`${path}.delta`, 'invalid delta');
        if (node.direction !== undefined && node.direction !== 'up' && node.direction !== 'down' && node.direction !== 'flat') {
          pushErr(`${path}.direction`, 'must be up|down|flat');
        }
        if (node.compare !== undefined && (typeof node.compare !== 'string' || iuiTooLong(node.compare, 80))) pushErr(`${path}.compare`, 'invalid compare');
        const tone = validateTone(node.tone, `${path}.tone`);
        const formula = validateFormula(node.formula, `${path}.formula`);
        return { ...baseNode, label: node.label, value: node.value, unit: node.unit, delta: node.delta, direction: node.direction, compare: node.compare, tone, formula };
      }
      case 'progress': {
        const variant = node.variant === undefined ? 'bar' : node.variant;
        if (variant !== 'bar' && variant !== 'ring') pushErr(`${path}.variant`, 'must be bar|ring');
        const readout = node.readout === undefined ? 'ratio' : node.readout;
        if (readout !== 'ratio' && readout !== 'value') pushErr(`${path}.readout`, 'must be ratio|value');
        if (typeof node.label !== 'string' || !node.label.trim() || iuiTooLong(node.label, 120)) pushErr(`${path}.label`, 'invalid label');
        if (!iuiIsFiniteNumber(node.value)) pushErr(`${path}.value`, 'must be finite number');
        if (!iuiIsFiniteNumber(node.max) || node.max <= 0) pushErr(`${path}.max`, 'must be finite number > 0');
        if (node.unit !== undefined && (typeof node.unit !== 'string' || iuiTooLong(node.unit, 24))) pushErr(`${path}.unit`, 'invalid unit');
        if (node.target !== undefined && !iuiIsFiniteNumber(node.target)) pushErr(`${path}.target`, 'must be finite number');
        const tone = validateTone(node.tone, `${path}.tone`);
        const formula = validateFormula(node.formula, `${path}.formula`);
        return { ...baseNode, variant, readout, label: node.label, value: node.value, max: node.max, unit: node.unit, target: node.target, tone, formula };
      }
      case 'chart': {
        const variant = node.variant === undefined ? 'line' : node.variant;
        if (variant !== 'line' && variant !== 'bar') pushErr(`${path}.variant`, 'must be line|bar');
        if (node.label !== undefined && (typeof node.label !== 'string' || iuiTooLong(node.label, 120))) pushErr(`${path}.label`, 'invalid label');
        if (node.unit !== undefined && (typeof node.unit !== 'string' || iuiTooLong(node.unit, 24))) pushErr(`${path}.unit`, 'invalid unit');
        if (node.target !== undefined && !iuiIsFiniteNumber(node.target)) pushErr(`${path}.target`, 'must be finite number');
        if (node.seriesLabel !== undefined && (typeof node.seriesLabel !== 'string' || iuiTooLong(node.seriesLabel, 40))) pushErr(`${path}.seriesLabel`, 'invalid seriesLabel');
        if (node.compareLabel !== undefined && (typeof node.compareLabel !== 'string' || iuiTooLong(node.compareLabel, 40))) pushErr(`${path}.compareLabel`, 'invalid compareLabel');
        if (node.targetLabel !== undefined && (typeof node.targetLabel !== 'string' || iuiTooLong(node.targetLabel, 40))) pushErr(`${path}.targetLabel`, 'invalid targetLabel');
        const tone = validateTone(node.tone, `${path}.tone`);
        if (!Array.isArray(node.points) || node.points.length < 2 || node.points.length > 31) {
          pushErr(`${path}.points`, 'must have 2..31 points');
          return null;
        }
        const points = [];
        node.points.forEach((pt, i) => {
          if (!iuiIsPlainObject(pt)) { pushErr(`${path}.points[${i}]`, 'must be object'); return; }
          if (typeof pt.label !== 'string' || !pt.label.trim() || iuiTooLong(pt.label, 32)) pushErr(`${path}.points[${i}].label`, 'invalid label');
          if (!iuiIsFiniteNumber(pt.value)) pushErr(`${path}.points[${i}].value`, 'must be finite number');
          if (pt.compare !== undefined && !iuiIsFiniteNumber(pt.compare)) pushErr(`${path}.points[${i}].compare`, 'must be finite number');
          if (pt.highlight !== undefined && typeof pt.highlight !== 'boolean') pushErr(`${path}.points[${i}].highlight`, 'must be boolean');
          points.push({ label: pt.label, value: pt.value, compare: pt.compare, highlight: Boolean(pt.highlight) });
        });
        return {
          ...baseNode,
          variant,
          label: node.label,
          unit: node.unit || '',
          target: node.target,
          seriesLabel: node.seriesLabel,
          compareLabel: node.compareLabel,
          targetLabel: node.targetLabel,
          tone,
          points,
        };
      }
      case 'diff': {
        const autoKey = `diff_${path.replace(/[^A-Za-z0-9_-]/g, '_')}`;
        const stateKey = node.stateKey === undefined ? autoKey : node.stateKey;
        if (!iuiIsSafeKey(stateKey)) pushErr(`${path}.stateKey`, 'invalid safe key');
        if (node.label !== undefined && (typeof node.label !== 'string' || iuiTooLong(node.label, 120))) pushErr(`${path}.label`, 'invalid label');
        if (node.beforeLabel !== undefined && (typeof node.beforeLabel !== 'string' || iuiTooLong(node.beforeLabel, 40))) pushErr(`${path}.beforeLabel`, 'invalid beforeLabel');
        if (node.afterLabel !== undefined && (typeof node.afterLabel !== 'string' || iuiTooLong(node.afterLabel, 40))) pushErr(`${path}.afterLabel`, 'invalid afterLabel');
        if (node.splitLabel !== undefined && (typeof node.splitLabel !== 'string' || iuiTooLong(node.splitLabel, 40))) pushErr(`${path}.splitLabel`, 'invalid splitLabel');
        if (node.changesLabel !== undefined && (typeof node.changesLabel !== 'string' || iuiTooLong(node.changesLabel, 40))) pushErr(`${path}.changesLabel`, 'invalid changesLabel');
        if (node.emptyChangesLabel !== undefined && (typeof node.emptyChangesLabel !== 'string' || iuiTooLong(node.emptyChangesLabel, 80))) pushErr(`${path}.emptyChangesLabel`, 'invalid emptyChangesLabel');
        const defaultMode = node.defaultMode === undefined ? 'split' : node.defaultMode;
        if (defaultMode !== 'split' && defaultMode !== 'changes') pushErr(`${path}.defaultMode`, 'must be split|changes');
        if (!Array.isArray(node.rows) || node.rows.length < 1 || node.rows.length > 50) {
          pushErr(`${path}.rows`, 'must have 1..50 rows');
          return null;
        }
        const rows = [];
        node.rows.forEach((r, i) => {
          if (!iuiIsPlainObject(r)) { pushErr(`${path}.rows[${i}]`, 'must be object'); return; }
          if (typeof r.label !== 'string' || !r.label.trim() || iuiTooLong(r.label, 120)) pushErr(`${path}.rows[${i}].label`, 'invalid label');
          if (typeof r.before !== 'string' || iuiTooLong(r.before, 300)) pushErr(`${path}.rows[${i}].before`, 'invalid before');
          if (typeof r.after !== 'string' || iuiTooLong(r.after, 300)) pushErr(`${path}.rows[${i}].after`, 'invalid after');
          if (r.changed !== undefined && typeof r.changed !== 'boolean') pushErr(`${path}.rows[${i}].changed`, 'must be boolean');
          rows.push({
            label: r.label,
            before: r.before,
            after: r.after,
            changed: r.changed === undefined ? r.before !== r.after : r.changed,
          });
        });
        return {
          ...baseNode,
          stateKey,
          label: node.label,
          beforeLabel: node.beforeLabel || 'Before',
          afterLabel: node.afterLabel || 'After',
          splitLabel: node.splitLabel || 'Side by side',
          changesLabel: node.changesLabel || 'Changes only',
          emptyChangesLabel: node.emptyChangesLabel || 'No differences',
          defaultMode,
          rows,
        };
      }
      case 'timeline': {
        if (node.asOfLabel !== undefined && (typeof node.asOfLabel !== 'string' || iuiTooLong(node.asOfLabel, 48))) {
          pushErr(`${path}.asOfLabel`, 'invalid asOfLabel');
        }
        if (!Array.isArray(node.items) || node.items.length < 1 || node.items.length > 30) {
          pushErr(`${path}.items`, 'must have 1..30 items');
          return null;
        }
        const items = [];
        node.items.forEach((it, i) => {
          if (!iuiIsPlainObject(it)) { pushErr(`${path}.items[${i}]`, 'must be object'); return; }
          if (it.id !== undefined && !iuiIsSafeKey(it.id)) pushErr(`${path}.items[${i}].id`, 'invalid safe key');
          if (typeof it.title !== 'string' || !it.title.trim() || iuiTooLong(it.title, 120)) pushErr(`${path}.items[${i}].title`, 'invalid title');
          if (it.time !== undefined && (typeof it.time !== 'string' || iuiTooLong(it.time, 40))) pushErr(`${path}.items[${i}].time`, 'invalid time');
          if (it.detail !== undefined && (typeof it.detail !== 'string' || iuiTooLong(it.detail, 300))) pushErr(`${path}.items[${i}].detail`, 'invalid detail');
          const status = it.status === undefined ? 'done' : it.status;
          if (status !== 'done' && status !== 'current' && status !== 'upcoming') pushErr(`${path}.items[${i}].status`, 'must be done|current|upcoming');
          const tone = it.tone === undefined ? undefined : validateTone(it.tone, `${path}.items[${i}].tone`);
          items.push({ id: it.id, time: it.time, title: it.title, detail: it.detail, status, tone });
        });
        return { ...baseNode, asOfLabel: node.asOfLabel, items };
      }
      case 'callout': {
        const variant = node.variant === undefined ? 'block' : node.variant;
        if (variant !== 'block' && variant !== 'inline') pushErr(`${path}.variant`, 'must be block|inline');
        const tone = validateTone(node.tone, `${path}.tone`);
        if (node.title !== undefined && (typeof node.title !== 'string' || iuiTooLong(node.title, 120))) pushErr(`${path}.title`, 'invalid title');
        if (typeof node.text !== 'string' || !node.text.trim() || iuiTooLong(node.text, 600)) pushErr(`${path}.text`, 'invalid text');
        return { ...baseNode, variant, tone, title: node.title, text: node.text };
      }
      case 'segmented_toggle': {
        if (!iuiIsSafeKey(node.bindKey)) pushErr(`${path}.bindKey`, 'invalid safe key');
        if (node.label !== undefined && (typeof node.label !== 'string' || iuiTooLong(node.label, 80))) pushErr(`${path}.label`, 'invalid label');
        if (!Array.isArray(node.options) || node.options.length < 2 || node.options.length > 5) {
          pushErr(`${path}.options`, 'must have 2..5 options');
          return null;
        }
        const seen = new Set();
        const options = [];
        node.options.forEach((op, i) => {
          if (!iuiIsPlainObject(op)) { pushErr(`${path}.options[${i}]`, 'must be object'); return; }
          if (!iuiIsSafeKey(op.id) || seen.has(op.id)) pushErr(`${path}.options[${i}].id`, 'must be unique safe key');
          seen.add(op.id);
          if (typeof op.label !== 'string' || !op.label.trim() || iuiTooLong(op.label, 40)) pushErr(`${path}.options[${i}].label`, 'invalid label');
          options.push({ id: op.id, label: op.label });
        });
        if (node.defaultValue !== undefined && (typeof node.defaultValue !== 'string' || !node.defaultValue.length || iuiTooLong(node.defaultValue, 64))) {
          pushErr(`${path}.defaultValue`, 'must be string 1..64 chars');
        }
        const defVal = typeof node.defaultValue === 'string' && seen.has(node.defaultValue) ? node.defaultValue : options[0]?.id;
        return { ...baseNode, bindKey: node.bindKey, label: node.label, defaultValue: defVal, options };
      }
      case 'linear_stepper': {
        if (!iuiIsSafeKey(node.bindKey)) pushErr(`${path}.bindKey`, 'invalid safe key');
        if (typeof node.label !== 'string' || !node.label.trim() || iuiTooLong(node.label, 120)) pushErr(`${path}.label`, 'invalid label');
        if (!iuiIsFiniteNumber(node.min) || !iuiIsFiniteNumber(node.max) || node.min >= node.max) {
          pushErr(path, 'min and max must be finite numbers with min < max');
        }
        if (!iuiIsFiniteNumber(node.step) || node.step <= 0) pushErr(`${path}.step`, 'must be finite number > 0');
        if (node.unit !== undefined && (typeof node.unit !== 'string' || iuiTooLong(node.unit, 24))) pushErr(`${path}.unit`, 'invalid unit');
        if (node.actionLabel !== undefined && (typeof node.actionLabel !== 'string' || iuiTooLong(node.actionLabel, 48))) pushErr(`${path}.actionLabel`, 'invalid actionLabel');
        if (node.actionDisabled !== undefined && typeof node.actionDisabled !== 'boolean') pushErr(`${path}.actionDisabled`, 'must be boolean');
        if (node.actionDisabledReason !== undefined && (typeof node.actionDisabledReason !== 'string' || iuiTooLong(node.actionDisabledReason, 120))) pushErr(`${path}.actionDisabledReason`, 'invalid actionDisabledReason');
        const presets = [];
        if (node.presets !== undefined) {
          if (!Array.isArray(node.presets) || node.presets.length > 6) {
            pushErr(`${path}.presets`, 'max 6 presets');
          } else {
            node.presets.forEach((p, i) => {
              if (!iuiIsFiniteNumber(p) || p < node.min || p > node.max) pushErr(`${path}.presets[${i}]`, 'must be within [min, max]');
              else presets.push(p);
            });
          }
        }
        const defRaw = node.defaultValue === undefined ? node.min : node.defaultValue;
        if (!iuiIsFiniteNumber(defRaw) || (iuiIsFiniteNumber(node.min) && iuiIsFiniteNumber(node.max) && (defRaw < node.min || defRaw > node.max))) {
          pushErr(`${path}.defaultValue`, 'must be finite number within [min, max]');
        }
        const defVal = (iuiIsFiniteNumber(node.min) && iuiIsFiniteNumber(node.max) && iuiIsFiniteNumber(node.step) && node.step > 0 && node.min < node.max)
          ? iuiClampStep(defRaw, node.min, node.max, node.step)
          : defRaw;
        return {
          ...baseNode,
          bindKey: node.bindKey,
          label: node.label,
          min: node.min,
          max: node.max,
          step: node.step,
          defaultValue: defVal,
          unit: node.unit || '',
          presets,
          actionLabel: node.actionLabel,
          actionDisabled: Boolean(node.actionDisabled),
          actionDisabledReason: node.actionDisabledReason,
        };
      }
      case 'option_choice': {
        if (!iuiIsSafeKey(node.stateKey)) pushErr(`${path}.stateKey`, 'invalid safe key');
        if (node.recommendedLabel !== undefined && (typeof node.recommendedLabel !== 'string' || iuiTooLong(node.recommendedLabel, 32))) pushErr(`${path}.recommendedLabel`, 'invalid recommendedLabel');
        if (node.confirmLabel !== undefined && (typeof node.confirmLabel !== 'string' || iuiTooLong(node.confirmLabel, 48))) pushErr(`${path}.confirmLabel`, 'invalid confirmLabel');
        if (node.defaultValue !== undefined && (typeof node.defaultValue !== 'string' || !node.defaultValue.length || iuiTooLong(node.defaultValue, 64))) {
          pushErr(`${path}.defaultValue`, 'must be string 1..64 chars');
        }
        if (!Array.isArray(node.options) || node.options.length < 2 || node.options.length > 4) {
          pushErr(`${path}.options`, 'must have 2..4 options');
          return null;
        }
        const seen = new Set();
        const options = [];
        node.options.forEach((op, i) => {
          if (!iuiIsPlainObject(op)) { pushErr(`${path}.options[${i}]`, 'must be object'); return; }
          if (!iuiIsSafeKey(op.id) || seen.has(op.id)) pushErr(`${path}.options[${i}].id`, 'must be unique safe key');
          seen.add(op.id);
          if (typeof op.title !== 'string' || !op.title.trim() || iuiTooLong(op.title, 80)) pushErr(`${path}.options[${i}].title`, 'invalid title');
          if (op.summary !== undefined && (typeof op.summary !== 'string' || iuiTooLong(op.summary, 240))) pushErr(`${path}.options[${i}].summary`, 'invalid summary');
          if (op.recommended !== undefined && typeof op.recommended !== 'boolean') pushErr(`${path}.options[${i}].recommended`, 'must be boolean');
          if (op.impact !== undefined && (typeof op.impact !== 'string' || iuiTooLong(op.impact, 120))) pushErr(`${path}.options[${i}].impact`, 'invalid impact');
          if (op.actionLabel !== undefined && (typeof op.actionLabel !== 'string' || iuiTooLong(op.actionLabel, 48))) pushErr(`${path}.options[${i}].actionLabel`, 'invalid actionLabel');
          const pros = [];
          if (op.pros !== undefined) {
            if (!Array.isArray(op.pros) || op.pros.length > 6) pushErr(`${path}.options[${i}].pros`, 'max 6 pros');
            else op.pros.forEach((s, j) => { if (typeof s !== 'string' || iuiTooLong(s, 120)) pushErr(`${path}.options[${i}].pros[${j}]`, 'invalid string'); else pros.push(s); });
          }
          const cons = [];
          if (op.cons !== undefined) {
            if (!Array.isArray(op.cons) || op.cons.length > 6) pushErr(`${path}.options[${i}].cons`, 'max 6 cons');
            else op.cons.forEach((s, j) => { if (typeof s !== 'string' || iuiTooLong(s, 120)) pushErr(`${path}.options[${i}].cons[${j}]`, 'invalid string'); else cons.push(s); });
          }
          options.push({ id: op.id, title: op.title, summary: op.summary, recommended: Boolean(op.recommended), pros, cons, impact: op.impact, actionLabel: op.actionLabel });
        });
        const rec = options.find((o) => o.recommended);
        const defVal = typeof node.defaultValue === 'string' && seen.has(node.defaultValue)
          ? node.defaultValue
          : (rec?.id ?? options[0]?.id);
        return {
          ...baseNode,
          stateKey: node.stateKey,
          defaultValue: defVal,
          recommendedLabel: node.recommendedLabel || 'Recommended',
          confirmLabel: node.confirmLabel || 'Confirm',
          options,
        };
      }
      default:
        return null;
    }
  };

  const normalizedBody = rawRoot ? walk(rawRoot, 0, 'root', true) : null;
  if (errors.length || !normalizedBody) {
    return { ok: false, errors, normalized: null };
  }
  return {
    ok: true,
    errors: [],
    normalized: {
      version: '1.0',
      id: spec.id,
      title: spec.title,
      fallback: spec.fallback,
      state: iuiStateMapToObject(initState),
      body: normalizedBody,
    },
  };
}

function iuiTabIndex(node, value) {
  const index = node.items.findIndex(item => item.id === value);
  return index >= 0 ? index : Math.max(0, node.items.findIndex(item => item.id === node.defaultValue));
}

function iuiReconcileCardState(root, stateMap) {
  // Defaults and corrections can reveal another branch. Always retry from the original input,
  // so a temporarily hidden control cannot destroy a value before its tab or condition resolves.
  const input = new Map(stateMap);
  const chosen = new Map();
  const visit = (node, visible) => {
    visible = visible && iuiCheckCondition(node.when, stateMap);
    const key = node.bindKey ?? node.stateKey;
    if (key && (!chosen.has(key) || (visible && !chosen.get(key).visible))) chosen.set(key, { node, visible });
    if (node.children) for (const child of node.children) visit(child, visible);
    if (node.type === 'tabs') {
      const active = iuiTabIndex(node, stateMap.get(key));
      node.items.forEach((item, i) => visit(item.content, visible && i === active));
    }
    if (node.type === 'disclosure') visit(node.content, visible && stateMap.get(key) === 'open');
  };
  for (let pass = 0; pass < 8; pass++) {
    chosen.clear();
    visit(root, true);
    let changed = false;
    for (const [key, { node }] of chosen) {
      const raw = input.get(key);
      let value = raw;
      switch (node.type) {
        case 'tabs':
          value = node.items[iuiTabIndex(node, raw)].id;
          break;
        case 'segmented_toggle':
        case 'option_choice':
          if (!node.options.some(o => o.id === raw)) value = node.defaultValue;
          break;
        case 'disclosure':
          if (raw !== 'open' && raw !== 'closed') value = node.defaultOpen ? 'open' : 'closed';
          break;
        case 'diff':
          if (raw !== 'split' && raw !== 'changes') value = node.defaultMode;
          break;
        case 'linear_stepper':
          value = iuiIsFiniteNumber(raw) ? iuiClampStep(raw, node.min, node.max, node.step) : node.defaultValue;
          break;
      }
      if (stateMap.get(key) !== value) {
        stateMap.set(key, value);
        changed = true;
      }
    }
    if (!changed) break;
  }
}

function iuiChartDomain(points, target, isBar) {
  const vals = [];
  for (const pt of points) {
    vals.push(pt.value);
    if (iuiIsFiniteNumber(pt.compare)) vals.push(pt.compare);
  }
  if (iuiIsFiniteNumber(target)) vals.push(target);
  let yMin = Math.min(...vals);
  let yMax = Math.max(...vals);
  if (isBar) {
    yMin = Math.min(yMin, 0);
    yMax = Math.max(yMax, 0);
  }
  if (yMax - yMin < 1e-9) {
    const pad = Math.max(1, Math.abs(yMax) * 0.2);
    yMin -= pad;
    yMax += pad;
  } else {
    const pad = (yMax - yMin) * 0.08;
    if (!isBar || yMin < 0) yMin -= pad;
    yMax += pad;
  }
  return { yMin, yMax };
}

function iuiThinLabelIndices(count) {
  if (count <= 5) return Array.from({ length: count }, (_, i) => i);
  const idxs = new Set([0, count - 1]);
  const slots = 4;
  for (let i = 1; i < slots; i += 1) {
    idxs.add(Math.round((i * (count - 1)) / slots));
  }
  return [...idxs].sort((a, b) => a - b);
}

/**
 * Renders a validated Intelligent UI v1.0 declarative card into `root` with zero `innerHTML`, zero `setAttribute('style', ...)`,
 * strict CSP compatibility, WCAG >= 4.5:1 opaque surface tones, and automatic state/focus/drag preservation across updates.
 */
export function renderIntelligentUI(root, spec, { state, onStateChange, onSelect, onAction } = {}) {
  const host = typeof root === 'string' ? document.querySelector(root) : root;
  if (!host) return null;

  let destroyed = false;
  let cardId = null;
  let lastCanonical = '';
  let cardBody;
  let activeDragCount = 0;
  let pendingSpec = null;
  let childCleanups = [];
  let reactiveUpdaters = [];
  let pillTabControllers = [];

  const getHostBuckets = () => {
    let map = iuiStateStore.get(host);
    if (!map) { map = new Map(); iuiStateStore.set(host, map); }
    return map;
  };

  const getCardState = (id, normalized) => {
    const buckets = getHostBuckets();
    let map = buckets.get(id);
    if (!map) {
      map = new Map();
      buckets.set(id, map);
    }
    // Seed external caller state (if provided) on first mount for keys not yet set.
    if (state instanceof Map) {
      for (const [k, v] of state.entries()) {
        if (iuiIsSafeKey(k) && iuiIsStateValue(v) && !map.has(k)) map.set(k, v);
      }
    } else if (iuiIsPlainObject(state)) {
      for (const k of Object.keys(state)) {
        if (iuiIsSafeKey(k) && iuiIsStateValue(state[k]) && !map.has(k)) map.set(k, state[k]);
      }
    }
    // Seed spec initial state for missing keys, then reconcile interactive control bounds/options so
    // narrowed stepper ranges or removed choices update stateMap immediately across formulas & when guards.
    for (const [k, v] of Object.entries(normalized.state || {})) {
      if (!map.has(k)) map.set(k, v);
    }
    cardBody = normalized.body;
    iuiReconcileCardState(cardBody, map);
    return map;
  };

  const cleanupChildren = () => {
    for (const fn of childCleanups) { try { fn(); } catch { /* ignore */ } }
    childCleanups = [];
    reactiveUpdaters = [];
    cardBody = null;
    pillTabControllers = [];
  };

  const syncVisiblePillTabs = () => {
    for (const ctl of pillTabControllers) {
      try { ctl.sync({ instant: true }); } catch { /* ignore */ }
    }
  };

  const refresh = map => {
    iuiReconcileCardState(cardBody, map);
    for (const fn of reactiveUpdaters) { try { fn(); } catch { /* ignore */ } }
    syncVisiblePillTabs();
  };

  const renderFallbackCard = (rawSpec) => {
    cleanupChildren();
    cardId = null;
    lastCanonical = '';
    const card = document.createElement('section');
    card.className = 'ds-card ds-iui-card';
    if (typeof rawSpec?.title === 'string' && rawSpec.title.trim()) {
      const h = document.createElement('h3');
      h.className = 'ds-iui-card__title';
      h.textContent = iuiTrimString(rawSpec.title.trim(), 80);
      card.append(h);
    }
    const p = document.createElement('p');
    p.className = 'ds-iui-fallback';
    p.textContent = typeof rawSpec?.fallback === 'string' && rawSpec.fallback.trim()
      ? iuiTrimString(rawSpec.fallback.trim(), 600)
      : 'Unable to render card content';
    card.append(p);
    host.replaceChildren(card);
  };

  const applySpec = (nextSpec, { force = false } = {}) => {
    if (destroyed) return false;
    const validated = validateIntelligentUI(nextSpec);
    if (activeDragCount > 0) {
      if (validated.ok && validated.normalized) {
        const canonical = JSON.stringify(validated.normalized);
        if (!force && canonical === lastCanonical && cardId === validated.normalized.id) {
          pendingSpec = null;
          return false;
        }
      }
      pendingSpec = { value: nextSpec }; // null is itself a queued (invalid) update.
      return true;
    }
    if (!validated.ok || !validated.normalized) {
      pendingSpec = null;
      renderFallbackCard(nextSpec);
      return false;
    }
    const normalized = validated.normalized;
    const canonical = JSON.stringify(normalized);
    if (!force && canonical === lastCanonical && cardId === normalized.id) {
      pendingSpec = null;
      return false;
    }

    // Preserve focused element across polling updates via stable [data-iui-focus-key].
    let savedFocusKey = null;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (activeEl && host.contains(activeEl)) {
      savedFocusKey = activeEl.getAttribute?.('data-iui-focus-key') || activeEl.closest?.('[data-iui-focus-key]')?.getAttribute('data-iui-focus-key') || null;
    }

    cleanupChildren();
    cardId = normalized.id;
    lastCanonical = canonical;
    const stateMap = getCardState(cardId, normalized);

    const notifyState = (key, val) => {
      if (destroyed || !iuiIsSafeKey(key) || !iuiIsStateValue(val)) return;
      if (stateMap.get(key) === val) return;
      const before = typeof onStateChange === 'function' ? new Map(stateMap) : null;
      stateMap.set(key, val);
      refresh(stateMap);
      if (before && (before.size !== stateMap.size || [...before].some(([k, v]) => stateMap.get(k) !== v))) {
        onStateChange(key, stateMap.get(key), iuiStateMapToObject(stateMap));
      }
    };

    // Only the initiating pointer can end a gesture. Capture can move from a chart child to its stage.
    const trackPointer = (target, pointerId, finish) => {
      const controller = new AbortController();
      const { signal } = controller;
      const end = e => {
        if (e.type !== 'blur' && e.pointerId !== pointerId) return;
        if (e.type === 'lostpointercapture' && e.target !== target) return;
        controller.abort();
        finish(e);
      };
      window.addEventListener('pointerup', end, { capture: true, signal });
      window.addEventListener('pointercancel', end, { capture: true, signal });
      window.addEventListener('blur', end, { signal });
      target.addEventListener('lostpointercapture', end, { signal });
      return controller;
    };
    const beginDrag = () => { activeDragCount += 1; };
    const endDrag = () => {
      activeDragCount = Math.max(0, activeDragCount - 1);
      if (activeDragCount === 0 && pendingSpec && !destroyed) {
        const queued = pendingSpec;
        pendingSpec = null;
        applySpec(queued.value);
      }
    };

    const buildNode = (node) => {
      let el = null;
      const focusPrefix = `${cardId}:${node._path}`;

      switch (node.type) {
        case 'stack': {
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-stack ds-iui-gap-${node.gap}`;
          if (node.label) {
            const heading = document.createElement('h4');
            heading.className = 'ds-iui-section__label';
            heading.textContent = node.label;
            el.append(heading);
          }
          for (const child of node.children) el.append(buildNode(child));
          break;
        }
        case 'columns': {
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-columns ds-iui-gap-${node.gap}`;
          el.style.setProperty('--iui-col-min', `${node.minWidth}px`);
          for (const child of node.children) el.append(buildNode(child));
          break;
        }
        case 'tabs': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-tabs';
          const scroll = document.createElement('div');
          scroll.className = 'ds-iui-tabs__scroll';
          const bar = document.createElement('div');
          bar.className = 'ds-pill-tabs ds-iui-tabs__bar';
          bar.setAttribute('role', 'tablist');
          const viewport = document.createElement('div');
          viewport.className = 'ds-iui-tabs__viewport';
          const innerWrap = document.createElement('div');
          innerWrap.setAttribute('data-ds-auto-height-content', '');
          viewport.append(innerWrap);

          const panels = [];
          const initial = iuiTabIndex(node, stateMap.get(node.stateKey));

          node.items.forEach((it, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ds-pill-tabs__tab';
            btn.setAttribute('role', 'tab');
            btn.dataset.value = it.id;
            btn.setAttribute('data-iui-focus-key', `${focusPrefix}:tab:${it.id}`);
            const isSel = idx === initial;
            btn.setAttribute('aria-selected', String(isSel));
            btn.tabIndex = isSel ? 0 : -1;
            btn.textContent = it.label;
            bar.append(btn);

            const panel = document.createElement('div');
            panel.className = 'ds-iui-tabs__panel';
            panel.setAttribute('role', 'tabpanel');
            panel.hidden = !isSel;
            if (!isSel) panel.setAttribute('inert', '');
            panel.append(buildNode(it.content));
            innerWrap.append(panel);
            panels.push(panel);
          });

          scroll.append(bar);
          el.append(scroll, viewport);

          const ptCtl = pillTabs(bar, {
            select: initial,
            onChange: (_i, val) => {
              notifyState(node.stateKey, val);
            },
          });
          if (ptCtl) {
            pillTabControllers.push(ptCtl);
            childCleanups.push(() => ptCtl.destroy());
          }
          const ahCtl = autoHeight(viewport, { content: innerWrap });
          if (ahCtl) childCleanups.push(() => ahCtl.destroy());

          reactiveUpdaters.push(() => {
            const active = iuiTabIndex(node, stateMap.get(node.stateKey));
            panels.forEach((panel, i) => {
              panel.hidden = i !== active;
              panel.toggleAttribute('inert', panel.hidden);
            });
            if (ptCtl && ptCtl.get() !== active) ptCtl.select(active, { silent: true });
          });
          break;
        }
        case 'disclosure': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-disclosure';
          const isOpen = () => stateMap.get(node.stateKey) === 'open';
          el.dataset.open = String(isOpen());

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ds-iui-disclosure__btn';
          btn.setAttribute('aria-expanded', String(isOpen()));
          btn.setAttribute('data-iui-focus-key', `${focusPrefix}:disc`);
          const head = document.createElement('span');
          head.className = 'ds-iui-disclosure__head';
          const lbl = document.createElement('span');
          lbl.textContent = node.label;
          head.append(lbl);
          if (node.summary) {
            const sum = document.createElement('span');
            sum.className = 'ds-iui-disclosure__summary';
            sum.textContent = node.summary;
            head.append(sum);
          }
          const chev = svgEl('svg', { class: 'ds-iui-disclosure__chev', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
          chev.append(svgEl('path', { d: 'M6 4l4 4-4 4' }));
          btn.append(head, chev);

          const clip = document.createElement('div');
          clip.className = 'ds-iui-disclosure__clip';
          // Inner wrapper stays ALWAYS in layout flow (never display:none) so ds.autoHeight animates 0 <-> H cleanly both ways.
          const inner = document.createElement('div');
          inner.className = 'ds-iui-disclosure__inner';
          inner.setAttribute('data-ds-auto-height-content', '');
          const body = document.createElement('div');
          body.className = 'ds-iui-disclosure__body';
          body.hidden = !isOpen();
          if (!isOpen()) body.setAttribute('inert', '');
          body.append(buildNode(node.content));
          inner.append(body);
          clip.append(inner);
          el.append(btn, clip);

          const syncOpen = () => {
            const open = isOpen();
            el.dataset.open = String(open);
            btn.setAttribute('aria-expanded', String(open));
            body.hidden = !open;
            if (open) body.removeAttribute('inert');
            else body.setAttribute('inert', '');
          };

          const onToggle = () => {
            notifyState(node.stateKey, isOpen() ? 'closed' : 'open');
          };
          btn.addEventListener('click', onToggle);
          childCleanups.push(() => btn.removeEventListener('click', onToggle));
          const ahCtl = autoHeight(clip, { content: inner });
          if (ahCtl) childCleanups.push(() => ahCtl.destroy());
          reactiveUpdaters.push(syncOpen);
          break;
        }
        case 'metric': {
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-metric ds-iui-tone-${node.tone}`;
          const lbl = document.createElement('span');
          lbl.className = 'ds-iui-metric__label';
          lbl.textContent = node.label;
          const row = document.createElement('div');
          row.className = 'ds-iui-metric__row';
          const valEl = document.createElement('span');
          valEl.className = 'ds-iui-metric__value ds-tabular';
          row.append(valEl);
          if (node.unit) {
            const u = document.createElement('span');
            u.className = 'ds-iui-metric__unit';
            u.textContent = node.unit;
            row.append(u);
          }
          if (node.direction) {
            const dirMap = { up: ['↑', 'Up'], down: ['↓', 'Down'], flat: ['→', 'Flat'] };
            const [glyph, srLabel] = dirMap[node.direction];
            const dir = document.createElement('span');
            dir.className = 'ds-iui-metric__dir';
            const gSpan = document.createElement('span');
            gSpan.setAttribute('aria-hidden', 'true');
            gSpan.textContent = glyph;
            const srSpan = document.createElement('span');
            srSpan.className = 'ds-sr';
            srSpan.textContent = srLabel;
            dir.append(gSpan, srSpan);
            row.append(dir);
          }
          if (node.delta) {
            const d = document.createElement('span');
            d.className = 'ds-iui-metric__delta';
            d.textContent = node.delta;
            row.append(d);
          }
          el.append(lbl, row);
          if (node.compare) {
            const c = document.createElement('span');
            c.className = 'ds-iui-metric__compare';
            c.textContent = node.compare;
            el.append(c);
          }
          const renderVal = (initial) => {
            const computed = node.formula ? iuiEvalFormula(node.formula, stateMap, node.value) : node.value;
            const formatted = typeof computed === 'number'
              ? iuiFormatNumber(computed, node.formula?.decimals)
              : String(computed);
            if (node.formula && !initial && typeof document !== 'undefined') {
              valEl.classList.add('ds-number');
              number(valEl, formatted);
            } else if (node.formula) {
              valEl.classList.add('ds-number');
              number(valEl, formatted);
            } else {
              valEl.textContent = formatted;
            }
          };
          renderVal(true);
          if (node.formula) reactiveUpdaters.push(() => renderVal(false));
          break;
        }
        case 'progress': {
          const isRing = node.variant === 'ring';
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-progress ds-iui-tone-${node.tone}${isRing ? ' ds-iui-progress--ring' : ''}`;
          const valText = document.createElement('span');
          valText.className = 'ds-iui-progress__val';

          const updateReadout = meter => {
            const cur = iuiEvalFormula(node.formula, stateMap, node.value);
            const unit = node.unit ? ` ${node.unit}` : '';
            const max = node.readout === 'value' ? '' : ` / ${iuiProgressNumber(node.max)}`;
            const text = iuiProgressNumber(cur, node.formula?.decimals) + max + unit;
            valText.textContent = text;
            meter.setAttribute('aria-valuenow', String(cur));
            meter.setAttribute('aria-valuetext', text);
            return Math.max(0, Math.min(1, cur / node.max));
          };

          if (isRing) {
            const ringBox = document.createElement('div');
            ringBox.className = 'ds-iui-ring';
            ringBox.setAttribute('role', 'progressbar');
            ringBox.setAttribute('aria-label', node.label);
            ringBox.setAttribute('aria-valuemin', '0');
            ringBox.setAttribute('aria-valuemax', String(node.max));
            const svg = svgEl('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true', focusable: 'false' });
            const track = svgEl('circle', { class: 'ds-iui-ring__track', cx: 24, cy: 24, r: 19 });
            const arc = svgEl('circle', { class: 'ds-iui-ring__arc', cx: 24, cy: 24, r: 19, pathLength: 100, 'stroke-dasharray': '100 100', 'stroke-dashoffset': 100 });
            svg.append(track, arc);
            const pctEl = document.createElement('span');
            pctEl.className = 'ds-iui-ring__pct';
            ringBox.append(svg, pctEl);
            const meta = document.createElement('div');
            meta.className = 'ds-iui-progress__meta';
            const lbl = document.createElement('span');
            lbl.className = 'ds-iui-progress__label';
            lbl.textContent = node.label;
            meta.append(lbl, valText);
            el.append(ringBox, meta);

            const updateRing = () => {
              const ratio = updateReadout(ringBox);
              arc.setAttribute('stroke-dashoffset', (100 * (1 - ratio)).toFixed(2));
              pctEl.textContent = `${Math.round(ratio * 100)}%`;
            };
            updateRing();
            if (node.formula) reactiveUpdaters.push(updateRing);
          } else {
            const head = document.createElement('div');
            head.className = 'ds-iui-progress__head';
            const lbl = document.createElement('span');
            lbl.className = 'ds-iui-progress__label';
            lbl.textContent = node.label;
            head.append(lbl, valText);
            const bar = document.createElement('div');
            bar.className = 'ds-progress';
            bar.setAttribute('role', 'progressbar');
            bar.setAttribute('aria-label', node.label);
            bar.setAttribute('aria-valuemin', '0');
            bar.setAttribute('aria-valuemax', String(node.max));
            if (iuiIsFiniteNumber(node.target)) {
              const markFrac = Math.max(0, Math.min(1, node.target / node.max));
              bar.style.setProperty('--mark', markFrac.toFixed(4));
              const mark = document.createElement('span');
              mark.className = 'ds-progress__mark';
              bar.append(mark);
            }
            el.append(head, bar);

            const updateBar = () => bar.style.setProperty('--value', updateReadout(bar).toFixed(4));
            updateBar();
            if (node.formula) reactiveUpdaters.push(updateBar);
          }
          break;
        }
        case 'chart': {
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-chart ds-iui-tone-${node.tone}`;
          const pts = node.points;
          const isBar = node.variant === 'bar';
          const { yMin, yMax } = iuiChartDomain(pts, node.target, isBar);
          const W = 320;
          const H = 148;
          const padX = 12;
          const padTop = 10;
          const padBot = 10;
          const plotW = W - padX * 2;
          const plotH = H - padTop - padBot;
          const xAt = (i) => (isBar
            ? padX + ((i + 0.5) / pts.length) * plotW
            : (pts.length <= 1 ? W / 2 : padX + (i / (pts.length - 1)) * plotW));
          const yAt = (v) => padTop + (1 - (v - yMin) / (yMax - yMin)) * plotH;

          const head = document.createElement('div');
          head.className = 'ds-iui-chart__head';
          const lbl = document.createElement('span');
          lbl.className = 'ds-iui-chart__label';
          lbl.textContent = node.label || node.seriesLabel || '';
          const readout = document.createElement('span');
          readout.className = 'ds-iui-chart__readout';
          head.append(lbl, readout);

          const stage = document.createElement('div');
          stage.className = 'ds-iui-chart__stage';
          stage.tabIndex = 0;
          stage.setAttribute('role', 'slider');
          stage.setAttribute('aria-label', node.label || 'Chart');
          stage.setAttribute('aria-valuemin', '0');
          stage.setAttribute('aria-valuemax', String(pts.length - 1));
          stage.setAttribute('data-iui-focus-key', `${focusPrefix}:chart`);

          const svg = svgEl('svg', { class: 'ds-iui-chart__svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
          // Horizontal baseline / reference grid
          const baseVal = isBar ? 0 : yMin;
          const baseY = yAt(baseVal);
          svg.append(svgEl('line', { class: 'ds-iui-chart__grid', x1: padX, x2: W - padX, y1: baseY.toFixed(1), y2: baseY.toFixed(1) }));
          if (iuiIsFiniteNumber(node.target)) {
            const ty = yAt(node.target);
            svg.append(svgEl('line', { class: 'ds-iui-chart__target', x1: padX, x2: W - padX, y1: ty.toFixed(1), y2: ty.toFixed(1) }));
          }

          const barEls = [];
          if (isBar) {
            const slotW = plotW / pts.length;
            const barW = Math.max(4, Math.min(28, slotW * 0.62));
            const zeroY = yAt(0);
            pts.forEach((pt, i) => {
              const cx = xAt(i);
              const vy = yAt(pt.value);
              const top = Math.min(zeroY, vy);
              const h = Math.max(2, Math.abs(vy - zeroY));
              const rect = svgEl('rect', {
                class: 'ds-iui-chart__bar',
                x: (cx - barW / 2).toFixed(1),
                y: top.toFixed(1),
                width: barW.toFixed(1),
                height: h.toFixed(1),
                rx: Math.min(4, barW / 2).toFixed(1),
              });
              if (pt.highlight) rect.dataset.highlight = 'true';
              svg.append(rect);
              barEls.push(rect);
              if (iuiIsFiniteNumber(pt.compare)) {
                const cy = yAt(pt.compare);
                svg.append(svgEl('line', {
                  class: 'ds-iui-chart__cmp-tick',
                  x1: (cx - barW * 0.58).toFixed(1),
                  x2: (cx + barW * 0.58).toFixed(1),
                  y1: cy.toFixed(1),
                  y2: cy.toFixed(1),
                }));
              }
            });
          } else {
            // Optional sparse comparison line (splits into disjoint segments on missing compare values)
            let cmpD = '';
            pts.forEach((pt, i) => {
              if (!iuiIsFiniteNumber(pt.compare)) return;
              const prevHas = i > 0 && iuiIsFiniteNumber(pts[i - 1].compare);
              cmpD += `${prevHas ? 'L' : 'M'}${xAt(i).toFixed(1)} ${yAt(pt.compare).toFixed(1)} `;
            });
            if (cmpD) svg.append(svgEl('path', { class: 'ds-iui-chart__compare', d: cmpD.trim() }));

            const lineCoords = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)} ${yAt(pt.value).toFixed(1)}`).join(' ');
            const areaD = `${lineCoords} L${xAt(pts.length - 1).toFixed(1)} ${(H - padBot).toFixed(1)} L${xAt(0).toFixed(1)} ${(H - padBot).toFixed(1)} Z`;
            svg.append(svgEl('path', { class: 'ds-iui-chart__area', d: areaD }));
            svg.append(svgEl('path', { class: 'ds-iui-chart__line', d: lineCoords }));
            pts.forEach((pt, i) => {
              if (!pt.highlight) return;
              svg.append(svgEl('circle', { class: 'ds-iui-chart__hi-dot', cx: xAt(i).toFixed(1), cy: yAt(pt.value).toFixed(1), r: 4 }));
            });
          }

          const cursorLine = svgEl('line', { class: 'ds-iui-chart__cursor', x1: 0, x2: 0, y1: padTop, y2: H - padBot });
          const activeDot = svgEl('circle', { class: 'ds-iui-chart__dot', cx: 0, cy: 0, r: 4.5 });
          cursorLine.setAttribute('visibility', 'hidden');
          activeDot.setAttribute('visibility', 'hidden');
          svg.append(cursorLine, activeDot);
          stage.append(svg);

          const axis = document.createElement('div');
          axis.className = 'ds-iui-chart__axis';
          for (const idx of iuiThinLabelIndices(pts.length)) {
            const sp = document.createElement('span');
            sp.textContent = pts[idx].label;
            axis.append(sp);
          }

          el.append(head, stage, axis);

          const highlightedPts = pts.filter((pt) => pt.highlight);
          if (highlightedPts.length) {
            const hiWrap = document.createElement('div');
            hiWrap.className = 'ds-iui-chart__highlights';
            const unitStr = node.unit ? ` ${node.unit}` : '';
            for (const pt of highlightedPts) {
              const chip = document.createElement('span');
              chip.className = 'ds-iui-chart__hi-chip';
              chip.textContent = `Highlight: ${pt.label} ${iuiFormatNumber(pt.value)}${unitStr}`;
              hiWrap.append(chip);
            }
            el.append(hiWrap);
          }

          let activeIdx = null;
          const paintReadout = (idx) => {
            const shown = idx === null ? pts.length - 1 : idx;
            const pt = pts[shown];
            const unitStr = node.unit ? ` ${node.unit}` : '';
            const mainText = `${pt.label} · ${iuiFormatNumber(pt.value)}${unitStr}`;
            const subParts = [];
            if (pt.highlight) subParts.push('Highlight');
            if (iuiIsFiniteNumber(node.target)) {
              const diff = pt.value - node.target;
              if (Math.abs(diff) < 1e-9) subParts.push(`Equal to ${node.targetLabel || 'target'}`);
              else if (diff > 0) subParts.push(`Compared with ${node.targetLabel || 'target'}: +${iuiFormatNumber(diff)}${unitStr}`);
              else subParts.push(`Compared with ${node.targetLabel || 'target'}: -${iuiFormatNumber(Math.abs(diff))}${unitStr}`);
            }
            if (iuiIsFiniteNumber(pt.compare)) {
              subParts.push(`${node.compareLabel || 'Comparison'} ${iuiFormatNumber(pt.compare)}${unitStr}`);
            }
            readout.replaceChildren();
            const mainSpan = document.createElement('span');
            mainSpan.textContent = mainText;
            readout.append(mainSpan);
            if (subParts.length) {
              const subSpan = document.createElement('span');
              subSpan.className = 'ds-iui-chart__sub';
              subSpan.textContent = subParts.join(' · ');
              readout.append(subSpan);
            }
            stage.setAttribute('aria-valuenow', String(shown));
            stage.setAttribute('aria-valuetext', subParts.length ? `${mainText}, ${subParts.join(', ')}` : mainText);
            barEls.forEach((b, k) => { b.dataset.active = String(idx !== null && k === idx); });
            if (idx === null) {
              cursorLine.setAttribute('visibility', 'hidden');
              activeDot.setAttribute('visibility', 'hidden');
            } else {
              const cx = xAt(idx).toFixed(1);
              const cy = yAt(pt.value).toFixed(1);
              cursorLine.setAttribute('x1', cx);
              cursorLine.setAttribute('x2', cx);
              cursorLine.setAttribute('visibility', 'visible');
              if (!isBar) {
                activeDot.setAttribute('cx', cx);
                activeDot.setAttribute('cy', cy);
                activeDot.setAttribute('visibility', 'visible');
              }
            }
          };
          paintReadout(null);

          const indexFromClientX = (clientX) => {
            const r = stage.getBoundingClientRect();
            const padRatio = padX / W;
            const innerLeft = r.left + r.width * padRatio;
            const innerW = r.width * (1 - padRatio * 2);
            const frac = innerW > 0 ? Math.max(0, Math.min(1, (clientX - innerLeft) / innerW)) : 0;
            if (isBar) {
              return Math.max(0, Math.min(pts.length - 1, Math.floor(frac * pts.length)));
            }
            return Math.max(0, Math.min(pts.length - 1, Math.round(frac * (pts.length - 1))));
          };

          let pid = null;
          let tracking;
          let x0 = 0;
          let y0 = 0;
          let scrubbing = false;
          let aborted = false;
          const onPtrDown = (e) => {
            if (e.button !== 0 || pid !== null) return;
            pid = e.pointerId;
            tracking = trackPointer(stage, pid, onPtrEnd);
            x0 = e.clientX;
            y0 = e.clientY;
            scrubbing = false;
            aborted = false;
            if (e.pointerType === 'mouse') {
              scrubbing = true;
              beginDrag();
              try { stage.setPointerCapture(pid); } catch { /* ignore */ }
              activeIdx = indexFromClientX(e.clientX);
              paintReadout(activeIdx);
            }
          };
          const onPtrMove = (e) => {
            if (pid === null || aborted || e.pointerId !== pid) return;
            if (!scrubbing) {
              const dx = e.clientX - x0;
              const dy = e.clientY - y0;
              if (Math.hypot(dx, dy) < 6) return;
              if (Math.abs(dy) > Math.abs(dx)) { aborted = true; return; }
              scrubbing = true;
              beginDrag();
              try { stage.setPointerCapture(pid); } catch { /* ignore */ }
            }
            activeIdx = indexFromClientX(e.clientX);
            paintReadout(activeIdx);
          };
          const onPtrEnd = (e) => {
            tracking = null;
            const wasScrubbing = scrubbing;
            const wasTap = !scrubbing && !aborted && e.type === 'pointerup';
            pid = null;
            scrubbing = false;
            aborted = false;
            if (wasTap) {
              activeIdx = indexFromClientX(e.clientX);
              paintReadout(activeIdx);
            } else if (wasScrubbing) {
              activeIdx = null;
              paintReadout(null);
              endDrag();
            }
          };
          const onKey = (e) => {
            if (e.isComposing || e.keyCode === 229) return;
            const cur = activeIdx === null ? pts.length - 1 : activeIdx;
            let next = null;
            if (e.key === 'ArrowRight') next = Math.min(pts.length - 1, cur + 1);
            else if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = pts.length - 1;
            else if (e.key === 'Escape') { activeIdx = null; paintReadout(null); return; }
            if (next === null) return;
            e.preventDefault();
            activeIdx = next;
            paintReadout(activeIdx);
          };
          const onBlur = () => { activeIdx = null; paintReadout(null); };
          stage.addEventListener('pointerdown', onPtrDown);
          stage.addEventListener('pointermove', onPtrMove);
          stage.addEventListener('keydown', onKey);
          stage.addEventListener('blur', onBlur);
          childCleanups.push(() => {
            if (scrubbing) { scrubbing = false; endDrag(); }
            stage.removeEventListener('pointerdown', onPtrDown);
            stage.removeEventListener('pointermove', onPtrMove);
            tracking?.abort();
            stage.removeEventListener('keydown', onKey);
            stage.removeEventListener('blur', onBlur);
          });
          break;
        }
        case 'diff': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-diff';
          const head = document.createElement('div');
          head.className = 'ds-iui-diff__head';
          const lbl = document.createElement('span');
          lbl.className = 'ds-iui-diff__label';
          lbl.textContent = node.label || '';
          const scroll = document.createElement('div');
          scroll.className = 'ds-iui-tabs__scroll';
          const bar = document.createElement('div');
          bar.className = 'ds-pill-tabs ds-iui-tabs__bar';
          bar.setAttribute('role', 'radiogroup');
          bar.setAttribute('aria-label', node.label || 'Comparison mode');

          const curMode = () => (stateMap.get(node.stateKey) === 'changes' ? 'changes' : 'split');
          const modes = [
            { id: 'split', label: node.splitLabel },
            { id: 'changes', label: node.changesLabel },
          ];
          modes.forEach((m) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ds-pill-tabs__tab';
            btn.setAttribute('role', 'radio');
            btn.dataset.value = m.id;
            btn.setAttribute('data-iui-focus-key', `${focusPrefix}:diff:${m.id}`);
            const sel = curMode() === m.id;
            btn.setAttribute('aria-checked', String(sel));
            btn.tabIndex = sel ? 0 : -1;
            btn.textContent = m.label;
            bar.append(btn);
          });
          scroll.append(bar);
          head.append(lbl, scroll);

          const list = document.createElement('div');
          list.className = 'ds-iui-diff__list';
          const rowNodes = node.rows.map((r) => {
            const row = document.createElement('div');
            row.className = 'ds-iui-diff__row';
            row.dataset.changed = String(r.changed);
            const rlbl = document.createElement('span');
            rlbl.className = 'ds-iui-diff__row-label';
            rlbl.textContent = r.label;
            const pair = document.createElement('div');
            pair.className = 'ds-iui-diff__pair';

            const bCell = document.createElement('div');
            bCell.className = 'ds-iui-diff__cell ds-iui-diff__cell--before';
            const bTag = document.createElement('span');
            bTag.className = 'ds-iui-diff__cell-tag';
            bTag.textContent = node.beforeLabel;
            const bVal = document.createElement('span');
            bVal.textContent = r.before;
            bCell.append(bTag, bVal);

            const aCell = document.createElement('div');
            aCell.className = 'ds-iui-diff__cell ds-iui-diff__cell--after';
            const aTag = document.createElement('span');
            aTag.className = 'ds-iui-diff__cell-tag';
            aTag.textContent = node.afterLabel;
            const aVal = document.createElement('span');
            aVal.textContent = r.after;
            aCell.append(aTag, aVal);

            pair.append(bCell, aCell);
            row.append(rlbl, pair);
            list.append(row);
            return { row, changed: r.changed };
          });
          const empty = document.createElement('p');
          empty.className = 'ds-iui-diff__empty';
          empty.textContent = node.emptyChangesLabel;
          empty.hidden = true;
          list.append(empty);
          el.append(head, list);

          const syncDiff = () => {
            const onlyChanges = curMode() === 'changes';
            let shownCount = 0;
            for (const item of rowNodes) {
              const show = !onlyChanges || item.changed;
              item.row.hidden = !show;
              if (show) shownCount += 1;
            }
            empty.hidden = shownCount > 0;
          };
          syncDiff();

          const ptCtl = pillTabs(bar, {
            select: curMode() === 'changes' ? 1 : 0,
            onChange: (_i, val) => notifyState(node.stateKey, val),
          });
          if (ptCtl) {
            pillTabControllers.push(ptCtl);
            childCleanups.push(() => ptCtl.destroy());
          }
          reactiveUpdaters.push(() => {
            syncDiff();
            const want = curMode() === 'changes' ? 1 : 0;
            if (ptCtl && ptCtl.get() !== want) ptCtl.select(want, { silent: true });
          });
          break;
        }
        case 'timeline': {
          el = document.createElement('ol');
          el.className = 'ds-iui-node ds-iui-timeline';
          const firstUpcoming = node.items.findIndex((it) => it.status === 'upcoming');
          const makeAsOf = () => {
            const li = document.createElement('li');
            li.className = 'ds-iui-timeline__asof';
            li.textContent = node.asOfLabel;
            return li;
          };
          node.items.forEach((it, idx) => {
            if (node.asOfLabel && idx === firstUpcoming) el.append(makeAsOf());
            const li = document.createElement('li');
            li.className = `ds-iui-timeline__item${it.tone ? ` ds-iui-tone-${it.tone}` : ''}`;
            li.dataset.status = it.status;
            const rail = document.createElement('span');
            rail.className = 'ds-iui-timeline__rail';
            rail.setAttribute('aria-hidden', 'true');
            const dot = document.createElement('span');
            dot.className = 'ds-iui-timeline__dot';
            rail.append(dot);
            const content = document.createElement('div');
            content.className = 'ds-iui-timeline__content';
            const top = document.createElement('div');
            top.className = 'ds-iui-timeline__top';
            const title = document.createElement('span');
            title.className = 'ds-iui-timeline__title';
            title.textContent = it.title;
            top.append(title);
            if (it.time) {
              const tm = document.createElement('span');
              tm.className = 'ds-iui-timeline__time';
              tm.textContent = it.time;
              top.append(tm);
            }
            content.append(top);
            if (it.detail) {
              const det = document.createElement('span');
              det.className = 'ds-iui-timeline__detail';
              det.textContent = it.detail;
              content.append(det);
            }
            li.append(rail, content);
            el.append(li);
          });
          if (node.asOfLabel && firstUpcoming < 0) el.append(makeAsOf());
          break;
        }
        case 'callout': {
          const isInline = node.variant === 'inline';
          el = document.createElement('div');
          el.className = `ds-iui-node ds-iui-callout ds-iui-tone-${node.tone}${isInline ? ' ds-iui-callout--inline' : ''}`;
          el.setAttribute('role', 'note');
          if (isInline) {
            const dot = document.createElement('span');
            dot.className = 'ds-iui-callout__dot';
            dot.setAttribute('aria-hidden', 'true');
            const bodySpan = document.createElement('span');
            bodySpan.className = 'ds-iui-callout__body';
            if (node.title) {
              const t = document.createElement('span');
              t.className = 'ds-iui-callout__title';
              t.textContent = node.title;
              bodySpan.append(t);
            }
            const p = document.createElement('span');
            p.className = 'ds-iui-callout__text';
            p.textContent = node.text;
            bodySpan.append(p);
            el.append(dot, bodySpan);
          } else {
            if (node.title) {
              const t = document.createElement('span');
              t.className = 'ds-iui-callout__title';
              t.textContent = node.title;
              el.append(t);
            }
            const p = document.createElement('p');
            p.className = 'ds-iui-callout__text';
            p.textContent = node.text;
            el.append(p);
          }
          break;
        }
        case 'segmented_toggle': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-seg';
          if (node.label) {
            const lbl = document.createElement('span');
            lbl.className = 'ds-iui-seg__label';
            lbl.textContent = node.label;
            el.append(lbl);
          }
          const scroll = document.createElement('div');
          scroll.className = 'ds-iui-tabs__scroll';
          const bar = document.createElement('div');
          bar.className = 'ds-pill-tabs ds-iui-tabs__bar';
          bar.setAttribute('role', 'radiogroup');
          if (node.label) bar.setAttribute('aria-label', node.label);
          const curVal = () => {
            const v = stateMap.get(node.bindKey);
            return node.options.some((o) => o.id === v) ? v : node.defaultValue;
          };
          node.options.forEach((op) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ds-pill-tabs__tab';
            btn.setAttribute('role', 'radio');
            btn.dataset.value = op.id;
            btn.setAttribute('data-iui-focus-key', `${focusPrefix}:seg:${op.id}`);
            const sel = curVal() === op.id;
            btn.setAttribute('aria-checked', String(sel));
            btn.tabIndex = sel ? 0 : -1;
            btn.textContent = op.label;
            bar.append(btn);
          });
          scroll.append(bar);
          el.append(scroll);

          const ptCtl = pillTabs(bar, {
            select: Math.max(0, node.options.findIndex((o) => o.id === curVal())),
            onChange: (_i, val) => notifyState(node.bindKey, val),
          });
          if (ptCtl) {
            pillTabControllers.push(ptCtl);
            childCleanups.push(() => ptCtl.destroy());
          }
          reactiveUpdaters.push(() => {
            const idx = node.options.findIndex((o) => o.id === curVal());
            if (ptCtl && idx >= 0 && ptCtl.get() !== idx) ptCtl.select(idx, { silent: true });
          });
          break;
        }
        case 'linear_stepper': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-stepper';
          const head = document.createElement('div');
          head.className = 'ds-iui-stepper__head';
          const lbl = document.createElement('span');
          lbl.className = 'ds-iui-stepper__label';
          lbl.textContent = node.label;
          const readout = document.createElement('span');
          readout.className = 'ds-iui-stepper__readout';
          head.append(lbl, readout);

          const controls = document.createElement('div');
          controls.className = 'ds-iui-stepper__controls';
          const decBtn = document.createElement('button');
          decBtn.type = 'button';
          decBtn.className = 'ds-iui-stepper__btn';
          decBtn.setAttribute('aria-label', `Decrease ${node.label}`);
          decBtn.setAttribute('data-iui-focus-key', `${focusPrefix}:dec`);
          decBtn.textContent = '−';

          const range = document.createElement('input');
          range.type = 'range';
          range.className = 'ds-iui-range';
          const ticks = iuiTicks(node.min, node.max, node.step);
          const currentIndex = () => ticks.index(stateMap.get(node.bindKey));
          range.min = '0';
          range.max = String(ticks.last);
          range.disabled = ticks.last === 0n;
          range.step = '1';
          range.setAttribute('aria-label', node.label);
          range.setAttribute('data-iui-focus-key', `${focusPrefix}:range`);

          const incBtn = document.createElement('button');
          incBtn.type = 'button';
          incBtn.className = 'ds-iui-stepper__btn';
          incBtn.setAttribute('aria-label', `Increase ${node.label}`);
          incBtn.setAttribute('data-iui-focus-key', `${focusPrefix}:inc`);
          incBtn.textContent = '+';

          controls.append(decBtn, range, incBtn);
          el.append(head, controls);

          const display = value => {
            const text = value.toFixed(ticks.places);
            return (Number(text) === value ? text : String(value)) + (node.unit ? ' ' + node.unit : '');
          };
          const presetBtns = [];
          if (node.presets.length) {
            const pRow = document.createElement('div');
            pRow.className = 'ds-iui-presets';
            node.presets.forEach((pv, pi) => {
              const snapped = ticks.at(ticks.index(pv));
              const pb = document.createElement('button');
              pb.type = 'button';
              pb.className = 'ds-iui-preset';
              pb.setAttribute('data-iui-focus-key', `${focusPrefix}:pre:${pi}`);
              pb.textContent = display(snapped);
              const onPre = () => notifyState(node.bindKey, snapped);
              pb.addEventListener('click', onPre);
              childCleanups.push(() => pb.removeEventListener('click', onPre));
              pRow.append(pb);
              presetBtns.push({ btn: pb, val: snapped });
            });
            el.append(pRow);
          }

          if (node.actionLabel) {
            const foot = document.createElement('div');
            foot.className = 'ds-iui-stepper__foot';
            const act = document.createElement('button');
            act.type = 'button';
            act.className = 'ds-btn ds-btn--primary ds-btn--small';
            act.setAttribute('data-iui-focus-key', `${focusPrefix}:act`);
            act.textContent = node.actionLabel;
            if (node.actionDisabled) {
              act.disabled = true;
              if (node.actionDisabledReason) {
                const reasonId = `iui-reason-${cardId}-${node._path.replace(/[^A-Za-z0-9_-]/g, '_')}`;
                const srReason = document.createElement('span');
                srReason.id = reasonId;
                srReason.className = 'ds-sr';
                srReason.textContent = node.actionDisabledReason;
                act.setAttribute('aria-describedby', reasonId);
                foot.append(srReason);
              }
            }
            const onAct = () => {
              if (act.disabled) return;
              const state = iuiStateMapToObject(stateMap);
              const cur = ticks.at(currentIndex());
              state[node.bindKey] = cur;
              onAction?.({ cardId, bindKey: node.bindKey, value: cur, state });
            };
            act.addEventListener('click', onAct);
            childCleanups.push(() => act.removeEventListener('click', onAct));
            foot.append(act);
            el.append(foot);
          }

          const syncStepper = () => {
            const index = currentIndex();
            const cur = ticks.at(index);
            range.value = String(index);
            range.dataset.value = String(cur);
            const txt = display(cur);
            readout.textContent = txt;
            range.setAttribute('aria-valuetext', txt);
            decBtn.disabled = index === 0n;
            incBtn.disabled = index === ticks.last;
            for (const p of presetBtns) p.btn.setAttribute('aria-pressed', String(cur === p.val));
          };
          syncStepper();

          let tracking;
          const onRangeDown = (e) => {
            if (e.button !== 0 || tracking || range.disabled) return;
            beginDrag();
            tracking = trackPointer(range, e.pointerId, () => {
              tracking = null;
              endDrag();
            });
          };
          const selectTick = i => notifyState(node.bindKey, ticks.at(i));
          const onRangeInput = () => selectTick(BigInt(range.valueAsNumber));
          const onDec = () => selectTick(currentIndex() - 1n);
          const onInc = () => selectTick(currentIndex() + 1n);
          range.addEventListener('pointerdown', onRangeDown);
          range.addEventListener('input', onRangeInput);
          decBtn.addEventListener('click', onDec);
          incBtn.addEventListener('click', onInc);
          childCleanups.push(() => {
            tracking?.abort();
            range.removeEventListener('pointerdown', onRangeDown);
            range.removeEventListener('input', onRangeInput);
            decBtn.removeEventListener('click', onDec);
            incBtn.removeEventListener('click', onInc);
          });
          reactiveUpdaters.push(syncStepper);
          break;
        }
        case 'option_choice': {
          el = document.createElement('div');
          el.className = 'ds-iui-node ds-iui-options';
          const grid = document.createElement('div');
          grid.className = 'ds-iui-options__grid';
          grid.setAttribute('role', 'radiogroup');

          const curSelected = () => {
            const v = stateMap.get(node.stateKey);
            return node.options.find((o) => o.id === v);
          };

          const cardBtns = [];
          node.options.forEach((op, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ds-iui-option';
            btn.setAttribute('role', 'radio');
            btn.setAttribute('data-iui-focus-key', `${focusPrefix}:opt:${op.id}`);
            const head = document.createElement('span');
            head.className = 'ds-iui-option__head';
            const title = document.createElement('span');
            title.className = 'ds-iui-option__title';
            title.textContent = op.title;
            head.append(title);
            if (op.recommended) {
              const rec = document.createElement('span');
              rec.className = 'ds-iui-option__rec';
              rec.textContent = node.recommendedLabel;
              head.append(rec);
            }
            btn.append(head);
            if (op.summary) {
              const sum = document.createElement('span');
              sum.className = 'ds-iui-option__summary';
              sum.textContent = op.summary;
              btn.append(sum);
            }
            if (op.pros.length || op.cons.length) {
              const bullets = document.createElement('span');
              bullets.className = 'ds-iui-option__bullets';
              for (const pr of op.pros) {
                const item = document.createElement('span');
                item.className = 'ds-iui-option__pro';
                item.textContent = `+ ${pr}`;
                bullets.append(item);
              }
              for (const cn of op.cons) {
                const item = document.createElement('span');
                item.className = 'ds-iui-option__con';
                item.textContent = `− ${cn}`;
                bullets.append(item);
              }
              btn.append(bullets);
            }
            if (op.impact) {
              const imp = document.createElement('span');
              imp.className = 'ds-iui-option__impact';
              imp.textContent = op.impact;
              btn.append(imp);
            }
            const onPick = () => notifyState(node.stateKey, op.id);
            const onKey = (e) => {
              if (e.isComposing || e.keyCode === 229) return;
              let next = null;
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % node.options.length;
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + node.options.length) % node.options.length;
              else if (e.key === 'Home') next = 0;
              else if (e.key === 'End') next = node.options.length - 1;
              if (next === null) return;
              e.preventDefault();
              notifyState(node.stateKey, node.options[next].id);
              cardBtns[next]?.btn.focus({ preventScroll: true });
            };
            btn.addEventListener('click', onPick);
            btn.addEventListener('keydown', onKey);
            childCleanups.push(() => {
              btn.removeEventListener('click', onPick);
              btn.removeEventListener('keydown', onKey);
            });
            grid.append(btn);
            cardBtns.push({ btn, op });
          });

          const foot = document.createElement('div');
          foot.className = 'ds-iui-options__foot';
          const confirmBtn = document.createElement('button');
          confirmBtn.type = 'button';
          confirmBtn.className = 'ds-btn ds-btn--primary ds-btn--small';
          confirmBtn.setAttribute('data-iui-focus-key', `${focusPrefix}:confirm`);
          const onConfirm = () => {
            const picked = curSelected();
            if (!picked) return;
            const state = iuiStateMapToObject(stateMap);
            state[node.stateKey] = picked.id;
            onSelect?.({ cardId, stateKey: node.stateKey, option: picked, state });
          };
          confirmBtn.addEventListener('click', onConfirm);
          childCleanups.push(() => confirmBtn.removeEventListener('click', onConfirm));
          foot.append(confirmBtn);
          el.append(grid, foot);

          const syncChoice = () => {
            const picked = curSelected();
            for (const c of cardBtns) {
              const sel = c.op.id === picked?.id;
              c.btn.setAttribute('aria-checked', String(sel));
              c.btn.tabIndex = sel || (!picked && c === cardBtns[0]) ? 0 : -1;
            }
            confirmBtn.textContent = picked?.actionLabel || node.confirmLabel;
            confirmBtn.disabled = !picked;
          };
          syncChoice();
          reactiveUpdaters.push(syncChoice);
          break;
        }
        default: {
          el = document.createElement('div');
          break;
        }
      }

      if (node.id) {
        el.dataset.iuiId = `iui-${cardId}-${node.id}`;
      }

      if (node.when) {
        const syncWhen = () => {
          const visible = iuiCheckCondition(node.when, stateMap);
          el.hidden = !visible;
          if (visible) el.removeAttribute('inert');
          else el.setAttribute('inert', '');
        };
        syncWhen();
        reactiveUpdaters.push(syncWhen);
      }

      return el;
    };

    const card = document.createElement('section');
    card.className = 'ds-card ds-iui-card';
    card.dataset.iuiCardId = normalized.id;
    if (normalized.title) {
      const h = document.createElement('h3');
      h.className = 'ds-iui-card__title';
      h.textContent = normalized.title;
      card.append(h);
    }
    card.append(buildNode(normalized.body));
    host.replaceChildren(card);
    syncVisiblePillTabs();

    if (savedFocusKey) {
      const target = [...host.querySelectorAll('[data-iui-focus-key]')].find((n) => n.getAttribute('data-iui-focus-key') === savedFocusKey);
      if (target && !target.closest('[hidden], [inert]')) target.focus({ preventScroll: true });
    }
    return true;
  };

  const destroy = registerAgentViz(host, 'intelligentUI', () => {
    if (destroyed) return;
    destroyed = true;
    pendingSpec = null;
    activeDragCount = 0;
    cleanupChildren();
    host.replaceChildren();
  });

  applySpec(spec, { force: true });

  return {
    el: host,
    update: (nextSpec) => applySpec(nextSpec),
    getState: () => {
      if (!cardId) return {};
      const m = getHostBuckets().get(cardId);
      return m ? iuiStateMapToObject(m) : {};
    },
    setState: (key, val) => {
      if (destroyed || !cardId || !iuiIsSafeKey(key) || !iuiIsStateValue(val)) return false;
      const m = getHostBuckets().get(cardId);
      if (!m) return false;
      m.set(key, val);
      refresh(m);
      return true;
    },
    destroy,
  };
}
/*DS-MORE-END*/

// ---------- Ref-21 (transitions-ds) tooltipGroup, listRows, chips ----------

const tooltipGroupMap = new WeakMap();
let tooltipIdSeq = 0;

/**
 * Shared sliding tooltip group (Ref-21): 80ms first-open delay, 0ms sibling glide, WCAG 1.4.13 hoverable bridge + 100ms
 * grace timer, viewport clamping at 320px, touch ignored, Esc dismiss, reduced-motion opacity-only snap.
 */
export function tooltipGroup(root) {
  if (!root) return null;
  if (tooltipGroupMap.has(root)) return tooltipGroupMap.get(root);
  let tip, createdTip, usePopover;
  const mountTip = () => {
    tip = root.querySelector(':scope > .ds-tooltip');
    createdTip = !tip;
    if (!tip) {
      tip = document.createElement('span');
      tip.className = 'ds-tooltip';
      tip.setAttribute('role', 'tooltip');
      tip.setAttribute('aria-hidden', 'true');
      root.append(tip);
    }
    usePopover = typeof tip.showPopover === 'function';
    if (usePopover && !tip.hasAttribute('popover')) tip.setAttribute('popover', 'manual');
    if (!tip.id) tip.id = `ds-tip-${++tooltipIdSeq}`;
  };
  mountTip();

  // Ensure icon-only triggers without visible text / aria-label still expose an accessible name at rest (WCAG 4.1.2).
  root.querySelectorAll('[data-tooltip]').forEach((tr) => {
    if (!tr.getAttribute('aria-label') && !tr.getAttribute('aria-labelledby') && !tr.textContent.trim()) {
      const label = tr.getAttribute('data-tooltip');
      if (label) tr.setAttribute('aria-label', label);
    }
  });

  let openTimer = 0;
  let graceTimer = 0;
  let hidePopoverTimer = 0;
  let openSeq = 0;
  let activeTrigger = null;
  let addedDescription = null;
  let removed = null;
  let destroyed = false;

  const clearTimers = () => {
    clearTimeout(openTimer);
    clearTimeout(graceTimer);
    clearTimeout(hidePopoverTimer);
    openTimer = 0;
    graceTimer = 0;
    hidePopoverTimer = 0;
  };

  const descriptionIds = trigger => (trigger.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
  const unbindDescribedBy = () => {
    if (!addedDescription) return;
    const ids = descriptionIds(activeTrigger).filter(id => id !== addedDescription);
    if (ids.length) activeTrigger.setAttribute('aria-describedby', ids.join(' '));
    else activeTrigger.removeAttribute('aria-describedby');
    addedDescription = null;
  };

  const closePopover = () => {
    if (!usePopover || tip.parentNode !== root) return;
    try { if (tip.matches(':popover-open')) tip.hidePopover(); } catch { /* ignore */ }
  };

  const hide = (immediate = false) => {
    openSeq += 1;
    const mySeq = openSeq;
    clearTimers();
    if (removed) {
      removed.disconnect();
      removed = null;
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    }
    unbindDescribedBy();
    activeTrigger = null;
    if (tip.parentNode !== root) return;
    tip.removeAttribute('data-open');
    tip.setAttribute('aria-hidden', 'true');
    tip.style.removeProperty('width');
    if (!usePopover) return;
    if (immediate || reduce()) {
      closePopover();
    } else {
      const outMs = msVar(tip, '--ds-indicator-out', 100);
      hidePopoverTimer = setTimeout(() => {
        hidePopoverTimer = 0;
        if (openSeq === mySeq) closePopover();
      }, outMs + 20);
    }
  };

  const positionFor = (trigger, instant) => {
    const text = trigger.getAttribute('data-tooltip') || '';
    if (!text) { hide(true); return; }
    if (usePopover) {
      try { if (!tip.matches(':popover-open')) tip.showPopover(); } catch { /* ignore */ }
    }
    const isReduced = reduce();
    const prevW = (!instant && !isReduced && tip.dataset.open === 'true') ? Math.ceil(tip.getBoundingClientRect().width) : 0;

    // Measure natural width at rest without animating from 'auto'.
    tip.setAttribute('data-ds-instant', '');
    tip.textContent = text;
    tip.style.removeProperty('width');
    const naturalW = Math.ceil(tip.getBoundingClientRect().width);
    const tipH = Math.ceil(tip.getBoundingClientRect().height);
    const vw = window.innerWidth || document.documentElement.clientWidth || 320;
    const maxW = Math.max(48, vw - 16);
    const w = Math.min(naturalW, maxW);
    const r = trigger.getBoundingClientRect();
    let x = Math.round(Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2)));
    let y = Math.round(r.top - tipH - 8);
    if (y < 8) y = Math.round(r.bottom + 8);

    // Fallback offset adjustment only when Popover API is unavailable and a transformed/backdrop-filter ancestor creates a containing block.
    if (!usePopover) {
      tip.style.setProperty('--ds-tip-x', '0px');
      tip.style.setProperty('--ds-tip-y', '0px');
      const origin = tip.getBoundingClientRect();
      x = Math.round(x - origin.left);
      y = Math.round(y - origin.top);
    }

    if (prevW > 0 && Math.abs(w - prevW) >= 1) {
      tip.style.width = `${prevW}px`;
      void tip.offsetWidth;
      tip.removeAttribute('data-ds-instant');
      tip.style.width = `${w}px`;
      tip.style.setProperty('--ds-tip-x', `${x}px`);
      tip.style.setProperty('--ds-tip-y', `${y}px`);
      return;
    }

    tip.style.setProperty('--ds-tip-x', `${x}px`);
    tip.style.setProperty('--ds-tip-y', `${y}px`);
    if (!isReduced) tip.style.width = `${w}px`;
    if (instant && !isReduced) {
      void tip.offsetWidth;
      const current = tip;
      requestAnimationFrame(() => { if (!destroyed && current.parentNode === root) current.removeAttribute('data-ds-instant'); });
    } else {
      tip.removeAttribute('data-ds-instant');
    }
  };

  const show = (trigger) => {
    if (destroyed || !trigger?.isConnected || !root.contains(trigger) || !trigger.dataset.tooltip) return;
    if (tip.parentNode !== root) {
      hide(true);
      mountTip();
    }
    openSeq += 1;
    clearTimers();
    const wasOpen = tip.dataset.open === 'true';
    if (activeTrigger !== trigger || trigger.dataset.tooltipDescribed !== 'true') unbindDescribedBy();
    activeTrigger = trigger;
    if (trigger.dataset.tooltipDescribed === 'true') {
      const ids = descriptionIds(trigger);
      if (!ids.includes(tip.id)) {
        addedDescription = tip.id;
        trigger.setAttribute('aria-describedby', [...ids, tip.id].join(' '));
      }
      tip.removeAttribute('aria-hidden');
    } else {
      tip.setAttribute('aria-hidden', 'true');
    }
    positionFor(trigger, !wasOpen);
    tip.dataset.open = 'true';
    if (!removed) {
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', onScrollOrResize, { passive: true });
      window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
      removed = new MutationObserver(() => {
        if (!tip.isConnected || tip.parentNode !== root || !root.contains(activeTrigger)) hide(true);
      });
      removed.observe(document, { childList: true, subtree: true });
      const tree = root.getRootNode();
      if (tree !== document) removed.observe(tree, { childList: true, subtree: true });
    }
  };

  const scheduleShow = (trigger, immediate = false) => {
    if (destroyed || !trigger) return;
    clearTimeout(graceTimer);
    clearTimeout(hidePopoverTimer);
    graceTimer = 0;
    hidePopoverTimer = 0;
    const alreadyOpen = tip.dataset.open === 'true';
    if (alreadyOpen || immediate) {
      show(trigger);
      return;
    }
    clearTimeout(openTimer);
    openTimer = setTimeout(() => { openTimer = 0; show(trigger); }, 80);
  };

  const onPointerOver = (e) => {
    if (e.pointerType === 'touch') return;
    if (e.target === tip || tip.contains(e.target)) {
      clearTimeout(graceTimer);
      graceTimer = 0;
      return;
    }
    const trigger = e.target.closest?.('[data-tooltip]');
    if (!trigger || !root.contains(trigger)) return;
    scheduleShow(trigger, false);
  };

  const onPointerOut = (e) => {
    if (e.pointerType === 'touch') return;
    const next = e.relatedTarget;
    if (next && (next === tip || tip.contains(next))) return;
    const nextTrigger = next?.closest?.('[data-tooltip]');
    if (nextTrigger && root.contains(nextTrigger)) return;
    if (e.target === tip || tip.contains(e.target)) {
      hide();
      return;
    }
    clearTimeout(openTimer);
    openTimer = 0;
    if (tip.dataset.open !== 'true') return;
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => { graceTimer = 0; hide(); }, 100);
  };

  const onFocusIn = (e) => {
    const trigger = e.target.closest?.('[data-tooltip]');
    if (!trigger || !root.contains(trigger)) return;
    const isKey = document.documentElement.dataset.dsInput === 'keyboard'
      || (typeof trigger.matches === 'function' && trigger.matches(':focus-visible'));
    if (isKey) scheduleShow(trigger, true);
  };

  const onFocusOut = (e) => {
    const next = e.relatedTarget;
    if (next && root.contains(next) && next.closest?.('[data-tooltip]')) return;
    hide();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && tip.dataset.open === 'true') hide();
  };

  const onScrollOrResize = () => {
    if (tip.dataset.open !== 'true') return;
    if (!activeTrigger?.isConnected || !root.contains(activeTrigger)) hide(true);
    else if (tip.parentNode !== root) show(activeTrigger);
    else positionFor(activeTrigger, true);
  };

  root.addEventListener('pointerover', onPointerOver);
  root.addEventListener('pointerout', onPointerOut);
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('focusout', onFocusOut);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    hide(true);
    root.removeEventListener('pointerover', onPointerOver);
    root.removeEventListener('pointerout', onPointerOut);
    root.removeEventListener('focusin', onFocusIn);
    root.removeEventListener('focusout', onFocusOut);
    if (createdTip && tip.parentNode === root) tip.remove();
    tooltipGroupMap.delete(root);
  };

  const api = { hide, destroy };
  tooltipGroupMap.set(root, api);
  return api;
}

function ensureLiveRegion(root) {
  let live = root.querySelector(':scope > [data-ds-live="true"]');
  if (!live) {
    live = document.createElement('span');
    live.className = 'ds-sr';
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.dataset.dsLive = 'true';
    root.append(live);
  }
  return live;
}

function announceLive(root, live, msg) {
  live.textContent = '';
  requestAnimationFrame(() => { if (live.parentNode === root) live.textContent = msg; });
}

function migrateFocusBeforeRemove(root, item, itemSelector, focusSelector) {
  const active = document.activeElement;
  if (!active || !item.contains(active)) return;
  const items = [...root.querySelectorAll(`:scope > ${itemSelector}`)].filter((el) => el.dataset.state !== 'exiting' && el.dataset.state !== 'collapsing');
  const idx = items.indexOf(item);
  const neighbor = items[idx + 1] || items[idx - 1];
  const target = neighbor?.querySelector(focusSelector) || neighbor;
  if (target && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
    return;
  }
  if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
  root.focus?.({ preventScroll: true });
}

// Rows and chips share the same two phases. A reused root must not inherit a half-finished transition.
const listRemovals = new WeakMap();
function listMotion(root, flash = false) {
  const pending = new Map();
  const clear = el => {
    const run = pending.get(el);
    if (!run) return;
    pending.delete(el);
    const { state } = run;
    if (state !== 'entering') {
      if (listRemovals.get(el) !== run) return;
      listRemovals.delete(el);
    }
    if (el.dataset.state === state) delete el.dataset.state;
    if (flash && state === 'entering' && el.dataset.flash === 'true') delete el.dataset.flash;
  };
  const enter = el => {
    if (reduce() || !root.isConnected) return;
    const run = { state: 'entering' };
    pending.set(el, run);
    el.dataset.state = 'entering';
    if (flash) el.dataset.flash = 'true';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (pending.get(el) !== run) return;
      if (el.dataset.state === 'entering') delete el.dataset.state;
      if (!flash || !el.isConnected) { clear(el); return; }
      setTimeout(() => {
        if (pending.get(el) === run) clear(el);
      }, msVar(el, '--ds-standard', 360));
    }));
  };
  const leave = async (el, inner) => {
    clear(el);
    if (!reduce() && el.isConnected) {
      const run = {};
      pending.set(el, run);
      listRemovals.set(el, run);
      for (const [state, target, duration] of [
        ['exiting', inner || el, '--ds-quick-exit'],
        ['collapsing', el, '--ds-list-collapse'],
      ]) {
        run.state = state;
        el.dataset.state = state;
        await settle(target, msVar(target, duration, state === 'exiting' ? 180 : 200));
        if (pending.get(el) !== run) return false;
        if (listRemovals.get(el) !== run || !root.contains(el) || el.dataset.state !== state) {
          clear(el);
          return false;
        }
      }
      clear(el);
    }
    el.remove();
    return true;
  };
  return { enter, leave, destroy: () => pending.forEach((_, el) => clear(el)) };
}

const listRowsMap = new WeakMap();

/**
 * Dynamic list rows (Ref-21): pure CSS grid-template-rows 0fr <-> 1fr, resting overflow: visible so focus rings stay
 * unclipped, focus migration on delete, aria-live announcements, zero innerHTML/inline styles.
 */
export function listRows(root) {
  if (!root) return null;
  if (listRowsMap.has(root)) return listRowsMap.get(root);
  const motion = listMotion(root, true);
  ensureLiveRegion(root);
  let destroyed = false;

  const remove = async (row) => {
    if (destroyed || !row || !root.contains(row) || row.dataset.state === 'exiting' || row.dataset.state === 'collapsing') return false;
    const labelText = row.querySelector('.ds-row__label')?.textContent?.trim() || 'Item';
    migrateFocusBeforeRemove(root, row, '.ds-row', '[data-ds-row-remove], button');
    if (destroyed || !root.contains(row)) return false;
    announceLive(root, ensureLiveRegion(root), `Removed ${labelText}`);
    return motion.leave(row, row.querySelector(':scope > .ds-row__inner'));
  };

  const add = (label, { removeLabel = 'Remove', prepend = false } = {}) => {
    if (destroyed) return null;
    const text = String(label ?? '').trim();
    const row = document.createElement('div');
    row.className = 'ds-row';
    const inner = document.createElement('div');
    inner.className = 'ds-row__inner';
    const span = document.createElement('span');
    span.className = 'ds-row__label';
    span.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-btn ds-btn--text ds-btn--small';
    btn.setAttribute('data-ds-row-remove', '');
    btn.setAttribute('aria-label', `${removeLabel} ${text}`);
    btn.textContent = removeLabel;
    inner.append(span, btn);
    row.append(inner);

    motion.enter(row);
    const live = ensureLiveRegion(root);
    if (prepend) root.prepend(row);
    else root.insertBefore(row, live);
    announceLive(root, live, `Added ${text}`);
    return row;
  };

  const onClick = (e) => {
    const btn = e.target.closest?.('[data-ds-row-remove]');
    if (!btn || !root.contains(btn)) return;
    const row = btn.closest('.ds-row');
    if (row) remove(row);
  };

  root.addEventListener('click', onClick);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('click', onClick);
    motion.destroy();
    listRowsMap.delete(root);
  };

  const api = { add, remove, destroy };
  listRowsMap.set(root, api);
  return api;
}

const chipsMap = new WeakMap();

/**
 * Wrapping removable chips (Ref-21): pure CSS grid-template-columns 1fr <-> 0fr, spacing inside clip cell so unmount
 * never jumps, resting overflow: visible for focus rings, max-width 100% ellipsis at 320px, zero innerHTML/inline styles.
 */
export function chips(root) {
  if (!root) return null;
  if (chipsMap.has(root)) return chipsMap.get(root);
  const motion = listMotion(root);
  ensureLiveRegion(root);
  let destroyed = false;

  const remove = async (wrap) => {
    if (destroyed || !wrap || !root.contains(wrap) || wrap.dataset.state === 'exiting' || wrap.dataset.state === 'collapsing') return false;
    const labelText = wrap.querySelector('.ds-chip__label')?.textContent?.trim() || 'Tag';
    migrateFocusBeforeRemove(root, wrap, '.ds-chip-wrap', '.ds-chip__remove, button');
    if (destroyed || !root.contains(wrap)) return false;
    announceLive(root, ensureLiveRegion(root), `Removed tag ${labelText}`);
    return motion.leave(wrap, wrap.querySelector('.ds-chip'));
  };

  const add = (label, { removeLabel = 'Remove' } = {}) => {
    if (destroyed) return null;
    const text = String(label ?? '').trim();
    const wrap = document.createElement('span');
    wrap.className = 'ds-chip-wrap';
    const clip = document.createElement('span');
    clip.className = 'ds-chip-clip';
    const chip = document.createElement('span');
    chip.className = 'ds-chip';
    const textEl = document.createElement('span');
    textEl.className = 'ds-chip__label';
    textEl.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ds-chip__remove';
    btn.setAttribute('aria-label', `${removeLabel} ${text}`);
    btn.textContent = '×';
    chip.append(textEl, btn);
    clip.append(chip);
    wrap.append(clip);

    motion.enter(wrap);
    const live = ensureLiveRegion(root);
    root.insertBefore(wrap, live);
    announceLive(root, live, `Added tag ${text}`);
    return wrap;
  };

  const onClick = (e) => {
    const btn = e.target.closest?.('.ds-chip__remove');
    if (!btn || !root.contains(btn)) return;
    const wrap = btn.closest('.ds-chip-wrap');
    if (wrap) remove(wrap);
  };

  root.addEventListener('click', onClick);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('click', onClick);
    motion.destroy();
    chipsMap.delete(root);
  };

  const api = { add, remove, destroy };
  chipsMap.set(root, api);
  return api;
}

// ---------- wiring ----------

/** What `init` wires: a selector, what to do with each element it finds, and for dialogs what `data-ds-open` and `data-ds-close` call. */
const PARTS = [
  ['dialog.ds-sheet', wireSheet, openSheet, closeSheet],
  ['dialog.ds-drawer', (el) => { if (!el._dsDrawer) drawer(el); }, openDrawer, closeDrawer],
  ['details.ds-menu', wireMenu],
  ['.ds-expand', wireExpand],
  ['.ds-number[data-value]', (el) => number(el, el.dataset.value)],
  ['.ds-accordion', (el) => wireAccordion(el)],
  ['.ds-ring[data-total]', (el) => progressRing(el, { value: Number(el.dataset.value || 0), total: Number(el.dataset.total || 1) })],
  ['.ds-check-ring', (el) => checkRing(el)],
  ['.ds-pill-tabs', (el) => pillTabs(el)],
  ['.ds-tooltip-group', (el) => tooltipGroup(el)],
  ['.ds-rows', (el) => listRows(el)],
  ['.ds-chips', (el) => chips(el)],
];

/** What the page gets as `window.ds`. */
const LIB = {
  init, toast, hideToast, number, shake,
  openSheet, closeSheet, openDrawer, closeDrawer, drawer,
  closeMenu, growPanel, confirm, busy, copy,
  shortcuts, optimistic, undoAction, drainPendingUndos, commandPalette,
  swapText, morphButton, progressRing, wireAccordion, checkRing, glide, flip, keepAnchor, pillTabs,
  spring, autoHeight, toastStack, tooltipGroup, listRows, chips,
};

/*DS-MORE-START*/
PARTS.push(
  ['dialog.ds-spotlight', wireSpotlight, openSpotlight, closeSpotlight],
  ['.ds-btn--iridescent', wireIridescent],
  ['.ds-range-grid[data-range]', (el) => {
    const parts = el.dataset.range.split(',').map(Number);
    if (parts.length === 2) setRange(el, parts[0], parts[1]);
  }],
);

Object.assign(LIB, {
  openSpotlight, closeSpotlight, triggerSpotlightFlip,
  toggleSecretMask, flyDot, otp, setRange, inlineBar, scrub, curveScrub, streamText,
  waitLanes, decisionInbox, aiTrail, recommendation, morphTray, slideConfirm, asyncPill,
  motionKernel, motion: motionKernel(), numberFlow,
  validateIntelligentUI, renderIntelligentUI,
});
/*DS-MORE-END*/

/** Wires every component under `root`: sheets, drawers, spotlights, iridescent buttons, menus, expanding cards, numbers, accordions, rings, status rings, pill tabs, range grids, toast buttons, tooltip groups, rows, chips. */
export function init(root = document) {
  for (const [selector, wire] of PARTS) root.querySelectorAll(selector).forEach((el) => wire(el));
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-ds-open]');
    if (open) {
      const s = document.querySelector(open.dataset.dsOpen);
      const part = s && PARTS.findLast(([selector, , show]) => show && s.matches(selector));
      if (s) (part ? part[2] : openSheet)(s, open);
      return;
    }
    const close = e.target.closest('[data-ds-close]');
    if (close) {
      const part = PARTS.findLast(([selector, , , shut]) => shut && close.closest(selector));
      if (part) part[3](close.closest(part[0]));
      return;
    }
    const c = e.target.closest('.ds-copy__btn');
    if (c) { const box = c.closest('.ds-copy'); if (box) copy(box); return; }
    const t = e.target.closest('[data-ds-toast]');
    if (t) toast(t.dataset.dsToast);
  });
  // Dialogs of ours that the page makes later and opens or closes by itself leave like the others.
  document.querySelectorAll('dialog[open]').forEach(noteOpen);
  new MutationObserver((list) => {
    const opened = list.filter(({ target: el, oldValue }) => oldValue === null && el.open);
    for (const { target: el } of opened) noteOpen(el);
    const dialogs = new Set(list.map(r => r.target).filter(el => el.localName === 'dialog'));
    if (dialogs.size) {
      if (opened.length) raiseToasts(); // one closed and opened again at once is over the toast it holds
      const host = modalHost();
      document.querySelectorAll('.ds-toast[data-open], .ds-toast-stack[data-open]').forEach(el => placeToast(el, host));
    }
    for (const el of dialogs) if (el.matches(OUR_DIALOGS)) (GONE_AT_ONCE ? seeOut : holdTaps)(el);
  }).observe(document, { attributeFilter: ['open'], attributeOldValue: true, subtree: true });
  watchInput();
  watchPress();
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu']) {
    // Watched only, touches can scroll without waiting for this.
    window.addEventListener(type, sift, { capture: true, passive: type.startsWith('touch') });
  }
  window.addEventListener('pagehide', () => {
    pageUnloading = true;
    unloadEpoch += 1;
    for (const flight of [...inFlightUndos]) {
      try { flight.releaseLeaseForUnload(); } catch { /* ignore */ }
    }
    if (activeUndo) {
      try { activeUndo.flush({ unloading: true }); } catch { /* ignore */ }
    }
  });
  window.addEventListener('pageshow', () => { pageUnloading = false; });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init()); else init();
  window.ds = LIB;
}
