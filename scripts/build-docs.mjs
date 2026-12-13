import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, relative, basename, dirname, extname } from 'node:path';
import { marked } from 'marked';

const root = resolve(import.meta.dirname, '..');
const docsDir = resolve(root, 'docs');
const output = resolve(root, 'docs-site', 'index.html');
const webOutput = resolve(root, 'apps', 'web', 'public', 'docs', 'index.html');
const required = Array.from({ length: 11 }, (_, n) => `${String(n).padStart(2, '0')}_`);
const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const slug = (s) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

async function scan(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? scan(resolve(dir, entry.name))
        : Promise.resolve(entry.name.endsWith('.md') ? [resolve(dir, entry.name)] : []),
    ),
  );
  return nested.flat();
}

const files = (await scan(docsDir)).sort((a, b) => {
  const x = relative(docsDir, a).replaceAll('\\', '/');
  const y = relative(docsDir, b).replaceAll('\\', '/');
  if (x === 'README.md') return -1;
  if (y === 'README.md') return 1;
  return x.localeCompare(y, 'en', { numeric: true });
});
const fileIds = new Map(
  files.map((file) => [file, `doc-${slug(relative(docsDir, file).replaceAll('\\', '/'))}`]),
);
if (!files.length) throw new Error('docs/ has no Markdown files');
for (const prefix of required)
  if (!files.some((file) => basename(file).startsWith(prefix)))
    throw new Error(`Missing required docs/${prefix}*.md`);
if (!files.some((file) => relative(docsDir, file) === 'README.md'))
  throw new Error('Missing docs/README.md');
marked.setOptions({ gfm: true, breaks: false });

const docs = [];
for (const file of files) {
  const path = relative(docsDir, file).replaceAll('\\', '/');
  let source;
  try {
    source = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }
  const id = `doc-${slug(path)}`;
  let html = marked.parse(source);
  html = html.replace(
    /href="#([^"]+)"/g,
    (_match, fragment) => `href="#${id}-${slug(decodeURIComponent(fragment))}"`,
  );
  const headings = [];
  const headingCounts = new Map();
  html = html.replace(/<h([1-6])>([\s\S]*?)<\/h\1>/g, (_match, level, inner) => {
    const title = inner.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&');
    const base = slug(title) || 'section';
    const count = (headingCounts.get(base) || 0) + 1;
    headingCounts.set(base, count);
    const anchor = `${id}-${base}${count > 1 ? `-${count}` : ''}`;
    headings.push({ anchor, level: Number(level), title });
    return `<h${level} id="${anchor}"><a class="heading-link" href="#${anchor}" aria-label="Liên kết đến ${escapeHtml(title)}">#</a>${inner}</h${level}>`;
  });
  html = html
    .replace(/<table>/g, '<div class="table-scroll"><table>')
    .replace(/<\/table>/g, '</table></div>');
  html = html.replace(/href="([^"#]+\.md)(?:#([^"]+))?"/g, (match, target, fragment) => {
    let destination = resolve(dirname(file), decodeURIComponent(target));
    if (!fileIds.has(destination))
      destination = resolve(docsDir, decodeURIComponent(target).replace(/^docs\//, ''));
    const destinationId = fileIds.get(destination);
    return destinationId
      ? `href="#${destinationId}${fragment ? `-${slug(decodeURIComponent(fragment))}` : ''}"`
      : match;
  });
  const title = headings[0]?.title || basename(file, extname(file));
  const number = basename(file).match(/^(\d\d)_/)?.[1];
  const group =
    path === 'README.md'
      ? 'Project Overview'
      : number === '00'
        ? 'Original Requirements'
        : ['01', '02', '03', '04', '05'].includes(number)
          ? 'Team Assignment'
          : number === '08'
            ? 'Front-end Guidelines'
            : number === '09'
              ? 'Technical Decisions'
              : number === '06'
                ? 'Team Rules'
                : ['07', '10'].includes(number)
                  ? 'Requirement & Evidence Matrix'
                  : 'Tài liệu khác';
  docs.push({
    id,
    path,
    title,
    group,
    headings,
    html,
    search: `${title} ${source}`.toLocaleLowerCase('vi-VN'),
  });
}

