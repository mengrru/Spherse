import{c,aD as g,aB as u,aC as r,b$ as o,c0 as y}from"./index-CxePdvUM.js";/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const P=[["path",{d:"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",key:"1357e3"}],["path",{d:"M3 3v5h5",key:"1xhq8a"}]],w=c("rotate-ccw",P);function f(n,e,a=!0){return{queryKey:r.floatingPanels(n??""),queryFn:()=>{if(!e)throw new Error("API client unavailable");return e.getFloatingPanelSettings()},gcTime:Number.POSITIVE_INFINITY,enabled:a&&n!=null&&e!=null}}function d(n,e){return g(f(n,e))}async function h(n){await u.invalidateQueries({queryKey:r.floatingPanels(n)})}function s(n,e,a){y(n,e)&&u.setQueryData(r.floatingPanels(n),{ok:!0,panels:a})}async function m(n,e,a){const i=o(n),t=await e.addFloatingPanel(a);return s(n,i,t.panels),t}async function p(n,e,a,i){const t=o(n),l=await e.updateFloatingPanel(a,i);return s(n,t,l.panels),l}async function v(n,e,a){const i=o(n),t=await e.removeFloatingPanel(a);return s(n,i,t.panels),t}export{w as R,d as a,m as b,h as i,v as r,p as u};
