const root = document.querySelector("body, html");
const container = document.querySelector('.gg-container');
const images = document.querySelectorAll(".gg-box > .media");
const l = images.length;

for(var i = 0; i < l; i++) {
  images[i].addEventListener("click", function(e) {
    if (e.target.tagName === 'A' || e.target.closest('a')) return;
    // A video showing its own controls (reduced motion) is being operated, not opened.
    if (e.target.tagName === 'VIDEO' && e.target.controls) return;

    var currentImg = this;
    const parentItem = currentImg.parentElement, screenItem = document.createElement('div');
    screenItem.id = "gg-screen";
    container.prepend(screenItem);
    if (parentItem.hasAttribute('data-theme')) screenItem.setAttribute("data-theme", "dark");
    
    root.style.overflow = 'hidden';
    screenItem.innerHTML = '<div class="gg-image"></div><div class="gg-close gg-btn">&times</div><div class="gg-next gg-btn">&rarr;</div><div class="gg-prev gg-btn">&larr;</div>';
    
    const imgItem = screenItem.querySelector(".gg-image"), prevBtn = screenItem.querySelector(".gg-prev"), nextBtn = screenItem.querySelector(".gg-next"), close = screenItem.querySelector(".gg-close");

    function show(item) {
      currentImg = item;
      const media = item.querySelector('img, video') || item;
      let node;
      if (media.tagName === 'VIDEO') {
        node = document.createElement('video');
        node.className = 'media web';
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
      prevBtn.hidden = item === images[0];
      nextBtn.hidden = item === images[l - 1];
    }

    function prev() { if (currentImg.previousElementSibling) show(currentImg.previousElementSibling); }
    function next() { if (currentImg.nextElementSibling) show(currentImg.nextElementSibling); }

    function onKey(e) {
      if (e.keyCode == 37 || e.keyCode == 38) prev();
      if (e.keyCode == 39 || e.keyCode == 40) next();
      if (e.keyCode == 27 ) hide();
    }

    function hide() {
      root.style.overflow = 'auto';
      // Or every earlier lightbox keeps answering the arrow keys.
      root.removeEventListener("keydown", onKey);
      screenItem.remove();
    }

    screenItem.addEventListener("click", function(e) {
      if (e.target == this || e.target == close) hide();
    });
    root.addEventListener("keydown", onKey);
    prevBtn.addEventListener("click", prev);
    nextBtn.addEventListener("click", next);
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