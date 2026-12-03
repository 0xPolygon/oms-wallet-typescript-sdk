// Motion for the overview page: scroll reveals, the hero packet loop, the request walkthrough, the
// transaction lifecycle player, the storage-mode toggle and the code window. Everything is
// progressive: without JavaScript the page shows every element in its final state.

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
document.documentElement.classList.add('js');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Moves an SVG circle along a path; resolves when it arrives. `onProgress` gets the distance. */
function along(dot, path, ms, onProgress) {
  const total = path.getTotalLength();
  return new Promise((resolve) => {
    const start = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - start) / ms);
      const d = ease(t) * total;
      const p = path.getPointAtLength(d);
      dot.setAttribute('cx', p.x);
      dot.setAttribute('cy', p.y);
      onProgress?.(d, total);
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

/** Calls `onChange(visible)` as the element enters and leaves the viewport. */
function watch(el, onChange, threshold = 0.25) {
  new IntersectionObserver(([entry]) => onChange(entry.isIntersecting), { threshold }).observe(el);
}

/* ---------- Reveal on scroll, staggered within each group ---------- */

const revealer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('in');
      revealer.unobserve(entry.target);
    }
  },
  { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
);
for (const el of document.querySelectorAll('.reveal')) {
  const siblings = [...el.parentElement.children].filter((c) => c.classList.contains('reveal'));
  el.style.setProperty('--d', `${Math.min(siblings.indexOf(el), 7) * 70}ms`);
  revealer.observe(el);
}

/* ---------- Top bar: highlight the section in view ---------- */

const links = new Map(
  [...document.querySelectorAll('.toplinks a')].map((a) => [a.hash.slice(1), a])
);
const spy = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const a of links.values()) a.classList.remove('on');
      links.get(entry.target.id)?.classList.add('on');
    }
  },
  { rootMargin: '-45% 0px -50% 0px' }
);
for (const id of links.keys()) {
  const section = document.getElementById(id);
  if (section) spy.observe(section);
}

/* ---------- Hero: one use case at a time, end to end ---------- */

