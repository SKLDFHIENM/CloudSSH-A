// Local-only post-build step (not from upstream): injects a tiny vanilla-JS
// "site updated -> click to reload" hint into the generated Worker HTML
// (src/worker/html.ts). Invoked by .github/workflows/deploy-account.yml right
// after `pnpm run build:frontend`, before `wrangler deploy`.
//
// Why post-build injection instead of editing frontend/worker sources:
// the forks merge upstream/main on a schedule, and upstream actively edits
// src/worker/*, frontend/src/*, i18n locales and tests. Keeping this feature
// outside upstream-tracked files means `git merge upstream/main` never
// conflicts because of it, so the auto-sync chain keeps running unattended.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const htmlTs = path.join(root, 'src', 'worker', 'html.ts');

const MARK = 'data-reload-hint';
// The generated html.ts holds the page as a single template literal ending in:
//   </body>\n</html>\n`;
const MARKER = '</body>\n</html>\n`;';

// Must not contain backslash, backtick or "${" (it is spliced into a template literal).
const snippet = `<script>(function(){
  'use strict';
  var PAGE='__PAGE_VERSION__';
  var hint=null,busy=false,last=0;
  function label(remote){
    var l=(navigator.language||'').toLowerCase();
    if(l.indexOf('zh-tw')===0||l.indexOf('zh-hk')===0||l.indexOf('zh-mo')===0||l.indexOf('zh-hant')===0){
      return ['站點已更新至 v'+remote+'，點擊重新整理','目前頁面為 v'+PAGE+'，站點已升級至 v'+remote+'。'];
    }
    if(l.indexOf('zh')===0){
      return ['站点已更新至 v'+remote+'，点击刷新','当前页面为 v'+PAGE+'，站点已升级至 v'+remote+'。'];
    }
    return ['Site updated to v'+remote+', click to reload','This page is v'+PAGE+'; the site is now v'+remote+'.'];
  }
  function show(remote){
    var t=label(remote);
    if(!hint){
      hint=document.createElement('button');
      hint.type='button';
      hint.setAttribute('data-reload-hint','');
      hint.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483000;padding:8px 14px;border:1px solid rgba(255,255,255,.18);border-radius:999px;background:#0f766e;color:#fff;font:500 13px/1.4 system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.35)';
      hint.addEventListener('click',function(){window.location.reload();});
      document.body.appendChild(hint);
    }
    hint.textContent=t[0];
    hint.title=t[1];
    hint.setAttribute('aria-label',t[1]);
  }
  function hide(){ if(hint){ hint.remove(); hint=null; } }
  function parse(etag){
    if(!etag) return '';
    var q=etag.indexOf('"');
    var v=q>=0?etag.slice(q+1):etag;
    var e=v.indexOf('"');
    if(e>=0) v=v.slice(0,e);
    if(v.slice(0,2)==='W/') v=v.slice(2);
    var d=v.indexOf('-');
    if(d>0) v=v.slice(0,d);
    var p=v.split('.');
    if(p.length!==3) return '';
    for(var i=0;i<3;i++) if(!/^[0-9]+$/.test(p[i])) return '';
    return v;
  }
  function check(){
    if(busy||document.visibilityState!=='visible'||navigator.onLine===false) return;
    var now=Date.now();
    if(now-last<10000) return;
    last=now; busy=true;
    fetch('/',{method:'HEAD',cache:'no-store',credentials:'omit',redirect:'error'})
      .then(function(r){ return r.headers.get('etag')||''; })
      .then(function(etag){ var v=parse(etag); if(v&&v!==PAGE) show(v); else hide(); })
      .catch(function(){})
      .then(function(){ busy=false; });
  }
  document.addEventListener('visibilitychange',function(){ if(document.visibilityState==='visible') check(); });
  window.addEventListener('online',check);
  window.addEventListener('pageshow',check);
})();</script>\n`;

if (snippet.includes('\\') || snippet.includes('`') || snippet.includes('${')) {
  console.error('reload-hint snippet must not contain backslash, backtick or "${"');
  process.exit(1);
}

const finalSnippet = snippet.replace('__PAGE_VERSION__', version);
let src = fs.readFileSync(htmlTs, 'utf8');
if (src.includes(MARK)) {
  console.log('reload hint: already injected');
  process.exit(0);
}
const idx = src.lastIndexOf(MARKER);
if (idx < 0) {
  console.warn('reload hint: insertion marker not found in src/worker/html.ts, skipped');
  process.exit(0);
}
src = src.slice(0, idx) + finalSnippet + src.slice(idx);
fs.writeFileSync(htmlTs, src);
console.log('reload hint: injected for v' + version);