const navigation = [...new Set(docs.map((doc) => doc.group))]
  .map(
    (group) =>
      `<section class="nav-group"><h2>${escapeHtml(group)}</h2>${docs
        .filter((doc) => doc.group === group)
        .map(
          (doc) =>
            `<a href="#${doc.id}" data-doc="${doc.id}" title="${escapeHtml(doc.path)}"><span class="nav-dot"></span><span>${escapeHtml(doc.title)}</span></a>`,
        )
        .join('')}</section>`,
  )
  .join('');
const articles = docs
  .map(
    (doc, index) =>
      `<article class="document" id="${doc.id}" data-path="${escapeHtml(doc.path)}" ${index ? 'hidden' : ''}><div class="eyebrow"><span class="eyebrow-dot"></span> TÀI LIỆU NHÓM <span class="separator">/</span> ${escapeHtml(doc.path)}</div><header class="doc-header"><div><span class="doc-index">${String(index + 1).padStart(2, '0')} / ${String(docs.length).padStart(2, '0')}</span><h1>${escapeHtml(doc.title)}</h1></div><span class="status">Đã đồng bộ</span></header><div class="markdown">${doc.html}</div><footer class="doc-footer">Nguồn: <code>docs/${escapeHtml(doc.path)}</code> · Nội dung được tạo tự động từ Markdown.</footer></article>`,
  )
  .join('');
const searchIndex = JSON.stringify(
  docs.map(({ id, path, title, search, headings }) => ({ id, path, title, search, headings })),
).replace(/</g, '\\u003c');

