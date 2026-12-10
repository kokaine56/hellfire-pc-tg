function escapeWebHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${m}:${pad(rem)}`;
}

function thumbUrl(token, relPath) {
  return `/${encodeURIComponent(token)}/api/thumb?file=${encodeURIComponent(relPath)}`;
}

const SVG_CHEVRON_LEFT =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>';
const SVG_CHEVRON_RIGHT =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>';
const SVG_CHEVRON_DOWN =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
const SVG_PLAY =
  '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg>';
const SVG_PAUSE =
  '<svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
const SVG_REW10 =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none">10</text></svg>';
const SVG_FWD10 =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor" stroke="none">10</text></svg>';
const SVG_AUDIO =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
const SVG_VOL_LOW =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const SVG_VOL_MUTE =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
const SVG_NEXT =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4" fill="currentColor"/><line x1="19" y1="5" x2="19" y2="19"/></svg>';
const SVG_CHECK =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const SVG_CC =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M10 10a2 2 0 1 0 0 4"/><path d="M17 10a2 2 0 1 0 0 4"/></svg>';
const SVG_PIP =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><rect x="12" y="10" width="7" height="5" rx="1" fill="currentColor"/></svg>';
const SVG_GEAR =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const SVG_FS =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
const SVG_CLOSE =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';
const SVG_DL =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
const SVG_SPEED =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12l4-4"/><circle cx="12" cy="12" r="9"/></svg>';
const SVG_AUTONEXT =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>';
const SVG_SUN =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>';
const SVG_MOON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const SVG_BRIGHTNESS =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32l1.41-1.41"/></svg>';

function renderThumbBox(token, relPath, epLabel, extraHtml = '') {
  const label = escapeWebHtml(epLabel || 'MEDIA');
  const imgTag = relPath
    ? `<img class="thumb-img" decoding="async" data-src="${escapeWebHtml(thumbUrl(token, relPath))}" alt="">`
    : '';
  return `<div class="thumb-box${relPath ? '' : ' is-static'}">
    <div class="thumb-skel"></div>
    <div class="thumb-ph">${label}</div>
    ${imgTag}
    ${extraHtml}
  </div>`;
}

function renderHistoryCardsHtml(token, items, showAll = false) {
  const limit = showAll ? items.length : Math.min(10, items.length);
  const visible = items.slice(0, limit);
  return visible
    .map((item) => {
      const pct =
        !item.finished && item.duration > 0
          ? Math.min(100, Math.round((item.position / item.duration) * 100))
          : item.finished
            ? 100
            : 0;
      const m = String(item.displayName || item.name || '').match(/\b(S\d{1,2}E\d{1,3})\b/i);
      const epLbl = m ? m[1].toUpperCase() : '▶';
      const barHtml = pct > 0 ? `<div class="thumb-bar"><div class="thumb-fill" style="width:${pct}%"></div></div>` : '';
      const totalDur = item.duration > 0 ? fmtDur(item.duration) : fmtDur(item.position);
      const badgeHtml = item.finished
        ? `<span class="thumb-dur">✓ Watched</span>`
        : `<span class="thumb-dur">${totalDur}</span>`;
      const thumbHtml = renderThumbBox(token, item.relPath, epLbl, `${badgeHtml}${barHtml}`);
      const subText = item.finished
        ? escapeWebHtml(item.lastWatchedIst || 'Watched')
        : `Resume ${fmtDur(item.position)} · ${escapeWebHtml(item.lastWatchedIst || '')}`;
      return `<div class="cw-card" tabindex="0" role="button" data-action="play" data-h-rel="${escapeWebHtml(item.relPath)}" title="${escapeWebHtml(item.name)}">
        ${thumbHtml}
        <div class="cw-body">
          <div class="cw-top">
            <div class="cw-title">${escapeWebHtml(item.displayName || item.name)}</div>
            <button type="button" class="cw-rm" data-action="remove" data-h-rel="${escapeWebHtml(item.relPath)}" aria-label="Remove from Continue Watching">×</button>
          </div>
          <div class="cw-sub">${subText}</div>
        </div>
      </div>`;
    })
    .join('');
}

/**
 * Renders the HELLFIRE Media Server Web Page & Video Player (HTML/CSS/JS).
 */
export function renderMediaDirectoryPage({
  token,
  folderName,
  segments,
  upHref,
  folders = [],
  episodes = [],
  historyItems = [],
}) {
  const rootHref = `/${escapeWebHtml(token)}/`;
  const dirRel = segments.join('/');
  const cleanRootName = String(folderName || 'Media').replace(/[._]+/g, ' ').trim() || 'Media';
  const crumbs = [`<a href="${rootHref}">${escapeWebHtml(cleanRootName)}</a>`];
  let acc = '';
  for (const seg of segments) {
    acc += `${encodeURIComponent(seg)}/`;
    const cleanSeg = String(seg).replace(/[._]+/g, ' ').trim() || seg;
    crumbs.push(`<a href="${rootHref}${acc}">${escapeWebHtml(cleanSeg)}</a>`);
  }
  const rawTitle = segments.length > 0
    ? (String(segments[segments.length - 1]).replace(/[._]+/g, ' ').trim() || segments[segments.length - 1])
    : cleanRootName;
  const displayTitle = rawTitle;
  const showCrumbs = segments.length > 0;
  const totalEpCount = episodes.length + folders.reduce((s, f) => s + (f.itemCount || 0), 0);
  const heroCounts = [
    folders.length > 0 ? `${folders.length} folder${folders.length === 1 ? '' : 's'}` : '',
    totalEpCount > 0 ? `${totalEpCount} episode${totalEpCount === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' · ') || 'Empty folder';

  const playableEps = episodes.filter((e) => e.kind === 'video' || e.kind === 'audio');
  const unfinishedHist = historyItems.find((h) => !h.finished && h.position >= 5);
  const targetFromHist = unfinishedHist
    ? playableEps.find((e) => e.relPath === unfinishedHist.relPath)
    : null;
  const targetEp = targetFromHist || playableEps[0] || null;

  const seasons = Array.from(new Set(episodes.map((e) => e.seasonLabel).filter(Boolean)));
  const seasonChipsHtml =
    seasons.length > 1
      ? `<div id="season-chips" class="chip-row" role="tablist" aria-label="Seasons">
          <button type="button" class="chip is-active" data-action="season" data-season="">All</button>
          ${seasons.map((s) => `<button type="button" class="chip" data-action="season" data-season="${escapeWebHtml(s)}">${escapeWebHtml(s)}</button>`).join('')}
        </div>`
      : '';

  // Folders as compact rows (16:9 thumbnail left, title + "N episodes · size", chevron right)
  const folderRowsHtml =
    folders.length > 0
      ? `<section id="folders-wrap">
          <div class="sec-head"><span>Folders</span></div>
          <div class="folder-list">
            ${folders
              .map((f) => {
                const thumbHtml = renderThumbBox(token, f.firstVideoRel, '📁');
                const epText = `${f.itemCount} episode${f.itemCount === 1 ? '' : 's'}`;
                const meta = f.sizeText ? `${epText} · ${f.sizeText}` : epText;
                const cleanFolder = String(f.name || '').replace(/[._]+/g, ' ').trim() || f.name;
                return `<a class="folder-row" href="${escapeWebHtml(f.href)}">
                  ${thumbHtml}
                  <div class="folder-meta">
                    <div class="folder-name">${escapeWebHtml(cleanFolder)}</div>
                    <div class="folder-sub">${escapeWebHtml(meta)}</div>
                  </div>
                  <span class="folder-chev" aria-hidden="true">${SVG_CHEVRON_RIGHT}</span>
                </a>`;
              })
              .join('')}
          </div>
        </section>`
      : '';

  const epListHtml =
    episodes.length > 0
      ? episodes
          .map((ep) => {
            const isPlayable = ep.kind === 'video' || ep.kind === 'audio' || ep.kind === 'image';
            const thumbHtml = renderThumbBox(
              token,
              ep.kind === 'video' ? ep.relPath : '',
              ep.epLabel || (ep.kind === 'audio' ? 'AUDIO' : 'FILE')
            );
            const timePart = ep.resumePos > 0 ? `Resume ${fmtDur(ep.resumePos)}` : ep.durationText;
            const subParts = [ep.seasonLabel, ep.sizeText, timePart].filter(Boolean);
            const dataAttrs = isPlayable
              ? ` data-action="play" data-fileid="${escapeWebHtml(ep.fileId || '')}" data-rel="${escapeWebHtml(ep.relPath)}" data-kind="${ep.kind}" data-clean="${escapeWebHtml(ep.cleanTitle)}" data-orig="${escapeWebHtml(ep.origName)}" data-duration="${ep.duration}" data-season="${escapeWebHtml(ep.seasonLabel)}" data-size="${escapeWebHtml(ep.sizeText)}" data-durationtext="${escapeWebHtml(ep.durationText || '')}" data-ep="${escapeWebHtml(ep.epLabel)}" data-dl="${escapeWebHtml(ep.downloadHref)}"`
              : '';
            return `<li class="ep-card"${dataAttrs} tabindex="0">
              ${thumbHtml}
              <div class="ep-body">
                <div class="ep-title">${escapeWebHtml(ep.cleanTitle)}</div>
                <div class="ep-sub">${escapeWebHtml(subParts.join(' · '))}</div>
                <a class="ep-dl" data-action="download" href="${escapeWebHtml(ep.downloadHref)}" download aria-label="Download ${escapeWebHtml(ep.cleanTitle)}" title="Download">${SVG_DL}</a>
              </div>
            </li>`;
          })
          .join('')
      : folders.length === 0
        ? '<li class="ep-empty">This folder is empty.</li>'
        : '';

  const historyShowMoreBtn =
    historyItems.length > 10
      ? `<div class="cw-more-wrap"><button type="button" id="h-more-btn" class="chip" data-action="more">Show more (${historyItems.length - 10})</button></div>`
      : '';
  const historySection = `<section id="history-wrap" class="history-wrap" style="${historyItems.length > 0 ? '' : 'display:none'}">
    <div class="sec-head">
      <span>Continue Watching</span>
      <button type="button" class="text-btn" data-action="clear">Clear</button>
    </div>
    <div id="h-grid" class="cw-row">${renderHistoryCardsHtml(token, historyItems, false)}</div>
    ${historyShowMoreBtn}
  </section>`;

  const targetTitle = targetEp ? targetEp.cleanTitle : displayTitle;
  const targetMeta = targetEp ? [targetEp.seasonLabel, targetEp.sizeText].filter(Boolean).join(' · ') : '';
  const targetThumb = targetEp && targetEp.kind === 'video' ? thumbUrl(token, targetEp.relPath) : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta id="theme-color-meta" name="theme-color" content="#0d0f14">
