import{c as u,ax as y,aw as i,bT as r,bU as g,av as c}from"./main-Bq5gEfL-.js";/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const f=[["path",{d:"M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",key:"ct8e1f"}],["path",{d:"M14.084 14.158a3 3 0 0 1-4.242-4.242",key:"151rxh"}],["path",{d:"M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",key:"13bj9a"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]],w=u("eye-off",f);/**
 * @license lucide-react v1.17.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const P=[["path",{d:"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",key:"1357e3"}],["path",{d:"M3 3v5h5",key:"1xhq8a"}]],F=u("rotate-ccw",P);function d(e,a,n=!0){return{queryKey:i.floatingPanels(e??""),queryFn:()=>{if(!a)throw new Error("API client unavailable");return a.getFloatingPanelSettings()},gcTime:Number.POSITIVE_INFINITY,enabled:n&&e!=null&&a!=null}}function p(e,a){return y(d(e,a))}async function b(e){await c.invalidateQueries({queryKey:i.floatingPanels(e)})}function s(e,a,n){g(e,a)&&c.setQueryData(i.floatingPanels(e),{ok:!0,panels:n})}async function k(e,a,n){const o=r(e),t=await a.addFloatingPanel(n);return s(e,o,t.panels),t}async function m(e,a,n,o){const t=r(e),l=await a.updateFloatingPanel(n,o);return s(e,t,l.panels),l}async function v(e,a,n){const o=r(e),t=await a.removeFloatingPanel(n);return s(e,o,t.panels),t}export{w as E,F as R,p as a,k as b,b as i,v as r,m as u};