{
  const root = document.querySelector('[data-story]');
  const svg = root.querySelector('svg.story');
  const tabs = [...root.querySelectorAll('[data-story-tab]')];
  const nodes = [...svg.querySelectorAll('.snode')];
  const stats = [...svg.querySelectorAll('.sstat')];
  const ticket = svg.querySelector('.ticket');
  const cap = root.querySelector('[data-story-cap]');
  const field = (name) => root.querySelector(`[data-story-${name}]`);
  const X = [85, 265, 445, 625];
  const STORIES = {
    payout: {
      amount: '25 USDC',
      to: 'to a creator',
      chain: 'Polygon',
      first: 'Payout requested',
      fee: 'network fee covered',
      cap: 'A creator is paid the moment your backend approves the payout.'
    },
    payment: {
      amount: '120 USDT',
      to: 'to a supplier',
      chain: 'Tron',
      first: 'Invoice due',
      fee: 'fee covered by energy',
      cap: 'A supplier invoice is paid in USDT on Tron, with delegated energy covering the fee.'
    },
    treasury: {
      amount: '10,000 USDC',
      to: 'to cold storage',
      chain: 'Ethereum',
      first: 'Sweep scheduled',
      fee: 'network fee covered',
      cap: 'A scheduled job sweeps idle funds to cold storage. No account key on your servers.'
    },
    agent: {
      amount: '0.05 SOL',
      to: 'to an API provider',
      chain: 'Solana',
      first: 'Within its budget',
      fee: 'network fee covered',
      cap: 'An AI agent pays for what it uses, inside limits your backend enforces.'
    }
  };
  const ORDER = Object.keys(STORIES);

  let auto = !reduced;
  let visible = true;
  let run = 0;
  watch(root, (v) => (visible = v), 0);

  const place = (n) => (ticket.style.transform = `translate(${X[n]}px, 62px)`);

  // Phones get the same story as a vertical list; it mirrors the diagram's text.
  const mobile = document.createElement('div');
  mobile.className = 'story-m';
  mobile.setAttribute('aria-hidden', 'true');
  mobile.innerHTML =
    '<div class="story-m-ticket"><b></b><span></span></div><ol>' +
    nodes.map(() => '<li><b></b><span></span></li>').join('') +
    '</ol>';
  svg.after(mobile);
  const rows = [...mobile.querySelectorAll('li')];
  const sync = () => {
    mobile.querySelector('.story-m-ticket b').textContent = field('amount').textContent;
    mobile.querySelector('.story-m-ticket span').textContent = field('to').textContent;
    rows.forEach((li, k) => {
      li.querySelector('b').textContent = nodes[k].querySelector('text').textContent;
      li.querySelector('span').textContent = [...stats[k].querySelectorAll('text')]
        .map((t) => t.textContent)
        .join(' · ');
    });
  };

  const wires = [...svg.querySelectorAll('.wire[data-at]')];
  const stage = (n) => {
    wires.forEach((w) => w.classList.toggle('lit', Number(w.dataset.at) <= n));
    nodes.forEach((el, k) => el.classList.toggle('on', k === n));
    stats.forEach((el, k) => el.classList.toggle('on', k <= n));
    rows.forEach((li, k) => {
      li.classList.toggle('on', k <= n);
      li.classList.toggle('now', k === n);
    });
    mobile.classList.toggle('done', n === 3 && ticket.classList.contains('done'));
    place(n);
  };

  const play = async (key) => {
    const id = ++run;
    const story = STORIES[key];
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.storyTab === key));
    for (const name of ['amount', 'to', 'chain', 'first', 'fee'])
      field(name).textContent = story[name];
    field('to').textContent = `${story.to} · ${story.chain}`;
    cap.textContent = story.cap;
    sync();
    cap.classList.remove('in');
    void cap.offsetWidth;
    cap.classList.add('in');
    ticket.classList.remove('done');

    if (reduced) {
      stage(3);
      ticket.classList.add('done');
      return;
    }
    ticket.style.transition = 'none';
    ticket.style.opacity = 0;
    stage(0);
    stats.forEach((el, k) => el.classList.toggle('on', k === 0));
    void ticket.getBoundingClientRect();
    ticket.style.transition = '';
    ticket.style.opacity = 1;
    for (let n = 1; n < 4; n++) {
      await wait(1300);
      if (id !== run) return;
      stage(n);
    }
    await wait(700);
    if (id !== run) return;
    ticket.classList.add('done');
    mobile.classList.add('done');
    await wait(2600);
    while (id === run && (!visible || document.hidden)) await wait(400);
    if (id === run && auto) play(ORDER[(ORDER.indexOf(key) + 1) % ORDER.length]);
  };

  for (const t of tabs) {
    t.addEventListener('click', () => {
      auto = false;
      play(t.dataset.storyTab);
    });
  }
  play('payout');
}

/* ---------- Lifecycle: play one outcome at a time ---------- */

