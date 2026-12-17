{
  const $ = id => document.getElementById(id);
  const MAX_SEC = 20; // 録音の上限（秒）

  let items = [];
  let idx = 0;
  let recorder = null;
  let stream = null;
  let myUrl = null;
  let timer = null;
  let busy = false;
  const player = new Audio();
  let hintLv = 0;
  let checks = []; // このセットの自己チェック（'ok' / 'more'）

  // ---- 記録（スマホ本体の localStorage に保存。外部には送らない） ----
  const KEY = 'eikaiwa.v1';
  function load() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  function save(d) {
    try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { /* 保存できない端末でも練習は続けられる */ }
  }
  function dayKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function streakOf(days) {
    const d = new Date();
    if (!days[dayKey(d)]) d.setDate(d.getDate() - 1); // 今日まだでも昨日までの連続は数える
    let n = 0;
    while (days[dayKey(d)]) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }
  function addPractice(id, result) {
    const d = load();
    d.days = d.days || {};
    d.results = d.results || {};
    const k = dayKey(new Date());
    d.days[k] = (d.days[k] || 0) + 1;
    if (result) d.results[id] = result;
    save(d);
  }
  function renderStats() {
    const d = load();
    const days = d.days || {};
    $('stats').innerHTML = `今日 <b>${days[dayKey(new Date())] || 0}</b>問　連続 <b>${streakOf(days)}</b>日`;
  }

  // ---- 段階ヒント：語彙 → 穴埋め → 答え ----
  const hintLabels = ['ヒントを見る', '穴埋めを見る', '答えを見る'];
  function renderHints() {
    const it = items[idx];
    const box = $('hints');
    box.innerHTML = '';
    if (hintLv >= 1 && it.hint_words) {
      const p = document.createElement('p');
      p.className = 'hint words';
      it.hint_words.forEach(w => { const s = document.createElement('span'); s.textContent = w; p.appendChild(s); });
      box.appendChild(p);
    }
    if (hintLv >= 2 && it.hint_blank) {
      const p = document.createElement('p');
      p.className = 'hint blank';
      p.textContent = it.hint_blank;
      box.appendChild(p);
    }
    if (hintLv >= 3) $('model').hidden = false;
    // ヒントが無い段階は飛ばす
    const has = [true, !!it.hint_words, !!it.hint_blank, true];
    while (hintLv < 3 && !has[hintLv + 1]) hintLv++;
    $('hintbtn').hidden = hintLv >= 3 || !$('model').hidden;
    $('hintbtn').textContent = hintLabels[hintLv] || '';
  }
  // ---- 目安チェック：ブラウザの音声認識 ＋ 問題ごとの必須キーワード ----
  // 録音とは別に動かす（Androidの一部機種は録音と音声認識を同時に使えないため）
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recog = null;
  const norm = t => ' ' + t.toLowerCase().replace(/[-‐]/g, ' ').replace(/[^a-z0-9' ]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  function scoreText(text, keywords) {
    const t = norm(text);
    return keywords.map(alts => alts.some(a => t.includes(norm(a))));
  }
  const verdicts = [
    { min: 1, face: '😊', say: 'ばっちり！ 大事な言葉が全部言えています' },
    { min: 0.5, face: '💪', say: 'あと一歩！ 足りない言葉をヒントで確認しよう' },
    { min: 0, face: '🤔', say: 'お手本を聞いて、まねしてもう一回！' }
  ];
  function showResult(text, hits) {
    const it = items[idx];
    const rate = hits.length ? hits.filter(Boolean).length / hits.length : 0;
    const v = verdicts.find(x => rate >= x.min);
    $('face').textContent = v.face;
    $('say').textContent = v.say;
    $('heard').textContent = text ? `聞き取れた英語：${text}` : '';
    $('kws').innerHTML = '';
    it.keywords.forEach((alts, i) => {
      const s = document.createElement('span');
      s.textContent = (hits[i] ? '✓ ' : '') + alts[0];
      if (hits[i]) s.className = 'hit';
      $('kws').appendChild(s);
    });
    $('result').hidden = false;
  }
  function judgeMsg(text) {
    $('face').textContent = '🎧';
    $('say').textContent = text;
    $('heard').textContent = '';
    $('kws').innerHTML = '';
    $('result').hidden = false;
  }
  function startJudge() {
    const it = items[idx];
    if (recorder) return;
    player.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    recog = new SR();
    recog.lang = 'en-US';
    recog.interimResults = false;
    recog.maxAlternatives = 3;
    let got = false;
    recog.onresult = e => {
      got = true;
      // 候補の中で一番キーワードが多く入っているものを採用
      let best = null;
      for (const alt of e.results[0]) {
        const hits = scoreText(alt.transcript, it.keywords);
        const n = hits.filter(Boolean).length;
        if (!best || n > best.n) best = { text: alt.transcript, hits, n };
      }
      showResult(best.text, best.hits);
    };
    recog.onerror = e => {
      got = true;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') judgeMsg('マイク（音声認識）が許可されていません。録音のときと同じ手順で許可してください。');
      else if (e.error === 'no-speech') judgeMsg('声が聞こえませんでした。ボタンを押してから、はっきり言ってみよう。');
      else if (e.error === 'network') judgeMsg('通信がうまくいきませんでした。電波の良い場所でもう一度。');
      else judgeMsg('うまく聞き取れませんでした。もう一度ためしてみよう。');
    };
    recog.onend = () => {
      recog = null;
      setJudgeUi(false);
      if (!got) judgeMsg('声が聞こえませんでした。もう一度ためしてみよう。');
    };
    try { recog.start(); } catch (e) { recog = null; return; }
    setJudgeUi(true);
  }
  function setJudgeUi(live) {
    $('judgebtn').classList.toggle('live', live);
    $('judgebtn').textContent = live ? '聞いています…（言い終わると止まります）' : '🎯 言って目安をチェック';
    $('rec').disabled = live;
  }

  function renderCheck() {
    $('ok').classList.toggle('sel', checks[idx] === 'ok');
    $('more').classList.toggle('sel', checks[idx] === 'more');
  }

  const icons = {
    mic: '<path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>'
  };

  function showMsg(text) {
    $('msg').textContent = text;
    $('msg').hidden = !text;
  }

  function setStatus(text, live) {
    $('status').textContent = text;
    $('status').classList.toggle('live', !!live);
  }

  function render() {
    const it = items[idx];
    $('q').textContent = it.question;
    // イラスト付きの問題：image と instruction は questions.json で指定（なければ通常の質問）
    $('pic').hidden = !it.image;
    if (it.image) { $('pic').src = it.image; $('pic').alt = it.image_alt || ''; }
    else $('pic').removeAttribute('src');
    $('lead').textContent = it.instruction || (it.image ? 'これを自分に当てはめて言ってみよう' : '質問に英語で答えてみよう');
    $('qja').textContent = it.question_ja || '';
    $('ans').textContent = it.answer;
    $('ansja').textContent = it.answer_ja || '';
    $('model').hidden = true;
    $('mine').disabled = true;
    hintLv = 0;
    renderHints();
    if (recog) recog.abort();
    $('judge').hidden = !(SR && it.keywords && it.keywords.length);
    $('result').hidden = true;
    renderCheck();
    renderStats();
    $('next').textContent = idx === items.length - 1 ? '終わる' : '次へ';
    $('dots').innerHTML = items.map((_, i) => `<i class="${i <= idx ? 'on' : ''}"></i>`).join('');
    if (myUrl) { URL.revokeObjectURL(myUrl); myUrl = null; }
    showMsg('');
    setStatus('まるいボタンを押して録音');
  }

  // iPhone は audio/mp4、Android Chrome は audio/webm で録音されることが多い
  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    return ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  }

  function micErrorText(err) {
    const name = err && err.name;
    if (window.self !== window.top) {
      return 'このプレビュー画面ではマイクが使えません。GitHub Pagesで公開した版（https://〜）で試してください。お手本の再生と画面の流れは、ここでも確認できます。';
    }
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'マイクが許可されていません。iPhone：画面上の「ぁあ」または設定アプリ → Safari → マイク で「許可」に。Android：アドレスバー左のマーク → 権限 → マイク を許可にしてから、ページを開き直してください。';
    }
    if (name === 'NotFoundError') return 'マイクが見つかりません。イヤホンを外して試してください。';
    if (name === 'NotReadableError') return 'ほかのアプリがマイクを使っています。通話アプリなどを閉じてから試してください。';
    return 'マイクを使えませんでした。ページを開き直してください。';
  }

  async function startRec() {
    if (!window.isSecureContext || !navigator.mediaDevices || !window.MediaRecorder) {
      showMsg('この画面では録音できません。先生から配られたURL（https://〜）で開いてください。');
      return;
    }
    player.pause();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      showMsg(micErrorText(err));
      return;
    }
    const mime = pickMime();
    const chunks = [];
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
      const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/mp4' });
      if (myUrl) URL.revokeObjectURL(myUrl);
      myUrl = URL.createObjectURL(blob);
      recorder = null;
      $('mine').disabled = false;
      $('model').hidden = false;
      $('hintbtn').hidden = true;
      setStatus('自分の声とお手本を聞きくらべよう');
      setRecUi(false);
    };
    recorder.start();
    showMsg('');
    setRecUi(true);
    let left = MAX_SEC;
    setStatus(`録音中… もう一度押すと止まります（${left}）`, true);
    timer = setInterval(() => {
      left--;
      setStatus(`録音中… もう一度押すと止まります（${left}）`, true);
      if (left <= 0) stopRec();
    }, 1000);
  }

  function stopRec() {
    clearInterval(timer);
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  function setRecUi(live) {
    $('rec').classList.toggle('live', live);
    $('rec').setAttribute('aria-label', live ? '録音を止める' : '録音');
    $('recIcon').innerHTML = live ? icons.stop : icons.mic;
    $('hear').disabled = live;
    $('next').disabled = live;
    $('mine').disabled = live || !myUrl;
  }

  function play(src) {
    player.pause();
    player.src = src;
    return player.play();
  }

  // お手本：音声ファイル（音読さんで作成）を再生。まだ無いときは端末の読み上げで代用
  function speakFallback(text) {
    if (!('speechSynthesis' in window)) {
      showMsg('お手本の音声ファイルがまだありません。');
      return;
    }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 0.9;
    speechSynthesis.speak(u);
  }

  $('rec').addEventListener('click', async () => {
    if (busy || recog) return; // 連打防止・目安チェック中は録音しない
    busy = true;
    try {
      if (recorder) stopRec(); else await startRec();
    } finally {
      setTimeout(() => { busy = false; }, 400);
    }
  });

  $('mine').addEventListener('click', () => {
    if (myUrl) play(myUrl).catch(() => showMsg('再生できませんでした。もう一度押してください。'));
  });

  $('hear').addEventListener('click', () => {
    const it = items[idx];
    $('model').hidden = false;
    $('hintbtn').hidden = true;
    if (!it.audio) { speakFallback(it.answer); return; }
    play(it.audio).catch(() => speakFallback(it.answer));
  });

  $('hintbtn').addEventListener('click', () => {
    hintLv = Math.min(3, hintLv + 1);
    renderHints();
  });

  $('judgebtn').addEventListener('click', () => {
    if (recog) { recog.stop(); return; }
    startJudge();
  });

  ['ok', 'more'].forEach(v => $(v).addEventListener('click', () => {
    checks[idx] = v;
    renderCheck();
  }));

  $('next').addEventListener('click', () => {
    player.pause();
    addPractice(items[idx].id, checks[idx]);
    renderStats();
    if (idx < items.length - 1) {
      idx++;
      render();
    } else {
      $('main').hidden = true;
      $('foot').hidden = true;
      $('done').hidden = false;
      const ok = checks.filter(c => c === 'ok').length;
      $('sum').textContent = `${items.length}問中 ${ok}問「言えた！」`;
      $('streak').textContent = streakOf(load().days || {});
    }
  });

  $('again').addEventListener('click', () => {
    idx = 0;
    checks = [];
    $('main').hidden = false;
    $('foot').hidden = false;
    $('done').hidden = true;
    render();
  });

  fetch('questions.json')
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(data => { items = data; render(); })
    .catch(() => {
      $('q').textContent = '問題を読み込めませんでした';
      showMsg('通信の良い場所で、ページを開き直してください。');
      $('rec').disabled = true;
      $('hear').disabled = true;
      $('next').disabled = true;
    });
}
