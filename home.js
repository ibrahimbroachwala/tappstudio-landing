const dialog = document.getElementById('product');
function openProduct(card) {
  const name = card.querySelector('h3').textContent;
  const shots = card.dataset.shots.split('|');
  const path = new URL('.', card.querySelector('.icon').src).href;
  dialog.querySelector('h2').textContent = name;
  dialog.querySelector('p').textContent = card.dataset.detail;
  const links = dialog.querySelector('.links');
  links.replaceChildren();
  for (const store of card.querySelectorAll('.stores a:not(.web)')) {
    const link = document.createElement('a');
    link.href = store.href;
    link.textContent = store.querySelector('img').alt + ' ↗';
    links.append(link);
  }
  for (const [label, url] of [
    ['Website', card.dataset.url],
    ['Support', card.dataset.support],
  ]) {
    if (!url) continue;
    const link = document.createElement('a');
    link.href = url;
    link.textContent = label + ' ↗';
    links.append(link);
  }
  const devices = dialog.querySelector('.devices');
  const [mobile, desktop] = devices.querySelectorAll('button');
  devices.hidden = !card.hasAttribute('data-desktop');
  function showScreens(isDesktop) {
    mobile.setAttribute('aria-pressed', String(!isDesktop));
    desktop.setAttribute('aria-pressed', String(isDesktop));
    strip.classList.toggle('desktop', isDesktop);
    strip.replaceChildren(
      ...shots.map((alt, i) => {
        const image = new Image();
        if (isDesktop) {
          image.src = path + 'desktop-' + (i + 1) + '.webp';
        } else {
          const base = path + (card.dataset.gallery || '') + (i + 1);
          image.srcset = base + '-540.webp 1x, ' + base + '-1080.webp 2x';
          image.src = base + '-540.webp';
        }
        image.alt = name + ' — ' + alt;
        return image;
      }),
    );
    strip.scrollTo({ left: 0, behavior: 'instant' });
    updateArrows();
  }
  mobile.onclick = () => showScreens(false);
  desktop.onclick = () => showScreens(true);
  dialog.showModal();
  dialog.scrollTop = 0;
  showScreens(false);
}
const strip = dialog.querySelector('.gallery');
const [prev, next] = dialog.querySelectorAll('.controls button');
function updateArrows() {
  prev.disabled = strip.scrollLeft < 1;
  next.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
}
function stepGallery(direction) {
  const step = strip.firstChild.offsetWidth + parseFloat(getComputedStyle(strip).columnGap);
  strip.scrollBy({ left: direction * step });
}
prev.onclick = () => stepGallery(-1);
next.onclick = () => stepGallery(1);
strip.addEventListener('scroll', updateArrows);
strip.addEventListener('load', updateArrows, true);
addEventListener('resize', updateArrows);
dialog.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  stepGallery(event.key === 'ArrowRight' ? 1 : -1);
});

for (const card of document.querySelectorAll('.card')) {
  const name = card.querySelector('h3').textContent;
  const color = card.style.getPropertyValue('--tint');
  card.querySelector('.explore').onclick = () => openProduct(card);
  const choices = document.getElementById(card.closest('section').id + '-list');
  const item = document.createElement('button');
  item.setAttribute('aria-haspopup', 'dialog');
  item.style.setProperty('--tint', color);
  const platforms = [];
  if (card.querySelector('.stores a[href^="https://play.google.com/"]')) platforms.push('Android');
  if (card.querySelector('.stores a[href^="https://apps.apple.com/"]')) platforms.push('iOS');
  if (card.querySelector('.stores .web')) platforms.push('Website');
  const label = document.createElement('span');
  const subtitle = document.createElement('small');
  subtitle.textContent = platforms.join(' · ');
  label.append(name, subtitle);
  item.append(card.querySelector('.icon').cloneNode(), label);
  item.onclick = () => {
    closePicker(true);
    openProduct(card);
  };
  choices.append(item);
}

let expanded;
function closePicker(restoreFocus = false) {
  if (!expanded) return;
  const trigger = expanded;
  expanded = null;
  trigger.setAttribute('aria-expanded', 'false');
  trigger.nextElementSibling.hidden = true;
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

for (const trigger of document.querySelectorAll('.trigger')) {
  const choices = trigger.nextElementSibling;
  function showPicker() {
    closePicker();
    expanded = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    choices.hidden = false;
  }
  trigger.onclick = () => (expanded === trigger ? closePicker() : showPicker());
  trigger.parentElement.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && expanded) {
      event.preventDefault();
      closePicker(true);
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (!expanded) showPicker();
    const items = [...choices.querySelectorAll('button')];
    const index = items.indexOf(event.target);
    const down = event.key === 'ArrowDown';
    const next = index < 0 ? (down ? 0 : items.length - 1) : index + (down ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  });
}
function dismissOutside(event) {
  if (expanded && !expanded.parentElement.contains(event.target)) closePicker();
}
document.addEventListener('pointerdown', dismissOutside);
document.addEventListener('focusin', dismissOutside);
