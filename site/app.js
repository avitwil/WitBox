// WitBox website — language switch, 3D logo tilt, reveal on scroll, copy buttons.
(function () {
  var root = document.documentElement;
  // Every page exists in English (at the root) and in Hebrew (under /he/). A visitor whose choice, or whose browser,
  // is Hebrew is taken from an English page to its Hebrew twin; the language link remembers a choice.
  var here = root.lang === 'he' ? 'he' : 'en', q = /[?&]lang=(he|en)/.exec(location.search), saved = null;
  try { saved = localStorage.witboxLang; } catch (e) {}
  var want = q ? q[1] : saved || (/^he|^iw/i.test(navigator.language || '') ? 'he' : 'en');
  if (here === 'en' && want === 'he') { var other = document.querySelector('.langbtn'); if (other) { location.replace(other.getAttribute('href') + location.hash); return; } }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.langbtn'); if (b) { try { localStorage.witboxLang = b.getAttribute('data-to'); } catch (x) {} }
    var c = e.target.closest('.copy');
    if (c) { navigator.clipboard.writeText(c.parentNode.querySelector('code').innerText.trim()).then(function () { var t = c.textContent; c.textContent = '✓'; setTimeout(function () { c.textContent = t; }, 1300); }); }
  });
  var nav = document.querySelector('.nav');
  addEventListener('scroll', function () { nav && nav.classList.toggle('scrolled', scrollY > 8); }, { passive: true });

  // 3D logo: sways on its own, follows the pointer while it is over the hero
  var stage = document.querySelector('.stage'), logo = document.querySelector('.logo3d'), hero = document.querySelector('.hero');
  if (stage && logo && hero && matchMedia('(hover:hover)').matches && !matchMedia('(prefers-reduced-motion:reduce)').matches) {
    var idle;
    hero.addEventListener('pointermove', function (e) {
      var r = stage.getBoundingClientRect(), x = (e.clientX - (r.left + r.width / 2)) / r.width, y = (e.clientY - (r.top + r.height / 2)) / r.height;
      x = Math.max(-1.4, Math.min(1.4, x)); y = Math.max(-1.4, Math.min(1.4, y));
      logo.classList.add('tilt'); logo.style.transform = 'rotateY(' + (x * 24) + 'deg) rotateX(' + (-y * 18) + 'deg) translateZ(10px)';
      clearTimeout(idle); idle = setTimeout(release, 2200);
    });
    hero.addEventListener('pointerleave', release);
    function release() { logo.style.transform = ''; logo.classList.remove('tilt'); logo.style.animation = 'sway 9s ease-in-out infinite'; }
  }
  var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { threshold: 0.14 });
  document.querySelectorAll('.reveal,.heroshot').forEach(function (el) { io.observe(el); });
  // download page: show the panel of the visitor's system; the tabs switch to the others
  var tabs = document.querySelectorAll('.ostab');
  if (tabs.length) {
    root.classList.add('js');
    var ua = navigator.userAgent || '', pf = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    var found = /Android/i.test(ua) ? 'android' : /Win/i.test(pf) || /Windows/i.test(ua) ? 'windows'
      : /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(pf) && navigator.maxTouchPoints > 1) ? 'ios' : /Mac/i.test(pf) ? 'mac'
      : /Linux|X11|CrOS/i.test(ua + pf) ? 'linux' : null;
    var asked = /[?&]os=(android|windows|linux)/.exec(location.search);
    var pick = function (os) {
      tabs.forEach(function (b) { var on = b.dataset.os === os; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
      document.querySelectorAll('.ospanel').forEach(function (p) { p.classList.toggle('on', p.dataset.os === os); });
    };
    document.querySelectorAll('.ospanel').forEach(function (p) { p.classList.toggle('detected', p.dataset.os === found); });
    var note = document.querySelector('.osnote[data-for="' + found + '"]'); if (note) note.hidden = false;
    var have = []; tabs.forEach(function (b) { if (b.dataset.os && !b.disabled) have.push(b.dataset.os); });
    var want = asked ? asked[1] : found;
    pick(have.indexOf(want) >= 0 ? want : have.indexOf('linux') >= 0 ? 'linux' : have[0]);
    document.addEventListener('click', function (e) {
      var b = e.target.closest('.ostab'), a = e.target.closest('[data-pick]');
      if (b && b.dataset.os && !b.disabled) pick(b.dataset.os);
      if (a) { e.preventDefault(); pick(a.dataset.pick); document.getElementById('os-' + a.dataset.pick).scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    });
  }
})();