const css = `
  :root{font-family:Inter,ui-sans-serif,system-ui,sans-serif;color-scheme:light;--bg:#f5f7fb;--surface:#fff;--ink:#14213d;--muted:#5f6b83;--line:#e2e7f0;--brand:#3458d4;--brand-soft:#edf1ff;--code:#f0f3f8;--shadow:0 12px 36px rgba(28,46,83,.08)}
  [data-theme=dark]{color-scheme:dark;--bg:#101626;--surface:#192136;--ink:#ecf1fb;--muted:#a8b5cd;--line:#303b55;--brand:#91a8ff;--brand-soft:#263457;--code:#111b2d;--shadow:0 12px 36px rgba(0,0,0,.18)}
  *{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--ink)}a{color:var(--brand)}button,input{font:inherit}button{cursor:pointer}.layout{display:grid;grid-template-columns:290px minmax(0,1fr) 230px;min-height:100vh}.sidebar{height:100vh;overflow:auto;position:sticky;top:0;background:var(--surface);border-right:1px solid var(--line);padding:26px 18px}.brand{display:flex;align-items:center;gap:12px;padding:0 10px 25px;text-decoration:none;color:var(--ink);font-size:19px;font-weight:800;letter-spacing:-.03em}.brand-mark{display:grid;place-items:center;background:var(--brand);color:#fff;width:35px;height:35px;border-radius:10px;font-size:18px}.brand small{display:block;font-size:10px;letter-spacing:.15em;color:var(--muted);font-weight:700;margin-top:1px}.nav-group{margin:13px 0 21px}.nav-group h2{color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.13em;padding:0 12px;margin:0 0 8px}.nav-group a{display:flex;align-items:flex-start;gap:10px;text-decoration:none;color:var(--muted);border-radius:9px;padding:9px 11px;font-size:12px;line-height:1.45}.nav-group a:hover,.nav-group a.active{background:var(--brand-soft);color:var(--brand)}.nav-dot{width:6px;height:6px;border:1px solid currentColor;border-radius:50%;margin-top:5px;flex:none}.nav-group a.active .nav-dot{background:currentColor}.main{min-width:0}.toolbar{height:72px;border-bottom:1px solid var(--line);background:var(--surface);display:flex;align-items:center;gap:14px;padding:0 38px;position:sticky;top:0;z-index:3}.menu-button{display:none}.search-wrap{position:relative;flex:1;max-width:520px}.search-wrap input{width:100%;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:10px;padding:11px 14px 11px 38px;outline:none}.search-wrap input:focus{border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-soft)}.search-icon{position:absolute;top:11px;left:14px;color:var(--muted)}.toolbar-meta{margin-left:auto;white-space:nowrap;color:var(--muted);font-size:12px}.icon-button{border:1px solid var(--line);background:var(--surface);color:var(--ink);padding:9px 12px;border-radius:9px}.content{max-width:1050px;margin:auto;padding:42px 52px 100px}.document{min-width:0}.document[hidden]{display:none}.eyebrow{display:flex;gap:9px;align-items:center;font-size:11px;font-weight:700;letter-spacing:.09em;color:var(--brand);text-transform:uppercase}.eyebrow-dot{width:7px;height:7px;background:var(--brand);border-radius:50%}.separator{color:var(--line)}.doc-header{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin:15px 0 30px;padding-bottom:27px;border-bottom:1px solid var(--line)}.doc-index{font-size:12px;color:var(--muted);font-weight:700}.doc-header h1{font-size:clamp(28px,3vw,42px);line-height:1.13;letter-spacing:-.04em;margin:8px 0 0;overflow-wrap:anywhere}.status{display:inline-flex;white-space:nowrap;border:1px solid #acd5be;background:#ebf8ef;color:#277548;padding:6px 10px;border-radius:100px;font-size:11px;font-weight:700}.markdown{font-size:15px;line-height:1.76;overflow-wrap:anywhere}.markdown>*:first-child{margin-top:0}.markdown h1,.markdown h2,.markdown h3,.markdown h4,.markdown h5,.markdown h6{letter-spacing:-.025em;line-height:1.3;scroll-margin-top:90px}.markdown h1{font-size:30px}.markdown h2{font-size:24px;margin-top:42px;border-bottom:1px solid var(--line);padding-bottom:10px}.markdown h3{font-size:19px;margin-top:30px}.markdown h4{font-size:16px;margin-top:25px}.heading-link{font-size:.7em;text-decoration:none;opacity:0;margin-right:8px}.markdown h1:hover .heading-link,.markdown h2:hover .heading-link,.markdown h3:hover .heading-link,.markdown h4:hover .heading-link,.markdown h5:hover .heading-link,.markdown h6:hover .heading-link{opacity:.7}.markdown p,.markdown li{color:var(--ink)}.markdown blockquote{border-left:3px solid var(--brand);background:var(--brand-soft);margin:20px 0;padding:8px 18px;border-radius:0 8px 8px 0}.markdown pre{background:var(--code);border:1px solid var(--line);border-radius:12px;padding:18px;overflow:auto;position:relative;font-size:13px;line-height:1.55}.markdown pre code{background:none;border:0;padding:0}.markdown code{background:var(--code);border:1px solid var(--line);border-radius:4px;padding:2px 5px;font-size:.9em}.copy-code{position:absolute;right:8px;top:8px;border:1px solid var(--line);background:var(--surface);color:var(--muted);border-radius:6px;padding:4px 8px;font-size:11px}.table-scroll{overflow:auto;margin:22px 0;border:1px solid var(--line);border-radius:10px}.markdown table{border-collapse:collapse;width:100%;min-width:570px;font-size:13px;line-height:1.5}.markdown th,.markdown td{padding:10px 13px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}.markdown th{background:var(--code)}.markdown tr:last-child td{border-bottom:0}.markdown ul,.markdown ol{padding-left:25px}.markdown input[type=checkbox]{accent-color:var(--brand)}.doc-footer{border-top:1px solid var(--line);margin-top:60px;padding-top:18px;color:var(--muted);font-size:12px}.toc{position:sticky;top:72px;align-self:start;max-height:calc(100vh - 72px);overflow:auto;padding:38px 20px 30px 0}.toc h2{font-size:11px;color:var(--muted);letter-spacing:.12em;text-transform:uppercase}.toc a{display:block;text-decoration:none;color:var(--muted);font-size:12px;line-height:1.5;padding:6px 0 6px 10px;border-left:2px solid var(--line)}.toc a:hover,.toc a.active{color:var(--brand);border-color:var(--brand)}.toc a.indent{padding-left:22px}.toc-empty{color:var(--muted);font-size:12px}.search-results{position:absolute;top:50px;left:0;right:0;background:var(--surface);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow);max-height:390px;overflow:auto;display:none;z-index:7}.search-results.open{display:block}.search-results button{display:block;width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--line);padding:11px 14px;color:var(--ink)}.search-results button:hover{background:var(--brand-soft)}.search-results small{display:block;color:var(--muted);margin-top:3px}.search-empty{padding:16px;color:var(--muted);font-size:13px}.back-top{position:fixed;right:22px;bottom:20px;z-index:5}.backdrop{display:none}
  @media(max-width:1180px){.layout{grid-template-columns:270px minmax(0,1fr)}.toc{display:none}}@media(max-width:760px){.layout{display:block}.sidebar{position:fixed;top:0;left:0;width:min(320px,88vw);z-index:10;transform:translateX(-100%);transition:transform .2s;box-shadow:var(--shadow)}.sidebar.open{transform:translateX(0)}.backdrop.open{display:block;position:fixed;inset:0;background:#0009;z-index:9}.toolbar{padding:0 16px;height:64px}.menu-button{display:inline-block}.toolbar-meta{display:none}.content{padding:28px 18px 90px}.status{display:none}.doc-header{margin-bottom:22px}.markdown{font-size:14px}.markdown h2{font-size:21px}}
  @media print{.sidebar,.toolbar,.toc,.back-top,.backdrop,.copy-code{display:none!important}.layout{display:block}.content{max-width:none;padding:0}.document{display:block!important;break-after:page}.document:not(:first-child){padding-top:20px}body{background:white;color:black}.markdown pre,.table-scroll{break-inside:avoid}}
`;

