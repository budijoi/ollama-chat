/* ==========================================================================
   Ollama Chat — application logic
   ========================================================================== */
(() => {
  'use strict';

  /* ------------------------------ helpers ------------------------------ */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const LS = {
    settings: 'ollama-chat.settings.v1',
    active: 'ollama-chat.active.v1',
    model: 'ollama-chat.model.v1',
    geminiModel: 'ollama-chat.gemini-model.v1',
    provider: 'ollama-chat.provider.v1',
  };

  const DEFAULT_SETTINGS = { system: '', temperature: 0.7, stream: true, theme: 'auto', lang: 'id' };
  const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
  const MAX_CONTEXT_CHARS = 160000;

  const BLOCKED_EXT = new Set([
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif',
    'avif', 'ico', 'psd', 'raw', 'cr2', 'nef',
    'mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'wma', 'aiff',
    'mid', 'midi', 'amr',
    'mp4', 'm4v', 'mkv', 'webm', 'avi', 'mov', 'wmv', 'flv', 'mpeg', 'mpg',
    '3gp', 'mts', 'ogv',
  ]);

  const state = {
    sessions: [],
    activeId: null,
    models: [],
    status: null,
    statusLoading: false,
    lastStatusFetch: 0,
    system: null,
    systemLoading: false,
    streaming: false,
    abortCtrl: null,
    streamSessionId: null,
    attachments: [],
    settings: loadSettings(),
    renamingId: null,
    modelQuery: '',
    gemini: {
      configured: false,
      source: null,
      keyPreview: '',
      models: [],
      error: null,
      loading: false,
      lastFetch: 0,
    },
    pull: {
      active: false,
      model: '',
      status: '',
      pct: null,
      error: '',
    },
  };

  const saveTimers = new Map();

  /* ------------------------------- icons ------------------------------- */
  const ICON = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg>',
    pencil: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
    info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/><circle cx="12" cy="12" r="3"/></svg>',
    code: '<svg viewBox="0 0 24 24"><path d="M16 18l6-6-6-6M8 6l-6 6 6 6"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    download: '<svg viewBox="0 0 24 24"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    list: '<svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    logo: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="10.5"/><circle cx="16" cy="16" r="3"/></svg>',
  };

  const LOGO = ICON.logo;

  /* ------------------------------ utilities ---------------------------- */
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function uid() {
    if (window.crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '');
    return 's' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  function fmtNum(n) {
    const value = Number(n) || 0;
    return value.toLocaleString('id-ID');
  }

  function fmtBytes(n) {
    const value = Number(n) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1024 * 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB';
    return (value / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function fmtTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  }

  function fmtDate(ts) {
    const d = new Date(Number(ts) || Date.now());
    return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function formatModelName(name) {
    return String(name || '').replace(/:latest$/, '');
  }

  function loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS.settings) || '{}');
      return { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try { localStorage.setItem(LS.settings, JSON.stringify(state.settings)); } catch { /* ignore */ }
  }

  /* ---------------------------- bahasa jawaban -------------------------- */
  const LANG_META = {
    id: { label: 'Indonesia', title: 'Jawaban bahasa Indonesia' },
    en: { label: 'English', title: 'Answers in English' },
  };

  const FLAGS = {
    id: '<svg viewBox="0 0 24 16" aria-hidden="true">' +
        '<rect width="24" height="16" fill="#ffffff"/>' +
        '<rect width="24" height="8" fill="#e11d2e"/></svg>',
    en: '<svg viewBox="0 0 24 16" aria-hidden="true">' +
        '<rect width="24" height="16" fill="#012169"/>' +
        '<path d="M0 0l24 16M24 0L0 16" stroke="#ffffff" stroke-width="3.2"/>' +
        '<path d="M0 0l24 16M24 0L0 16" stroke="#c8102e" stroke-width="1.3"/>' +
        '<path d="M12 0v16M0 8h24" stroke="#ffffff" stroke-width="5"/>' +
        '<path d="M12 0v16M0 8h24" stroke="#c8102e" stroke-width="2.6"/></svg>',
  };

  function initLanguageSwitches() {
    $$('[data-lang-switch]').forEach((box) => {
      box.innerHTML = Object.entries(LANG_META).map(([code, meta]) =>
        `<button type="button" class="lang-btn" data-lang="${code}" title="${meta.title}" aria-label="${meta.title}" aria-pressed="false">${FLAGS[code]}</button>`
      ).join('');
      box.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lang]');
        if (btn) setLanguage(btn.dataset.lang);
      });
    });
    applyLanguage();
  }

  function applyLanguage() {
    const lang = state.settings.lang === 'en' ? 'en' : 'id';
    $$('.lang-btn').forEach((btn) => {
      const on = btn.dataset.lang === lang;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const label = $('#langValue');
    if (label) label.textContent = LANG_META[lang].label;
  }

  function setLanguage(lang) {
    if (lang !== 'id' && lang !== 'en') return;
    if (state.settings.lang === lang) return;
    state.settings.lang = lang;
    saveSettings();
    applyLanguage();
    toast(
      lang === 'en'
        ? 'Jawaban akan ditulis dalam bahasa Inggris.'
        : 'Jawaban akan ditulis dalam bahasa Indonesia.',
      'ok',
      2200,
    );
  }

  function languageInstruction() {
    return state.settings.lang === 'en'
      ? 'Always write your answers in English, even if the user writes in another language.'
      : 'Selalu tulis jawaban dalam bahasa Indonesia yang natural, meskipun pertanyaan pengguna memakai bahasa lain.';
  }

  function fileInstruction() {
    if (state.settings.lang === 'en') {
      return [
        'If the user asks you to create or convert a document, file, or code file (Word/docx, PDF, Excel/xlsx, CSV, TXT, Markdown, HTML, JS, CSS, Python, etc.), never say you cannot create files. Instead:',
        '- Put the entire file content in exactly ONE fenced code block whose info string is "file:FILENAME.ext" (never "text" or empty).',
        '- Example:',
        '```file:report.docx',
        '# Report Title',
        'Document content...',
        '```',
        '- Use simple Markdown inside the block: headings (#), lists (-), tables (| a | b |).',
        '- Use .docx for Word, .xlsx for Excel, .pdf for PDF, .csv for CSV, .txt for plain text.',
        '- For code files (.html, .js, .css, .py, .ts, .java, .sql, .sh, .json, .xml, .svg, etc.), use the same "file:NAME.ext" block with the correct extension and put the RAW code inside (no Markdown formatting inside).',
        '- For HTML files, output a complete standalone page (<!DOCTYPE html> ... </html>) so it can be previewed directly in a browser.',
        '- At most 3 files per reply. Do not write fake download links; the app creates the files automatically.',
      ].join('\n');
    }
    return [
      'Jika pengguna meminta dibuatkan atau dikonversi menjadi file/dokumen atau file kode (Word/docx, PDF, Excel/xlsx, CSV, TXT, Markdown, HTML, JS, CSS, Python, dll.), jangan menolak dan jangan bilang tidak bisa membuat file. Sebagai gantinya:',
      '- Tulis seluruh isi file di dalam SATU blok kode berpagar dengan info string "file:NAMA_FILE.ext" (bukan "text" atau kosong).',
      '- Contoh:',
      '```file:laporan.docx',
      '# Judul Laporan',
      'Isi dokumen...',
      '```',
      '- Gunakan Markdown sederhana di dalam blok: judul (#), daftar (-), tabel (| kolom |).',
      '- Gunakan ekstensi .docx untuk Word, .xlsx untuk Excel, .pdf untuk PDF, .csv untuk CSV, .txt untuk teks biasa.',
      '- Untuk file kode (.html, .js, .css, .py, .ts, .java, .sql, .sh, .json, .xml, .svg, dll.), gunakan blok "file:NAMA.ext" yang sama dengan ekstensi yang benar dan tulis kode MENTAH di dalamnya (tanpa format Markdown).',
      '- Untuk file HTML, tulis halaman lengkap yang berdiri sendiri (<!DOCTYPE html> ... </html>) agar bisa langsung dipratinjau di browser.',
      '- Maksimal 3 file per balasan. Jangan menulis tautan unduhan palsu; aplikasi membuat filenya otomatis.',
    ].join('\n');
  }

  function activeSession() {
    return state.sessions.find((s) => s.id === state.activeId) || null;
  }

  function sessionProvider(session) {
    return session?.provider === 'gemini' ? 'gemini' : 'ollama';
  }

  function currentProvider() {
    return sessionProvider(activeSession());
  }

  function geminiDisplayName(model) {
    const found = state.gemini.models.find((m) => m.name === model);
    return found?.displayName || formatModelName(model);
  }

  function modelDisplayName(model, provider = currentProvider()) {
    if (!model) return '';
    return provider === 'gemini' ? geminiDisplayName(model) : formatModelName(model);
  }

  function effectiveModel(session) {
    const provider = sessionProvider(session);
    const storageKey = provider === 'gemini' ? LS.geminiModel : LS.model;
    let available;
    if (provider === 'gemini') {
      available = state.gemini.models.map((m) => m.name).filter(Boolean);
    } else {
      const chatModels = state.models.filter((m) =>
        !m.capabilities?.length || m.capabilities.includes('completion'));
      available = (chatModels.length ? chatModels : state.models).map((m) => m.name).filter(Boolean);
    }
    const stored = localStorage.getItem(storageKey);
    const candidates = [session?.model, stored, available[0]];
    for (const candidate of candidates) {
      if (!candidate) continue;
      if (available.length === 0 || available.includes(candidate)) return candidate;
    }
    return session?.model || stored || '';
  }

  function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function slugify(text) {
    return String(text || 'percakapan')
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'percakapan';
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Disalin ke clipboard.', 'ok', 1800);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Disalin ke clipboard.', 'ok', 1800); }
      catch { toast('Gagal menyalin.', 'err'); }
      ta.remove();
    }
  }

  /* ------------------------------- toast ------------------------------- */
  function toast(message, type = 'ok', ms = 3600) {
    const box = $('#toasts');
    const icon = type === 'err' ? ICON.alert : type === 'warn' ? ICON.info : ICON.check;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = icon + '<div>' + escapeHtml(message) + '</div>';
    box.appendChild(el);
    while (box.children.length > 4) box.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 230);
    }, ms);
  }

  /* --------------------------- confirm dialog -------------------------- */
  function confirmDialog({ title, message, confirmText = 'Hapus', cancelText = 'Batal', danger = true }) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-backdrop';
      overlay.style.zIndex = '160';
      overlay.innerHTML = `
        <div class="modal" style="width:min(410px,100%)" role="dialog" aria-modal="true">
          <div class="modal-head"><h2>${escapeHtml(title)}</h2></div>
          <div class="modal-body" style="gap:0">
            <p style="margin:0;color:var(--muted);font-size:13px;line-height:1.65">${escapeHtml(message)}</p>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn-ghost" data-cancel>${escapeHtml(cancelText)}</button>
            <button type="button" class="${danger ? 'btn-danger' : 'btn-primary'}" data-confirm>${escapeHtml(confirmText)}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);

      const done = (value) => {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
        resolve(value);
      };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', onKey);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) return done(false);
        if (e.target.closest('[data-cancel]')) return done(false);
        if (e.target.closest('[data-confirm]')) return done(true);
      });
      requestAnimationFrame(() => overlay.querySelector('[data-confirm]')?.focus());
    });
  }

  /* ----------------------------- markdown ------------------------------ */
  const MD_PLACEHOLDER = '\u0000CB';

  function inlineFormat(raw) {
    const codes = [];
    let text = escapeHtml(raw);
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
      codes.push(code);
      return `\u0001IC${codes.length - 1}\u0001`;
    });
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    text = text.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    text = text.replace(/(^|[^_\w])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
    text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    text = text.replace(/\u0001IC(\d+)\u0001/g, (_, i) => `<code>${escapeHtml(codes[Number(i)] ?? '')}</code>`);
    return text;
  }

  function codeBlockHtml(block) {
    const lang = (block.lang || '').trim().split(/\s+/)[0] || 'kode';
    const isHtml = ['html', 'htm', 'xhtml'].includes(lang.toLowerCase());
    return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(lang)}</span>` +
      `<span class="code-actions">` +
      (isHtml ? `<button type="button" class="copy-code" data-code-action="preview">${ICON.eye}<span>Pratinjau</span></button>` : '') +
      `<button type="button" class="copy-code" data-code-action="download">${ICON.download}<span>Unduh</span></button>` +
      `<button type="button" class="copy-code">${ICON.copy}<span>Salin</span></button></span></div>` +
      `<pre><code>${escapeHtml(block.code)}</code></pre></div>`;
  }

  function renderMarkdown(source) {
    if (!source) return '';
    let text = String(source).replace(/\r\n/g, '\n');

    const fenceCount = (text.match(/^```/gm) || []).length;
    if (fenceCount % 2 === 1) text += '\n```';

    const blocks = [];
    text = text.replace(/^```([^\n`]*)\n?([\s\S]*?)^```[ \t]*$/gm, (_, info, code) => {
      blocks.push({ lang: (info || '').trim(), code: code.replace(/\n$/, '') });
      return `\n${MD_PLACEHOLDER}${blocks.length - 1}\u0000\n`;
    });

    const lines = text.split('\n');
    const out = [];
    let i = 0;

    const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
    const isBlockStart = (line) =>
      !line.trim() ||
      /^#{1,6}\s+/.test(line) ||
      /^\s*>/.test(line) ||
      /^\s*([-*+])\s+/.test(line) ||
      /^\s*\d+[.)]\s+/.test(line) ||
      /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
      line.trim().startsWith(MD_PLACEHOLDER);

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      const codeMatch = line.trim().match(/^\u0000CB(\d+)\u0000$/);
      if (codeMatch) {
        out.push(codeBlockHtml(blocks[Number(codeMatch[1])] || { code: '' }));
        i++;
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const level = heading[1].length;
        out.push(`<h${level}>${inlineFormat(heading[2].trim())}</h${level}>`);
        i++;
        continue;
      }

      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      if (/^\s*>/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const inner = quoteLines
          .map((l) => inlineFormat(l))
          .join('<br>');
        out.push(`<blockquote>${inner}</blockquote>`);
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const splitRow = (row) => {
          let r = row.trim();
          if (r.startsWith('|')) r = r.slice(1);
          if (r.endsWith('|')) r = r.slice(0, -1);
          return r.split('|').map((c) => c.trim());
        };
        const headers = splitRow(line);
        const align = splitRow(lines[i + 1]).map((c) => {
          const l = c.startsWith(':');
          const r = c.endsWith(':');
          if (l && r) return 'center';
          if (r) return 'right';
          if (l) return 'left';
          return '';
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        const headHtml = headers.map((h, k) =>
          `<th${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inlineFormat(h)}</th>`).join('');
        const bodyHtml = rows.map((row) =>
          '<tr>' + headers.map((_, k) =>
            `<td${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inlineFormat(row[k] || '')}</td>`).join('') + '</tr>'
        ).join('');
        out.push(`<div class="table-wrap"><table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
        continue;
      }

      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (m) {
            items.push({
              indent: m[1].replace(/\t/g, '    ').length,
              ordered: /\d/.test(m[2]),
              text: m[3],
            });
            i++;
            continue;
          }
          if (!lines[i].trim()) {
            let j = i + 1;
            while (j < lines.length && !lines[j].trim()) j++;
            if (j < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[j])) { i = j; continue; }
            break;
          }
          if (items.length && /^\s{2,}\S/.test(lines[i])) {
            items[items.length - 1].text += '\n' + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        const base = items.length ? items[0].indent : 0;
        const root = { type: items[0]?.ordered ? 'ol' : 'ul', children: [] };
        const stack = [{ indent: base, node: root }];
        for (const item of items) {
          while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) stack.pop();
          if (item.indent > stack[stack.length - 1].indent) {
            const parent = stack[stack.length - 1];
            const last = parent.node.children[parent.node.children.length - 1];
            if (!last) continue;
            last.sub = { type: item.ordered ? 'ol' : 'ul', children: [] };
            stack.push({ indent: item.indent, node: last.sub });
          } else if (item.ordered !== (stack[stack.length - 1].node.type === 'ol') &&
                     stack.length > 1) {
            // tipe list berubah pada kedalaman yang sama: tetap gunakan wadah saat ini
          }
          stack[stack.length - 1].node.children.push({ text: item.text, sub: null });
        }
        const renderList = (node) => {
          let html = `<${node.type}>`;
          for (const li of node.children) {
            const content = inlineFormat(li.text).replace(/\n/g, '<br>');
            html += `<li>${content}${li.sub ? renderList(li.sub) : ''}</li>`;
          }
          return html + `</${node.type}>`;
        };
        out.push(renderList(root));
        continue;
      }

      const para = [];
      while (i < lines.length && !isBlockStart(lines[i])) {
        para.push(lines[i]);
        i++;
      }
      if (!para.length) { i++; continue; }
      out.push(`<p>${inlineFormat(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
    }

    return out.join('\n');
  }

  /* ------------------------------ sessions ----------------------------- */
  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    const messages = Array.isArray(raw.messages)
      ? raw.messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
        .map((m) => ({
          role: m.role,
          content: String(m.content || ''),
          ts: Number(m.ts) || Date.now(),
          attachments: Array.isArray(m.attachments)
            ? m.attachments.filter((a) => a && a.name).map((a) => ({
              name: String(a.name),
              text: String(a.text || ''),
              chars: Number(a.chars) || String(a.text || '').length,
              kind: a.kind || '',
              bytes: Number(a.bytes) || 0,
            }))
            : undefined,
          stats: m.stats && typeof m.stats === 'object' ? m.stats : undefined,
          thinking: typeof m.thinking === 'string' && m.thinking ? m.thinking : undefined,
          error: typeof m.error === 'string' && m.error ? m.error : undefined,
          errorHint: typeof m.errorHint === 'string' ? m.errorHint : undefined,
          stopped: !!m.stopped,
          model: m.model || undefined,
        }))
      : [];
    return {
      id: String(raw.id),
      title: String(raw.title || 'Percakapan baru'),
      model: String(raw.model || ''),
      provider: raw.provider === 'gemini' ? 'gemini' : 'ollama',
      messages,
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || Date.now(),
    };
  }

  function createSession({ focus = true } = {}) {
    const provider = localStorage.getItem(LS.provider) === 'gemini' ? 'gemini' : 'ollama';
    const session = {
      id: uid(),
      title: 'Percakapan baru',
      model: effectiveModel({ provider }),
      provider,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    state.sessions.unshift(session);
    state.activeId = session.id;
    try { localStorage.setItem(LS.active, session.id); } catch { /* ignore */ }
    state.attachments = [];
    renderAttachments();
    renderSessions();
    renderChat();
    updateTopbar();
    saveSession(session);
    closeNav();
    if (focus) input.focus();
    return session;
  }

  function selectSession(id) {
    if (state.activeId === id) { closeNav(); return; }
    state.activeId = id;
    try { localStorage.setItem(LS.active, id); } catch { /* ignore */ }
    state.renamingId = null;
    state.attachments = [];
    renderAttachments();
    renderSessions();
    renderChat({ scroll: true });
    updateTopbar();
    closeNav();
    input.focus();
  }

  async function deleteSession(id) {
    const session = state.sessions.find((s) => s.id === id);
    if (!session) return;
    const ok = await confirmDialog({
      title: 'Hapus percakapan?',
      message: `"${session.title}" akan dihapus permanen dari riwayat.`,
      confirmText: 'Hapus',
    });
    if (!ok) return;
    state.sessions = state.sessions.filter((s) => s.id !== id);
    try {
      await fetch('/api/sessions/' + encodeURIComponent(id), { method: 'DELETE' });
    } catch { /* ignore */ }
    if (state.activeId === id) {
      const next = sortedSessions()[0];
      if (next) {
        state.activeId = next.id;
        localStorage.setItem(LS.active, next.id);
      } else {
        state.activeId = null;
        createSession();
      }
    }
    renderSessions();
    renderChat({ scroll: true });
    updateTopbar();
    toast('Percakapan dihapus.', 'ok', 2200);
  }

  function startRename(id) {
    state.renamingId = id;
    renderSessions();
    requestAnimationFrame(() => {
      const box = sessionList.querySelector(`.session-item[data-id="${CSS.escape(id)}"] .rename-input`);
      if (!box) return;
      box.focus();
      box.select();
      let committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        const value = box.value.trim();
        const session = state.sessions.find((s) => s.id === id);
        if (session && value && value !== session.title) {
          session.title = value.slice(0, 120);
          session.updatedAt = Date.now();
          saveSession(session);
        }
        state.renamingId = null;
        renderSessions();
      };
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { committed = true; state.renamingId = null; renderSessions(); }
      });
      box.addEventListener('blur', commit);
    });
  }

  function sortedSessions() {
    return [...state.sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function groupFor(ts) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = 86400000;
    if (ts >= today) return 'Hari ini';
    if (ts >= today - day) return 'Kemarin';
    if (ts >= today - 7 * day) return '7 hari terakhir';
    if (ts >= today - 30 * day) return '30 hari terakhir';
    return 'Lebih lama';
  }

  const GROUP_ORDER = ['Hari ini', 'Kemarin', '7 hari terakhir', '30 hari terakhir', 'Lebih lama'];

  function renderSessions() {
    const query = ($('#searchSessions').value || '').trim().toLowerCase();
    const filtered = sortedSessions().filter((s) => {
      if (!query) return true;
      if (s.title.toLowerCase().includes(query)) return true;
      return s.messages.some((m) => (m.content || '').toLowerCase().includes(query));
    });

    if (!filtered.length) {
      sessionList.innerHTML = query
        ? '<div class="no-sessions">Tidak ada percakapan yang cocok.</div>'
        : '<div class="no-sessions">Belum ada percakapan.<br>Mulai dengan mengirim pesan.</div>';
      return;
    }

    const groups = new Map();
    for (const session of filtered) {
      const label = groupFor(session.updatedAt);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(session);
    }

    const parts = [];
    for (const label of GROUP_ORDER) {
      const items = groups.get(label);
      if (!items) continue;
      parts.push(`<div class="session-group"><div class="group-label">${label}</div>`);
      for (const session of items) {
        const active = session.id === state.activeId;
        const renaming = session.id === state.renamingId;
        const provider = sessionProvider(session);
        const modelLabel = session.model
          ? (provider === 'gemini' ? 'Gemini · ' + modelDisplayName(session.model, provider) : formatModelName(session.model))
          : 'tanpa model';
        const meta = [modelLabel, fmtTime(session.updatedAt)].join(' · ');
        const titleHtml = renaming
          ? `<input class="rename-input" value="${escapeHtml(session.title)}" maxlength="120" spellcheck="false">`
          : `<span class="session-title">${escapeHtml(session.title)}</span>`;
        parts.push(`
          <div class="session-item${active ? ' active' : ''}" data-id="${escapeHtml(session.id)}">
            <button type="button" class="session-main" title="${escapeHtml(session.title)}">
              ${titleHtml}
              <span class="session-meta">${escapeHtml(meta)}</span>
            </button>
            <div class="session-actions">
              <button type="button" data-action="rename" title="Ubah nama" aria-label="Ubah nama">${ICON.pencil}</button>
              <button type="button" data-action="delete" title="Hapus" aria-label="Hapus">${ICON.trash}</button>
            </div>
          </div>`);
      }
      parts.push('</div>');
    }
    sessionList.innerHTML = parts.join('');
  }

  /* ---------------------------- persistence ---------------------------- */
  function stripMessage(m) {
    return m;
  }

  async function saveSession(session) {
    if (!session) return;
    saveTimers.delete(session.id);
    try {
      const res = await fetch('/api/sessions/' + encodeURIComponent(session.id), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: session.title,
          model: session.model,
          provider: sessionProvider(session),
          messages: session.messages.map(stripMessage),
          createdAt: session.createdAt,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'HTTP ' + res.status);
      }
    } catch (err) {
      console.warn('[save]', err);
    }
  }

  function scheduleSave(session, delay = 500) {
    if (!session) return;
    clearTimeout(saveTimers.get(session.id));
    saveTimers.set(session.id, setTimeout(() => saveSession(session), delay));
  }

  /* ------------------------------ status ------------------------------- */
  async function loadStatus({ toastResult = false } = {}) {
    if (state.statusLoading) return;
    state.statusLoading = true;
    const refreshSvg = $('#refreshModelsBtn svg');
    refreshSvg?.classList.add('spin');
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.status = data;
      state.models = Array.isArray(data.models) ? data.models : [];
      state.lastStatusFetch = Date.now();
      renderStatus();
      renderModelMenu();
      updateTopbar();
      syncEmptySession();
      setOffline(!data.online, data.error || '');
      if (toastResult) {
        toast(
          data.online
            ? `${state.models.length} model terdeteksi.`
            : 'Ollama tidak terdeteksi.',
          data.online ? 'ok' : 'err',
        );
      }
    } catch (err) {
      state.status = { online: false, error: err.message, version: null, models: [] };
      state.models = [];
      renderStatus();
      renderModelMenu();
      updateTopbar();
      setOffline(true, err.message);
      if (toastResult) toast('Gagal menghubungi server Ollama.', 'err');
    } finally {
      state.statusLoading = false;
      refreshSvg?.classList.remove('spin');
    }
  }

  async function loadGeminiModels({ force = false, toastResult = false } = {}) {
    if (state.gemini.loading) return;
    state.gemini.loading = true;
    renderModelMenu();
    renderGeminiSettings();
    try {
      const res = await fetch('/api/gemini/models' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (data && typeof data.configured === 'boolean') {
        state.gemini.configured = data.configured;
        state.gemini.source = data.source || null;
        state.gemini.keyPreview = data.keyPreview || '';
        state.gemini.models = Array.isArray(data.models) ? data.models : [];
      }
      if (!res.ok) {
        throw new Error(data.error || 'Gemini HTTP ' + res.status);
      }
      state.gemini.error = data.error || null;
      if (toastResult) {
        toast(
          state.gemini.configured
            ? `Gemini terhubung · ${state.gemini.models.length} model tersedia.`
            : 'Belum ada API key Gemini. Tambahkan di Pengaturan.',
          state.gemini.configured ? 'ok' : 'warn',
        );
      }
    } catch (err) {
      state.gemini.error = err?.message || 'Gagal menghubungi Gemini.';
      if (toastResult) toast('Gemini: ' + state.gemini.error, 'err', 5000);
    } finally {
      state.gemini.loading = false;
      state.gemini.lastFetch = Date.now();
      renderModelMenu();
      renderGeminiSettings();
      renderStatus();
      syncOfflineBanner();
      updateTopbar();
      syncEmptySession();
    }
  }

  function applyGeminiData(data) {
    state.gemini.configured = !!data.configured;
    state.gemini.source = data.source || null;
    state.gemini.keyPreview = data.keyPreview || '';
    state.gemini.models = Array.isArray(data.models) ? data.models : [];
    state.gemini.error = data.error || null;
    state.gemini.lastFetch = Date.now();
  }

  /* --------------------------- metrik sistem --------------------------- */
  function setMeter(item, bar, fillPct, levelPct, warnAt, hotAt) {
    const fill = Math.max(0, Math.min(100, Number(fillPct) || 0));
    const level = Math.max(0, Math.min(100, Number(levelPct) || 0));
    bar.style.width = fill.toFixed(1) + '%';
    item.classList.toggle('warn', level >= warnAt && level < hotAt);
    item.classList.toggle('hot', level >= hotAt);
  }

  function formatGigabytes(bytes) {
    if (!bytes) return '–';
    return (bytes / (1024 ** 3)).toFixed(1) + ' GB';
  }

  function renderSystem() {
    const data = state.system;
    const box = $('#sysStats');
    if (!data) return;

    const cpu = data.cpu;
    const ram = data.ram || {};
    const temp = data.temp;
    if (cpu == null && ram.percent == null && temp == null) {
      box.hidden = true;
      return;
    }

    const tempItem = $('#sysTempItem');
    tempItem.hidden = temp == null;
    box.classList.toggle('two', temp == null);
    box.hidden = false;

    const cpuItem = $('#sysCpuItem');
    $('#sysCpu').textContent = cpu == null ? '–' : cpu.toFixed(0) + '%';
    setMeter(cpuItem, $('#sysCpuBar'), cpu, cpu, 70, 90);
    cpuItem.title = 'CPU ' + (cpu == null ? 'tidak tersedia' : cpu.toFixed(1) + '%') +
      (data.cores ? ` · ${data.cores} core` : '') +
      (Array.isArray(data.load) && data.load[0] != null
        ? ` · load ${Number(data.load[0]).toFixed(2)}`
        : '');

    const ramItem = $('#sysRamItem');
    $('#sysRam').textContent = ram.percent == null ? '–' : ram.percent.toFixed(0) + '%';
    setMeter(ramItem, $('#sysRamBar'), ram.percent, ram.percent, 80, 92);
    ramItem.title = ram.used == null
      ? 'RAM tidak tersedia'
      : `RAM ${formatGigabytes(ram.used)} / ${formatGigabytes(ram.total)} (${Number(ram.percent).toFixed(1)}%)`;

    if (temp != null) {
      const fill = ((temp - 30) / 70) * 100;
      $('#sysTemp').textContent = temp.toFixed(0) + '°C';
      setMeter(tempItem, $('#sysTempBar'), fill, fill, 70, 88);
      tempItem.title = `Suhu CPU ${temp.toFixed(1)}°C`;
    }
  }

  async function loadSystem() {
    if (state.systemLoading) return;
    state.systemLoading = true;
    try {
      const res = await fetch('/api/system', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.system = await res.json();
      renderSystem();
    } catch (err) {
      console.warn('[system]', err);
    } finally {
      state.systemLoading = false;
    }
  }

  function syncEmptySession() {
    const session = activeSession();
    if (!session || session.messages.length) return;
    let changed = false;
    if (!session.model && state.models.length) {
      session.model = effectiveModel(session);
      if (session.model) {
        saveSession(session);
        renderSessions();
        changed = true;
      }
    }
    if (changed || !session.model) renderChat();
    updateTopbar();
  }

  function syncOfflineBanner() {
    const banner = $('#offlineBanner');
    if (!banner) return;
    const title = $('#offlineTitle');
    const text = $('#offlineText');
    const retry = $('#retryOllamaBtn');
    const provider = currentProvider();

    if (provider === 'gemini') {
      const missing = !state.gemini.configured;
      banner.classList.toggle('hidden', !missing);
      if (!missing) { banner.title = ''; return; }
      title.textContent = 'Gemini belum terhubung.';
      text.innerHTML = 'Tambahkan API key Gemini di <b>Pengaturan</b> untuk memakai model cloud.';
      retry.textContent = 'Buka Pengaturan';
      retry.dataset.mode = 'settings';
      banner.title = state.gemini.error || '';
      return;
    }

    retry.dataset.mode = 'ollama';
    retry.textContent = 'Coba lagi';
    title.textContent = 'Ollama tidak terdeteksi.';
    text.innerHTML = 'Jalankan <code>ollama serve</code> lalu tekan Coba lagi.';
    const offline = !state.status || !state.status.online;
    banner.classList.toggle('hidden', !offline);
    banner.title = offline ? (state.status?.error || '') : '';
  }

  function setOffline() {
    syncOfflineBanner();
  }

  function renderStatus() {
    const chip = $('#ollamaStatus');
    const text = chip.querySelector('.status-text');
    const provider = currentProvider();
    chip.classList.remove('online', 'offline');
    chip.classList.toggle('gemini', provider === 'gemini');

    if (provider === 'gemini') {
      if (state.gemini.configured) {
        chip.classList.add('online');
        text.textContent = state.gemini.loading
          ? 'Memeriksa Gemini…'
          : `Gemini · ${state.gemini.models.length} model`;
        chip.title = state.gemini.error
          ? `Gemini: ${state.gemini.error}`
          : 'Gemini siap dipakai';
      } else {
        chip.classList.add('offline');
        text.textContent = 'Gemini · key belum diatur';
        chip.title = 'Tambahkan API key Gemini di Pengaturan';
      }
      return;
    }

    if (!state.status) {
      text.textContent = 'Memeriksa Ollama…';
      return;
    }
    if (state.status.online) {
      chip.classList.add('online');
      const count = state.models.length;
      text.textContent = `Ollama ${state.status.version ? 'v' + state.status.version : 'online'} · ${count} model`;
      chip.title = state.status.version ? `Ollama ${state.status.version}` : 'Ollama online';
    } else {
      chip.classList.add('offline');
      text.textContent = 'Ollama offline';
      chip.title = state.status.error || 'Tidak dapat terhubung';
    }
  }

  function updateTopbar() {
    const session = activeSession();
    const provider = sessionProvider(session);
    const model = effectiveModel(session);
    $('#modelName').textContent = model ? modelDisplayName(model, provider) : 'Pilih model';
    const dot = $('#modelDot');
    const offline = provider === 'gemini'
      ? !state.gemini.configured
      : (!state.status || !state.status.online);
    dot.classList.toggle('offline', offline);
    dot.classList.toggle('gemini', provider === 'gemini' && !offline);
    const selected = provider === 'gemini'
      ? state.gemini.models.find((m) => m.name === model)
      : state.models.find((m) => m.name === model);
    const meta = provider === 'gemini'
      ? (selected?.inputTokenLimit ? fmtNum(selected.inputTokenLimit) + ' token konteks' : 'model cloud')
      : (selected?.parameters || '');
    $('#modelBtn').title = model
      ? `${provider === 'gemini' ? 'Gemini' : 'Ollama'} · ${model}${meta ? ' · ' + meta : ''}`
      : 'Pilih model';
    renderStatus();
    syncOfflineBanner();
  }

  /* ------------------------------- models ------------------------------ */
  function modelItemHtml({ provider, name, label, meta, badges = [], selected = false }) {
    return `<button type="button" class="model-item${selected ? ' selected' : ''}" data-provider="${provider}" data-model="${escapeHtml(name)}">
      <span class="model-item-main">
        <span class="model-item-name">${escapeHtml(label || name)}${badges.join('')}</span>
        <span class="model-item-meta">${escapeHtml(meta || '')}</span>
      </span>
      <span class="model-check">${ICON.check}</span>
    </button>`;
  }

  function renderModelMenu() {
    const list = $('#modelList');
    const sub = $('#modelMenuSub');
    const foot = $('#modelFoot');
    if (!list) return;
    const session = activeSession();
    const provider = sessionProvider(session);
    const selected = effectiveModel(session);
    const query = state.modelQuery.trim().toLowerCase();
    const gemini = state.gemini;

    const ollamaModels = (state.models || []).filter((m) => {
      if (!query) return true;
      const hay = [m.name, m.family, m.parameters, m.quantization].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(query);
    });
    const geminiModels = (gemini.models || []).filter((m) => {
      if (!query) return true;
      const hay = [m.name, m.displayName, m.description].filter(Boolean).join(' ').toLowerCase();
      return hay.includes(query);
    });

    const ollamaCount = state.status?.online ? state.models.length : 0;
    const geminiPart = gemini.loading
      ? 'Memuat Gemini…'
      : gemini.configured
        ? `${gemini.models.length} Gemini`
        : 'Gemini belum diatur';
    sub.textContent = `${state.status?.online ? `${ollamaCount} Ollama` : 'Ollama offline'} · ${geminiPart}`;

    const parts = [];

    /* --- Gemini --- */
    parts.push(`<div class="model-group-label"><span>Google Gemini · cloud</span>
      <span class="model-group-count">${gemini.configured ? gemini.models.length : '—'}</span></div>`);
    if (!gemini.configured) {
      parts.push(`<button type="button" class="gemini-connect" data-open-gemini>
        <span class="gemini-mark">${ICON.spark}</span>
        <span class="gemini-copy">
          <strong>Hubungkan Gemini</strong>
          <span>Tambahkan API key di Pengaturan</span>
        </span>
        <span class="gemini-arrow">›</span>
      </button>`);
    } else if (gemini.loading && !geminiModels.length) {
      parts.push('<div class="model-empty compact">Memuat model Gemini…</div>');
    } else if (gemini.error) {
      parts.push(`<div class="model-empty compact">
        <span class="model-error-text">${escapeHtml(gemini.error)}</span><br>
        <button type="button" class="link-btn" data-retry-gemini>Coba lagi</button>
      </div>`);
    } else if (!geminiModels.length) {
      parts.push(`<div class="model-empty compact">${query ? 'Tidak ada model Gemini yang cocok.' : 'Belum ada model Gemini yang bisa dipakai.'}</div>`);
    } else {
      parts.push(geminiModels.map((m) => {
        const desc = String(m.description || '').replace(/\s+/g, ' ').trim();
        const meta = [
          desc ? (desc.length > 88 ? desc.slice(0, 85) + '…' : desc) : m.name,
          m.inputTokenLimit ? fmtNum(m.inputTokenLimit) + ' ctx' : '',
        ].filter(Boolean).join(' · ');
        return modelItemHtml({
          provider: 'gemini',
          name: m.name,
          label: m.displayName || m.name,
          meta,
          badges: ['<span class="model-badge cloud">cloud</span>'],
          selected: provider === 'gemini' && m.name === selected,
        });
      }).join(''));
    }

    /* --- Ollama --- */
    parts.push(`<div class="model-group-label"><span>Ollama · lokal</span>
      <span class="model-group-count">${state.status?.online ? state.models.length : '—'}</span></div>`);
    if (!state.status) {
      parts.push('<div class="model-empty compact">Menghubungi Ollama…</div>');
    } else if (!state.status.online) {
      parts.push('<div class="model-empty compact">Server Ollama tidak berjalan.<br><code>ollama serve</code></div>');
    } else if (!state.models.length) {
      parts.push('<div class="model-empty compact">Belum ada model terpasang.<br>Unduh model:<br><code>ollama pull llama3.2</code></div>');
    } else if (!ollamaModels.length) {
      parts.push(`<div class="model-empty compact">${query ? 'Tidak ada model Ollama yang cocok.' : 'Tidak ada model yang cocok.'}</div>`);
    } else {
      parts.push(ollamaModels.map((m) => {
        const meta = [
          m.parameters,
          m.quantization,
          m.size ? fmtBytes(m.size) : '',
          m.contextLength ? fmtNum(m.contextLength) + ' ctx' : '',
        ].filter(Boolean).join(' · ');
        const caps = new Set(m.capabilities || []);
        const badges = [];
        if (m.loaded) badges.push('<span class="model-badge live">aktif</span>');
        if (caps.has('vision')) badges.push('<span class="model-badge">vision</span>');
        if (caps.has('embedding') && !caps.has('completion')) badges.push('<span class="model-badge">embed</span>');
        return modelItemHtml({
          provider: 'ollama',
          name: m.name,
          label: m.name,
          meta: meta || m.family || 'model lokal',
          badges,
          selected: provider === 'ollama' && m.name === selected,
        });
      }).join(''));
    }

    list.innerHTML = parts.join('');

    if (foot) {
      const pull = state.pull;
      const sig = [provider, state.status?.online ? '1' : '0', pull.active ? '1' : '0', pull.error].join('|');
      if (foot.dataset.sig !== sig) {
        foot.dataset.sig = sig;
        if (provider === 'gemini') {
          foot.innerHTML = '<span>Gemini memakai API key pribadi Anda</span><button type="button" class="link-btn" data-open-gemini>Kelola key</button>';
        } else if (state.status?.online) {
          foot.innerHTML = pullFootHtml();
        } else {
          foot.innerHTML = '<span>Butuh model lain?</span><code>ollama pull nama-model</code>';
        }
      }
    }
  }

  function pullFootHtml() {
    const pull = state.pull;
    const disabled = pull.active ? 'disabled' : '';
    const statusText = pull.error
      ? escapeHtml(pull.error)
      : escapeHtml(pull.active ? pull.status || 'Mengunduh…' : '');
    return `
      <form class="pull-form" id="pullForm">
        <div class="pull-row">
          <input class="pull-input" id="pullInput" type="text" spellcheck="false" autocomplete="off"
            placeholder="Nama model, mis. llama3.2:1b" value="${escapeHtml(pull.model)}" ${disabled}>
          <button type="submit" class="btn-ghost pull-btn" id="pullBtn" ${disabled}>${pull.active ? 'Mengunduh…' : 'Unduh'}</button>
        </div>
        ${pull.active || pull.error ? `
        <div class="pull-status${pull.error ? ' err' : ''}" id="pullStatus">${statusText}</div>
        <div class="pull-bar" aria-hidden="true"><i id="pullBar" style="width:${pull.pct != null ? pull.pct + '%' : '0%'}"></i></div>` : ''}
      </form>`;
  }

  function updatePullDom() {
    const pull = state.pull;
    const statusEl = $('#pullStatus');
    if (statusEl) {
      statusEl.textContent = pull.error || pull.status || '';
      statusEl.classList.toggle('err', !!pull.error);
    }
    const bar = $('#pullBar');
    if (bar) bar.style.width = (pull.pct != null ? pull.pct : 0) + '%';
    const btn = $('#pullBtn');
    if (btn) {
      btn.disabled = pull.active;
      btn.textContent = pull.active ? 'Mengunduh…' : 'Unduh';
    }
    const input = $('#pullInput');
    if (input) input.disabled = pull.active;
  }

  async function pullModel() {
    const pull = state.pull;
    if (pull.active) return;
    const input = $('#pullInput');
    const name = (input?.value || pull.model || '').trim();
    if (!name || /\s/.test(name)) {
      toast('Ketik nama model yang valid, misalnya llama3.2:1b.', 'warn');
      input?.focus();
      return;
    }
    pull.active = true;
    pull.model = name;
    pull.status = 'Menghubungkan ke Ollama…';
    pull.pct = null;
    pull.error = '';
    renderModelMenu();
    try {
      const res = await fetch('/api/models/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'HTTP ' + res.status);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let serverError = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          let evt;
          try { evt = JSON.parse(line); } catch { continue; }
          if (evt.error) { serverError = String(evt.error); break; }
          if (evt.status) pull.status = String(evt.status);
          if (typeof evt.total === 'number' && evt.total > 0 && typeof evt.completed === 'number') {
            pull.pct = Math.min(100, Math.round((evt.completed / evt.total) * 100));
          }
          updatePullDom();
        }
        if (serverError) break;
      }
      if (serverError) throw new Error(serverError);
      pull.status = 'Selesai';
      pull.pct = 100;
      updatePullDom();
      toast('Model ' + name + ' berhasil diunduh.', 'ok', 4000);
      pull.active = false;
      pull.model = '';
      pull.status = '';
      pull.pct = null;
      loadStatus();
    } catch (err) {
      pull.error = err?.message || 'Gagal mengunduh model.';
      toast('Gagal mengunduh model: ' + pull.error, 'err', 6000);
    } finally {
      pull.active = false;
      renderModelMenu();
    }
  }

  function openModelMenu() {
    $('#modelMenu').classList.add('open');
    $('#modelBtn').setAttribute('aria-expanded', 'true');
    if (Date.now() - state.lastStatusFetch > 15000 && !state.statusLoading) loadStatus();
    if (state.gemini.configured && Date.now() - state.gemini.lastFetch > 60000 && !state.gemini.loading) {
      loadGeminiModels();
    }
  }

  function closeModelMenu() {
    $('#modelMenu').classList.remove('open');
    $('#modelBtn').setAttribute('aria-expanded', 'false');
  }

  function pickModel(provider, name) {
    if (!name) return;
    const isGemini = provider === 'gemini';
    const session = activeSession();
    if (session) {
      session.provider = isGemini ? 'gemini' : 'ollama';
      session.model = name;
      saveSession(session);
    }
    try {
      localStorage.setItem(isGemini ? LS.geminiModel : LS.model, name);
      localStorage.setItem(LS.provider, isGemini ? 'gemini' : 'ollama');
    } catch { /* ignore */ }
    closeModelMenu();
    updateTopbar();
    renderModelMenu();
    renderStatus();
    syncOfflineBanner();
    renderSessions();
    toast((isGemini ? 'Gemini: ' : 'Model: ') + modelDisplayName(name, isGemini ? 'gemini' : 'ollama'), 'ok', 1800);
  }

  /* ------------------------------- chat UI ----------------------------- */
  function emptyStateHtml() {
    const model = effectiveModel(activeSession());
    return `
      <div class="empty-state">
        <div class="empty-logo">${LOGO}</div>
        <h1>Halo! Ada yang bisa <span class="grad">dibantu?</span></h1>
        <p>Tanyakan apa saja, lampirkan dokumen, atau mulai dengan ide di bawah ini.</p>
        <div class="suggestions">
          <button type="button" class="suggestion" data-prompt="Jelaskan cara kerja HTTP/2 secara sederhana, lengkap dengan contohnya.">
            ${ICON.spark}<span><b>Jelaskan konsep</b>HTTP/2 secara sederhana</span>
          </button>
          <button type="button" class="suggestion" data-prompt="Ringkas dokumen yang saya lampirkan menjadi poin-poin utama, lalu sebutkan kesimpulannya.">
            ${ICON.list}<span><b>Ringkas dokumen</b>Poin utama dari file lampiran</span>
          </button>
          <button type="button" class="suggestion" data-prompt="Buatkan fungsi Python untuk membaca file CSV, menghitung rata-rata setiap kolom angka, dan menampilkan hasilnya.">
            ${ICON.code}<span><b>Tulis kode</b>Fungsi Python pengolah CSV</span>
          </button>
          <button type="button" class="suggestion" data-prompt="Buatkan laporan Word (.docx) berisi ringkasan progres proyek mingguan, lengkap dengan tabel status dan rencana minggu depan.">
            ${ICON.pen}<span><b>Buat dokumen</b>Laporan Word siap diunduh</span>
          </button>
        </div>
        <p class="empty-model">${model ? 'Model aktif: <b>' + escapeHtml(model) + '</b>' : 'Pilih model di atas untuk mulai.'}</p>
      </div>`;
  }

  function filesHtml(attachments) {    if (!attachments?.length) return '';
    return '<div class="msg-files">' + attachments.map((a, i) => `
      <button type="button" class="file-chip" data-action="preview-file" data-file-index="${i}" title="Lihat teks yang diekstrak">
        ${ICON.file}
        <span class="fc-name">${escapeHtml(a.name)}</span>
        <span class="fc-size">${fmtNum(a.chars)} kar.</span>
      </button>`).join('') + '</div>';
  }

  /* ------------------------ dokumen dari balasan AI --------------------- */
  const FILE_BLOCK_RE = /(^|\n)[ \t]*(`{3,}|~{3,})[ \t]*file:[ \t]*([^\s`]+)[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*\2[ \t]*(?=\r?\n|$)/g;
  const DOC_KINDS = {
    docx: 'Word', doc: 'Word', pdf: 'PDF', xlsx: 'Excel', xls: 'Excel',
    csv: 'CSV', txt: 'Teks', md: 'Markdown', json: 'JSON',
    html: 'HTML', htm: 'HTML', xhtml: 'HTML',
    js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
    css: 'CSS', xml: 'XML', svg: 'SVG',
    py: 'Python', ts: 'TypeScript', tsx: 'TSX', jsx: 'JSX',
    java: 'Java', c: 'C', h: 'Header', cpp: 'C++', cc: 'C++', cxx: 'C++', hpp: 'Header',
    cs: 'C#', go: 'Go', rs: 'Rust', rb: 'Ruby', php: 'PHP',
    swift: 'Swift', kt: 'Kotlin', kts: 'Kotlin', dart: 'Dart',
    vue: 'Vue', svelte: 'Svelte', sql: 'SQL',
    sh: 'Shell', bash: 'Shell', zsh: 'Shell',
    yaml: 'YAML', yml: 'YAML', toml: 'TOML', ini: 'INI',
    lua: 'Lua', pl: 'Perl', r: 'R', jl: 'Julia', hs: 'Haskell',
    ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', clj: 'Clojure',
    scala: 'Scala', groovy: 'Groovy', ps1: 'PowerShell', tex: 'TeX',
  };

  /* Bahasa blok kode -> { ext, nama file bawaan, mime } untuk tombol Unduh. */
  const CODE_LANG = {
    html: { ext: 'html', name: 'index.html', mime: 'text/html;charset=utf-8' },
    htm: { ext: 'html', name: 'index.html', mime: 'text/html;charset=utf-8' },
    xhtml: { ext: 'html', name: 'index.html', mime: 'text/html;charset=utf-8' },
    js: { ext: 'js', name: 'script.js', mime: 'application/javascript;charset=utf-8' },
    javascript: { ext: 'js', name: 'script.js', mime: 'application/javascript;charset=utf-8' },
    mjs: { ext: 'mjs', name: 'script.mjs', mime: 'application/javascript;charset=utf-8' },
    cjs: { ext: 'cjs', name: 'script.cjs', mime: 'application/javascript;charset=utf-8' },
    css: { ext: 'css', name: 'style.css', mime: 'text/css;charset=utf-8' },
    py: { ext: 'py', name: 'main.py', mime: 'text/x-python;charset=utf-8' },
    python: { ext: 'py', name: 'main.py', mime: 'text/x-python;charset=utf-8' },
    python3: { ext: 'py', name: 'main.py', mime: 'text/x-python;charset=utf-8' },
    ts: { ext: 'ts', name: 'script.ts', mime: 'text/typescript;charset=utf-8' },
    typescript: { ext: 'ts', name: 'script.ts', mime: 'text/typescript;charset=utf-8' },
    tsx: { ext: 'tsx', name: 'App.tsx', mime: 'text/typescript;charset=utf-8' },
    jsx: { ext: 'jsx', name: 'App.jsx', mime: 'application/javascript;charset=utf-8' },
    json: { ext: 'json', name: 'data.json', mime: 'application/json;charset=utf-8' },
    xml: { ext: 'xml', name: 'data.xml', mime: 'application/xml;charset=utf-8' },
    svg: { ext: 'svg', name: 'image.svg', mime: 'image/svg+xml;charset=utf-8' },
    java: { ext: 'java', name: 'Main.java', mime: 'text/plain;charset=utf-8' },
    c: { ext: 'c', name: 'main.c', mime: 'text/plain;charset=utf-8' },
    h: { ext: 'h', name: 'kepala.h', mime: 'text/plain;charset=utf-8' },
    cpp: { ext: 'cpp', name: 'main.cpp', mime: 'text/plain;charset=utf-8' },
    'c++': { ext: 'cpp', name: 'main.cpp', mime: 'text/plain;charset=utf-8' },
    cc: { ext: 'cpp', name: 'main.cpp', mime: 'text/plain;charset=utf-8' },
    cxx: { ext: 'cpp', name: 'main.cpp', mime: 'text/plain;charset=utf-8' },
    hpp: { ext: 'hpp', name: 'kepala.hpp', mime: 'text/plain;charset=utf-8' },
    cs: { ext: 'cs', name: 'Program.cs', mime: 'text/plain;charset=utf-8' },
    'c#': { ext: 'cs', name: 'Program.cs', mime: 'text/plain;charset=utf-8' },
    csharp: { ext: 'cs', name: 'Program.cs', mime: 'text/plain;charset=utf-8' },
    go: { ext: 'go', name: 'main.go', mime: 'text/plain;charset=utf-8' },
    golang: { ext: 'go', name: 'main.go', mime: 'text/plain;charset=utf-8' },
    rs: { ext: 'rs', name: 'main.rs', mime: 'text/plain;charset=utf-8' },
    rust: { ext: 'rs', name: 'main.rs', mime: 'text/plain;charset=utf-8' },
    rb: { ext: 'rb', name: 'main.rb', mime: 'text/plain;charset=utf-8' },
    ruby: { ext: 'rb', name: 'main.rb', mime: 'text/plain;charset=utf-8' },
    php: { ext: 'php', name: 'index.php', mime: 'text/plain;charset=utf-8' },
    swift: { ext: 'swift', name: 'main.swift', mime: 'text/plain;charset=utf-8' },
    kt: { ext: 'kt', name: 'Main.kt', mime: 'text/plain;charset=utf-8' },
    kotlin: { ext: 'kt', name: 'Main.kt', mime: 'text/plain;charset=utf-8' },
    dart: { ext: 'dart', name: 'main.dart', mime: 'text/plain;charset=utf-8' },
    vue: { ext: 'vue', name: 'App.vue', mime: 'text/plain;charset=utf-8' },
    svelte: { ext: 'svelte', name: 'App.svelte', mime: 'text/plain;charset=utf-8' },
    sql: { ext: 'sql', name: 'query.sql', mime: 'text/plain;charset=utf-8' },
    sh: { ext: 'sh', name: 'script.sh', mime: 'text/plain;charset=utf-8' },
    bash: { ext: 'sh', name: 'script.sh', mime: 'text/plain;charset=utf-8' },
    zsh: { ext: 'sh', name: 'script.sh', mime: 'text/plain;charset=utf-8' },
    shell: { ext: 'sh', name: 'script.sh', mime: 'text/plain;charset=utf-8' },
    yaml: { ext: 'yaml', name: 'config.yaml', mime: 'text/plain;charset=utf-8' },
    yml: { ext: 'yml', name: 'config.yml', mime: 'text/plain;charset=utf-8' },
    toml: { ext: 'toml', name: 'config.toml', mime: 'text/plain;charset=utf-8' },
    ini: { ext: 'ini', name: 'config.ini', mime: 'text/plain;charset=utf-8' },
    lua: { ext: 'lua', name: 'script.lua', mime: 'text/plain;charset=utf-8' },
    pl: { ext: 'pl', name: 'script.pl', mime: 'text/plain;charset=utf-8' },
    perl: { ext: 'pl', name: 'script.pl', mime: 'text/plain;charset=utf-8' },
    r: { ext: 'r', name: 'script.R', mime: 'text/plain;charset=utf-8' },
    jl: { ext: 'jl', name: 'script.jl', mime: 'text/plain;charset=utf-8' },
    julia: { ext: 'jl', name: 'script.jl', mime: 'text/plain;charset=utf-8' },
    hs: { ext: 'hs', name: 'Main.hs', mime: 'text/plain;charset=utf-8' },
    haskell: { ext: 'hs', name: 'Main.hs', mime: 'text/plain;charset=utf-8' },
    ex: { ext: 'exs', name: 'main.exs', mime: 'text/plain;charset=utf-8' },
    exs: { ext: 'exs', name: 'main.exs', mime: 'text/plain;charset=utf-8' },
    elixir: { ext: 'exs', name: 'main.exs', mime: 'text/plain;charset=utf-8' },
    erl: { ext: 'erl', name: 'main.erl', mime: 'text/plain;charset=utf-8' },
    clj: { ext: 'clj', name: 'core.clj', mime: 'text/plain;charset=utf-8' },
    scala: { ext: 'scala', name: 'Main.scala', mime: 'text/plain;charset=utf-8' },
    md: { ext: 'md', name: 'dokumen.md', mime: 'text/markdown;charset=utf-8' },
    markdown: { ext: 'md', name: 'dokumen.md', mime: 'text/markdown;charset=utf-8' },
    txt: { ext: 'txt', name: 'catatan.txt', mime: 'text/plain;charset=utf-8' },
    text: { ext: 'txt', name: 'catatan.txt', mime: 'text/plain;charset=utf-8' },
    csv: { ext: 'csv', name: 'data.csv', mime: 'text/csv;charset=utf-8' },
  };
  const CODE_EXTS = new Set([
    'html', 'js', 'mjs', 'cjs', 'css', 'xml', 'svg', 'py', 'ts', 'tsx', 'jsx',
    'java', 'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'cs', 'go', 'rs', 'rb', 'php',
    'swift', 'kt', 'kts', 'dart', 'vue', 'svelte', 'sql', 'sh', 'bash', 'zsh',
    'yaml', 'yml', 'toml', 'ini', 'lua', 'pl', 'r', 'jl', 'hs', 'ex', 'exs',
    'erl', 'clj', 'scala', 'groovy', 'ps1', 'tex',
  ]);
  const EXT_ALIASES = {
    doc: 'docx', xls: 'xlsx', htm: 'html', xhtml: 'html',
    javascript: 'js', typescript: 'ts', python: 'py',
  };

  function codeFileForLang(lang) {
    const key = String(lang || '').trim().toLowerCase().split(/\s+/)[0];
    if (CODE_LANG[key]) return CODE_LANG[key];
    if (/^[a-z0-9][a-z0-9+#-]{0,11}$/.test(key)) {
      const ext = key.replace(/[^a-z0-9]/g, '').slice(0, 12) || 'txt';
      return { ext, name: 'kode.' + ext, mime: 'text/plain;charset=utf-8' };
    }
    return { ext: 'txt', name: 'catatan.txt', mime: 'text/plain;charset=utf-8' };
  }

  function htmlNameForCode(code) {
    const match = String(code || '').match(/<title[^>]*>([^<]+)<\/title>/i);
    const slug = match ? slugify(match[1]) : '';
    return slug && slug !== 'percakapan' ? slug.slice(0, 60) + '.html' : 'index.html';
  }

  function downloadCodeBlock(code, lang) {
    const info = codeFileForLang(lang);
    const name = info.ext === 'html' ? htmlNameForCode(code) : info.name;
    const text = String(code || '');
    const blob = new Blob([text.endsWith('\n') ? text : text + '\n'], { type: info.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(`Tersimpan sebagai ${name}.`, 'ok', 2200);
  }

  function contentSegments(content) {
    const src = String(content || '');
    const files = [];
    const parts = [];
    const re = new RegExp(FILE_BLOCK_RE.source, 'g');
    let last = 0;
    let match;

    while ((match = re.exec(src))) {
      const lead = match[1] ? match[1].length : 0;
      const start = match.index + lead;
      const end = match.index + match[0].length;
      const name = String(match[3]).replace(/^["']|["']$/g, '').trim();
      const body = match[4].replace(/^\n+|\n+$/g, '');
      if (!name || !body.trim() || files.length >= 3) continue;
      if (start > last) parts.push({ type: 'text', value: src.slice(last, start) });
      const index = files.length;
      files.push({ name, content: body });
      parts.push({ type: 'file', index });
      last = end;
    }
    if (last < src.length) parts.push({ type: 'text', value: src.slice(last) });
    return { parts, files };
  }

  /* Cadangan untuk model kecil yang menulis blok kode biasa, bukan "file:...". */
  function docRequest(userText) {
    const text = String(userText || '');
    if (!text) return null;
    const extPattern = '(?:docx?|pdf|xlsx?|csv|txt|md|json|html?|xhtml|mjs|cjs|js|css|tsx?|jsx|xml|svg|py|java|cpp|cc|cxx|hpp|cs|go|rs|rb|php|swift|kt|kts|dart|vue|svelte|sql|sh|bash|yaml|yml|toml|ini)';
    const explicit = new RegExp(
      `(dokumen|document|word|docx|pdf|excel|spreadsheet|xlsx|csv|txt|teks|markdown|html|htm|javascript|typescript|python|css|web|website|kode|code|script|skrip|program|halaman|\\.(${extPattern})\\b)`,
      'i',
    );
    const makes = /(buat|bikin|tulis|generate|create|ekspor|export|konversi|convert|jadikan|simpan|unduh|download|kirim)/i;
    if (!explicit.test(text) || !makes.test(text)) return null;

    let ext = null;
    const extMatch = text.match(new RegExp(`\\.(${extPattern})\\b`, 'i'));
    if (extMatch) {
      ext = EXT_ALIASES[extMatch[1].toLowerCase()] || extMatch[1].toLowerCase();
    } else if (/\bword\b/i.test(text)) ext = 'docx';
    else if (/\bpdf\b/i.test(text)) ext = 'pdf';
    else if (/\bexcel|spreadsheet\b/i.test(text)) ext = 'xlsx';
    else if (/\bcsv\b/i.test(text)) ext = 'csv';
    else if (/\bmarkdown\b/i.test(text)) ext = 'md';
    else if (/\bhtml\b|htm\b|website|halaman web|web page/i.test(text)) ext = 'html';
    else if (/\bjavascript\b/i.test(text)) ext = 'js';
    else if (/\btypescript\b/i.test(text)) ext = 'ts';
    else if (/\bcss\b/i.test(text)) ext = 'css';
    else if (/\bpython\b/i.test(text)) ext = 'py';
    else if (/\bjava\b/i.test(text)) ext = 'java';
    else if (/\bgolang\b|\bgo\b/i.test(text)) ext = 'go';
    else if (/\brust\b/i.test(text)) ext = 'rs';
    else if (/\bruby\b/i.test(text)) ext = 'rb';
    else if (/\bphp\b/i.test(text)) ext = 'php';
    else if (/\bswift\b/i.test(text)) ext = 'swift';
    else if (/\bkotlin\b/i.test(text)) ext = 'kt';
    else if (/\bdart\b/i.test(text)) ext = 'dart';
    else if (/\bvue\b/i.test(text)) ext = 'vue';
    else if (/\bsvelte\b/i.test(text)) ext = 'svelte';
    else if (/\bsql\b/i.test(text)) ext = 'sql';
    else if (/\bbash\b|\bshell\b/i.test(text)) ext = 'sh';
    else if (/\byaml\b/i.test(text)) ext = 'yaml';
    else if (/\btoml\b/i.test(text)) ext = 'toml';
    else if (/\bxml\b/i.test(text)) ext = 'xml';
    else if (/\bsvg\b/i.test(text)) ext = 'svg';
    else if (/\bjson\b/i.test(text)) ext = 'json';
    else ext = 'txt';

    const named = text.match(new RegExp(`(?:bernama|nama file|namafile|filename|named)\\s*["'“]?([^"'“”\\n]+?\\.${extPattern})\\b`, 'i'))
      || text.match(new RegExp(`["'“]([^"'“”\\n]+?\\.${extPattern})["'”]`, 'i'))
      || text.match(new RegExp(`\\bfile\\s+["'“]?([\\w()\\-]+\\.${extPattern})\\b`, 'i'))
      || text.match(new RegExp(`([A-Za-z0-9][\\w()\\-]*\\.${extPattern})\\b`, 'i'));
    let name = named ? named[1].trim() : '';
    if (name) {
      const rawOwn = name.split('.').pop().toLowerCase();
      const own = EXT_ALIASES[rawOwn] || rawOwn;
      if (own !== ext) name = name.slice(0, name.lastIndexOf('.')) + '.' + ext;
    }
    return { ext, name };
  }

  function fallbackFile(content, request) {
    const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
    let best = null;
    let match;
    while ((match = fenceRe.exec(String(content || '')))) {
      const body = match[2].replace(/\n+$/, '').trim();
      if (body.length < 40) continue;
      if (!best || body.length > best.body.length) {
        best = { body, lang: match[1].trim().toLowerCase() };
      }
    }

    // Model kadang lupa menutup pagar ``` — anggap sisa pesan sebagai isi file.
    if (!best) {
      const open = String(content || '').match(/(?:^|\n)[ \t]*```[^\n`]*\n([\s\S]+)$/);
      if (open) {
        const body = open[1].replace(/\n+$/, '').trim();
        if (body.length >= 40) best = { body, lang: '', unclosed: true };
      }
    }
    if (!best) return null;

    let name = request.name;
    if (!name) {
      if (request.ext === 'html') {
        name = htmlNameForCode(best.body);
      } else if (CODE_EXTS.has(request.ext)) {
        name = (CODE_LANG[request.ext] || {}).name || 'kode.' + request.ext;
      } else {
        let base = '';
        const heading = best.body.match(/^#{1,3}\s+(.+)$/m);
        if (heading) base = heading[1];
        if (!base) {
          const line = best.body.split('\n').map((l) => l.trim())
            .find((l) => l && !/^[|`#>\-]/.test(l)) || '';
          base = line.replace(/^\d+[.)]\s*/, '');
        }
        base = base.replace(/[*_`#>|]/g, '').replace(/[^\w\s-]/g, '').trim() || 'dokumen';
        name = base.slice(0, 60) + '.' + request.ext;
      }
    }
    return { file: { name, content: best.body } };
  }

  function stripDocFences(content, request) {
    // Untuk permintaan file kode, blok kode tetap ditampilkan (kartu file hanya tambahan).
    if (request && CODE_EXTS.has(request.ext)) return String(content || '');
    const out = String(content || '').replace(/```([^\n`]*)\n([\s\S]*?)```/g, (whole, info) => {
      const lang = String(info).trim().toLowerCase();
      return ['', 'text', 'txt', 'markdown', 'md'].includes(lang) ? '' : whole;
    });

    // Buang pagar ``` yatim (tanpa blok kode yang sah) dari keluaran model.
    const lines = out.split('\n');
    const kept = [];
    let inside = false;
    let openIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      const fence = lines[i].match(/^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/);
      if (!fence) {
        kept.push(lines[i]);
        continue;
      }
      if (inside) {
        inside = false;
        kept.push(lines[i]);
        continue;
      }
      const hasMore = lines.slice(i + 1).some((line) => line.trim());
      if (fence[2] || hasMore) {
        inside = true;
        openIndex = kept.length;
        kept.push(lines[i]);
      }
      // fence penutup yatim di akhir pesan: dibuang.
    }
    // Blok yang tidak pernah ditutup sudah dijadikan file: buang pagar + isinya.
    if (inside && openIndex >= 0) kept.length = openIndex;
    return kept.join('\n');
  }

  function filesForMessage(message, prevUserText) {
    const parsed = contentSegments(message?.content || '');
    if (parsed.files.length) return parsed.files;
    const request = docRequest(prevUserText);
    const fallback = request ? fallbackFile(message?.content, request) : null;
    return fallback ? [fallback.file] : [];
  }

  function docCardsHtml(files) {
    if (!files.length) return '';
    const cards = files.map((file, i) => {
      const ext = (file.name.split('.').pop() || 'txt').toLowerCase();
      const kind = DOC_KINDS[ext] || ext.toUpperCase();
      const size = fmtBytes(new Blob([file.content]).size);
      const name = escapeHtml(file.name);
      const previewBtn = ['html', 'htm', 'xhtml'].includes(ext)
        ? `<button type="button" class="doc-dl" data-preview-doc="${i}" title="Pratinjau HTML ${name}" aria-label="Pratinjau ${name}">${ICON.eye}</button>`
        : '';
      return `<div class="doc-card">
        <span class="doc-ext ext-${escapeHtml(ext)}">${escapeHtml(ext.toUpperCase().slice(0, 4))}</span>
        <span class="doc-meta">
          <span class="doc-name" title="${name}">${name}</span>
          <span class="doc-sub">${escapeHtml(kind)} · ${size}</span>
        </span>
        ${previewBtn}
        <button type="button" class="doc-dl" data-download="${i}" title="Unduh ${name}" aria-label="Unduh ${name}">
          <svg viewBox="0 0 24 24"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>
        </button>
      </div>`;
    }).join('');
    return `<div class="doc-list">${cards}</div>`;
  }

  async function downloadDocument(file, btn) {
    const previous = btn.innerHTML;
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      const res = await fetch('/api/export-doc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, content: file.content }),
      });
      if (!res.ok) {
        let info = {};
        try { info = await res.json(); } catch { /* ignore */ }
        throw new Error(info.error || 'HTTP ' + res.status);
      }
      const blob = await res.blob();
      let name = file.name;
      const header = res.headers.get('X-Filename');
      if (header) {
        try { name = decodeURIComponent(header); } catch { /* ignore */ }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast(`Dokumen ${name} siap diunduh.`, 'ok', 2200);
    } catch (err) {
      toast('Gagal membuat dokumen: ' + err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
      btn.innerHTML = previous;
    }
  }

  function thinkingHtml(text) {
    return `<details class="thinking-box"><summary>Proses berpikir</summary><div class="thinking-body">${escapeHtml(text)}</div></details>`;
  }

  function statsHtml(stats) {
    const parts = [];
    if (stats.evalCount) parts.push(fmtNum(stats.evalCount) + ' token');
    if (stats.durationMs) parts.push((stats.durationMs / 1000).toFixed(1) + ' dtk');
    if (stats.tokPerSec) parts.push(stats.tokPerSec.toFixed(1) + ' tok/dtk');
    if (stats.model) parts.push(formatModelName(stats.model));
    if (!parts.length) return '';
    return '<div class="msg-stats">' + parts.map((p) => `<span>${escapeHtml(p)}</span>`).join('') + '</div>';
  }

  function errorHtml(msg) {
    return `<div class="msg-error">
      <strong>Terjadi kesalahan</strong>
      <div>${escapeHtml(msg.error || 'Kesalahan tidak diketahui.')}</div>
      ${msg.errorHint ? `<div style="margin-top:6px;color:var(--muted)">${escapeHtml(msg.errorHint)}</div>` : ''}
      <div class="err-actions"><button type="button" class="btn-ghost" data-action="retry">Coba lagi</button></div>
    </div>`;
  }

  function actionsHtml(msg, idx, isUser, isLastAssistant) {
    const buttons = [];
    if (msg.content) {
      buttons.push(`<button type="button" data-action="copy-msg" title="Salin pesan">${ICON.copy}<span>Salin</span></button>`);
    }
    if (!isUser && isLastAssistant && !msg.pending) {
      buttons.push(`<button type="button" data-action="regenerate" title="Buat ulang jawaban">${ICON.refresh}<span>Ulangi</span></button>`);
    }
    return buttons.length ? `<div class="msg-actions">${buttons.join('')}</div>` : '';
  }

  function messageEl(msg, idx, isLastAssistant) {
    const isUser = msg.role === 'user';
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + (isUser ? 'user' : 'assistant');
    wrap.dataset.index = String(idx);

    let body = `<div class="msg-head">
      <span class="msg-author">${isUser ? 'Anda' : escapeHtml(msg.model ? formatModelName(msg.model) : 'Asisten')}</span>
      <span class="msg-time">${fmtTime(msg.ts)}</span>
    </div>`;

    if (isUser) {
      body += `<div class="msg-user-text">${escapeHtml(msg.content || '')}</div>`;
      body += filesHtml(msg.attachments);
    } else {
      if (msg.thinking) body += thinkingHtml(msg.thinking);
      if (msg.content) {
        const session = activeSession();
        const prev = session?.messages[idx - 1];
        const prevUser = prev?.role === 'user' ? prev.content : '';
        const request = docRequest(prevUser);
        let content = msg.content;
        let segment = contentSegments(content);
        let fallbackFiles = [];
        if (!segment.files.length && request) {
          const fallback = fallbackFile(content, request);
          if (fallback) {
            content = stripDocFences(content, request);
            segment = contentSegments(content);
            fallbackFiles = [fallback.file];
          }
        }
        for (const part of segment.parts) {
          if (part.type === 'file') {
            body += docCardsHtml([segment.files[part.index]]);
          } else if (part.value.trim()) {
            body += `<div class="md">${renderMarkdown(part.value.trim())}</div>`;
          }
        }
        if (fallbackFiles.length) body += docCardsHtml(fallbackFiles);
      }
      if (msg.error) body += errorHtml(msg);
      else if (!msg.content && !msg.pending) body += '<div class="md"><p style="color:var(--muted)"><em>Tidak ada konten.</em></p></div>';
      if (msg.pending) body += '<div class="typing"><i></i><i></i><i></i></div>';
      if (msg.stats) body += statsHtml(msg.stats);
      if (msg.stopped) body += '<div class="msg-stats"><span>Dihentikan oleh pengguna</span></div>';
    }

    body += actionsHtml(msg, idx, isUser, isLastAssistant);

    wrap.innerHTML = `<div class="avatar">${isUser ? 'A' : LOGO}</div><div class="msg-body">${body}</div>`;
    return wrap;
  }

  function renderChat({ scroll = false } = {}) {
    const session = activeSession();
    const scrollArea = $('#scrollArea');

    if (!session || !session.messages.length) {
      chat.innerHTML = emptyStateHtml();
      $('#scrollBottom').classList.remove('show');
      if (scroll) scrollArea.scrollTop = 0;
      return;
    }

    const lastAssistant = (() => {
      for (let i = session.messages.length - 1; i >= 0; i--) {
        if (session.messages[i].role === 'assistant') return i;
      }
      return -1;
    })();

    const frag = document.createDocumentFragment();
    session.messages.forEach((msg, idx) => {
      frag.appendChild(messageEl(msg, idx, idx === lastAssistant));
    });
    chat.innerHTML = '';
    chat.appendChild(frag);

    if (scroll) scrollToBottom(false);
    updateScrollButton();
  }

  function nearBottom(threshold = 130) {
    const el = $('#scrollArea');
    return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
  }

  function scrollToBottom(smooth = true) {
    const el = $('#scrollArea');
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    updateScrollButton();
  }

  function updateScrollButton() {
    const el = $('#scrollArea');
    const show = el.scrollHeight - el.scrollTop - el.clientHeight > 240;
    $('#scrollBottom').classList.toggle('show', show);
  }

  /* ----------------------------- attachments --------------------------- */
  function renderAttachments() {
    attachmentList.innerHTML = state.attachments.map((item) => {
      if (item.status === 'uploading') {
        return `<div class="attach-chip uploading" data-id="${escapeHtml(item.id)}">
          <span class="ac-icon"><span class="spinner"></span></span>
          <span class="ac-name">${escapeHtml(item.name)}</span>
          <span class="ac-meta">membaca…</span>
        </div>`;
      }
      const meta = item.chars ? fmtNum(item.chars) + ' kar.' : fmtBytes(item.bytes);
      return `<div class="attach-chip" data-id="${escapeHtml(item.id)}" title="${escapeHtml(item.name)}">
        <span class="ac-icon">${ICON.file}</span>
        <span class="ac-name">${escapeHtml(item.name)}</span>
        <span class="ac-meta">${meta}</span>
        <button type="button" data-remove="${escapeHtml(item.id)}" title="Hapus lampiran" aria-label="Hapus lampiran">${ICON.x}</button>
      </div>`;
    }).join('');
    updateSendState();
  }

  function isBlockedFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (BLOCKED_EXT.has(ext)) return 'Gambar, audio, dan video tidak didukung.';
    if (file.type.startsWith('image/') || file.type.startsWith('audio/') || file.type.startsWith('video/')) {
      return 'Gambar, audio, dan video tidak didukung.';
    }
    if (file.size > MAX_UPLOAD_BYTES) return `Ukuran file melebihi ${fmtBytes(MAX_UPLOAD_BYTES)}.`;
    if (!file.size) return 'File kosong.';
    return null;
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    for (const file of files) {
      const blocked = isBlockedFile(file);
      if (blocked) { toast(`${file.name}: ${blocked}`, 'err', 5000); continue; }

      const item = {
        id: uid(),
        name: file.name,
        bytes: file.size,
        status: 'uploading',
        kind: '',
        chars: 0,
        text: '',
      };
      state.attachments.push(item);
      renderAttachments();
      updateComposerHint();

      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Filename': encodeURIComponent(file.name),
          },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
        Object.assign(item, {
          status: 'ready',
          text: data.text || '',
          chars: data.chars || (data.text || '').length,
          kind: data.kind || '',
        });
        if (data.warning) toast(data.warning, 'warn', 6000);
        else toast(`${file.name} siap (${fmtNum(item.chars)} karakter).`, 'ok', 2400);
      } catch (err) {
        state.attachments = state.attachments.filter((a) => a.id !== item.id);
        toast(`${file.name}: ${err.message}`, 'err', 6000);
      }
      renderAttachments();
      updateComposerHint();
    }
    input.focus();
  }

  /* ----------------------------- composer ------------------------------ */
  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 220) + 'px';
  }

  function updateCharCount() {
    const n = input.value.length;
    $('#charCount').textContent = n ? `${fmtNum(n)} karakter` : '';
  }

  function updateSendState() {
    const uploading = state.attachments.some((a) => a.status === 'uploading');
    sendBtn.classList.toggle('stop', state.streaming);
    sendBtn.disabled = !state.streaming && uploading;
    sendBtn.title = state.streaming ? 'Hentikan' : 'Kirim';
    sendBtn.setAttribute('aria-label', state.streaming ? 'Hentikan' : 'Kirim');
  }

  function updateComposerHint() {
    const uploading = state.attachments.some((a) => a.status === 'uploading');
    if (state.streaming) $('#composerHint').textContent = 'Model sedang menjawab… klik tombol ■ untuk berhenti.';
    else if (uploading) $('#composerHint').textContent = 'Membaca file…';
    else $('#composerHint').textContent = 'Enter untuk kirim · Shift+Enter baris baru';
  }

  function deriveTitle(text, attachments) {
    let title = String(text || '').replace(/\s+/g, ' ').trim();
    if (!title && attachments?.length) title = attachments[0].name;
    if (!title) title = 'Percakapan baru';
    return title.length > 64 ? title.slice(0, 61) + '…' : title;
  }

  function buildApiMessages(session, upto) {
    const collected = [];
    for (let i = 0; i < upto; i++) {
      const msg = session.messages[i];
      if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
      let content = msg.content || '';
      if (msg.role === 'user' && msg.attachments?.length) {
        const docs = msg.attachments
          .filter((a) => a.text)
          .map((a) => `<dokumen nama="${a.name}">\n${a.text}\n</dokumen>`);
        if (docs.length) content = (content ? content + '\n\n' : '') + docs.join('\n\n');
      }
      if (!content.trim()) continue;
      collected.push({ role: msg.role, content });
    }

    let budget = MAX_CONTEXT_CHARS;
    const kept = [];
    for (let i = collected.length - 1; i >= 0; i--) {
      const item = collected[i];
      if (item.content.length > budget) {
        if (!kept.length) kept.push({ role: item.role, content: item.content.slice(-budget) });
        break;
      }
      kept.push(item);
      budget -= item.content.length;
    }
    return kept.reverse();
  }

  async function sendMessage() {
    const session = activeSession();
    if (!session) return;
    if (state.attachments.some((a) => a.status === 'uploading')) {
      toast('Tunggu sampai file selesai dibaca.', 'warn');
      return;
    }
    if (state.streaming) {
      toast('Tunggu jawaban sebelumnya selesai.', 'warn');
      return;
    }

    const text = input.value.trim();
    const attachments = state.attachments
      .filter((a) => a.status === 'ready')
      .map((a) => ({ name: a.name, text: a.text, chars: a.chars, kind: a.kind, bytes: a.bytes }));
    if (!text && !attachments.length) { input.focus(); return; }

    const provider = sessionProvider(session);
    const model = effectiveModel(session);
    if (provider === 'gemini' && !state.gemini.configured) {
      toast('Tambahkan API key Gemini di Pengaturan terlebih dahulu.', 'warn', 5000);
      openSettings();
      setTimeout(() => $('#geminiKey')?.focus(), 180);
      return;
    }
    if (!model) {
      if (provider === 'gemini') {
        toast('Model Gemini belum siap. Muat ulang daftar model Gemini.', 'warn', 5000);
        loadGeminiModels({ force: true, toastResult: true });
      } else {
        toast('Tidak ada model. Jalankan "ollama pull <nama-model>" lalu muat ulang.', 'err', 6000);
      }
      openModelMenu();
      return;
    }

    const totalChars = text.length + attachments.reduce((n, a) => n + (a.chars || 0), 0);
    if (totalChars > 240000) {
      toast(`Pesan terlalu besar (±${fmtNum(totalChars)} karakter). Hapus atau ringkas lampiran.`, 'err', 6000);
      return;
    }
    if (totalChars > 100000) {
      toast('Konteks cukup besar — model mungkin memotong bagian awal percakapan.', 'warn', 5000);
    }

    const userMsg = { role: 'user', content: text, ts: Date.now() };
    if (attachments.length) userMsg.attachments = attachments;
    session.messages.push(userMsg);
    if (!session.title || session.title === 'Percakapan baru') {
      session.title = deriveTitle(text, attachments);
    }
    session.model = model;
    session.provider = provider;
    session.updatedAt = Date.now();
    try {
      localStorage.setItem(provider === 'gemini' ? LS.geminiModel : LS.model, model);
      localStorage.setItem(LS.provider, provider);
    } catch { /* ignore */ }

    input.value = '';
    state.attachments = [];
    autoGrow();
    updateCharCount();
    renderAttachments();

    renderSessions();
    await saveSession(session);
    renderChat({ scroll: true });
    scrollToBottom(true);
    await runAssistant(session);
  }

  /* ------------------------------ streaming ---------------------------- */
  async function runAssistant(session) {
    if (state.streaming) return;
    const provider = sessionProvider(session);
    const model = effectiveModel(session);
    if (!model) return;

    const assistant = {
      role: 'assistant',
      content: '',
      thinking: '',
      ts: Date.now(),
      pending: true,
      model,
    };
    session.messages.push(assistant);
    session.updatedAt = Date.now();
    const index = session.messages.length - 1;

    state.streaming = true;
    state.streamSessionId = session.id;
    state.abortCtrl = new AbortController();
    updateSendState();
    updateComposerHint();
    renderSessions();
    renderChat({ scroll: true });
    scrollToBottom(true);

    const node = $(`.msg[data-index="${index}"]`);
    const mdEl = node?.querySelector('.md');
    let raf = null;
    let dirty = false;

    const paint = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        if (!dirty || !mdEl || !node?.isConnected) return;
        dirty = false;
        mdEl.innerHTML = renderMarkdown(assistant.content);
        node.querySelector('.typing')?.remove();
        if (nearBottom()) scrollToBottom(false);
      });
    };

    const paintThinking = () => {
      if (!assistant.thinking || !node?.isConnected) return;
      let box = node.querySelector('.thinking-box');
      if (!box) {
        box = document.createElement('details');
        box.className = 'thinking-box';
        box.open = true;
        box.innerHTML = '<summary>Proses berpikir</summary><div class="thinking-body"></div>';
        node.querySelector('.msg-head')?.insertAdjacentElement('afterend', box);
      }
      const body = box.querySelector('.thinking-body');
      if (body) body.textContent = assistant.thinking;
    };

    let payloadStats = null;

    const handleEvent = (data) => {
      if (!data || typeof data !== 'object') return;
      if (data.error) throw new Error(data.error);
      const msg = data.message || {};
      if (msg.content) {
        assistant.content += msg.content;
        dirty = true;
        if (state.settings.stream) paint();
      }
      if (msg.thinking) {
        assistant.thinking += msg.thinking;
        paintThinking();
      }
      if (data.done) {
        const evalCount = Number(data.eval_count) || 0;
        const evalDurationNs = Number(data.eval_duration) || 0;
        const totalDurationNs = Number(data.total_duration) || 0;
        payloadStats = {
          evalCount,
          durationMs: totalDurationNs ? totalDurationNs / 1e6 : 0,
          tokPerSec: evalCount && evalDurationNs ? evalCount / (evalDurationNs / 1e9) : 0,
          model: data.model || model,
        };
        assistant.stats = payloadStats;
        if (data.model) assistant.model = data.model;
      }
    };

    try {
      const payload = {
        model,
        messages: buildApiMessages(session, index),
        options: { temperature: Number(state.settings.temperature) || 0 },
        stream: true,
      };
      const systemParts = [];
      if (state.settings.system && state.settings.system.trim()) {
        systemParts.push(state.settings.system.trim());
      }
      systemParts.push(languageInstruction());
      systemParts.push(fileInstruction());
      payload.system = systemParts.join('\n\n');

      const endpoint = provider === 'gemini' ? '/api/gemini/chat' : '/api/chat';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: state.abortCtrl.signal,
      });

      if (!res.ok) {
        let info = {};
        try { info = await res.json(); } catch { /* ignore */ }
        const error = new Error(info.error || 'HTTP ' + res.status);
        error.hint = info.hint || '';
        throw error;
      }
      if (!res.body) throw new Error('Browser tidak mendukung streaming respons.');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let data;
          try { data = JSON.parse(line); } catch { continue; }
          handleEvent(data);
        }
      }

      if (buffer.trim()) {
        try { handleEvent(JSON.parse(buffer)); } catch { /* ignore */ }
      }

      if (!assistant.content) {
        if (!assistant.thinking) {
          assistant.error = 'Model tidak mengembalikan konten.';
          assistant.errorHint = provider === 'gemini'
            ? 'Coba model Gemini lain atau periksa kuota API key.'
            : 'Coba model lain atau periksa log Ollama.';
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        assistant.stopped = true;
      } else {
        assistant.error = err?.message || 'Gagal menghubungi model.';
        if (provider === 'gemini') {
          assistant.errorHint = err?.hint || 'Periksa API key Gemini dan koneksi internet.';
          if (/key|kredensial|401|403|invalid|unauthor/i.test(assistant.error)) {
            loadGeminiModels({ force: true });
          }
        } else {
          assistant.errorHint = err?.hint || 'Periksa apakah Ollama masih berjalan dan model tersedia.';
          if (/fetch|network|terhubung/i.test(assistant.error)) {
            assistant.errorHint = 'Jalankan "ollama serve" dan pastikan model sudah diunduh.';
            loadStatus();
          }
        }
      }
    } finally {
      delete assistant.pending;
      assistant.ts = assistant.ts || Date.now();
      state.streaming = false;
      state.abortCtrl = null;
      state.streamSessionId = null;
      session.updatedAt = Date.now();
      updateSendState();
      updateComposerHint();
      saveSession(session);
      renderSessions();

      if (state.activeId === session.id) {
        const stick = nearBottom();
        renderChat();
        if (stick) scrollToBottom(false);
      }
      updateTopbar();
    }
  }

  async function regenerate(idx) {
    if (state.streaming) { toast('Tunggu jawaban selesai dulu.', 'warn'); return; }
    const session = activeSession();
    if (!session) return;
    const target = session.messages[idx];
    if (!target || target.role !== 'assistant') return;
    session.messages = session.messages.slice(0, idx);
    session.updatedAt = Date.now();
    saveSession(session);
    renderSessions();
    renderChat({ scroll: true });
    await runAssistant(session);
  }

  function exportChat() {
    const session = activeSession();
    if (!session || !session.messages.length) {
      toast('Belum ada percakapan untuk diekspor.', 'warn');
      return;
    }
    let out = `# ${session.title}\n\n`;
    out += `- Model: ${effectiveModel(session) || '-'}\n`;
    out += `- Dibuat: ${fmtDate(session.createdAt)}\n`;
    out += `- Diekspor: ${new Date().toLocaleString('id-ID')}\n\n---\n\n`;
    for (const msg of session.messages) {
      out += msg.role === 'user' ? '## Anda\n\n' : '## Asisten\n\n';
      if (msg.attachments?.length) {
        out += `> Lampiran: ${msg.attachments.map((a) => a.name).join(', ')}\n\n`;
      }
      out += `${msg.content || ''}\n\n`;
    }
    downloadFile(slugify(session.title) + '.md', out, 'text/markdown;charset=utf-8');
    toast('Percakapan diekspor sebagai Markdown.', 'ok');
  }

  /* ------------------------------- modals ------------------------------ */
  function openModal(modal) {
    modalBackdrop.hidden = false;
    $$('.modal', modalBackdrop).forEach((m) => { m.hidden = m !== modal; });
  }

  let htmlPreview = null;

  function resetHtmlPreview() {
    htmlPreview = null;
    const frame = $('#previewFrame');
    if (frame) {
      frame.removeAttribute('srcdoc');
      frame.hidden = true;
    }
    const openBtn = $('#previewOpenBtn');
    if (openBtn) openBtn.hidden = true;
    const text = $('#previewText');
    if (text) text.hidden = false;
  }

  function closeModal() {
    resetHtmlPreview();
    modalBackdrop.hidden = true;
    $$('.modal', modalBackdrop).forEach((m) => { m.hidden = true; });
  }

  function openSettings() {
    $('#systemPrompt').value = state.settings.system || '';
    $('#temperature').value = String(state.settings.temperature ?? 0.7);
    $('#streamToggle').checked = !!state.settings.stream;
    renderGeminiSettings();
    updateTempVisual();
    openModal($('#settingsModal'));
  }

  function renderGeminiSettings() {
    const statusEl = $('#geminiState');
    if (!statusEl) return;
    const gemini = state.gemini;
    statusEl.classList.remove('ok', 'bad');
    let label;
    if (!gemini.configured) {
      label = 'Belum diatur';
    } else if (gemini.loading) {
      label = 'Memeriksa…';
    } else if (gemini.error) {
      label = 'Tersimpan · bermasalah';
      statusEl.classList.add('bad');
    } else {
      label = `Tersambung · ${gemini.keyPreview}`;
      statusEl.classList.add('ok');
    }
    statusEl.textContent = label;
    statusEl.title = gemini.error
      || (gemini.source === 'env'
        ? 'API key dibaca dari variabel lingkungan GEMINI_API_KEY'
        : 'API key tersimpan di server lokal');

    const clearBtn = $('#geminiClearBtn');
    if (clearBtn) {
      clearBtn.disabled = !gemini.configured || gemini.source === 'env';
      clearBtn.title = gemini.source === 'env'
        ? 'Key berasal dari variabel lingkungan, hapus dari environment untuk menggantinya.'
        : '';
    }
    const testBtn = $('#geminiTestBtn');
    if (testBtn) testBtn.disabled = !gemini.configured;
  }

  async function saveGeminiKey() {
    const input = $('#geminiKey');
    const key = input.value.trim();
    if (key.length < 20) {
      toast('Tempelkan API key Gemini yang lengkap.', 'warn');
      input.focus();
      return;
    }
    const btn = $('#geminiSaveBtn');
    const previous = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Memeriksa…';
    try {
      const res = await fetch('/api/gemini/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || 'HTTP ' + res.status);
        err.hint = data.hint || '';
        throw err;
      }
      applyGeminiData(data);
      input.value = '';
      renderGeminiSettings();
      renderModelMenu();
      renderStatus();
      syncOfflineBanner();
      updateTopbar();
      syncEmptySession();
      if (state.gemini.models.length) {
        toast(`Gemini terhubung · ${state.gemini.models.length} model tersedia.`, 'ok', 4000);
      } else {
        toast('API key tersimpan, tetapi tidak ada model Gemini yang tersedia.', 'warn', 5000);
      }
    } catch (err) {
      toast(
        'Gagal menyimpan API key: ' + err.message + (err.hint ? ' ' + err.hint : ''),
        'err',
        6500,
      );
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  async function clearGeminiKey() {
    const ok = await confirmDialog({
      title: 'Hapus API key Gemini?',
      message: 'Key akan dihapus dari server lokal. Model Gemini tidak bisa dipakai sampai Anda menambahkan key baru.',
      confirmText: 'Hapus key',
    });
    if (!ok) return;
    try {
      const res = await fetch('/api/gemini/config', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      applyGeminiData(data);
      renderGeminiSettings();
      renderModelMenu();
      renderStatus();
      syncOfflineBanner();
      updateTopbar();
      toast(
        data.configured
          ? 'Key tersimpan dihapus. Aplikasi masih memakai key dari environment.'
          : 'API key Gemini dihapus.',
        'ok',
        4000,
      );
    } catch (err) {
      toast('Gagal menghapus API key: ' + err.message, 'err');
    }
  }

  function updateTempVisual() {
    const el = $('#temperature');
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 1.5;
    const value = Number(el.value) || 0;
    $('#temperatureValue').textContent = value.toFixed(1);
    const pct = ((value - min) / (max - min)) * 100;
    el.style.setProperty('--range-fill', pct + '%');
  }

  function openPreview(title, text, note) {
    resetHtmlPreview();
    $('#previewTitle').textContent = title;
    const clipped = text.length > 60000 ? text.slice(0, 60000) + '\n\n… (pratinjau dipotong)' : text;
    $('#previewText').textContent = clipped;
    $('#previewNote').textContent = note || `${fmtNum(text.length)} karakter`;
    openModal($('#previewModal'));
  }

  function openHtmlPreview(content, name) {
    const html = String(content || '');
    if (!html.trim()) return;
    const fileName = name && /\.html?$/i.test(name) ? name : htmlNameForCode(html);
    htmlPreview = { name: fileName, content: html };
    $('#previewTitle').textContent = fileName;
    $('#previewText').hidden = true;
    const frame = $('#previewFrame');
    frame.hidden = false;
    frame.removeAttribute('srcdoc');
    /* sandbox="allow-scripts" (tanpa allow-same-origin): skrip halaman berjalan
       terisolasi dan tidak bisa mengakses aplikasi ini. */
    frame.srcdoc = html;
    $('#previewNote').textContent = `HTML · ${fmtNum(html.length)} karakter`;
    $('#previewOpenBtn').hidden = false;
    openModal($('#previewModal'));
  }

  async function openHtmlInBrowser() {
    if (!htmlPreview) return;
    const btn = $('#previewOpenBtn');
    const previous = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Membuka…';
    try {
      const res = await fetch('/api/preview/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: htmlPreview.name, content: htmlPreview.content }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
      toast(`Dibuka di browser default: ${data.name || htmlPreview.name}`, 'ok', 3000);
    } catch (err) {
      toast('Gagal membuka di browser default: ' + err.message, 'err', 6000);
    } finally {
      btn.disabled = false;
      btn.textContent = previous;
    }
  }

  function openFilePreview(msg, fileIndex) {
    const att = msg.attachments?.[fileIndex];
    if (!att) return;
    openPreview(att.name, att.text || '(Teks tidak tersedia)', `${att.kind || 'Dokumen'} · ${fmtNum(att.chars)} karakter`);
  }

  /* ------------------------------ theme -------------------------------- */
  function applyTheme() {
    const pref = state.settings.theme || 'auto';
    const actual = pref === 'auto'
      ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
      : pref;
    document.documentElement.dataset.theme = actual;
  }

  function toggleTheme() {
    const current = document.documentElement.dataset.theme;
    state.settings.theme = current === 'dark' ? 'light' : 'dark';
    saveSettings();
    applyTheme();
  }

  /* ------------------------------ nav ---------------------------------- */
  function closeNav() {
    $('#app').classList.remove('nav-open');
  }

  function toggleNav() {
    const app = $('#app');
    if (window.innerWidth <= 900) app.classList.toggle('nav-open');
    else app.classList.toggle('sidebar-hidden');
  }

  /* ------------------------------ events ------------------------------- */
  function bindEvents() {
    $('#newChatBtn').addEventListener('click', () => {
      const session = activeSession();
      if (session && !session.messages.length) {
        closeNav();
        input.focus();
        return;
      }
      createSession();
    });

    $('#searchSessions').addEventListener('input', renderSessions);

    sessionList.addEventListener('click', (e) => {
      const item = e.target.closest('.session-item');
      if (!item) return;
      const actionBtn = e.target.closest('[data-action]');
      const id = item.dataset.id;
      if (actionBtn) {
        e.stopPropagation();
        if (actionBtn.dataset.action === 'rename') startRename(id);
        if (actionBtn.dataset.action === 'delete') deleteSession(id);
        return;
      }
      if (e.target.closest('.rename-input')) return;
      selectSession(id);
    });

    sessionList.addEventListener('dblclick', (e) => {
      const item = e.target.closest('.session-item');
      if (!item || e.target.closest('.session-actions')) return;
      startRename(item.dataset.id);
    });

    $('#menuBtn').addEventListener('click', toggleNav);
    $('#closeSidebarBtn').addEventListener('click', closeNav);
    $('#sidebarScrim').addEventListener('click', closeNav);
    window.addEventListener('resize', () => { if (window.innerWidth > 900) closeNav(); });

    $('#themeBtn').addEventListener('click', toggleTheme);
    $('#exportBtn').addEventListener('click', exportChat);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#retryOllamaBtn').addEventListener('click', (e) => {
      if (e.currentTarget.dataset.mode === 'settings') {
        openSettings();
        setTimeout(() => $('#geminiKey')?.focus(), 180);
        return;
      }
      loadStatus({ toastResult: true });
    });
    $('#refreshModelsBtn').addEventListener('click', () => {
      loadStatus({ toastResult: true });
      if (state.gemini.configured) loadGeminiModels({ force: true });
    });

    $('#modelBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      if ($('#modelMenu').classList.contains('open')) closeModelMenu();
      else { openModelMenu(); $('#modelSearch').focus(); }
    });

    $('#modelSearch').addEventListener('input', (e) => {
      state.modelQuery = e.target.value;
      renderModelMenu();
    });

    $('#modelMenu').addEventListener('submit', (e) => {
      if (e.target.closest('#pullForm')) {
        e.preventDefault();
        pullModel();
      }
    });

    $('#modelMenu').addEventListener('input', (e) => {
      if (e.target.id === 'pullInput' && !state.pull.active) {
        state.pull.model = e.target.value;
      }
    });

    $('#modelMenu').addEventListener('click', (e) => {
      if (e.target.closest('[data-open-gemini]')) {
        closeModelMenu();
        openSettings();
        setTimeout(() => $('#geminiKey')?.focus(), 180);
        return;
      }
      if (e.target.closest('[data-retry-gemini]')) {
        loadGeminiModels({ force: true, toastResult: true });
        return;
      }
      if (e.target.closest('[data-retry-ollama]')) {
        loadStatus({ toastResult: true });
        return;
      }
      const btn = e.target.closest('.model-item');
      if (!btn) return;
      pickModel(btn.dataset.provider || 'ollama', btn.dataset.model);
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#modelPicker')) closeModelMenu();
    });

    $('#composer').addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.streaming) {
        state.abortCtrl?.abort();
        return;
      }
      sendMessage();
    });

    input.addEventListener('input', () => { autoGrow(); updateCharCount(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (state.streaming) return;
        sendMessage();
      }
    });

    $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
    $('#fileInput').addEventListener('change', (e) => {
      addFiles(e.target.files);
      e.target.value = '';
    });

    attachmentList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove]');
      if (!btn) return;
      state.attachments = state.attachments.filter((a) => a.id !== btn.dataset.remove);
      renderAttachments();
      updateComposerHint();
    });

    chat.addEventListener('click', (e) => {
      const suggestion = e.target.closest('.suggestion');
      if (suggestion) {
        input.value = suggestion.dataset.prompt || '';
        autoGrow();
        updateCharCount();
        input.focus();
        return;
      }

      const codeActionBtn = e.target.closest('[data-code-action]');
      if (codeActionBtn) {
        const blockEl = codeActionBtn.closest('.code-block');
        const code = blockEl?.querySelector('pre code')?.textContent || '';
        const lang = blockEl?.querySelector('.code-lang')?.textContent || '';
        if (codeActionBtn.dataset.codeAction === 'download') downloadCodeBlock(code, lang);
        else if (codeActionBtn.dataset.codeAction === 'preview') openHtmlPreview(code, htmlNameForCode(code));
        return;
      }

      const previewDocBtn = e.target.closest('[data-preview-doc]');
      if (previewDocBtn) {
        const node = previewDocBtn.closest('.msg');
        const session = activeSession();
        const idx = Number(node?.dataset.index);
        const message = session?.messages[idx];
        if (!message) return;
        const prev = session.messages[idx - 1];
        const files = filesForMessage(message, prev?.role === 'user' ? prev.content : '');
        const file = files[Number(previewDocBtn.dataset.previewDoc)];
        if (file) openHtmlPreview(file.content, file.name);
        return;
      }

      const copyCode = e.target.closest('.copy-code');
      if (copyCode) {
        const code = copyCode.closest('.code-block')?.querySelector('pre code')?.textContent || '';
        copyText(code);
        return;
      }

      const downloadBtn = e.target.closest('[data-download]');
      if (downloadBtn) {
        const node = downloadBtn.closest('.msg');
        const session = activeSession();
        const idx = Number(node?.dataset.index);
        const message = session?.messages[idx];
        if (!message) return;
        const prev = session.messages[idx - 1];
        const files = filesForMessage(message, prev?.role === 'user' ? prev.content : '');
        const file = files[Number(downloadBtn.dataset.download)];
        if (file) downloadDocument(file, downloadBtn);
        return;
      }

      const actionBtn = e.target.closest('[data-action]');
      if (!actionBtn) return;
      const node = actionBtn.closest('.msg');
      const idx = Number(node?.dataset.index);
      const session = activeSession();
      if (!session) return;
      const msg = session.messages[idx];
      if (!msg) return;

      const action = actionBtn.dataset.action;
      if (action === 'copy-msg') copyText(msg.content || '');
      if (action === 'regenerate' || action === 'retry') regenerate(idx);
      if (action === 'preview-file') openFilePreview(msg, Number(actionBtn.dataset.fileIndex));
    });

    $('#scrollBottom').addEventListener('click', () => scrollToBottom(true));
    $('#scrollArea').addEventListener('scroll', updateScrollButton);

    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) closeModal();
      if (e.target.closest('[data-close-modal]')) closeModal();
    });

    $('#systemPrompt').addEventListener('input', (e) => {
      state.settings.system = e.target.value;
      saveSettings();
    });
    $('#previewOpenBtn').addEventListener('click', openHtmlInBrowser);
    $('#geminiSaveBtn').addEventListener('click', saveGeminiKey);
    $('#geminiTestBtn').addEventListener('click', () => loadGeminiModels({ force: true, toastResult: true }));
    $('#geminiClearBtn').addEventListener('click', clearGeminiKey);
    $('#geminiKey').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveGeminiKey();
      }
    });
    $('#temperature').addEventListener('input', (e) => {
      state.settings.temperature = Number(e.target.value);
      updateTempVisual();
      saveSettings();
    });
    $('#streamToggle').addEventListener('change', (e) => {
      state.settings.stream = e.target.checked;
      saveSettings();
    });

    $('#deleteAllBtn').addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Hapus semua percakapan?',
        message: 'Seluruh riwayat percakapan akan dihapus permanen dari perangkat ini.',
        confirmText: 'Hapus semua',
      });
      if (!ok) return;
      try { await fetch('/api/sessions', { method: 'DELETE' }); } catch { /* ignore */ }
      state.sessions = [];
      state.activeId = null;
      localStorage.removeItem(LS.active);
      closeModal();
      createSession();
      toast('Semua percakapan dihapus.', 'ok');
    });

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const session = activeSession();
        if (session && !session.messages.length) input.focus();
        else createSession();
      }
      if (e.key === 'Escape') {
        closeModelMenu();
        if (!modalBackdrop.hidden) closeModal();
      }
    });

    /* drag & drop */
    let dragDepth = 0;
    const overlay = $('#dropOverlay');
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepth++;
      overlay.classList.add('show');
    });
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return;
      const outside = e.clientX <= 0 || e.clientY <= 0 ||
        e.clientX >= window.innerWidth || e.clientY >= window.innerHeight;
      if (outside) {
        dragDepth = 0;
        overlay.classList.remove('show');
        return;
      }
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) overlay.classList.remove('show');
    });
    window.addEventListener('dragend', () => {
      dragDepth = 0;
      overlay.classList.remove('show');
    });
    window.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepth = 0;
      overlay.classList.remove('show');
      addFiles(e.dataTransfer.files);
    });
  }

  /* -------------------------------- init ------------------------------- */
  let chat, sessionList, input, sendBtn, attachmentList, modalBackdrop;

  function cacheElements() {
    chat = $('#chat');
    sessionList = $('#sessionList');
    input = $('#input');
    sendBtn = $('#sendBtn');
    attachmentList = $('#attachmentList');
    modalBackdrop = $('#modalBackdrop');
  }

  async function loadSessions() {
    try {
      const res = await fetch('/api/sessions', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      state.sessions = (Array.isArray(data.sessions) ? data.sessions : [])
        .map(normalizeSession)
        .filter(Boolean);
    } catch (err) {
      console.warn('[sessions]', err);
      toast('Gagal memuat riwayat percakapan.', 'err');
      state.sessions = [];
    }

    const savedActive = localStorage.getItem(LS.active);
    if (!state.sessions.length) {
      state.activeId = null;
      createSession({ focus: false });
    } else {
      state.activeId = state.sessions.some((s) => s.id === savedActive)
        ? savedActive
        : sortedSessions()[0].id;
    }

    renderSessions();
    renderChat({ scroll: true });
    updateTopbar();
  }

  async function init() {
    cacheElements();
    applyTheme();
    initLanguageSwitches();
    bindEvents();
    renderAttachments();
    updateSendState();
    updateComposerHint();
    updateCharCount();
    autoGrow();
    input.focus();

    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => { if (state.settings.theme === 'auto') applyTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);

    await Promise.all([loadSessions(), loadStatus(), loadSystem(), loadGeminiModels()]);

    setInterval(() => {
      if (document.visibilityState !== 'visible' || state.streaming) return;
      if (Date.now() - state.lastStatusFetch > 60000) loadStatus();
    }, 30000);

    setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      loadSystem();
    }, 4000);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') loadSystem();
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