<script>
(function(){
  var m='dark';
  try{
    var s=localStorage.getItem('hf_theme_mode');
    if(s==='light'||s==='dark'){m=s;}
    else{
      m=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark';
      localStorage.setItem('hf_theme_mode',m);
    }
  }catch(e){}
  document.documentElement.setAttribute('data-theme',m);
  var meta=document.getElementById('theme-color-meta');
  if(meta)meta.setAttribute('content',m==='light'?'#f4f5f8':'#0d0f14');
})();
window.__hfBootDone=false;
window.__hfBootErr='';
window.__hfShowFatal=function(msg){
  window.__hfBootErr=msg;
  var el=document.getElementById('page-err'),txt=document.getElementById('page-err-txt');
  if(el&&txt){txt.textContent=msg;el.classList.add('show');}
};
window.addEventListener('error',function(e){
  var loc=(e.filename?e.filename.split('/').pop():'app.js')+':'+(e.lineno||0);
  window.__hfShowFatal((e.message||'Script error')+' ('+loc+')');
});
window.addEventListener('unhandledrejection',function(e){
  var r=e&&e.reason;
  window.__hfShowFatal((r&&r.message)?r.message:String(r||'Unhandled error'));
});
setTimeout(function(){
  if(!window.__hfBootDone){
    window.__hfShowFatal('The player failed to start'+(window.__hfBootErr?': '+window.__hfBootErr:''));
  }
},3000);
</script>
<title>${escapeWebHtml(displayTitle)} — HELLFIRE</title>
<style>
@font-face{font-family:'Inter';src:url('/${escapeWebHtml(token)}/assets/inter-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{
  --r-card:12px;
  --r-player:16px;
  --r-pill:999px;
  --r-thumb:10px;
  --accent:#ff3b30;
  --bg:#0d0f14;
  --header-bg:rgba(13,15,20,.82);
  --surface:#161922;
  --surface2:#202533;
  --line:rgba(255,255,255,.08);
  --text:#f3f4f6;
  --muted:#9ca3af;
  --ph-bg:#1c212e;
  --skel-a:#1a1e29;
  --skel-b:#242a38;
  --chip-bg:#1c212e;
  --chip-active-bg:#f3f4f6;
  --chip-active-text:#0d0f14;
  --shadow:0 2px 10px rgba(0,0,0,.22);
}
html[data-theme="light"]{
  --bg:#f4f5f8;
  --header-bg:rgba(244,245,248,.85);
  --surface:#ffffff;
  --surface2:#e9ecf2;
  --line:rgba(15,23,42,.09);
  --text:#111827;
  --muted:#6b7280;
  --ph-bg:#e5e7eb;
  --skel-a:#eaedf2;
  --skel-b:#f5f7fa;
  --chip-bg:#e9ecf2;
  --chip-active-bg:#111827;
  --chip-active-text:#ffffff;
  --shadow:0 2px 10px rgba(15,23,42,.06);
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{
  margin:0;padding:0;background:var(--bg);color:var(--text);
  font-family:'Inter',system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
  line-height:1.4;
  transition:background-color .15s ease,color .15s ease,border-color .15s ease;
}
a{color:inherit;text-decoration:none}

/* Sticky 56px Translucent Header */
.topbar{
  position:sticky;top:0;z-index:30;
  height:calc(56px + env(safe-area-inset-top));
  padding-top:env(safe-area-inset-top);
  background:var(--header-bg);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border-bottom:1px solid var(--line);
  transition:background-color .15s ease,border-color .15s ease;
}
.topbar-in{
  max-width:1280px;margin:0 auto;height:56px;
  padding:0 max(12px,env(safe-area-inset-right)) 0 max(12px,env(safe-area-inset-left));
  display:grid;grid-template-columns:44px minmax(0,1fr) 44px;align-items:center;gap:8px;
}
.hdr-btn{
  width:44px;height:44px;border-radius:50%;flex:none;
  display:inline-flex;align-items:center;justify-content:center;
  border:none;background:transparent;color:var(--text);cursor:pointer;padding:0;
  transition:background-color .15s ease,transform .1s ease;
}
.hdr-btn:hover{background:var(--surface2)}
.hdr-btn:active{transform:scale(.94);background:var(--surface2)}
.hdr-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hdr-center{min-width:0;text-align:center;display:flex;flex-direction:column;align-items:center;justify-content:center}
.hdr-title{font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.crumbs{
  font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;
  display:flex;align-items:center;gap:4px;
}
.crumbs a{color:var(--muted)}
.crumbs a:hover{color:var(--text);text-decoration:underline}

.hero-bar{
  display:flex;flex-direction:column;gap:4px;padding:4px 0 8px;
}
.hero-title{margin:0;font-size:22px;font-weight:750;letter-spacing:-0.01em}
.hero-sub{font-size:13px;color:var(--muted)}

#page-err{
  display:none;max-width:1100px;margin:8px auto 0;padding:10px 14px;
  border-radius:var(--r-card);background:rgba(255,59,48,.14);border:1px solid rgba(255,59,48,.35);
  color:var(--text);font-size:13px;align-items:center;justify-content:space-between;gap:10px;
}
#page-err.show{display:flex}
#page-err button{background:none;border:none;color:var(--text);font-size:18px;cursor:pointer;padding:2px 6px}

.watch-shell{
  max-width:1100px;margin:0 auto;
  padding:12px max(12px,env(safe-area-inset-right)) max(28px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));
  display:flex;flex-direction:column;gap:16px;
}
.primary-col,.sidebar-col{min-width:0;display:flex;flex-direction:column;gap:14px}

/* Rounded 16:9 Player Box (always dark inside) */
#player-box{
  position:relative;width:100%;background:#000;border-radius:var(--r-player);overflow:hidden;
  box-shadow:var(--shadow);flex:none;
}
#player-box:fullscreen,#player-box:-webkit-full-screen{
  border-radius:0;margin:0;width:100vw;height:100vh;
}
.stage{position:relative;width:100%;aspect-ratio:16/9;background:#000;overflow:hidden;user-select:none}
#player-box:fullscreen .stage,#player-box:-webkit-full-screen .stage{aspect-ratio:auto;height:100%}
#media-host{position:absolute;inset:0;z-index:1;display:flex;align-items:center;justify-content:center;background:#000}
#media-host video,#media-host img{width:100%;height:100%;object-fit:contain;display:block;pointer-events:none}
#brightness-dim{position:absolute;inset:0;z-index:1;background:#000;opacity:0;pointer-events:none}

/* Dedicated Gesture Layer (touch-action: none ONLY here) */
.gesture-layer{position:absolute;inset:0;z-index:2;touch-action:none}

/* Poster Layer: grid place-items center so play button never shifts to edge */
.poster-stage{
  position:absolute;inset:0;z-index:5;background:#0b0d12;overflow:hidden;width:100%;
  display:grid;place-items:center;cursor:pointer;
}
.poster-stage.is-hidden{display:none}
.poster-stage .thumb-ph{position:absolute;inset:0;z-index:1}
.poster-img{
  position:absolute;inset:0;z-index:1;width:100%;height:100%;object-fit:cover;display:block;
  opacity:0;transition:opacity .25s ease;pointer-events:none;
}
.poster-img.is-loaded{opacity:1}
.poster-play{
  position:relative;z-index:2;width:64px;height:64px;aspect-ratio:1;border-radius:50%;flex:none;
  border:none;background:rgba(0,0,0,.64);color:#fff;
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
  backdrop-filter:blur(8px);touch-action:manipulation;
}

/* Controls Layer: containers NEVER capture taps, only buttons/scrubber do */
.ov-top{
  position:absolute;left:0;right:0;top:0;z-index:4;pointer-events:none;
  display:flex;align-items:center;gap:10px;padding:10px 12px 24px;
  background:linear-gradient(to bottom,rgba(0,0,0,.75),transparent);
  color:#fff;transition:opacity .2s ease;
}
.ov-title{flex:1;min-width:0;font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

.ov-center{
  position:absolute;inset:0;z-index:4;pointer-events:none;
  display:flex;align-items:center;justify-content:center;gap:28px;
  transition:opacity .2s ease;
}
.ov-bottom{
  position:absolute;left:0;right:0;bottom:0;z-index:4;pointer-events:none;
  display:flex;flex-direction:column;gap:4px;
  padding:26px 12px 10px;
  background:linear-gradient(to top,rgba(0,0,0,.84),transparent);
  color:#fff;transition:opacity .2s ease;
}
.stage.is-hidden .ov-top,
.stage.is-hidden .ov-center,
.stage.is-hidden .ov-bottom{opacity:0}
.stage.is-hidden .ov-top *,
.stage.is-hidden .ov-center *,
.stage.is-hidden .ov-bottom *{pointer-events:none !important}
/* Keep center spinner visible while buffering even when controls hide */
.stage.is-buffering .ov-center{opacity:1 !important}
.stage.is-buffering #centerplay .play-ico{display:none}
.stage.is-buffering #centerplay .btn-spin{display:block}
.btn-spin{display:none;width:28px;height:28px;border-radius:50%;border:3px solid rgba(255,255,255,.28);border-top-color:#fff;animation:spin .8s linear infinite}

/* True Circle Player Buttons (48px min touch target, 64px play) */
.cbtn{
  width:48px;height:48px;min-width:48px;min-height:48px;aspect-ratio:1;flex:none;padding:0;
  border-radius:50%;border:none;background:rgba(0,0,0,.42);color:#fff;
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
  pointer-events:auto;touch-action:manipulation;
  transition:transform .1s ease,background-color .15s ease;
}
.cbtn:active{transform:scale(.92);background:rgba(255,255,255,.22)}
.cbtn-play{width:64px;height:64px;min-width:64px;min-height:64px;background:rgba(0,0,0,.62)}
.cbtn-sm{width:38px;height:38px;min-width:38px;min-height:38px;background:transparent}
.cbtn.is-active{color:var(--accent)}

/* Seek bar strictly inside ov-bottom */
.scrubber{
  position:relative;height:36px;display:flex;align-items:center;cursor:pointer;
  pointer-events:auto;touch-action:none;margin-bottom:-4px;
}
.scrub-track{position:relative;width:100%;height:4px;border-radius:999px;background:rgba(255,255,255,.28);overflow:hidden;transition:height .12s ease}
.scrubber.scrubbing .scrub-track{height:8px}
.scrub-buf{position:absolute;inset:0;background:rgba(255,255,255,.45);transform-origin:left center;transform:scaleX(0)}
.scrub-fill{position:absolute;inset:0;background:var(--accent);transform-origin:left center;transform:scaleX(0)}
.scrub-thumb{
  position:absolute;top:50%;left:0;width:12px;height:12px;border-radius:50%;
  background:var(--accent);transform:translate3d(-6px,-50%,0);
  transition:width .12s ease,height .12s ease;pointer-events:none;
}
.scrubber.scrubbing .scrub-thumb{width:18px;height:18px}
.scrub-tip{
  display:none;position:absolute;bottom:38px;transform:translateX(-50%);
  padding:4px 9px;border-radius:8px;background:rgba(0,0,0,.65);color:#fff;
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  font-size:11.5px;font-weight:600;font-variant-numeric:tabular-nums;pointer-events:none;
}
.scrubber.scrubbing .scrub-tip,.scrubber.hovering .scrub-tip{display:block}

.bottom-row{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:4px;pointer-events:none;min-width:0}
.time-lbl{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:#f3f4f6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bottom-actions{display:flex;align-items:center;gap:2px;flex:none;pointer-events:none}
.vol-wrap{position:relative;display:inline-flex;align-items:center;pointer-events:auto}
.vol-pop{
  display:none;position:absolute;bottom:100%;left:50%;transform:translateX(-50%);
  padding:10px 8px;border-radius:14px;background:rgba(18,20,26,.88);
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
  border:1px solid rgba(255,255,255,.12);margin-bottom:4px;
}
@media (hover:hover) and (pointer:fine){
  .vol-wrap:hover .vol-pop,.vol-wrap:focus-within .vol-pop{display:flex}
}
#vol-slider{writing-mode:vertical-lr;direction:rtl;width:22px;height:84px;accent-color:var(--accent);cursor:pointer;margin:0}
@media (max-width:380px){
  .cbtn-sm{width:34px;height:34px;min-width:34px;min-height:34px}
  .time-lbl{font-size:11px}
}

@keyframes spin{to{transform:rotate(360deg)}}

/* Edge Ripple on outer 20% only (never covers center buttons) */
.seek-ripple{
  position:absolute;top:8%;bottom:8%;width:22%;z-index:3;pointer-events:none;
  background:rgba(255,255,255,.16);color:#fff;backdrop-filter:blur(4px);
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;
  font-size:11.5px;font-weight:700;text-align:center;
  opacity:0;transition:opacity .2s ease;
}
.seek-ripple.left{left:0;border-radius:0 50% 50% 0}
.seek-ripple.right{right:0;border-radius:50% 0 0 50%}
.seek-ripple.show{opacity:1}

.gesture-pill{
  position:absolute;top:50%;left:14px;transform:translateY(-50%);z-index:6;pointer-events:none;
  width:44px;height:150px;padding:12px 0;border-radius:22px;
  display:flex;flex-direction:column;align-items:center;justify-content:space-between;
  background:rgba(0,0,0,.35);color:#fff;
  backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
  opacity:0;transition:opacity .14s ease;
}
.gesture-pill.is-right{left:auto;right:14px}
.gesture-pill.show{opacity:1}
.gp-bar{width:4px;height:78px;border-radius:999px;background:rgba(255,255,255,.25);overflow:hidden;display:flex;align-items:flex-end}
.gp-fill{width:100%;height:50%;background:#fff;border-radius:999px}
.gp-pct{font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}

.resume-toast{
  display:none;position:absolute;left:12px;bottom:58px;z-index:5;pointer-events:none;
  align-items:center;gap:8px;padding:7px 12px;border-radius:var(--r-pill);
  background:rgba(0,0,0,.8);color:#fff;font-size:12px;
}
.resume-toast button{
  pointer-events:auto;touch-action:manipulation;border:none;border-radius:var(--r-pill);
  background:var(--accent);color:#fff;font-size:11.5px;font-weight:600;padding:4px 10px;cursor:pointer;
}
.upnext-card{
  display:none;position:absolute;right:12px;bottom:58px;z-index:5;pointer-events:none;
  flex-direction:column;gap:8px;padding:12px;border-radius:var(--r-card);
  background:rgba(15,18,26,.92);color:#fff;max-width:240px;border:1px solid rgba(255,255,255,.14);
}
.upnext-title{font-size:13px;font-weight:600}
.upnext-btns{display:flex;gap:8px}
.upnext-btns button{pointer-events:auto;touch-action:manipulation;flex:1;padding:6px 10px;border-radius:var(--r-pill);border:none;background:rgba(255,255,255,.16);color:#fff;font-size:12px;font-weight:600;cursor:pointer}
.upnext-btns button.primary{background:var(--accent)}

#p-err{display:none;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:rgba(255,59,48,.16);color:#fff;font-size:13px}
#p-err button{background:none;border:none;color:#fff;cursor:pointer;padding:4px}

/* Watch info & scrollable pills (hidden until a video opens) */
.watch-info{display:flex;flex-direction:column;gap:8px}
.watch-title{margin:0;font-size:18px;font-weight:700;line-height:1.3}
.watch-meta{font-size:13px;color:var(--muted)}
.watch-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%}
.watch-actions.is-single{grid-template-columns:1fr}
.wact-btn{
  height:40px;padding:0 14px;border-radius:12px;border:none;
  background:var(--chip-bg);color:var(--text);font-size:13px;font-weight:600;
  display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;
  touch-action:manipulation;transition:background-color .15s ease;
}
.wact-btn:hover{background:var(--surface2)}
.wact-btn.primary{background:var(--chip-active-bg);color:var(--chip-active-text)}

.sec-head{display:flex;align-items:center;justify-content:space-between;font-size:14px;font-weight:700;margin-bottom:8px}
.text-btn{background:none;border:none;color:var(--accent);font-size:12.5px;font-weight:600;cursor:pointer;padding:4px 8px}

/* Thumbnails with shimmer + fade-in */
.thumb-box{
  position:relative;width:100%;aspect-ratio:16/9;border-radius:var(--r-thumb);
  overflow:hidden;background:var(--ph-bg);flex:none;
}
.thumb-skel{
  position:absolute;inset:0;z-index:1;
  background:linear-gradient(90deg,var(--skel-a) 25%,var(--skel-b) 50%,var(--skel-a) 75%);
  background-size:200% 100%;animation:shimmer 1.3s infinite linear;
}
@keyframes shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
.thumb-box.is-static .thumb-skel,.thumb-box.is-loaded .thumb-skel,.thumb-box.is-error .thumb-skel{display:none}
.thumb-ph{
  position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;
  font-size:16px;font-weight:800;letter-spacing:.02em;color:var(--muted);background:transparent;
  pointer-events:none;
}
.thumb-box.is-loaded .thumb-ph{opacity:0}
.thumb-img{
  position:relative;z-index:3;width:100%;height:100%;object-fit:cover;display:block;
  opacity:0;transition:opacity .25s ease;
}
.thumb-box.is-loaded .thumb-img{opacity:1}
.thumb-dur{
  position:absolute;right:6px;bottom:6px;z-index:4;padding:2px 6px;border-radius:6px;
  background:rgba(0,0,0,.78);color:#fff;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;
}
.thumb-check{
  position:absolute;left:6px;top:6px;z-index:4;width:22px;height:22px;border-radius:50%;
  background:rgba(22,163,74,.92);color:#fff;font-size:12px;font-weight:700;
  display:flex;align-items:center;justify-content:center;
}
.thumb-bar{position:absolute;left:0;right:0;bottom:0;z-index:4;height:3px;background:rgba(255,255,255,.25)}
.thumb-fill{height:100%;background:var(--accent)}

/* Continue Watching horizontal 240px cards */
.cw-row{display:flex;gap:12px;overflow-x:auto;scrollbar-width:none;padding-bottom:4px}
.cw-row::-webkit-scrollbar{display:none}
.cw-card{
  flex:0 0 240px;width:240px;background:var(--surface);border:1px solid var(--line);
  border-radius:var(--r-card);overflow:hidden;cursor:pointer;box-shadow:var(--shadow);
  transition:background-color .15s ease,border-color .15s ease;
}
.cw-card .thumb-box{border-radius:var(--r-thumb) var(--r-thumb) 0 0}
.cw-body{padding:8px 10px 10px}
.cw-top{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.cw-title{font-size:13px;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.cw-rm{background:none;border:none;color:var(--muted);font-size:17px;line-height:1;cursor:pointer;padding:0 2px}
.cw-sub{font-size:11.5px;color:var(--muted);margin-top:3px}
.cw-more-wrap{margin-top:8px}

/* Compact Folder Rows */
.folder-list{display:flex;flex-direction:column;gap:8px}
.folder-row{
  display:flex;align-items:center;gap:12px;padding:8px;
  background:var(--surface);border:1px solid var(--line);border-radius:var(--r-card);
  box-shadow:var(--shadow);transition:background-color .15s ease;
}
.folder-row:hover{background:var(--surface2)}
.folder-row .thumb-box{width:96px;border-radius:var(--r-thumb)}
.folder-meta{flex:1;min-width:0}
.folder-name{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.folder-sub{font-size:12px;color:var(--muted);margin-top:2px}
.folder-chev{color:var(--muted);flex:none;display:inline-flex}

/* Episode List */
#media-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.ep-card{
  display:flex;align-items:center;gap:8px;padding:8px;border-radius:var(--r-card);
  background:var(--surface);border:1px solid var(--line);cursor:pointer;box-shadow:var(--shadow);
  transition:background-color .15s ease;
}
body.is-watching #history-wrap,
body.is-watching .chips-row,
body.is-watching #hero-bar{display:none !important}
.ep-card:hover{background:var(--surface2)}
.ep-card.is-playing{border-color:var(--accent)}
.ep-card.is-filtered-out,.ep-card.is-hidden-lazy{display:none}
.ep-card .thumb-box{width:128px;border-radius:var(--r-thumb)}
.ep-body{flex:1;min-width:0;position:relative;padding-right:38px}
.ep-title{font-size:13.5px;font-weight:600;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ep-sub{font-size:12px;color:var(--muted);margin-top:3px}
.ep-dl{
  position:absolute;right:0;top:50%;transform:translateY(-50%);
  width:36px;height:36px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  color:var(--muted);background:var(--surface2);
}
.ep-empty{color:var(--muted);padding:16px 0;font-size:14px}

/* iOS-style Playback Settings Sheet (inside #player-box for fullscreen support) */
body.sheet-open .topbar,
body.sheet-open .watch-scroll-area{pointer-events:none !important}
.sheet-backdrop{display:none;pointer-events:none;position:fixed;inset:0;background:rgba(0,0,0,.52);z-index:60;touch-action:none}
.sheet-backdrop.open{display:block;pointer-events:auto}
.sheet{
  pointer-events:none;visibility:hidden;position:fixed;left:0;right:0;bottom:0;max-width:560px;margin-inline:auto;
  max-height:75dvh;display:flex;flex-direction:column;
  background:rgba(28,31,42,.88);color:var(--text);
  backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);
  border-top:1px solid rgba(255,255,255,.12);
  border-radius:20px 20px 0 0;padding:8px 16px max(20px,env(safe-area-inset-bottom));
  z-index:61;transform:translateY(100%);transition:transform .24s cubic-bezier(.32,.72,0,1),visibility 0s linear .24s;
  box-shadow:0 -12px 40px rgba(0,0,0,.45);
}
html[data-theme="light"] .sheet{background:rgba(244,245,249,.9);border-top-color:rgba(15,23,42,.1)}
.sheet.open{pointer-events:auto;visibility:visible;transform:translateY(0);transition:transform .24s cubic-bezier(.32,.72,0,1),visibility 0s}
@media (min-width:768px),(orientation:landscape) and (max-height:560px){
  .sheet{
    top:0;bottom:0;right:0;left:auto;margin:0;width:360px;max-width:92vw;max-height:none;
    border-radius:20px 0 0 20px;border-top:none;border-left:1px solid var(--line);
    transform:translateX(100%);
  }
  .sheet.open{transform:translateX(0)}
  .sheet-grab{display:none}
}
.sheet-grab{width:36px;height:4px;border-radius:999px;background:rgba(150,155,168,.45);margin:2px auto 8px;flex:none;touch-action:none}
.sheet-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;font-weight:700;font-size:16px;flex:none}
.sheet-head-left{display:flex;align-items:center;gap:4px;min-width:0}
.sheet-head .cbtn{color:var(--text);background:var(--surface2)}
.sheet-back{display:none;align-items:center;gap:2px;border:none;background:transparent;color:var(--accent);font-size:14px;font-weight:600;cursor:pointer;padding:6px 6px 6px 0;touch-action:manipulation}
.sheet-back.show{display:inline-flex}
.sheet-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:14px;padding-bottom:4px}
.ios-group{background:var(--surface2);border-radius:14px;overflow:hidden}
.ios-row{
  width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:12px 14px;min-height:48px;border:none;background:transparent;color:var(--text);
  font-size:14px;text-align:left;cursor:pointer;touch-action:manipulation;
}
.ios-row+.ios-row{border-top:1px solid var(--line)}
.ios-row.is-disabled{opacity:.6;cursor:default}
.ios-row-col{flex-direction:column;align-items:stretch;gap:8px;cursor:default}
.ios-row-val{display:inline-flex;align-items:center;gap:4px;color:var(--muted);font-size:13.5px;max-width:60%;min-width:0}
.ios-row-val span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.audio-mini-spin{display:inline-block;width:12px;height:12px;border-radius:50%;border:2px solid rgba(150,155,168,.35);border-top-color:var(--accent);animation:spin .75s linear infinite;flex:none}
.ios-seg{display:flex;padding:3px;border-radius:10px;background:rgba(120,128,145,.18);gap:2px;width:100%}
.ios-seg button{
  flex:1;height:32px;border:none;border-radius:8px;background:transparent;color:var(--text);
  font-size:12.5px;font-weight:600;cursor:pointer;touch-action:manipulation;
  transition:background-color .15s ease,color .15s ease;
}
.ios-seg button.is-active{background:var(--chip-active-bg);color:var(--chip-active-text);box-shadow:0 1px 4px rgba(0,0,0,.18)}
.ios-switch{
  position:relative;width:50px;height:30px;border-radius:999px;border:none;padding:0;
  background:rgba(120,128,145,.36);cursor:pointer;touch-action:manipulation;flex:none;
  transition:background-color .2s ease;
}
.ios-switch::after{
  content:'';position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;
  background:#fff;box-shadow:0 2px 5px rgba(0,0,0,.28);transition:transform .2s ease;
}
.ios-switch.is-on{background:#34c759}
.ios-switch.is-on::after{transform:translateX(20px)}
.track-item{
  width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:11px 14px;min-height:48px;border:none;background:transparent;color:var(--text);
  text-align:left;cursor:pointer;touch-action:manipulation;
}
.track-item+.track-item{border-top:1px solid var(--line)}
.track-item.is-disabled{opacity:.6;cursor:default}
.track-main{min-width:0;flex:1}
.track-lang{font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.track-sub{font-size:12px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.track-badge{font-size:10.5px;font-weight:700;padding:2px 6px;border-radius:999px;background:rgba(120,128,145,.22);color:var(--muted)}
.track-check{color:var(--accent);flex:none;display:inline-flex;opacity:0}
.track-item.is-selected .track-check{opacity:1}
.probe-note{display:none;padding:10px 12px;border-radius:12px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.35);font-size:12px}
.pb-info summary{list-style:none;display:flex;align-items:center;justify-content:space-between;padding:12px 14px;font-size:14px;cursor:pointer;touch-action:manipulation}
.pb-info summary::-webkit-details-marker{display:none}
.pb-info-body{padding:0 14px 12px;border-top:1px solid var(--line);font-size:12px;color:var(--muted);display:flex;flex-direction:column;gap:4px}
.pb-info-row{display:flex;justify-content:space-between;gap:8px;padding-top:6px}
.pb-info-val{color:var(--text);text-align:right;word-break:break-word;max-width:65%}
.pb-copy-btn{margin-top:8px;align-self:flex-end;height:30px;padding:0 12px;border-radius:8px;border:none;background:rgba(120,128,145,.22);color:var(--text);font-size:12px;font-weight:600;cursor:pointer;touch-action:manipulation}
#lazy-sentinel{height:24px}

@media (max-width:1023px){
  body.is-watching{height:100dvh;overflow:hidden;display:flex;flex-direction:column;padding-top:env(safe-area-inset-top)}
  body.is-watching .topbar{display:none}
  body.is-watching .watch-shell{
    flex:1;min-height:0;width:100%;max-width:none;padding:0;gap:0;
    display:flex;flex-direction:column;overflow:hidden;
  }
  body.is-watching .primary-col{flex:none;gap:0}
  body.is-watching #player-box{border-radius:0;margin:0}
  body.is-watching .watch-scroll-area{
    flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;
    padding:12px max(12px,env(safe-area-inset-right)) max(28px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));
    display:flex;flex-direction:column;gap:14px;
  }
}
@media (max-width:1023px) and (orientation:landscape){
  body.is-watching .watch-shell{flex-direction:row}
  body.is-watching .primary-col{flex:1;min-width:0;height:100%;justify-content:center;background:#000}
  body.is-watching #player-box{height:100%}
  body.is-watching .stage{height:100%;aspect-ratio:auto}
  body.is-watching .watch-scroll-area{width:340px;flex:none;height:100%}
}

@media (min-width:1024px){
  .watch-shell{max-width:1100px;padding:18px 24px 36px;display:flex;flex-direction:column;gap:18px}
  body:not(.is-watching) .folder-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
  body:not(.is-watching) #media-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
  body:not(.is-watching) .ep-card{flex-direction:column;align-items:stretch;padding:10px}
  body:not(.is-watching) .ep-card .thumb-box{width:100%}
  body:not(.is-watching) .ep-body{padding-right:40px}

  body.is-watching .watch-shell{
    max-width:1520px;display:grid;grid-template-columns:minmax(0,1100px) 380px;
    gap:24px;align-items:start;justify-content:center;
  }
  body.is-watching .watch-scroll-area{display:contents}
  body.is-watching .primary-col{grid-column:1;grid-row:1}
  body.is-watching .watch-info{grid-column:1;grid-row:2}
  body.is-watching #history-wrap{grid-column:1;grid-row:3}
  body.is-watching .sidebar-col{grid-column:2;grid-row:1 / span 3;position:sticky;top:74px;max-height:calc(100dvh - 90px);overflow-y:auto;overscroll-behavior:contain;padding-right:4px}
  .cbtn{width:42px;height:42px;min-width:42px;min-height:42px}
  .cbtn-play{width:54px;height:54px;min-width:54px;min-height:54px}
  .cbtn-sm{width:36px;height:36px;min-width:36px;min-height:36px}
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-in">
    <div>${upHref ? `<a class="hdr-btn" href="${escapeWebHtml(upHref)}" title="Back" aria-label="Back to parent folder">${SVG_CHEVRON_LEFT}</a>` : ''}</div>
    <div class="hdr-center">
      <div class="hdr-title">${escapeWebHtml(displayTitle)}</div>
      ${showCrumbs ? `<div class="crumbs">${crumbs.join(' › ')}</div>` : ''}
    </div>
    <div><button type="button" id="theme-btn" class="hdr-btn" aria-label="Toggle Light and Dark theme">${SVG_MOON}</button></div>
  </div>
</header>
<div id="page-err" role="alert">
  <span id="page-err-txt"></span>
  <div style="display:flex;align-items:center;gap:6px;flex:none">
    <button type="button" id="page-err-copy" style="font-size:12px;font-weight:600;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,.15)">Copy</button>
    <button type="button" id="page-err-reload" style="font-size:12px;font-weight:600;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,.15)">Reload</button>
    <button type="button" id="page-err-close" aria-label="Dismiss error">×</button>
  </div>
</div>

<main class="watch-shell">
  <div class="primary-col">
    <div id="player-box" style="${targetEp ? '' : 'display:none'}">
      <div id="stage" class="stage">
        <div id="media-host"></div>
        <div id="brightness-dim"></div>
        <div id="gesture-layer" class="gesture-layer"></div>
        <div id="poster-stage" class="poster-stage${targetEp ? '' : ' is-hidden'}" data-action="play-target">
          <div class="thumb-ph">${escapeWebHtml(targetEp?.epLabel || '▶')}</div>
          ${targetThumb ? `<img id="poster-img" class="poster-img" data-src="${escapeWebHtml(targetThumb)}" alt="">` : ''}
          <button type="button" class="poster-play" aria-label="Play video">${SVG_PLAY}</button>
        </div>
        <div class="ov-top">
          <button type="button" id="close-btn" class="cbtn cbtn-sm" aria-label="Close player">${SVG_CHEVRON_DOWN}</button>
          <div id="ptitle" class="ov-title">${escapeWebHtml(targetTitle)}</div>
        </div>
        <div id="ov-center" class="ov-center" style="display:none">
          <button type="button" id="rew10-btn" class="cbtn" aria-label="Back 10 seconds">${SVG_REW10}</button>
          <button type="button" id="centerplay" class="cbtn cbtn-play" aria-label="Play or Pause"><span class="play-ico">${SVG_PLAY}</span><span class="btn-spin" aria-hidden="true"></span></button>
          <button type="button" id="fwd10-btn" class="cbtn" aria-label="Forward 10 seconds">${SVG_FWD10}</button>
        </div>
        <div id="ripple-left" class="seek-ripple left">${SVG_REW10}<span>10 seconds</span></div>
        <div id="ripple-right" class="seek-ripple right">${SVG_FWD10}<span>10 seconds</span></div>
        <div id="gesture-pill" class="gesture-pill">
          <div id="gp-icon">${SVG_BRIGHTNESS}</div>
          <div class="gp-bar"><div id="gp-fill" class="gp-fill"></div></div>
          <div id="gp-pct" class="gp-pct">100%</div>
        </div>
        <div id="resume-toast" class="resume-toast">
          <span id="resume-text"></span>
          <button type="button" id="startover-btn">Start over</button>
        </div>
        <div id="upnext-card" class="upnext-card">
          <div id="upnext-label">Up Next</div>
          <div id="upnext-title" class="upnext-title"></div>
          <div class="upnext-btns">
            <button type="button" id="upnext-play-btn" class="primary">Play Now</button>
            <button type="button" id="upnext-cancel-btn">Cancel</button>
          </div>
        </div>
        <div id="controls" class="ov-bottom" style="display:none">
          <div id="scrubber" class="scrubber">
            <div class="scrub-track">
              <div id="scrub-buf" class="scrub-buf"></div>
              <div id="scrub-fill" class="scrub-fill"></div>
            </div>
            <div id="scrub-thumb" class="scrub-thumb"></div>
            <div id="scrub-tip" class="scrub-tip">0:00</div>
          </div>
          <div class="bottom-row">
            <span id="timelbl" class="time-lbl">0:00 / 0:00</span>
            <div class="bottom-actions">
              <div class="vol-wrap">
                <div class="vol-pop"><input id="vol-slider" type="range" min="0" max="100" value="100" aria-label="Volume"></div>
                <button type="button" id="volbtn" class="cbtn cbtn-sm" aria-label="Volume">${SVG_AUDIO}</button>
              </div>
              <button type="button" id="ccbtn" class="cbtn cbtn-sm" aria-label="Subtitles">${SVG_CC}</button>
              <button type="button" id="pipbtn" class="cbtn cbtn-sm" aria-label="Picture in Picture" style="display:none">${SVG_PIP}</button>
              <button type="button" id="settingsbtn" class="cbtn cbtn-sm" aria-label="Playback Settings">${SVG_GEAR}</button>
              <button type="button" id="fsbtn" class="cbtn cbtn-sm" aria-label="Fullscreen">${SVG_FS}</button>
            </div>
          </div>
        </div>
      </div>
      <div id="p-err"><span id="p-err-txt"></span><button type="button" id="p-err-close" aria-label="Dismiss error">${SVG_CLOSE}</button></div>
      <div id="sheet-backdrop" class="sheet-backdrop"></div>
      <div id="settings-sheet" class="sheet" role="dialog" aria-label="Playback Settings">
        <div id="sheet-grab" class="sheet-grab" aria-hidden="true"></div>
        <div id="sheet-head" class="sheet-head">
          <div class="sheet-head-left">
            <button type="button" id="sheet-back" class="sheet-back" aria-label="Back">${SVG_CHEVRON_LEFT}<span>Back</span></button>
            <span id="sheet-title">Playback Settings</span>
          </div>
          <button type="button" id="sheet-close" class="cbtn cbtn-sm" aria-label="Close Settings">${SVG_CLOSE}</button>
        </div>
        <div class="sheet-body">
          <div id="sheet-main">
            <div class="ios-group">
              <button type="button" class="ios-row" id="audio-row">
                <span>Audio</span>
                <span class="ios-row-val"><span id="audio-val">Loading…</span>${SVG_CHEVRON_RIGHT}</span>
              </button>
              <button type="button" class="ios-row" id="sub-row">
                <span>Subtitles</span>
                <span class="ios-row-val"><span id="sub-val">Off</span>${SVG_CHEVRON_RIGHT}</span>
              </button>
            </div>
            <div class="ios-group" style="margin-top:12px">
              <div class="ios-row ios-row-col">
                <span>Playback Speed</span>
                <div id="speed-pills" class="ios-seg">
                  <button type="button" data-speed="0.75">0.75×</button>
                  <button type="button" data-speed="1">1×</button>
                  <button type="button" data-speed="1.25">1.25×</button>
                  <button type="button" data-speed="1.5">1.5×</button>
                  <button type="button" data-speed="2">2×</button>
                </div>
              </div>
              <div class="ios-row">
                <span>Auto-Next</span>
                <button type="button" id="autonextbtn" class="ios-switch" role="switch" aria-checked="true" aria-label="Auto-Next"></button>
              </div>
            </div>
            <div class="ios-group" style="margin-top:12px">
              <div class="ios-row ios-row-col">
                <span>Appearance</span>
                <div id="theme-seg" class="ios-seg">
                  <button type="button" data-theme-val="light">Light</button>
                  <button type="button" data-theme-val="dark">Dark</button>
                </div>
              </div>
            </div>
            <div id="probe-note" class="probe-note" style="margin-top:12px"></div>
            <details id="playback-info-details" class="ios-group pb-info" style="margin-top:12px">
              <summary><span>Playback info</span><span class="ios-row-val">${SVG_CHEVRON_DOWN}</span></summary>
              <div class="pb-info-body">
                <div class="pb-info-row"><span>Mode</span><span id="pbi-mode" class="pb-info-val">—</span></div>
                <div class="pb-info-row"><span>Selected audio</span><span id="pbi-sel-audio" class="pb-info-val">—</span></div>
                <div class="pb-info-row"><span>Server audio</span><span id="pbi-srv-audio" class="pb-info-val">—</span></div>
                <div class="pb-info-row"><span>Stream state</span><span id="pbi-state" class="pb-info-val">idle</span></div>
                <div class="pb-info-row"><span>Last error</span><span id="pbi-err" class="pb-info-val">None</span></div>
                <button type="button" id="copy-playback-info" class="pb-copy-btn">Copy</button>
              </div>
            </details>
          </div>
          <div id="sheet-sublist" style="display:none">
            <div id="sublist-group" class="ios-group"></div>
          </div>
        </div>
      </div>
    </div>

  </div>

  <div class="watch-scroll-area">
    <div id="hero-bar" class="hero-bar">
      <h1 class="hero-title">${escapeWebHtml(displayTitle)}</h1>
      <div class="hero-sub">${escapeWebHtml(heroCounts)}</div>
    </div>

    <div id="watch-info" class="watch-info" style="${targetEp ? '' : 'display:none'}">
      <h1 id="watch-title" class="watch-title">${escapeWebHtml(targetTitle)}</h1>
      <div id="watch-meta" class="watch-meta">${escapeWebHtml(targetMeta)}</div>
      <div id="watch-actions" class="watch-actions" style="display:none">
        <a id="action-download" class="wact-btn" href="${targetEp ? escapeWebHtml(targetEp.downloadHref) : '#'}" download>${SVG_DL}<span>Download</span></a>
        <button type="button" id="action-next" class="wact-btn primary" style="display:none">${SVG_NEXT}<span>Next episode</span></button>
      </div>
    </div>

    ${historySection}

    <aside class="sidebar-col">
      ${seasonChipsHtml}
      ${folderRowsHtml}
      <ul id="media-list">${epListHtml}</ul>
      <div id="lazy-sentinel"></div>
    </aside>
  </div>
</main>

<script src="/${escapeWebHtml(token)}/assets/hls.min.js"></script>
<script>window.__HF_BOOT__=${JSON.stringify({
    token,
    folderName: cleanRootName,
    dirRel,
    initialHistory: historyItems,
    targetEp,
    icons: {
      play: SVG_PLAY,
      pause: SVG_PAUSE,
      sun: SVG_SUN,
      moon: SVG_MOON,
      bright: SVG_BRIGHTNESS,
      vol: SVG_AUDIO,
      volLow: SVG_VOL_LOW,
      volMute: SVG_VOL_MUTE,
      check: SVG_CHECK,
    },
  })};</script>
<script src="/${escapeWebHtml(token)}/app.js?v=${MEDIA_PLAYER_APP_VERSION}" defer></script>
</body>
</html>`;
}

function mediaPlayerClientMain(CFG) {
const TOKEN = CFG.token || '';
const FOLDER_NAME = CFG.folderName || 'Media';
const DIR_REL = CFG.dirRel || '';
const INITIAL_HISTORY = Array.isArray(CFG.initialHistory) ? CFG.initialHistory : [];
const TARGET_EP = CFG.targetEp || null;
const ICONS = CFG.icons || {};
const ICON_PLAY = ICONS.play || '';
const ICON_PAUSE = ICONS.pause || '';
const ICON_SUN = ICONS.sun || '';
const ICON_MOON = ICONS.moon || '';
const ICON_BRIGHT = ICONS.bright || '';
const ICON_VOL = ICONS.vol || '';
const ICON_VOL_LOW = ICONS.volLow || '';
const ICON_VOL_MUTE = ICONS.volMute || '';
const ICON_CHECK = ICONS.check || '';

function copyTextSafe(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
  }
  return Promise.resolve(fallbackCopy(text));
}
function fallbackCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch {}
}

let themeMode = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';

function applyTheme() {
  document.documentElement.setAttribute('data-theme', themeMode);
  const meta = document.getElementById('theme-color-meta');
  if (meta) meta.setAttribute('content', themeMode === 'light' ? '#f4f5f8' : '#0d0f14');
  const btn = document.getElementById('theme-btn');
  if (btn) btn.innerHTML = themeMode === 'light' ? ICON_SUN : ICON_MOON;
  for (const b of document.querySelectorAll('#theme-seg button[data-theme-val]')) {
    b.classList.toggle('is-active', b.getAttribute('data-theme-val') === themeMode);
  }
}
function setThemeMode(mode) {
  themeMode = mode === 'light' ? 'light' : 'dark';
  try { localStorage.setItem('hf_theme_mode', themeMode); } catch {}
  applyTheme();
}
function cycleTheme() {
  setThemeMode(themeMode === 'light' ? 'dark' : 'light');
}
applyTheme();

let autoNext = true;
try { autoNext = localStorage.getItem('hf_autonext') !== '0'; } catch {}
let savedSpeed = 1;
try { savedSpeed = Number(localStorage.getItem('hf_speed')) || 1; } catch {}
let savedVolume = 1;
try {
  const v = localStorage.getItem('hf_volume');
  if (v !== null && Number.isFinite(Number(v))) savedVolume = Math.max(0, Math.min(1, Number(v)));
} catch {}
let brightnessPct = 100;
let volumeEditable = !/iPad|iPhone|iPod/.test(navigator.userAgent);

const state = {
  fileId: '', relPath: '', name: '', origName: '', kind: 'video',
  direct: true, seekOffset: 0, seekingHold: false,
  probedDuration: 0, audioTrack: 0, subtitleTrack: -1,
  audioTracks: [], subtitleTracks: [], probeError: null, probeLoaded: false, ffmpegAvailable: true, ffmpegError: null,
  serverAudioTrack: null, lastAudioError: null,
  streamGen: 0, switchGen: 0, switchingAudio: false, pendingAudioSwitch: null, switchingLabel: '',
  playState: 'idle', autoNextTriggeredForFileId: '',
  sheetView: 'main',
  speed: savedSpeed, hls: null, mediaEl: null,
  hideTimer: null, saveTimer: null, firstSaveTimer: null,
  openedAt: 0, firstFrameLogged: false, firstSaved: false,
};
let isScrubbing = false;
let scrubTargetTime = 0;
let rafId = null;
let lastTimerKey = '';
let resumeTimer = null;
let prepSlowTimer = null;
let upNextTimer = null;
let upNextSec = 5;
let upNextTarget = null;

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function fmt(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? h + ':' + p(m) + ':' + p(r) : m + ':' + p(r);
}
function showPageError(msg) {
  const el = document.getElementById('page-err'), txt = document.getElementById('page-err-txt');
  if (el && txt) { txt.textContent = msg; el.classList.add('show'); }
}
function dismissPageError() { document.getElementById('page-err')?.classList.remove('show'); }

function applyBrightness(pct) {
  brightnessPct = clamp(pct, 10, 150);
  const dim = document.getElementById('brightness-dim');
  const host = document.getElementById('media-host');
  if (brightnessPct <= 100) {
    if (dim) dim.style.opacity = String(((100 - brightnessPct) / 100) * 0.85);
    if (host) host.style.filter = '';
  } else {
    if (dim) dim.style.opacity = '0';
    if (host) host.style.filter = 'brightness(' + (brightnessPct / 100).toFixed(2) + ')';
  }
}

let gpTimer = null;
function showGesturePill(kind, pctVal) {
  const pill = document.getElementById('gesture-pill');
  const icon = document.getElementById('gp-icon');
  const fill = document.getElementById('gp-fill');
  const lbl = document.getElementById('gp-pct');
  if (!pill) return;
  pill.classList.toggle('is-right', kind === 'volume');
  if (kind === 'brightness') {
    icon.innerHTML = ICON_BRIGHT;
    fill.style.height = clamp((pctVal / 150) * 100, 0, 100) + '%';
    lbl.textContent = Math.round(pctVal) + '%';
  } else {
    const v = Math.round(pctVal);
    icon.innerHTML = v <= 0 ? ICON_VOL_MUTE : v <= 50 ? ICON_VOL_LOW : ICON_VOL;
    fill.style.height = clamp(v, 0, 100) + '%';
    lbl.textContent = v + '%';
  }
  pill.classList.add('show');
  if (gpTimer) clearTimeout(gpTimer);
}
function hideGesturePillSoon() {
  if (gpTimer) clearTimeout(gpTimer);
  gpTimer = setTimeout(() => { document.getElementById('gesture-pill')?.classList.remove('show'); }, 800);
}

function getEffectiveDuration() {
  if (!state.direct) return state.probedDuration > 0 ? state.probedDuration : 0;
  if (state.probedDuration > 0) return state.probedDuration;
  return (state.mediaEl && Number.isFinite(state.mediaEl.duration) && state.mediaEl.duration > 0) ? state.mediaEl.duration : 0;
}
function actualTime() {
  if (!state.mediaEl) return 0;
  const dur = getEffectiveDuration();
  const raw = state.seekingHold ? state.seekOffset : (state.direct ? 0 : state.seekOffset) + (state.mediaEl.currentTime || 0);
  return dur > 0 ? clamp(raw, 0, dur) : Math.max(0, raw);
}
function drawBar(pos, dur, bufEnd) {
  const scrubber = document.getElementById('scrubber');
  const trackW = scrubber ? scrubber.clientWidth : 0;
  const safeDur = dur > 0 ? dur : 0;
  const safePos = safeDur > 0 ? clamp(pos, 0, safeDur) : Math.max(0, pos);
  const ratio = safeDur > 0 ? clamp(safePos / safeDur, 0, 1) : 0;
  const bufRatio = safeDur > 0 ? clamp(bufEnd / safeDur, 0, 1) : 0;
  document.getElementById('scrub-fill').style.transform = 'scaleX(' + ratio + ')';
  document.getElementById('scrub-buf').style.transform = 'scaleX(' + bufRatio + ')';
  if (trackW > 0) {
    document.getElementById('scrub-thumb').style.transform = 'translate3d(' + (ratio * trackW - 6) + 'px, -50%, 0)';
  }
  const key = Math.floor(safePos) + '|' + Math.floor(safeDur);
  if (key !== lastTimerKey) {
    lastTimerKey = key;
    document.getElementById('timelbl').textContent = fmt(safePos) + ' / ' + (safeDur > 0 ? fmt(safeDur) : '--:--');
  }
}
function rafStep() {
  if (state.mediaEl && !isScrubbing) {
    const pos = actualTime();
    const dur = getEffectiveDuration();
    const bufEnd = (!state.seekingHold && state.mediaEl.buffered.length > 0)
      ? (state.direct ? 0 : state.seekOffset) + state.mediaEl.buffered.end(state.mediaEl.buffered.length - 1)
      : pos;
    drawBar(pos, dur, bufEnd);
  }
  if (state.mediaEl && !state.mediaEl.paused) rafId = requestAnimationFrame(rafStep);
  else rafId = null;
}
function startRaf() { if (!rafId) rafId = requestAnimationFrame(rafStep); }
function stopRaf() { if (rafId) { cancelAnimationFrame(rafId); rafId = null; } }
function syncPlayIcons(isPlaying) {
  const ico = document.querySelector('#centerplay .play-ico');
  if (ico) ico.innerHTML = isPlaying ? ICON_PAUSE : ICON_PLAY;
}
function setBuffering(isBuf) {
  const stage = document.getElementById('stage');
  stage.classList.toggle('is-buffering', Boolean(isBuf));
}
function showError(msg) { document.getElementById('p-err-txt').textContent = msg; document.getElementById('p-err').style.display = 'flex'; }
function hideError() { document.getElementById('p-err').style.display = 'none'; }
const CLIENT_LANG_MAP = {
  eng: 'English', en: 'English', jpn: 'Japanese', ja: 'Japanese',
  hin: 'Hindi', hi: 'Hindi', kor: 'Korean', ko: 'Korean',
  tam: 'Tamil', ta: 'Tamil', tel: 'Telugu', te: 'Telugu',
  mal: 'Malayalam', ml: 'Malayalam', kan: 'Kannada', kn: 'Kannada',
  ben: 'Bengali', bn: 'Bengali', mar: 'Marathi', mr: 'Marathi',
  spa: 'Spanish', es: 'Spanish', fre: 'French', fra: 'French', fr: 'French',
  ger: 'German', deu: 'German', de: 'German', ita: 'Italian', it: 'Italian',
  por: 'Portuguese', pt: 'Portuguese', rus: 'Russian', ru: 'Russian',
  chi: 'Chinese', zho: 'Chinese', zh: 'Chinese', ara: 'Arabic', ar: 'Arabic',
  tha: 'Thai', th: 'Thai', ind: 'Indonesian', id: 'Indonesian',
};
function formatTrackDisplay(t, idx, kind) {
  const rawLang = String(t?.language || t?.tags?.language || '').trim().toLowerCase();
  const langName = rawLang && rawLang !== 'und' ? (CLIENT_LANG_MAP[rawLang] || rawLang.toUpperCase()) : '';
  const primary = langName || ((kind === 'sub' ? 'Subtitle ' : 'Track ') + (idx + 1));
  const title = String(t?.title || t?.tags?.title || '').trim();
  const tech = [t?.codec_name ? String(t.codec_name).toUpperCase() : '', t?.channels ? t.channels + 'ch' : ''].filter(Boolean).join(' · ');
  const sub = [title, tech].filter(Boolean).join(' · ');
  const isDefault = Boolean(t?.isDefault || t?.disposition?.default);
  return { primary, sub, isDefault };
}
function syncVolumeUI() {
  const el = state.mediaEl;
  const vol = el ? (el.muted ? 0 : el.volume) : savedVolume;
  const pct = Math.round(clamp(vol, 0, 1) * 100);
  const vbtn = document.getElementById('volbtn');
  if (vbtn) {
    vbtn.innerHTML = pct <= 0 ? ICON_VOL_MUTE : pct <= 50 ? ICON_VOL_LOW : ICON_VOL;
    vbtn.classList.toggle('is-active', pct === 0);
  }
  const slider = document.getElementById('vol-slider');
  if (slider) slider.value = String(pct);
}
function getAudioTrackLabel(audioIdx) {
  const i = state.audioTracks.findIndex((t) => Number(t.audioIndex ?? 0) === Number(audioIdx));
  if (i >= 0) return formatTrackDisplay(state.audioTracks[i], i, 'audio').primary;
  return 'Track ' + (Number(audioIdx) + 1);
}
function showPlayerToast(msg, ms = 2800) {
  const toast = document.getElementById('resume-toast');
  const txt = document.getElementById('resume-text');
  const btn = document.getElementById('startover-btn');
  if (!toast || !txt) return;
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
  txt.textContent = msg;
  if (btn) btn.style.display = 'none';
  toast.style.display = 'flex';
  resumeTimer = setTimeout(() => {
    toast.style.display = 'none';
    if (btn) btn.style.display = '';
  }, ms);
}
function syncTrackRowsUI() {
  const audioVal = document.getElementById('audio-val');
  const audioRow = document.getElementById('audio-row');
  const subVal = document.getElementById('sub-val');
  const subRow = document.getElementById('sub-row');
  const probeNote = document.getElementById('probe-note');
  if (audioVal && audioRow) {
    if (!state.probeLoaded) {
      audioVal.textContent = 'Loading…';
      audioRow.classList.remove('is-disabled');
    } else if (state.probeError) {
      audioVal.textContent = state.probeError;
      audioRow.classList.add('is-disabled');
    } else if (state.audioTracks.length === 0) {
      audioVal.textContent = 'No audio tracks';
      audioRow.classList.add('is-disabled');
    } else if (state.switchingAudio && state.switchingLabel) {
      audioVal.innerHTML = '<span class="audio-mini-spin" aria-hidden="true"></span><span>' + escapeClientHtml(state.switchingLabel) + '</span>';
      audioRow.classList.remove('is-disabled');
    } else {
      const idx = state.audioTracks.findIndex((t) => Number(t.audioIndex ?? 0) === Number(state.audioTrack));
      const useIdx = idx >= 0 ? idx : 0;
      const info = formatTrackDisplay(state.audioTracks[useIdx], useIdx, 'audio');
      audioVal.textContent = info.primary;
      audioRow.classList.toggle('is-disabled', state.audioTracks.length <= 1 || !state.ffmpegAvailable);
    }
  }
  if (subVal && subRow) {
    if (!state.probeLoaded) {
      subVal.textContent = 'Off';
      subRow.classList.remove('is-disabled');
    } else if (state.subtitleTracks.length === 0) {
      subVal.textContent = 'None';
      subRow.classList.add('is-disabled');
    } else {
      const idx = state.subtitleTracks.findIndex((s) => Number(s.index) === Number(state.subtitleTrack));
      subVal.textContent = idx >= 0 ? formatTrackDisplay(state.subtitleTracks[idx], idx, 'sub').primary : 'Off';
      subRow.classList.remove('is-disabled');
    }
  }
  if (probeNote) {
    if (state.probeError) {
      probeNote.textContent = 'Tracks unavailable: ' + state.probeError;
      probeNote.style.display = 'block';
    } else if (state.audioTracks.length >= 2 && !state.ffmpegAvailable) {
      probeNote.textContent = state.ffmpegError || 'Install ffmpeg on PC to switch audio tracks.';
      probeNote.style.display = 'block';
    } else {
      probeNote.style.display = 'none';
    }
  }
  document.getElementById('ccbtn')?.classList.toggle('is-active', state.subtitleTrack >= 0);
  renderPlaybackInfo();
}
function renderPlaybackInfo() {
  const modeEl = document.getElementById('pbi-mode');
  const selEl = document.getElementById('pbi-sel-audio');
  const srvEl = document.getElementById('pbi-srv-audio');
  const stEl = document.getElementById('pbi-state');
  const errEl = document.getElementById('pbi-err');
  if (!modeEl) return;
  modeEl.textContent = state.direct ? 'Direct' : 'HLS';
  const curTrack = state.audioTracks.find((t) => Number(t.audioIndex ?? 0) === Number(state.audioTrack));
  if (curTrack) {
    const info = formatTrackDisplay(curTrack, Number(curTrack.audioIndex ?? 0), 'audio');
    const codec = curTrack.codec || curTrack.codec_name || 'unknown';
    selEl.textContent = '#' + curTrack.audioIndex + ' · ' + info.primary + ' (' + codec + ')';
  } else {
    selEl.textContent = '#' + state.audioTrack;
  }
  if (state.serverAudioTrack) {
    const lang = CLIENT_LANG_MAP[String(state.serverAudioTrack.language || '').toLowerCase()] || state.serverAudioTrack.language || 'und';
    srvEl.textContent = '#' + state.serverAudioTrack.audioIndex + ' · ' + lang;
  } else {
    srvEl.textContent = '—';
  }
  stEl.textContent = state.playState || 'idle';
  errEl.textContent = state.lastAudioError || 'None';
}
function renderSheetView() {
  const main = document.getElementById('sheet-main');
  const sub = document.getElementById('sheet-sublist');
  const group = document.getElementById('sublist-group');
  const back = document.getElementById('sheet-back');
  const title = document.getElementById('sheet-title');
  if (!main || !sub || !group || !back || !title) return;
  if (state.sheetView === 'main') {
    main.style.display = 'block';
    sub.style.display = 'none';
    back.classList.remove('show');
    title.textContent = 'Playback Settings';
    syncTrackRowsUI();
    syncSettingsUI();
    return;
  }
  main.style.display = 'none';
  sub.style.display = 'block';
  back.classList.add('show');
  if (state.sheetView === 'audio') {
    title.textContent = 'Audio';
    if (!state.probeLoaded) {
      group.innerHTML = '<div class="track-item is-disabled"><div class="track-main"><div class="track-lang">Loading tracks…</div></div></div>';
      return;
    }
    if (state.probeError || state.audioTracks.length === 0) {
      group.innerHTML = '<div class="track-item is-disabled"><div class="track-main"><div class="track-lang">' +
        escapeClientHtml(state.probeError || 'No audio tracks available') + '</div></div></div>';
      return;
    }
    const disabled = state.audioTracks.length <= 1 || !state.ffmpegAvailable;
    let listHtml = '';
    if (!state.ffmpegAvailable && state.audioTracks.length >= 2) {
      listHtml += '<div class="track-item is-disabled"><div class="track-main"><div class="track-sub">' +
        escapeClientHtml(state.ffmpegError || 'ffmpeg unavailable — audio switching disabled') + '</div></div></div>';
    }
    listHtml += state.audioTracks.map((t, i) => {
      const aIdx = Number(t.audioIndex ?? i);
      const info = formatTrackDisplay(t, i, 'audio');
      const selected = aIdx === Number(state.audioTrack);
      return '<button type="button" class="track-item' + (selected ? ' is-selected' : '') + (disabled ? ' is-disabled' : '') +
        '" data-track-kind="audio" data-track-idx="' + aIdx + '"' + (disabled ? ' disabled' : '') + '>' +
        '<div class="track-main"><div class="track-lang"><span>' + escapeClientHtml(info.primary) + '</span>' +
        (info.isDefault ? '<span class="track-badge">Default</span>' : '') + '</div>' +
        (info.sub ? '<div class="track-sub">' + escapeClientHtml(info.sub) + '</div>' : '') +
        '</div><span class="track-check">' + ICON_CHECK + '</span></button>';
    }).join('');
    group.innerHTML = listHtml;
    return;
  }
  title.textContent = 'Subtitles';
  const offSelected = Number(state.subtitleTrack) < 0;
  let html = '<button type="button" class="track-item' + (offSelected ? ' is-selected' : '') +
    '" data-track-kind="sub" data-track-idx="-1"><div class="track-main"><div class="track-lang">Off</div></div>' +
    '<span class="track-check">' + ICON_CHECK + '</span></button>';
  if (state.subtitleTracks.length === 0) {
    html += '<div class="track-item is-disabled"><div class="track-main"><div class="track-sub">' +
      escapeClientHtml(state.probeLoaded ? 'No subtitles found in this file' : 'Loading subtitles…') + '</div></div></div>';
  } else {
    html += state.subtitleTracks.map((s, i) => {
      const info = formatTrackDisplay(s, i, 'sub');
      const selected = Number(s.index) === Number(state.subtitleTrack);
      return '<button type="button" class="track-item' + (selected ? ' is-selected' : '') +
        '" data-track-kind="sub" data-track-idx="' + Number(s.index) + '">' +
        '<div class="track-main"><div class="track-lang"><span>' + escapeClientHtml(info.primary) + '</span>' +
        (info.isDefault ? '<span class="track-badge">Default</span>' : '') + '</div>' +
        (info.sub ? '<div class="track-sub">' + escapeClientHtml(info.sub) + '</div>' : '') +
        '</div><span class="track-check">' + ICON_CHECK + '</span></button>';
    }).join('');
  }
  group.innerHTML = html;
}
let sheetGuardUntil = 0;
let sheetJustClosedUntil = 0;
let sheetInertTimer = null;

function setBackgroundInert(isInert) {
  const topbar = document.querySelector('.topbar');
  const scrollArea = document.querySelector('.watch-scroll-area');
  for (const el of [topbar, scrollArea]) {
    if (!el) continue;
    try { el.inert = Boolean(isInert); } catch {}
    if (isInert) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  }
}

function isSheetBlocking() {
  return Boolean(document.getElementById('settings-sheet')?.classList.contains('open')) ||
    Date.now() < sheetJustClosedUntil;
}

function openSettings(view) {
  if (sheetInertTimer) { clearTimeout(sheetInertTimer); sheetInertTimer = null; }
  state.sheetView = view === 'audio' || view === 'subs' ? view : 'main';
  sheetGuardUntil = Date.now() + 300;
  document.body.classList.add('sheet-open');
  setBackgroundInert(true);
  renderSheetView();
  document.getElementById('sheet-backdrop')?.classList.add('open');
  document.getElementById('settings-sheet')?.classList.add('open');
}
function closeSettings() {
  sheetJustClosedUntil = Date.now() + 350;
  document.getElementById('sheet-backdrop')?.classList.remove('open');
  document.getElementById('settings-sheet')?.classList.remove('open');
  state.sheetView = 'main';
  if (sheetInertTimer) clearTimeout(sheetInertTimer);
  sheetInertTimer = setTimeout(() => {
    sheetInertTimer = null;
    if (!document.getElementById('settings-sheet')?.classList.contains('open')) {
      document.body.classList.remove('sheet-open');
      setBackgroundInert(false);
    }
  }, 320);
}

function syncSettingsUI() {
  const autoBtn = document.getElementById('autonextbtn');
  if (autoBtn) {
    autoBtn.classList.toggle('is-on', autoNext);
    autoBtn.setAttribute('aria-checked', autoNext ? 'true' : 'false');
  }
  for (const btn of document.querySelectorAll('#speed-pills button[data-speed]')) {
    btn.classList.toggle('is-active', Number(btn.getAttribute('data-speed')) === state.speed);
  }
  for (const b of document.querySelectorAll('#theme-seg button[data-theme-val]')) {
    b.classList.toggle('is-active', b.getAttribute('data-theme-val') === themeMode);
  }
}
function setSpeed(s) {
  state.speed = Number(s) || 1;
  try { localStorage.setItem('hf_speed', String(state.speed)); } catch {}
  if (state.mediaEl) state.mediaEl.playbackRate = state.speed;
  syncSettingsUI();
}
function toggleAutoNext() {
  autoNext = !autoNext;
  try { localStorage.setItem('hf_autonext', autoNext ? '1' : '0'); } catch {}
  syncSettingsUI();
}

function resetAutoHide() {
  const stage = document.getElementById('stage');
  stage.classList.remove('is-hidden');
  if (state.hideTimer) clearTimeout(state.hideTimer);
  if (state.mediaEl && !state.mediaEl.paused && !isScrubbing) {
    state.hideTimer = setTimeout(() => { stage.classList.add('is-hidden'); }, 3000);
  }
}

function getPlayableItems() {
  return Array.from(document.querySelectorAll('#media-list .ep-card[data-rel]'))
    .filter((li) => li.getAttribute('data-kind') !== 'image')
    .map((li) => ({
      el: li,
      fileId: li.getAttribute('data-fileid') || '',
      relPath: li.getAttribute('data-rel'),
      kind: li.getAttribute('data-kind'),
      cleanName: li.getAttribute('data-clean'),
      origName: li.getAttribute('data-orig'),
      duration: Number(li.getAttribute('data-duration')) || 0,
      season: li.getAttribute('data-season') || '',
      size: li.getAttribute('data-size') || '',
      dl: li.getAttribute('data-dl') || '#',
    }));
}
function updateEpisodeHighlight() {
  for (const li of document.querySelectorAll('#media-list .ep-card')) {
    li.classList.toggle('is-playing', Boolean(state.relPath && li.getAttribute('data-rel') === state.relPath));
  }
}
function getNextPlayableItem() {
  const items = getPlayableItems();
  const idx = items.findIndex((i) => i.relPath === state.relPath);
  return idx >= 0 && idx + 1 < items.length ? items[idx + 1] : null;
}
function updateWatchInfo(cleanName, listItem) {
  const wInfo = document.getElementById('watch-info');
  if (wInfo) wInfo.style.display = 'flex';
  const titleEl = document.getElementById('watch-title');
  const metaEl = document.getElementById('watch-meta');
  const actionsEl = document.getElementById('watch-actions');
  const dlEl = document.getElementById('action-download');
  const nextEl = document.getElementById('action-next');
  if (titleEl) titleEl.textContent = cleanName || FOLDER_NAME;
  if (metaEl) {
    const dur = getEffectiveDuration();
    metaEl.textContent = [listItem?.season, listItem?.size, dur > 0 ? fmt(dur) : ''].filter(Boolean).join(' · ');
  }
  if (dlEl && listItem?.dl) dlEl.href = listItem.dl;
  const next = getNextPlayableItem();
  if (nextEl) nextEl.style.display = next ? 'inline-flex' : 'none';
  if (actionsEl) {
    actionsEl.style.display = state.kind === 'image' ? 'none' : 'grid';
    actionsEl.classList.toggle('is-single', !next);
  }
}
function isPipSupported(el) {
  if (!el || state.kind !== 'video') return false;
  return Boolean(document.pictureInPictureEnabled && el.requestPictureInPicture) || typeof el.webkitSetPresentationMode === 'function';
}
function togglePip() {
  const el = state.mediaEl;
  if (!el || state.kind !== 'video') return;
  if (document.pictureInPictureElement) document.exitPictureInPicture?.().catch(() => {});
  else if (typeof el.webkitSetPresentationMode === 'function') {
    el.webkitSetPresentationMode(el.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
  } else if (document.pictureInPictureEnabled && el.requestPictureInPicture) {
    el.requestPictureInPicture().catch(() => {});
  }
}
function updateMediaSession(title) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: title || state.name, artist: FOLDER_NAME });
    navigator.mediaSession.setActionHandler('play', () => { state.mediaEl?.play().catch(() => {}); });
    navigator.mediaSession.setActionHandler('pause', () => { state.mediaEl?.pause(); });
    navigator.mediaSession.setActionHandler('seekbackward', () => { void skipBy(-10); });
    navigator.mediaSession.setActionHandler('seekforward', () => { void skipBy(10); });
    navigator.mediaSession.setActionHandler('nexttrack', () => { playNextEpisode(); });
  } catch {}
}

function localProgressKey(relPath) { return 'hf_prog_' + relPath; }
let historyItemsState = Array.isArray(INITIAL_HISTORY) ? INITIAL_HISTORY : [];
let historyShowAll = false;
function escapeClientHtml(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function updateEpisodeRowStatus(relPath, pos, dur, isFinished) {
  if (!relPath) return;
  const row = document.querySelector('#media-list .ep-card[data-rel="' + CSS.escape(relPath) + '"]');
  if (!row) return;
  const subEl = row.querySelector('.ep-sub');
  if (!subEl) return;
  const season = row.getAttribute('data-season') || '';
  const size = row.getAttribute('data-size') || '';
  const durText = row.getAttribute('data-durationtext') || '';
  const finished = Boolean(isFinished) || (dur > 0 && pos >= dur * 0.95);
  const resumable = !finished && pos >= 5;
  const timePart = resumable ? ('Resume ' + fmt(pos)) : durText;
  subEl.textContent = [season, size, timePart].filter(Boolean).join(' · ');
}
function renderHistorySection(items) {
  historyItemsState = Array.isArray(items) ? items : [];
  const wrap = document.getElementById('history-wrap');
  const grid = document.getElementById('h-grid');
  if (!wrap || !grid) return;
  if (historyItemsState.length === 0) {
    wrap.style.display = 'none'; grid.innerHTML = '';
    wrap.querySelector('.cw-more-wrap')?.remove();
    return;
  }
  wrap.style.display = 'block';
  const limit = historyShowAll ? historyItemsState.length : Math.min(10, historyItemsState.length);
  grid.innerHTML = historyItemsState.slice(0, limit).map((item) => {
    const pct = !item.finished && item.duration > 0 ? clamp(Math.round((item.position / item.duration) * 100), 0, 100) : (item.finished ? 100 : 0);
    const m = String(item.displayName || item.name || '').match(/\\b(S\\d{1,2}E\\d{1,3})\\b/i);
    const epLbl = m ? m[1].toUpperCase() : '▶';
    const tUrl = '/' + encodeURIComponent(TOKEN) + '/api/thumb?file=' + encodeURIComponent(item.relPath);
    const barHtml = pct > 0 ? '<div class="thumb-bar"><div class="thumb-fill" style="width:' + pct + '%"></div></div>' : '';
    const durStr = item.duration > 0 ? fmt(item.duration) : fmt(item.position);
    const durBadge = item.finished ? '<span class="thumb-dur">✓ Watched</span>' : '<span class="thumb-dur">' + durStr + '</span>';
    const subText = item.finished ? escapeClientHtml(item.lastWatchedIst || 'Watched') : 'Resume ' + fmt(item.position) + ' · ' + escapeClientHtml(item.lastWatchedIst || '');
    return '<div class="cw-card" tabindex="0" role="button" data-action="play" data-h-rel="' + escapeClientHtml(item.relPath) + '" title="' + escapeClientHtml(item.name) + '">' +
      '<div class="thumb-box"><div class="thumb-skel"></div><div class="thumb-ph">' + epLbl + '</div>' +
      '<img class="thumb-img" decoding="async" data-src="' + escapeClientHtml(tUrl) + '" alt="">' +
      durBadge + barHtml + '</div>' +
      '<div class="cw-body"><div class="cw-top"><div class="cw-title">' + escapeClientHtml(item.displayName || item.name) + '</div>' +
      '<button type="button" class="cw-rm" data-action="remove" data-h-rel="' + escapeClientHtml(item.relPath) + '" aria-label="Remove from Continue Watching">×</button></div>' +
      '<div class="cw-sub">' + subText + '</div></div></div>';
  }).join('');
  observeThumbs?.();
}
function toggleHistoryShowMore() { historyShowAll = !historyShowAll; renderHistorySection(historyItemsState); }
async function refreshHistoryFromServer() {
  try {
    const res = await fetch('/' + TOKEN + '/api/history?dir=' + encodeURIComponent(DIR_REL));
    const data = await res.json();
    if (data && data.ok && Array.isArray(data.items)) {
      renderHistorySection(data.items);
      for (const item of data.items) updateEpisodeRowStatus(item.relPath, item.position, item.duration, item.finished);
    }
  } catch {}
}
async function removeHistoryItem(relPath) {
  try {
    await fetch('/' + TOKEN + '/api/history/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ relPath }) });
    try { localStorage.removeItem(localProgressKey(relPath)); } catch {}
    updateEpisodeRowStatus(relPath, 0, 0, false);
    await refreshHistoryFromServer();
  } catch {}
}
function saveProgress(beacon) {
  if (!state.relPath || !state.mediaEl || state.kind === 'image') return Promise.resolve();
  const savedForFileId = state.fileId;
  const pos = actualTime();
  const dur = getEffectiveDuration();
  const isFinished = dur > 0 && pos >= dur * 0.95;
  try {
    localStorage.setItem(localProgressKey(state.relPath), JSON.stringify({
      fileId: savedForFileId,
      currentTime: Math.round(pos), position: isFinished ? 0 : Math.round(pos), duration: Math.round(dur),
      finished: isFinished, audioTrack: state.audioTrack, subtitleTrack: state.subtitleTrack, updatedAt: Date.now()
    }));
  } catch {}
  updateEpisodeRowStatus(state.relPath, pos, dur, isFinished);
  const payload = JSON.stringify({
    fileId: savedForFileId, relPath: state.relPath, name: state.origName || state.name, kind: state.kind,
    position: pos, duration: dur, audioTrack: state.audioTrack, subtitleTrack: state.subtitleTrack
  });
  const url = '/' + TOKEN + '/api/progress';
  if (beacon && navigator.sendBeacon) { navigator.sendBeacon(url, payload); return Promise.resolve(); }
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload })
    .then((r) => r.json())
    .then((res) => {
      if (res && res.fileId && state.fileId && res.fileId !== state.fileId) return null;
      return res;
    })
    .catch(() => {});
}
window.addEventListener('pagehide', () => {
  saveProgress(true);
  if (state.hls) { state.hls.destroy(); state.hls = null; }
  if (state.relPath && navigator.sendBeacon) navigator.sendBeacon('/' + TOKEN + '/api/hls/stop', '');
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(true); });
async function clearHistory() {
  await fetch('/' + TOKEN + '/api/history/clear', { method: 'POST' });
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('hf_prog_')) localStorage.removeItem(k);
    }
  } catch {}
  for (const li of document.querySelectorAll('#media-list .ep-card[data-rel]')) updateEpisodeRowStatus(li.getAttribute('data-rel'), 0, 0, false);
  renderHistorySection([]);
}

function closePlayer() {
  state.streamGen += 1;
  state.switchGen += 1;
  state.switchingAudio = false;
  state.pendingAudioSwitch = null;
  state.switchingLabel = '';
  state.playState = 'idle';
  const savePromise = saveProgress(false);
  stopRaf(); setBuffering(false); closeSettings(); cancelUpNext();
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
  if (state.firstSaveTimer) { clearTimeout(state.firstSaveTimer); state.firstSaveTimer = null; }
  if (state.saveTimer) { clearInterval(state.saveTimer); state.saveTimer = null; }
  if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
  teardownPlaybackPipeline();
  if (state.relPath && navigator.sendBeacon) navigator.sendBeacon('/' + TOKEN + '/api/hls/stop', '');
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  const wasOpen = Boolean(state.relPath);
  document.getElementById('media-host').innerHTML = '';
  const watchActions = document.getElementById('watch-actions');
  if (watchActions) watchActions.style.display = 'none';
  if (!TARGET_EP) {
    document.getElementById('player-box').style.display = 'none';
    document.getElementById('watch-info').style.display = 'none';
  } else {
    document.getElementById('poster-stage').classList.remove('is-hidden');
    document.getElementById('controls').style.display = 'none';
    document.getElementById('ov-center').style.display = 'none';
  }
  document.body.classList.remove('is-watching');
  document.getElementById('hero-bar').style.display = 'flex';
  state.mediaEl = null; state.relPath = ''; state.fileId = ''; state.autoNextTriggeredForFileId = '';
  updateEpisodeHighlight();
  if (wasOpen) Promise.resolve(savePromise).finally(() => { void refreshHistoryFromServer(); });
}

function initScrubber() {
  const scrubber = document.getElementById('scrubber');
  const tip = document.getElementById('scrub-tip');
  if (!scrubber) return;
  const computeFromClientX = (clientX) => {
    const rect = scrubber.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const dur = getEffectiveDuration();
    return { ratio, target: ratio * dur, dur };
  };
  const updatePreview = (clientX) => {
    const { ratio, target, dur } = computeFromClientX(clientX);
    tip.style.left = (ratio * 100) + '%';
    tip.textContent = fmt(target);
    if (isScrubbing) { scrubTargetTime = target; drawBar(target, dur, 0); }
  };
  scrubber.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    if (!state.mediaEl) return;
    isScrubbing = true; scrubber.classList.add('scrubbing');
    scrubber.setPointerCapture?.(e.pointerId);
    updatePreview(e.clientX); resetAutoHide();
  });
  scrubber.addEventListener('pointermove', (e) => {
    if (!state.mediaEl) return;
    if (!isScrubbing) scrubber.classList.add('hovering');
    updatePreview(e.clientX);
  });
  scrubber.addEventListener('pointerleave', () => { if (!isScrubbing) scrubber.classList.remove('hovering'); });
  const finishScrub = async (commit, clientX) => {
    if (!isScrubbing) return;
    if (commit && clientX != null) scrubTargetTime = computeFromClientX(clientX).target;
    isScrubbing = false; scrubber.classList.remove('scrubbing', 'hovering');
    if (commit && state.mediaEl) await seekTo(scrubTargetTime);
    resetAutoHide();
  };
  scrubber.addEventListener('pointerup', (e) => { e.stopPropagation(); scrubber.releasePointerCapture?.(e.pointerId); void finishScrub(true, e.clientX); });
  scrubber.addEventListener('pointercancel', () => { void finishScrub(false); });
}

async function seekTo(target) {
  const el = state.mediaEl;
  if (!el) return;
  cancelUpNext();
  state.playState = 'seeking';
  const dur = getEffectiveDuration();
  const clamped = dur > 0 ? clamp(target, 0, dur) : Math.max(0, target);
  const wasPlaying = !el.paused;
  if (state.direct) {
    state.seekingHold = true; state.seekOffset = clamped;
    let inDirectBuf = false;
    for (let i = 0; i < el.buffered.length; i++) if (clamped >= el.buffered.start(i) && clamped <= el.buffered.end(i)) { inDirectBuf = true; break; }
    if (!inDirectBuf) setBuffering(true, 'Buffering…');
    drawBar(clamped, dur, clamped);
    el.currentTime = clamped;
    return;
  }
  const relTarget = clamped - state.seekOffset;
  let inBuffer = false;
  for (let i = 0; i < el.buffered.length; i++) if (relTarget >= el.buffered.start(i) && relTarget <= el.buffered.end(i)) { inBuffer = true; break; }
  if (inBuffer && relTarget >= 0) {
    drawBar(clamped, dur, state.seekOffset + el.buffered.end(el.buffered.length - 1));
    el.currentTime = relTarget;
    return;
  }
  const generatedDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
  if (relTarget >= 0 && generatedDur > 0 && relTarget <= generatedDur) {
    setBuffering(true, 'Buffering…'); drawBar(clamped, dur, clamped);
    if (state.hls && typeof state.hls.startLoad === 'function') state.hls.startLoad(relTarget);
    el.currentTime = relTarget;
    return;
  }
  await startStream(Math.max(0, Math.floor(clamped / 2) * 2), state.audioTrack, wasPlaying);
}

function attachSubtitleTrack(el) {
  if (!el) return;
  for (const old of el.querySelectorAll('track')) old.remove();
  if (state.subtitleTrack < 0 || !state.relPath) return;
  const offset = state.direct ? 0 : state.seekOffset;
  const track = document.createElement('track');
  track.kind = 'subtitles'; track.label = 'Subtitles'; track.default = true;
  track.src = '/' + TOKEN + '/api/subtitle?file=' + encodeURIComponent(state.relPath) +
    '&sub=' + encodeURIComponent(state.subtitleTrack) + '&offset=' + encodeURIComponent(offset);
  el.appendChild(track);
  if (el.textTracks && el.textTracks[0]) el.textTracks[0].mode = 'showing';
}
function sanitizeSavedPos(saved, knownDur) {
  if (!saved) return 0;
  const pos = Number(saved.position ?? saved.currentTime ?? 0);
  const dur = knownDur > 0 ? knownDur : (Number(saved.duration) || 0);
  if (!Number.isFinite(pos) || pos <= 5) return 0;
  if (dur > 0 && (pos > dur || pos >= dur * 0.95)) return 0;
  return pos;
}
function cleanBadLocalHistory() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith('hf_prog_')) continue;
      const item = JSON.parse(localStorage.getItem(k) || 'null');
      if (!item || item.position < 0 || (item.duration > 0 && (item.position > item.duration || item.position >= item.duration * 0.95))) localStorage.removeItem(k);
    }
  } catch {}
}

async function openPlayer(kind, relPath, cleanName, origName, preset = null) {
  closePlayer(); hideError(); syncSettingsUI();
  const gen = ++state.streamGen;
  const listMatch = getPlayableItems().find(i => i.relPath === relPath);
  state.fileId = preset?.fileId || listMatch?.fileId || (TARGET_EP?.relPath === relPath ? TARGET_EP?.fileId : '') || '';
  state.relPath = relPath; state.name = cleanName; state.origName = origName || cleanName;
  state.kind = kind; state.seekOffset = 0; state.seekingHold = false;
  state.playState = 'playing'; state.autoNextTriggeredForFileId = '';
  state.openedAt = Date.now(); state.firstFrameLogged = false; state.firstSaved = false; lastTimerKey = '';
  state.probedDuration = listMatch?.duration || 0;
  updateEpisodeHighlight(); updateWatchInfo(cleanName, listMatch);
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch {}

  const box = document.getElementById('player-box');
  const stage = document.getElementById('stage');
  const posterStage = document.getElementById('poster-stage');
  const host = document.getElementById('media-host');
  const controls = document.getElementById('controls');
  const ovCenter = document.getElementById('ov-center');
  const toast = document.getElementById('resume-toast');
  const pipBtn = document.getElementById('pipbtn');
  const ccBtn = document.getElementById('ccbtn');
  const watchActions = document.getElementById('watch-actions');
  const fsBtn = document.getElementById('fsbtn');

  box.style.display = 'block';
  document.body.classList.add('is-watching');
  document.getElementById('hero-bar').style.display = 'none';
  if (posterStage) posterStage.classList.add('is-hidden');
  document.getElementById('ptitle').textContent = cleanName;
  toast.style.display = 'none';
  if (pipBtn) pipBtn.style.display = 'none';
  if (ccBtn) ccBtn.style.display = kind === 'audio' ? 'none' : 'inline-flex';
  if (watchActions) watchActions.style.display = kind === 'image' ? 'none' : 'grid';
  state.audioTracks = [];
  state.subtitleTracks = [];
  state.probeError = null;
  state.probeLoaded = false;
  state.ffmpegAvailable = true;
  syncTrackRowsUI();
  syncVolumeUI();
  stage.classList.remove('is-hidden');

  const rawUrl = '/' + TOKEN + '/' + relPath.split('/').map(encodeURIComponent).join('/');
  if (kind === 'image') {
    controls.style.display = 'none'; ovCenter.style.display = 'none';
    host.innerHTML = '<img src="' + rawUrl + '" alt="">';
    return;
  }

  controls.style.display = 'flex'; ovCenter.style.display = 'flex';
  fsBtn.style.display = kind === 'audio' ? 'none' : 'inline-flex';
  syncPlayIcons(true); setBuffering(true, 'Preparing…');
  drawBar(0, state.probedDuration, 0); updateMediaSession(cleanName);

  let localSaved = null;
  try { localSaved = JSON.parse(localStorage.getItem(localProgressKey(relPath)) || 'null'); } catch {}
  const hasInitAudio = (preset && preset.audioTrack !== undefined) || (localSaved && localSaved.audioTrack !== undefined);
  const initAudio = preset && preset.audioTrack !== undefined ? Number(preset.audioTrack) : (localSaved?.audioTrack ?? 0);
  const initStart = preset ? (preset.isFinished ? 0 : Math.max(0, Number(preset.startAt) || 0)) : sanitizeSavedPos(localSaved, state.probedDuration);

  let playRes = { duration: 0, totalDuration: 0, directPlay: true, playlistUrl: null, startOffset: 0, audioTracks: [], audioTrack: null, subtitleTracks: [], ffmpegAvailable: true, ffprobeAvailable: true, progress: null };
  try {
    const qs = new URLSearchParams({ file: state.fileId || relPath });
    if (hasInitAudio) qs.set('audio', String(initAudio));
    if (preset || localSaved) qs.set('start', String(Math.floor(initStart)));
    playRes = await fetch('/' + TOKEN + '/api/play?' + qs.toString()).then(r => r.json());
  } catch (err) {
    state.probeError = err?.message || 'Could not load track info';
  }
  if (gen !== state.streamGen) return;
  if (playRes.fileId) {
    if (state.fileId && playRes.fileId !== state.fileId) return;
    state.fileId = playRes.fileId;
  }

  state.probeLoaded = true;
  state.ffmpegAvailable = playRes.ffmpegAvailable !== false;
  state.ffmpegError = playRes.ffmpegError || null;
  state.serverAudioTrack = playRes.audioTrack || null;
  state.lastAudioError = playRes.error?.message || null;
  if (playRes.error?.message) showPlayerToast(playRes.error.message);
  if (playRes.totalDuration || playRes.duration) { state.probedDuration = playRes.totalDuration || playRes.duration; updateWatchInfo(cleanName, listMatch); }
  state.direct = playRes.directPlay !== false;
  if (playRes.ffprobeAvailable === false) state.probeError = playRes.ffprobeError || 'ffprobe not found';

  const tracks = Array.isArray(playRes.audioTracks) ? playRes.audioTracks : [];
  const subs = Array.isArray(playRes.subtitleTracks) ? playRes.subtitleTracks : [];
  state.audioTracks = tracks;
  state.subtitleTracks = subs;

  const serverSaved = playRes.progress;
  const targetSec = preset ? (preset.isFinished ? 0 : Math.max(0, Number(preset.startAt) || 0))
    : Math.max(sanitizeSavedPos(localSaved, state.probedDuration), sanitizeSavedPos(serverSaved, state.probedDuration));

  const savedAudio = preset && preset.audioTrack !== undefined
    ? Number(preset.audioTrack)
    : (serverSaved?.audioTrack ?? localSaved?.audioTrack);
  const savedValid = Number.isFinite(Number(savedAudio)) && tracks.some((t) => Number(t.audioIndex ?? 0) === Number(savedAudio));
  const defaultTrack = tracks.find((t) => t.isDefault || t.disposition?.default);
  const desiredAudio = savedValid
    ? Number(savedAudio)
    : (defaultTrack ? Number(defaultTrack.audioIndex ?? 0) : (tracks[0] ? Number(tracks[0].audioIndex ?? 0) : 0));

  const serverAudioIdx = playRes.audioTrack ? Number(playRes.audioTrack.audioIndex) : desiredAudio;
  const preloadedMatches = state.direct || (playRes.playlistUrl && serverAudioIdx === desiredAudio);
  state.audioTrack = preloadedMatches ? serverAudioIdx : desiredAudio;

  state.subtitleTrack = preset && preset.subtitleTrack !== undefined ? Number(preset.subtitleTrack) : (serverSaved?.subtitleTrack ?? localSaved?.subtitleTrack ?? -1);
  syncTrackRowsUI();
  if (document.getElementById('settings-sheet')?.classList.contains('open')) renderSheetView();

  if (targetSec > 5) {
    const btn = document.getElementById('startover-btn');
    if (btn) btn.style.display = '';
    document.getElementById('resume-text').textContent = 'Resumed at ' + fmt(targetSec);
    toast.style.display = 'flex';
    resumeTimer = setTimeout(() => { toast.style.display = 'none'; }, 5000);
  }
  await startStream(targetSec, state.audioTrack, true, preloadedMatches ? playRes : null, gen);
  if (gen !== state.streamGen) return;
  state.saveTimer = setInterval(() => { if (state.mediaEl && !state.mediaEl.paused) void saveProgress(false); }, 10000);
}

function detachVideoListeners(el) {
  if (!el) return;
  el.onplaying = null;
  el.oncanplay = null;
  el.onseeked = null;
  el.ondurationchange = null;
  el.onwaiting = null;
  el.onpause = null;
  el.onended = null;
  el.onerror = null;
  el.onemptied = null;
  el.onstalled = null;
  el.onloadedmetadata = null;
}

function attachVideoListeners(el, gen) {
  if (!el) return;
  el.onplaying = () => {
    if (gen !== state.streamGen || el !== state.mediaEl) return;
    state.seekingHold = false;
    state.playState = 'playing';
    if (state.direct) state.seekOffset = 0;
    setBuffering(false); syncPlayIcons(true); resetAutoHide(); startRaf();
    if (!state.firstSaved && !state.firstSaveTimer) {
      state.firstSaveTimer = setTimeout(() => { state.firstSaveTimer = null; if (state.mediaEl && !state.mediaEl.paused) { state.firstSaved = true; void saveProgress(false); } }, 5000);
    }
    if (!state.firstFrameLogged && state.openedAt > 0) {
      state.firstFrameLogged = true;
      navigator.sendBeacon?.('/' + TOKEN + '/api/timing', JSON.stringify({ file: state.name, firstFrameMs: Date.now() - state.openedAt, direct: state.direct }));
    }
  };
  el.oncanplay = () => { if (gen === state.streamGen) setBuffering(false); };
  el.onseeked = () => {
    if (gen !== state.streamGen || el !== state.mediaEl) return;
    state.seekingHold = false;
    if (state.playState === 'seeking') state.playState = 'playing';
    if (state.direct) state.seekOffset = 0;
    setBuffering(false);
    drawBar(actualTime(), getEffectiveDuration(), actualTime());
  };
  el.ondurationchange = () => { if (gen === state.streamGen && !isScrubbing) drawBar(actualTime(), getEffectiveDuration(), actualTime()); };
  el.onwaiting = () => {
    if (gen !== state.streamGen || state.playState === 'switching') return;
    setBuffering(true, 'Buffering…');
  };
  el.onpause = () => {
    if (gen !== state.streamGen || state.playState === 'switching') return;
    setBuffering(false); syncPlayIcons(false); stopRaf(); resetAutoHide(); saveProgress(false);
  };
  el.onemptied = () => {};
  el.onstalled = () => {};
  el.onended = () => {
    if (gen !== state.streamGen || el !== state.mediaEl) return;
    if (state.playState !== 'playing' || state.switchingAudio) return;
    const dur = getEffectiveDuration();
    const pos = actualTime();
    if (dur > 0 && pos < dur - 2) return;
    if (state.autoNextTriggeredForFileId === state.fileId) return;
    state.playState = 'ended';
    state.autoNextTriggeredForFileId = state.fileId || state.relPath;
    setBuffering(false); syncPlayIcons(false); stopRaf(); saveProgress(false);
    if (state.hls) { state.hls.destroy(); state.hls = null; }
    navigator.sendBeacon?.('/' + TOKEN + '/api/hls/stop', '');
    showUpNextOverlay();
  };
  el.onerror = () => {
    if (gen !== state.streamGen || state.playState === 'switching') return;
    setBuffering(false); syncPlayIcons(false); stopRaf(); showError('Could not play this file in your browser.');
  };
}

function teardownPlaybackPipeline() {
  detachVideoListeners(state.mediaEl);
  if (state.hls) {
    try { state.hls.stopLoad(); } catch {}
    try { state.hls.detachMedia(); } catch {}
    try { state.hls.destroy(); } catch {}
    state.hls = null;
  }
  const prev = state.mediaEl;
  if (prev) {
    try { prev.pause(); } catch {}
    try { prev.removeAttribute('src'); } catch {}
    try { prev.load(); } catch {}
  }
}

function enforceSingleBrowserAudioTrack(el) {
  try {
    const list = el && el.audioTracks;
    if (!list || list.length <= 1) return;
    for (let i = 0; i < list.length; i += 1) {
      list[i].enabled = (i === 0);
    }
  } catch {}
}

async function startStream(targetSec, audioIdx, shouldPlay, preloadedPlay = null, expectedGen = null) {
  const gen = expectedGen ?? ++state.streamGen;
  teardownPlaybackPipeline();
  stopRaf();
  const host = document.getElementById('media-host');
  let el = host.querySelector('video');
  if (!el) {
    host.innerHTML = '';
    el = document.createElement('video');
    el.playsInline = true;
    el.preload = 'auto';
    host.appendChild(el);
  }
  el.controls = state.kind === 'audio';
  try { el.volume = savedVolume; } catch {}
  state.mediaEl = el;
  state.seekingHold = targetSec > 0;
  state.seekOffset = targetSec;

  if (isPipSupported(el)) {
    const pb = document.getElementById('pipbtn');
    if (pb) pb.style.display = 'inline-flex';
  }
  syncVolumeUI();
  setBuffering(true, state.direct ? 'Buffering…' : 'Preparing stream…');
  drawBar(targetSec, getEffectiveDuration(), targetSec);

  attachVideoListeners(el, gen);
  attachSubtitleTrack(el);

  if (state.direct) {
    el.src = '/' + TOKEN + '/' + state.relPath.split('/').map(encodeURIComponent).join('/');
    el.onloadedmetadata = () => {
      if (gen !== state.streamGen) return;
      enforceSingleBrowserAudioTrack(el);
      el.playbackRate = state.speed;
      if (targetSec > 0) el.currentTime = targetSec;
      else state.seekingHold = false;
      drawBar(targetSec, getEffectiveDuration(), targetSec);
      if (shouldPlay) el.play().catch(() => {});
    };
    return;
  }

  const hlsStart = Math.floor(targetSec);
  state.seekOffset = hlsStart;
  const hlsRes = preloadedPlay && preloadedPlay.playlistUrl
    ? preloadedPlay
    : await fetch('/' + TOKEN + '/api/hls/start?file=' + encodeURIComponent(state.fileId || state.relPath) + '&audio=' + encodeURIComponent(audioIdx) + '&start=' + hlsStart).then(r => r.json());

  if (gen !== state.streamGen) return;
  if (hlsRes?.fileId && state.fileId && hlsRes.fileId !== state.fileId) return;
  if (!hlsRes.ok || !hlsRes.playlistUrl) {
    state.direct = true; state.seekOffset = targetSec; attachSubtitleTrack(el);
    el.src = '/' + TOKEN + '/' + state.relPath.split('/').map(encodeURIComponent).join('/');
    el.onloadedmetadata = () => {
      if (gen !== state.streamGen) return;
      enforceSingleBrowserAudioTrack(el);
      el.playbackRate = state.speed;
      if (targetSec > 0) el.currentTime = targetSec;
      else state.seekingHold = false;
      if (shouldPlay) el.play().catch(() => showError('Playback could not be started.'));
    };
    return;
  }

  if (typeof Hls !== 'undefined' && Hls.isSupported()) {
    const hls = new Hls({ maxBufferLength: 30, maxMaxBufferLength: 60, backBufferLength: 30, startPosition: Math.max(0, targetSec - hlsStart) });
    state.hls = hls;
    hls.loadSource(hlsRes.playlistUrl); hls.attachMedia(el);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (gen !== state.streamGen) {
        try { hls.stopLoad(); hls.detachMedia(); hls.destroy(); } catch {}
        return;
      }
      enforceSingleBrowserAudioTrack(el);
      el.playbackRate = state.speed;
      if (shouldPlay) el.play().catch(() => {});
    });
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (data.fatal) {
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
        else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else showError('Stream error: ' + (data.details || 'playback failed'));
      }
    });
  } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
    el.src = hlsRes.playlistUrl;
    el.onloadedmetadata = () => { el.playbackRate = state.speed; if (shouldPlay) el.play().catch(() => {}); };
  } else {
    showError('HLS playback is not supported in this browser.');
  }
}

function togglePlay() {
  if (!state.mediaEl) return;
  cancelUpNext();
  resetAutoHide();
  if (state.mediaEl.paused) { setBuffering(true, 'Buffering…'); state.mediaEl.play().catch(() => {}); }
  else state.mediaEl.pause();
}
async function skipBy(delta) { if (!state.mediaEl) return; resetAutoHide(); await seekTo(actualTime() + delta); }

async function switchAudio(idx) {
  const reqIdx = Math.max(0, Number(idx) || 0);
  cancelUpNext();
  if (state.switchingAudio) {
    state.pendingAudioSwitch = reqIdx;
    return;
  }
  if (reqIdx === Number(state.audioTrack) && !state.direct) {
    closeSettings();
    return;
  }

  state.switchingAudio = true;
  state.pendingAudioSwitch = null;
  const sGen = ++state.switchGen;
  const activeFileId = state.fileId;
  const activeRel = state.relPath;
  const targetLabel = getAudioTrackLabel(reqIdx);
  state.switchingLabel = 'Preparing ' + targetLabel + '… 0s';
  syncTrackRowsUI();
  closeSettings();

  let keepGoing = true;
  try {
    const startPos = Math.floor(actualTime());
    let prepRes = null;
    try {
      prepRes = await fetch(
        '/' + TOKEN + '/api/audio/prepare?file=' + encodeURIComponent(activeFileId || activeRel) +
        '&audio=' + encodeURIComponent(reqIdx) + '&start=' + startPos,
        { method: 'POST' }
      ).then((r) => r.json());
    } catch {}

    if (sGen !== state.switchGen || state.fileId !== activeFileId) { keepGoing = false; return; }
    if (prepRes?.fileId && activeFileId && prepRes.fileId !== activeFileId) { keepGoing = false; return; }

    let readyRes = prepRes;
    const clientStartedAt = Date.now();
    while (readyRes?.ok && readyRes.status === 'preparing') {
      const elapsed = Number.isFinite(Number(readyRes.elapsedSec))
        ? Number(readyRes.elapsedSec)
        : Math.floor((Date.now() - clientStartedAt) / 1000);
      state.switchingLabel = 'Preparing ' + targetLabel + '… ' + elapsed + 's';
      syncTrackRowsUI();
      await new Promise((r) => setTimeout(r, 300));
      if (sGen !== state.switchGen || state.fileId !== activeFileId) { keepGoing = false; return; }
      try {
        readyRes = await fetch('/' + TOKEN + '/api/audio/prepare/status?prepareId=' + encodeURIComponent(readyRes.prepareId)).then((r) => r.json());
      } catch (err) {
        readyRes = { ok: false, status: 'failed', error: { message: err?.message || 'Lost connection while preparing audio' } };
        break;
      }
      if (readyRes?.fileId && activeFileId && readyRes.fileId !== activeFileId) { keepGoing = false; return; }
    }

    if (sGen !== state.switchGen || state.fileId !== activeFileId) { keepGoing = false; return; }

    const serverAudioIdx = readyRes?.audioTrack ? Number(readyRes.audioTrack.audioIndex) : null;
    if (!readyRes?.ok || readyRes.status !== 'ready' || !readyRes.playlistUrl || (serverAudioIdx !== null && serverAudioIdx !== reqIdx)) {
      const errMsg = readyRes?.error?.message || (typeof readyRes?.error === 'string' ? readyRes.error : null) || "Couldn't switch audio";
      state.lastAudioError = errMsg;
      showPlayerToast(errMsg);
      navigator.sendBeacon?.('/' + TOKEN + '/api/timing', JSON.stringify({
        event: 'audio_switch', fileId: activeFileId, requestedIndex: reqIdx, serverIndex: serverAudioIdx, result: 'error: ' + errMsg,
      }));
      return;
    }

    // One-step quick swap while video frame stays on screen
    const nowPos = actualTime();
    const wasPlaying = state.mediaEl ? !state.mediaEl.paused : true;
    state.playState = 'switching';
    state.audioTrack = serverAudioIdx !== null ? serverAudioIdx : Number(state.audioTrack);
    state.serverAudioTrack = readyRes.audioTrack || null;
    state.lastAudioError = null;
    state.direct = false;
    const nextGen = ++state.streamGen;
    await startStream(nowPos, state.audioTrack, wasPlaying, readyRes, nextGen);
    if (nextGen !== state.streamGen || state.fileId !== activeFileId) { keepGoing = false; return; }
    state.playState = 'playing';
    void saveProgress(false);
    navigator.sendBeacon?.('/' + TOKEN + '/api/timing', JSON.stringify({
      event: 'audio_switch', fileId: activeFileId, requestedIndex: reqIdx, serverIndex: state.audioTrack, result: 'ok',
    }));
    showPlayerToast('Audio: ' + getAudioTrackLabel(state.audioTrack));
  } finally {
    state.switchingAudio = false;
    state.switchingLabel = '';
    syncTrackRowsUI();
    if (keepGoing && state.pendingAudioSwitch !== null && state.fileId === activeFileId) {
      const nextAudio = state.pendingAudioSwitch;
      state.pendingAudioSwitch = null;
      void switchAudio(nextAudio);
    }
  }
}
function switchSubtitle(idx) {
  state.subtitleTrack = Number(idx);
  syncTrackRowsUI();
  attachSubtitleTrack(state.mediaEl); saveProgress(false); closeSettings();
}
async function startOver() {
  document.getElementById('resume-toast').style.display = 'none';
  await startStream(0, state.audioTrack, state.mediaEl ? !state.mediaEl.paused : true);
}
function toggleFs() {
  const box = document.getElementById('player-box');
  if (!document.fullscreenElement) box.requestFullscreen?.().then(() => { try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch {} }).catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) try { screen.orientation?.unlock?.(); } catch {} });

function showUpNextOverlay() {
  const items = getPlayableItems(), idx = items.findIndex(i => i.relPath === state.relPath);
  const next = idx >= 0 && idx + 1 < items.length ? items[idx + 1] : null;
  if (!next || !autoNext) return;
  upNextTarget = next; upNextSec = 5;
  document.getElementById('upnext-title').textContent = next.cleanName;
  document.getElementById('upnext-label').textContent = 'Up Next in ' + upNextSec + 's';
  document.getElementById('upnext-card').style.display = 'flex';
  upNextTimer = setInterval(() => {
    upNextSec -= 1;
    if (upNextSec <= 0) playNextEpisode();
    else document.getElementById('upnext-label').textContent = 'Up Next in ' + upNextSec + 's';
  }, 1000);
}
function cancelUpNext() {
  if (upNextTimer) { clearInterval(upNextTimer); upNextTimer = null; }
  upNextTarget = null;
  document.getElementById('upnext-card').style.display = 'none';
}
function playNextEpisode() {
  const target = upNextTarget; cancelUpNext();
  if (target) void openPlayer(target.kind, target.relPath, target.cleanName, target.origName);
}
let rippleAccum = { left: 0, right: 0 };
let rippleTimers = { left: null, right: null };
function flashSeekRipple(side) {
  const el = document.getElementById(side === 'left' ? 'ripple-left' : 'ripple-right');
  if (!el) return;
  rippleAccum[side] += 10;
  const lbl = el.querySelector('span');
  if (lbl) lbl.textContent = rippleAccum[side] + ' seconds';
  el.classList.add('show');
  if (rippleTimers[side]) clearTimeout(rippleTimers[side]);
  rippleTimers[side] = setTimeout(() => {
    el.classList.remove('show');
    rippleAccum[side] = 0;
  }, 800);
}

function initGesturesAndControls() {
  const bindPtr = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (document.getElementById('stage')?.classList.contains('is-hidden')) { resetAutoHide(); return; }
      fn(e);
    });
  };
  bindPtr('close-btn', () => closePlayer());
  bindPtr('rew10-btn', () => { flashSeekRipple('left'); void skipBy(-10); });
  bindPtr('centerplay', () => togglePlay());
  bindPtr('fwd10-btn', () => { flashSeekRipple('right'); void skipBy(10); });
  bindPtr('volbtn', () => {
    const el = state.mediaEl;
    if (!el) return;
    if (el.muted || el.volume === 0) {
      el.muted = false;
      if (el.volume === 0) el.volume = savedVolume > 0 ? savedVolume : 1;
    } else {
      el.muted = true;
    }
    syncVolumeUI();
    resetAutoHide();
  });
  document.getElementById('vol-slider')?.addEventListener('input', (e) => {
    e.stopPropagation();
    const el = state.mediaEl;
    const v = clamp(Number(e.target.value) / 100, 0, 1);
    savedVolume = v > 0 ? v : savedVolume;
    try { localStorage.setItem('hf_volume', String(v)); } catch {}
    if (el) { el.volume = v; el.muted = v === 0; }
    syncVolumeUI();
    resetAutoHide();
  });
  bindPtr('ccbtn', () => openSettings('subs'));
  bindPtr('pipbtn', () => togglePip());
  bindPtr('settingsbtn', () => openSettings('main'));
  bindPtr('fsbtn', () => toggleFs());
  bindPtr('p-err-close', () => hideError());
  document.getElementById('action-next')?.addEventListener('pointerup', (e) => {
    e.preventDefault(); e.stopPropagation();
    const next = getNextPlayableItem();
    if (next) void openPlayer(next.kind, next.relPath, next.cleanName, next.origName);
  });
  document.getElementById('startover-btn')?.addEventListener('pointerup', (e) => { e.stopPropagation(); void startOver(); });

  const stopLeak = (el) => {
    if (!el) return;
    for (const ev of ['pointerdown', 'pointerup', 'touchstart', 'touchend']) {
      el.addEventListener(ev, (e) => { e.stopPropagation(); });
    }
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  };
  stopLeak(document.getElementById('sheet-backdrop'));
  stopLeak(document.getElementById('settings-sheet'));

  const bindSheetPtr = (id, fn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('pointerup', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() < sheetGuardUntil) return;
      fn(e);
    });
  };
  bindSheetPtr('sheet-backdrop', () => closeSettings());
  bindSheetPtr('sheet-close', () => closeSettings());
  bindSheetPtr('sheet-back', () => {
    state.sheetView = 'main';
    sheetGuardUntil = Date.now() + 300;
    renderSheetView();
  });
  bindSheetPtr('audio-row', () => {
    state.sheetView = 'audio';
    sheetGuardUntil = Date.now() + 300;
    renderSheetView();
    if (!state.probeLoaded && (state.fileId || state.relPath)) {
      void fetch('/' + TOKEN + '/api/probe?file=' + encodeURIComponent(state.fileId || state.relPath)).catch(() => {});
    }
  });
  bindSheetPtr('sub-row', () => {
    state.sheetView = 'subs';
    sheetGuardUntil = Date.now() + 300;
    renderSheetView();
  });
  const pbiSummary = document.querySelector('#playback-info-details > summary');
  if (pbiSummary) {
    pbiSummary.addEventListener('pointerup', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() < sheetGuardUntil) return;
      const d = document.getElementById('playback-info-details');
      if (d) d.open = !d.open;
    });
  }
  if (document.getElementById('page-err-copy')) {
    document.getElementById('page-err-copy').addEventListener('pointerup', (e) => {
      e.preventDefault(); e.stopPropagation();
      void copyTextSafe(document.getElementById('page-err-txt')?.textContent || '');
    });
  }
  if (document.getElementById('page-err-reload')) {
    document.getElementById('page-err-reload').addEventListener('pointerup', (e) => {
      e.preventDefault(); e.stopPropagation();
      location.reload();
    });
  }
  if (document.getElementById('page-err-close')) {
    document.getElementById('page-err-close').addEventListener('pointerup', (e) => {
      e.preventDefault(); e.stopPropagation();
      dismissPageError();
    });
  }
  bindPtr('upnext-play-btn', () => playNextEpisode());
  bindPtr('upnext-cancel-btn', () => cancelUpNext());
  bindSheetPtr('autonextbtn', () => toggleAutoNext());
  bindSheetPtr('copy-playback-info', () => {
    const lines = [
      'Mode: ' + (document.getElementById('pbi-mode')?.textContent || '—'),
      'Selected audio: ' + (document.getElementById('pbi-sel-audio')?.textContent || '—'),
      'Server audio: ' + (document.getElementById('pbi-srv-audio')?.textContent || '—'),
      'Stream state: ' + (document.getElementById('pbi-state')?.textContent || '—'),
      'Last error: ' + (document.getElementById('pbi-err')?.textContent || 'None'),
    ].join('\n');
    void copyTextSafe(lines).then(() => {
      const b = document.getElementById('copy-playback-info');
      if (b) { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); }
    });
  });
  document.getElementById('speed-pills')?.addEventListener('pointerup', (e) => {
    const btn = e.target.closest('button[data-speed]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    if (Date.now() < sheetGuardUntil) return;
    setSpeed(Number(btn.getAttribute('data-speed')));
  });
  document.getElementById('theme-seg')?.addEventListener('pointerup', (e) => {
    const btn = e.target.closest('button[data-theme-val]');
    if (!btn) return;
    e.preventDefault(); e.stopPropagation();
    if (Date.now() < sheetGuardUntil) return;
    setThemeMode(btn.getAttribute('data-theme-val'));
  });
  document.getElementById('sublist-group')?.addEventListener('pointerup', (e) => {
    const item = e.target.closest('button.track-item[data-track-kind]');
    if (!item || item.disabled) return;
    e.preventDefault(); e.stopPropagation();
    if (Date.now() < sheetGuardUntil) return;
    const kind = item.getAttribute('data-track-kind');
    const idx = Number(item.getAttribute('data-track-idx'));
    if (kind === 'audio') {
      void switchAudio(idx);
    } else {
      switchSubtitle(idx);
    }
  });
  const sheetEl = document.getElementById('settings-sheet');
  const grabEl = document.getElementById('sheet-grab') || document.getElementById('sheet-head');
  if (sheetEl && grabEl) {
    let shY0 = null;
    grabEl.addEventListener('pointerdown', (e) => { shY0 = e.clientY; grabEl.setPointerCapture?.(e.pointerId); });
    grabEl.addEventListener('pointermove', (e) => {
      if (shY0 === null) return;
      const dy = Math.max(0, e.clientY - shY0);
      sheetEl.style.transform = 'translateY(' + dy + 'px)';
    });
    const endSheetDrag = (e) => {
      if (shY0 === null) return;
      const dy = e.clientY - shY0;
      shY0 = null;
      sheetEl.style.transform = '';
      if (dy > 60) closeSettings();
    };
    grabEl.addEventListener('pointerup', endSheetDrag);
    grabEl.addEventListener('pointercancel', () => { shY0 = null; sheetEl.style.transform = ''; });
  }

  const gl = document.getElementById('gesture-layer');
  const stage = document.getElementById('stage');
  if (!gl || !stage) return;

  let activePtr = null, startX = 0, startY = 0, locked = null, startVal = 0, moved = false;
  let lastTapAt = 0, lastTapX = 0, singleTapTimer = null;

  gl.addEventListener('pointerdown', (e) => {
    if (!state.mediaEl || activePtr !== null) return;
    activePtr = e.pointerId;
    startX = e.clientX; startY = e.clientY;
    locked = null; moved = false;
    gl.setPointerCapture?.(e.pointerId);
  });

  gl.addEventListener('pointermove', (e) => {
    if (e.pointerId !== activePtr || !state.mediaEl) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        const rect = stage.getBoundingClientRect();
        const isLeft = (startX - rect.left) < rect.width * 0.5;
        if (!isLeft && !volumeEditable) return;
        locked = isLeft ? 'brightness' : 'volume';
        startVal = isLeft ? brightnessPct : Math.round((state.mediaEl.volume ?? savedVolume) * 100);
        moved = true;
      } else if (Math.abs(dx) > 12) {
        moved = true;
      }
    }
    if (locked) {
      stage.classList.add('is-hidden');
      const h = Math.max(120, stage.clientHeight || 240);
      const deltaPct = ((-dy) / h) * (locked === 'brightness' ? 140 : 100);
      if (locked === 'brightness') {
        const nextB = clamp(startVal + deltaPct, 10, 150);
        applyBrightness(nextB);
        showGesturePill('brightness', nextB);
      } else if (volumeEditable && state.mediaEl) {
        const nextV = clamp(startVal + deltaPct, 0, 100);
        const targetFloat = nextV / 100;
        const prev = state.mediaEl.volume;
        try { state.mediaEl.volume = targetFloat; } catch {}
        if (Math.abs(targetFloat - prev) > 0.05 && Math.abs(state.mediaEl.volume - prev) < 0.001) {
          volumeEditable = false;
          return;
        }
        savedVolume = state.mediaEl.volume;
        try { localStorage.setItem('hf_volume', String(savedVolume)); } catch {}
        syncVolumeUI();
        showGesturePill('volume', Math.round(savedVolume * 100));
      }
    }
  });

  const endPtr = (e) => {
    if (e.pointerId !== activePtr) return;
    activePtr = null;
    gl.releasePointerCapture?.(e.pointerId);
    if (locked) { hideGesturePillSoon(); locked = null; return; }
    if (moved || !state.mediaEl) return;

    const now = Date.now();
    const rect = stage.getBoundingClientRect();
    const isLeft = (e.clientX - rect.left) < rect.width * 0.5;
    if (now - lastTapAt < 280 && Math.abs(e.clientX - lastTapX) < 60) {
      clearTimeout(singleTapTimer);
      lastTapAt = 0;
      if (isLeft) { flashSeekRipple('left'); void skipBy(-10); }
      else { flashSeekRipple('right'); void skipBy(10); }
    } else {
      lastTapAt = now; lastTapX = e.clientX;
      singleTapTimer = setTimeout(() => {
        if (stage.classList.contains('is-hidden')) resetAutoHide();
        else { if (state.hideTimer) clearTimeout(state.hideTimer); stage.classList.add('is-hidden'); }
      }, 280);
    }
  };
  gl.addEventListener('pointerup', endPtr);
  gl.addEventListener('pointercancel', () => { activePtr = null; if (locked) { hideGesturePillSoon(); locked = null; } });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('settings-sheet')?.classList.contains('open')) {
      e.preventDefault();
      closeSettings();
      return;
    }
    if (!state.mediaEl || !document.body.classList.contains('is-watching')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); flashSeekRipple('left'); void skipBy(-10); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); flashSeekRipple('right'); void skipBy(10); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFs(); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); state.mediaEl.muted = !state.mediaEl.muted; syncVolumeUI(); }
  });
}

function playFromHistoryRel(relPath) {
  const item = historyItemsState.find((x) => x && x.relPath === relPath);
  if (!item) { showPageError('History item not found'); return; }
  const preset = {
    fileId: item.fileHash || '',
    startAt: item.finished ? 0 : Number(item.position) || 0,
    audioTrack: Number(item.audioTrack) || 0,
    subtitleTrack: item.subtitleTrack !== undefined ? Number(item.subtitleTrack) : -1,
    isFinished: Boolean(item.finished)
  };
  void openPlayer(item.kind || 'video', item.relPath, item.displayName || item.name, item.name, preset).catch((err) => {
    showPageError(err?.message || 'Could not open player');
  });
}
function filterBySeason(season) {
  for (const btn of document.querySelectorAll('#season-chips .chip')) btn.classList.toggle('is-active', (btn.getAttribute('data-season') || '') === season);
  for (const li of document.querySelectorAll('#media-list .ep-card')) {
    if (!season) { li.classList.remove('is-filtered-out'); continue; }
    li.classList.toggle('is-filtered-out', (li.getAttribute('data-season') || '') !== season);
  }
}

const THUMB_RETRY_DELAYS = [2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000];
const thumbPendingQueue = [];
let thumbInFlight = 0;
let thumbObserver = null;

function pumpThumbQueue() {
  while (thumbInFlight < 3 && thumbPendingQueue.length > 0) {
    const img = thumbPendingQueue.shift();
    if (!img || !document.body.contains(img) || img.classList.contains('is-loaded')) continue;
    thumbInFlight += 1;
    void loadOneThumb(img).finally(() => {
      thumbInFlight = Math.max(0, thumbInFlight - 1);
      pumpThumbQueue();
    });
  }
}

async function loadOneThumb(img) {
  const baseSrc = img.getAttribute('data-src') || '';
  if (!baseSrc) return;
  const attempt = Number(img.getAttribute('data-retry') || '0');
  const sep = baseSrc.includes('?') ? '&' : '?';
  const fetchUrl = attempt > 0 ? baseSrc + sep + '_t=' + Date.now() : baseSrc;
  try {
    const res = await fetch(fetchUrl);
    if (res.status === 200) {
      const blob = await res.blob();
      if (blob.size > 1024) {
        const objUrl = URL.createObjectURL(blob);
        img.onload = () => {
          img.classList.add('is-loaded');
          img.classList.remove('is-error');
          img.closest('.thumb-box')?.classList.add('is-loaded');
          img.closest('.thumb-box')?.classList.remove('is-error');
          try { URL.revokeObjectURL(objUrl); } catch {}
        };
        img.src = objUrl;
        return;
      }
    }
    throw new Error('status_' + res.status);
  } catch {
    if (!document.body.contains(img)) return;
    if (attempt < THUMB_RETRY_DELAYS.length) {
      const nextAttempt = attempt + 1;
      img.setAttribute('data-retry', String(nextAttempt));
      const delayMs = THUMB_RETRY_DELAYS[attempt];
      setTimeout(() => {
        if (!document.body.contains(img) || img.classList.contains('is-loaded')) return;
        thumbPendingQueue.push(img);
        pumpThumbQueue();
      }, delayMs);
    } else {
      img.classList.add('is-error');
      img.closest('.thumb-box')?.classList.add('is-error');
    }
  }
}

function enqueueThumbImg(img) {
  if (!img || img.classList.contains('is-loaded') || img.dataset.thumbQueued === '1') return;
  img.dataset.thumbQueued = '1';
  thumbPendingQueue.push(img);
  pumpThumbQueue();
}

function observeThumbs() {
  const imgs = Array.from(document.querySelectorAll('img.thumb-img[data-src], img.poster-img[data-src]'));
  for (const img of imgs) {
    if (img.classList.contains('is-loaded') || img.dataset.thumbObserved === '1') continue;
    img.dataset.thumbObserved = '1';
    if (img.id === 'poster-img' || !thumbObserver) enqueueThumbImg(img);
    else thumbObserver.observe(img);
  }
}

function retryFailedThumbs() {
  const imgs = Array.from(document.querySelectorAll('img.thumb-img[data-src], img.poster-img[data-src]'));
  for (const img of imgs) {
    if (img.classList.contains('is-loaded')) continue;
    if (img.classList.contains('is-error')) {
      img.classList.remove('is-error');
      img.closest('.thumb-box')?.classList.remove('is-error');
      img.setAttribute('data-retry', '0');
      img.dataset.thumbQueued = '';
      enqueueThumbImg(img);
    }
  }
}

function initThumbEvents() {
  if ('IntersectionObserver' in window && !thumbObserver) {
    thumbObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          thumbObserver.unobserve(entry.target);
          enqueueThumbImg(entry.target);
        }
      }
    }, { rootMargin: '300px' });
  }
  observeThumbs();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') retryFailedThumbs();
  });
  window.addEventListener('online', () => { retryFailedThumbs(); });
}

function bindDelegatedEvents() {
  document.getElementById('theme-btn')?.addEventListener('pointerup', (e) => {
    if (isSheetBlocking()) return;
    e.preventDefault(); cycleTheme();
  });
  const posterStage = document.getElementById('poster-stage');
  if (posterStage && !posterStage.dataset.bound) {
    posterStage.dataset.bound = '1';
    posterStage.addEventListener('pointerup', (e) => {
      if (isSheetBlocking()) return;
      e.preventDefault();
      if (!TARGET_EP) return;
      const hist = historyItemsState.find((h) => h.relPath === TARGET_EP.relPath);
      if (hist) playFromHistoryRel(hist.relPath);
      else void openPlayer(TARGET_EP.kind || 'video', TARGET_EP.relPath, TARGET_EP.cleanTitle, TARGET_EP.origName).catch((err) => showPageError(err?.message || 'Could not open player'));
    });
  }
  const seasonChips = document.getElementById('season-chips');
  if (seasonChips && !seasonChips.dataset.bound) {
    seasonChips.dataset.bound = '1';
    seasonChips.addEventListener('click', (e) => {
      if (isSheetBlocking()) return;
      const btn = e.target.closest('[data-action="season"]');
      if (btn) filterBySeason(btn.getAttribute('data-season') || '');
    });
  }
  const historyWrap = document.getElementById('history-wrap');
  if (historyWrap && !historyWrap.dataset.bound) {
    historyWrap.dataset.bound = '1';
    historyWrap.addEventListener('click', (e) => {
      if (isSheetBlocking()) return;
      const actionEl = e.target.closest('[data-action]');
      if (!actionEl || !historyWrap.contains(actionEl)) return;
      const action = actionEl.getAttribute('data-action');
      if (action === 'clear') { e.preventDefault(); void clearHistory(); return; }
      if (action === 'more') { e.preventDefault(); toggleHistoryShowMore(); return; }
      if (action === 'remove') {
        e.preventDefault(); e.stopPropagation();
        const rel = actionEl.getAttribute('data-h-rel') || actionEl.closest('[data-h-rel]')?.getAttribute('data-h-rel') || '';
        if (rel) void removeHistoryItem(rel);
        return;
      }
      if (action === 'play') {
        e.preventDefault();
        const rel = actionEl.closest('.cw-card[data-h-rel]')?.getAttribute('data-h-rel') || '';
        if (rel) playFromHistoryRel(rel);
      }
    });
  }
  const mediaList = document.getElementById('media-list');
  if (mediaList && !mediaList.dataset.bound) {
    mediaList.dataset.bound = '1';
    mediaList.addEventListener('click', (e) => {
      if (isSheetBlocking()) return;
      if (e.target.closest('[data-action="download"], a[download]')) return;
      const row = e.target.closest('.ep-card[data-rel]');
      if (!row) return;
      e.preventDefault();
      const rel = row.getAttribute('data-rel') || '';
      const kind = row.getAttribute('data-kind') || 'video';
      const clean = row.getAttribute('data-clean') || rel;
      const orig = row.getAttribute('data-orig') || clean;
      if (rel) void openPlayer(kind, rel, clean, orig).catch((err) => showPageError(err?.message || 'Could not open player'));
    });
  }
}

function initLazyList() {
  const items = Array.from(document.querySelectorAll('#media-list .ep-card'));
  const PAGE = 50;
  if (items.length > PAGE) {
    for (let i = PAGE; i < items.length; i++) items[i].classList.add('is-hidden-lazy');
    let shown = PAGE;
    const sentinel = document.getElementById('lazy-sentinel');
    if (sentinel && 'IntersectionObserver' in window) {
      const listObs = new IntersectionObserver((entries) => {
        if (entries.some(e => e.isIntersecting)) {
          const next = Math.min(items.length, shown + PAGE);
          for (let i = shown; i < next; i++) items[i].classList.remove('is-hidden-lazy');
          shown = next;
          if (shown >= items.length) listObs.disconnect();
        }
      });
      listObs.observe(sentinel);
    }
  }
}

function prewarmTopContinueWatching() {
  const rel = TARGET_EP?.relPath || document.querySelector('#history-wrap .cw-card[data-h-rel]')?.getAttribute('data-h-rel');
  if (rel) fetch('/' + TOKEN + '/api/play?file=' + encodeURIComponent(rel)).catch(() => {});
}

function initPage() {
  try {
    initScrubber();
    initGesturesAndControls();
    syncSettingsUI();
    applyTheme();
    bindDelegatedEvents();
    window.__hfBootDone = true;
  } catch (err) {
    showPageError(err?.message || 'Core initialization failed');
  }
  const runOpt = (name, fn) => {
    try { fn(); } catch (err) { console.warn('[optional:' + name + ']', err); }
  };
  runOpt('thumbs', () => initThumbEvents());
  runOpt('history', () => cleanBadLocalHistory());
  runOpt('lazy', () => initLazyList());
  runOpt('prewarm', () => prewarmTopContinueWatching());
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initPage);
else initPage();
}

export const MEDIA_PLAYER_APP_VERSION = '2';

export function getMediaPlayerAppJs() {
  return '(' + mediaPlayerClientMain.toString() + ')(window.__HF_BOOT__ || {});\n';
}
