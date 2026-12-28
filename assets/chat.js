// SarcomaHub chatbot widget. Talks to /api/chat (worker.js). No outside scripts, no cookies.
(function () {
  var KEY = 'shChat';
  var WA = 'https://wa.me/919111609222';
  var SUGGEST = [
    'I have a lump. When should I worry?',
    'Does a biopsy make the cancer spread?',
    'Will my child be able to walk after surgery?'
  ];
  var state = load() || { agreed: false, keep: false, messages: [] }; // messages: {role, content, id?, sources?, kind?, rated?}
  var busy = false;

  function load() { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch (e) { return null; } }
  function save() { try { sessionStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  // Light formatting for model replies: paragraphs, "- " lists and **bold**. Text is escaped first.
  function format(text) {
    var esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    esc = esc.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    return esc.split(/\n{2,}/).map(function (block) {
      var lines = block.split('\n');
      if (lines.every(function (l) { return /^\s*([-*•]|\d+[.)])\s+/.test(l); })) {
        return '<ul>' + lines.map(function (l) { return '<li>' + l.replace(/^\s*([-*•]|\d+[.)])\s+/, '') + '</li>'; }).join('') + '</ul>';
      }
      return '<p>' + lines.join('<br>') + '</p>';
    }).join('');
  }

  // ---------- Build the widget ----------
  var launcher = el('button', 'chat-launch');
  launcher.type = 'button';
  launcher.setAttribute('aria-haspopup', 'dialog');
  launcher.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 5h16v11H9l-4 3.5V16H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg><span>Ask a question</span>';

  var panel = el('section', 'chat-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Ask SarcomaHub');
  panel.hidden = true;
  panel.innerHTML =
    '<header class="chat-head"><div><b>Ask SarcomaHub</b><span>Answers about bone and soft tissue tumours</span></div>' +
    '<button type="button" class="chat-x" aria-label="Close">×</button></header>' +
    '<div class="chat-body">' +
      '<div class="chat-intro">' +
        '<p>Ask any question about bone and soft tissue tumours, tests, surgery or recovery.</p>' +
        '<p class="chat-warn"><b>It gives general information, not medical advice.</b> It cannot see your scans or reports and cannot diagnose. If someone is unwell, call 112 or SPARSH Hospital on <a href="tel:+918061222000">080 61 222 000</a>.</p>' +
        '<label class="chat-check"><input type="checkbox" id="chatAgree"><span>I understand this is general information, not a diagnosis or medical advice.</span></label>' +
        '<button type="button" class="btn dark chat-start" disabled>Start</button>' +
      '</div>' +
      '<div class="chat-log" aria-live="polite" hidden></div>' +
    '</div>' +
    '<form class="chat-form" hidden><label class="sr" for="chatInput">Your question</label>' +
      '<textarea id="chatInput" rows="1" maxlength="1000" placeholder="Type your question" required></textarea>' +
      '<button type="button" class="chat-mic" aria-label="Speak your question" aria-pressed="false" hidden>' +
        '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>' +
      '<button type="submit" class="btn dark chat-send">Send</button></form>' +
    '<p class="chat-voice" hidden><label>Speaking in <select class="chat-lang" aria-label="Language you will speak">' +
      '<option value="en-IN">English</option><option value="hi-IN">हिन्दी</option><option value="kn-IN">ಕನ್ನಡ</option>' +
      '<option value="ta-IN">தமிழ்</option><option value="te-IN">తెలుగు</option><option value="ml-IN">മലയാളം</option>' +
      '<option value="mr-IN">मराठी</option><option value="bn-IN">বাংলা</option></select></label> <span class="chat-voice-msg" aria-live="polite"></span></p>' +
    '<p class="chat-foot">Please don\'t share names, phone numbers or ID numbers. Not medical advice. <a href="' + WA + '" target="_blank" rel="noopener">WhatsApp our team</a></p>';

  document.body.appendChild(launcher);
  document.body.appendChild(panel);

  var intro = panel.querySelector('.chat-intro'), log = panel.querySelector('.chat-log'), form = panel.querySelector('.chat-form');
  var input = panel.querySelector('#chatInput'), agree = panel.querySelector('#chatAgree');
  var start = panel.querySelector('.chat-start');

  agree.addEventListener('change', function () { start.disabled = !agree.checked; });
  start.addEventListener('click', function () {
    state.agreed = true; state.keep = false; save(); showChat(); input.focus();
  });

  function open() { panel.hidden = false; launcher.setAttribute('aria-expanded', 'true'); document.documentElement.classList.add('chat-open'); (state.agreed ? input : agree).focus(); }
  function close() { panel.hidden = true; launcher.setAttribute('aria-expanded', 'false'); document.documentElement.classList.remove('chat-open'); launcher.focus(); }
  launcher.addEventListener('click', function () { panel.hidden ? open() : close(); });
  panel.querySelector('.chat-x').addEventListener('click', close);
  panel.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !document.documentElement.classList.contains('chat-app')) close(); });
  document.querySelectorAll('[data-open-chat]').forEach(function (a) { a.addEventListener('click', function (e) { e.preventDefault(); open(); }); });

  function showChat() {
    intro.hidden = true; log.hidden = false; form.hidden = false; if (Speech) voiceRow.hidden = false;
    log.innerHTML = '';
    if (!state.messages.length) {
      var hi = el('div', 'msg bot');
      hi.innerHTML = '<p>Hello. What would you like to know?</p>';
      var chips = el('div', 'chat-chips');
      SUGGEST.forEach(function (q) {
        var c = el('button', 'chat-chip', q); c.type = 'button';
        c.addEventListener('click', function () { send(q); });
        chips.appendChild(c);
      });
      hi.appendChild(chips);
      log.appendChild(hi);
    }
    state.messages.forEach(render);
    scroll();
  }

  function scroll() { log.scrollTop = log.scrollHeight; }

  function render(m) {
    var box = el('div', 'msg ' + (m.role === 'user' ? 'me' : 'bot') + (m.kind === 'urgent' ? ' urgent' : '') + (m.kind === 'error' ? ' error' : ''));
    if (m.role === 'user') box.appendChild(el('p', null, m.content));
    else box.innerHTML = format(m.content);
    if (m.kind === 'demo') box.appendChild(el('p', 'msg-note', 'Test mode: MedGemma is not connected yet. This is a draft answer that Dr Suraj Hindiskere has not reviewed yet.'));
    if (m.kind === 'free') box.appendChild(el('p', 'msg-note', 'This is not medical advice.'));
    if (m.sources && m.sources.length) {
      var more = el('p', 'msg-src');
      more.appendChild(document.createTextNode('Read more: '));
      m.sources.slice(0, 1).forEach(function (s, i) {
        if (i) more.appendChild(document.createTextNode(' · '));
        var a = el('a', null, s.question.replace(/\?.*$/, '?')); a.href = s.link; more.appendChild(a);
      });
      box.appendChild(more);
    }
    if (m.role === 'assistant' && m.id && m.kind !== 'urgent') box.appendChild(rateRow(m));
    if (m.kind === 'error' && m.retry) {
      var again = el('button', 'chat-chip', 'Try again'); again.type = 'button';
      again.addEventListener('click', function () {
        state.messages = state.messages.filter(function (x) { return x !== m; });
        var lastUser = state.messages.pop(); save(); showChat(); send(lastUser.content);
      });
      box.appendChild(again);
    }
    log.appendChild(box);
  }

  function rateRow(m) {
    var row = el('div', 'msg-rate');
    if (m.rated) { row.textContent = 'Thank you for your feedback.'; return row; }
    row.appendChild(el('span', null, 'Was this helpful?'));
    [['up', 'Yes'], ['down', 'No']].forEach(function (r) {
      var b = el('button', null, r[1]); b.type = 'button';
      b.addEventListener('click', function () {
        m.rated = r[0]; save(); row.textContent = 'Thank you for your feedback.';
        fetch('/api/chat/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: m.id, rating: r[0], consent: state.keep }) }).catch(function () {});
      });
      row.appendChild(b);
    });
    return row;
  }

  function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return;
    busy = true;
    var chips = log.querySelector('.chat-chips'); if (chips) chips.remove();
    var mine = { role: 'user', content: text };
    state.messages.push(mine); save(); render(mine);
    var typing = el('div', 'msg bot typing'); typing.innerHTML = '<span></span><span></span><span></span>'; typing.setAttribute('aria-label', 'The assistant is typing');
    log.appendChild(typing); scroll();
    form.querySelector('.chat-send').disabled = true;

    var history = state.messages.filter(function (m) { return m.kind !== 'error'; }).slice(-10).map(function (m) { return { role: m.role, content: m.content }; });
    fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: history, consent: state.keep, adult: state.keep, page: location.pathname })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        var m = res.ok
          ? { role: 'assistant', content: res.d.reply, id: res.d.id, kind: res.d.kind, sources: res.d.sources }
          : { role: 'assistant', content: res.d.error || 'Sorry, something went wrong.', kind: 'error', retry: true };
        return m;
      })
      .catch(function () { return { role: 'assistant', content: 'Sorry, the assistant could not be reached. Please check your connection and try again.', kind: 'error', retry: true }; })
      .then(function (m) {
        typing.remove(); state.messages.push(m); save(); render(m); scroll();
        busy = false; form.querySelector('.chat-send').disabled = false; input.focus();
      });
  }

  // ---------- Speak instead of typing ----------
  // Uses the browser's own speech-to-text (Chrome, Edge, Safari, Android, iPhone). The button
  // is hidden where the browser can't do it. Words appear in the box so the person can check
  // and correct them before pressing Send.
  var Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  var mic = panel.querySelector('.chat-mic'), voiceRow = panel.querySelector('.chat-voice');
  var langSel = panel.querySelector('.chat-lang'), voiceMsg = panel.querySelector('.chat-voice-msg');
  var rec = null, listening = false, before = '';
  if (Speech) {
    mic.hidden = false; if (!form.hidden) voiceRow.hidden = false;
    try { var saved = localStorage.getItem('shChatLang'); if (saved) langSel.value = saved; } catch (e) {}
    langSel.addEventListener('change', function () { try { localStorage.setItem('shChatLang', langSel.value); } catch (e) {} });
    mic.addEventListener('click', function () { listening ? stopListening() : startListening(); });
  }
  function setListening(on) {
    listening = on; mic.classList.toggle('on', on); mic.setAttribute('aria-pressed', on ? 'true' : 'false');
    mic.setAttribute('aria-label', on ? 'Stop listening' : 'Speak your question');
    voiceMsg.textContent = on ? 'Listening… tap the mic again when you finish.' : '';
  }
  function startListening() {
    if (busy) return;
    rec = new Speech();
    rec.lang = langSel.value; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
    before = input.value ? input.value.replace(/\s*$/, ' ') : '';
    rec.onresult = function (e) {
      var said = '';
      for (var i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      input.value = (before + said).slice(0, 1000); grow();
    };
    rec.onerror = function (e) {
      setListening(false);
      voiceMsg.textContent = (e.error === 'not-allowed' || e.error === 'service-not-allowed')
        ? 'The microphone is blocked. Tap the icon to the left of the web address, allow Microphone, then reload the page. Or type your question.'
        : e.error === 'no-speech' ? 'I didn\'t hear anything. Tap the mic and try again.'
        : 'Voice input didn\'t work. Please type your question.';
    };
    rec.onend = function () { if (listening) { setListening(false); input.focus(); } };
    try { rec.start(); setListening(true); } catch (e) { setListening(false); }
  }
  function stopListening() { if (rec) try { rec.stop(); } catch (e) {} setListening(false); input.focus(); }

  form.addEventListener('submit', function (e) { e.preventDefault(); if (listening) stopListening(); var t = input.value; input.value = ''; grow(); send(t); });
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit')); } });
  function grow() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; }
  input.addEventListener('input', grow);

  if (state.agreed) showChat();

  // ---------- Chat-only page (/chat/): the link people forward, and the home-screen shortcut ----------
  if (document.documentElement.classList.contains('chat-app')) {
    launcher.hidden = true;
    panel.querySelector('.chat-x').hidden = true;
    panel.hidden = false;
    var site = el('a', 'chat-site', 'sarcomahub.com'); site.href = '/';
    panel.querySelector('.chat-head').appendChild(site);
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!standalone) {
      var hint = el('p', 'chat-install');
      var ios = /iP(hone|ad|od)/.test(navigator.userAgent);
      if (ios) hint.textContent = 'Tip: to keep this chat on your phone, tap Share, then "Add to Home Screen".';
      intro.appendChild(hint);
      window.addEventListener('beforeinstallprompt', function (e) {
        e.preventDefault();
        hint.textContent = '';
        var b = el('button', 'chat-chip', 'Add this chat to your home screen'); b.type = 'button';
        b.addEventListener('click', function () { e.prompt(); e.userChoice.then(function () { hint.remove(); }); });
        hint.appendChild(b);
      });
    }
  }
})();
