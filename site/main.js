// Hero demo: pick a request, press Send, the pigeon carries it and the response lands.
(() => {
  const DEMOS = {
    rest: {
      method: 'GET', color: '#22c55e',
      url: 'https://loft.example/v1/deliveries/42',
      body: '<span class="muted">// no body</span>',
      status: '200 OK', meta: (ms) => `${ms} ms · 312 B`,
      out: { id: 42, status: 'delivered', from: 'Istanbul', to: 'Lisbon', carrier: { name: 'Pip', breed: 'Racing Homer' }, flightHours: 52 },
    },
    graphql: {
      method: 'POST', color: '#f59e0b',
      url: 'https://loft.example/graphql',
      body: '<span class="k">query</span> {\n  delivery(id: <span class="n">42</span>) { status carrier { name } }\n}',
      status: '200 OK', meta: (ms) => `${ms} ms · 88 B`,
      out: { data: { delivery: { status: 'delivered', carrier: { name: 'Pip' } } } },
    },
    grpc: {
      method: 'gRPC', color: '#a78bfa',
      url: 'grpcs://loft.example:443  pigeon.v1.Post/Track',
      body: '{ <span class="k">"id"</span>: <span class="s">"42"</span> }',
      status: 'OK', meta: (ms) => `${ms} ms · unary`,
      out: { id: '42', state: 'STATE_DELIVERED', position: { lat: 38.7139, lng: -9.1334 }, updatedAt: '2026-12-13T12:40:05Z' },
    },
    ws: {
      method: 'WS', color: '#14b8a6',
      url: 'wss://loft.example/live',
      body: '{ <span class="k">"subscribe"</span>: <span class="s">"deliveries"</span> }',
      status: '101 Switching', meta: () => 'connected · 3 messages',
      out: [
        { event: 'departed', id: 43, from: 'Ankara' },
        { event: 'position', id: 43, km: 120 },
        { event: 'delivered', id: 42, to: 'Lisbon' },
      ],
    },
  };

  const $ = (id) => document.getElementById(id);
  const demo = document.querySelector('.demo');
  if (!demo) return;
  const pick = $('demoPick'), method = $('demoMethod'), url = $('demoUrl'), body = $('demoBody');
  const send = $('demoSend'), out = $('demoOut'), status = $('demoStatus'), meta = $('demoMeta');
  const response = $('demoResponse'), bird = $('bird'), path = $('flightPath');
  const flight = document.querySelector('.flight');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  function highlight(value) {
    return esc(JSON.stringify(value, null, 2))
      .replace(/("(?:[^"\\]|\\.)*")(\s*:)?/g, (_, str, colon) => (colon ? `<span class="k">${str}</span>${colon}` : `<span class="s">${str}</span>`))
      .replace(/\b(-?\d+(?:\.\d+)?)\b(?![^<]*<\/span>)/g, '<span class="n">$1</span>');
  }

  function show(key) {
    const d = DEMOS[key];
    method.textContent = d.method;
    method.style.color = d.color;
    url.textContent = d.url;
    body.innerHTML = d.body;
  }

  // Where the bird waits (above the request card, left) and lands (above the response card, right).
  function points() {
    const box = demo.getBoundingClientRect();
    const req = demo.querySelector('.request').getBoundingClientRect();
    const res = response.getBoundingClientRect();
    return {
      start: { x: req.left - box.left + 80, y: req.top - box.top - 26 },
      end: { x: res.right - box.left - 70, y: res.top - box.top - 26 },
    };
  }

  // Always left to right so the bird never flies backwards: climb, cross, glide down.
  function flightPath(a, b) {
    const dx = b.x - a.x;
    return `M ${a.x} ${a.y} C ${a.x + dx * 0.35} ${a.y - 90}, ${b.x + 30} ${a.y - 70}, ${b.x} ${b.y}`;
  }

  function place(p) {
    bird.getAnimations().forEach((a) => a.cancel());
    bird.style.offsetPath = 'none';
    bird.style.transform = `translate(${p.x - 32}px, ${p.y - 24}px)`;
  }

  let landed = false;
  const spot = () => (landed ? points().end : points().start);

  function fly(d, duration) {
    bird.style.transform = 'none';
    bird.style.offsetPath = `path('${d}')`;
    return bird.animate(
      [
        { offsetDistance: '0%', rotate: '0deg' },
        { offsetDistance: '30%', rotate: '-10deg', offset: 0.3 },
        { offsetDistance: '75%', rotate: '14deg', offset: 0.75 },
        { offsetDistance: '100%', rotate: '0deg' },
      ],
      { duration, easing: 'cubic-bezier(.45,.05,.35,1)', fill: 'forwards' },
    ).finished;
  }

  const fade = (to) => bird.animate([{ opacity: to ? 0 : 1 }, { opacity: to ? 1 : 0 }], { duration: 220, fill: 'forwards' }).finished;

  async function typeOut(value) {
    const html = highlight(value).split('\n');
    out.innerHTML = '';
    for (let i = 0; i < html.length; i++) {
      out.innerHTML = html.slice(0, i + 1).join('\n');
      if (!reduceMotion) await new Promise((r) => setTimeout(r, 28));
    }
  }

  let busy = false;
  async function go() {
    if (busy) return;
    busy = true;
    send.disabled = true;
    const d = DEMOS[pick.value];
    const ms = 20 + Math.round(Math.random() * 70);
    status.className = 'status';
    status.textContent = 'sending…';
    meta.textContent = d.url.split(/\s+/)[0];
    out.innerHTML = '<span class="muted">// In flight…</span>';

    if (!reduceMotion) {
      if (landed) {
        // The last pigeon stays with its letter; a fresh one arrives at the request.
        await fade(false);
        landed = false;
        place(points().start);
        bird.querySelector('.letter').style.opacity = 1;
        await fade(true);
      }
      const { start, end } = points();
      const route = flightPath(start, end);
      path.setAttribute('d', route);
      flight.classList.add('flying');
      bird.classList.remove('resting');
      await fly(route, 1400);
      flight.classList.remove('flying');
      bird.classList.add('resting');
      landed = true;
    }

    response.classList.remove('arrived');
    void response.offsetWidth;
    response.classList.add('arrived');
    status.className = 'status ok';
    status.textContent = d.status;
    meta.textContent = d.meta(ms);
    const typing = typeOut(d.out);
    await typing;
    send.disabled = false;
    busy = false;
  }

  pick.addEventListener('change', () => show(pick.value));
  send.addEventListener('click', go);
  demo.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); }
  });
  addEventListener('resize', () => { if (!busy) place(spot()); });

  show('rest');
  bird.classList.add('resting');
  if (!CSS.supports('offset-path', "path('M 0 0 L 1 1')")) bird.style.display = 'none';
  requestAnimationFrame(() => place(spot()));
})();

// Screenshot theme switch.
(() => {
  const img = document.getElementById('shot');
  const buttons = document.querySelectorAll('.theme-switch button');
  buttons.forEach((b) => b.addEventListener('click', () => {
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    img.src = `assets/app-${b.dataset.theme}.png`;
  }));
})();