const script = `
  const docs = ${searchIndex};
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  function savedTheme(){ try { return localStorage.getItem('cinebook-docs-theme'); } catch { return null; } }
  const theme = savedTheme() || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  function closeDrawer(){ $('#sidebar').classList.remove('open'); $('#backdrop').classList.remove('open'); }
  function updateActiveHeading(){ const visible=$('.document:not([hidden])'); if(!visible) return; const headings=$$("#"+visible.id+" h1[id], #"+visible.id+" h2[id], #"+visible.id+" h3[id]"); const current=headings.filter((heading)=>heading.getBoundingClientRect().top<=130).at(-1); $$('#toc-list a').forEach((link)=>link.classList.toggle('active', !!current && link.hash==='#'+current.id)); }
  function showDoc(id, heading){
    const doc = docs.find((item) => item.id === id) || docs[0];
    $$('.document').forEach((article) => article.hidden = article.id !== doc.id);
    $$('.nav-group a').forEach((link) => link.classList.toggle('active', link.dataset.doc === doc.id));
    $('#toc-list').innerHTML = doc.headings.length ? doc.headings.filter((h) => h.level <= 3).map((h) => '<a class="'+(h.level===3?'indent':'')+'" href="#'+h.anchor+'">'+escapeHtml(h.title)+'</a>').join('') : '<p class="toc-empty">Không có mục lục.</p>';
    $('#doc-count').textContent = docs.length + ' tài liệu';
    document.title = doc.title + ' · Cinebook Docs';
    closeDrawer();
    requestAnimationFrame(() => { heading ? document.getElementById(heading)?.scrollIntoView() : window.scrollTo(0,0); updateActiveHeading(); });
  }
  function escapeHtml(value){ return String(value).replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[char])); }
  function route(){ const hash = decodeURIComponent(location.hash.slice(1)); const doc = docs.find((item) => hash === item.id || item.headings.some((h) => h.anchor === hash)); showDoc(doc?.id || docs[0].id, hash !== doc?.id ? hash : null); }
  addEventListener('hashchange', route); addEventListener('scroll', updateActiveHeading, {passive:true}); route();
  $('#menu-button').onclick = () => { $('#sidebar').classList.add('open'); $('#backdrop').classList.add('open'); };
  $('#backdrop').onclick = closeDrawer;
  $('#theme-button').onclick = () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next; try { localStorage.setItem('cinebook-docs-theme', next); } catch { /* local file still supports this session */ } };
  $('#back-top').onclick = () => window.scrollTo({top:0,behavior:'smooth'});
  $$('.markdown pre').forEach((pre) => { const button=document.createElement('button'); button.className='copy-code'; button.textContent='Sao chép'; button.onclick=async()=>{ try { await navigator.clipboard.writeText(pre.querySelector('code')?.textContent||''); button.textContent='Đã sao chép'; } catch { button.textContent='Không thể sao chép'; } setTimeout(()=>button.textContent='Sao chép',1500) };pre.append(button); });
  $('#search').addEventListener('input', (event) => { const term=event.target.value.trim().toLocaleLowerCase('vi-VN'); const matches=term ? docs.filter((doc)=>doc.search.includes(term)).slice(0,20) : []; $('#search-results').innerHTML=term ? (matches.length ? matches.map((doc)=>'<button type="button" data-id="'+doc.id+'">'+escapeHtml(doc.title)+'<small>'+escapeHtml(doc.path)+'</small></button>').join('') : '<div class="search-empty">Không tìm thấy tài liệu.</div>') : ''; $('#search-results').classList.toggle('open', !!term); });
  $('#search-results').addEventListener('click', (event) => { const button=event.target.closest('button[data-id]'); if (!button) return; location.hash=button.dataset.id; $('#search').value=''; $('#search-results').classList.remove('open'); });
  $('#search').addEventListener('keydown', (event) => { if (event.key === 'Escape') { $('#search').value=''; $('#search-results').classList.remove('open'); } if (event.key === 'Enter') $('#search-results button')?.click(); });
  document.addEventListener('click', (event) => { if (!event.target.closest('.search-wrap')) $('#search-results').classList.remove('open'); });
`;

