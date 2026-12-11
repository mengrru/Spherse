import{j as z,r as l}from"./vendor-react-BztrDGzq.js";import{aC as _,g as C}from"./main-CP74C2B1.js";import{B as j,I as A}from"./vendor-ui-Dzd-zeCz.js";const h=r=>typeof r=="boolean"?`${r}`:r===0?"0":r,y=_,N=(r,t)=>e=>{var i;if((t==null?void 0:t.variants)==null)return y(r,e==null?void 0:e.class,e==null?void 0:e.className);const{variants:u,defaultVariants:n}=t,x=Object.keys(u).map(a=>{const s=e==null?void 0:e[a],d=n==null?void 0:n[a];if(s===null)return null;const o=h(s)||h(d);return u[a][o]}),c=e&&Object.entries(e).reduce((a,s)=>{let[d,o]=s;return o===void 0||(a[d]=o),a},{}),f=t==null||(i=t.compoundVariants)===null||i===void 0?void 0:i.reduce((a,s)=>{let{class:d,className:o,...b}=s;return Object.entries(b).every(m=>{let[g,v]=m;return Array.isArray(v)?v.includes({...n,...c}[g]):{...n,...c}[g]===v})?[...a,d,o]:a},[]);return y(r,x,f,e==null?void 0:e.class,e==null?void 0:e.className)},V=N("group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-xs/relaxed font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",{variants:{variant:{default:"bg-primary text-primary-foreground hover:bg-primary/80",outline:"border-border hover:bg-input/50 hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:bg-input/30",secondary:"bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",ghost:"hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",destructive:"bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",link:"text-primary underline-offset-4 hover:underline"},size:{default:"h-7 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",xs:"h-5 gap-1 rounded-sm px-2 text-[0.625rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-2.5",sm:"h-6 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",lg:"h-8 gap-1 px-2.5 text-xs/relaxed has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-4",icon:"size-7 [&_svg:not([class*='size-'])]:size-3.5","icon-xs":"size-5 rounded-sm [&_svg:not([class*='size-'])]:size-2.5","icon-sm":"size-6 [&_svg:not([class*='size-'])]:size-3","icon-lg":"size-8 [&_svg:not([class*='size-'])]:size-4"}},defaultVariants:{variant:"default",size:"default"}});function R({className:r,variant:t="default",size:e="default",...i}){return z.jsx(j,{"data-slot":"button",className:C(V({variant:t,size:e,className:r})),...i})}/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const w=(...r)=>r.filter((t,e,i)=>!!t&&t.trim()!==""&&i.indexOf(t)===e).join(" ").trim();/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const W=r=>r.replace(/([a-z0-9])([A-Z])/g,"$1-$2").toLowerCase();/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const L=r=>r.replace(/^([A-Z])|[\s-_]+(\w)/g,(t,e,i)=>i?i.toUpperCase():e.toLowerCase());/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const k=r=>{const t=L(r);return t.charAt(0).toUpperCase()+t.slice(1)};/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */var p={xmlns:"http://www.w3.org/2000/svg",width:24,height:24,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round"};/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const $=r=>{for(const t in r)if(t.startsWith("aria-")||t==="role"||t==="title")return!0;return!1},B=l.createContext({}),I=()=>l.useContext(B),S=l.forwardRef(({color:r,size:t,strokeWidth:e,absoluteStrokeWidth:i,className:u="",children:n,iconNode:x,...c},f)=>{const{size:a=24,strokeWidth:s=2,absoluteStrokeWidth:d=!1,color:o="currentColor",className:b=""}=I()??{},m=i??d?Number(e??s)*24/Number(t??a):e??s;return l.createElement("svg",{ref:f,...p,width:t??a??p.width,height:t??a??p.height,stroke:r??o,strokeWidth:m,className:w("lucide",b,u),...!n&&!$(c)&&{"aria-hidden":"true"},...c},[...x.map(([g,v])=>l.createElement(g,v)),...Array.isArray(n)?n:[n]])});/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const U=(r,t)=>{const e=l.forwardRef(({className:i,...u},n)=>l.createElement(S,{ref:n,iconNode:t,className:w(`lucide-${W(k(r))}`,`lucide-${r}`,i),...u}));return e.displayName=k(r),e};function K({className:r,type:t,...e}){return z.jsx(A,{type:t,"data-slot":"input",className:C("h-7 w-full min-w-0 rounded-md border border-input bg-input/20 px-2 py-0.5 text-xs/relaxed transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-xs/relaxed file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",r),...e})}export{R as B,K as I,N as a,U as c};
