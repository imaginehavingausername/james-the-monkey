(() => {
  "use strict";

  const SITE_ROOT = new URL(".", document.baseURI);
  const DAYS_DIR = new URL("days/", SITE_ROOT).href.replace(/\/$/, "");
  const INDEX_URL = `${DAYS_DIR}/index.json`;
  const HOME_TITLE = "James the Monkey | A Daily Illustrated Story";
  // Same markup as LISTEN_ICONS in scripts/build.py: a speaker while idle, pause while playing.
  const LISTEN_ICONS =
    '<svg class="icon-listen" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M3.5 9h3l5-4v14l-5-4h-3z" /><path d="M15 9.5a3.5 3.5 0 0 1 0 5" />' +
    '<path d="M18 6.5a7.8 7.8 0 0 1 0 11" /></svg>' +
    '<svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M9.5 6v12M14.5 6v12" /></svg>';
  // The narration script on the Mac uploads readings to Cloudflare R2 and lists them in one
  // JSON file there (see README). An entry's own `audio` field, if it has one, wins.
  const NARRATION_INDEX = (document.querySelector('meta[name="narration-index"]')?.content || "").trim();

  const els = {
    main: document.getElementById("main"),
    nav: document.getElementById("story-nav"),
    prevBtn: document.getElementById("prev-btn"),
    nextBtn: document.getElementById("next-btn"),
    jumpSelect: document.getElementById("jump-select"),
    todayBtn: document.getElementById("today-btn"),
    shareBtn: document.getElementById("share-btn"),
    shareTooltip: document.getElementById("share-tooltip"),
    shareFallback: document.getElementById("share-link-fallback"),
    dayCounter: document.getElementById("day-counter"),
    homeLink: document.getElementById("home-link"),
  };

  /** @type {{day:number, date:string, title:string}[]} sorted ascending by day */
  let index = [];
  let currentPos = -1; // position within `index`
  let navigationRequest = 0;
  let tooltipTimer;
  const entryCache = new Map(); // day number -> full entry payload

  // ---------- rendering: states ----------

  function renderLoading() {
    els.main.innerHTML = `<div class="state state-loading"><p>Finding today's page&hellip;</p></div>`;
  }

  function renderEmpty() {
    els.main.innerHTML = `
      <div class="state state-empty">
        <p>James hasn't started his journey yet. Check back soon for the first page.</p>
      </div>`;
    els.nav.hidden = true;
    els.dayCounter.textContent = "";
  }

  function renderError(message, onRetry) {
    els.main.innerHTML = `
      <div class="state state-error">
        <p>${message}</p>
        <button class="retry-btn" type="button">Try again</button>
      </div>`;
    els.main.querySelector(".retry-btn").addEventListener("click", onRetry);
  }

  function paragraphsFromStory(story) {
    // Handle both literal \n\n (which might come from JSON as \\n\\n) 
    // and actual newline characters.
    return story
      .replace(/\\n/g, "\n")
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join("");
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Twin of audio_src() in scripts/build.py. The optional `audio` field is an absolute
  // http(s) URL (audio hosted elsewhere) or a path inside days/; anything else is ignored.
  function audioUrl(audio) {
    if (typeof audio !== "string" || !audio.trim()) return "";
    const value = audio.trim();
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(value)) {
      try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && url.host ? url.href : "";
      } catch (_) {
        return "";
      }
    }
    return `${DAYS_DIR}/${value.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/")}`;
  }

  function formatDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00`);
    return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  }

  function renderEntry(entry, direction, { latest = false } = {}) {
    const pageTitle = `Day ${entry.day}: ${entry.title} | James the Monkey`;
    // The homepage keeps its own title and canonical so search engines index it
    // as the site's front page rather than as a copy of the newest entry.
    const pageUrl = latest ? SITE_ROOT.href : entryUrl(entry.day).href;
    document.title = latest ? HOME_TITLE : pageTitle;
    document.getElementById("meta-og-url")?.setAttribute("content", pageUrl);
    document.getElementById("canonical-url")?.setAttribute("href", pageUrl);
    
    // Update meta tags for social share previews
    const metaOgTitle = document.getElementById("meta-og-title");
    const metaTwitterTitle = document.getElementById("meta-twitter-title");
    if (metaOgTitle) metaOgTitle.setAttribute("content", pageTitle);
    if (metaTwitterTitle) metaTwitterTitle.setAttribute("content", pageTitle);

    const desc = entry.story ? entry.story.replace(/\\n/g, " ").slice(0, 150) + "..." : "A new chapter in James's story, every day.";
    const metaOgDesc = document.getElementById("meta-og-desc");
    const metaTwitterDesc = document.getElementById("meta-twitter-desc");
    if (metaOgDesc) metaOgDesc.setAttribute("content", desc);
    if (metaTwitterDesc) metaTwitterDesc.setAttribute("content", desc);

    if (entry.image) {
      const imageUrl = new URL(`${DAYS_DIR}/${entry.image}`, location.href).toString();
      const metaOgImage = document.getElementById("meta-og-image");
      const metaTwitterImage = document.getElementById("meta-twitter-image");
      if (metaOgImage) metaOgImage.setAttribute("content", imageUrl);
      if (metaTwitterImage) metaTwitterImage.setAttribute("content", imageUrl);
    }

    const audio = audioUrl(entry.audio);
    const listen = audio ? listenButton(audio) : "";
    const wrap = document.createElement("article");
    wrap.className = "entry" + (direction === "older" ? " dir-older" : "");
    wrap.dataset.day = String(entry.day);
    wrap.innerHTML = `
      <div class="entry-meta">
        <p class="entry-date"><time datetime="${escapeHtml(entry.date)}">${formatDate(entry.date)}</time></p>
        ${listen}
      </div>
      <h1 class="entry-title">${escapeHtml(entry.title)}</h1>
      <div class="entry-image-wrap">
        <img src="${DAYS_DIR}/${encodeURIComponent(entry.image)}" alt="${escapeHtml(entry.title)}" />
      </div>
      <div class="entry-story">${paragraphsFromStory(entry.story)}</div>
      <p class="entry-location">${escapeHtml(entry.location)}</p>
    `;
    els.main.replaceChildren(wrap);
    attachSwipe(wrap);
    if (!audio) offerNarration(wrap);
  }

  function listenButton(src) {
    return `<button class="listen-btn" type="button" data-audio="${escapeHtml(src)}" data-state="idle" aria-label="Listen to this entry">${LISTEN_ICONS}</button>`;
  }

  // ---------- data loading ----------

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.json();
  }

  async function loadIndex() {
    // Cache-bust: GitHub Pages sets Cache-Control: max-age=600 on everything it
    // serves and gives no way to override it, so a plain fetch -- even with
    // {cache:"no-store"} -- can still get a stale copy back from GitHub's own
    // CDN edge cache. A changing query string makes it a "new" URL as far as
    // that CDN cache is concerned, forcing a real fetch of the current file.
    const raw = await fetchJson(`${INDEX_URL}?_=${Date.now()}`);
    index = [...raw].sort((a, b) => a.day - b.day);
  }

  async function loadEntry(dayNumber) {
    if (entryCache.has(dayNumber)) return entryCache.get(dayNumber);
    const entry = await fetchJson(`${DAYS_DIR}/day${dayNumber}.json`);
    entryCache.set(dayNumber, entry);
    return entry;
  }

  // ---------- navigation ----------

  function populateJumpSelect() {
    els.jumpSelect.innerHTML = index
      .map((e) => `<option value="${e.day}">Day ${e.day} — ${formatDate(e.date)}</option>`)
      .reverse()
      .join("");
  }

  function updateNavState() {
    els.prevBtn.disabled = currentPos <= 0;
    els.nextBtn.disabled = currentPos >= index.length - 1;
    els.jumpSelect.value = String(index[currentPos].day);
    els.todayBtn.hidden = currentPos === index.length - 1;
    els.dayCounter.textContent = `Day ${index[currentPos].day} of ${index.length}`;
  }

  async function goTo(pos, direction, { latest = false, prerendered = null } = {}) {
    if (pos < 0 || pos >= index.length) return;
    const request = ++navigationRequest;
    currentPos = pos;
    const isLatest = currentPos === index.length - 1;
    els.shareFallback.hidden = true;
    const dayNumber = index[currentPos].day;
    updateNavState();
    if (prerendered && Number(prerendered.dataset.day) === dayNumber) {
      // The build already wrote this entry into the page; keep it instead of
      // flashing a loading state and fetching the same story again.
      attachSwipe(prerendered);
      offerNarration(prerendered);
      history.replaceState(null, "", isLatest || latest ? SITE_ROOT : entryUrl(dayNumber));
      els.shareBtn.disabled = false;
      return;
    }
    els.shareBtn.disabled = true;
    stopNarration(); // the reading belongs to the entry being replaced
    renderLoading();
    try {
      const entry = await loadEntry(dayNumber);
      if (request !== navigationRequest) return;
      renderEntry(entry, direction, { latest: isLatest || latest });
      history.replaceState(null, "", isLatest || latest ? SITE_ROOT : entryUrl(dayNumber));
      els.shareBtn.disabled = false;
    } catch (err) {
      if (request !== navigationRequest) return;
      renderError("Couldn't load that entry — check your connection.", () => goTo(pos, direction, { latest }));
    }
  }

  function entryUrl(dayNumber) {
    return new URL(`entries/day-${dayNumber}/`, SITE_ROOT);
  }

  function showShareMessage(message) {
    if (!els.shareTooltip) return;
    clearTimeout(tooltipTimer);
    els.shareTooltip.textContent = message;
    els.shareTooltip.style.opacity = "1";
    tooltipTimer = setTimeout(() => { els.shareTooltip.style.opacity = "0"; }, 2500);
  }

  function goPrev() {
    goTo(currentPos - 1, "older");
  }

  function goNext() {
    goTo(currentPos + 1, "newer");
  }

  function goToday() {
    goTo(index.length - 1, "newer", { latest: true });
  }

  // Re-checks for new content when the tab comes back to life -- whether
  // that's a genuine reload, or the browser silently resuming a page it had
  // frozen/discarded in the background (which does NOT re-run init(), so
  // without this a long-lived tab can be stuck showing whatever was newest
  // the moment it was first opened, forever).
  async function refreshIfStale() {
    const wasAtLatest = currentPos === index.length - 1;
    const previousIndex = index;
    const requestAtRefresh = navigationRequest;
    const previousNewestDay = index.length ? index[index.length - 1].day : null;
    // Readings may have been uploaded since the tab was opened.
    narrationIndex = null;
    offerNarration(els.main.querySelector(".entry[data-day]"));
    try {
      await loadIndex();
    } catch (err) {
      return; // transient network hiccup -- leave whatever's already on screen alone
    }
    populateJumpSelect();
    const newestDay = index.length ? index[index.length - 1].day : null;
    if (wasAtLatest && requestAtRefresh === navigationRequest && newestDay !== null &&
        newestDay !== previousNewestDay && !isNarrating()) {
      // They were already looking at "today" -- follow it forward to the new today,
      // unless they're listening to it (e.g. coming back to the tab mid-reading).
      goTo(index.length - 1, "newer", { latest: true });
      return;
    }
    // Otherwise leave them exactly where they were (don't yank someone out of
    // an old entry they're reading), just re-sync the position pointer and
    // nav bar in case the day count changed underneath them.
    const day = previousIndex[currentPos]?.day ?? previousNewestDay;
    const pos = index.findIndex((e) => e.day === day);
    if (pos !== -1) {
      currentPos = pos;
      updateNavState();
    }
  }

  function attachRefreshOnReturn() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refreshIfStale();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) refreshIfStale();
    });
  }

  // ---------- narration ----------

  // One shared player for whichever entry is on screen. preload="none" means no audio
  // is downloaded until someone presses the button.
  const narration = new Audio();
  narration.preload = "none";
  let narrationButton = null; // the .listen-btn the loaded reading belongs to
  let narrationStatus = null; // screen-reader announcements

  const LISTEN_LABELS = {
    idle: "Listen to this entry",
    loading: "Pause reading",
    playing: "Pause reading",
    paused: "Resume reading",
    error: "Reading unavailable. Try again",
  };

  function setListenState(state) {
    if (!narrationButton) return;
    narrationButton.dataset.state = state;
    narrationButton.setAttribute("aria-label", LISTEN_LABELS[state]);
    if ("mediaSession" in navigator) {
      const playback = state === "playing" || state === "loading" ? "playing" : state === "paused" ? "paused" : "none";
      navigator.mediaSession.playbackState = playback;
    }
  }

  function setListenProgress(fraction) {
    narrationButton?.style.setProperty("--progress", String(fraction));
  }

  function announce(message) {
    if (!narrationStatus) {
      narrationStatus = document.createElement("p");
      narrationStatus.className = "visually-hidden";
      narrationStatus.setAttribute("role", "status");
      document.body.append(narrationStatus);
    }
    narrationStatus.textContent = message;
  }

  // day number -> reading URL, from the R2 list. Fetched once per page view (and again when
  // a tab comes back), never cached by Cloudflare's edge because it's JSON.
  let narrationIndex = null;
  const READING_FILE = /^[a-z0-9][a-z0-9._-]*\.(mp3|m4a|aac|ogg|opus|wav|webm)$/i;

  function loadNarrationIndex() {
    if (!NARRATION_INDEX) return Promise.resolve(new Map());
    if (!narrationIndex) {
      const request = fetch(new URL(NARRATION_INDEX, document.baseURI), { credentials: "omit" })
        .then((res) => {
          if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
          return res.json();
        })
        .then(parseNarrationIndex)
        .catch(() => {
          if (narrationIndex === request) narrationIndex = null; // try again on the next entry
          return new Map();
        });
      narrationIndex = request;
    }
    return narrationIndex;
  }

  function parseNarrationIndex(data) {
    const base = new URL(NARRATION_INDEX, document.baseURI);
    const readings = new Map();
    const days = data && typeof data.days === "object" && data.days ? data.days : {};
    for (const [day, item] of Object.entries(days)) {
      // A bare file name only: readings must sit next to the list, on the same host.
      const file = item && typeof item === "object" ? item.file : null;
      if (/^\d+$/.test(day) && typeof file === "string" && READING_FILE.test(file)) {
        readings.set(Number(day), new URL(file, base).href);
      }
    }
    return readings;
  }

  async function offerNarration(article) {
    if (!article || article.querySelector(".listen-btn")) return;
    const src = (await loadNarrationIndex()).get(Number(article.dataset.day));
    const meta = article.querySelector(".entry-meta");
    // The reader may have moved on, or another call added the button, while the list loaded.
    if (!src || !meta || !article.isConnected || article.querySelector(".listen-btn")) return;
    meta.insertAdjacentHTML("beforeend", listenButton(src));
    const button = meta.lastElementChild;
    button.classList.add("is-arriving");
    button.addEventListener("animationend", () => button.classList.remove("is-arriving"), { once: true });
  }

  function isNarrating() {
    return Boolean(narrationButton) && !narration.paused;
  }

  function stopNarration() {
    if (narrationButton) {
      setListenState("idle");
      setListenProgress(0);
    }
    narrationButton = null;
    if (narration.getAttribute("src")) {
      narration.pause();
      narration.removeAttribute("src");
      narration.load(); // abandons any download still in progress
    }
  }

  function failNarration() {
    if (!narrationButton) return;
    setListenState("error");
    setListenProgress(0);
    announce("Couldn't play the reading. Try again later.");
  }

  function describeNarration(button) {
    const article = button.closest(".entry");
    if (!article || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    const image = article.querySelector(".entry-image-wrap img")?.src;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `Day ${article.dataset.day}: ${article.querySelector(".entry-title")?.textContent ?? ""}`,
      artist: "James the Monkey",
      artwork: image ? [{ src: image }] : [],
    });
  }

  function toggleNarration(button) {
    // data-audio is absolute when app.js rendered the entry, and relative to the site
    // root (the page's <base>) when the build prerendered it.
    const source = new URL(button.dataset.audio, document.baseURI).href;
    if (narrationButton !== button || narration.src !== source) {
      stopNarration();
      narrationButton = button;
      narration.src = source;
      describeNarration(button);
      if (typeof window.gtag === "function") {
        window.gtag("event", "narration_play", { day: Number(button.closest(".entry")?.dataset.day) });
      }
    }
    // After a failed load the element can still report paused === false, so an error
    // always means "try again" rather than "pause".
    if (!narration.paused && !narration.error) {
      narration.pause();
      return;
    }
    if (narration.error) narration.load();
    announce("");
    setListenState("loading");
    narration.play()?.catch((err) => {
      // AbortError: playback was interrupted on purpose, e.g. by moving to another entry.
      if (err?.name !== "AbortError") failNarration();
    });
  }

  function attachNarration() {
    announce(""); // create the live region up front so later messages are read out
    els.main.addEventListener("click", (e) => {
      const button = e.target.closest(".listen-btn");
      if (button) toggleNarration(button);
    });
    narration.addEventListener("playing", () => setListenState("playing"));
    narration.addEventListener("waiting", () => {
      if (!narration.paused) setListenState("loading");
    });
    narration.addEventListener("pause", () => {
      // Reaching the end also fires "pause"; "ended" resets the button instead.
      if (!narration.ended && narrationButton?.dataset.state !== "error") setListenState("paused");
    });
    narration.addEventListener("ended", () => {
      setListenState("idle");
      setListenProgress(0);
    });
    narration.addEventListener("timeupdate", () => {
      const { currentTime, duration } = narration;
      if (Number.isFinite(duration) && duration > 0) setListenProgress(Math.min(1, currentTime / duration));
    });
    narration.addEventListener("error", () => {
      if (narration.getAttribute("src")) failNarration();
    });
    if ("mediaSession" in navigator) {
      // Lock-screen and headphone controls.
      try {
        navigator.mediaSession.setActionHandler("play", () => {
          if (narrationButton) toggleNarration(narrationButton);
        });
        navigator.mediaSession.setActionHandler("pause", () => narration.pause());
      } catch (_) {
        // Older browsers reject some actions; the on-page button still works.
      }
    }
  }

  // ---------- input handling ----------

  function attachSwipe(target) {
    let startX = null;
    let startY = null;

    target.addEventListener(
      "touchstart",
      (e) => {
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      },
      { passive: true }
    );

    target.addEventListener(
      "touchend",
      (e) => {
        if (startX === null) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        startX = null;
        if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy)) return; // not a horizontal swipe
        if (dx < 0) goNext();
        else goPrev();
      },
      { passive: true }
    );
  }

  function attachKeyboard() {
    window.addEventListener("keydown", (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowLeft") goPrev();
      if (e.key === "ArrowRight") goNext();
    });
  }

  function attachControls() {
    els.prevBtn.addEventListener("click", goPrev);
    els.nextBtn.addEventListener("click", goNext);
    els.todayBtn.addEventListener("click", goToday);
    els.shareBtn.addEventListener("click", async () => {
      const url = entryUrl(index[currentPos].day).toString();
      try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(url);
        showShareMessage("Share link copied to clipboard");
      } catch (_) {
        showShareMessage("Copy the link below");
        els.shareFallback.hidden = false;
        els.shareFallback.value = url;
        els.shareFallback.focus();
        els.shareFallback.select();
      }
    });
    els.jumpSelect.addEventListener("change", () => {
      const day = Number(els.jumpSelect.value);
      const pos = index.findIndex((e) => e.day === day);
      const direction = pos > currentPos ? "newer" : "older";
      goTo(pos, direction);
    });
    els.homeLink.addEventListener("click", (e) => {
      e.preventDefault();
      goToday();
    });
    window.addEventListener("hashchange", () => {
      const match = location.hash.match(/^#day-(\d+)$/);
      if (!match) return;
      const day = Number(match[1]);
      const pos = index.findIndex((e) => e.day === day);
      if (pos !== -1 && pos !== currentPos) {
        const direction = pos > currentPos ? "newer" : "older";
        goTo(pos, direction);
      }
    });
  }

  // ---------- boot ----------

  async function init() {
    const prerendered = els.main.querySelector(".entry[data-day]");
    if (!prerendered) renderLoading();
    else offerNarration(prerendered); // without waiting for the archive index
    try {
      await loadIndex();
    } catch (err) {
      // A prerendered entry is still readable without the archive index.
      if (!prerendered) renderError("Couldn't load the archive — check your connection.", init);
      return;
    }

    if (index.length === 0) {
      renderEmpty();
      return;
    }

    populateJumpSelect();
    els.nav.hidden = false;
    attachControls();
    attachKeyboard();
    attachRefreshOnReturn();

    const match = location.hash.match(/^#day-(\d+)$/);
    const staticDay = document.querySelector('meta[name="james-day"]')?.content;
    const requestedDay = match ? Number(match[1]) : staticDay ? Number(staticDay) : null;

    // Preserve direct entry and legacy fragment links; the homepage follows the newest day.

    const startPos = requestedDay !== null ? index.findIndex((e) => e.day === requestedDay) : -1;

    await goTo(startPos !== -1 ? startPos : index.length - 1, "newer", { latest: startPos === -1, prerendered });
  }

  // Outside init() so a retry after a failed load doesn't attach it twice, and so a
  // prerendered entry can be played before the archive index arrives.
  attachNarration();
  init();
})();