const page = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Cinebook Docs</title><style>${css}</style></head><body><div class="backdrop" id="backdrop"></div><div class="layout"><aside class="sidebar" id="sidebar" aria-label="Danh sách tài liệu"><a href="#${docs[0].id}" class="brand"><span class="brand-mark">C</span><span>Cinebook<small>PROJECT DOCS</small></span></a><nav>${navigation}</nav></aside><div class="main"><header class="toolbar"><button id="menu-button" class="icon-button menu-button" aria-label="Mở menu">☰</button><div class="search-wrap"><span class="search-icon">⌕</span><input id="search" type="search" placeholder="Tìm trong toàn bộ tài liệu..." aria-label="Tìm tài liệu" autocomplete="off"><div id="search-results" class="search-results" role="listbox"></div></div><span id="doc-count" class="toolbar-meta">${docs.length} tài liệu</span><button id="theme-button" class="icon-button" aria-label="Đổi giao diện sáng tối">◐</button></header><div class="content">${articles}</div></div><aside class="toc" aria-label="Mục lục"><h2>TRONG TÀI LIỆU NÀY</h2><nav id="toc-list"></nav></aside></div><button id="back-top" class="icon-button back-top" aria-label="Về đầu trang">↑</button><script>${script}</script></body></html>`;

if (process.argv.includes('--check')) {
  const existing = await readFile(output, 'utf8').catch(() => '');
  if (existing !== page) throw new Error('docs-site/index.html is stale; run npm run docs:build');
  const webCopy = await readFile(webOutput, 'utf8').catch(() => '');
  if (webCopy !== page) throw new Error('Web documentation copy is stale; run npm run docs:build');
} else {
  await mkdir(dirname(output), { recursive: true });
  await mkdir(dirname(webOutput), { recursive: true });
  await writeFile(output, page, 'utf8');
  await writeFile(webOutput, page, 'utf8');
}
console.log(`Documentation: ${docs.length} Markdown files processed; ${relative(root, output)}`);
