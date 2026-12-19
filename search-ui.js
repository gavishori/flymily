// Parts the search tabs share: the passengers picker and the "searches left this month" line.

const PEOPLE = {
  adults: ['מבוגר', 'מבוגרים'],
  children: ['ילד', 'ילדים'],
  infants: ['תינוק', 'תינוקות'],
};

function wirePeople(box) {
  const button = box.querySelector('.sx-who-btn');
  const panel = box.querySelector('.sx-pop');
  const inputs = [...panel.querySelectorAll('input[data-who]')];

  const sync = () => {
    button.textContent = inputs.map((input) => {
      const n = Number(input.value);
      const [one, many] = PEOPLE[input.dataset.who];
      return n === 0 ? '' : n === 1 ? `${one} אחד` : `${n} ${many}`;
    }).filter(Boolean).join(', ');
    inputs.forEach((input) => {
      const step = (by) => input.parentElement.querySelector(`[data-step="${by}"]`);
      step(-1).disabled = Number(input.value) <= Number(input.min);
      step(1).disabled = Number(input.value) >= Number(input.max);
    });
  };
  const toggle = (open) => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };

  button.addEventListener('click', () => toggle(panel.hidden));
  panel.addEventListener('click', (ev) => {
    const step = ev.target.closest('[data-step]');
    if (!step) return;
    const input = step.parentElement.querySelector('input');
    input.value = Number(input.value) + Number(step.dataset.step);
    sync();
  });
  // A typed number is brought back into range, so a closed picker never blocks the search
  panel.addEventListener('change', (ev) => {
    const input = ev.target;
    input.value = Math.min(Number(input.max), Math.max(Number(input.min), Math.round(Number(input.value)) || 0));
    sync();
  });
  box.addEventListener('sync', sync);
  document.addEventListener('pointerdown', (ev) => { if (!panel.hidden && !box.contains(ev.target)) toggle(false); });
  box.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !panel.hidden) { toggle(false); button.focus(); } });
  box.addEventListener('focusout', (ev) => { if (ev.relatedTarget && !box.contains(ev.relatedTarget)) toggle(false); });
  sync();
}

function init() {
  document.querySelectorAll('.sx-who').forEach(wirePeople);
  document.addEventListener('flymily:quota', ({ detail }) => {
    if (detail?.left == null) return;
    const line = document.getElementById('searchQuota');
    line.textContent = `נשארו ${detail.left} חיפושים החודש`;
    line.hidden = false;
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