{
  const root = document.querySelector('[data-life]');
  const svg = root.querySelector('svg');
  const tokenDot = svg.querySelector('.token');
  const tabs = [...root.querySelectorAll('[data-scn]')];
  const caps = [...root.querySelectorAll('[data-cap]')];
  const states = Object.fromEntries(
    [...svg.querySelectorAll('[data-s]')].map((g) => [g.dataset.s, g])
  );
  const ORDER = ['ok', 'refused', 'unknown', 'cancel'];
  const PATHS = {
    ok: ['preparing', 'quoted', 'submitting', 'pending', 'executed'],
    refused: ['preparing', 'quoted', 'submitting', 'ended'],
    unknown: ['preparing', 'quoted', 'submitting', 'unknown'],
    cancel: ['preparing', 'quoted', 'ended']
  };
  const TONE = { ok: 'ok', refused: 'bad', unknown: 'warn', cancel: 'bad' };

  // Distance along a path where it passes closest to a state's centre.
  const centre = (g) => {
    const shape = g.querySelector('circle, rect');
    const b = shape.getBBox();
    return { x: shape.tagName === 'rect' ? b.x : b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const stopsOn = (path, names) => {
    const total = path.getTotalLength();
    return names
      .map((name) => {
        const c = centre(states[name]);
        let best = 0;
        let bestD = Infinity;
        for (let d = 0; d <= total; d += 4) {
          const p = path.getPointAtLength(d);
          const dist = (p.x - c.x) ** 2 + (p.y - c.y) ** 2;
          if (dist < bestD) [best, bestD] = [d, dist];
        }
        return { name, at: best };
      })
      .map((stop, k, all) => (k === all.length - 1 ? { ...stop, at: total } : stop));
  };

  // Size the end-state pills to their text. 'unknown' keeps its left edge where its path ends.
  const fitPills = () => {
    for (const g of svg.querySelectorAll('.st.pill')) {
      const rect = g.querySelector('rect');
      const text = g.querySelector('text');
      const width = text.getComputedTextLength() + 40;
      if (g.dataset.anchor === 'start') {
        text.setAttribute('x', Number(rect.getAttribute('x')) + width / 2);
      } else {
        rect.setAttribute('x', Number(text.getAttribute('x')) - width / 2);
      }
      rect.setAttribute('width', width);
    }
  };
  fitPills();
  document.fonts?.ready.then(fitPills);

  let current = 'ok';
  let auto = !reduced;
  let visible = false;
  let run = 0;

  const play = async (scn) => {
    current = scn;
    const id = ++run;
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.scn === scn));
    for (const c of caps) c.hidden = c.dataset.cap !== scn;
    for (const g of Object.values(states)) g.classList.remove('lit');
    for (const p of svg.querySelectorAll('.run')) p.classList.remove('on');

    const path = svg.querySelector(`#run-${scn}`);
    const stops = stopsOn(path, PATHS[scn]);
    tokenDot.setAttribute('class', 'token');
    path.classList.add('on');
    const total = path.getTotalLength();

    if (reduced) {
      path.style.strokeDasharray = 'none';
      for (const s of stops) states[s.name].classList.add('lit');
      tokenDot.classList.add(TONE[scn]);
      const end = path.getPointAtLength(total);
      tokenDot.setAttribute('cx', end.x);
      tokenDot.setAttribute('cy', end.y);
      return;
    }

    path.style.strokeDasharray = `${total} ${total}`;
    path.style.strokeDashoffset = total;
    const canvas = svg.parentElement;
    await along(tokenDot, path, 600 * stops.length, (d) => {
      if (id !== run) return;
      // On narrow screens the diagram scrolls; keep the token in view.
      if (canvas.scrollWidth > canvas.clientWidth) {
        const x = path.getPointAtLength(d).x * (svg.clientWidth / 900);
        canvas.scrollLeft = x - canvas.clientWidth / 2;
      }
      path.style.strokeDashoffset = total - d;
      for (const s of stops) if (d >= s.at - 2) states[s.name].classList.add('lit');
      if (d >= total - 2) tokenDot.classList.add(TONE[scn]);
    });
    if (id !== run || !auto) return;
    await wait(2600);
    if (id === run && auto && visible) play(ORDER[(ORDER.indexOf(current) + 1) % ORDER.length]);
  };

  for (const t of tabs) {
    t.addEventListener('click', () => {
      auto = false;
      play(t.dataset.scn);
    });
  }
  watch(root, (v) => {
    const was = visible;
    visible = v;
    if (v && !was && auto) play(current);
  });
  if (reduced) play('ok');
}

/* ---------- Storage modes ---------- */

{
  const root = document.querySelector('[data-modes]');
  for (const b of root.querySelectorAll('[data-mode-btn]')) {
    b.addEventListener('click', () => {
      root.dataset.mode = b.dataset.modeBtn;
      for (const o of root.querySelectorAll('[data-mode-btn]'))
        o.setAttribute('aria-selected', String(o === b));
    });
  }
}

/* ---------- Code window: tabs and copy ---------- */

{
  const root = document.querySelector('[data-window]');
  const tabs = [...root.querySelectorAll('[data-tab]')];
  const panels = [...root.querySelectorAll('[data-panel]')];
  const copy = root.querySelector('[data-copy]');
  for (const t of tabs) {
    t.addEventListener('click', () => {
      for (const o of tabs) o.setAttribute('aria-selected', String(o === t));
      for (const p of panels) p.hidden = p.dataset.panel !== t.dataset.tab;
    });
  }
  copy.addEventListener('click', async () => {
    const panel = panels.find((p) => !p.hidden);
    const text = panel.textContent.replace(/^\$ /, '');
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Press ⌘C';
      getSelection().selectAllChildren(panel);
    }
    setTimeout(() => (copy.textContent = 'Copy'), 1600);
  });
}
