const root = document.querySelector("body, html");
const container = document.querySelector('.gg-container');
const images = document.querySelectorAll(".gg-box > .media");
const l = images.length;

for(var i = 0; i < l; i++) {
  images[i].addEventListener("click", function(e) {
    // The caption's title opens the example like the rest of the tile: on a wide
    // tile it sits right under the pointer, and it is the keyboard's way in.
    // Other links, and opening in a new tab, keep their own meaning.
    const link = e.target.closest('a');
    if (link) {
      if (!link.matches('.shot-link') || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
    }
    // A video showing its own controls (reduced motion) is being operated, not opened.
    if (e.target.tagName === 'VIDEO' && e.target.controls) return;

    const opener = this;
    var currentImg = this;
    // A modal <dialog>: the page behind is inert and Escape closes it natively.
    const parentItem = currentImg.parentElement, screenItem = document.createElement('dialog');
    if (!screenItem.showModal) {
      // Too old for <dialog>: the plain file beats a locked page.
      location.href = (this.querySelector('img, video') || this).src;
      return;
    }
    screenItem.id = "gg-screen";
    container.prepend(screenItem);
    if (parentItem.hasAttribute('data-theme')) screenItem.setAttribute("data-theme", "dark");

    root.style.overflow = 'hidden';
    screenItem.innerHTML =
      '<div class="gg-bar"><button type="button" class="gg-close gg-btn" aria-label="Close">&times;</button></div>' +
      '<div class="gg-image"></div>' +
      '<div class="gg-footer"><div class="gg-caption" aria-live="polite"></div><div class="gg-nav">' +
      '<button type="button" class="gg-prev gg-btn" aria-label="Previous example">&larr;</button>' +
      '<button type="button" class="gg-next gg-btn" aria-label="Next example">&rarr;</button>' +
      '</div></div>';

    const imgItem = screenItem.querySelector(".gg-image"), captionBox = screenItem.querySelector(".gg-caption"),
      prevBtn = screenItem.querySelector(".gg-prev"), nextBtn = screenItem.querySelector(".gg-next"),
      close = screenItem.querySelector(".gg-close");

    // The same words as the tile's hover overlay, which touch screens never see.
    // Copied as text: they come from gallery records and are not markup.
    function caption(item) {
      const name = item.querySelector('.shot-name, .shot-title'),
        description = item.querySelector('.shot-description'),
        link = item.querySelector('.shot-link');
      function line(tag, className, text) {
        const node = document.createElement(tag);
        node.className = className;
        node.textContent = text;
        captionBox.appendChild(node);
        return node;
      }
      captionBox.replaceChildren();
      if (name) line('p', 'gg-title', name.textContent);
      if (description) line('p', 'gg-description', description.textContent);
      if (link) {
        const permalink = line('a', 'gg-permalink', 'Link to this example');
        permalink.href = link.getAttribute('href');
        // Close, then go: the example is marked and scrolled to behind us.
        permalink.addEventListener('click', function (event) {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          currentImg = item;
          if (location.hash === permalink.hash) item.scrollIntoView({ block: 'start' });
          else location.hash = permalink.hash;
          screenItem.close();
        });
      }
      captionBox.hidden = !captionBox.firstChild;
      captionBox.scrollTop = 0;
    }

    // The nearest example that no filter hides.
    function neighbour(item, direction) {
      do item = item[direction]; while (item && !item.getClientRects().length);
      return item;
    }

    function show(item) {
      const focused = document.activeElement, inCaption = captionBox.contains(focused);
      currentImg = item;
      const media = item.querySelector('img, video') || item;
      let node;
      if (media.tagName === 'VIDEO') {
        node = document.createElement('video');
        node.muted = node.loop = node.playsInline = true;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) node.controls = true;
        else node.autoplay = true;
        node.setAttribute('aria-label', media.getAttribute('aria-label') || '');
      } else {
        node = document.createElement('img');
        node.alt = media.alt;
      }
      node.src = media.src;
      imgItem.replaceChildren(node);
      screenItem.setAttribute('aria-label', media.getAttribute('aria-label') || media.alt || 'Example');
      caption(item);
      prevBtn.hidden = !neighbour(item, 'previousElementSibling');
      nextBtn.hidden = !neighbour(item, 'nextElementSibling');
      // Focus must not vanish with the link or button it was on.
      if (inCaption) (captionBox.querySelector('a') || close).focus();
      else if (focused === prevBtn && prevBtn.hidden) (nextBtn.hidden ? close : nextBtn).focus();
      else if (focused === nextBtn && nextBtn.hidden) (prevBtn.hidden ? close : prevBtn).focus();
      // A caption taller than its box has to be reachable to be scrolled.
      if (captionBox.scrollHeight > captionBox.clientHeight) captionBox.tabIndex = 0;
      else captionBox.removeAttribute('tabindex');
    }

    function step(direction) {
      const item = neighbour(currentImg, direction);
      if (item) show(item);
    }
    function prev() { step('previousElementSibling'); }
    function next() { step('nextElementSibling'); }

    function onKey(e) {
      // Arrows belong to a focused video's controls, and up/down to a scrolling caption.
      if (e.target.tagName === 'VIDEO') return;
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && captionBox.contains(e.target)) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') prev();
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next();
    }

    // Back to where they were: the example last shown, or the one they opened
    // if a filter hides that one.
    function returnFocus() {
      const item = currentImg.getClientRects().length ? currentImg : opener;
      let target = item.querySelector('.shot-link, .gg-product-link');
      if (!target) {
        item.tabIndex = -1;
        target = item;
      }
      item.scrollIntoView({ block: 'nearest' });
      target.focus({ preventScroll: true });
    }

    screenItem.addEventListener("close", function () {
      root.style.overflow = 'auto';
      // Or every earlier lightbox keeps answering the arrow keys.
      root.removeEventListener("keydown", onKey);
      screenItem.remove();
      returnFocus();
    });
    screenItem.addEventListener("click", function(e) {
      // The space around the media closes it, as the backdrop always has.
      if (e.target === screenItem || e.target === imgItem || e.target.className === 'gg-bar') screenItem.close();
    });
    close.addEventListener("click", function () { screenItem.close(); });
    root.addEventListener("keydown", onKey);
    prevBtn.addEventListener("click", prev);
    nextBtn.addEventListener("click", next);
    screenItem.showModal();
    show(currentImg);
  });
}

function gridGallery (options) {
  if (options.selector) selector = document.querySelector(options.selector);
  if (options.darkMode) selector.setAttribute("data-theme", "dark");
  if (options.layout == "horizontal" || options.layout == "square") selector.setAttribute("data-layout", options.layout);
  if (options.gaplength) selector.style.setProperty('--gap-length', options.gaplength + 'px');
  if (options.rowHeight) selector.style.setProperty('--row-height', options.rowHeight + 'px');
  if (options.columnWidth) selector.style.setProperty('--column-width', options.columnWidth + 'px');
}