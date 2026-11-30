
const $ = (selector) => document.querySelector(selector);

const state = {
  user: null,
  profiles: [],
  activeProfile: null,
  titles: [],
  favorites: [],
  favoritesSearch: "",
  favoritesSort: "added-desc",
  trendingTitles: [],
  trendingLoaded: false,
  filmsOfMoment: [],
  seriesOfMoment: [],
  animeOfMoment: [],
  cartoonsOfMoment: [],
  topRatedTitles: [],
  topRatedLoaded: false,
  weeklyPick: null,
  weeklyPickLoaded: false,
  heroTitles: [],
  heroIndex: 0,
  heroTimer: null,
  requests: [],
  requestsLoading: false,
  requestSearchResults: [],
  requestSearchTimer: null,
  filter: "all",
  view: "home",
  search: "",
  loading: false,
  catalogLoading: true,
  catalogLoadError: "",
  visibleLimit: 120
};

let titlesLoadPromise = null;

const backdrop = $("#modalBackdrop");

const ROUTES = { home: "/", catalogue: "/catalogue", shorts: "/shorts", favorites: "/ma-liste", tv: "/tv", requests: "/demandes", space: "/mon-espace", news: "/nouveautes", dmca: "/dmca", conditions: "/conditions" };
function setRoute(path, replace = false) {
  if (window.location.pathname === path) return;
  window.history[replace ? "replaceState" : "pushState"]({}, "", path);
}
function goToView(view, options = {}) {
  const detailPage = $("#titleDetailPage");
  document.body.classList.remove("title-detail-route");
  document.title = "PopCiné 🍿";
  if (detailPage) { detailPage.hidden = true; detailPage.replaceChildren(); }
  const shortsPathMatch = view === "shorts" ? window.location.pathname.match(/^\/shorts\/(\d+)$/) : null;
  setRoute(shortsPathMatch ? shortsPathMatch[0] : (ROUTES[view] || "/"), Boolean(options.replace));
  if (view === "news" || view === "dmca" || view === "conditions") { state.view = view; state.filter = "all"; state.search = ""; render(); if (!options.noScroll) window.scrollTo({ top: 0, behavior: "smooth" }); return; }
  if (view === "favorites") return loadFavorites(false);
  if (view === "space") return openMySpace(false);
  if (view === "tv") { if (String(state.user?.email || "").toLowerCase() !== "mazuu.bs@gmail.com") { state.view = "home"; setRoute("/", true); render(); return; } state.view = "tv"; state.filter = "all"; state.search = ""; render(); window.loadTvChannels?.(); if (!options.noScroll) window.scrollTo({ top: 0, behavior: "smooth" }); return; }
  if (view === "shorts") { state.view = "shorts"; state.filter = "all"; state.search = ""; render(); window.loadShortsFeed?.(); if (!options.noScroll) window.scrollTo({ top: 0, behavior: "smooth" }); return; }
  if (view === "requests") {
    state.view = "requests"; state.filter = "all"; state.search = ""; state.requestsLoading = true;
    render(); if (!options.noScroll) window.scrollTo({ top: 0, behavior: "smooth" });
    loadRequests(); return;
  }
  state.view = view === "catalogue" ? "catalogue" : "home";
  state.filter = "all";
  state.search = "";
  $("#searchInput").value = "";
  $("#catalogueSearchInput").value = "";
  $("#desktopCatalogueSearchInput").value = "";
  if (state.view === "catalogue") {
    if (state.titles.length) {
      // Le catalogue est déjà disponible : ne pas relancer une requête inutile.
      state.catalogLoading = false;
      state.catalogLoadError = "";
      render();
    } else if (options.noLoad) {
      // init() vient déjà de tenter le chargement : garder son éventuel message d'erreur.
      state.catalogLoading = false;
      render();
    } else {
      // Comme Demandes : le loader démarre à l'ouverture du catalogue.
      state.catalogLoading = true;
      state.catalogLoadError = "";
      render();
      loadTitles();
    }
  } else {
    render();
  }
  if (!options.noScroll) window.scrollTo({ top: 0, behavior: "smooth" });
}
function handleRouteChange() {
  closeModal();
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const titleRoute = path.match(/^\/(film|serie|anime|dessin|jeunesse|kdrama)\/(\d+)$/);
  if (titleRoute) { openTitle(titleRoute[2], { fromRoute: true }); return; }
  if (path === ROUTES.news) return goToView("news", { replace: true });
  if (path === ROUTES.dmca) return goToView("dmca", { replace: true });
  if (path === ROUTES.conditions) return goToView("conditions", { replace: true });
  if (path === ROUTES.catalogue) return goToView("catalogue", { replace: true });
  if (path === ROUTES.tv) return goToView("tv", { replace: true });
  if (path === ROUTES.shorts || /^\/shorts\/\d+$/.test(path)) return goToView("shorts", { replace: true });
  if (path === ROUTES.favorites) return loadFavorites(false);
  if (path === ROUTES.requests) return goToView("requests", { replace: true });
  if (path === ROUTES.space) return openMySpace(false);
  closeModal();
  goToView("home", { replace: true });
}
window.addEventListener("popstate", handleRouteChange);
const modalContent = $("#modalContent");

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers
    }
  });

  const raw = await response.text().catch(() => "");
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = {};
  }

  if (!response.ok) {
    const serverMessage = typeof data.error === "string" && data.error.trim()
      ? data.error.trim()
      : raw.trim() && raw.trim().length < 240
        ? raw.trim()
        : `Erreur serveur (HTTP ${response.status}).`;
    throw new Error(serverMessage);
  }

  if (!raw) return {};
  if (!Object.keys(data).length && raw.trim()) {
    throw new Error("Réponse serveur illisible. Réessaie dans un instant.");
  }
  return data;
}

function toast(message) {
  const el = $("#toast");
  if (!el) return;

  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toast.timer);

  toast.timer = setTimeout(() => {
    el.classList.remove("show");
  }, 2800);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function typeLabel(type) {
  return ({
    film: "Film",
    serie: "Série",
    anime: "Anime",
    dessin: "Dessin animé",
    jeunesse: "Jeunesse",
    kdrama: "K-Drama",
    documentaire: "Documentaire",
    comedie: "Comédie",
    crime: "Policier & Crime",
    drame: "Drame",
    fantastique: "Fantastique",
    horreur: "Horreur",
    mystere: "Mystère",
    romance: "Romance",
    sciencefiction: "Science-fiction",
    thriller: "Thriller",
    action: "Action",
    aventure: "Aventure",
    histoire: "Historique",
    guerre: "Guerre",
    western: "Western",
    musique: "Musique",
    reality: "Télé-réalité",
    talkshow: "Talk-show",
  })[type] || "Autre";
}

function posterStyle(title) {
  const value = typeof title.poster === "string" ? title.poster.trim() : "";
  if (/^https:\/\//i.test(value)) {
    // Utilise une propriété inline directe, comme l'aperçu de l'Admin.
    return `background-image:linear-gradient(0deg,rgba(5,7,10,.58),transparent 60%),url("${escapeHtml(value)}");background-position:center;background-size:cover;background-repeat:no-repeat`;
  }
  return "background-image:linear-gradient(145deg,#30414c,#121722 60%,#9b7770)";
}

function card(title) {
  const posterImage = typeof title.poster === "string" && /^https:\/\//i.test(title.poster.trim())
    ? `<img src="${escapeHtml(title.poster.trim())}" alt="Affiche de ${escapeHtml(title.name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:0">`
    : "";
  if (state.view === "favorites") {
    const addedAt = title.addedAt ? new Date(title.addedAt) : null;
    let addedLabel = "Ajouté à ta liste";
    if (addedAt && !Number.isNaN(addedAt.getTime())) {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const addedDay = new Date(addedAt.getFullYear(), addedAt.getMonth(), addedAt.getDate());
      const dayDiff = Math.round((today - addedDay) / 86400000);
      if (dayDiff === 0) addedLabel = "Ajouté aujourd’hui";
      else if (dayDiff === 1) addedLabel = "Ajouté hier";
      else addedLabel = "Ajouté le " + addedAt.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
    }
    return `<article class="title-card favorites-title-card" data-title="${escapeHtml(title.id)}" data-preview-name="${escapeHtml(title.name)}" data-preview-type="${escapeHtml(typeLabel(title.type))}" data-preview-year="${escapeHtml(title.year || "")}" data-preview-backdrop="${escapeHtml(title.backdrop || "")}" data-preview-rating="${escapeHtml(title.rating || "")}" data-preview-description="">
      <div class="poster" style="${posterStyle(title)}">${posterImage}<span class="poster-play"><span class="poster-play-icon" aria-hidden="true"></span></span></div>
      <div class="card-info favorites-card-info"><span class="card-title favorites-card-title">${escapeHtml(title.name)}</span><span class="favorites-added-date">${escapeHtml(addedLabel)}</span></div>
    </article>`;
  }
    return `
    <article class="title-card" data-title="${escapeHtml(title.id)}" data-preview-name="${escapeHtml(title.name)}" data-preview-type="${escapeHtml(typeLabel(title.type))}" data-preview-year="${escapeHtml(title.year || "")}" data-preview-backdrop="${escapeHtml(title.backdrop || "")}" data-preview-rating="${escapeHtml(title.rating || "")}" data-preview-description="${escapeHtml(title.description || title.genre || "Découvre ce contenu sur PopCiné.")}">
      <div class="poster" style="${posterStyle(title)}">
        ${posterImage}
        <span class="poster-badge">
          ${escapeHtml(typeLabel(title.type))}
        </span>
        <span class="poster-play"><span class="poster-play-icon" aria-hidden="true"></span></span>

      </div>

      <div class="card-info">
        <div class="card-title-row">
          <span class="card-title">
            ${escapeHtml(title.name)}
          </span>

          <span class="card-year">
            ${escapeHtml(title.year || "")}
          </span>
        </div>

        <div class="card-sub">
          ${escapeHtml(title.genre || "À découvrir")}
          ${title.rating
            ? " · " + escapeHtml(title.rating)
            : ""}
        </div>
      </div>
    </article>
  `;
}


// Aperçu au survol : la carte reste dans le flux et laisse la place aux voisines.
let posterPreviewTimer = null;
let posterPreviewClickTitle = null;
let posterPreviewPendingCard = null;
let posterPreviewCloseTimer = null;
let activePosterCard = null;
let posterPreviewRequest = 0;
let activePosterVisual = null;
let activePosterInfo = null;
let activePosterPlaceholder = null;
let activePosterOriginalStyle = "";
let activePosterOriginalImage = null;
let activePosterOriginalBadgeStyle = null;
let activePosterOriginalPlayStyle = null;
let activePosterOriginalCardMinHeight = "";
let activePosterOriginalCardInfoStyle = "";
let activePosterOriginalRect = null;
let activePosterOriginalBorderRadius = "";
function finishPosterPreviewClose(card) {
  const poster = activePosterVisual;
  if (poster && activePosterPlaceholder && activePosterPlaceholder.parentNode) {
    activePosterPlaceholder.parentNode.insertBefore(poster, activePosterPlaceholder);
    activePosterPlaceholder.remove();
    poster.style.cssText = activePosterOriginalStyle;
    const restoredBadge = poster.querySelector(".poster-badge");
    const restoredPlay = poster.querySelector(".poster-play");
    if (restoredBadge && activePosterOriginalBadgeStyle !== null) restoredBadge.style.cssText = activePosterOriginalBadgeStyle;
    if (restoredPlay && activePosterOriginalPlayStyle !== null) restoredPlay.style.cssText = activePosterOriginalPlayStyle;
    if (activePosterOriginalImage) {
      const image = poster.querySelector("img");
      if (image) {
        if (activePosterOriginalImage.src === null) image.removeAttribute("src");
        else image.setAttribute("src", activePosterOriginalImage.src);
        image.style.cssText = activePosterOriginalImage.style;
      }
    }
  } else if (poster) {
    poster.remove();
  }
  if (activePosterInfo) activePosterInfo.remove();
  if (card) {
    const restoredCardInfo = card.querySelector(":scope > .card-info");
    if (restoredCardInfo) restoredCardInfo.style.cssText = activePosterOriginalCardInfoStyle;
    card.style.minHeight = activePosterOriginalCardMinHeight;
    card.classList.remove("is-previewing", "is-preview-closing");
  }
  activePosterVisual = null;
  activePosterInfo = null;
  activePosterPlaceholder = null;
  activePosterOriginalStyle = "";
  activePosterOriginalImage = null;
  activePosterOriginalBadgeStyle = null;
  activePosterOriginalPlayStyle = null;
  activePosterOriginalCardMinHeight = "";
  activePosterOriginalCardInfoStyle = "";
  activePosterOriginalRect = null;
  activePosterOriginalBorderRadius = "";
  if (activePosterCard === card) activePosterCard = null;
}
function closePosterPreview() {
  posterPreviewRequest++;
  if (posterPreviewTimer) clearTimeout(posterPreviewTimer);
  posterPreviewTimer = null;
  if (!activePosterCard) return;
  const card = activePosterCard;
  // Ne relance pas la fermeture à chaque mouvement de souris : sinon le timer est repoussé sans fin.
  if (card.classList.contains("is-preview-closing")) return;
  if (posterPreviewCloseTimer) clearTimeout(posterPreviewCloseTimer);
  card.classList.add("is-preview-closing");
  // La grille reprend d'abord sa vraie géométrie. On vise ensuite le placeholder
  // dans sa position actuelle (qui peut avoir bougé avec le rééquilibrage des cartes),
  // plutôt que l'ancien rectangle mémorisé : cela évite le petit saut au raccord final.
  card.classList.remove("is-previewing");
  const destination = activePosterPlaceholder && activePosterPlaceholder.isConnected
    ? activePosterPlaceholder.getBoundingClientRect()
    : activePosterOriginalRect;
  // Force le recalcul après le rééquilibrage de la grille avant de lancer le retour.
  if (activePosterVisual) activePosterVisual.getBoundingClientRect();
  // Garde le backdrop pendant toute la rétraction : l'affiche originale revient
  // progressivement pendant le même mouvement.
  if (activePosterVisual && activePosterOriginalImage) {
    const image = activePosterVisual.querySelector("img");
    if (image) image.style.opacity = "1";
  }
  // L'affiche suit exactement la place que le placeholder occupe maintenant.
  if (activePosterVisual && destination) {
    const rect = destination;
    activePosterVisual.style.top = rect.top + "px";
    activePosterVisual.style.left = rect.left + "px";
    activePosterVisual.style.width = rect.width + "px";
    activePosterVisual.style.height = rect.height + "px";
    activePosterVisual.style.borderRadius = activePosterOriginalBorderRadius || "14px";
    activePosterVisual.style.opacity = "1";
    activePosterVisual.style.transform = "translateY(0)";
  }
  if (activePosterInfo) {
    activePosterInfo.style.opacity = "0";
    activePosterInfo.style.transform = "translateY(8px)";
  }
  let closeFinished = false;
  const finishClose = () => {
    if (closeFinished) return;
    closeFinished = true;
    if (posterPreviewCloseTimer) clearTimeout(posterPreviewCloseTimer);
    posterPreviewCloseTimer = null;
    if (activePosterCard === card) finishPosterPreviewClose(card);
  };
  // Attendre la fin de toutes les transitions (position, largeur et hauteur)
  // avant de remettre l'affiche dans la grille : évite le petit à-coup final.
  posterPreviewCloseTimer = setTimeout(finishClose, 390);
}
function showPosterPreview(card) {
  if (!card || !card.isConnected) return;
  if (activePosterCard === card) {
    if (posterPreviewCloseTimer) clearTimeout(posterPreviewCloseTimer);
    posterPreviewCloseTimer = null;
    card.classList.remove("is-preview-closing");
    [activePosterVisual, activePosterInfo].forEach(node => {
      if (node) { node.style.opacity = "1"; node.style.transform = "translateY(0)"; }
    });
    return;
  }
  if (activePosterCard) finishPosterPreviewClose(activePosterCard);
  if (posterPreviewCloseTimer) clearTimeout(posterPreviewCloseTimer);
  posterPreviewCloseTimer = null;
  const requestId = ++posterPreviewRequest;
  const poster = card.querySelector(".poster");
  if (!poster) return;
  const backdropUrl = card.dataset.previewBackdrop || "";
  // Ne bloque jamais l'aperçu sur le chargement du backdrop : certaines fiches
  // (notamment les résultats de recherche) ont des images lentes ou non décodables.
  // Le navigateur charge l'image en fond pendant que l'animation démarre.
  if (requestId !== posterPreviewRequest || !card.isConnected || !card.matches(":hover")) return;

  const rect = poster.getBoundingClientRect();
  activePosterOriginalRect = { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  activePosterOriginalBorderRadius = getComputedStyle(poster).borderRadius;
  const width = Math.min(360, Math.max(260, window.innerWidth - 24));
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
  const height = Math.round(width * 9 / 16);
  const top = Math.max(12, Math.min(rect.top, window.innerHeight - height - 170));

  // On déplace l'affiche DOM originale dans une couche fixe : c'est bien elle qui s'agrandit.
  activePosterPlaceholder = document.createElement("div");
  activePosterPlaceholder.className = "poster-preview-placeholder";
  activePosterPlaceholder.style.cssText = "display:block;width:100%;height:" + Math.round(rect.height) + "px;flex:0 0 auto;pointer-events:none";
  poster.parentNode.insertBefore(activePosterPlaceholder, poster);
  activePosterOriginalStyle = poster.style.cssText;
  const originalImage = poster.querySelector("img");
  const originalBadge = poster.querySelector(".poster-badge");
  const originalPlay = poster.querySelector(".poster-play");
  activePosterOriginalBadgeStyle = originalBadge ? originalBadge.style.cssText : null;
  activePosterOriginalPlayStyle = originalPlay ? originalPlay.style.cssText : null;
  activePosterOriginalImage = originalImage ? {
    src: originalImage.getAttribute("src"),
    style: originalImage.style.cssText
  } : null;
  const originalCardInfo = card.querySelector(":scope > .card-info");
  activePosterOriginalCardInfoStyle = originalCardInfo ? originalCardInfo.style.cssText : "";
  if (originalCardInfo) originalCardInfo.style.display = "none";
  activePosterOriginalCardMinHeight = card.style.minHeight;
  poster.style.cssText = [
    "position:fixed", "top:" + Math.round(rect.top) + "px", "left:" + Math.round(rect.left) + "px",
    "width:" + Math.round(rect.width) + "px", "height:" + Math.round(rect.height) + "px",
    "margin:0", "z-index:2147483001", "overflow:hidden", "border-radius:14px",
    "background-size:cover", "background-position:center", "box-shadow:0 12px 28px rgba(0,0,0,.34)",
    "transition:top .34s cubic-bezier(.22,.75,.25,1),left .34s cubic-bezier(.22,.75,.25,1),width .34s cubic-bezier(.22,.75,.25,1),height .34s cubic-bezier(.22,.75,.25,1),border-radius .34s ease,opacity .28s ease,transform .32s ease",
    "opacity:0", "transform:translateY(8px)", "pointer-events:none"
  ].join(";");
  document.body.appendChild(poster);
  if (backdropUrl) {
    // Le backdrop reste en fond du même poster ; l'affiche originale demeure chargée.
    poster.style.backgroundImage = 'url("' + backdropUrl.replace(/["\\\\]/g, "") + '")';
  }
  if (originalImage) {
    originalImage.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;opacity:1;transition:opacity .34s cubic-bezier(.22,.75,.25,1)";
  }
  const badge = poster.querySelector(".poster-badge");
  if (badge) badge.style.zIndex = "2";
  const play = poster.querySelector(".poster-play");
  if (play) play.style.display = "none";

  const info = document.createElement("div");
  info.className = "poster-hover-preview-info";
  const title = document.createElement("strong");
  title.className = "poster-hover-preview-title";
  title.textContent = card.dataset.previewName || "";
  const meta = document.createElement("div");
  meta.className = "poster-hover-preview-meta";
  [card.dataset.previewType, card.dataset.previewRating, card.dataset.previewYear].filter(Boolean).forEach(value => {
    const chip = document.createElement("span");
    chip.textContent = value;
    meta.appendChild(chip);
  });
  const description = document.createElement("p");
  description.className = "poster-hover-preview-description";
  description.textContent = card.dataset.previewDescription || "Découvre ce contenu sur PopCiné.";
  info.append(title, meta, description);
  info.style.cssText = [
    // Le panneau démarre juste sous l'affiche à sa taille d'origine,
    // puis accompagne son agrandissement au lieu d'apparaître déjà à destination.
    "position:fixed", "top:" + Math.round(rect.top + rect.height) + "px", "left:" + Math.round(rect.left) + "px",
    "width:" + Math.round(rect.width) + "px", "box-sizing:border-box", "z-index:2147483001", "display:block",
    "padding:15px 17px 17px", "border-radius:0 0 14px 14px", "color:#fff",
    "background:#292a27", "box-shadow:0 14px 30px rgba(0,0,0,.38)",
    "opacity:0", "transform:translateY(8px)",
    "transition:top .34s cubic-bezier(.22,.75,.25,1),left .34s cubic-bezier(.22,.75,.25,1),width .34s cubic-bezier(.22,.75,.25,1),opacity .28s ease,transform .32s ease",
    "pointer-events:none"
  ].join(";");
  title.style.cssText = "display:block;margin:0 0 11px;color:#fff;font-size:20px;line-height:1.2;font-weight:800";
  meta.style.cssText = "display:flex;flex-wrap:wrap;gap:7px;margin:0 0 12px";
  Array.from(meta.children).forEach(chip => {
    chip.style.cssText = "display:inline-flex;align-items:center;min-height:30px;padding:0 10px;border-radius:8px;background:rgba(255,255,255,.12);color:#fff;font-size:12px;font-weight:600";
  });
  description.style.cssText = "display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;margin:0;color:#f0eee9;font-size:13px;line-height:1.5;max-height:4.5em;white-space:normal;overflow-wrap:anywhere";
  document.body.appendChild(info);
  // Force le navigateur à peindre les dimensions initiales avant de lancer
  // les transitions : garantit la même ouverture douce en haut et en bas.
  poster.getBoundingClientRect();
  info.getBoundingClientRect();
  activePosterCard = card;
  activePosterVisual = poster;
  activePosterInfo = info;
  card.classList.add("is-previewing");
  requestAnimationFrame(() => {
    if (activePosterCard === card) {
      poster.style.top = Math.round(top) + "px";
      poster.style.left = Math.round(left) + "px";
      poster.style.width = width + "px";
      poster.style.height = height + "px";
      poster.style.borderRadius = "14px 14px 0 0";
      poster.style.opacity = "1";
      if (originalImage) originalImage.style.opacity = "0";
      poster.style.transform = "translateY(0)";
      info.style.top = Math.round(top + height) + "px";
      info.style.left = Math.round(left) + "px";
      info.style.width = width + "px";
      info.style.opacity = "1";
      info.style.transform = "translateY(0)";
    }
  });
}

// Un clic doit toujours ouvrir la fiche normalement : on annule immédiatement
// tout aperçu en attente ou en cours dès l'appui, avant que le clic soit distribué.
document.addEventListener("pointerdown", event => {
  // Sur écran tactile, pointerdown peut simplement démarrer un défilement vertical.
  // Ne mémoriser une affiche que pour la souris : sinon le clic suivant (ex. Accueil)
  // peut être interprété à tort comme un clic sur le film survolé pendant le scroll.
  if (event.pointerType !== "mouse") return;
  const card = event.target.closest && event.target.closest(".title-card[data-preview-name][data-title]");
  if (!card) return;
  // Mémorise le titre avant de restaurer le poster : la cible physique du clic
  // peut être déplacée pendant la fermeture de l'aperçu.
  posterPreviewClickTitle = card.dataset.title;
  posterPreviewRequest++;
  if (posterPreviewTimer) clearTimeout(posterPreviewTimer);
  posterPreviewTimer = null;
  posterPreviewPendingCard = null;
  if (posterPreviewCloseTimer) clearTimeout(posterPreviewCloseTimer);
  posterPreviewCloseTimer = null;
  // Ne restaure pas le poster pendant pointerdown : le navigateur doit encore
  // pouvoir distribuer le clic sur sa cible d'origine.
}, true);

// Le clic est maintenant arrivé sur document : on peut restaurer l'aperçu,
// puis ouvrir la fiche sans perdre l'événement parce que la carte a été déplacée.
document.addEventListener("click", event => {
  if (!posterPreviewClickTitle) return;
  const titleId = posterPreviewClickTitle;
  posterPreviewClickTitle = null;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (activePosterCard) finishPosterPreviewClose(activePosterCard);
  openTitle(titleId);
}, true);

function schedulePosterPreview(card) {
  if (!card || !card.isConnected || card === activePosterCard) return;
  if (posterPreviewPendingCard === card && posterPreviewTimer) return;
  if (posterPreviewTimer) clearTimeout(posterPreviewTimer);
  posterPreviewPendingCard = card;
  posterPreviewTimer = setTimeout(() => {
    const pending = posterPreviewPendingCard;
    posterPreviewTimer = null;
    posterPreviewPendingCard = null;
    if (pending && pending.isConnected && pending.matches(":hover")) showPosterPreview(pending);
  }, 650);
}

document.addEventListener("pointerover", event => {
  if (event.pointerType !== "mouse") return;
  const poster = event.target.closest && event.target.closest(".title-card .poster");
  const card = poster && poster.closest(".title-card[data-preview-name]");
  if (!card || card.contains(event.relatedTarget)) return;
  schedulePosterPreview(card);
});
document.addEventListener("pointerout", event => {
  if (event.pointerType !== "mouse") return;
  const card = event.target.closest && event.target.closest(".title-card[data-preview-name]");
  if (!card || card.contains(event.relatedTarget)) return;
  if (posterPreviewPendingCard === card) {
    if (posterPreviewTimer) clearTimeout(posterPreviewTimer);
    posterPreviewTimer = null;
    posterPreviewPendingCard = null;
  }
  if (activePosterCard === card) closePosterPreview();
});
// Le poster agrandi ignore la souris : on détecte donc la carte située dessous
// à chaque déplacement, même si aucun nouvel événement pointerover ne survient.
document.addEventListener("pointermove", event => {
  if (event.pointerType !== "mouse") return;
  const underPointer = document.elementFromPoint(event.clientX, event.clientY);
  const nextCard = underPointer && underPointer.closest
    ? underPointer.closest(".title-card[data-preview-name]")
    : null;
  if (nextCard && nextCard !== activePosterCard) schedulePosterPreview(nextCard);
  if (activePosterCard && !activePosterCard.matches(":hover")) closePosterPreview();
});
window.addEventListener("scroll", closePosterPreview, { passive: true });
window.addEventListener("resize", closePosterPreview);

function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > 2) return 3;
    previous = current;
  }
  return previous[b.length];
}

function findSearchSuggestion(query) {
  const normalized = normalizeSearchText(query);
  if (normalized.length < 4) return null;
  const maxDistance = normalized.length >= 7 ? 2 : 1;
  let best = null;
  let bestDistance = maxDistance + 1;
  for (const title of state.titles) {
    const name = String(title.name || "").trim();
    if (!name) continue;
    const words = normalizeSearchText(name).split(" ");
    const distance = Math.min(...words.map(word => editDistance(normalized, word)));
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
      if (distance === 0) break;
    }
  }
  return bestDistance > 0 && bestDistance <= maxDistance ? best : null;
}

function visibleTitles() {
  let list = state.view === "favorites"
    ? [...state.favorites]
    : state.titles;

  if (state.view === "favorites") {
    const query = String(state.favoritesSearch || "").trim().toLocaleLowerCase("fr");
    if (query) list = list.filter(t => String(t.name || "").toLocaleLowerCase("fr").includes(query));
    const compareName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "fr", { sensitivity: "base" });
    if (state.favoritesSort === "added-asc") list.reverse();
    else if (state.favoritesSort === "alpha") list.sort(compareName);
    else if (state.favoritesSort === "year-desc") list.sort((a, b) => {
      const yearA = Number(a.year) || 0, yearB = Number(b.year) || 0;
      return yearB - yearA || compareName(a, b);
    });
  }

  if (state.filter.startsWith("genre:")) {
    const genreLabels = { action:"action", aventure:"aventure", comedie:"comédie", crime:"crime", drame:"drame", fantastique:"fantastique", horreur:"horreur", mystere:"mystère", romance:"romance", sciencefiction:"science-fiction", thriller:"thriller", histoire:"histoire", guerre:"guerre", western:"western", musique:"musique", classique:"classique", courtsmetrage:"courts-métrages" };
    const genre = genreLabels[state.filter.slice(6)] || state.filter.slice(6);
    list = list.filter(t => t.type === "film" && String(t.genre || "").toLowerCase().includes(genre));
  } else if (state.filter !== "all") {
    const normalizeType = value => String(value || "").toLocaleLowerCase("fr")
      .normalize("NFD").replace(/[\\u0300-\\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "");
    const type = normalizeType(state.filter);
    const typeAliases = {
      jeunesse: ["jeunesse"],
      documentaire: ["documentaire", "documentary", "documentaries", "docu"],
      reality: ["reality", "telerealite", "televisionreality", "realitytv"]
    };
    const acceptedTypes = new Set([type, ...(typeAliases[state.filter] || []).map(normalizeType)]);
    list = list.filter(t => {
      const actualType = normalizeType(t.type);
      if (acceptedTypes.has(actualType)) return true;
      const metadata = normalizeType([t.genre, t.name, t.description].filter(Boolean).join(" "));
      if (state.filter === "documentaire") return /documentaire|documentary|documentaries|docu/.test(metadata);
      if (state.filter === "reality") return /telerealite|realitytv|realityshow/.test(metadata);
      if (state.filter === "jeunesse") return /jeunesse|enfant|kids|children|famille|family/.test(metadata);
      return false;
    });
  }

  if (state.search) {
    list = list.filter(t =>
      `${t.name || ""} ${t.genre || ""} ${t.description || ""}`
        .toLowerCase()
        .includes(state.search)
    );
  }

  return list;
}

const WATCH_HISTORY_PREFIX = "snowflix.watchHistory.";
function watchHistoryKey() {
  return WATCH_HISTORY_PREFIX + (state.activeProfile?.id || "guest");
}
function readWatchHistory() {
  try {
    const value = JSON.parse(localStorage.getItem(watchHistoryKey()) || "[]");
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
function writeWatchHistory(items) {
  try { localStorage.setItem(watchHistoryKey(), JSON.stringify(items.slice(0, 20))); }
  catch (e) { console.warn("Historique de lecture indisponible :", e); }
}
function removeUnavailableWatchHistory(availableTitles) {
  const availableIds = new Set(availableTitles.map(title => String(title.id)));
  const history = readWatchHistory();
  const cleaned = history.filter(item => item && availableIds.has(String(item.id)));
  if (cleaned.length !== history.length) writeWatchHistory(cleaned);
}
function releaseHeroLoadingLock() {
  document.documentElement.classList.remove("hero-loading-lock");
  document.body.classList.remove("hero-loading-lock");
}

/* Watchdog : ne jamais laisser le carrousel afficher son spinner indéfiniment,
   même si une requête réseau reste bloquée pendant l'initialisation. */
window.setTimeout(() => {
  const hero = $("#hero");
  if (hero && !hero.classList.contains("is-ready")) {
    const title = $("#heroTitle");
    const description = $("#heroDescription");
    if (title) title.textContent = "Bienvenue sur PopCiné";
    if (description) description.textContent = "Découvre des films, des séries et des dessins animés à regarder.";
    hero.classList.add("is-ready");
  }
  releaseHeroLoadingLock();
}, 5000);

function renderFeaturedHero(index = state.heroIndex) {
  const hero = $("#hero");
  const image = $("#heroImage");
  const titleEl = $("#heroTitle");
  const descriptionEl = $("#heroDescription");
  const metaEl = $("#heroMeta");
  const dotsEl = $("#heroDots");
  if (!hero || !image || !titleEl || !descriptionEl || !metaEl) return;

  const titles = state.heroTitles;
  if (!titles.length) return;
  state.heroTitles = titles.slice(0, 4);
  state.heroIndex = ((index % state.heroTitles.length) + state.heroTitles.length) % state.heroTitles.length;
  const title = state.heroTitles[state.heroIndex];
  const imageUrl = typeof (title.backdrop || title.poster) === "string" ? (title.backdrop || title.poster).trim() : "";
  if (imageUrl.startsWith("https://")) image.style.backgroundImage = 'url("' + imageUrl.replace(/["\\]/g, "") + '")';
  hero.dataset.featuredTitle = String(title.id);
  titleEl.textContent = title.name || "À découvrir sur PopCiné";
  descriptionEl.textContent = title.description || "Découvre ce film ou cette série parmi les pépites du catalogue PopCiné.";
  metaEl.innerHTML = [typeLabel(title.type), title.year, title.rating ? "★ " + title.rating : "", title.genre]
    .filter(Boolean).map(value => '<span>' + escapeHtml(value) + '</span>').join('<i aria-hidden="true">•</i>');
  if (dotsEl) {
    dotsEl.innerHTML = state.heroTitles.map((item, i) =>
      '<button type="button" class="hero-dot' + (i === state.heroIndex ? ' active' : '') + '" data-hero-index="' + i + '" aria-label="Afficher ' + escapeHtml(item.name || "le contenu") + '" aria-pressed="' + (i === state.heroIndex) + '"></button>'
    ).join("");
  }
  const counter = $("#heroCounter");
  if (counter) counter.textContent = String(state.heroIndex + 1).padStart(2, "0") + " / " + String(state.heroTitles.length).padStart(2, "0");
  hero.classList.add("is-ready");
  try {
    localStorage.setItem("popcine.featuredHero.v1", JSON.stringify({ titles: state.heroTitles, savedAt: Date.now() }));
  } catch {}
  releaseHeroLoadingLock();
  startHeroRotation();
}
function startHeroRotation() {
  if (state.heroTimer) clearTimeout(state.heroTimer);
  state.heroTimer = null;
  if (state.heroTitles.length < 2) return;
  state.heroTimer = setTimeout(() => {
    if (state.view === "home" && !state.search) renderFeaturedHero(state.heroIndex + 1);
    else startHeroRotation();
  }, 10000);
}

const CATALOG_CACHE_KEY = "popcine.catalog.v1";

function restoreCatalogCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) || "null");
    if (!cached || !cached.savedAt || Date.now() - cached.savedAt > 14 * 24 * 60 * 60 * 1000 || !Array.isArray(cached.titles) || !cached.titles.length) return false;
    state.titles = cached.titles;
    render();
    return true;
  } catch {
    return false;
  }
}

function saveCatalogCache(titles) {
  try {
    // Limite la taille du cache local pour ne pas saturer le stockage du navigateur.
    const cacheTitles = (Array.isArray(titles) ? titles : []).slice(0, 500);
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), titles: cacheTitles }));
  } catch {
    // Le cache reste facultatif : le catalogue réseau fonctionne normalement.
  }
}

const HOME_CACHE_KEY = "popcine.homeSections.v5";

function saveHomeSectionsCache() {
  try {
    // Les appels tendances, mieux notés et sélection de la semaine arrivent
    // en parallèle : ne jamais écraser les sections déjà mises en cache
    // avec des tableaux vides pendant qu'une autre requête termine.
    let previous = null;
    try { previous = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || "null"); } catch {}
    const keepArray = (current, key) =>
      Array.isArray(current) && current.length ? current : (Array.isArray(previous?.[key]) ? previous[key] : []);
    const snapshot = {
      savedAt: Date.now(),
      trendingTitles: keepArray(state.trendingTitles, "trendingTitles"),
      filmsOfMoment: keepArray(state.filmsOfMoment, "filmsOfMoment"),
      seriesOfMoment: keepArray(state.seriesOfMoment, "seriesOfMoment"),
      animeOfMoment: keepArray(state.animeOfMoment, "animeOfMoment"),
      cartoonsOfMoment: keepArray(state.cartoonsOfMoment, "cartoonsOfMoment"),
      topRatedTitles: keepArray(state.topRatedTitles, "topRatedTitles"),
      weeklyPick: state.weeklyPick || previous?.weeklyPick || null
    };
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(snapshot));
  } catch (error) {
    // Le cache est facultatif : un quota plein ne doit pas bloquer l'accueil.
  }
}

function restoreHomeSectionsCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(HOME_CACHE_KEY) || "null");
    if (!cached || !cached.savedAt || Date.now() - cached.savedAt > 30 * 24 * 60 * 60 * 1000) return false;
    state.trendingTitles = Array.isArray(cached.trendingTitles) ? cached.trendingTitles : [];
    state.filmsOfMoment = Array.isArray(cached.filmsOfMoment) ? cached.filmsOfMoment : [];
    state.seriesOfMoment = Array.isArray(cached.seriesOfMoment) ? cached.seriesOfMoment : [];
    state.animeOfMoment = Array.isArray(cached.animeOfMoment) ? cached.animeOfMoment : [];
    state.cartoonsOfMoment = Array.isArray(cached.cartoonsOfMoment) ? cached.cartoonsOfMoment : [];
    state.topRatedTitles = Array.isArray(cached.topRatedTitles) ? cached.topRatedTitles : [];
    state.weeklyPick = cached.weeklyPick || null;
    renderTrending();
    renderFilmsOfMoment();
    renderSeriesOfMoment();
    renderAnimeOfMoment();
    renderCartoonsOfMoment();
    renderTopRated();
    renderWeeklyPick();
    return true;
  } catch {
    return false;
  }
}

function renderTrending() {
  const section = $("#trendingSection");
  const grid = $("#trendingGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.trendingTitles.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.trendingTitles.slice(0, 10).map(card).join("");
  // Le hero est rendu uniquement après le chargement de la sélection ordonnée.
}

function renderFilmsOfMoment() {
  const section = $("#filmsOfMomentSection");
  const grid = $("#filmsOfMomentGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.filmsOfMoment.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.filmsOfMoment.map(card).join("");
}

function renderSeriesOfMoment() {
  const section = $("#seriesOfMomentSection");
  const grid = $("#seriesOfMomentGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.seriesOfMoment.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.seriesOfMoment.map(card).join("");
}

function renderAnimeOfMoment() {
  const section = $("#animeOfMomentSection");
  const grid = $("#animeOfMomentGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.animeOfMoment.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.animeOfMoment.map(card).join("");
}

function renderCartoonsOfMoment() {
  const section = $("#cartoonsOfMomentSection");
  const grid = $("#cartoonsOfMomentGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.cartoonsOfMoment.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.cartoonsOfMoment.map(card).join("");
}

function renderTopRated() {
  const section = $("#topRatedSection");
  const grid = $("#topRatedGrid");
  if (!section || !grid) return;
  const visible = state.view === "home" && !state.search && state.topRatedTitles.length > 0;
  section.hidden = !visible;
  if (visible) grid.innerHTML = state.topRatedTitles.slice(0, 10).map(card).join("");
}

async function loadTopRated() {
  if (state.topRatedLoaded) return;
  state.topRatedLoaded = true;
  try {
    const data = await api("/api/top-rated");
    state.topRatedTitles = Array.isArray(data.titles) ? data.titles : [];
    renderTopRated();
    saveHomeSectionsCache();
  } catch (e) {
    console.warn("Meilleurs contenus notés indisponibles :", e.message);
  }
}

function renderWeeklyPick() {
  const section = $("#weeklyPickSection");
  const cardEl = $("#weeklyPickCard");
  if (!section || !cardEl) return;
  const title = state.weeklyPick;
  const visible = state.view === "home" && !state.search && Boolean(title);
  section.hidden = !visible;
  if (!visible) return;
  cardEl.innerHTML = '<div class="weekly-pick-art" style="' + (title.backdrop && /^https:\/\/\//i.test(title.backdrop) ? 'background-image:linear-gradient(90deg,rgba(15,7,22,.96),rgba(15,7,22,.62) 58%,rgba(15,7,22,.18)),url(&quot;' + escapeHtml(title.backdrop) + '&quot;)' : '') + '"><div class="weekly-pick-copy"><span class="weekly-pick-kicker">LA SÉLECTION DE LA SEMAINE</span><h2>' + escapeHtml(title.name) + '</h2><p>' + escapeHtml([typeLabel(title.type), title.year, title.rating].filter(Boolean).join(" · ")) + '</p><p class="weekly-pick-description">' + escapeHtml(title.description || "La recommandation de la semaine par PopCiné.") + '</p><button class="button button-primary" type="button" data-title="' + escapeHtml(title.id) + '">Découvrir ce contenu <span aria-hidden="true">→</span></button></div></div>';
}

async function loadWeeklyPick() {
  if (state.weeklyPickLoaded) return;
  state.weeklyPickLoaded = true;
  try {
    const data = await api("/api/weekly-pick");
    state.weeklyPick = data.title || null;
    renderWeeklyPick();
    saveHomeSectionsCache();
  } catch (e) {
    console.warn("Choix de la semaine indisponible :", e.message);
  }
}

async function loadTrending() {
  if (state.trendingLoaded) return;
  state.trendingLoaded = true;
  try {
    const data = await api("/api/trending");
    const trendingResponseTitles = Array.isArray(data.titles) ? data.titles : [];
    const normalizeHeroName = value => String(value || "")
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    const findCatalogTitle = (items, aliases, options = {}) => {
      const wanted = aliases.map(normalizeHeroName).filter(Boolean);
      const matches = item => {
        if (!item || !item.name) return false;
        if (options.type && item.type !== options.type) return false;
        if (options.year && Number(item.year) !== Number(options.year)) return false;
        return normalizeHeroName(item.name);
      };
      // Priorité au titre exact pour éviter qu'une fiche dérivée/sous-titre
      // du catalogue fraîchement importé soit choisie avant le bon titre.
      const exact = items.find(item => wanted.includes(matches(item)));
      if (exact) return exact;
      return items.find(item => {
        const name = matches(item);
        return name && wanted.some(alias => name.startsWith(alias));
      });
    };
    const catalogResponse = await api("/api/titles").catch(() => ({ titles: [] }));
    const catalog = Array.isArray(catalogResponse.titles) ? catalogResponse.titles : [];
    const availableTitles = [...catalog, ...trendingResponseTitles];
    const requestedFilmsOfMoment = [
      ["Odyssée", "L'Odyssée", "L’Odyssée", "The Odyssey"],
      ["Malfaisante"],
      ["The Beast"],
      ["Resident Evil"],
      ["Heart of the Beast"],
      ["Spider-Man: Brand New Day", "Spiderman Brand New Day", "Spider-Man Brand NewDay"],
      ["PrimeTime", "Prime Time"],
      ["Fall 2: Deadpoint", "Fall 2 Deadpoint"],
      ["Street Fighter"],
      ["Comment braquer une banque"]
    ];
    state.filmsOfMoment = requestedFilmsOfMoment.map(aliases =>
      findCatalogTitle(availableTitles, aliases, { type: "film" })
    ).filter((item, index, list) => item && list.findIndex(other => other && String(other.id) === String(item.id)) === index);
    renderFilmsOfMoment();
    const requestedSeriesOfMoment = [
      ["VisionQuest", "Vision Quest"],
      ["Le Seigneur des anneaux", "Le Seigneur des anneaux", "The Lord of the Rings", "Lord of the Rings"],
      ["12 12 12", "12.12.12", "12-12-12"],
      ["The Body"],
      ["MobLand", "Mob Land"],
      ["Dexter: Resurrection", "Dexter Resurrection"],
      ["L'Institut", "L’Institut", "The Institute", "Institut"],
      ["The Chosen"],
      ["Tulsa King", "TulsaKing"],
      ["Lupin"]
    ];
    state.seriesOfMoment = requestedSeriesOfMoment.map(aliases =>
      findCatalogTitle(availableTitles, aliases, { type: "serie" })
    ).filter((item, index, list) => item && list.findIndex(other => other && String(other.id) === String(item.id)) === index);
    renderSeriesOfMoment();
    const requestedAnimeOfMoment = [
      ["Bleach"],
      ["JoJo's Bizarre Adventure", "JoJo's Bizarre Adventure", "JoJo no Kimyou na Bouken", "JoJo's Bizarre Adventure"],
      ["Dragon Ball Z", "Dragon Ball Z Kai", "Dragon Ball"],
      ["Naruto Shippuden", "Naruto: Shippuden"],
      ["One Piece"],
      ["Jujutsu Kaisen", "JujutsuKaisen"],
      ["Hunter x Hunter", "Hunter × Hunter"],
      ["L'Attaque des Titans", "Attaque des Titans", "Attack on Titan", "Shingeki no Kyojin"],
      ["Classroom of the Elite", "Youkoso Jitsuryoku Shijou Shugi no Kyoushitsu e"],
      ["Baki", "Baki Hanma"]
    ];
    state.animeOfMoment = requestedAnimeOfMoment.map(aliases =>
      findCatalogTitle(availableTitles, aliases)
    ).filter((item, index, list) => item && list.findIndex(other => other && String(other.id) === String(item.id)) === index);
    renderAnimeOfMoment();
    const requestedCartoonsOfMoment = [
      ["Oggy et les cafards", "Oggy & the Cockroaches", "Oggy and the Cockroaches"],
      ["LEGO Ninjago : Les maîtres du Spinjitzu", "Ninjago: Masters of Spinjitzu", "LEGO Ninjago"],
      ["Mr Bean la série animée", "Mr Bean: The Animated Series", "Mr. Bean: The Animated Series"],
      ["Zig et Sharko", "Zig & Sharko"],
      ["Miraculous, les aventures de Ladybug et Chat Noir", "Miraculous: Tales of Ladybug & Cat Noir", "Miraculous"],
      ["Les Chroniques de Gumball", "The Wonderfully Weird World of Gumball", "The Amazing World of Gumball", "Gumball"],
      ["Foot 2 rue", "Foot 2 Rue"],
      ["Angelo la Débrouille", "Angelo Rules", "Angelo la debrouille"],
      ["Totally Spies!", "Totally Spies"],
      ["Bienvenue chez les Loud", "The Loud House"]
    ];
    const oggyAndTheCockroaches = findCatalogTitle(availableTitles, requestedCartoonsOfMoment[0], { year: 1999 });
    state.cartoonsOfMoment = [
      oggyAndTheCockroaches,
      ...requestedCartoonsOfMoment.slice(1).map(aliases => findCatalogTitle(availableTitles, aliases))
    ].filter((item, index, list) => item && list.findIndex(other => other && String(other.id) === String(item.id)) === index);
    renderCartoonsOfMoment();
    const requestedTrending = [
      { aliases: ["Lupin"] },
      { aliases: ["Snowfall"], type: "serie", year: 2017 },
      { aliases: ["Desperate Housewives"] },
      { aliases: ["The Rookie: Le Flic de Los Angeles", "The Rookie", "The Rookie: Flic de Los Angeles"] },
      { aliases: ["The Blacklist"], type: "serie" },
      { aliases: ["The Mentalist", "Mentalist"] },
      { aliases: ["Grey's Anatomy", "Greys Anatomy"] },
      { aliases: ["Prison Break"] },
      { aliases: ["The Vampire Diaries", "Vampire Diaries", "Vampires Diaries"] },
      { aliases: ["Voisin contre voisin", "Deck the Halls"], type: "film", year: 2006 }
    ];
    const orderedTrending = requestedTrending.map(item =>
      findCatalogTitle(availableTitles, item.aliases, item)
    );
    state.trendingTitles = orderedTrending.filter((item, index) =>
      item && orderedTrending.findIndex(other => other && String(other.id) === String(item.id)) === index
    );
    renderTrending();

    // Le hero conserve sa sélection distincte, sans modifier les tendances ci-dessus.
    const orderedHero = [
      findCatalogTitle(availableTitles, ["Lupin"]),
      findCatalogTitle(availableTitles, ["Spider-Man: Brand New Day", "Spiderman Brand New Day", "Spider-Man Brand NewDay"]),
      findCatalogTitle(availableTitles, ["L'Arène", "L’Arène", "Arene"], { type: "serie", year: 2026 }),
      findCatalogTitle(availableTitles, ["L'Odyssée", "L’Odyssée", "Odyssee"], { type: "film", year: 2026 })
    ];
    const uniqueHero = orderedHero.filter((item, index) =>
      item && orderedHero.findIndex(other => other && String(other.id) === String(item.id)) === index
    );
    if (uniqueHero.length > 0) {
      state.heroTitles = uniqueHero;
      state.heroIndex = 0;
      renderFeaturedHero(0);
    }
    saveHomeSectionsCache();
  } catch (e) {
    console.warn("Tendances PopCiné indisponibles :", e.message);
  }
}


function requestStatusLabel(status) {
  return ({ pending: "En attente", accepted: "Acceptée", added: "Déjà ajoutée" })[status] || "En attente";
}
function requestPoster(item) {
  return item.poster && /^https:\/\//i.test(item.poster)
    ? '<img src="' + escapeHtml(item.poster) + '" alt="" loading="lazy">'
    : '<span class="request-poster-fallback">🎬</span>';
}
function requestCard(item, mine = false) {
  const status = '<span class="request-status status-' + escapeHtml(item.status) + '">' + requestStatusLabel(item.status) + '</span>';
  const vote = mine ? "" : '<button class="request-vote ' + (item.votedByMe ? "voted" : "") + '" type="button" data-request-vote="' + item.id + '" aria-pressed="' + Boolean(item.votedByMe) + '">▲ <span>' + Number(item.votes || 0) + '</span> <small>Voter</small></button>';
  const admin = state.user?.role === "admin"
    ? '<button class="button button-primary request-add-catalog" type="button" data-request-add-catalog="' + item.id + '">＋ Ajouter au catalogue</button><label class="request-admin-status"><span>Statut</span><select data-request-status="' + item.id + '"><option value="pending" ' + (item.status === "pending" ? "selected" : "") + '>En attente</option><option value="accepted" ' + (item.status === "accepted" ? "selected" : "") + '>Acceptée</option><option value="added" ' + (item.status === "added" ? "selected" : "") + '>Déjà ajoutée</option></select></label><button class="request-delete" type="button" data-request-delete="' + item.id + '" aria-label="Supprimer la demande" title="Supprimer la demande">×</button>'
    : "";
  return '<article class="request-card">' +
    '<div class="request-rank">' + (mine ? "•" : "") + '</div>' +
    '<div class="request-poster">' + requestPoster(item) + '</div>' +
    '<div class="request-info"><strong>' + escapeHtml(item.name) + '</strong><span>' + escapeHtml(typeLabel(item.type)) + (item.year ? " · " + escapeHtml(item.year) : "") + '</span>' + status + '</div>' +
    vote + admin + '</article>';
}
function renderRequests() {
  const page = $("#requestsPage");
  if (!page) return;
  page.hidden = state.view !== "requests";
  if (state.view !== "requests") return;
  const list = $("#requestsList");
  list.innerHTML = state.requestsLoading
    ? '<div class="requests-loading" role="status"><span class="requests-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Chargement des demandes...</span></div>'
    : state.requests.length
      ? state.requests.map((item,index) => requestCard({...item,rank:index+1})).join("")
      : '<div class="empty-state">Pas encore de demande. Propose le premier titre !</div>';
  list.querySelectorAll("[data-request-add-catalog]").forEach(button => {
    button.onclick = async () => {
      if (state.user?.role !== "admin") return;
      const request = state.requests.find(item => String(item.id) === button.dataset.requestAddCatalog);
      if (!request) return;
      const originalLabel=button.textContent;
      button.disabled=true;
      button.textContent="Récupération de la fiche…";
      try {
        const details=await api("/api/admin/requests/"+encodeURIComponent(request.id)+"/details");
        openAdminEditor({...details,video_url:""});
      } catch(e) {
        button.disabled=false;
        button.textContent=originalLabel;
        toast(e.message||"Impossible de récupérer la fiche TMDB.");
      }
    };
  });
  const results = $("#requestSearchResults");
  if (results) results.innerHTML = state.requestSearchResults.map(item =>
    '<article class="request-search-result"><div class="request-poster">' + requestPoster(item) + '</div><div class="request-info"><strong>' + escapeHtml(item.name) + '</strong><span>' + escapeHtml(typeLabel(item.type)) + (item.year ? " · " + escapeHtml(item.year) : "") + '</span></div><button class="button button-primary request-add-button" type="button" data-request-add="' + item.tmdbId + '">＋ Demander</button></article>'
  ).join("");
}
async function loadRequests() {
  state.requestsLoading = true;
  renderRequests();
  try {
    const data = await api("/api/requests");
    state.requests = Array.isArray(data.requests) ? data.requests : [];
    state.requestsLoading = false;
    renderRequests();
  } catch (e) {
    state.requestsLoading = false;
    $("#requestsList").innerHTML = '<div class="empty-state">' + escapeHtml(e.message) + '</div>';
  }
}
async function searchRequestTitles(query) {
  if (query.trim().length < 2) { state.requestSearchResults = []; renderRequests(); return; }
  try {
    const data = await api("/api/requests/search?q=" + encodeURIComponent(query.trim()));
    state.requestSearchResults = Array.isArray(data.results) ? data.results : [];
    renderRequests();
  } catch (e) { toast(e.message); }
}
async function showMyRequests() {
  if (!state.user) return openAuth("login");
  showModal(
    '<div class="profile-screen space-screen my-requests-screen">' +
      '<p class="section-overline">VOTRE ESPACE POPCINÉ</p>' +
      '<h2>Mes <span>demandes</span></h2>' +
      '<p class="modal-lead">Retrouve ici toutes tes propositions et leur avancement.</p>' +
      '<div id="myRequestsList" class="requests-list"><div class="loading-state">Chargement de tes demandes...</div></div>' +
      '<button class="text-button profile-cancel" id="myRequestsBack">← Retour aux demandes</button>' +
    '</div>'
  );
  $("#myRequestsBack").onclick = closeModal;
  try {
    const controller = new AbortController();
    let timeout;
    const request = api("/api/requests/mine", { signal: controller.signal });
    const timedOut = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        const error = new Error("Le serveur met trop de temps à répondre. Réessaie dans un instant.");
        error.name = "TimeoutError";
        reject(error);
      }, 8000);
    });
    let data;
    try {
      data = await Promise.race([request, timedOut]);
    } finally {
      clearTimeout(timeout);
    }
    const list = modalContent.querySelector("#myRequestsList");
    if (!list) return;
    list.innerHTML = data.requests?.length
      ? data.requests.map(item => requestCard(item, true)).join("")
      : '<div class="empty-state">Tu n’as pas encore envoyé de demande.</div>';
  } catch (e) {
    const list = modalContent.querySelector("#myRequestsList");
    if (list) list.innerHTML = '<div class="empty-state">' + escapeHtml(e.name === "AbortError" || e.name === "TimeoutError" ? "Le serveur met trop de temps à répondre. Réessaie dans un instant." : e.message) + '</div>';
  }
  if (modalContent.__myRequestsStatusHandler) {
    modalContent.removeEventListener("change", modalContent.__myRequestsStatusHandler);
  }
  modalContent.__myRequestsStatusHandler = async event => {
    const select = event.target.closest("[data-request-status]");
    if (!select || !modalContent.contains(select)) return;
    try {
      await api("/api/admin/requests/" + select.dataset.requestStatus, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
      toast("Statut de la demande mis à jour.");
    } catch (e) { toast(e.message); }
  };
  modalContent.addEventListener("change", modalContent.__myRequestsStatusHandler);
  if (modalContent.__myRequestsDeleteHandler) modalContent.removeEventListener("click", modalContent.__myRequestsDeleteHandler);
  modalContent.__myRequestsDeleteHandler = async event => {
    const button = event.target.closest("[data-request-delete]");
    if (!button || !modalContent.contains(button) || state.user?.role !== "admin") return;
    const id = button.dataset.requestDelete;
    const title = button.closest(".request-card")?.querySelector(".request-info strong")?.textContent || "ce titre";
    if (!confirm('Tu es sûr de vouloir supprimer la demande « ' + title + ' » ? Cette action est définitive.')) return;
    button.disabled = true;
    try {
      await api("/api/admin/requests/" + id, { method: "DELETE" });
      const data = await api("/api/requests/mine");
      const list = modalContent.querySelector("#myRequestsList");
      if (list) list.innerHTML = data.requests?.length ? data.requests.map(item => requestCard(item, true)).join("") : '<div class="empty-state">Tu n’as pas encore envoyé de demande.</div>';
      await loadRequests();
      toast("Demande supprimée.");
    } catch (e) { toast(e.message); button.disabled = false; }
  };
  modalContent.addEventListener("click", modalContent.__myRequestsDeleteHandler);
}
function renderContinueWatching() {
  const section = $("#continueSection"), grid = $("#continueGrid");
  if (!section || !grid) return;

  const items = readWatchHistory().filter(item =>
    item && item.id && item.duration > 0 &&
    item.currentTime > 5 && item.currentTime / item.duration < 0.95
  );

  const canShow = state.view === "home" &&
    Boolean(state.user) &&
    Boolean(state.activeProfile) &&
    items.length > 0;

  section.hidden = !canShow;
  section.classList.remove("continue-demo");

  if (!canShow) {
    grid.innerHTML = "";
    return;
  }

  grid.innerHTML = items.slice(0, 10).map(item => {
    const progress = Math.max(0, Math.min(100, item.currentTime / item.duration * 100));
    const poster = item.poster && /^https:\/\//i.test(item.poster)
      ? ' style="background-image:url(&quot;' + escapeHtml(item.poster) + '&quot;)"'
      : "";
    return '<button class="continue-card" type="button" data-resume-id="' + escapeHtml(item.id) + '">' +
      '<span class="continue-poster"' + poster + '><span class="continue-play">▶</span></span>' +
      '<span class="continue-card-info"><strong>' + escapeHtml(item.name) + '</strong><small>' + escapeHtml(typeLabel(item.type)) + (item.year ? ' · ' + escapeHtml(item.year) : '') + '</small>' +
      '<span class="continue-progress"><i style="width:' + progress.toFixed(1) + '%"></i></span>' +
      '<small>' + Math.floor(progress) + ' % regardé</small></span></button>';
  }).join("");
}
const HEIWA_SITE_ID = "pk_sz8TnAtO88Nn31mu";

async function buildHeiwaPlayback(title, episodeId = null) {
  const response = await api("/api/titles/" + encodeURIComponent(title.id));
  const details = response.title || response;
  const tmdbId = Number(details.tmdb_id || details.tmdbId || title.tmdb_id || title.tmdbId);
  if (!Number.isInteger(tmdbId) || tmdbId < 1) throw new Error("Identifiant TMDB manquant pour ce contenu.");
  const mediaType = details.tmdb_media_type || title.tmdb_media_type || ((details.type || title.type) === "film" ? "movie" : "tv");
  const embedType = mediaType === "movie" ? "movie" : "tv";
  let path = "/embed/" + embedType + "/" + tmdbId;
  if (embedType === "tv") {
    let season = 1, episode = 1;
    if (episodeId) {
      const data = await api("/api/titles/" + encodeURIComponent(title.id) + "/episodes");
      const selected = (data.episodes || []).find(item => String(item.id) === String(episodeId));
      if (!selected) throw new Error("Impossible de retrouver cet épisode.");
      season = Number(selected.seasonNumber) || 1;
      episode = Number(selected.episodeNumber) || 1;
    }
    path += "/" + season + "/" + episode;
  }
  const tokenData = await api("/api/heiwa/ad-free");
  if (!tokenData.token) throw new Error("Heiwa Stream n’a pas fourni le jeton sans publicité.");
  const params = new URLSearchParams({ site: HEIWA_SITE_ID, ad_free: tokenData.token, lang: "vf", autoplay: "1" });
  const titleLabel = title.name + (embedType === "tv" ? " · S" + (episodeId ? path.split("/").slice(-2)[0] : "1") + " E" + (episodeId ? path.split("/").slice(-1)[0] : "1") : "");
  return { url: "https://heiwastream.fr" + path + "?" + params.toString(), titleLabel };
}

async function launchHeiwaPlayback(title, episodeId = null) {
  try {
    const playback = await buildHeiwaPlayback(title, episodeId);
    recordSettingsPlay(title, episodeId);
    const reader = '<div class="player-video-frame" style="position:relative;width:100%;aspect-ratio:16/9;background:#000;overflow:hidden;border-radius:12px"><iframe title="Lecteur Heiwa Stream — ' + escapeHtml(playback.titleLabel) + '" src="' + escapeHtml(playback.url) + '" style="position:absolute;inset:0;width:100%;height:100%;border:0" frameborder="0" referrerpolicy="origin" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>';
    showModal('<div class="player-screen heiwa-player-screen"><h2>' + escapeHtml(playback.titleLabel) + '</h2>' + reader + '</div>');
  } catch (error) {
    console.error("Lecture Heiwa Stream :", error);
    toast(error.message || "Impossible de lancer le lecteur Heiwa Stream.");
  }
}
async function launchPlayback(title, resumeAt = 0, episodeId = null) {
  // Le visionnage est public : aucun compte ni profil n’est requis.
  return launchHeiwaPlayback(title, episodeId);
  if (!state.user) return openAuth("login");
  if (!state.activeProfile) return showProfileChooser();
  try {
    const playback = await api('/api/titles/' + encodeURIComponent(title.id) + '/play' + (episodeId ? '?episodeId=' + encodeURIComponent(episodeId) : ''));
    const videoUrl = new URL(playback.videoUrl, window.location.origin);
    if (!["http:", "https:"].includes(videoUrl.protocol)) throw new Error("Adresse vidéo invalide.");
    let nextEpisode = null;
    const currentEpisodeId = playback.episodeId || episodeId;
    if (currentEpisodeId) {
      try {
        const episodeData = await api("/api/titles/" + encodeURIComponent(title.id) + "/episodes");
        const orderedEpisodes = (episodeData.episodes || []).filter(item => item.hasVideo).sort((a,b) => Number(a.seasonNumber)-Number(b.seasonNumber) || Number(a.episodeNumber)-Number(b.episodeNumber));
        const currentIndex = orderedEpisodes.findIndex(item => String(item.id) === String(currentEpisodeId));
        if (currentIndex >= 0) nextEpisode = orderedEpisodes[currentIndex + 1] || null;
      } catch (_) {}
    }
    showModal('<div class="player-screen"><h2>' + escapeHtml(title.name) + '</h2><div class="player-video-frame"><video id="snowflixPlayer" class="popcine-player" autoplay playsinline src="' + escapeHtml(videoUrl.href) + '"></video><div class="popcine-controls"><button type="button" id="popcineBack" aria-label="Reculer de 10 secondes" title="−10 secondes">↶10</button><button type="button" id="popcinePlay" aria-label="Lecture ou pause">Ⅱ</button><button type="button" id="popcineForward" aria-label="Avancer de 10 secondes" title="+10 secondes">10↷</button><span id="popcineCurrent">0:00</span><input id="popcineSeek" type="range" min="0" max="1000" value="0" aria-label="Position de lecture"><span id="popcineDuration">0:00</span><label class="popcine-volume" title="Volume"><span aria-hidden="true">🔊</span><input id="popcineVolume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume"></label><div class="popcine-settings-wrap"><button type="button" id="popcineSettings" aria-label="Paramètres" title="Paramètres">⚙</button><div class="popcine-settings-menu" id="popcineSettingsMenu" hidden><label>Vitesse<select id="popcineSpeed"><option value="0.5">0,5×</option><option value="0.75">0,75×</option><option value="1" selected>Normale</option><option value="1.25">1,25×</option><option value="1.5">1,5×</option><option value="1.75">1,75×</option><option value="2">2×</option></select></label><label>Affichage<select id="popcineFit"><option value="contain" selected>Format d’origine</option><option value="cover">Remplir l’écran</option></select></label></div></div><button type="button" id="popcineFullscreen" aria-label="Plein écran" title="Plein écran">⛶</button></div><button type="button" class="player-next-episode" id="playerNextEpisode" hidden>Épisode suivant <span>→</span></button></div></div>');
    const video = $("#snowflixPlayer");
    const nextEpisodeButton = $("#playerNextEpisode");
    if (nextEpisode) {
      nextEpisodeButton.hidden = true;
      nextEpisodeButton.addEventListener("click", () => {
        const nextTitle = {...title, name: title.name + " · S" + nextEpisode.seasonNumber + " E" + nextEpisode.episodeNumber + " — " + nextEpisode.name};
        launchPlayback(nextTitle, 0, nextEpisode.id);
      });
    }
    const playerFrame = $(".player-video-frame");
    const playButton = $("#popcinePlay");
    const seekBar = $("#popcineSeek");
    const currentLabel = $("#popcineCurrent");
    const durationLabel = $("#popcineDuration");
    const formatTime = seconds => {
      if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
      const value = Math.floor(seconds);
      return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
    };
    const syncPlayerControls = () => {
      playButton.textContent = video.paused ? "▶" : "Ⅱ";
      currentLabel.textContent = formatTime(video.currentTime);
      durationLabel.textContent = formatTime(video.duration);
      if (Number.isFinite(video.duration) && video.duration > 0 && document.activeElement !== seekBar) {
        seekBar.value = String(Math.round(video.currentTime / video.duration * 1000));
      }
    };
    playButton.addEventListener("click", () => video.paused ? video.play().catch(() => {}) : video.pause());
    // Clic directement sur l'image : bascule lecture / pause (les commandes restent cliquables).
    video.addEventListener("click", () => video.paused ? video.play().catch(() => {}) : video.pause());
    $("#popcineBack").addEventListener("click", () => { video.currentTime = Math.max(0, video.currentTime - 10); revealPlayerControls(); });
    $("#popcineForward").addEventListener("click", () => { video.currentTime = Math.min(Number.isFinite(video.duration) ? video.duration : video.currentTime + 10, video.currentTime + 10); revealPlayerControls(); });
    const volumeControl = $("#popcineVolume");
    volumeControl.addEventListener("input", () => { video.volume = Number(volumeControl.value); video.muted = video.volume === 0; });
    const settingsButton = $("#popcineSettings");
    const settingsMenu = $("#popcineSettingsMenu");
    settingsButton.addEventListener("click", event => {
      event.stopPropagation();
      settingsMenu.hidden = !settingsMenu.hidden;
      revealPlayerControls();
    });
    $("#popcineSpeed").addEventListener("change", event => { video.playbackRate = Number(event.target.value); });
    $("#popcineFit").addEventListener("change", event => { video.style.objectFit = event.target.value; });
    document.addEventListener("click", event => {
      if (!event.target.closest(".popcine-settings-wrap")) settingsMenu.hidden = true;
    });
    video.addEventListener("play", syncPlayerControls);
    video.addEventListener("pause", syncPlayerControls);
    video.addEventListener("timeupdate", syncPlayerControls);
    video.addEventListener("loadedmetadata", syncPlayerControls);
    seekBar.addEventListener("input", () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = Number(seekBar.value) / 1000 * video.duration;
        syncPlayerControls();
      }
    });
    const enterFullscreen = () => {
      if (!document.fullscreenElement) playerFrame.requestFullscreen?.().catch(() => {});
    };
    const toggleFullscreen = () => {
      if (document.fullscreenElement) document.exitFullscreen?.();
      else enterFullscreen();
    };
    $("#popcineFullscreen").addEventListener("click", toggleFullscreen);

    let controlsHideTimer = null;
    const revealPlayerControls = () => {
      playerFrame.classList.remove("controls-hidden");
      if (controlsHideTimer) clearTimeout(controlsHideTimer);
      if (document.fullscreenElement === playerFrame && !video.paused) {
        controlsHideTimer = setTimeout(() => playerFrame.classList.add("controls-hidden"), 2300);
      }
    };
    const updateFullscreenControls = () => {
      if (controlsHideTimer) clearTimeout(controlsHideTimer);
      playerFrame.classList.remove("controls-hidden");
      if (document.fullscreenElement === playerFrame) revealPlayerControls();
    };
    // En plein écran, capter les mouvements au niveau du document : certains navigateurs
    // ne redistribuent pas toujours mousemove sur le conteneur vidéo après masquage des contrôles.
    const handlePlayerPointerMove = () => {
      // Toujours réafficher les commandes au mouvement, même si le navigateur
      // ne renvoie pas exactement le même élément dans document.fullscreenElement.
      revealPlayerControls();
    };
    document.addEventListener("pointermove", handlePlayerPointerMove, true);
    document.addEventListener("mousemove", handlePlayerPointerMove, true);
    window.addEventListener("pointermove", handlePlayerPointerMove, true);
    playerFrame.addEventListener("pointermove", handlePlayerPointerMove);
    playerFrame.addEventListener("mousemove", handlePlayerPointerMove);
    playerFrame.addEventListener("touchstart", revealPlayerControls, { passive: true });
    video.addEventListener("play", revealPlayerControls);
    video.addEventListener("pause", revealPlayerControls);
    document.addEventListener("fullscreenchange", updateFullscreenControls);

    if (window.__popcinePlayerKeyHandler) document.removeEventListener("keydown", window.__popcinePlayerKeyHandler);
    const playerKeyHandler = event => {
      if (!document.querySelector(".player-screen")) return;
      const target = event.target;
      const typing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName));
      if (typing && target !== playButton && target !== $("#popcineFullscreen")) return;
      if (event.key.toLowerCase() === "f" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        toggleFullscreen();
        revealPlayerControls();
      } else if (event.code === "Space") {
        event.preventDefault();
        if (video.paused) video.play().catch(() => {}); else video.pause();
        revealPlayerControls();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const offset = event.key === "ArrowLeft" ? -5 : 5;
        if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + offset));
        syncPlayerControls();
        revealPlayerControls();
      }
    };
    window.__popcinePlayerKeyHandler = playerKeyHandler;
    document.addEventListener("keydown", playerKeyHandler);
    video.addEventListener("contextmenu", event => event.preventDefault());
    let lastSaved = 0;
    const saveProgress = force => {
      if (!Number.isFinite(video.duration) || video.duration <= 0 || !Number.isFinite(video.currentTime)) return;
      if (!force && video.currentTime - lastSaved < 5) return;
      lastSaved = video.currentTime;
      const history = readWatchHistory().filter(item => String(item.id) !== String(title.id));
      history.unshift({ id: title.id, name: title.name, type: title.type, year: title.year, poster: title.poster, currentTime: video.currentTime, duration: video.duration, updatedAt: Date.now() });
      writeWatchHistory(history);
    };
    video.addEventListener("loadedmetadata", () => {
      if (resumeAt > 0 && resumeAt < video.duration - 5) video.currentTime = resumeAt;
    }, { once: true });
    video.addEventListener("timeupdate", () => saveProgress(false));
    video.addEventListener("pause", () => saveProgress(true));
    video.addEventListener("ended", () => {
      writeWatchHistory(readWatchHistory().filter(item => String(item.id) !== String(title.id)));
      renderContinueWatching();
      if (nextEpisode) nextEpisodeButton.hidden = false;
    });
    video.addEventListener("error", () => toast("Impossible de lire cette source vidéo."));
  } catch (e) {
    if (/Aucune source vidéo/i.test(e.message)) {
      showModal('<div class="profile-screen"><p class="section-overline">POP CINÉ · DISPONIBILITÉ</p><h2>Pas encore <span>disponible</span></h2><p class="modal-lead">La vidéo de « ' + escapeHtml(title.name) + ' » n’est pas encore disponible sur PopCiné. Tu peux faire une demande ou voter si quelqu’un l’a déjà proposée. Si une source est ajoutée, le titre pourra être mis à disposition.</p><div class="space-actions"><button class="button button-primary form-submit" id="requestMissingTitle">＋ Faire une demande</button><button class="text-button profile-cancel" id="closeMissingTitle">Plus tard</button></div></div>');
      $("#requestMissingTitle").onclick = () => {
        closeModal();
        goToView("requests");
        const input = $("#requestSearchInput") || $("#requestSearchMobileInput");
        if (input) { input.value = title.name; searchRequestTitles(title.name); }
        const mobileInput = $("#requestSearchMobileInput");
        if (mobileInput) mobileInput.value = title.name;
        const desktopInput = $("#requestSearchInput");
        if (desktopInput) desktopInput.value = title.name;
      };
      $("#closeMissingTitle").onclick = closeModal;
    } else toast(e.message);
  }
}

function render() {
  if (state.view === "tv" && String(state.user?.email || "").toLowerCase() !== "mazuu.bs@gmail.com") {
    state.view = "home";
    setRoute("/", true);
  }
  const grid = $("#catalogGrid");
  if (!grid) return;

  const list = visibleTitles();

  const visibleList = list.slice(0, state.visibleLimit);
  grid.innerHTML = state.view === "catalogue" && state.catalogLoading
    ? '<div class="requests-loading catalog-loading" role="status"><span class="requests-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>Chargement du catalogue...</span></div>'
    : list.length
      ? visibleList.map(card).join("") + (list.length > visibleList.length ? `<button class="button button-glass catalog-load-more" type="button" data-load-more>Afficher ${Math.min(120, list.length - visibleList.length)} contenus de plus (${visibleList.length}/${list.length})</button>` : "")
      : state.view !== "favorites" && state.catalogLoading && !state.titles.length
        ? '<div class="empty-state"></div>'
      : state.view !== "favorites" && state.catalogLoadError && !state.titles.length
        ? '<div class="empty-state">' + escapeHtml(state.catalogLoadError) + '<p><button class="button button-glass" type="button" data-catalog-retry>Réessayer</button></p></div>'
        : (() => {
        const suggestion = state.view !== "favorites" ? findSearchSuggestion(state.search) : null;
        return `<div class="empty-state">
          ${state.view === "favorites"
            ? (state.favoritesSearch.trim() ? "Aucun titre trouvé dans ta liste." : `<div class="favorites-empty-content"><h2>Ta liste t’attend</h2><p>Garde ici les films et séries que tu veux voir plus tard. Passe la souris sur une affiche et clique sur le marque-page, ou ajoute un titre depuis sa fiche.</p><div class="favorites-empty-actions"><button class="button button-primary" type="button" data-view="catalogue">Parcourir le catalogue</button><button class="button button-glass" type="button" data-view="home">Retour à l’accueil</button></div></div>`)
            : suggestion
              ? `Aucun résultat pour « ${escapeHtml(state.search) } ». Tu voulais dire <button class="smart-search-suggestion" type="button" data-smart-search="${escapeHtml(suggestion)}">${escapeHtml(suggestion)} ?</button>`
              : "Aucun résultat. Essaie une autre recherche."}
        </div>`;
      })();

  const headingWrap = $("#sectionHeadingTitle");
  const sectionTitle = $("#sectionTitle");
  if (headingWrap) headingWrap.hidden = state.view === "home";
  if (sectionTitle) {
    sectionTitle.innerHTML = state.view === "favorites"
      ? "Ma <span>liste</span>"
      : state.search
        ? "Résultats <span>de recherche</span>"
        : "Le <span>catalogue</span>";
  }

  $("#resultCount").textContent = state.catalogLoading && state.view === "catalogue"
    ? ""
    : `${list.length.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, " ")} contenu${list.length > 1 ? "s" : ""}`;

document.querySelectorAll("[data-filter]").forEach(button => {
    button.classList.toggle(
      "selected",
      button.dataset.filter === state.filter
    );
  });

  document.body.classList.toggle("mobile-catalogue", state.view === "catalogue" || state.view === "favorites");
  document.body.classList.toggle("mobile-favorites", state.view === "favorites");
  document.body.classList.toggle("mobile-home", state.view === "home");
  document.body.classList.toggle("view-home", state.view === "home");
  document.body.classList.toggle("view-tv", state.view === "tv");
  document.body.classList.toggle("view-shorts", state.view === "shorts");
  const shortsPage = $("#shortsPage");
  if (shortsPage) shortsPage.hidden = state.view !== "shorts";
  const canViewTv = String(state.user?.email || "").toLowerCase() === "mazuu.bs@gmail.com";
  document.querySelectorAll('[data-view="tv"]').forEach(button => { button.hidden = !canViewTv; });
  const tvPage = $("#tvPage");
  if (tvPage) tvPage.hidden = state.view !== "tv" || !canViewTv;
  const tvComingSoon = $("#tvComingSoon");
  if (tvComingSoon) tvComingSoon.hidden = state.view !== "tv" || canViewTv;

  document.body.classList.toggle("view-catalogue", state.view === "catalogue");
  document.body.classList.toggle("view-favorites", state.view === "favorites");
  document.body.classList.toggle("view-news", state.view === "news");
  document.body.classList.toggle("view-dmca", state.view === "dmca");
  document.body.classList.toggle("view-conditions", state.view === "conditions");
  const passPromo = $("#passPromo");
  if (passPromo) passPromo.hidden = state.view !== "home";
  const shortsLaunch = $(".shorts-launch-section");
  if (shortsLaunch) shortsLaunch.hidden = state.view !== "home";

  // Pagination des nouveautés : elle n'apparaît que si les articles dépassent une page.
  {
    const pager = document.getElementById("newsPager");
    const entries = [...document.querySelectorAll("#newsEntries .news-entry")];
    const pageSize = 5;
    const pageCount = Math.ceil(entries.length / pageSize);
    let currentPage = 1;
    const archiveEmpty = document.getElementById("newsArchiveEmpty");
    if (archiveEmpty) archiveEmpty.hidden = true;

    const renderNewsPage = page => {
      currentPage = Math.max(1, Math.min(pageCount || 1, page));
      entries.forEach((entry, index) => {
        entry.hidden = index < (currentPage - 1) * pageSize || index >= currentPage * pageSize;
      });
      if (!pager) return;
      pager.hidden = pageCount <= 1;
      pager.replaceChildren();
      if (pageCount <= 1) return;

      const addButton = (label, target, className, disabled = false) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = label;
        button.dataset.newsPage = String(target);
        button.disabled = disabled;
        if (className.includes("news-page-number") && target === currentPage) {
          button.classList.add("active");
          button.setAttribute("aria-current", "page");
        }
        pager.appendChild(button);
      };
      addButton("‹", currentPage - 1, "news-page-arrow", currentPage === 1);
      const pages = pageCount <= 5
        ? Array.from({length: pageCount}, (_, index) => index + 1)
        : [1, 2, 3, 4, pageCount];
      pages.forEach((number, index) => {
        if (index > 0 && number - pages[index - 1] > 1) {
          const ellipsis = document.createElement("span");
          ellipsis.className = "news-page-ellipsis";
          ellipsis.setAttribute("aria-hidden", "true");
          ellipsis.textContent = "…";
          pager.appendChild(ellipsis);
        }
        addButton(String(number), number, "news-page-number");
      });
      addButton("›", currentPage + 1, "news-page-arrow", currentPage === pageCount);
      pager.dataset.currentPage = String(currentPage);
    };

    renderNewsPage(1);
    if (pager) pager.addEventListener("click", event => {
      const button = event.target.closest("[data-news-page]");
      if (!button || button.disabled) return;
      event.preventDefault();
      renderNewsPage(Number(button.dataset.newsPage) || 1);
    });
  }
document.querySelectorAll("[data-view]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.view === state.view
    );
  });
  renderContinueWatching();
  renderTrending();
  renderFilmsOfMoment();
  renderSeriesOfMoment();
  renderAnimeOfMoment();
  renderCartoonsOfMoment();
  renderTopRated();
  renderWeeklyPick();
  document.body.classList.toggle("view-requests", state.view === "requests");
  renderRequests();
}

// Navigation de la sélection À la une par maintien et glissement horizontal.
{
  const hero = $("#hero");
  let pointerStartX = 0;
  let pointerStartY = 0;
  let heroDragging = false;
  let heroMoved = false;
  let activePointerId = null;
  hero.addEventListener("pointerdown", event => {
    if (event.target.closest("button, a, input, [data-hero-index]")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerStartX = event.clientX;
    pointerStartY = event.clientY;
    heroDragging = true;
    heroMoved = false;
    activePointerId = event.pointerId;
    if (state.heroTimer) clearTimeout(state.heroTimer);
    state.heroTimer = null;
    hero.classList.add("hero-grabbing");
    hero.setPointerCapture(event.pointerId);
  });
  hero.addEventListener("pointermove", event => {
    if (!heroDragging || event.pointerId !== activePointerId) return;
    const dx = event.clientX - pointerStartX;
    const dy = event.clientY - pointerStartY;
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) heroMoved = true;
  });
  const finishHeroDrag = event => {
    if (!heroDragging || (event && event.pointerId !== activePointerId)) return;
    const dx = (event?.clientX ?? pointerStartX) - pointerStartX;
    const dy = (event?.clientY ?? pointerStartY) - pointerStartY;
    const shouldChange = heroMoved && Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy);
    heroDragging = false;
    activePointerId = null;
    hero.classList.remove("hero-grabbing");
    if (shouldChange && state.heroTitles.length > 1) {
      renderFeaturedHero(state.heroIndex + (dx < 0 ? 1 : -1));
      hero.dataset.dragged = "true";
    } else {
      startHeroRotation();
    }
  };
  hero.addEventListener("pointerup", finishHeroDrag);
  hero.addEventListener("pointercancel", finishHeroDrag);
  hero.addEventListener("lostpointercapture", () => {
    if (heroDragging) finishHeroDrag();
  });
  hero.addEventListener("click", event => {
    if (hero.dataset.dragged !== "true") return;
    delete hero.dataset.dragged;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

$("#heroDots").addEventListener("click", e => {
  const dot = e.target.closest("[data-hero-index]");
  if (dot) renderFeaturedHero(Number(dot.dataset.heroIndex));
});
$("#weeklyPickCard").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

// Défilement horizontal par maintien + glissement à la souris.
function enableMouseDragScroll(selector) {
  const strip = $(selector);
  if (!strip) return;
  let dragging = false;
  let startX = 0;
  let startScrollLeft = 0;
  let moved = false;
  let activePointerId = null;
  strip.addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    dragging = true;
    moved = false;
    activePointerId = event.pointerId;
    startX = event.clientX;
    startScrollLeft = strip.scrollLeft;
    strip.classList.add("is-dragging");
    event.preventDefault();
    strip.setPointerCapture(event.pointerId);
  });
  strip.addEventListener("pointermove", event => {
    if (!dragging || event.pointerId !== activePointerId) return;
    const delta = event.clientX - startX;
    if (Math.abs(delta) > 5) moved = true;
    if (moved) strip.scrollLeft = startScrollLeft - delta;
  });
  const stopDragging = event => {
    if (!dragging || (event && event.pointerId !== activePointerId)) return;
    dragging = false;
    activePointerId = null;
    strip.classList.remove("is-dragging");
    if (moved) strip.dataset.dragged = "true";
  };
  strip.addEventListener("pointerup", stopDragging);
  strip.addEventListener("pointercancel", stopDragging);
  strip.addEventListener("lostpointercapture", stopDragging);
  strip.addEventListener("click", event => {
    if (strip.dataset.dragged !== "true") return;
    delete strip.dataset.dragged;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
enableMouseDragScroll("#filmsOfMomentGrid");
enableMouseDragScroll("#seriesOfMomentGrid");
enableMouseDragScroll("#animeOfMomentGrid");
enableMouseDragScroll("#cartoonsOfMomentGrid");
enableMouseDragScroll("#trendingGrid");
enableMouseDragScroll("#topRatedGrid");

$("#cartoonsOfMomentGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#animeOfMomentGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#seriesOfMomentGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#filmsOfMomentGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#trendingGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#topRatedGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#continueGrid").addEventListener("click", e => {
  const button = e.target.closest("[data-resume-id]");
  if (!button) return;
  const item = readWatchHistory().find(entry => String(entry.id) === String(button.dataset.resumeId));
  const title = state.titles.find(entry => String(entry.id) === String(button.dataset.resumeId));
  if (!item || !title) return toast("Ce titre n'est plus disponible dans le catalogue.");
  launchPlayback(title, Number(item.currentTime) || 0);
});

function loadTitles() {
  // Une seule requête catalogue à la fois, même si l'accueil et Catalogue
  // demandent les données simultanément.
  if (titlesLoadPromise) return titlesLoadPromise;

  const task = (async () => {
    const hasCachedCatalog = state.titles.length > 0;
    state.catalogLoading = true;
    state.catalogLoadError = "";
    if (!hasCachedCatalog) render();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const data = await api("/api/titles", { signal: controller.signal });
      const freshTitles = Array.isArray(data.titles) ? data.titles : [];

      state.titles = freshTitles;
      saveCatalogCache(freshTitles);
      removeUnavailableWatchHistory(state.titles);
      renderContinueWatching();
    } catch (e) {
      // Si le serveur ne répond jamais, on sort du loader et on permet de réessayer.
      if (!hasCachedCatalog) {
        state.catalogLoadError = e.name === "AbortError"
          ? "Le catalogue met trop de temps à répondre. Réessaie."
          : "Impossible de charger le catalogue. Vérifie ta connexion puis réessaie.";
      }
    } finally {
      clearTimeout(timeout);
      state.catalogLoading = false;
      render();
    }
  })();

  titlesLoadPromise = task.finally(() => {
    titlesLoadPromise = null;
  });
  return titlesLoadPromise;
}

function showGuestFavoritesPrompt() {
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">MA LISTE</p>
      <h2>Garde tes titres <span>de côté</span></h2>
      <p class="modal-lead">Crée un compte gratuit pour remplir Ma liste et la retrouver sur tous tes appareils.</p>
      <div class="space-actions">
        <button class="button button-primary form-submit" id="guestFavoritesRegister">Créer un compte</button>
        <button class="button button-glass form-submit" id="guestFavoritesLogin">J’ai déjà un compte</button>
        <button class="text-button profile-cancel" id="guestFavoritesLater">Plus tard</button>
      </div>
    </div>
  `);
  $("#guestFavoritesRegister").onclick = () => openAuth("register");
  $("#guestFavoritesLogin").onclick = () => openAuth("login");
  $("#guestFavoritesLater").onclick = closeModal;
}

async function loadFavorites(updateUrl = true) {
  if (updateUrl) setRoute(ROUTES.favorites);
  if (!state.user) {
    return showGuestFavoritesPrompt();
  }

  try {
    const data = await api("/api/favorites");

    state.favorites = Array.isArray(data.titles)
      ? data.titles
      : [];

    state.view = "favorites";
    state.filter = "all";
    state.search = "";
    state.favoritesSearch = "";
    $("#favoritesSearchInput").value = "";
    updateFavoritesSortMenu(state.favoritesSort || "added-desc");
    $("#searchInput").value = "";
    $("#catalogueSearchInput").value = "";
      $("#desktopCatalogueSearchInput").value = "";

    render();

    window.scrollTo({ top: 0, behavior: "smooth" });

  } catch (e) {
    toast(e.message);
  }
}

function showModal(html) {
  modalContent.innerHTML = html;

  backdrop.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function profileTile(profile, action = "select") {
  const photo = profile.photoUrl ? '<img class="profile-avatar-image" src="' + escapeHtml(profile.photoUrl) + '" alt="" loading="lazy" onerror="this.remove()">' : "";
  const initial = escapeHtml(profile.avatar || (profile.name || "S").trim().charAt(0).toUpperCase());
  return '<button class="profile-tile" type="button" data-profile-action="' + action + '" data-profile-id="' + profile.id + '">' +
    '<span class="profile-avatar">' + initial + photo + '</span>' +
    '<span class="profile-name">' + escapeHtml(profile.name) + '</span>' +
    '<span class="profile-action-hint">' + (action === "select" ? "Entrer" : "Modifier") + '</span></button>';
}

function showProfileChooser() {
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">VOTRE ESPACE PERSONNEL</p>
      <h2>Qui regarde <span>PopCiné</span> ?</h2>
      <p class="modal-lead">Choisissez votre profil pour retrouver vos favoris et votre univers.</p>
      <div class="profile-grid">${state.profiles.map(p => profileTile(p)).join("")}</div>
      <button class="button button-glass profile-add" id="newProfileButton" ${state.profiles.length >= 5 ? "disabled" : ""}>＋ Ajouter un profil <small>${state.profiles.length}/5</small></button>
    </div>
  `);
  modalContent.querySelectorAll("[data-profile-action='select']").forEach(button => {
    button.onclick = () => selectProfile(button.dataset.profileId);
  });
  $("#newProfileButton").onclick = openCreateProfile;
}

async function selectProfile(id) {
  try {
    await api(`/api/profiles/${encodeURIComponent(id)}/select`, { method: "POST" });
    state.activeProfile = state.profiles.find(p => String(p.id) === String(id)) || null;
    const returnToSpace = window.location.pathname === ROUTES.space;
    if (returnToSpace) {
      backdrop.classList.add("hidden");
      document.body.style.overflow = "";
    } else {
      closeModal();
    }
    await refreshFavorites();
    updateAccount();
    render();
    if (returnToSpace) openMySpace(false);
    toast(`Bienvenue, ${state.activeProfile?.name || "sur PopCiné"} !`);
  } catch (e) { toast(e.message); }
}

async function openCreateProfile() {
  await loadAvatarOrders();
  const characters = PROFILE_CHARACTER_OPTIONS;
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">NOUVEAU PROFIL</p>
      <h2>Créer un <span>profil</span></h2>
      <p class="modal-lead">Un espace à part, avec ses propres favoris.</p>
      <label class="form-field"><span>Nom du profil</span><input id="profileNameInput" maxlength="24" minlength="2" placeholder="Ex. Alex" required></label>
      ${avatarPickerMarkup("createAvatarPicker", PROFILE_CHARACTER_OPTIONS[0].image)}
      <p class="form-error" id="profileError"></p>
      <button class="button button-primary form-submit" id="createProfileSubmit">Créer le profil</button>
      <button class="text-button profile-cancel" id="cancelProfile">Retour</button>
    </div>
  `);
  let selectedAvatar = "S";
  let selectedPhotoUrl = characters[0].image;
  initAvatarPicker("createAvatarPicker", selectedPhotoUrl, value => { selectedPhotoUrl = value; });
  $("#cancelProfile").onclick = showProfileChooser;
  $("#createProfileSubmit").onclick = async () => {
    const name = $("#profileNameInput").value.trim();
    const error = $("#profileError");
    if (name.length < 2) { error.textContent = "Choisis un nom de 2 caractères minimum."; return; }
    const submit = $("#createProfileSubmit");
    submit.disabled = true;
    try {
      const data = await api("/api/profiles", { method: "POST", body: JSON.stringify({ name, avatar: selectedAvatar, photoUrl: selectedPhotoUrl }) });
      state.profiles = data.profiles || [...state.profiles, data.profile];
      showProfileChooser();
    } catch (e) {
      error.textContent = e.message;
      submit.disabled = false;
    }
  };
}

async function openAdminPanel() {
  showModal('<div class="profile-screen admin-screen"><p class="section-overline">POPCINÉ STUDIO</p><h2>Ouverture du <span>cockpit</span></h2><p class="modal-lead">Vérification des accès administrateur…</p></div>');
  try {
    const account = await api("/api/auth/me");
    state.user = account.user || null;
    if (state.user) {
      state.profiles = account.profiles || state.profiles;
      state.activeProfile = state.profiles.find(p => String(p.id) === String(account.activeProfileId)) || state.activeProfile;
    }
    updateAccount();
    if (state.user?.role !== "admin") {
      showModal('<div class="profile-screen admin-screen"><h2>Accès refusé</h2><p class="modal-lead">Ce compte ne possède pas les droits administrateur.</p><button class="text-button profile-cancel" id="adminBack">Retour à mon espace</button></div>');
      $("#adminBack").onclick = openMySpace;
      return;
    }
    await openAdminDashboard();
  } catch (e) {
    showModal('<div class="profile-screen admin-screen"><p class="section-overline">POPCINÉ STUDIO</p><h2>Impossible d’ouvrir <span>l’administration</span></h2><p class="modal-lead">' + escapeHtml(e.message || "Une erreur est survenue.") + '</p><button class="button button-primary form-submit" id="adminRetry">Réessayer</button><button class="text-button profile-cancel" id="adminBack">Retour à mon espace</button></div>');
    $("#adminRetry").onclick = openAdminPanel;
    $("#adminBack").onclick = openMySpace;
  }
}

function adminShell(active, title, subtitle, body) {
  const items = [
    ["dashboard","Vue d’ensemble","layout-dashboard"],
    ["contents","Contenus","clapperboard"],
    ["users","Utilisateurs","users"],
    ["payments","Paiements","wallet"],
    ["tools","Outils du catalogue","database"],
    ["avatars","Organisation des avatars","images"],
    ["notifications","Notifications clients","bell"]
  ];
  showModal('<div class="profile-screen admin-screen admin-dashboard">' +
    '<div class="admin-brand-row"><div><p class="section-overline">POPCINÉ STUDIO · ADMINISTRATION</p><h2>' + title + '</h2><p class="modal-lead">' + subtitle + '</p></div><span class="admin-live-mark">ADMIN</span></div>' +
    '<nav class="admin-nav" aria-label="Rubriques administration">' + items.map(([key,label,ico]) => '<button type="button" class="admin-nav-button ' + (active===key?'active':'') + '" data-admin-section="' + key + '"><span class="admin-nav-icon">' + popcineIcon(({dashboard:"dashboard",contents:"contents",users:"users",payments:"payments",tools:"tools",avatars:"avatars",notifications:"notifications"}[key])) + '</span><span>' + label + '</span></button>').join("") + '</nav>' +
    body + '<button class="text-button profile-cancel admin-exit" id="adminExit">← Retour à PopCiné</button></div>');
  modalContent.querySelectorAll("[data-admin-section]").forEach(button => {
    button.onclick = () => openAdminSection(button.dataset.adminSection);
  });
  $("#adminExit").onclick = openMySpace;
}

async function openAdminSection(section) {
  if (state.user?.role !== "admin") return openAdminPanel();
  if (section === "contents") return openAdminContents();
  if (section === "users") return openAdminUsers();
  if (section === "payments") return openAdminPayments();
  if (section === "tools") return openAdminTools();
  if (section === "avatars") return openAdminAvatarOrder();
  if (section === "notifications") return openAdminNotifications();
  return openAdminDashboard();
}

async function openAdminDashboard() {
  try {
    const data = await api("/api/admin/overview");
    adminShell("dashboard", 'Le cockpit <span>PopCiné</span>', "Toutes les commandes de ton site au même endroit.", 
      '<div class="admin-stat-grid">' +
      [['Contenus',data.titles,'▣'],['Comptes',data.users,'♙'],['Profils',data.profiles,'◉'],['Vidéos configurées',data.videos,'▶']].map(([label,value,ico]) => '<div class="admin-stat-card"><span>' + ico + '</span><small>' + label + '</small><strong>' + Number(value || 0).toLocaleString("fr-FR") + '</strong></div>').join("") +
      '</div><h3 class="admin-block-title">Accès rapides</h3><div class="admin-quick-grid">' +
      '<button type="button" data-admin-section="contents"><span>▣</span><strong>Gérer les contenus</strong><small>Ajouter, modifier, classer ou retirer</small></button>' +
      '<button type="button" data-admin-section="users"><span>♙</span><strong>Gérer les utilisateurs</strong><small>Consulter les comptes et leur activité</small></button>' +
      '<button type="button" data-admin-section="tools"><span>⚙</span><strong>Outils du catalogue</strong><small>Synchronisation et état du catalogue</small></button></div>' +
      '<div class="admin-note"><strong>Connecté en administrateur</strong><span>' + escapeHtml(state.user?.email || "") + '</span></div>');
    modalContent.querySelectorAll("[data-admin-section]").forEach(button => {
      button.onclick = () => openAdminSection(button.dataset.adminSection);
    });
  } catch (e) {
    adminShell("dashboard", 'Le cockpit <span>PopCiné</span>', "Les statistiques n’ont pas pu être chargées.", '<p class="form-error">' + escapeHtml(e.message) + '</p><button class="button button-primary form-submit" id="adminOverviewRetry">Réessayer</button>');
    $("#adminOverviewRetry").onclick = openAdminDashboard;
  }
}

async function openAdminNotifications(){
  try{
    const data=await api("/api/admin/notifications");
    const notifications=Array.isArray(data.notifications)?data.notifications:[];
    adminShell("notifications",'Notifications <span>clients</span>',"Publie et gère les annonces visibles par tous les comptes PopCiné.",
      '<form id="adminNotificationForm" class="admin-notification-form"><input type="hidden" name="id" value=""><label class="form-field"><span id="adminNotificationFormTitle">Titre de l’annonce</span><input name="title" maxlength="100" minlength="3" placeholder="Ex. Maintenance prévue" required></label><label class="form-field"><span>Ton message</span><textarea name="message" maxlength="3000" minlength="3" rows="5" placeholder="Écris ton message pour les clients..." required></textarea></label><p class="form-error" id="adminNotificationError" aria-live="polite"></p><div class="admin-notification-form-actions"><button class="button button-primary form-submit" id="adminNotificationSubmit" type="submit">Publier la notification</button><button class="text-button" id="adminNotificationCancel" type="button" hidden>Annuler la modification</button></div></form><h3 class="admin-block-title">Annonces publiées</h3><div class="admin-notification-list">'+(notifications.length?notifications.map(item=>'<article class="admin-notification-row"><div class="admin-notification-row-content"><strong>'+escapeHtml(item.title)+'</strong><p>'+escapeHtml(item.message)+'</p><small>Publiée le '+escapeHtml(item.createdAt?new Date(item.createdAt).toLocaleString("fr-FR",{dateStyle:"medium",timeStyle:"short"}):"")+' · Visible par tous les clients</small></div><div class="admin-notification-actions"><button type="button" class="text-button" data-notification-edit="'+Number(item.id)+'">Modifier</button><button type="button" class="text-button admin-notification-delete" data-notification-delete="'+Number(item.id)+'">Supprimer</button></div></article>').join(""):'<p class="empty-state">Tu n’as encore publié aucune annonce.</p>')+'</div>');
    const form=$("#adminNotificationForm"),titleInput=form.elements.title,messageInput=form.elements.message,idInput=form.elements.id;
    const submit=$("#adminNotificationSubmit"),cancel=$("#adminNotificationCancel"),error=$("#adminNotificationError");
    const resetForm=()=>{form.reset();idInput.value="";$("#adminNotificationFormTitle").textContent="Titre de l’annonce";submit.textContent="Publier la notification";cancel.hidden=true;error.textContent="";};
    cancel.onclick=resetForm;
    modalContent.querySelectorAll("[data-notification-edit]").forEach(button=>button.onclick=()=>{
      const item=notifications.find(entry=>Number(entry.id)===Number(button.dataset.notificationEdit));
      if(!item)return;
      idInput.value=String(item.id);titleInput.value=item.title;messageInput.value=item.message;
      $("#adminNotificationFormTitle").textContent="Modifier l’annonce";submit.textContent="Enregistrer les modifications";cancel.hidden=false;error.textContent="";
      form.scrollIntoView({behavior:"smooth",block:"center"});titleInput.focus();
    });
    modalContent.querySelectorAll("[data-notification-delete]").forEach(button=>button.onclick=async()=>{
      const id=button.dataset.notificationDelete;
      if(!confirm("Supprimer définitivement cette notification ? Elle disparaîtra aussi chez les clients."))return;
      button.disabled=true;
      try{await api("/api/admin/notifications/"+encodeURIComponent(id),{method:"DELETE"});toast("Notification supprimée.");openAdminNotifications();}
      catch(err){toast(err.message||"Impossible de supprimer la notification.");button.disabled=false;}
    });
    form.onsubmit=async e=>{
      e.preventDefault();
      const editing=Boolean(idInput.value);
      const values={title:titleInput.value,message:messageInput.value};
      submit.disabled=true;cancel.disabled=true;error.textContent="";
      try{
        if(editing)await api("/api/admin/notifications/"+encodeURIComponent(idInput.value),{method:"PATCH",body:JSON.stringify(values)});
        else await api("/api/admin/notifications",{method:"POST",body:JSON.stringify(values)});
        toast(editing?"Notification modifiée.":"Notification publiée pour tous les clients.");openAdminNotifications();
      }catch(err){error.textContent=err.message;submit.disabled=false;cancel.disabled=false;}
    };
  }catch(err){adminShell("notifications",'Notifications <span>clients</span>',"Impossible de charger les annonces.",'<p class="form-error">'+escapeHtml(err.message)+'</p><button class="button button-primary form-submit" id="adminNotificationsRetry">Réessayer</button>');$("#adminNotificationsRetry").onclick=openAdminNotifications;}
}

async function openAdminContents() {
  try {
    const [data, weeklyData] = await Promise.all([api("/api/admin/titles"), api("/api/weekly-pick")]);
    const titles = Array.isArray(data.titles) ? data.titles : [];
    let weeklyPickId = weeklyData.title ? String(weeklyData.title.id) : "";
    let visibleAdminCount = 40;
    let filteredTitles = titles;
    adminShell("contents", 'Gestion des <span>contenus</span>', "Ajoute, modifie et organise les films, séries et autres contenus.",
      '<div class="admin-content-toolbar"><button class="button button-primary" id="adminAddTitle">＋ Ajouter un contenu</button></div>' +
      '<label class="admin-search-wrap"><span>⌕</span><input id="adminTitleSearch" type="search" placeholder="Rechercher un film, une série..." autocomplete="off" aria-label="Rechercher dans les contenus"></label>' +
      '<p class="admin-results-count" id="adminResultsCount"></p><div class="admin-title-list" id="adminTitleList"></div><button class="button button-glass admin-load-more" id="adminLoadMore" type="button">Afficher plus</button>');
    const renderAdminList = () => {
      const list = $("#adminTitleList"), count = $("#adminResultsCount"), more = $("#adminLoadMore");
      const shown = filteredTitles.slice(0, visibleAdminCount);
      count.textContent = titles.length + " contenus au catalogue · " + filteredTitles.length + " résultat(s) · " + shown.length + " affiché(s)";
      list.innerHTML = shown.length ? shown.map(t =>
        '<div class="admin-title-row" data-admin-search="' + escapeHtml([t.name,typeLabel(t.type),t.genre,t.year].filter(Boolean).join(' ').toLocaleLowerCase("fr")) + '"><div class="admin-title-poster" style="' + (t.poster && /^https:\/\//i.test(t.poster) ? 'background-image:url(&quot;' + escapeHtml(t.poster) + '&quot;)' : '') + '"></div>' +
        '<div class="admin-title-meta"><strong>' + escapeHtml(t.name) + '</strong><small>' + escapeHtml(typeLabel(t.type)) + (t.year ? ' · ' + escapeHtml(t.year) : '') + '</small></div>' +
        '<select class="admin-category-select" data-admin-category="' + t.id + '" aria-label="Déplacer ' + escapeHtml(t.name) + ' vers une catégorie">' +
        [['film','Film'],['serie','Série'],['anime','Anime'],['dessin','Dessin animé'],['jeunesse','Jeunesse'],['kdrama','K-Drama'],['documentaire','Documentaire'],['reality','Télé-réalité'],['talkshow','Talk-show']].map(([value,label]) => '<option value="' + value + '" ' + (t.type===value?'selected':'') + '>' + label + '</option>').join("") +
        '</select><button class="button button-glass admin-weekly-pick ' + (weeklyPickId===String(t.id)?'selected':'') + '" data-admin-weekly-pick="' + t.id + '" type="button">' + (weeklyPickId===String(t.id)?'★ Choisi':'☆ Choisir semaine') + '</button><button class="button button-glass admin-edit" data-admin-edit="' + t.id + '" type="button">Modifier</button>' + (["serie","anime","dessin","jeunesse","kdrama"].includes(t.type) ? '<button class="button button-glass" data-admin-episodes="' + t.id + '" type="button">Gérer les épisodes / TMDB</button>' : '<button class="button button-glass" data-admin-tmdb-movie="' + t.id + '" type="button">Remplacer la fiche par TMDB</button>') + '<button class="button button-glass admin-delete" data-admin-delete="' + t.id + '" type="button" aria-label="Supprimer ' + escapeHtml(t.name) + '">×</button></div>'
      ).join("") : '<p class="empty-state">Aucun contenu trouvé.</p>';
      more.hidden = shown.length >= filteredTitles.length;
      more.textContent = "Afficher " + Math.min(40,filteredTitles.length-shown.length) + " contenus de plus";
      list.querySelectorAll("[data-admin-weekly-pick]").forEach(button => {
        button.onclick = async () => {
          const title = titles.find(t => String(t.id) === button.dataset.adminWeeklyPick);
          if (!title) return;
          button.disabled = true;
          try {
            if (weeklyPickId === String(title.id)) {
              await api("/api/admin/weekly-pick", { method: "DELETE" });
              weeklyPickId = "";
              state.weeklyPick = null;
              toast("Choix de la semaine retiré.");
            } else {
              await api("/api/admin/weekly-pick/" + encodeURIComponent(title.id), { method: "PUT" });
              weeklyPickId = String(title.id);
              state.weeklyPick = title;
              toast(title.name + " est le choix de la semaine !");
            }
            state.weeklyPickLoaded = true;
            renderWeeklyPick();
            renderAdminList();
          } catch (e) {
            button.disabled = false;
            toast(e.message);
          }
        };
      });
      list.querySelectorAll("[data-admin-edit]").forEach(button => button.onclick = () => openAdminEditor(titles.find(t => String(t.id)===button.dataset.adminEdit)));
      list.querySelectorAll("[data-admin-episodes]").forEach(button => button.onclick = () => { const title=titles.find(t=>String(t.id)===button.dataset.adminEpisodes); if(title) openAdminEpisodes(title.id,title.name); });
      list.querySelectorAll("[data-admin-tmdb-movie]").forEach(button => {
        button.onclick = async () => {
          const title = titles.find(t => String(t.id) === button.dataset.adminTmdbMovie);
          if (!title || !confirm('Remplacer les informations saisies manuellement pour "' + title.name + '" par la fiche TMDB ? Le lien vidéo et les favoris seront conservés.')) return;
          button.disabled = true;
          button.textContent = "Récupération TMDB…";
          try {
            const result = await api("/api/admin/titles/" + encodeURIComponent(title.id) + "/sync-movie", {method:"POST",body:"{}"});
            await loadTitles();
            toast("Fiche TMDB importée pour " + (result.title?.name || title.name) + ".");
            openAdminContents();
          } catch (e) {
            button.disabled = false;
            button.textContent = "Remplacer par TMDB";
            toast(e.message);
          }
        };
      });
      list.querySelectorAll("[data-admin-category]").forEach(select => {
        select.onchange = async () => {
          const title = titles.find(t => String(t.id)===select.dataset.adminCategory);
          if (!title || select.value===title.type) return;
          const nextType=select.value; select.disabled=true;
          try { await api("/api/admin/titles/"+encodeURIComponent(title.id),{method:"PATCH",body:JSON.stringify({type:nextType})}); await loadTitles(); await loadTrending(); toast(title.name+" déplacé dans "+typeLabel(nextType)+"."); openAdminContents(); }
          catch(e){select.value=title.type;select.disabled=false;toast(e.message);}
        };
      });
      list.querySelectorAll("[data-admin-delete]").forEach(button => {
        button.onclick = async () => {
          const title=titles.find(t=>String(t.id)===button.dataset.adminDelete);
          if(!title || !confirm('Supprimer définitivement "'+title.name+'" du catalogue ?')) return;
          button.disabled=true;
          try { await api("/api/admin/titles/"+encodeURIComponent(title.id),{method:"DELETE"}); await loadTitles(); toast("Contenu supprimé du catalogue."); openAdminContents(); }
          catch(e){button.disabled=false;toast(e.message);}
        };
      });
    };
    renderAdminList();
    $("#adminAddTitle").onclick=()=>openAdminEditor(null);
    $("#adminLoadMore").onclick=()=>{visibleAdminCount+=40;renderAdminList();};
    $("#adminTitleSearch").oninput=event=>{const q=event.target.value.trim().toLocaleLowerCase("fr");filteredTitles=titles.filter(t=>[t.name,typeLabel(t.type),t.genre,t.year].filter(Boolean).join(" ").toLocaleLowerCase("fr").includes(q));visibleAdminCount=40;renderAdminList();};
  } catch(e) {
    adminShell("contents",'Gestion des <span>contenus</span>','Impossible de charger le catalogue.', '<p class="form-error">'+escapeHtml(e.message)+'</p><button class="button button-primary form-submit" id="adminContentsRetry">Réessayer</button>');
    $("#adminContentsRetry").onclick=openAdminContents;
  }
}

async function openAdminUsers() {
  try {
    const data=await api("/api/admin/users");
    const users=Array.isArray(data.users)?data.users:[];
    adminShell("users",'Gestion des <span>utilisateurs</span>',"Consulte et modifie les informations des comptes PopCiné.",
      '<label class="admin-search-wrap"><span>⌕</span><input id="adminUserSearch" type="search" placeholder="Rechercher par nom ou e-mail…" autocomplete="off"></label><p class="admin-results-count">'+users.length+' compte(s) inscrit(s)</p><div class="admin-user-list" id="adminUserList"></div>');
    const list=$("#adminUserList");
    const render=items=>{
      list.innerHTML=items.length?items.map(user=>'<article class="admin-user-row" data-admin-user-search="'+escapeHtml((user.name+" "+user.email+" "+(user.phone||"")).toLocaleLowerCase("fr"))+'"><div class="admin-user-avatar">'+escapeHtml((user.name||"?").charAt(0).toUpperCase())+'</div><div class="admin-user-meta"><strong>'+escapeHtml(user.name||"Nom non renseigné")+'</strong><small>'+escapeHtml(user.email||"E-mail non renseigné")+'</small><small>'+(user.phone?escapeHtml(user.phone):'Tu n’as pas encore ajouté de numéro de téléphone')+'</small></div><div class="admin-user-actions"><button class="button button-primary admin-edit-user" data-edit-user="'+user.id+'" type="button">Modifier</button></div></article>').join(""):'<p class="empty-state">Aucun compte trouvé.</p>';
      list.querySelectorAll("[data-edit-user]").forEach(button=>button.onclick=()=>{
        const user=users.find(item=>String(item.id)===button.dataset.editUser);
        if(!user)return;
        showModal('<div class="profile-screen"><p class="section-overline">GESTION DU COMPTE</p><h2>Modifier les <span>informations</span></h2><form id="adminEditUserForm"><label class="form-field"><span>Prénom / nom</span><input name="name" type="text" maxlength="60" value="'+escapeHtml(user.name||"")+'" required></label><label class="form-field"><span>Adresse e-mail</span><input name="email" type="email" maxlength="180" value="'+escapeHtml(user.email||"")+'" required></label><label class="form-field"><span>Numéro de téléphone</span><input name="phone" type="tel" maxlength="30" value="'+escapeHtml(user.phone||"")+'" placeholder="Ex. 06 12 34 56 78"></label><p class="form-error" id="adminEditUserError"></p><button class="button button-primary form-submit" type="submit">Enregistrer</button></form><button class="text-button profile-cancel" id="adminEditUserCancel">Annuler</button></div>');
        $("#adminEditUserCancel").onclick=openAdminUsers;
        $("#adminEditUserForm").onsubmit=async e=>{
          e.preventDefault();
          const form=e.currentTarget;
          const values=Object.fromEntries(new FormData(form));
          const error=$("#adminEditUserError");
          const submit=form.querySelector('[type="submit"]');
          submit.disabled=true;
          try{
            await api("/api/admin/users/"+encodeURIComponent(user.id)+"/details",{method:"PATCH",body:JSON.stringify(values)});
            toast("Informations du compte mises à jour.");
            openAdminUsers();
          }catch(err){error.textContent=err.message;submit.disabled=false;}
        };
      });
    };
    render(users);
    $("#adminUserSearch").oninput=event=>{const q=event.target.value.trim().toLocaleLowerCase("fr");render(users.filter(user=>(user.name+" "+user.email+" "+(user.phone||"")).toLocaleLowerCase("fr").includes(q)));};
  }catch(e){
    adminShell("users",'Gestion des <span>utilisateurs</span>',"Impossible de charger les comptes.",'<p class="form-error">'+escapeHtml(e.message)+'</p><button class="button button-primary form-submit" id="adminUsersRetry">Réessayer</button>');
    $("#adminUsersRetry").onclick=openAdminUsers;
  }
}

async function openAdminPayments() {
  try {
    const data=await api("/api/admin/access-requests");
    const requests=Array.isArray(data.requests)?data.requests:[];
    adminShell("payments",'Validation des <span>paiements</span>',"Vérifie chaque paiement dans PayPal ou sur la blockchain avant d’accorder l’accès à vie.",
      '<p class="admin-results-count">'+requests.filter(r=>r.status==="pending").length+' demande(s) en attente · '+requests.length+' au total</p><div class="admin-user-list" id="adminPaymentList"></div>');
    const list=$("#adminPaymentList");
    list.innerHTML=requests.length?requests.map(r=>'<article class="admin-user-row"><div class="admin-user-avatar">'+(r.method==="ltc"?'Ł':'P')+'</div><div class="admin-user-meta"><strong>'+escapeHtml(r.name)+' · '+escapeHtml(r.email)+'</strong><small>'+(r.method==="paypal"?'PayPal':'Litecoin')+' · '+(r.createdAt?new Date(r.createdAt).toLocaleString("fr-FR"):"")+'</small><small>'+(r.method==="ltc"?'Montant : '+escapeHtml(r.ltcAmount||"—")+' LTC · ':'')+'Référence : '+escapeHtml(r.reference||"—")+'</small><small>Statut : '+escapeHtml(r.status)+'</small></div>'+(r.status==="pending"?'<div class="admin-user-actions"><button class="button button-primary" data-review-payment="'+r.id+'" data-decision="approved" type="button">Valider</button><button class="button button-glass" data-review-payment="'+r.id+'" data-decision="rejected" type="button">Refuser</button></div>':'')+'</article>').join(""):'<p class="empty-state">Aucune demande de paiement pour le moment.</p>';
    list.querySelectorAll("[data-review-payment]").forEach(button=>button.onclick=async()=>{
      const decision=button.dataset.decision;
      if(decision==="approved"&&!confirm("Tu as vérifié que le paiement de 4,99 € a bien été reçu ? L’accès à vie sera activé."))return;
      button.disabled=true;
      try{await api("/api/admin/access-requests/"+encodeURIComponent(button.dataset.reviewPayment)+"/review",{method:"POST",body:JSON.stringify({decision})});toast(decision==="approved"?"Accès à vie activé.":"Demande refusée.");openAdminPayments();}
      catch(e){toast(e.message);button.disabled=false;}
    });
  } catch(e) {
    adminShell("payments",'Validation des <span>paiements</span>',"Impossible de charger les demandes.",'<p class="form-error">'+escapeHtml(e.message)+'</p><button class="button button-primary form-submit" id="adminPaymentsRetry">Réessayer</button>');
    $("#adminPaymentsRetry").onclick=openAdminPayments;
  }
}


function applyAvatarOrder(order) {
  if (!Array.isArray(order)) return;
  const byImage=new Map(PROFILE_LIBRARY_OPTIONS.map(item=>[item.image,item]));
  const ordered=order.map(image=>byImage.get(image)).filter(Boolean), used=new Set(ordered.map(item=>item.image));
  PROFILE_LIBRARY_OPTIONS.forEach(item=>{if(!used.has(item.image))ordered.push(item);});
  PROFILE_LIBRARY_OPTIONS=ordered;
}
function applyCharacterOrder() {
  PROFILE_CHARACTER_OPTIONS = PROFILE_LIBRARY_OPTIONS.slice(0, 8);
}
async function loadAvatarOrders() {
  try { const data=await api("/api/avatar-orders",{cache:"no-store"}); applyAvatarOrder(data.libraryOrder); applyCharacterOrder(); }
  catch(error) { console.warn("Ordre des avatars indisponible :",error.message); }
}
async function openAdminAvatarOrder() {
  try {
    const data=await api("/api/avatar-orders",{cache:"no-store"});
    if(Array.isArray(data.libraryOrder))applyAvatarOrder(data.libraryOrder);
    applyCharacterOrder();
    const renderTiles=items=>items.map(item=>'<button type="button" class="avatar-order-tile" data-avatar-order-tile data-image="'+escapeHtml(item.image)+'" title="Maintiens puis déplace '+escapeHtml(item.name)+'"><img src="'+escapeHtml(item.image)+'" alt=""><span>'+escapeHtml(item.name)+'</span><small>Maintenir pour déplacer</small></button>').join("");
    adminShell("avatars",'Organisation des <span>avatars</span>',"Déplace les avatars dans l’ordre souhaité. Les 8 premiers seront automatiquement affichés dans la rangée des profils.",
      '<section class="avatar-order-section"><h3>Toute la bibliothèque</h3><p>Les 8 premiers avatars de cette liste seront visibles dans les profils.</p><div class="avatar-order-grid" data-avatar-order-grid="library">'+renderTiles(PROFILE_LIBRARY_OPTIONS)+'</div></section>'+
      '<button type="button" class="button button-primary form-submit" id="saveAvatarOrder">Enregistrer l’ordre pour tout le monde</button><p class="form-error" id="avatarOrderError" aria-live="polite"></p>');
    let holdTimer=null, dragging=null, startX=0, startY=0, activeGrid=null, activePointerId=null, holdCancelled=false;
    modalContent.querySelectorAll("[data-avatar-order-tile]").forEach(tile=>{
      tile.draggable=false;
      const image=tile.querySelector("img"); if(image) image.draggable=false;
    });
    modalContent.querySelectorAll("[data-avatar-order-grid]").forEach(grid=>{
      grid.addEventListener("pointerdown",event=>{
        const tile=event.target.closest("[data-avatar-order-tile]");
        if(!tile || (event.pointerType==="mouse" && event.button!==0)) return;
        clearTimeout(holdTimer); holdCancelled=false;
        startX=event.clientX; startY=event.clientY; activeGrid=grid; activePointerId=event.pointerId;
        try{grid.setPointerCapture(event.pointerId);}catch{}
        event.preventDefault();
        holdTimer=setTimeout(()=>{
          if(activeGrid!==grid || holdCancelled) return;
          dragging=tile;
          tile.classList.add("is-avatar-dragging");
          grid.classList.add("is-avatar-reordering");
        },450);
      });
      grid.addEventListener("pointermove",event=>{
        if(activeGrid!==grid || event.pointerId!==activePointerId) return;
        if(!dragging){
          if(Math.hypot(event.clientX-startX,event.clientY-startY)>14){
            holdCancelled=true; clearTimeout(holdTimer); holdTimer=null;
          }
          return;
        }
        event.preventDefault();
        const target=document.elementFromPoint(event.clientX,event.clientY)?.closest("[data-avatar-order-tile]");
        if(!target || target===dragging || target.parentElement!==grid) return;
        const rect=target.getBoundingClientRect();
        const after=event.clientY>rect.top+rect.height/2 ||
          (Math.abs(event.clientY-(rect.top+rect.height/2))<rect.height/2 && event.clientX>rect.left+rect.width/2);
        grid.insertBefore(dragging,after?target.nextSibling:target);
      });
      const finish=event=>{
        if(event && activePointerId!==null && event.pointerId!==activePointerId) return;
        clearTimeout(holdTimer); holdTimer=null;
        if(dragging){dragging.classList.remove("is-avatar-dragging");grid.classList.remove("is-avatar-reordering");}
        dragging=null; activeGrid=null; activePointerId=null; holdCancelled=false;
      };
      grid.addEventListener("pointerup",finish);
      grid.addEventListener("pointercancel",finish);
      grid.addEventListener("lostpointercapture",finish);
      grid.addEventListener("click",event=>{if(holdCancelled || dragging) {event.preventDefault();event.stopPropagation();}},true);
    });
    $("#saveAvatarOrder").onclick=async()=>{
      const button=$("#saveAvatarOrder"),error=$("#avatarOrderError");
      const readOrder=key=>Array.from(modalContent.querySelector('[data-avatar-order-grid="'+key+'"]').querySelectorAll("[data-avatar-order-tile]")).map(tile=>tile.dataset.image);
      const libraryOrder=readOrder("library");
      const payload={characterOrder:libraryOrder.slice(0,8),libraryOrder};
      button.disabled=true;button.textContent="Enregistrement…";error.textContent="";
      try{await api("/api/admin/avatar-orders",{method:"PUT",body:JSON.stringify(payload)});applyAvatarOrder(payload.libraryOrder);applyCharacterOrder();toast("Ordre des avatars enregistré pour tout le monde.");button.textContent="Ordre enregistré ✓";}
      catch(e){error.textContent=e.message;button.disabled=false;button.textContent="Enregistrer l’ordre pour tout le monde";}
    };
  }catch(e){adminShell("avatars",'Organisation des <span>avatars</span>',"Impossible de charger les avatars.",'<p class="form-error">'+escapeHtml(e.message)+'</p><button class="button button-primary" id="retryAvatarOrder">Réessayer</button>');$("#retryAvatarOrder").onclick=openAdminAvatarOrder;}
}

async function openAdminTools() {
  try {
    const data=await api("/api/admin/overview");
    adminShell("tools",'Outils du <span>catalogue</span>',"Les outils de maintenance et de mise à jour de PopCiné.",
      '<div class="admin-tool-card"><div><span class="admin-tool-icon">↻</span><h3>Synchronisation TMDB</h3><p>Met à jour les fiches, les affiches, les notes et les catégories depuis TMDB. Les contenus déjà personnalisés gardent leurs affiches.</p></div><button class="button button-primary" id="adminSyncButton" '+(data.tmdbEnabled?'':'disabled')+'>Lancer la synchronisation</button><small id="adminSyncStatus">'+(data.tmdbEnabled?'Synchronisation automatique activée.':'Clé TMDB non configurée sur le serveur.')+'</small></div>' +
      '<div class="admin-tool-card"><div><span class="admin-tool-icon">◉</span><h3>Disponibilité HeiwaStream</h3><p>Compare les titres PopCiné au catalogue réellement disponible sur HeiwaStream. Les favoris et les fiches personnalisées sont conservés.</p></div><button class="button button-primary" id="adminHeiwaSyncButton" '+(data.heiwaEnabled?'':'disabled')+'>Synchroniser Heiwa</button><small id="adminHeiwaSyncStatus">'+(data.heiwaEnabled?'Prêt à vérifier les disponibilités.':'Clé Heiwa non configurée sur le serveur.')+'</small></div>' +
      '<div class="admin-tool-card"><div><span class="admin-tool-icon">＋</span><h3>Importer le catalogue HeiwaStream</h3><p>Récupère la liste complète Heiwa en une requête, puis ajoute les fiches absentes avec les informations TMDB (titres, résumés, affiches et genres). Les fiches existantes ne sont pas écrasées.</p></div><button class="button button-primary" id="adminHeiwaImportButton" '+(data.heiwaEnabled?'':'disabled')+'>Importer les contenus manquants</button><small id="adminHeiwaImportStatus">'+(data.heiwaEnabled?'Prêt à importer le catalogue complet.':'Clé Heiwa non configurée sur le serveur.')+'</small></div>' +
      '<div class="admin-tool-card"><div><span class="admin-tool-icon">▤</span><h3>Saisons et épisodes Heiwa</h3><p>Importe toutes les saisons et tous les épisodes depuis l’export Heiwa en une seule requête, beaucoup plus rapide. Les fiches, affiches et résumés existants sont conservés.</p></div><button class="button button-primary" id="adminHeiwaEpisodesButton" '+(data.heiwaEnabled?'':'disabled')+'>Importer tous les épisodes Heiwa</button><small id="adminHeiwaEpisodesStatus">'+(data.heiwaEnabled?'Prêt à importer l’export complet des épisodes Heiwa.':'Clé Heiwa non configurée sur le serveur.')+'</small></div>' +
      '<div class="admin-tool-card"><div><span class="admin-tool-icon">▣</span><h3>État du catalogue</h3><p>'+Number(data.titles||0).toLocaleString("fr-FR")+' fiches · '+Number(data.videos||0).toLocaleString("fr-FR")+' sources vidéo renseignées · '+Number(data.withoutVideos||0).toLocaleString("fr-FR")+' sans source vidéo.</p></div><button class="button button-glass" id="adminRefreshStats">Actualiser les chiffres</button></div>' +
      '<p class="admin-safe-note">Les outils ne modifient pas les variables Railway ni les réglages de la base de données.</p>');
    const sync=$("#adminSyncButton");
    if(sync)sync.onclick=async()=>{
      const status=$("#adminSyncStatus");sync.disabled=true;sync.textContent="Import en cours…";status.textContent="Le catalogue est en cours de mise à jour. Cela peut prendre plusieurs minutes.";
      try{const result=await api("/api/admin/sync",{method:"POST"});status.textContent="Synchronisation terminée : "+Number(result.count||0).toLocaleString("fr-FR")+" fiches traitées.";toast("Catalogue synchronisé.");await loadTitles();}
      catch(e){status.textContent=e.message;toast(e.message);}
      finally{sync.disabled=false;sync.textContent="Relancer la synchronisation";}
    };
    const heiwaButton=$("#adminHeiwaSyncButton");
    const heiwaStatus=$("#adminHeiwaSyncStatus");
    const showHeiwaProgress=current=>{
      const processed=Number(current.processed||0),total=Number(current.total||0);
      const checked=Number(current.checked||0),available=Number(current.available||0);
      const progress=total?Math.min(100,Math.round(processed/total*100)):0;
      if(current.running){
        heiwaStatus.textContent="Synchronisation en cours : "+processed+" / "+total+" lots ("+progress+" %) · "+checked.toLocaleString("fr-FR")+" identifiants vérifiés · "+available.toLocaleString("fr-FR")+" disponibles.";
        heiwaButton.disabled=true;heiwaButton.textContent="Synchronisation…";
        return true;
      }
      if(current.error){
        heiwaStatus.textContent="Erreur : "+current.error+" · Progression sauvegardée : "+processed+" / "+total+" lots. Tu peux réessayer.";
        heiwaButton.disabled=false;heiwaButton.textContent="Reprendre la synchronisation";
        return false;
      }
      if(current.done===true){
        heiwaStatus.textContent="Terminé : "+available.toLocaleString("fr-FR")+" fiches disponibles · "+Number(current.deleted||0).toLocaleString("fr-FR")+" fiches indisponibles retirées.";
        heiwaButton.disabled=false;heiwaButton.textContent="Actualiser les disponibilités";
        return false;
      }
      heiwaStatus.textContent="Aucune synchronisation active. Clique pour démarrer.";
      heiwaButton.disabled=false;heiwaButton.textContent="Lancer la synchronisation";
      return false;
    };
    const pollHeiwaStatus=async()=>{
      try{
        const current=await api("/api/admin/heiwa-sync");
        if(showHeiwaProgress(current))setTimeout(pollHeiwaStatus,5000);
      }catch(e){heiwaStatus.textContent="Impossible de lire la progression : "+e.message;}
    };
    if(heiwaButton){
      heiwaButton.onclick=async()=>{
        heiwaButton.disabled=true;heiwaButton.textContent="Démarrage…";
        try{
          await api("/api/admin/heiwa-sync",{method:"POST"});
          heiwaStatus.textContent="Démarrage de la synchronisation…";
          setTimeout(pollHeiwaStatus,1500);
        }catch(e){
          heiwaStatus.textContent=e.message;
          heiwaButton.disabled=false;heiwaButton.textContent="Reprendre la synchronisation";
          if(e.message.includes("déjà en cours"))setTimeout(pollHeiwaStatus,1000);
          toast(e.message);
        }
      };
      pollHeiwaStatus();
    }

    const heiwaImportButton=$("#adminHeiwaImportButton");
    const heiwaImportStatus=$("#adminHeiwaImportStatus");
    const showHeiwaImportProgress=current=>{
      const processed=Number(current.processed||0),inserted=Number(current.inserted||0),skipped=Number(current.skipped||0);
      if(current.running){
        heiwaImportStatus.textContent="Import Heiwa → TMDB en cours · "+processed.toLocaleString("fr-FR")+" / "+Number(current.total||0).toLocaleString("fr-FR")+" contenus parcourus · "+inserted.toLocaleString("fr-FR")+" nouvelles fiches ajoutées · "+skipped.toLocaleString("fr-FR")+" déjà présentes.";
        heiwaImportButton.disabled=true;heiwaImportButton.textContent="Import en cours…";return true;
      }
      if(current.error){
        heiwaImportStatus.textContent="Erreur : "+current.error+" Progression sauvegardée : "+processed.toLocaleString("fr-FR")+" parcourus, "+inserted.toLocaleString("fr-FR")+" ajoutés. Tu peux reprendre.";
        heiwaImportButton.disabled=false;heiwaImportButton.textContent="Reprendre l’import";return false;
      }
      if(current.done){
        heiwaImportStatus.textContent="Import terminé : "+inserted.toLocaleString("fr-FR")+" nouvelles fiches ajoutées · "+skipped.toLocaleString("fr-FR")+" déjà présentes.";
        heiwaImportButton.disabled=false;heiwaImportButton.textContent="Relancer l’import";return false;
      }
      heiwaImportStatus.textContent="Prêt à importer le catalogue complet.";heiwaImportButton.disabled=false;heiwaImportButton.textContent="Importer les contenus manquants";return false;
    };
    const pollHeiwaImport=async()=>{
      try{const current=await api("/api/admin/heiwa-import");if(showHeiwaImportProgress(current))setTimeout(pollHeiwaImport,5000);}
      catch(e){heiwaImportStatus.textContent="Impossible de lire la progression : "+e.message;}
    };
    if(heiwaImportButton){
      heiwaImportButton.onclick=async()=>{
        heiwaImportButton.disabled=true;heiwaImportButton.textContent="Démarrage…";
        try{await api("/api/admin/heiwa-import",{method:"POST"});heiwaImportStatus.textContent="Démarrage de l’import complet…";setTimeout(pollHeiwaImport,1500);}
        catch(e){heiwaImportStatus.textContent=e.message;heiwaImportButton.disabled=false;heiwaImportButton.textContent="Reprendre l’import";if(e.message.includes("déjà en cours"))setTimeout(pollHeiwaImport,1000);toast(e.message);}
      };
      pollHeiwaImport();
    }
    const heiwaEpisodesButton=$("#adminHeiwaEpisodesButton"),heiwaEpisodesStatus=$("#adminHeiwaEpisodesStatus");
    const showHeiwaEpisodesProgress=current=>{
      const processed=Number(current.processed||0),total=Number(current.total||0),episodes=Number(current.episodes||0),failed=Number(current.failed||0);
      if(current.running){
        heiwaEpisodesStatus.textContent="Import des épisodes Heiwa · "+processed.toLocaleString("fr-FR")+" / "+total.toLocaleString("fr-FR")+" séries · "+episodes.toLocaleString("fr-FR")+" épisodes renseignés · "+failed+" erreurs.";
        heiwaEpisodesButton.disabled=true;heiwaEpisodesButton.textContent="Synchronisation…";return true;
      }
      if(current.error){
        heiwaEpisodesStatus.textContent="Terminé avec erreurs : "+processed.toLocaleString("fr-FR")+" séries · "+episodes.toLocaleString("fr-FR")+" épisodes · "+failed+" erreurs. Dernière erreur : "+current.error;
      }else if(current.done){
        heiwaEpisodesStatus.textContent="Terminé : "+processed.toLocaleString("fr-FR")+" séries vérifiées · "+episodes.toLocaleString("fr-FR")+" épisodes/langues synchronisés · "+failed+" erreurs.";
      }else heiwaEpisodesStatus.textContent="Prêt à synchroniser les épisodes des séries et animés.";
      heiwaEpisodesButton.disabled=false;heiwaEpisodesButton.textContent=current.done?"Relancer la synchronisation":"Synchroniser les saisons et épisodes";return false;
    };
    const pollHeiwaEpisodes=async()=>{
      try{const current=await api("/api/admin/heiwa-episodes");if(showHeiwaEpisodesProgress(current))setTimeout(pollHeiwaEpisodes,5000);}
      catch(e){heiwaEpisodesStatus.textContent="Impossible de lire la progression : "+e.message;}
    };
    if(heiwaEpisodesButton){
      heiwaEpisodesButton.onclick=async()=>{
        heiwaEpisodesButton.disabled=true;heiwaEpisodesButton.textContent="Démarrage…";
        try{await api("/api/admin/heiwa-episodes",{method:"POST"});heiwaEpisodesStatus.textContent="Téléchargement de l’export complet Heiwa…";setTimeout(pollHeiwaEpisodes,1500);}
        catch(e){heiwaEpisodesStatus.textContent=e.message;heiwaEpisodesButton.disabled=false;heiwaEpisodesButton.textContent="Reprendre la synchronisation";if(e.message.includes("déjà en cours"))setTimeout(pollHeiwaEpisodes,1000);toast(e.message);}
      };
      pollHeiwaEpisodes();
    }
    $("#adminRefreshStats").onclick=openAdminTools;
  }catch(e){
    adminShell("tools",'Outils du <span>catalogue</span>',"Impossible de charger les outils.",'<p class="form-error">'+escapeHtml(e.message)+'</p><button class="button button-primary form-submit" id="adminToolsRetry">Réessayer</button>');
    $("#adminToolsRetry").onclick=openAdminTools;
  }
}

async function openAdminEpisodes(titleId, titleName) {
  try {
    const data = await api("/api/titles/" + encodeURIComponent(titleId) + "/episodes");
    const episodes = Array.isArray(data.episodes) ? data.episodes : [];
    adminShell("contents",'Gestion des <span>épisodes</span>',"Ajoute les épisodes de " + escapeHtml(titleName) + " saison par saison.",
      '<div class="admin-content-toolbar"><button class="button button-glass" id="adminEpisodesBack">← Retour au catalogue</button><button class="button button-primary" id="adminEpisodesFromTmdb">Remplacer les épisodes par TMDB</button></div>' +
      '<form id="adminEpisodeForm" class="admin-episode-form">' +
      '<label class="form-field"><span>Saison</span><input name="seasonNumber" type="number" min="1" max="100" value="1" required></label>' +
      '<label class="form-field"><span>Numéro d’épisode</span><input name="episodeNumber" type="number" min="1" max="1000" value="' + (episodes.length ? Math.max(...episodes.map(e=>Number(e.episodeNumber)||0))+1 : 1) + '" required></label>' +
      '<label class="form-field"><span>Titre de l’épisode</span><input name="name" maxlength="180" required placeholder="Ex. La maison hantée"></label>' +
      '<label class="form-field"><span>Miniature de l’épisode (URL HTTPS)</span><input name="thumbnailUrl" type="url" placeholder="https://..."></label>' +
      '<label class="form-field"><span>Résumé de l’épisode (facultatif)</span><textarea name="description" maxlength="1500" rows="3" placeholder="Résumé sans révéler les moments importants…"></textarea></label>' +
      '<label class="form-field"><span>Lien vidéo HTTPS</span><input name="videoUrl" type="url" required placeholder="https://..."></label>' +
      '<label class="form-field"><span>Lien de téléchargement (facultatif)</span><input name="downloadUrl" type="url" placeholder="https://..."></label>' +
      '<p class="form-error" id="adminEpisodeError"></p><button class="button button-primary form-submit" id="adminEpisodeSave">＋ Ajouter l’épisode</button></form>' +
      '<div class="admin-episode-list" id="adminEpisodeList">' +
      (episodes.length ? episodes.map(e=>'<div class="admin-title-row"><div class="admin-title-meta"><strong>Saison '+e.seasonNumber+' · Épisode '+e.episodeNumber+'</strong><small>'+escapeHtml(e.name)+'</small></div><button class="button button-glass admin-delete" data-delete-episode="'+e.id+'" type="button">×</button></div>').join("") : '<p class="empty-state">Aucun épisode ajouté pour le moment.</p>') +
      '</div>');
    $("#adminEpisodesBack").onclick = openAdminContents;
    $("#adminEpisodesFromTmdb").onclick = async () => {
      if (!confirm("Remplacer tous les épisodes actuellement enregistrés pour " + titleName + " par ceux de TMDB ? Les anciennes sources vidéo et modifications manuelles de ces épisodes seront supprimées.")) return;
      const button = $("#adminEpisodesFromTmdb");
      button.disabled = true;
      button.textContent = "Récupération TMDB…";
      try {
        const result = await api("/api/admin/titles/" + encodeURIComponent(titleId) + "/sync-episodes", {method:"POST",body:JSON.stringify({replace:true})});
        toast(Number(result.count || 0) + " épisodes importés depuis TMDB.");
        openAdminEpisodes(titleId,titleName);
      } catch (e) {
        toast(e.message);
        button.disabled = false;
        button.textContent = "Remplacer les épisodes par TMDB";
      }
    };
    const seasonInput = $("#adminEpisodeForm").elements.seasonNumber;
    const episodeInput = $("#adminEpisodeForm").elements.episodeNumber;
    seasonInput.addEventListener("change", () => {
      const next = episodes.filter(item => Number(item.seasonNumber) === Number(seasonInput.value)).reduce((max,item) => Math.max(max,Number(item.episodeNumber)||0),0) + 1;
      episodeInput.value = String(next);
    });
    $("#adminEpisodeForm").onsubmit = async event => {
      event.preventDefault();
      const form=event.currentTarget, payload=Object.fromEntries(new FormData(form).entries());
      const button=$("#adminEpisodeSave"), error=$("#adminEpisodeError");
      button.disabled=true;
      try {
        await api("/api/admin/titles/"+encodeURIComponent(titleId)+"/episodes",{method:"POST",body:JSON.stringify(payload)});
        openAdminEpisodes(titleId,titleName);
      } catch(e) { error.textContent=e.message; button.disabled=false; }
    };
    modalContent.querySelectorAll("[data-delete-episode]").forEach(button=>button.onclick=async()=>{
      if(!confirm("Supprimer cet épisode ?"))return;
      button.disabled=true;
      try { await api("/api/admin/titles/"+encodeURIComponent(titleId)+"/episodes/"+encodeURIComponent(button.dataset.deleteEpisode),{method:"DELETE"}); openAdminEpisodes(titleId,titleName); }
      catch(e){button.disabled=false;toast(e.message);}
    });
  } catch(e) { toast(e.message); openAdminContents(); }
}

async function openAdminEditor(title) {
  if (state.user?.role !== "admin") return toast("Accès réservé au créateur PopCiné.");
  const editing = Boolean(title?.id);
  const episodicTypes = ["serie","anime","dessin","jeunesse","kdrama"];
  let existingEpisodes = [];
  if (editing) {
    try {
      if (["serie","anime","dessin","jeunesse","kdrama"].includes(title?.type)) {
        await api("/api/admin/titles/" + encodeURIComponent(title.id) + "/sync-episodes", {method:"POST",body:"{}"});
      }
      const data = await api("/api/admin/titles/" + encodeURIComponent(title.id) + "/episodes");
      existingEpisodes = Array.isArray(data.episodes) ? data.episodes : [];
    } catch (e) { toast("Impossible de charger les épisodes : " + e.message); return; }
  }
  const isEpisodic = type => episodicTypes.includes(type);
  const grouped = new Map();
  existingEpisodes.forEach(ep => {
    const season = Number(ep.seasonNumber) || 1;
    if (!grouped.has(season)) grouped.set(season, []);
    grouped.get(season).push(ep);
  });
  if (!grouped.size && isEpisodic(title?.type || "serie")) grouped.set(1, title?.video_url ? [{seasonNumber:1,episodeNumber:1,name:"Épisode 1",videoUrl:title.video_url}] : []);
  const sourceRow = (season, ep = null, index = 1) =>
    '<div class="admin-inline-source" data-episode-row data-episode-id="' + (ep?.id || '') + '" data-season="' + season + '" data-episode-number="' + (ep?.episodeNumber || index) + '">' +
      '<div class="admin-inline-source-heading"><strong>Épisode ' + index + '</strong><button type="button" class="text-button admin-remove-source" data-remove-source>Retirer</button></div>' +
      '<label class="form-field"><span>Titre (facultatif)</span><input data-episode-name maxlength="180" value="' + escapeHtml(ep?.name || '') + '" placeholder="Épisode ' + index + '"></label>' +
      '<label class="form-field"><span>Source vidéo HTTPS (à renseigner)</span><input data-episode-url type="url" value="' + escapeHtml(ep?.videoUrl || '') + '" placeholder="https://..."></label>' +
    '</div>';
  const seasonBlock = (season, episodes = []) =>
    '<section class="admin-inline-season" data-season-block data-season="' + season + '">' +
      '<div class="admin-inline-season-heading"><h3>Saison ' + season + '</h3><div class="admin-inline-season-actions"><button type="button" class="text-button" data-remove-season>Retirer la saison</button><button type="button" class="button button-glass" data-add-source>＋ Ajouter un épisode</button></div></div>' +
      '<div class="admin-inline-sources">' + (episodes.length ? episodes.map((ep,i)=>sourceRow(season,ep,i+1)).join("") : sourceRow(season,null,1)) + '</div>' +
    '</section>';
  const seasonMarkup = [...grouped.entries()].sort((a,b)=>a[0]-b[0]).map(([season,eps])=>seasonBlock(season,eps)).join("");
  showModal(
    '<div class="profile-screen admin-screen"><p class="section-overline">' + (editing ? 'MODIFICATION DU CATALOGUE' : 'NOUVEAU CONTENU') + '</p>' +
    '<h2>' + (editing ? 'Modifier le <span>contenu</span>' : 'Ajouter un <span>contenu</span>') + '</h2>' +
    '<form id="adminTitleForm">' +
    '<label class="form-field"><span>Titre</span><input name="name" maxlength="180" required value="' + escapeHtml(title?.name || '') + '" placeholder="Ex. Lupin"></label>' +
    '<label class="form-field"><span>Catégorie</span><select name="type"><option value="film" ' + (title?.type === 'film' ? 'selected' : '') + '>Film</option><option value="serie" ' + (title?.type === 'serie' ? 'selected' : '') + '>Série</option><option value="anime" ' + (title?.type === 'anime' ? 'selected' : '') + '>Anime</option><option value="dessin" ' + (title?.type === 'dessin' ? 'selected' : '') + '>Dessin animé</option><option value="jeunesse" ' + (title?.type === 'jeunesse' ? 'selected' : '') + '>Jeunesse</option><option value="kdrama" ' + (title?.type === 'kdrama' ? 'selected' : '') + '>K-Drama</option><option value="documentaire" ' + (title?.type === 'documentaire' ? 'selected' : '') + '>Documentaires</option><option value="reality" ' + (title?.type === 'reality' ? 'selected' : '') + '>Télé-réalité</option><option value="talkshow" ' + (title?.type === 'talkshow' ? 'selected' : '') + '>Talk-shows</option></select></label>' +
    '<label class="form-field"><span>Année</span><input name="year" type="number" min="1888" max="2100" value="' + escapeHtml(title?.year || '') + '" placeholder="2026"></label>' +
    '<label class="form-field"><span>Note (facultatif)</span><input name="rating" maxlength="12" value="' + escapeHtml(title?.rating || '') + '" placeholder="8.5/10"></label>' +
    '<label class="form-field"><span>Genre</span><input name="genre" maxlength="100" value="' + escapeHtml(title?.genre || '') + '" placeholder="Action, Policier..."></label>' +
    '<label class="form-field"><span>Description</span><textarea name="description" maxlength="3000" rows="4" placeholder="Résumé du contenu...">' + escapeHtml(title?.description || '') + '</textarea></label>' +
    '<label class="form-field"><span>URL de l’affiche (https://)</span><input name="poster" type="url" value="' + escapeHtml(title?.poster || '') + '" placeholder="https://..."></label>' +
    '<label class="form-field"><span>URL de l’image de fond (https://)</span><input name="backdrop" type="url" value="' + escapeHtml(title?.backdrop || '') + '" placeholder="https://..."></label>' +
    '<label class="form-field" id="adminSingleVideoField"><span>URL vidéo autorisée (https://)</span><input name="video_url" type="url" value="' + escapeHtml(title?.video_url || '') + '" placeholder="https://..."></label>' +
    '<div id="adminSeasonEditor" class="admin-season-editor" ' + (isEpisodic(title?.type || "film") ? '' : 'hidden') + '><div class="admin-season-editor-intro"><strong>Sources vidéo et saisons</strong><p>Ajoute chaque épisode avec son lien. Le titre est facultatif : il sera numéroté automatiquement.</p></div>' + seasonMarkup + '<button type="button" class="button button-glass admin-new-season" id="adminAddSeason">＋ Nouvelle saison</button></div>' +
    '<label class="admin-featured-check"><input name="featured" type="checkbox" ' + (title?.featured ? 'checked' : '') + '> Mettre ce contenu en avant</label>' +
    '<p class="form-error" id="adminTitleError"></p><button class="button button-primary form-submit" id="adminSaveTitle">' + (editing ? 'Enregistrer les changements' : 'Ajouter au catalogue') + '</button></form>' +
    '<button class="text-button profile-cancel" id="adminEditorBack">Annuler</button></div>'
  );
  const form = $("#adminTitleForm");
  const seasonEditor = $("#adminSeasonEditor");
  const singleVideoField = $("#adminSingleVideoField");
  const renumberSeason = block => {
    block.querySelectorAll("[data-episode-row]").forEach((row,index) => {
      const number = index + 1;
      row.dataset.episodeNumber = String(number);
      row.querySelector(".admin-inline-source-heading strong").textContent = "Épisode " + number;
      row.querySelector("[data-episode-name]").placeholder = "Épisode " + number;
    });
  };
  const updateTypeFields = () => {
    const episodic = isEpisodic(form.elements.type.value);
    seasonEditor.hidden = !episodic;
    singleVideoField.hidden = episodic;
    form.elements.video_url.required = !episodic;
    if (episodic && !seasonEditor.querySelector("[data-season-block]")) seasonEditor.insertAdjacentHTML("afterbegin", seasonBlock(1,[]));
  };
  form.elements.type.addEventListener("change", updateTypeFields);
  seasonEditor.addEventListener("click", event => {
    const removeSeason = event.target.closest("[data-remove-season]");
    if (removeSeason) {
      const block = removeSeason.closest("[data-season-block]");
      if (block) block.remove();
      return;
    }
    const addSource = event.target.closest("[data-add-source]");
    if (addSource) {
      const block = addSource.closest("[data-season-block]");
      const rows = block.querySelectorAll("[data-episode-row]");
      block.querySelector(".admin-inline-sources").insertAdjacentHTML("beforeend", sourceRow(Number(block.dataset.season),null,rows.length+1));
      return;
    }
    const remove = event.target.closest("[data-remove-source]");
    if (remove) {
      const block = remove.closest("[data-season-block]");
      remove.closest("[data-episode-row]").remove();
      renumberSeason(block);
    }
  });
  $("#adminAddSeason").onclick = () => {
    const seasons = [...seasonEditor.querySelectorAll("[data-season-block]")].map(b=>Number(b.dataset.season)||0);
    const next = Math.max(0,...seasons)+1;
    $("#adminAddSeason").insertAdjacentHTML("beforebegin",seasonBlock(next,[]));
  };
  $("#adminEditorBack").onclick = openAdminContents;
  form.onsubmit = async event => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(form).entries());
    payload.featured = form.elements.featured.checked;
    if (isEpisodic(payload.type)) payload.video_url = "";
    const error = $("#adminTitleError"), submit = $("#adminSaveTitle");
    submit.disabled = true;
    try {
      const saved = await api(editing ? "/api/admin/titles/" + encodeURIComponent(title.id) : "/api/admin/titles", {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify(payload)
      });
      const titleId = saved.title.id;
      if (isEpisodic(payload.type)) {
        const seasonBlocks = [...seasonEditor.querySelectorAll("[data-season-block]")];
        const pending = [];
        for (const block of seasonBlocks) {
          const seasonNumber = Number(block.dataset.season);
          const rows = [...block.querySelectorAll("[data-episode-row]")];
          let episodeNumber = 0;
          for (const row of rows) {
            const videoUrl = row.querySelector("[data-episode-url]").value.trim();
            const enteredName = row.querySelector("[data-episode-name]").value.trim();
            // Une ligne entièrement vide est ignorée : elle sert uniquement de brouillon.
            if (!videoUrl && !enteredName && !row.dataset.episodeId) continue;
            episodeNumber = Number(row.dataset.episodeNumber) || (episodeNumber + 1);
            pending.push({
              id: row.dataset.episodeId || "",
              payload: {
                seasonNumber,
                episodeNumber,
                name: enteredName || "Épisode " + episodeNumber,
                videoUrl
              }
            });
          }
        }
        const currentIds = new Set(pending.map(item=>item.id).filter(Boolean));
        // Supprime les épisodes enregistrés dont la ligne a été retirée.
        for (const old of existingEpisodes) {
          if (!currentIds.has(String(old.id))) {
            await api("/api/admin/titles/" + encodeURIComponent(titleId) + "/episodes/" + encodeURIComponent(old.id), {method:"DELETE"});
          }
        }
        // Enregistre ensuite les épisodes conservés et les nouvelles sources.
        for (const item of pending) {
          if (item.id) {
            await api("/api/admin/titles/" + encodeURIComponent(titleId) + "/episodes/" + encodeURIComponent(item.id), {method:"PUT",body:JSON.stringify(item.payload)});
          } else {
            await api("/api/admin/titles/" + encodeURIComponent(titleId) + "/episodes", {method:"POST",body:JSON.stringify(item.payload)});
          }
        }
      }
      await loadTitles();
      toast(editing ? "Contenu mis à jour." : "Contenu ajouté au catalogue.");
      openAdminContents();
    } catch (e) { error.textContent = e.message; submit.disabled = false; }
  };
}
function openMySpace(updateUrl = true) {
  if (updateUrl) setRoute(ROUTES.space);
  if (!state.user) return openAuth("login");
  const p = state.activeProfile || {};
  showModal(
    '<div class="profile-screen space-screen">' +
      '<p class="section-overline">VOTRE UNIVERS POPCINÉ</p><h2>Mon <span>espace</span></h2>' +
      '<p class="modal-lead">Ton profil, tes favoris et les réglages de ton compte.</p>' +
      '<div class="space-account"><span class="space-account-avatar" id="spaceAvatar"></span><div><strong>' + escapeHtml(p.name || state.user.name || "Mon compte") + '</strong><small>' + escapeHtml(state.user.email || "") + '</small></div></div>' +
      '<div class="space-actions">' +
      '<button class="space-action" id="spaceProfiles"><span class="space-action-icon">♙</span><span><strong>Gérer mes profils</strong><small>Ajouter, modifier ou changer de profil</small></span><b>›</b></button>' +
      '<button class="space-action" id="spaceSettings"><span class="space-action-icon">⚙</span><span><strong>Paramètres</strong><small>Mot de passe et gestion du compte</small></span><b>›</b></button>' +
      (state.user.role === "admin" ? '<button class="space-action admin-entry" id="spaceAdmin"><span class="space-action-icon">✦</span><span><strong>Administration</strong><small>Gérer le catalogue PopCiné</small></span><b>›</b></button>' : '') + '</div>' +
      '<button class="text-button profile-logout" id="logoutButton">Se déconnecter</button><button class="text-button profile-cancel" id="spaceClose">Retour à PopCiné</button></div>'
  );
  const avatar = $("#spaceAvatar");
  avatar.textContent = p.avatar || (p.name || state.user.name || "S").trim().charAt(0).toUpperCase();
  if (p.photoUrl) {
    const photo = document.createElement("img");
    photo.src = p.photoUrl;
    photo.alt = "";
    photo.onerror = () => photo.remove();
    avatar.appendChild(photo);
  }
  $("#spaceProfiles").onclick = openProfiles;
  $("#spaceSettings").onclick = openAccountSettings;
  if ($("#spaceAdmin")) $("#spaceAdmin").onclick = openAdminPanel;
  $("#spaceClose").onclick = closeModal;
}

let PROFILE_CHARACTER_OPTIONS = [
  { name: "Luffy", image: "https://encrypted-tbn3.gstatic.com/images?q=tbn:ANd9GcR7ZIjZH4wMufXV4UaTPWeRkiZMADW1ojd61PcjJw93THabWebA" },
  { name: "Spider-Man", image: "https://wallpapers.com/images/hd/spiderman-pfp-gazing-up-v5emtndp0vxgvpv5.jpg" },
  { name: "Lupin", image: "https://www.programme-tv.net/imgre/fit/~1~tel~2026~11~02~d90a0893-420a-4326-bcbb-038ad6ed6332.jpg/600x600/crop-from/top/quality/80/focus-point/575,202/lupin-la-version-de-la-serie-netflix-a-laquelle-vous-avez-echappe.jpg" },
  { name: "Nami", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcR6_8dOVrk-ydQNpmHUf_zuyYgP7wDbC9qrMw&s" },
  { name: "Homer Simpson", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT75cfkDbWT7cplH3Wph5yyFKuOnYph3p_27-HfUdyPag&s=10" },
  { name: "Eren Jäger", image: "https://i.pinimg.com/736x/a3/79/88/a379880ce79bc1f4299a818d89555607.jpg" },
  { name: "Son Goku", image: "https://cbub.comicbookuniversebattles.com/static/images/cbub/cbub_contender_image/2/222/20818.jpg" },
  { name: "Sakura", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcREP7-5U4idBGSgwhoNkS3g1UYvDDKIW46w59ZTxTb8_g&s=10" },
];
let PROFILE_LIBRARY_OPTIONS = [
  ...PROFILE_CHARACTER_OPTIONS,
  { name: "Winnie l’Ourson", image: "https://www.animaker.fr/blog/wp-content/uploads/2023/08/Profile_-_Winnie_the_Pooh-768x768-1-300x300.webp" },
  { name: "Vice-Versa", image: "https://www.funny-learning.com/web/vert_funny_learning.jpg" },
  { name: "Oggy", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQTaWrziaTfbw4a00wUSPWMY6aTSRmBsJTr5Sc0C0eU-g&s=10" },
  { name: "Batman", image: "https://media.vogue.fr/photos/621f567e42cb113ca47921d9/1:1/w_1999,h_1999,c_limit/MCDBATM_WB060.jpg" },
  { name: "Shaun le mouton", image: "https://www.1jour1actu.com/wp-content/uploads/2015/03/shaun-portrait.jpg" },
  { name: "Squid Game", image: "https://occ-0-3005-55.1.nflxso.net/dnm/api/v6/SO2HoVCx33X8phZh2pZZmQ4QgNY/AAAABUE2vKE6efGl4Bc1Bk-Agp8x6a8jULgM7AI5jr7CC_NOQKl2DRANL9Sa5HDcidrwkmjMCLyGBdeYbrmYJqc6Z6coragUofqw1w.png?r=d38" },
  { name: "Mercredi", image: "https://occ-0-3005-55.1.nflxso.net/dnm/api/v6/SO2HoVCx33X8phZh2pZZmQ4QgNY/AAAABZ_TMx6olREWzBReMlyBEoDEpama5KX1BwjbwHh0H2Sa2sSgyfMASn6zHE4GjD1tmbdiPkPfTPYADwNwWgxttowcJFqgWDQELA.png?r=4a6" },
  { name: "Harry Potter", image: "https://i.pinimg.com/736x/4a/2d/3d/4a2d3da0273730b9e8d93ca20745708a.jpg" },
  { name: "Beerus", image: "https://i.pinimg.com/736x/a0/4d/fd/a04dfd7bde13fcab98ed071e444d83bb.jpg" },
  { name: "Mikasa Ackerman", image: "https://encrypted-tbn1.gstatic.com/images?q=tbn:ANd9GcS2DWvALFOyuQ81zLvETsSJC3AGmHr8s_PJj36jXL0d29h1pmb3" },
  { name: "Tony Montana", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcSFZk9Zudx_-61P4OScfNNrDyjVADoMQohRfsg7fz8uyQ&s=10" },
  { name: "Maurice (Les As de la jungle)", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcT_J3wW3QluvFSCCfBhMlT1sgjvfRx2U_X5hYLlNZs0NA&s=10" },
  { name: "Chat Noir (Miraculous)", image: "https://i.pinimg.com/736x/53/0c/d3/530cd362858197da778c8ed47e5c601b.jpg" },
  { name: "Ladybug (Miraculous)", image: "https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcS0TR_Pv9NiMLZN4wwjBBQLKit0jKWYRjkrlesbAfyDaa1wQXNZvzud9moJ&s=10" },
  { name: "Deadpool", image: "https://i.pinimg.com/736x/5d/77/b2/5d77b29725434aa3a978387e132970e6.jpg" },
  { name: "Minion", image: "https://i.pinimg.com/736x/37/1e/48/371e48f3ea1aee79614f0faaebed8cbf.jpg" },
];
function avatarPickerMarkup(id, selectedPhoto = "") {
  return '<div class="avatar-picker-shell" id="' + id + '">' +
    '<div class="profile-avatar-heading"><span class="profile-avatar-label">Choisis ton personnage</span><button type="button" class="avatar-picker-more" data-avatar-library-open>＋ Plus</button></div>' +
    '<div class="avatar-picker-inline">' + PROFILE_CHARACTER_OPTIONS.map(ch=>'<button type="button" class="avatar-picker-inline-item ' + (selectedPhoto===ch.image?'selected':'') + '" data-avatar-inline-pick="' + ch.image + '" title="' + ch.name + '" aria-label="' + ch.name + '"><img src="' + ch.image + '" alt="' + ch.name + '" loading="lazy"></button>').join("") + '</div>' +
    '<div class="avatar-library-overlay" data-avatar-library hidden><section class="avatar-library-dialog" role="dialog" aria-modal="true" aria-label="Bibliothèque d’avatars">' +
    '<header class="avatar-library-head"><div class="avatar-library-title-row"><h2>Choisis ton <span>personnage</span></h2><p class="avatar-library-count">Personnages fictifs</p></div><button type="button" class="avatar-library-close" data-avatar-library-close aria-label="Fermer">×</button></header>' +
    '<div class="avatar-library-tools"><label class="avatar-library-search"><span>⌕</span><input type="search" data-avatar-search placeholder="Rechercher un personnage…"></label><button type="button" class="avatar-library-random" data-avatar-random title="Choisir au hasard">⤨</button></div>' +
    '<div class="avatar-library-results" data-avatar-results><div class="avatar-library-section-title"><strong>Avatars disponibles</strong><span>' + PROFILE_LIBRARY_OPTIONS.length + '</span></div><div class="avatar-library-grid">' +
    PROFILE_LIBRARY_OPTIONS.map(ch=>'<button type="button" class="avatar-library-tile" data-avatar-pick="' + ch.image + '" data-avatar-name="' + ch.name + '"><img src="' + ch.image + '" alt="' + ch.name + '" loading="lazy"><span>' + ch.name + '</span></button>').join("") +
    '</div></div>' +
    '<footer class="avatar-library-footer"><button type="button" class="button button-glass" data-avatar-library-close>Annuler</button><button type="button" class="button button-primary" data-avatar-library-confirm disabled>✓ Valider</button></footer>' +
    '</section></div></div>';
}
function initAvatarPicker(id, initialPhoto, onSelect) {
  const root = modalContent.querySelector("#" + id);
  if (!root) return;
  const overlay = root.querySelector("[data-avatar-library]");
  const results = root.querySelector("[data-avatar-results]");
  const search = root.querySelector("[data-avatar-search]");
  const confirm = root.querySelector("[data-avatar-library-confirm]");
  let pending = null, activeItems = PROFILE_LIBRARY_OPTIONS.slice(), requestId = 0;
  const close = () => { overlay.hidden = true; document.body.style.overflow = ""; };
  const choose = (image, name) => {
    pending = {image, name};
    results.querySelectorAll("[data-avatar-pick]").forEach(tile => tile.classList.toggle("selected", tile.dataset.avatarPick === image));
    confirm.disabled = false;
  };
  const render = (items, title) => {
    activeItems = items;
    results.innerHTML = '<div class="avatar-library-section-title"><strong>' + escapeHtml(title) + '</strong><span>' + items.length + '</span></div>' +
      (items.length ? '<div class="avatar-library-grid">' + items.map(ch=>'<button type="button" class="avatar-library-tile ' + (pending?.image===ch.image?'selected':'') + '" data-avatar-pick="' + escapeHtml(ch.image) + '" data-avatar-name="' + escapeHtml(ch.name) + '"><img src="' + escapeHtml(ch.image) + '" alt="' + escapeHtml(ch.name) + '" loading="lazy"><span>' + escapeHtml(ch.name) + '</span></button>').join("") + '</div>' : '<p class="avatar-library-empty">Aucun personnage trouvé. Essaie un autre nom.</p>');
  };
  root.querySelectorAll("[data-avatar-inline-pick]").forEach(tile=>{
    tile.addEventListener("click",()=>{
      const image=tile.dataset.avatarInlinePick;
      onSelect(image);
      root.querySelectorAll("[data-avatar-inline-pick]").forEach(item=>item.classList.toggle("selected",item===tile));
    });
  });
  root.querySelector("[data-avatar-library-open]").onclick = async () => {
    await loadAvatarOrders();
    overlay.hidden = false; document.body.style.overflow = "hidden";
    pending = null; confirm.disabled = true; search.value = "";
    requestId++; render(PROFILE_LIBRARY_OPTIONS, "Tous les avatars ajoutés");
  };
  root.querySelectorAll("[data-avatar-library-close]").forEach(b=>b.onclick=close);
  overlay.addEventListener("click",e=>{if(e.target===overlay)close();});
  let searchTimer;
  search.addEventListener("input",()=>{
    clearTimeout(searchTimer);
    const q=search.value.trim();
    if(q.length<2){requestId++;render(PROFILE_LIBRARY_OPTIONS,"Avatars disponibles");return;}
    searchTimer=setTimeout(async()=>{
      const current=++requestId;
      results.innerHTML='<p class="avatar-library-loading">Recherche…</p>';
      try{
        const response=await fetch('/api/avatar-characters?q='+encodeURIComponent(q),{cache:"no-store"});
        if(!response.ok)throw new Error("Recherche indisponible");
        const data=await response.json();
        if(current!==requestId)return;
        const local=PROFILE_LIBRARY_OPTIONS.filter(ch=>ch.name.toLocaleLowerCase("fr").includes(q.toLocaleLowerCase("fr")));
        const remote=(data.characters||[]).map(ch=>({name:ch.name,image:ch.image})).filter(x=>x.image);
        const seen=new Set();
        const items=[...local,...remote].filter(ch=>{const key=ch.image;if(seen.has(key))return false;seen.add(key);return true;});
        render(items,"Résultats");
      }catch(error){if(current===requestId)results.innerHTML='<p class="avatar-library-empty">Recherche indisponible. Réessaie.</p>';}
    },450);
  });
  results.addEventListener("click",e=>{
    const tile=e.target.closest("[data-avatar-pick]");
    if(tile)choose(tile.dataset.avatarPick,tile.dataset.avatarName);
  });
  root.querySelector("[data-avatar-random]").onclick=()=>{
    if(!activeItems.length)return;
    const item=activeItems[Math.floor(Math.random()*activeItems.length)];
    choose(item.image,item.name);
  };
  confirm.onclick=()=>{
    if(!pending)return;
    onSelect(pending.image);
    const opener=root.querySelector("[data-avatar-library-open]");
    opener.classList.add("has-selection");
    close();
    toast("Avatar sélectionné. Pense à enregistrer ton profil.");
  };
}

function openProfilePersonalization() {
  const p = state.activeProfile;
  if (!p) return showProfileChooser();
  showModal(
    '<div class="profile-screen profile-edit-screen"><p class="section-overline">PERSONNALISATION</p><h2>Mon <span>profil</span></h2>' +
    '<div class="profile-banner-preview" id="profileBannerPreview" role="button" tabindex="0" aria-label="Changer la bannière"><span class="profile-photo-preview" id="profilePhotoPreview" role="button" tabindex="0" aria-label="Changer la photo de profil"><span class="profile-photo-initial"></span><span class="profile-photo-edit-hint">✎</span></span></div><button class="profile-reset-text" id="resetProfileImages" type="button">Réinitialiser le profil</button><input id="profilePhotoFile" class="profile-file-hidden" type="file" accept="image/png,image/jpeg,image/webp"><input id="profileBannerFile" class="profile-file-hidden" type="file" accept="image/png,image/jpeg,image/webp">' +
    '<label class="form-field"><span>Nom affiché</span><input id="personalName" maxlength="24" value="' + escapeHtml(p.name || "") + '" required></label>' +
    avatarPickerMarkup("personalAvatarPicker", p.photoUrl || "") +
    '<label class="form-field"><span>Petite description</span><textarea id="personalBio" maxlength="160" rows="3" placeholder="Quelques mots pour te définir…">' + escapeHtml(p.bio || "") + '</textarea></label>' +
    '<p class="form-error" id="personalProfileError"></p><button class="button button-primary form-submit" id="savePersonalProfile">Enregistrer les changements</button>' +
    (state.user?.role === "admin" ? '<button class="space-action admin-entry" id="personalAdmin"><span class="space-action-icon">✦</span><span><strong>Administration</strong><small>Gérer le catalogue PopCiné</small></span><b>›</b></button>' : '') +
    '<button class="text-button profile-cancel" id="personalProfileBack">Retour</button></div>'
  );
  let photoUrl = p.photoUrl || null, bannerUrl = p.bannerUrl || null, selectedAvatar = p.avatar || "S";
  const photoPreview = $("#profilePhotoPreview"), bannerPreview = $("#profileBannerPreview"), photoInitial = photoPreview.querySelector(".profile-photo-initial");
  const showPhotoInitial = () => { photoInitial.textContent = photoUrl ? "" : selectedAvatar; };
  initAvatarPicker("personalAvatarPicker", photoUrl, value => { photoUrl = value; photoPreview.style.backgroundImage = "url('" + value + "')"; showPhotoInitial(); });
  if (photoUrl) photoPreview.style.backgroundImage = "url('" + photoUrl + "')";
  else showPhotoInitial();
  if (bannerUrl) bannerPreview.style.backgroundImage = "url('" + bannerUrl + "')";
  const readImage = file => new Promise((resolve,reject) => {
    if (!file) return resolve(null);
    if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 5*1024*1024) return reject(new Error("Choisis une image JPG, PNG ou WebP de moins de 5 Mo."));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Impossible de lire cette image."));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1,1200/Math.max(img.width,img.height));
        const canvas = document.createElement("canvas"); canvas.width = Math.round(img.width*scale); canvas.height = Math.round(img.height*scale);
        canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL("image/jpeg",0.78));
      };
      img.onerror = () => reject(new Error("Fichier image invalide."));
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  const photoInput=$("#profilePhotoFile"), bannerInput=$("#profileBannerFile");
  const choosePhoto=()=>photoInput.click(), chooseBanner=()=>bannerInput.click();
  photoPreview.onclick=choosePhoto;
  photoPreview.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();choosePhoto();}};
  bannerPreview.onclick=e=>{if(photoPreview.contains(e.target))return;chooseBanner();};
  bannerPreview.onkeydown=e=>{if(e.target===bannerPreview&&(e.key==="Enter"||e.key===" ")){e.preventDefault();chooseBanner();}};
  $("#resetProfileImages").onclick=()=>{photoUrl=null;bannerUrl=null;photoPreview.style.backgroundImage="";bannerPreview.style.backgroundImage="";showPhotoInitial();};
  photoInput.onchange=async e=>{try{photoUrl=await readImage(e.target.files[0]);photoPreview.style.backgroundImage=photoUrl?"url('"+photoUrl+"')":"";showPhotoInitial();}catch(err){$("#personalProfileError").textContent=err.message;}e.target.value="";};
  bannerInput.onchange=async e=>{try{bannerUrl=await readImage(e.target.files[0]);bannerPreview.style.backgroundImage=bannerUrl?"url('"+bannerUrl+"')":"";}catch(err){$("#personalProfileError").textContent=err.message;}e.target.value="";};
  $("#personalProfileBack").onclick = closeModal;
  if ($("#personalAdmin")) $("#personalAdmin").onclick = openAdminPanel;
  if ($("#personalAdmin")) $("#personalAdmin").onclick = openAdminPanel;
  $("#savePersonalProfile").onclick = async () => {
    const btn=$("#savePersonalProfile"), error=$("#personalProfileError"); btn.disabled=true; error.textContent="";
    try {
      const name=$("#personalName").value.trim();
      const data=await api("/api/profiles/" + p.id,{method:"PATCH",body:JSON.stringify({name,avatar:selectedAvatar,bio:$("#personalBio").value.trim(),photoUrl,bannerUrl})});
      state.profiles=data.profiles; state.activeProfile=state.profiles.find(x=>String(x.id)===String(p.id))||null; updateAccount(); backdrop.classList.add("hidden"); document.body.style.overflow=""; toast("Profil mis à jour.");
    } catch(e) { error.textContent=e.message; btn.disabled=false; }
  };
}

function settingsHistoryKey(){return "popcine.settingsHistory."+(state.activeProfile?.id||"default");}
function readSettingsHistory(){try{const x=JSON.parse(localStorage.getItem(settingsHistoryKey())||"[]");return Array.isArray(x)?x:[];}catch{return [];}}
function recordSettingsPlay(title,episodeId=null){if(!state.user||!title)return;const h=readSettingsHistory();h.unshift({id:String(title.id),name:title.name||"Titre",type:episodeId?"episode":(title.type||"film"),episodeId:episodeId||null,poster:title.poster||"",at:Date.now()});try{localStorage.setItem(settingsHistoryKey(),JSON.stringify(h.slice(0,100)));}catch{}}
function settingsDate(t){return new Date(t).toLocaleDateString("fr-FR",{day:"numeric",month:"short",year:"numeric"})+" · "+new Date(t).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});}

function popcineIcon(name){
 const paths={
 account:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.7-3.2 3.2-5 7-5s6.3 1.8 7 5"/>',
 subscription:'<path d="M3 7l4 4 5-8 5 8 4-4-2 12H5L3 7Z"/>',
 notifications:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
 security:'<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/>',
 devices:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
 history:'<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5m4-1v5l3 2"/>',
 playback:'<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>',
 downloads:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
 dashboard:'<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>',
 contents:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m10 9 5 3-5 3z"/>',
 users:'<circle cx="9" cy="8" r="3"/><path d="M3 20c.5-3.2 2.5-5 6-5s5.5 1.8 6 5M16 5.5a3 3 0 0 1 0 5.8M17 15c2.4.4 3.7 2 4 5"/>',
 payments:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-13 5h4"/>',
 tools:'<path d="M14 6 18 2l4 4-4 4M3 21l10-10m-2-5 5 5-3 3-5-5z"/>',
 avatars:'<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/>'
 };
 return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+(paths[name]||paths.dashboard)+'</svg>';
}
function settingsLayout(active,content){const item=(id,label)=>'<button class="settings-side-link '+(active===id?'active':'')+'" data-settings-nav="'+id+'"><span class="settings-nav-icon">'+popcineIcon(id)+'</span><span>'+label+'</span></button>';return '<div class="settings-layout"><aside class="settings-sidebar"><div class="settings-sidebar-title">PARAMÈTRES</div>'+item("account","Compte")+item("subscription","Abonnement")+item("notifications","Notifications")+item("security","Sécurité")+item("devices","Appareils")+'<div class="settings-sidebar-group">CONTENU</div>'+item("history","Historique")+item("downloads","Téléchargements")+item("playback","Lecture")+'</aside><section class="settings-main">'+content+'</section></div>';}
function bindSettingsNav(){
  document.querySelectorAll("[data-settings-nav]").forEach(button=>{
    button.type="button";
    button.onclick=()=>{
      const routes={account:openAccountSettings,subscription:openSettingsSubscription,notifications:openSettingsNotifications,security:openSettingsSecurity,devices:openSettingsDevices,history:openSettingsHistory,downloads:openSettingsDownloads,playback:openSettingsPlayback};
      const action=routes[button.dataset.settingsNav];
      if(typeof action==="function") action();
    };
  });
  const sidebar=document.querySelector(".settings-sidebar");
  if(sidebar){
    if(window.matchMedia("(max-width:650px)").matches){
      const active=sidebar.querySelector(".settings-side-link.active");
      if(active){
        const sidebarRect=sidebar.getBoundingClientRect();
        const activeRect=active.getBoundingClientRect();
        const activeCenter=activeRect.left-sidebarRect.left+sidebar.scrollLeft+activeRect.width/2;
        const targetLeft=activeCenter-sidebar.clientWidth/2;
        sidebar.scrollTo({left:Math.max(0,Math.min(targetLeft,sidebar.scrollWidth-sidebar.clientWidth)),behavior:"smooth"});
      }
    }
    let startX=0,startY=0,dragged=false,suppressClick=false;
    sidebar.addEventListener("pointerdown",event=>{startX=event.clientX;startY=event.clientY;dragged=false;},{passive:true});
    sidebar.addEventListener("pointermove",event=>{
      if(Math.abs(event.clientX-startX)>8&&Math.abs(event.clientX-startX)>Math.abs(event.clientY-startY)) dragged=true;
    },{passive:true});
    sidebar.addEventListener("pointerup",()=>{if(dragged){suppressClick=true;setTimeout(()=>{suppressClick=false;},350);}}, {passive:true});
    sidebar.addEventListener("click",event=>{
      if(suppressClick&&event.target.closest("[data-settings-nav]")){
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        suppressClick=false;
      }
    },true);
  }
}
function openSettingsHistory(){const h=readSettingsHistory();const content='<p class="section-overline">TON ACTIVITÉ</p><h2>Historique de <span>lecture</span></h2><p class="modal-lead">Titres lancés depuis ce profil sur cet appareil.</p>'+(h.length?'<div class="settings-history-list">'+h.map(x=>'<div class="settings-history-row"><span class="settings-history-poster">'+(x.poster?'<img src="'+escapeHtml(x.poster)+'" alt="">':'▶')+'</span><span class="settings-history-info"><strong>'+escapeHtml(x.name)+(x.type==="episode"?" · Épisode":"")+'</strong><small>'+escapeHtml(settingsDate(x.at))+'</small></span></div>').join("")+'</div>':'<div class="settings-empty"><h3>Ton historique est vide</h3><p>Lance un film ou un épisode : il apparaîtra ici.</p></div>')+'<button class="text-button profile-cancel" id="settingsClearHistory" '+(!h.length?'disabled':'')+'>Effacer l’historique local</button>';showModal('<div class="profile-screen settings-screen">'+settingsLayout("history",content)+'</div>');bindSettingsNav();$("#settingsClearHistory").onclick=()=>{if(confirm("Effacer l’historique local de ce profil ?")){localStorage.removeItem(settingsHistoryKey());openSettingsHistory();}};}
function openSettingsDownloads(){
  const content='<p class="section-overline">TON CONTENU HORS LIGNE</p><h2>Téléchargements</h2><p class="modal-lead">Retrouve ici les films et épisodes enregistrés pour les regarder sans connexion.</p><div class="settings-download-quota"><div><strong>0 / 1</strong><span>téléchargements utilisés</span></div><span class="settings-download-status">Bientôt disponible</span></div><div class="settings-empty settings-download-empty"><span class="settings-download-icon">'+popcineIcon("downloads")+'</span><h3>Aucun téléchargement</h3><p>Depuis la fiche d’un film ou d’un épisode, appuie sur Télécharger pour le regarder sans connexion.</p><small>La fonctionnalité de téléchargement hors ligne n’est pas encore disponible.</small></div><p class="settings-download-expiry">Chaque téléchargement disparaîtra automatiquement au bout de 2 jours. Cette règle sera activée lorsque la fonctionnalité sera disponible.</p>';
  showModal('<div class="profile-screen settings-screen">'+settingsLayout("downloads",content)+'</div>');
  bindSettingsNav();
}
function openSettingsPlayback(){const h=readSettingsHistory(),month=new Date();month.setDate(1);month.setHours(0,0,0,0);const m=h.filter(x=>x.at>=month.getTime()),films=h.filter(x=>x.type==="film"),eps=h.filter(x=>x.type==="episode"),days=new Set(h.map(x=>new Date(x.at).toDateString())).size;const stat=(v,l)=>'<div class="settings-stat"><strong>'+v+'</strong><small>'+l+'</small></div>';const content='<p class="section-overline">TES HABITUDES</p><h2>Statistiques de <span>lecture</span></h2><p class="modal-lead">Comptage des titres lancés sur cet appareil. Le lecteur intégré ne transmet pas la durée ni la progression.</p><div class="settings-stats-grid">'+stat(h.length,"Lectures lancées")+stat(films.length,"Films")+stat(eps.length,"Épisodes")+stat(days,"Jours actifs")+stat("—","Temps regardé")+stat("—","Complétion")+'</div><h3 class="settings-subtitle">Ce mois</h3><div class="settings-stats-grid">'+stat(m.length,"Lectures")+stat(m.filter(x=>x.type==="film").length,"Films")+stat(m.filter(x=>x.type==="episode").length,"Épisodes")+'</div><button class="text-button profile-cancel" id="settingsStatsHistory">Voir l’historique</button>';showModal('<div class="profile-screen settings-screen">'+settingsLayout("playback",content)+'</div>');bindSettingsNav();$("#settingsStatsHistory").onclick=openSettingsHistory;}
async function openSettingsNotifications(){
  showModal('<div class="profile-screen settings-screen"><div class="settings-layout"><aside class="settings-sidebar"><div class="settings-sidebar-title">PARAMÈTRES</div><button class="settings-side-link " data-settings-nav="account" type="button"><span class="settings-nav-icon">'+popcineIcon("account")+'</span><span>Compte</span></button><button class="settings-side-link " data-settings-nav="subscription" type="button"><span class="settings-nav-icon">'+popcineIcon("subscription")+'</span><span>Abonnement</span></button><button class="settings-side-link active" data-settings-nav="notifications" type="button"><span class="settings-nav-icon">'+popcineIcon("notifications")+'</span><span>Notifications</span></button><button class="settings-side-link " data-settings-nav="security" type="button"><span class="settings-nav-icon">'+popcineIcon("security")+'</span><span>Sécurité</span></button><button class="settings-side-link " data-settings-nav="devices" type="button"><span class="settings-nav-icon">'+popcineIcon("devices")+'</span><span>Appareils</span></button><div class="settings-sidebar-group">CONTENU</div><button class="settings-side-link " data-settings-nav="history" type="button"><span class="settings-nav-icon">'+popcineIcon("history")+'</span><span>Historique</span></button><button class="settings-side-link " data-settings-nav="downloads" type="button"><span class="settings-nav-icon">'+popcineIcon("downloads")+'</span><span>Téléchargements</span></button><button class="settings-side-link " data-settings-nav="playback" type="button"><span class="settings-nav-icon">'+popcineIcon("playback")+'</span><span>Lecture</span></button></aside><section class="settings-main"><p class="section-overline">LES INFOS DE POPCINÉ</p><h2>Notifications</h2><p class="modal-lead">Retrouve ici les annonces et les informations importantes de PopCiné.</p><div id="settingsNotificationsList"><div class="loading-state">Chargement des notifications...</div></div></section></div></div>');
  bindSettingsNav();
  const list=$("#settingsNotificationsList");
  try{
    const data=await api("/api/notifications");
    const notifications=Array.isArray(data.notifications)?data.notifications:[];
    const navBadge=document.querySelector('[data-settings-nav="notifications"]');
    if(navBadge&&Number(data.unreadCount)>0)navBadge.innerHTML='Notifications <span class="settings-notification-badge">'+Number(data.unreadCount)+'</span>';
    list.innerHTML=notifications.length?'<div class="settings-notification-list">'+notifications.map(item=>'<article class="settings-notification-card '+(item.isRead?'is-read':'is-unread')+'"><div class="settings-notification-top"><strong>'+escapeHtml(item.title)+'</strong><span>'+(item.isRead?'Lue':'Nouvelle')+'</span></div><p>'+escapeHtml(item.message).replace(/\\n/g,'<br>')+'</p><small>'+escapeHtml(item.createdAt?new Date(item.createdAt).toLocaleString("fr-FR",{dateStyle:"medium",timeStyle:"short"}):"")+'</small>'+(item.isRead?'':'<button type="button" class="text-button settings-notification-read" data-notification-read="'+item.id+'">Marquer comme lue</button>')+'</article>').join("")+'</div>':'<div class="settings-notification-empty"><strong>Aucune notification pour le moment</strong><p>Les annonces de PopCiné apparaîtront ici.</p></div>';
    list.querySelectorAll("[data-notification-read]").forEach(button=>button.onclick=async()=>{
      button.disabled=true;
      try{await api("/api/notifications/"+encodeURIComponent(button.dataset.notificationRead)+"/read",{method:"POST"});openSettingsNotifications();}
      catch(err){button.disabled=false;toast(err.message);}
    });
  }catch(err){list.innerHTML='<p class="form-error">'+escapeHtml(err.message)+'</p><button class="button button-glass" id="settingsNotificationsRetry" type="button">Réessayer</button>';$("#settingsNotificationsRetry").onclick=openSettingsNotifications;}
}

function openSettingsSubscription(){
  const content='<p class="section-overline">TON ACCÈS POPCINÉ</p><h2>Abonnement</h2>'+
    '<div class="settings-subscription-status"><strong>Aucun abonnement</strong><p>Active un code pour débloquer le catalogue complet.</p></div>'+
    '<div class="settings-security-section settings-subscription-code"><h3>Activer un code</h3>'+
    '<form id="settingsSubscriptionForm"><label class="form-field"><span>Code d’abonnement</span><input name="code" type="text" maxlength="80" autocomplete="off" placeholder="Entre ton code ici" required></label>'+
    '<p class="form-error" id="settingsSubscriptionFeedback" aria-live="polite"></p><button class="button button-primary form-submit" type="submit">Utiliser</button></form></div>'+
    '<div class="settings-security-section"><h3>Durées disponibles</h3><div class="settings-subscription-durations">'+
    '<div><strong>1 mois</strong><span>30 jours</span></div><div><strong>3 mois</strong><span>90 jours</span></div><div><strong>1 an</strong><span>365 jours</span></div></div></div>'+
    '<p class="settings-subscription-note">Rien n’est prélevé automatiquement : un code dure ce qu’il dure, puis s’arrête.</p>'+
    '<button class="text-button settings-subscription-offer" id="settingsSubscriptionOffer" type="button">Voir l’offre</button>';
  showModal('<div class="profile-screen settings-screen">'+settingsLayout("subscription",content)+'</div>');
  bindSettingsNav();
  $("#settingsSubscriptionForm").onsubmit=e=>{
    e.preventDefault();
    const feedback=$("#settingsSubscriptionFeedback");
    const code=String(new FormData(e.currentTarget).get("code")||"").trim();
    feedback.textContent=code?"L’activation des codes sera disponible prochainement.":"Saisis un code d’abonnement.";
  };
  $("#settingsSubscriptionOffer").onclick=openLifetimeAccess;
}
function openSettingsSecurity(){
  const content='<p class="section-overline">SÉCURITÉ</p><h2>Sécurité</h2>'+
    '<div class="settings-security-section"><h3>Changer de mot de passe</h3>'+
    '<form id="settingsPasswordForm">'+
    '<label class="form-field"><span>Mot de passe actuel</span><input name="currentPassword" type="password" autocomplete="current-password" required></label>'+
    '<label class="form-field"><span>Nouveau mot de passe</span><input name="newPassword" type="password" minlength="10" autocomplete="new-password" required></label>'+
    '<p class="form-error" id="settingsPasswordError"></p><button class="button button-primary form-submit" type="submit">Mettre à jour</button></form></div>'+
    '<div class="settings-security-section settings-security-danger"><h3>Supprimer le compte</h3>'+
    '<p class="modal-lead">Ton compte sera entièrement supprimé et il ne restera aucune trace de toi sur le site : commentaires, abonnement, historique, demandes, liste et sessions, tout part avec. Cette action est irréversible et rien ne pourra être récupéré.</p>'+
    '<button class="button button-danger" id="settingsDeleteAccount" type="button">Supprimer mon compte</button></div>';
  showModal('<div class="profile-screen settings-screen">'+settingsLayout("security",content)+'</div>');
  bindSettingsNav();
  $("#settingsPasswordForm").onsubmit=async e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(e.currentTarget));
    const error=$("#settingsPasswordError");
    if(data.newPassword.length<10){error.textContent="Le nouveau mot de passe doit contenir au moins 10 caractères.";return;}
    try{
      await api("/api/auth/change-password",{method:"POST",body:JSON.stringify({currentPassword:data.currentPassword,newPassword:data.newPassword})});
      openSettingsSecurity();toast("Mot de passe modifié.");
    }catch(err){error.textContent=err.message;}
  };
  $("#settingsDeleteAccount").onclick=openDeleteAccount;
}
async function openSettingsDevices(){
  const content='<p class="section-overline">SÉCURITÉ</p><h2>Appareils <span>connectés</span></h2><p class="modal-lead">Consulte les sessions de ton compte et déconnecte les autres appareils si besoin.</p><div id="settingsSessionsList"><div class="loading-state">Chargement des appareils...</div></div>';
  showModal('<div class="profile-screen settings-screen">'+settingsLayout("devices",content)+'</div>');
  bindSettingsNav();
  const list=$("#settingsSessionsList");
  try{
    const ua=navigator.userAgent||"";
    const os=/Windows/i.test(ua)?"Windows":/Mac OS/i.test(ua)?"macOS":/Android/i.test(ua)?"Android":/iPhone|iPad/i.test(ua)?"iOS":"Ordinateur";
    const browser=/Edg\//i.test(ua)?"Edge":/Chrome\//i.test(ua)?"Chrome":/Firefox\//i.test(ua)?"Firefox":/Safari\//i.test(ua)?"Safari":"Navigateur";
    const data=await api("/api/auth/sessions");
    const otherSessions=Array.isArray(data.otherSessions)?data.otherSessions:[];
    const other=otherSessions.length;
    const formatDeviceLocation=(country,city,ip)=>{const location=[country,city].filter(Boolean).join(", ");return '<small>'+escapeHtml((location?location+" · ":"")+(ip||"IP indisponible"))+'</small>';};
    const deviceIcon=type=>type==="mobile"
      ?'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6.5" y="2" width="11" height="20" rx="2.2"/><path d="M10 18.5h4"/></svg>'
      :'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="2.5" y="3.5" width="19" height="14" rx="2"/><path d="M8 21h8m-4-3.5V21"/></svg>';
    const currentType=data.currentDeviceType||(/Android|iPhone|iPad|iPod|Mobile/i.test(ua)?"mobile":"desktop");
    const currentCard='<div class="settings-device-card"><span class="settings-device-icon">'+deviceIcon(currentType)+'</span><span><strong>Cet appareil · '+escapeHtml(os)+' · '+escapeHtml(browser)+'</strong>'+formatDeviceLocation(data.currentCountry,data.currentCity,data.currentIp)+'</span></div>';
    const otherCards=otherSessions.map((session,index)=>'<div class="settings-device-card"><span class="settings-device-icon">'+deviceIcon(session.deviceType)+'</span><span><strong>Autre session '+(index+1)+'</strong>'+formatDeviceLocation(session.country,session.city,session.ip)+'</span><button type="button" class="session-device-remove" data-revoke-token="'+escapeHtml(session.revokeToken||"")+'" aria-label="Déconnecter cet appareil" title="Déconnecter cet appareil">×</button></div>').join("");
    if(list)list.innerHTML=currentCard+(other?otherCards+'<button class="button button-danger settings-revoke-all" id="settingsRevokeOtherSessions">Déconnecter les autres appareils</button>':'<div class="settings-empty compact"><p>Aucune autre session ouverte. Ton compte est connecté uniquement sur cet appareil.</p></div>');
    list?.querySelectorAll(".session-device-remove").forEach(button=>{
      button.onclick=()=>{
        const token=button.dataset.revokeToken;
        if(!token)return;
        const overlay=document.createElement("div");
        overlay.className="session-confirm-overlay";
        overlay.innerHTML='<div class="session-confirm-dialog"><h2>Déconnecter cet appareil ?</h2><p>Cet appareil restera connecté.</p><div class="session-confirm-actions"><button class="button button-secondary" type="button" data-cancel-single>Annuler</button><button class="button button-danger" type="button" data-confirm-single>Déconnecter</button></div></div>';
        modalContent.appendChild(overlay);
        overlay.querySelector("[data-cancel-single]").onclick=()=>overlay.remove();
        overlay.querySelector("[data-confirm-single]").onclick=async()=>{
          const confirmButton=overlay.querySelector("[data-confirm-single]");
          confirmButton.disabled=true;
          try{
            await api("/api/auth/sessions/"+encodeURIComponent(token),{method:"DELETE"});
            overlay.remove();
            toast("Appareil déconnecté.");
            openSettingsDevices();
          }catch(err){
            overlay.remove();
            toast(err.message||"Impossible de déconnecter cet appareil.");
            openSettingsDevices();
          }
        };
      };
    });
    const revoke=$("#settingsRevokeOtherSessions");
    if(revoke)revoke.onclick=()=>{
      const overlay=document.createElement("div");
      overlay.className="session-confirm-overlay";
      overlay.innerHTML='<div class="session-confirm-dialog"><h2>Déconnecter les autres appareils ?</h2><p>Cet appareil restera connecté.</p><div class="session-confirm-actions"><button class="button button-secondary" id="cancelRevokeOtherSessions">Annuler</button><button class="button button-danger" id="confirmRevokeOtherSessions">Déconnecter</button></div></div>';
      modalContent.appendChild(overlay);
      $("#cancelRevokeOtherSessions").onclick=()=>overlay.remove();
      $("#confirmRevokeOtherSessions").onclick=async()=>{
        const confirmButton=$("#confirmRevokeOtherSessions");
        if(confirmButton)confirmButton.disabled=true;
        try{
          const result=await api("/api/auth/sessions",{method:"DELETE"});
          overlay.remove();
          toast((result.disconnected||0)+" session(s) déconnectée(s).");
          openSettingsDevices();
        }catch(err){
          overlay.remove();
          toast(err.message||"Impossible de déconnecter les autres appareils.");
          openSettingsDevices();
        }
      };
    };
  }catch(err){
    if(list)list.innerHTML='<div class="settings-empty"><h3>Appareils indisponibles</h3><p>'+escapeHtml(err.message||"Impossible de charger les sessions.")+'</p></div>';
    else toast(err.message||"Impossible d’afficher les appareils.");
  }
}
function openAccountSettings(){
 const fields=[{key:"phone",label:"Numéro de téléphone",value:state.user?.phone||"",empty:"Tu n’as pas encore ajouté de numéro de téléphone"},{key:"name",label:"Prénom",value:state.user?.name||"Non renseigné"},{key:"email",label:"E-mail",value:state.user?.email||"Non renseigné"}];
 const rows=fields.map(f=>'<div class="settings-account-row"><div><span class="settings-account-label">'+f.label+'</span><strong>'+escapeHtml(f.value||f.empty)+'</strong></div><button class="button button-secondary" type="button" data-edit-account="'+f.key+'">Modifier</button></div>').join("");
 const content='<p class="section-overline">TON COMPTE POPCINÉ</p><h2>Mon <span>compte</span></h2><p class="modal-lead">Tes informations personnelles.</p><div class="settings-account-details">'+rows+'</div><button class="text-button profile-logout" id="settingsLogout">Se déconnecter</button>';
 showModal('<div class="profile-screen settings-screen">'+settingsLayout("account",content)+'</div>');
 bindSettingsNav();
 modalContent.querySelectorAll("[data-edit-account]").forEach(button=>button.onclick=()=>editAccountField(button.dataset.editAccount));
 $("#settingsLogout").onclick=()=>{
   const overlay=document.createElement("div");
   overlay.className="session-confirm-overlay";
   overlay.innerHTML='<div class="session-confirm-dialog"><h2>Se déconnecter ?</h2><p>Tu devras te reconnecter pour accéder à ton compte.</p><div class="session-confirm-actions"><button class="button button-secondary" type="button" data-cancel-account-logout>Annuler</button><button class="button button-danger" type="button" data-confirm-account-logout>Déconnecter</button></div></div>';
   modalContent.appendChild(overlay);
   overlay.querySelector("[data-cancel-account-logout]").onclick=()=>overlay.remove();
   overlay.querySelector("[data-confirm-account-logout]").onclick=async()=>{
     const confirmButton=overlay.querySelector("[data-confirm-account-logout]");
     confirmButton.disabled=true;
     confirmButton.textContent="Déconnexion...";
     try{
       await api("/api/auth/logout",{method:"POST"});
       state.user=null;state.profiles=[];state.activeProfile=null;state.favorites=[];state.view="home";
       updateAccount();closeModal();render();toast("Déconnexion effectuée.");
     }catch(err){
       confirmButton.disabled=false;confirmButton.textContent="Déconnecter";
       toast(err.message||"Impossible de te déconnecter.");
     }
   };
 };
}
function editAccountField(field){
 const config={name:{label:"Prénom",value:state.user?.name||"",type:"text",placeholder:"Ton prénom"},email:{label:"Adresse e-mail",value:state.user?.email||"",type:"email",placeholder:"Ton adresse e-mail"},phone:{label:"Numéro de téléphone",value:state.user?.phone||"",type:"tel",placeholder:"Ton numéro de téléphone"}};
 const item=config[field];if(!item)return;
 showModal('<div class="profile-screen"><p class="section-overline">MON COMPTE</p><h2>Modifier <span>'+item.label.toLowerCase()+'</span></h2><form id="accountFieldForm"><label class="form-field"><span>'+item.label+'</span><input name="value" type="'+item.type+'" value="'+escapeHtml(item.value)+'" placeholder="'+item.placeholder+'" maxlength="'+(field==="name"?60:field==="email"?180:30)+'" '+(field==="phone"?'':'required')+'></label><p class="form-error" id="accountFieldError"></p><button class="button button-primary form-submit">Enregistrer</button></form><button class="text-button profile-cancel" id="accountFieldBack">Annuler</button></div>');
 $("#accountFieldBack").onclick=openAccountSettings;
 $("#accountFieldForm").onsubmit=async e=>{e.preventDefault();const value=new FormData(e.currentTarget).get("value").trim();const error=$("#accountFieldError");try{const data=await api("/api/auth/account-details",{method:"PATCH",body:JSON.stringify({field,value})});state.user=data.user;updateAccount();toast("Information mise à jour.");openAccountSettings();}catch(err){error.textContent=err.message;}};
}
function openChangePassword() {
  showModal('<div class="profile-screen"><p class="section-overline">SÉCURITÉ</p><h2>Nouveau <span>mot de passe</span></h2><form id="changePasswordForm">' +
    '<label class="form-field"><span>Mot de passe actuel</span><input name="currentPassword" type="password" autocomplete="current-password" required></label>' +
    '<label class="form-field"><span>Nouveau mot de passe</span><input name="newPassword" type="password" minlength="10" autocomplete="new-password" required></label>' +
    '<label class="form-field"><span>Confirmer le nouveau mot de passe</span><input name="confirmPassword" type="password" minlength="10" autocomplete="new-password" required></label>' +
    '<p class="form-error" id="passwordChangeError"></p><button class="button button-primary form-submit">Mettre à jour</button></form><button class="text-button profile-cancel" id="passwordBack">Retour</button></div>');
  $("#passwordBack").onclick=openAccountSettings;
  $("#changePasswordForm").onsubmit=async e=>{
    e.preventDefault(); const data=Object.fromEntries(new FormData(e.currentTarget)); const error=$("#passwordChangeError");
    if(data.newPassword!==data.confirmPassword){error.textContent="Les deux nouveaux mots de passe ne correspondent pas.";return;}
    try{await api("/api/auth/change-password",{method:"POST",body:JSON.stringify({currentPassword:data.currentPassword,newPassword:data.newPassword})});openAccountSettings();toast("Mot de passe modifié.");}
    catch(err){error.textContent=err.message;}
  };
}

function openDeleteAccount() {
  showModal('<div class="profile-screen"><p class="section-overline">ACTION DÉFINITIVE</p><h2>Supprimer mon <span>compte</span></h2><p class="modal-lead">Pour confirmer la suppression irréversible, saisis ton mot de passe actuel.</p>' +
    '<form id="deleteAccountForm"><label class="form-field"><span>Mot de passe actuel</span><input name="password" type="password" autocomplete="current-password" required></label><p class="form-error" id="deleteAccountError"></p><button type="submit" class="button button-danger form-submit">Supprimer mon compte</button></form><button class="text-button profile-cancel" id="deleteAccountBack">Annuler</button></div>');
  $("#deleteAccountBack").onclick=openSettingsSecurity;
  $("#deleteAccountForm").onsubmit=async e=>{
    e.preventDefault(); if(!confirm("Confirmer une dernière fois la suppression définitive de ton compte et de ses données ?"))return;
    try{await api("/api/auth/account",{method:"DELETE",body:JSON.stringify({password:new FormData(e.currentTarget).get("password")})});try{localStorage.removeItem(settingsHistoryKey());localStorage.removeItem(watchHistoryKey());}catch{}state.user=null;state.profiles=[];state.activeProfile=null;state.favorites=[];state.view="home";closeModal();updateAccount();render();toast("Compte supprimé.");}
    catch(err){$("#deleteAccountError").textContent=err.message;}
  };
}

function openProfiles() {
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">GESTION DU COMPTE</p>
      <h2>Mes <span>profils</span></h2>
      <p class="modal-lead">Chaque profil conserve sa propre liste de favoris.</p>
      <div class="profile-grid profile-grid-manage">${state.profiles.map(p => profileTile(p, "edit")).join("")}</div>
      <button class="button button-glass profile-add" id="switchProfileButton" ${state.profiles.length >= 5 ? "disabled" : ""}>＋ Ajouter un profil <small>${state.profiles.length}/5</small></button>
    </div>
  `);
  modalContent.querySelectorAll("[data-profile-action='edit']").forEach(button => {
    button.onclick = () => editProfile(button.dataset.profileId);
  });
  $("#switchProfileButton").onclick = openCreateProfile;
}

async function editProfile(id) {
  await loadAvatarOrders();
  const profile = state.profiles.find(p => String(p.id) === String(id));
  if (!profile) return;
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">PERSONNALISATION</p>
      <h2>Modifier le <span>profil</span></h2>
      <label class="form-field"><span>Nom</span><input id="editProfileName" maxlength="24" value="${escapeHtml(profile.name)}"></label>
      ${avatarPickerMarkup("editAvatarPicker", profile.photoUrl || PROFILE_CHARACTER_OPTIONS[0].image)}
      <p class="form-error" id="profileError"></p>
      <button class="button button-primary form-submit" id="saveProfile">Enregistrer</button>
      <button class="text-button profile-cancel" id="deleteProfile">Supprimer ce profil</button>
      <button class="text-button profile-cancel" id="cancelEditProfile">Annuler</button>
    </div>
  `);
  let selectedPhotoUrl = profile.photoUrl || PROFILE_CHARACTER_OPTIONS[0].image;
  initAvatarPicker("editAvatarPicker", selectedPhotoUrl, value => { selectedPhotoUrl = value; });
  $("#cancelEditProfile").onclick = openProfiles;
  $("#saveProfile").onclick = async () => {
    try {
      const data = await api(`/api/profiles/${id}`, { method: "PATCH", body: JSON.stringify({ name: $("#editProfileName").value.trim(), avatar: profile.avatar || "S", photoUrl: selectedPhotoUrl }) });
      state.profiles = data.profiles;
      if (String(state.activeProfile?.id) === String(id)) {
        state.activeProfile = state.profiles.find(p => String(p.id) === String(id));
        updateAccount();
      }
      openProfiles();
      toast("Profil mis à jour.");
    } catch (e) { $("#profileError").textContent = e.message; }
  };
  $("#deleteProfile").onclick = async () => {
    if (!confirm("Supprimer ce profil et ses favoris ? Cette action est définitive.")) return;
    try {
      const data = await api(`/api/profiles/${id}`, { method: "DELETE" });
      state.profiles = data.profiles;
      if (String(state.activeProfile?.id) === String(id)) {
        state.activeProfile = null;
        showProfileChooser();
      } else openProfiles();
      toast("Profil supprimé.");
    } catch (e) { $("#profileError").textContent = e.message; }
  };
}

function closeModal() {
  // Arrêter les lecteurs natifs et détruire les iframes (notamment Fluxora)
  // avant de masquer la fenêtre : cacher simplement le modal laisse le son actif.
  modalContent.querySelectorAll("video, audio").forEach(media => {
    try {
      media.pause();
      media.removeAttribute("src");
      media.querySelectorAll("source").forEach(source => source.removeAttribute("src"));
      media.load();
    } catch (_) {}
  });
  modalContent.querySelectorAll("iframe").forEach(frame => {
    try { frame.src = "about:blank"; } catch (_) {}
    frame.remove();
  });
  modalContent.replaceChildren();

  backdrop.classList.add("hidden");
  document.body.style.overflow = "";
  if (window.location.pathname === ROUTES.space) {
    setRoute(ROUTES.home, true);
    state.view = "home";
    render();
  }
}

async function refreshFavorites() {
  if (!state.user) {
    state.favorites = [];
    return;
  }

  try {
    const data = await api("/api/favorites");

    state.favorites = Array.isArray(data.titles)
      ? data.titles
      : [];

  } catch (e) {
    console.error("Erreur favoris :", e);
  }
}

function openAuth(mode = "login", onGuestContinue = null) {
  const register = mode === "register";

  showModal(`
    <h2>
      ${register
        ? "Rejoignez PopCiné."
        : "Ravi de vous revoir."}
    </h2>

    <p class="modal-lead">
      ${register
        ? "Créez votre espace et gardez vos découvertes."
        : "Connectez-vous pour retrouver votre univers."}
    </p>

    <form id="authForm">
      ${register ? `
        <label class="form-field">
          <span>Votre prénom</span>
          <input
            name="name"
            required
            minlength="2"
            maxlength="60"
            autocomplete="name"
          >
        </label>
        ${(() => {
          const signupAvatar = PROFILE_LIBRARY_OPTIONS[Math.floor(Math.random() * PROFILE_LIBRARY_OPTIONS.length)];
          return '<div class="signup-avatar-card" id="signupAvatarPicker"><div class="signup-avatar-copy"><strong>Photo de profil</strong><span>Choisis l’icône qui te représente</span></div><img class="signup-avatar-preview" data-avatar-preview src="' + escapeHtml(signupAvatar.image) + '" alt="Photo de profil"><button type="button" class="avatar-picker-more" data-avatar-library-open>Modifier</button><div class="avatar-library-overlay" data-avatar-library hidden><section class="avatar-library-dialog" role="dialog" aria-modal="true" aria-label="Bibliothèque d’avatars"><header class="avatar-library-head"><div class="avatar-library-title-row"><h2>Choisis ton <span>personnage</span></h2><p class="avatar-library-count">Personnages fictifs</p></div><button type="button" class="avatar-library-close" data-avatar-library-close aria-label="Fermer">×</button></header><div class="avatar-library-tools"><label class="avatar-library-search"><span>⌕</span><input type="search" data-avatar-search placeholder="Rechercher un personnage…"></label><button type="button" class="avatar-library-random" data-avatar-random title="Choisir au hasard">⤨</button></div><div class="avatar-library-results" data-avatar-results></div><footer class="avatar-library-footer"><button type="button" class="button button-glass" data-avatar-library-close>Annuler</button><button type="button" class="button button-primary" data-avatar-library-confirm disabled>✓ Valider</button></footer></section></div></div><input type="hidden" name="photoUrl" value="' + escapeHtml(signupAvatar.image) + '">';
        })()}
      ` : ""}

      <label class="form-field">
        <span>Adresse e-mail</span>
        <input
          name="email"
          type="email"
          required
          autocomplete="email"
        >
      </label>

      <label class="form-field">
        <span>Mot de passe</span>
        <input
          name="password"
          type="password"
          required
          minlength="${register ? 10 : 1}"
          autocomplete="${register ? "new-password" : "current-password"}"
        >
      </label>

      <div class="form-error" id="authError"></div>

      <button class="button button-primary form-submit" type="submit">
        ${register ? "Créer mon compte" : "Se connecter"}
      </button>
    </form>

    <div class="form-switch">
      ${register ? "Déjà membre ?" : "Pas encore de compte ?"}

      <button class="text-button" id="switchAuth">
        ${register ? "Se connecter" : "Créer un compte"}
      </button>
    </div>
  `);


  $("#switchAuth").onclick = () => {
    openAuth(register ? "login" : "register");
  };

  if (register) {
    const root = $("#signupAvatarPicker");
    const photoInput = $("#authForm").elements.photoUrl;
    const overlay = root.querySelector("[data-avatar-library]");
    const results = root.querySelector("[data-avatar-results]");
    const search = root.querySelector("[data-avatar-search]");
    const confirm = root.querySelector("[data-avatar-library-confirm]");
    let pending = null;
    root.querySelector("[data-avatar-library-open]").onclick = () => {
      overlay.hidden = false; document.body.style.overflow = "hidden";
      pending = null; confirm.disabled = true; search.value = "";
      results.innerHTML = '<div class="avatar-library-section-title"><strong>Tous les avatars ajoutés</strong><span>' + PROFILE_LIBRARY_OPTIONS.length + '</span></div><div class="avatar-library-grid">' + PROFILE_LIBRARY_OPTIONS.map(ch=>'<button type="button" class="avatar-library-tile" data-avatar-pick="' + escapeHtml(ch.image) + '" data-avatar-name="' + escapeHtml(ch.name) + '"><img src="' + escapeHtml(ch.image) + '" alt="' + escapeHtml(ch.name) + '" loading="lazy"><span>' + escapeHtml(ch.name) + '</span></button>').join("") + '</div>';
    };
    results.addEventListener("click", e => {
      const tile = e.target.closest("[data-avatar-pick]");
      if (!tile) return;
      pending = tile.dataset.avatarPick;
      results.querySelectorAll("[data-avatar-pick]").forEach(item => item.classList.toggle("selected", item === tile));
      confirm.disabled = false;
    });
    root.querySelectorAll("[data-avatar-library-close]").forEach(button => button.onclick = () => { overlay.hidden = true; document.body.style.overflow = ""; });
    overlay.addEventListener("click", e => { if (e.target === overlay) { overlay.hidden = true; document.body.style.overflow = ""; } });
    search.addEventListener("input", () => {
      const q = search.value.trim().toLocaleLowerCase("fr");
      const items = PROFILE_LIBRARY_OPTIONS.filter(ch => ch.name.toLocaleLowerCase("fr").includes(q));
      results.innerHTML = '<div class="avatar-library-section-title"><strong>Avatars disponibles</strong><span>' + items.length + '</span></div>' + (items.length ? '<div class="avatar-library-grid">' + items.map(ch=>'<button type="button" class="avatar-library-tile" data-avatar-pick="' + escapeHtml(ch.image) + '" data-avatar-name="' + escapeHtml(ch.name) + '"><img src="' + escapeHtml(ch.image) + '" alt="' + escapeHtml(ch.name) + '" loading="lazy"><span>' + escapeHtml(ch.name) + '</span></button>').join("") + '</div>' : '<p class="avatar-library-empty">Aucun personnage trouvé.</p>');
      pending = null; confirm.disabled = true;
    });
    root.querySelector("[data-avatar-random]").onclick = () => {
      const item = PROFILE_LIBRARY_OPTIONS[Math.floor(Math.random() * PROFILE_LIBRARY_OPTIONS.length)];
      pending = item.image;
      results.querySelectorAll("[data-avatar-pick]").forEach(tile => tile.classList.toggle("selected", tile.dataset.avatarPick === pending));
      confirm.disabled = false;
    };
    confirm.onclick = () => {
      if (!pending) return;
      photoInput.value = pending;
      root.querySelector("[data-avatar-preview]").src = pending;
      overlay.hidden = true; document.body.style.overflow = "";
    };
  }

  $("#authForm").onsubmit = async e => {
    e.preventDefault();

    const form = e.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const error = $("#authError");

    const payload = Object.fromEntries(
      new FormData(form).entries()
    );

    submit.disabled = true;
    submit.textContent = "Chargement...";
    error.textContent = "";

    try {
      const data = await api(
        register
          ? "/api/auth/register"
          : "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify(payload)
        }
      );

      state.user = data.user;
      state.profiles = data.profiles || [];
      state.activeProfile = null;
      updateAccount();
      showProfileChooser();
      toast("Compte connecté.");

    } catch (err) {
      error.textContent = err.message;

    } finally {
      if (submit.isConnected) {
        submit.disabled = false;
        submit.textContent = register
          ? "Créer mon compte"
          : "Se connecter";
      }
    }
  };
}

async function openTitle(id, options = {}) {
  try {
    const { title } = await api(
      `/api/titles/${encodeURIComponent(id)}`
    );

    if (!title) throw new Error("Contenu introuvable.");

    const isFav = state.favorites.some(
      t => String(t.id) === String(title.id)
    );
    const backdropUrl = typeof title.backdrop === "string" && /^https:\/\//i.test(title.backdrop.trim())
      ? title.backdrop.trim()
      : (typeof title.poster === "string" && /^https:\/\//i.test(title.poster.trim()) ? title.poster.trim() : "");
    const runtime = Number(title.duration);
    const durationLabel = Number.isFinite(runtime) && runtime > 0
      ? (title.type === "film" ? `${runtime} min` : `${runtime} min / épisode`)
      : "";
    const trailerKey = typeof title.trailerKey === "string" && /^[a-zA-Z0-9_-]{6,20}$/.test(title.trailerKey)
      ? title.trailerKey
      : "";
    const synopsisReleaseDate = title.releaseDate && /^\d{4}-\d{2}-\d{2}$/.test(title.releaseDate)
      ? new Date(title.releaseDate + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })
      : (title.year ? String(title.year) : "—");
    const synopsisGenres = (Array.isArray(title.tmdbGenres) && title.tmdbGenres.length ? title.tmdbGenres : String(title.genre || "").split(",")).map(value => String(value).trim()).filter(Boolean);
    const synopsisVote = Number.isFinite(Number(title.voteAverage)) && title.voteAverage !== null
      ? Number(title.voteAverage).toFixed(1) + "/10" + (Number(title.voteCount) > 0 ? " (" + Number(title.voteCount).toLocaleString("fr-FR") + " votes)" : "")
      : (title.rating ? String(title.rating).replace(/\s*\/10$/, "") + "/10" : "—");
    const synopsisEpisodeCount = Number(title.episodeCount) > 0 ? Number(title.episodeCount).toLocaleString("fr-FR") + " épisodes" : "—";
    const isEpisodic = ["serie","anime","dessin","jeunesse","kdrama"].includes(title.type);

    const detailPage = $("#titleDetailPage");
    if (!detailPage) throw new Error("La page de détail est indisponible.");
    const detailType = ["film","serie","anime","dessin","jeunesse","kdrama"].includes(String(title.type || "").toLowerCase()) ? String(title.type).toLowerCase() : "serie";
    const route = "/" + detailType + "/" + encodeURIComponent(title.id);
    setRoute(route, Boolean(options.fromRoute));
    document.body.classList.add("title-detail-route");
    detailPage.hidden = false;
    detailPage.innerHTML = `
      <div class="detail-screen" data-detail-title="${escapeHtml(title.id)}">
        <button class="detail-back-button" id="detailBackButton" type="button">← Retour</button>
        <div class="detail-hero" ${backdropUrl ? `style="--detail-backdrop:url('${escapeHtml(backdropUrl)}')"` : ""}>
          <div class="detail-hero-shade"></div>
          <div class="detail-hero-copy">
            <span class="detail-kicker">À L’AFFICHE SUR POPCINÉ</span>
            <h2>${escapeHtml(title.name)}</h2>
            <div class="detail-meta">
              <span>${escapeHtml(typeLabel(title.type))}</span>
              ${title.year ? `<span>${escapeHtml(title.year)}</span>` : ""}
              ${title.rating ? `<span class="detail-rating">★ ${escapeHtml(title.rating)}</span>` : ""}
              ${durationLabel ? `<span>${escapeHtml(durationLabel)}</span>` : ""}
            </div>
            ${title.genre ? `<p class="detail-genres">${escapeHtml(title.genre)}</p>` : ""}
            <div class="detail-actions">
              <button class="button button-primary" id="playTitle"><span class="button-play-icon" aria-hidden="true"></span>Lecture</button>
              <button class="button button-glass list-icon-button${isFav ? " is-favorite" : ""}" id="favoriteTitle" type="button" aria-label="Ma liste" title="Ma liste"><span class="list-icon-box ${isFav ? "list-icon-bookmark" : "list-icon-plus"}" aria-hidden="true"></span><span class="list-button-label">Ma liste</span></button>
              ${trailerKey ? '<button class="button button-glass" id="trailerTitle">Bande-annonce</button>' : ""}
              <div class="title-reactions" aria-label="Réactions au titre"><button class="trailer-reaction" id="titleLike" type="button" aria-label="J’aime" aria-pressed="false"><svg class="reaction-thumb-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="9" width="5" height="13" rx="1"/><path d="M7 10l5-8a3 3 0 0 1 3 3.9L14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 8a2 2 0 0 1-1.9 1.4H7"/></svg><span id="titleLikeCount">0</span></button><button class="trailer-reaction" id="titleDislike" type="button" aria-label="Je n’aime pas" aria-pressed="false"><svg class="reaction-thumb-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="17" y="2" width="5" height="13" rx="1"/><path d="M17 14l-5 8a3 3 0 0 1-3-3.9L10 14H4.2a2 2 0 0 1-1.9-2.6l2.3-8A2 2 0 0 1 6.5 2H17"/></svg><span id="titleDislikeCount">0</span></button></div>
            </div>
          </div>
        </div>
        <nav class="detail-tabs" aria-label="Sections de la fiche">
          ${isEpisodic ? '<button class="detail-tab" type="button" data-detail-tab="episodes" aria-selected="true">Épisodes</button>' : ""}
          <button class="detail-tab" type="button" data-detail-tab="synopsis" aria-selected="${isEpisodic ? "false" : "true"}">Synopsis</button>
          <button class="detail-tab" type="button" data-detail-tab="casting" aria-selected="false">Casting</button>
          <button class="detail-tab" type="button" data-detail-tab="similar" aria-selected="false">Contenu similaire</button>
        </nav>
        <div class="detail-body">
          ${isEpisodic ? '<section class="detail-episodes detail-tab-panel" id="detailEpisodes" data-detail-panel="episodes"><p class="modal-lead">Chargement des épisodes…</p></section>' : ""}
          <section class="detail-about detail-tab-panel" data-detail-panel="synopsis" ${isEpisodic ? "hidden" : ""}>
            <h3>Synopsis</h3>
            <p class="detail-description">${escapeHtml(title.description || "Aucun résumé disponible pour le moment.")}</p>
            <div class="detail-facts" aria-label="Informations sur le titre">
              <div class="detail-fact"><span>Type</span><strong>${escapeHtml(typeLabel(title.type))}</strong></div>
              <div class="detail-fact"><span>Sortie</span><strong>${escapeHtml(synopsisReleaseDate)}</strong></div>
              ${isEpisodic ? `<div class="detail-fact"><span>Épisodes</span><strong>${escapeHtml(synopsisEpisodeCount)}</strong></div>` : ""}
              <div class="detail-fact"><span>Note TMDB</span><strong>${escapeHtml(synopsisVote)}</strong></div>
              <div class="detail-fact"><span>Genres</span><strong>${escapeHtml(synopsisGenres.length ? synopsisGenres.join(" · ") : "—")}</strong></div>
              <div class="detail-fact"><span>Classe d'âge</span><strong>${escapeHtml(title.ageRating || "—")}</strong></div>
            </div>
          </section>
          <section class="detail-casting detail-tab-panel" data-detail-panel="casting" hidden>
            <h3>Rôles principaux ${Array.isArray(title.cast) ? title.cast.length : 24}</h3>
            ${Array.isArray(title.cast) && title.cast.length ? '<div class="detail-cast-grid">' + title.cast.map(person => { const name = typeof person === "string" ? person : person.name || person.actor || ""; const character = typeof person === "object" ? person.character || "" : ""; const photo = typeof person === "object" && person.profileUrl ? '<img src="' + escapeHtml(person.profileUrl) + '" alt="" loading="lazy">' : '<span class="cast__portrait cast__portrait--absent"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 2 20 20"></path><path d="M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16"></path><path d="M9.5 4h5L17 7h3a2 2 0 0 1 2 2v7.5"></path><path d="M14.12 15.12A3 3 0 1 1 9.88 10.88"></path></svg></span>'; return '<article class="detail-cast-card">' + photo + '<div class="detail-cast-copy"><strong>' + escapeHtml(name) + '</strong>' + (character ? '<span>' + escapeHtml(character) + '</span>' : '') + '</div></article>'; }).join("") + '</div>' : '<p class="detail-description">Le casting TMDB n’est pas disponible pour ce titre.</p>'}
          </section>
          <section class="detail-similar-panel detail-tab-panel" data-detail-panel="similar" hidden>
            <h3>Contenu similaire</h3>
            <p class="detail-description">Chargement des suggestions…</p>
          </section>
        </div>
      </div>`;
    const setDetailTab = key => {
      detailPage.querySelectorAll(".detail-tab").forEach(tab => {
        const active = tab.dataset.detailTab === key;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-selected", String(active));
      });
      detailPage.querySelectorAll(".detail-tab-panel").forEach(panel => {
        panel.hidden = panel.dataset.detailPanel !== key;
      });
    };
    detailPage.querySelectorAll(".detail-tab").forEach(tab => {
      tab.onclick = () => setDetailTab(tab.dataset.detailTab);
    });
    setDetailTab(isEpisodic ? "episodes" : "synopsis");
    state.view = "detail";
    document.title = title.name + " | PopCiné";
    window.scrollTo({ top: 0, behavior: "auto" });
    $("#detailBackButton").onclick = () => {
      if (window.history.length > 1) window.history.back();
      else goToView("home");
    };

    $("#playTitle").onclick = () => launchPlayback(title);
    if (trailerKey) {
      $("#trailerTitle").onclick = () => {
        showModal('<div class="player-screen trailer-player-screen"><div class="trailer-player-heading"><h2>Bande-annonce · ' + escapeHtml(title.name) + '</h2></div><div class="detail-trailer-frame"><iframe src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(trailerKey) + '?autoplay=1" title="Bande-annonce de ' + escapeHtml(title.name) + '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div></div>');
      };
    }
    const reactionKeyStorage = "popcine.title.reaction.key";
    let voterKey = localStorage.getItem(reactionKeyStorage);
    if (!voterKey) {
      voterKey = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      localStorage.setItem(reactionKeyStorage, voterKey);
    }
    const likeButton = $("#titleLike");
    const dislikeButton = $("#titleDislike");
    const updateReactionUI = data => {
      $("#titleLikeCount").textContent = Number(data.likes || 0).toLocaleString("fr-FR");
      $("#titleDislikeCount").textContent = Number(data.dislikes || 0).toLocaleString("fr-FR");
      likeButton.classList.toggle("selected", data.reaction === "like");
      dislikeButton.classList.toggle("selected", data.reaction === "dislike");
      likeButton.setAttribute("aria-pressed", String(data.reaction === "like"));
      dislikeButton.setAttribute("aria-pressed", String(data.reaction === "dislike"));
    };
    const sendReaction = async reaction => {
      likeButton.disabled = true;
      dislikeButton.disabled = true;
      try {
        const data = await api("/api/titles/" + encodeURIComponent(title.id) + "/reactions", {
          method: "POST",
          body: JSON.stringify({ voterKey, reaction })
        });
        updateReactionUI(data);
      } catch (error) {
        toast(error.message || "Impossible d’enregistrer la réaction.");
      } finally {
        likeButton.disabled = false;
        dislikeButton.disabled = false;
      }
    };
    likeButton.onclick = () => sendReaction("like");
    dislikeButton.onclick = () => sendReaction("dislike");
    api("/api/titles/" + encodeURIComponent(title.id) + "/reactions?voterKey=" + encodeURIComponent(voterKey))
      .then(updateReactionUI)
      .catch(error => console.warn("Réactions titre :", error.message));
    if (isEpisodic) loadTitleEpisodes(title);
    $("#favoriteTitle").onclick = async () => {
      if (!state.user) return openAuth("login");
      const button = $("#favoriteTitle");
      const currentlyFav = state.favorites.some(t => String(t.id) === String(title.id));
      button.disabled = true;
      try {
        if (currentlyFav) {
          await api(`/api/favorites/${encodeURIComponent(id)}`, { method: "DELETE" });
          state.favorites = state.favorites.filter(t => String(t.id) !== String(id));
        } else {
          await api(`/api/favorites/${encodeURIComponent(id)}`, { method: "POST" });
          await refreshFavorites();
        }
        const nowFav = state.favorites.some(t => String(t.id) === String(title.id));
        button.classList.toggle("is-favorite", nowFav); button.setAttribute("aria-label", "Ma liste"); button.title = "Ma liste"; const listIcon = button.querySelector(".list-icon-box"); if (listIcon) listIcon.className = "list-icon-box " + (nowFav ? "list-icon-bookmark" : "list-icon-plus");
        button.disabled = false;
        toast(nowFav ? "Ajouté à ta liste." : "Retiré de ta liste.");
      } catch (e) {
        button.disabled = false;
        toast(e.message);
      }
    };
    loadSimilarTitles(title.id);
  } catch (e) {
    toast(e.message);
  }
}

async function loadTitleEpisodes(title) {
  const section = $("#detailEpisodes");
  if (!section) return;
  try {
    const data = await api("/api/titles/" + encodeURIComponent(title.id) + "/episodes");
    const episodes = Array.isArray(data.episodes) ? data.episodes : [];
    if (!episodes.length) {
      section.hidden = true;
      section.innerHTML = '<h3>Épisodes</h3><p class="modal-lead">Aucun épisode disponible pour le moment.</p>';
      const tab = document.querySelector('.detail-tab[data-detail-tab="episodes"]');
      tab?.remove();
      document.querySelector('.detail-tab[data-detail-tab="synopsis"]')?.click();
      return;
    }
    const seasons = [...new Set(episodes.map(item => Number(item.seasonNumber)))].sort((a,b) => a-b);
    section.innerHTML = '<div class="detail-episodes-heading"><div class="detail-season-picker" id="detailSeasonPicker"><button class="detail-season-trigger" id="detailSeasonTrigger" type="button" aria-expanded="false">Saison ' + seasons[0] + '<span class="detail-season-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg></span></button><div class="detail-season-menu" id="detailSeasonMenu" hidden>' + seasons.map(n => '<button class="detail-season-option" type="button" data-season="' + n + '"' + (n === seasons[0] ? ' aria-current="true"' : '') + '>Saison ' + n + '</button>').join("") + '</div></div></div><div class="detail-episode-list" id="detailEpisodeList"></div>';
    const renderSeason = seasonValue => {
      const season = Number(seasonValue ?? seasons[0]);
      const trigger = $("#detailSeasonTrigger");
      trigger.innerHTML = 'Saison ' + season + '<span class="detail-season-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"></path></svg></span>';
      $("#detailSeasonMenu").hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      $("#detailSeasonMenu").querySelectorAll(".detail-season-option").forEach(option => {
        option.toggleAttribute("aria-current", Number(option.dataset.season) === season);
      });
      const list = episodes.filter(item => Number(item.seasonNumber) === season);
      $("#detailEpisodeList").innerHTML = list.map(item => {
        const thumb = item.thumbnailUrl || title.backdrop || title.poster || "";
        const image = thumb ? '<img class="detail-episode-thumb" src="' + escapeHtml(thumb) + '" alt="" loading="lazy">' : '<span class="detail-episode-thumb episode-thumb-fallback" aria-hidden="true"></span>';
        const description = item.description ? '<p class="detail-episode-description">' + escapeHtml(item.description) + '</p>' : '';
        const name = escapeHtml(item.name);
        const download = item.downloadUrl ? '<a class="detail-episode-download" href="' + escapeHtml(item.downloadUrl) + '" target="_blank" rel="noopener noreferrer" download>Télécharger ↓</a>' : '';
        const episodeMarkup = '<button class="detail-episode-main" type="button" ' + (item.hasVideo ? 'data-play-episode="' + item.id + '"' : 'data-request-episode="' + item.id + '"') + '>' + image + '<span class="detail-episode-copy"><span class="detail-episode-number">S' + String(item.seasonNumber).padStart(2,'0') + ' · E' + String(item.episodeNumber).padStart(2,'0') + '</span><strong>' + name + '</strong>' + description + '</span></button>';
        const playControl = episodeMarkup;
        return '<article class="detail-episode-card">' + playControl + download + '</article>';
      }).join("");
      $("#detailEpisodeList").querySelectorAll("[data-play-episode]").forEach(button => {
        const episode = list.find(item => String(item.id) === button.dataset.playEpisode);
        button.onclick = () => launchPlayback({...title,name:title.name + " · S" + episode.seasonNumber + " E" + episode.episodeNumber + " — " + episode.name},0,episode.id);
      });
      $("#detailEpisodeList").querySelectorAll("[data-request-episode]").forEach(button => {
        button.onclick = () => launchPlayback(title, 0, button.dataset.requestEpisode);
      });
    };
    $("#detailSeasonTrigger").onclick = () => {
      const menu = $("#detailSeasonMenu");
      menu.hidden = !menu.hidden;
      $("#detailSeasonTrigger").setAttribute("aria-expanded", String(!menu.hidden));
    };
    $("#detailSeasonMenu").querySelectorAll(".detail-season-option").forEach(option => {
      option.onclick = () => renderSeason(option.dataset.season);
    });
    renderSeason(seasons[0]);
    const playButton = $("#playTitle");
    if (playButton) {
      const firstEpisode = [...episodes].sort((a, b) => Number(a.seasonNumber) - Number(b.seasonNumber) || Number(a.episodeNumber) - Number(b.episodeNumber))[0];
      playButton.hidden = false;
      playButton.innerHTML = '<span class="button-play-icon" aria-hidden="true"></span>Lire le premier épisode';
      playButton.onclick = () => launchPlayback(title, 0, firstEpisode.id);
    }
  } catch (e) {
    section.hidden = true;
    section.innerHTML = '<h3>Épisodes</h3><p class="form-error">' + escapeHtml(e.message) + '</p>';
    document.querySelector('.detail-tab[data-detail-tab="episodes"]')?.remove();
    document.querySelector('.detail-tab[data-detail-tab="synopsis"]')?.click();
  }
}

async function loadSimilarTitles(id) {
  const selector = '.detail-screen[data-detail-title="' + String(id).replace(/[^0-9]/g, '') + '"]';
  const detailPage = $("#titleDetailPage");
  const findScreen = () => detailPage?.querySelector(selector) || modalContent.querySelector(selector);
  if (!findScreen()) return;
  try {
    const data = await api("/api/titles/" + encodeURIComponent(id) + "/similar");
    const titles = Array.isArray(data.titles) ? data.titles : [];
    const currentScreen = findScreen();
    if (!currentScreen) return;
    if (!titles.length) {
      const emptyPanel = currentScreen.querySelector('[data-detail-panel="similar"]');
      if (emptyPanel) emptyPanel.innerHTML = '<h3>Contenu similaire</h3><p class="detail-description">Aucune suggestion disponible pour le moment.</p>';
      return;
    }
    const section = document.createElement("section");
    section.className = "similar-section detail-tab-panel";
    section.dataset.detailPanel = "similar";
    section.innerHTML = '<h3>Contenu similaire</h3><div class="similar-grid">' + titles.map(card).join("") + '</div>';
    const similarPanel = currentScreen.querySelector('[data-detail-panel="similar"]');
    if (similarPanel) {
      similarPanel.replaceWith(section);
      section.hidden = true;
    } else {
      currentScreen.querySelector(".detail-body")?.appendChild(section);
      section.hidden = true;
    }
    section.querySelectorAll("[data-title]").forEach(item => {
      item.addEventListener("click", () => openTitle(item.dataset.title));
    });
  } catch (e) {
    console.warn("Suggestions similaires indisponibles :", e.message);
  }
}

function updateAccount() {
  const label = $("#accountLabel");
  const avatar = $(".avatar");
  const banner = $("#bannerAccount");
  const guestIcon = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="8" r="3.5" stroke="currentColor" stroke-width="1.7"/><path d="M5 20c.8-3.6 3.2-5.5 7-5.5s6.2 1.9 7 5.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

  if (label) label.textContent = state.user ? (state.activeProfile?.name || "Profils") : "Connexion";
  if (avatar) {
    if (state.user) {
      avatar.textContent = state.activeProfile?.photoUrl ? "" : (state.activeProfile?.avatar || (state.activeProfile?.name || state.user?.name || "S").trim().charAt(0).toUpperCase());
      avatar.style.backgroundImage = state.activeProfile?.photoUrl ? "url('" + state.activeProfile.photoUrl + "')" : "";
      avatar.style.backgroundSize = "cover";
      avatar.style.backgroundPosition = "center";
      avatar.innerHTML = state.activeProfile?.photoUrl ? "" : escapeHtml(avatar.textContent);
    } else {
      avatar.style.backgroundImage = "";
      avatar.innerHTML = guestIcon;
    }
  }

  if (banner) {
    banner.innerHTML = state.user
      ? "Mon espace ↗"
      : "Créer mon compte ↗";
  }
  const menuName = $("#accountMenuName");
  const menuEmail = $("#accountMenuEmail");
  const menu = $("#accountMenu");
  if (menuName) menuName.textContent = state.user ? (state.activeProfile?.name || state.user.name || "Mon compte") : "Bienvenue sur PopCiné";
  if (menuEmail) menuEmail.textContent = state.user ? (state.user.email || "Compte PopCiné") : "Connecte-toi pour accéder à ton espace";
  if (menu) {
    menu.querySelectorAll('[data-account-action="profile"],[data-account-action="profiles"],[data-account-action="settings"]').forEach(item => item.hidden = !state.user);
    const adminItem = menu.querySelector('[data-account-action="admin"]');
    if (adminItem) adminItem.hidden = state.user?.role !== "admin";
    menu.querySelectorAll(".account-menu-auth").forEach(item => item.hidden = Boolean(state.user));
    const logoutItem = menu.querySelector('[data-account-action="logout"]');
    if (logoutItem) logoutItem.hidden = !state.user;
  }
}

// Filtres

document.querySelectorAll("[data-filter]").forEach(button => {
  button.addEventListener("click", () => {
    const currentView = state.view;
    setRoute(currentView === "favorites" ? ROUTES.favorites : ROUTES.catalogue);
    state.filter = button.dataset.filter;
    // Garde l'utilisateur dans Ma liste si le filtre est choisi depuis ses favoris.
    state.view = currentView === "favorites" ? "favorites" : "catalogue";
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
});

// Navigation

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    goToView(button.dataset.view);
    $(".main-nav").classList.remove("open");
  });
});

// Les boutons de l’état vide de Ma liste sont injectés par render(),
// donc leur navigation doit être déléguée au document.
document.addEventListener("click", event => {
  const button = event.target.closest(".favorites-empty-actions [data-view]");
  if (!button) return;
  event.preventDefault();
  goToView(button.dataset.view);
  $(".main-nav")?.classList.remove("open");
});
/* TV en direct : catalogue Fluxora complet, pagination réseau et affichage paginé */
{
 const TV_API="https://fluxora.sbs/api/tv/channels";
 const TV_CACHE_KEY="popcine.fluxora.tv.channels.v2";
 const TV_CACHE_TTL=60*1000;
 const PAGE_SIZE=100;
 let tvChannels=[];
 let tvCategory="france";
 let tvCurrentPage=1;
 let tvLoadPromise=null;
 const page=document.getElementById("tvPage");
 const grid=document.getElementById("tvChannelGrid");
 const search=document.getElementById("tvSearchInput");
 const status=document.getElementById("tvCatalogStatus");
 const empty=document.getElementById("tvCatalogEmpty");
 const pager=document.getElementById("tvCatalogPagination");
 const frenchChannelNames=["tf1","tf1 séries films","france 2","france 3","france 4","france 5","franceinfo","france 24","m6","arte","canal+","cnews","bfmtv","lci","c8","w9","tmc","tfx","nrj 12","gulli","6ter","cstar","lcp","rmc story","rmc découverte","l'équipe","tv5monde"];
 const frenchPopular=["tf1","france 2","france 3","m6","france 5","arte","canal+","bfmtv","cnews","lci","france 24","w9","tmc","c8","tfx","gulli","nrj 12","6ter","rmc story","rmc découverte","france 4","l'équipe","tv5monde","cstar","lcp"];
 const internationalPopular=["bbc one","bbc news","cnn","sky news","al jazeera","fox news","euronews","dw","cnbc","bloomberg","discovery channel","national geographic","nat geo","disney channel","nickelodeon","cartoon network","espn","mtv","cnn international","tv5 monde"];
 function normalizeChannelName(value){return String(value||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("fr").replace(/[^a-z0-9+ ]/g," ").replace(/\s+/g," ").trim();}
 function isFrenchChannel(channel){
  const country=normalizeChannelName(channel.country);
  const name=normalizeChannelName(channel.name).replace(/^fr\s+/,"").trim();
  return country==="fr"||country==="fra"||country==="france"||country.startsWith("france ")||frenchChannelNames.some(item=>name===normalizeChannelName(item)||name.startsWith(normalizeChannelName(item)+" "));
 }
 function popularityRank(channel){
  const name=normalizeChannelName(channel.name);
  const ranking=isFrenchChannel(channel)?frenchPopular:internationalPopular;
  const index=ranking.findIndex(item=>name===normalizeChannelName(item)||name.startsWith(normalizeChannelName(item)+" "));
  return index<0?ranking.length+1:index;
 }
 function safeHttpsUrl(value){
  try{const url=new URL(value);return url.protocol==="https:"?url.href:"";}catch{return "";}
 }
 function cleanChannelName(value){return String(value||"").replace(/^\s*FR\s*-\s*/i,"").trim();}
 function escapeHtml(value){
  return String(value??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
 }
 function getVisibleChannels(){
  const q=(search?.value||"").trim().toLocaleLowerCase("fr");
  return tvChannels.filter(channel=>{
   const categoryMatch=tvCategory==="france"?isFrenchChannel(channel):!isFrenchChannel(channel);
   const text=[channel.name,channel.category,channel.country].filter(Boolean).join(" ").toLocaleLowerCase("fr");
   return categoryMatch&&text.includes(q);
  }).sort((a,b)=>popularityRank(a)-popularityRank(b));
 }
 function renderChannels(){
  if(!grid)return;
  const visible=getVisibleChannels();
  const totalPages=Math.max(1,Math.ceil(visible.length/PAGE_SIZE));
  tvCurrentPage=Math.min(tvCurrentPage,totalPages);
  const first=(tvCurrentPage-1)*PAGE_SIZE;
  grid.innerHTML=visible.slice(first,first+PAGE_SIZE).map(channel=>{
   const slug=String(channel.slug||"");
   const name=cleanChannelName(channel.name||slug||"Chaîne TV");
   return '<button type="button" class="tv-channel-card" data-tv-channel="'+escapeHtml(slug)+'" aria-label="Regarder '+escapeHtml(name)+'">'+
    '<span class="tv-card-art tv-card-art-title"><strong>'+escapeHtml(name)+'</strong><small>TV EN DIRECT</small></span>'+
    '<span class="tv-card-meta"><small>'+escapeHtml(channel.category||channel.country||"Chaîne TV")+'</small><span class="tv-card-live"><i></i> REGARDER</span></span></button>';
  }).join("");
  if(empty)empty.hidden=visible.length!==0;
  if(pager){
   pager.hidden=visible.length===0;
   pager.innerHTML='<button type="button" data-tv-page="prev" '+(tvCurrentPage<=1?'disabled':'')+'>Précédent</button><span>Page '+tvCurrentPage+' sur '+totalPages+' · '+visible.length.toLocaleString("fr-FR")+' chaînes</span><button type="button" data-tv-page="next" '+(tvCurrentPage>=totalPages?'disabled':'')+'>Suivant</button>';
  }
 }
 async function fetchPage(pageNumber){
  const url=TV_API+"?source=welcome&page="+pageNumber+"&per_page="+PAGE_SIZE;
  const response=await fetch(url,{headers:{Accept:"application/json"}});
  if(!response.ok)throw new Error(response.status===429?"Fluxora limite temporairement les requêtes (429). Réessaie dans un instant.":"Le catalogue Fluxora répond avec l’erreur "+response.status+".");
  const payload=await response.json();
  if(!Array.isArray(payload.data))throw new Error("Format du catalogue Fluxora inattendu (liste data absente).");
  return {channels:payload.data.filter(item=>item&&item.slug&&item.name),totalPages:Math.max(1,Number(payload.pagination?.total_pages)||1),total:Number(payload.pagination?.total)||0};
 }
 async function fetchAllChannels(){
  const first=await fetchPage(1);
  const rest=[];
  let cursor=2;
  let completed=1;
  const totalPages=first.totalPages;
  function showProgress(){
   const percent=Math.min(100,Math.floor(completed/totalPages*100));
   if(status){status.classList.add("tv-loading-progress");status.innerHTML='<span class="tv-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span> Chargement de la TV à '+percent+'%…';}
  }
  showProgress();
  async function worker(){
   while(cursor<=totalPages){
    const pageNumber=cursor++;
    const result=await fetchPage(pageNumber);
    rest[pageNumber-2]=result.channels;
    completed++;
    showProgress();
   }
  }
  await Promise.all(Array.from({length:Math.min(6,Math.max(0,totalPages-1))},()=>worker()));
  const allChannels=first.channels.concat(...rest);
  return {channels:allChannels,total:first.total||allChannels.length,pages:totalPages};
 }
async function loadTvChannels(force=false){
  if(!page||!grid)return;
  if(tvChannels.length&&!force){renderChannels();return;}
  if(tvLoadPromise)return tvLoadPromise;
  tvLoadPromise=(async()=>{
   if(status)status.textContent="Connexion au catalogue Fluxora…";
   try{
    if(!force){
     try{
      const cached=JSON.parse(localStorage.getItem(TV_CACHE_KEY)||"null");
      if(cached&&Array.isArray(cached.channels)&&cached.channels.length&&Date.now()-cached.savedAt<TV_CACHE_TTL){
       tvChannels=cached.channels;renderChannels();
       if(status)status.textContent=tvChannels.length.toLocaleString("fr-FR")+" chaînes chargées depuis le cache.";
       return;
      }
     }catch{}
    }
    const result=await fetchAllChannels();
    tvChannels=result.channels;
    if(!tvChannels.length)throw new Error("Fluxora a répondu, mais aucune chaîne n’a été renvoyée.");
    try{localStorage.setItem(TV_CACHE_KEY,JSON.stringify({savedAt:Date.now(),channels:tvChannels}));}catch{}
    tvCurrentPage=1;renderChannels();
    if(status){status.classList.remove("tv-loading-progress");status.textContent=tvChannels.length.toLocaleString("fr-FR")+" chaînes chargées · catalogue complet ("+result.pages+" pages).";}
   }catch(error){
    if(status){status.classList.remove("tv-loading-progress");status.textContent="La TV n’a pas pu se charger. "+(error.message||"Une erreur réseau est survenue.")+" Vérifie ta connexion puis actualise la page.";}
    grid.innerHTML="";
    if(pager)pager.hidden=true;
   }finally{tvLoadPromise=null;}
  })();
  return tvLoadPromise;
 }
 page?.querySelector("#tvFilterRow")?.addEventListener("click",event=>{
  const button=event.target.closest("[data-tv-filter]");
  if(!button)return;
  tvCategory=button.dataset.tvFilter||"all";tvCurrentPage=1;
  page.querySelectorAll("[data-tv-filter]").forEach(item=>item.classList.toggle("active",item===button));
  renderChannels();
 });
 search?.addEventListener("input",()=>{tvCurrentPage=1;renderChannels();});
 pager?.addEventListener("click",event=>{
  const button=event.target.closest("[data-tv-page]");
  if(!button)return;
  if(button.dataset.tvPage==="prev")tvCurrentPage=Math.max(1,tvCurrentPage-1);
  else tvCurrentPage++;
  renderChannels();
  grid.scrollIntoView({behavior:"smooth",block:"start"});
 });
 function closeTvPlayer(){
  const modal=document.getElementById("tvPlayerModal");
  if(!modal)return;
  modal.hidden=true;
  const frame=modal.querySelector("iframe");
  if(frame)frame.src="about:blank";
  document.body.classList.remove("tv-player-open");
 }
 function openTvPlayer(channel){
  const slug=String(channel.slug||"").trim();
  if(!slug)return;
  const embed=safeHttpsUrl(channel.embed_url)||"https://fluxora.sbs/embed/tv/"+encodeURIComponent(slug);
  let modal=document.getElementById("tvPlayerModal");
  if(!modal){
   modal=document.createElement("div");
   modal.id="tvPlayerModal";
   modal.className="tv-player-modal";
   modal.hidden=true;
   modal.innerHTML='<div class="tv-player-backdrop" data-tv-player-close></div><section class="tv-player-dialog" role="dialog" aria-modal="true" aria-label="Lecteur TV"><header class="tv-player-header"><strong id="tvPlayerTitle"></strong><button type="button" class="tv-player-close" data-tv-player-close aria-label="Fermer">×</button></header><div class="tv-player-screen"><iframe title="Lecteur TV officiel" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div></section>';
   document.body.appendChild(modal);
   modal.addEventListener("click",event=>{if(event.target.closest("[data-tv-player-close]"))closeTvPlayer();});
  }
  modal.querySelector("#tvPlayerTitle").textContent=cleanChannelName(channel.name||"TV en direct");
  modal.querySelector("iframe").src=embed;
  modal.hidden=false;
  document.body.classList.add("tv-player-open");
 }
 grid?.addEventListener("click",event=>{
  const card=event.target.closest("[data-tv-channel]");
  if(card){
   const channel=tvChannels.find(item=>String(item.slug)===card.dataset.tvChannel);
   if(channel)openTvPlayer(channel);
  }
 });
 document.addEventListener("keydown",event=>{if(event.key==="Escape")closeTvPlayer();});
 window.loadTvChannels=loadTvChannels;
}


$("#myRequestsButton").addEventListener("click", showMyRequests);
$("#closeMyRequests").addEventListener("click", () => { $("#myRequestsPanel").hidden = true; });
["#requestSearchInput", "#requestSearchMobileInput"].forEach(selector => {
  $(selector)?.addEventListener("input", event => {
    clearTimeout(state.requestSearchTimer);
    const query = event.target.value;
    state.requestSearchTimer = setTimeout(() => searchRequestTitles(query), 320);
  });
});
$("#requestsPage").addEventListener("click", async event => {
  const add = event.target.closest("[data-request-add]");
  const vote = event.target.closest("[data-request-vote]");
  const remove = event.target.closest("[data-request-delete]");
  if (remove) {
    if (state.user?.role !== "admin") return;
    const id = remove.dataset.requestDelete;
    const item = state.requests.find(request => String(request.id) === String(id));
    if (!confirm('Tu es sûr de vouloir supprimer la demande « ' + (item?.name || "ce titre") + ' » ? Cette action est définitive.')) return;
    remove.disabled = true;
    try {
      await api("/api/admin/requests/" + id, { method: "DELETE" });
      await loadRequests();
      toast("Demande supprimée.");
    } catch (e) { toast(e.message); remove.disabled = false; }
    return;
  }
  if (add) {
    if (!state.user) return openAuth("login");
    add.disabled = true; add.textContent = "Envoi...";
    try {
      await api("/api/requests", { method: "POST", body: JSON.stringify({ tmdbId: Number(add.dataset.requestAdd), mediaType: state.requestSearchResults.find(item => String(item.tmdbId) === String(add.dataset.requestAdd))?.mediaType }) });
      toast("Demande envoyée ! Ton vote a été ajouté.");
      $("#requestSearchInput").value = "";
      $("#requestSearchMobileInput").value = "";
      state.requestSearchResults = [];
      await loadRequests();
    } catch (e) { toast(e.message); add.disabled = false; add.textContent = "＋ Demander"; if (e.message.includes("déjà été demandé")) loadRequests(); }
    return;
  }
  if (vote) {
    if (!state.user) return openAuth("login");
    vote.disabled = true;
    try {
      const data = await api("/api/requests/" + vote.dataset.requestVote + "/vote", { method: "POST" });
      const item = state.requests.find(request => String(request.id) === String(vote.dataset.requestVote));
      if (item) { item.votes = data.votes; item.votedByMe = data.voted; }
      renderRequests();
    } catch (e) { toast(e.message); vote.disabled = false; }
  }
});
$("#requestsPage").addEventListener("change", async event => {
  const select = event.target.closest("[data-request-status]");
  if (!select) return;
  try {
    await api("/api/admin/requests/" + select.dataset.requestStatus, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
    const item = state.requests.find(request => String(request.id) === String(select.dataset.requestStatus));
    if (item) item.status = select.value;
    renderRequests();
    toast("Statut de la demande mis à jour.");
  } catch (e) { toast(e.message); }
});

// Recherche

function updateCatalogueSearch(value, source) {
  setRoute(ROUTES.catalogue);
  state.search = value.trim().toLowerCase();
  state.view = "catalogue";
  if (source !== "header") $("#searchInput").value = value;
  if (source !== "mobile") $("#catalogueSearchInput").value = value;
  if (source !== "desktop") $("#desktopCatalogueSearchInput").value = value;
  render();
}

$("#searchInput").addEventListener("input", e => updateCatalogueSearch(e.target.value, "header"));
$("#catalogueSearchInput").addEventListener("input", e => updateCatalogueSearch(e.target.value, "mobile"));
$("#desktopCatalogueSearchInput").addEventListener("input", e => updateCatalogueSearch(e.target.value, "desktop"));

$("#mobileFavoritesButton").onclick = () => loadFavorites();

$("#favoritesSearchInput")?.addEventListener("input", event => {
  state.favoritesSearch = event.target.value;
  if (state.view === "favorites") render();
});
const FAVORITES_SORT_LABELS = {
  "added-desc": "Ajoutés récemment",
  "added-asc": "Ajoutés il y a longtemps",
  "alpha": "Ordre alphabétique",
  "year-desc": "Les plus récents"
};
function updateFavoritesSortMenu(value) {
  state.favoritesSort = value;
  const label = $("#favoritesSortLabel");
  if (label) label.textContent = FAVORITES_SORT_LABELS[value] || FAVORITES_SORT_LABELS["added-desc"];
  $("#favoritesSortOptions")?.querySelectorAll("[data-favorites-sort]").forEach(option => {
    option.setAttribute("aria-selected", String(option.dataset.favoritesSort === state.favoritesSort));
  });
}
$("#favoritesSortTrigger")?.addEventListener("click", () => {
  const menu = $("#favoritesSortOptions");
  const trigger = $("#favoritesSortTrigger");
  if (!menu || !trigger) return;
  const opening = menu.hidden;
  menu.hidden = !opening;
  trigger.setAttribute("aria-expanded", String(opening));
});
$("#favoritesSortOptions")?.addEventListener("click", event => {
  const option = event.target.closest("[data-favorites-sort]");
  if (!option) return;
  updateFavoritesSortMenu(option.dataset.favoritesSort);
  $("#favoritesSortOptions").hidden = true;
  $("#favoritesSortTrigger")?.setAttribute("aria-expanded", "false");
  if (state.view === "favorites") render();
});
document.addEventListener("click", event => {
  if (!event.target.closest("#favoritesSortMenu")) {
    const menu = $("#favoritesSortOptions");
    if (menu) menu.hidden = true;
    $("#favoritesSortTrigger")?.setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    const menu = $("#favoritesSortOptions");
    if (menu) menu.hidden = true;
    $("#favoritesSortTrigger")?.setAttribute("aria-expanded", "false");
  }
});

// Ouverture des fiches

$("#catalogGrid").addEventListener("click", e => {
  const retryCatalog = e.target.closest("[data-catalog-retry]");
  if (retryCatalog) {
    loadTitles();
    return;
  }
  const smartSearch = e.target.closest("[data-smart-search]");
  if (smartSearch) {
    const value = smartSearch.dataset.smartSearch;
    $("#searchInput").value = value;
    $("#catalogueSearchInput").value = value;
    $("#desktopCatalogueSearchInput").value = value;
    updateCatalogueSearch(value, "header");
    return;
  }
  const more = e.target.closest("[data-load-more]");
  if (more) {
    state.visibleLimit += 120;
    render();
    return;
  }
  const item = e.target.closest("[data-title]");

  if (item) {
    openTitle(item.dataset.title);
  }
});

// Compte utilisateur

const accountButton = $("#accountButton");
const accountMenu = $("#accountMenu");
function closeAccountMenu() {
  if (!accountMenu || !accountButton) return;
  accountMenu.hidden = true;
  accountButton.setAttribute("aria-expanded", "false");
}
accountButton.onclick = () => {
  if (!accountMenu) return;
  const willOpen = accountMenu.hidden;
  accountMenu.hidden = !willOpen;
  accountButton.setAttribute("aria-expanded", String(willOpen));
};
accountMenu?.addEventListener("click", event => {
  const logoutItem=event.target.closest('[data-account-action="logout"]');
  if(!logoutItem || logoutItem.hidden) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
  closeAccountMenu();
  const overlay=document.createElement("div");
  overlay.className="session-confirm-overlay";
  overlay.innerHTML='<div class="session-confirm-dialog"><h2>Se déconnecter ?</h2><p>Tu devras te reconnecter pour accéder à ton compte.</p><div class="session-confirm-actions"><button class="button button-secondary" type="button" data-cancel-top-logout>Annuler</button><button class="button button-danger" type="button" data-confirm-top-logout>Déconnecter</button></div></div>';
  document.body.appendChild(overlay);
  overlay.querySelector("[data-cancel-top-logout]").onclick=()=>overlay.remove();
  overlay.querySelector("[data-confirm-top-logout]").onclick=async()=>{
    const button=overlay.querySelector("[data-confirm-top-logout]");
    button.disabled=true;button.textContent="Déconnexion...";
    try{
      await api("/api/auth/logout",{method:"POST"});
      state.user=null;state.profiles=[];state.activeProfile=null;state.favorites=[];state.view="home";
      overlay.remove();updateAccount();closeModal();render();toast("Déconnexion effectuée.");
    }catch(err){button.disabled=false;button.textContent="Déconnecter";toast(err.message||"Impossible de te déconnecter.");}
  };
}, true);
accountMenu?.addEventListener("click", event => {
  const item = event.target.closest("[data-account-action]");
  if (!item || item.hidden) return;
  const action = item.dataset.accountAction;
  closeAccountMenu();
  if (action === "profile") return openProfilePersonalization();
  if (action === "profiles") return openProfiles();
  if (action === "settings") return openAccountSettings();
  if (action === "admin") return openAdminPanel();
  if (action === "login") return openAuth("login");
  if (action === "register") return openAuth("register");
  if (action === "logout") {
    const overlay=document.createElement("div");
    overlay.className="session-confirm-overlay";
    overlay.innerHTML='<div class="session-confirm-dialog"><h2>Se déconnecter ?</h2><p>Tu devras te reconnecter pour accéder à ton compte.</p><div class="session-confirm-actions"><button class="button button-secondary" type="button" data-cancel-top-logout>Annuler</button><button class="button button-danger" type="button" data-confirm-top-logout>Déconnecter</button></div></div>';
    document.body.appendChild(overlay);
    overlay.querySelector("[data-cancel-top-logout]").onclick=()=>overlay.remove();
    overlay.querySelector("[data-confirm-top-logout]").onclick=async()=>{
      const button=overlay.querySelector("[data-confirm-top-logout]");
      button.disabled=true;button.textContent="Déconnexion...";
      try{
        await api("/api/auth/logout",{method:"POST"});
        state.user=null;state.profiles=[];state.activeProfile=null;state.favorites=[];state.view="home";
        overlay.remove();updateAccount();closeModal();render();toast("Déconnexion effectuée.");
      }catch(err){button.disabled=false;button.textContent="Déconnecter";toast(err.message||"Impossible de te déconnecter.");}
    };
    return;
  }
});
document.addEventListener("click", event => {
  if (!event.target.closest(".account-menu-wrap")) closeAccountMenu();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeAccountMenu();
});

if ($("#bannerAccount")) $("#bannerAccount").onclick = () => {
  if (state.user) {
    loadFavorites();
  } else {
    openAuth("register");
  }
};

// Boutons de la page d'accueil

$("#heroExplore").onclick = () => {
  const id = $("#hero")?.dataset.featuredTitle;
  if (id) openTitle(id);
  else goToView("catalogue");
};
$("#heroInfo").onclick = async () => {
  const id = $("#hero")?.dataset.featuredTitle;
  if (!id) return goToView("catalogue");
  if (!state.user) return openAuth("login");
  const button = $("#heroInfo");
  button.disabled = true;
  try {
    await api("/api/favorites/" + encodeURIComponent(id), { method: "POST" });
    await refreshFavorites();
    render();
    toast("Ajouté à ta liste !");
  } catch (e) {
    if (/déjà|existe/i.test(e.message)) toast("Ce contenu est déjà dans ta liste.");
    else toast(e.message);
  } finally {
    button.disabled = false;
  }
};

// Réinitialisation de la recherche et des filtres

$("#clearFilter").onclick = () => {
  state.filter = "all";
  state.search = "";

  $("#searchInput").value = "";
  $("#catalogueSearchInput").value = "";
      $("#desktopCatalogueSearchInput").value = "";

  render();
};

// Fermeture des fenêtres

$("#modalClose").onclick = closeModal;

backdrop.addEventListener("click", e => {
  if (e.target === backdrop) {
    closeModal();
  }
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    closeModal();
  }
});

// Accès à l'espace depuis le pied de page
$("#footerSpaceButton").onclick = () => goToView("space");

// Déconnexion

modalContent.addEventListener("click", e => {
  const adminEntry = e.target.closest("#spaceAdmin, #personalAdmin");
  if (!adminEntry) return;
  e.preventDefault();
  openAdminPanel();
});

modalContent.addEventListener("click", async e => {
  if (e.target.id !== "logoutButton") return;

  const button = e.target;
  button.disabled = true;
  button.textContent = "Déconnexion...";

  try {
    await api("/api/auth/logout", {
      method: "POST"
    });

    state.user = null;
    state.profiles = [];
    state.activeProfile = null;
    state.favorites = [];
    state.view = "home";

    updateAccount();
    closeModal();
    render();

    toast("Déconnexion effectuée.");

  } catch (err) {
    button.disabled = false;
    button.textContent = "Se déconnecter";
    toast(err.message);
  }
});

// Initialisation


async function openLifetimeAccess() {
  let quote=null; try { quote=await api("/api/access/quote"); } catch {}
  const amount=quote?Number(quote.amount).toFixed(8):"";
  const wallet="LUtbSCLVSNxxj39yAY1ahGqCcy2zLQJAbt";
  const paypalUrl="https://paypal.me/MazuuBS/4.99EUR";
  showModal('<div class="profile-screen" id="lifetimeAccessScreen"><p class="section-overline">POPCINÉ · ACCÈS À VIE</p><h2>Débloque tout <span>PopCiné.</span></h2><p class="modal-lead">Paiement unique de 4,99 €, sans abonnement. Ton accès sera activé après vérification du paiement.</p><h3>Choisis ton moyen de paiement</h3><button type="button" id="choosePaypal" class="button button-primary form-submit">Payer avec PayPal · 4,99 €</button><button type="button" id="chooseLtc" class="button button-glass form-submit">Payer avec Litecoin (LTC)</button><p id="accessRequestStatus" class="modal-lead" aria-live="polite"></p><button type="button" id="accessLater" class="text-button access-later">Plus tard</button></div>');
  const screen=$("#lifetimeAccessScreen");
  function addLaterButton(){
    if(!screen.querySelector("#accessLater")){
      const later=document.createElement("button");
      later.type="button";
      later.id="accessLater";
      later.className="text-button access-later";
      later.textContent="Plus tard";
      later.addEventListener("click",closeModal);
      screen.appendChild(later);
    }
  }
  screen.querySelector("#accessLater").addEventListener("click",closeModal);
  function showChoices(){screen.innerHTML='<p class="section-overline">POPCINÉ · ACCÈS À VIE</p><h2>Débloque tout <span>PopCiné.</span></h2><p class="modal-lead">Paiement unique de 4,99 €, sans abonnement. Ton accès sera activé après vérification du paiement.</p><h3>Choisis ton moyen de paiement</h3><button type="button" id="choosePaypal" class="button button-primary form-submit">Payer avec PayPal · 4,99 €</button><button type="button" id="chooseLtc" class="button button-glass form-submit">Payer avec Litecoin (LTC)</button><p id="accessRequestStatus" class="modal-lead" aria-live="polite"></p>';addLaterButton();$("#choosePaypal").onclick=showPaypal;$("#chooseLtc").onclick=showLtc;}
  function showPaypal(){screen.innerHTML='<p class="section-overline">PAIEMENT PAYPAL</p><h2>PayPal · 4,99 €</h2><p>Entre l’e-mail ou le nom d’utilisateur du compte PayPal avec lequel tu vas payer.</p><form id="paypalAccessForm"><label class="form-field"><span>E-mail ou nom d’utilisateur PayPal</span><input name="reference" required maxlength="500" autocomplete="email" placeholder="ex. nom@email.com ou @pseudo"></label><button class="button button-primary form-submit">Continuer vers PayPal · 4,99 € ↗</button></form><p class="modal-lead">Tu seras ensuite redirigé vers PayPal pour effectuer le paiement. </p><p id="accessRequestStatus" class="modal-lead" aria-live="polite"></p><button type="button" id="accessBack" class="button button-glass form-submit">← Retour</button>';$("#accessBack").onclick=showChoices;$("#paypalAccessForm").onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;const button=form.querySelector("button");button.disabled=true;button.textContent="Préparation…";try{const payload={method:"paypal",reference:new FormData(form).get("reference").trim()};await api("/api/access/requests",{method:"POST",body:JSON.stringify(payload)});window.location.href=paypalUrl;}catch(err){$("#accessRequestStatus").textContent=err.message;button.disabled=false;button.textContent="Continuer vers PayPal · 4,99 € ↗";}};}
  function showLtc(){screen.innerHTML='<p class="section-overline">PAIEMENT LITECOIN</p><h2>Litecoin · 4,99 €</h2><p>Montant à régler :</p><p><strong>4,99 €</strong></p><p>Envoie le paiement à cette adresse Litecoin :</p><code id="ltcWalletAddress" style="display:inline-block;max-width:100%;box-sizing:border-box;padding:12px 14px;margin:8px 0;background:rgba(127,127,127,.14);border:1px solid rgba(127,127,127,.35);border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;line-height:1.6;overflow-wrap:anywhere;user-select:text">'+wallet+'</code><button type="button" id="ltcWalletCopy" class="button button-glass" style="display:flex!important;width:max-content!important;min-width:0!important;max-width:max-content;flex:0 0 auto;align-self:center;white-space:nowrap;min-height:30px;padding:5px 8px;margin:4px auto;font-size:13px;line-height:1.2">Copier l’adresse</button><p id="ltcCopyStatus" class="modal-lead" aria-live="polite"></p><p id="ltcPaymentInstruction" class="modal-lead">Après ton paiement, clique sur le bouton ci-dessous pour renseigner la référence de ta transaction.</p><button type="button" id="ltcPaidButton" class="button button-primary form-submit" '+(amount?'':'disabled')+'>J\'ai payé</button><p id="accessRequestStatus" class="modal-lead" aria-live="polite">'+(amount?'':'Cours Litecoin momentanément indisponible. Réessaie dans quelques instants.')+'</p><button type="button" id="accessBack" class="button button-glass form-submit">← Retour</button>';$("#accessBack").onclick=showChoices;$("#ltcWalletCopy").onclick=async()=>{const status=$("#ltcCopyStatus");try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(wallet);}else{const field=document.createElement("textarea");field.value=wallet;field.style.position="fixed";field.style.opacity="0";document.body.appendChild(field);field.select();const copied=document.execCommand("copy");field.remove();if(!copied)throw new Error("Copie impossible");}status.textContent="Adresse Litecoin copiée !";}catch{status.textContent="La copie automatique a échoué. Maintiens l’adresse appuyée pour la copier.";}};$("#ltcPaidButton").onclick=()=>{screen.innerHTML='<p class="section-overline">CONFIRMATION DU PAIEMENT</p><h2>Référence de transaction</h2><p>Colle le TXID de ton paiement Litecoin pour que je puisse vérifier la transaction.</p><form id="ltcAccessForm"><input type="hidden" name="ltcAmount" value="'+amount+'"><label class="form-field"><span>TXID de la transaction</span><input name="reference" required minlength="64" maxlength="64" pattern="[a-fA-F0-9]{64}" title="Le TXID Litecoin doit contenir exactement 64 caractères hexadécimaux." placeholder="Colle le TXID Litecoin ici"></label><button class="button button-primary form-submit">Vérifier ma transaction</button></form><p id="accessRequestStatus" class="modal-lead" aria-live="polite"></p><button type="button" id="accessBack" class="button button-glass form-submit">← Retour</button>';$("#accessBack").onclick=showLtc;$("#ltcAccessForm").onsubmit=async e=>{e.preventDefault();const form=e.currentTarget;const button=form.querySelector("button");button.disabled=true;button.textContent="Envoi pour vérification…";const payload=Object.fromEntries(new FormData(form).entries());payload.method="ltc";payload.ltcAmount=Number(payload.ltcAmount);try{await api("/api/access/requests",{method:"POST",body:JSON.stringify(payload)});$("#accessRequestStatus").textContent="Demande envoyée. Elle sera vérifiée avant l’activation de ton accès.";form.reset();}catch(err){$("#accessRequestStatus").textContent=err.message;button.disabled=false;button.textContent="Vérifier ma transaction";}};};}
  $("#choosePaypal").onclick=showPaypal;
  $("#chooseLtc").onclick=showLtc;
}
async function checkLifetimeAccess(){if(!state.user)return false;try{const d=await api("/api/access/status");if(d.isAdmin||d.hasAccess)return true;openLifetimeAccess();return false;}catch{return false;}}


let shortsFeedLoaded = false;
let shortsLoadPromise = null;
let shortsVideoCache = [];
window.shortsAudioEnabled=true;try{localStorage.setItem("popcine.shorts.audio.v1","on");}catch{}
function saveShortsAudioPreference(enabled){window.shortsAudioEnabled=Boolean(enabled);try{localStorage.setItem("popcine.shorts.audio.v1",enabled?"on":"off");}catch{}}
function shortsSharedId(){const match=window.location.pathname.match(/^\/shorts\/(\d+)\/?$/);return match?Number(match[1]):null;}
function shortsOwner(){return String(state.user?.email||"").toLowerCase()==="mazuu.bs@gmail.com";}
const SHORTS_POSITION_KEY="popcine.shorts.resume.v1";
function saveShortsPosition(){
  const feed=$("#shortsFeed");if(!feed)return;
  const cards=[...feed.querySelectorAll(".shorts-video-card")];if(!cards.length)return;
  const feedTop=feed.getBoundingClientRect().top;let active=cards[0],distance=Infinity;
  for(const card of cards){const d=Math.abs(card.getBoundingClientRect().top-feedTop);if(d<distance){distance=d;active=card;}}
  const cardTop=active.getBoundingClientRect().top-feedTop+feed.scrollTop;
  try{localStorage.setItem(SHORTS_POSITION_KEY,JSON.stringify({id:String(active.dataset.shortsCard),offset:Math.max(0,feed.scrollTop-cardTop)}));}catch{}
}
function restoreShortsPosition(feed,focusId){
  let saved=null;try{saved=JSON.parse(localStorage.getItem(SHORTS_POSITION_KEY)||"null");}catch{}
  const id=focusId||saved?.id;if(!id)return;
  const target=feed.querySelector('[data-shorts-card="'+String(id).replace(/[^0-9]/g,"")+'"]');if(!target)return;
  const top=target.getBoundingClientRect().top-feed.getBoundingClientRect().top+feed.scrollTop;
  feed.scrollTo({top:top+(focusId?0:Number(saved?.offset)||0),behavior:"auto"});
}
window.addEventListener("pagehide",saveShortsPosition);
document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")saveShortsPosition();});

async function shortsLikeFromGesture(card){
  const id=card?.dataset.shortsCard;
  if(!id)return;
  if(!state.user){toast("Connecte-toi pour liker une vidéo.");return;}
  const like=card.querySelector('[data-shorts-like="'+id+'"]');
  if(!like||like.disabled)return;
  like.disabled=true;
  try{
    const response=await fetch("/api/shorts/"+id+"/like",{method:"POST",credentials:"same-origin"});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(payload.error||"Like impossible.");
    like.classList.toggle("is-liked",payload.liked);like.setAttribute("aria-pressed",String(payload.liked));
    const count=like.querySelector("b");if(count)count.textContent=shortsFormatCount(payload.likes_count);
    const video=shortsVideoCache.find(item=>String(item.id)===String(id));if(video){video.liked=payload.liked;video.likes_count=payload.likes_count;}
  }catch(error){toast(error.message||"Like impossible.");}finally{like.disabled=false;}
}

function shortsFormatCount(value){return Number(value||0).toLocaleString("fr-FR");}
async function loadShortsFeed(force=false){
  const feed=$("#shortsFeed"),publish=$("#shortsPublishPanel"),toggle=$("#shortsPublishToggle");
  if(!feed)return;
  if(!feed.dataset.resumePositionBound){feed.addEventListener("scroll",saveShortsPosition,{passive:true});feed.dataset.resumePositionBound="true";}
  if(window.matchMedia("(max-width:650px)").matches){
    document.body.classList.add("shorts-header-hidden");
    if(!feed.dataset.headerDirectionBound){
      let previousTop=feed.scrollTop;
      feed.addEventListener("scroll",()=>{
        const currentTop=feed.scrollTop,delta=currentTop-previousTop;
        if(Math.abs(delta)>5){document.body.classList.toggle("shorts-header-hidden",delta>0);previousTop=currentTop;}
      },{passive:true});
      feed.dataset.headerDirectionBound="true";
    }
  }else document.body.classList.remove("shorts-header-hidden");
  if(toggle)toggle.hidden=!shortsOwner();
  if(publish)publish.hidden=true;
  if(shortsLoadPromise&&!force)return shortsLoadPromise;
  if(!force&&shortsFeedLoaded)return;
  feed.innerHTML='<div class="shorts-feed-loading">Chargement des Shorts…</div>';
  shortsLoadPromise=(async()=>{
    try{
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),15000);
      let response;
      try{response=await fetch("/api/shorts"+(shortsSharedId()?"?focus="+shortsSharedId():""),{credentials:"same-origin",signal:controller.signal});}
      finally{clearTimeout(timeout);}
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Impossible de charger Shorts.");
      const videos=Array.isArray(payload.videos)?payload.videos.slice().reverse():[];
      shortsVideoCache=videos;
      if(!videos.length){feed.innerHTML='<div class="shorts-feed-empty"><strong>Pas encore de Shorts</strong><span>Les extraits publiés apparaîtront ici.</span></div>';shortsFeedLoaded=true;return;}
      const endCards=videos.filter(video=>video.category==="none"&&String(video.media_type||"").startsWith("image/"));const regularVideos=videos.filter(video=>!endCards.includes(video));
       feed.innerHTML=regularVideos.map(video=>{
        const id=Number(video.id),title=escapeHtml(video.title||"Extrait"),caption=escapeHtml(video.caption||""),src=escapeHtml(video.video_url||""),poster=escapeHtml(video.poster_url||"");
        const category=video.category==="none"?"":escapeHtml(({film:"Film",serie:"Série",anime:"Anime",dessin:"Dessin animé",kdrama:"K-Drama"})[video.category]||"Extrait");
        return '<article class="shorts-video-card" data-shorts-card="'+id+'"><div class="shorts-video-stage">'+(String(video.media_type||"").startsWith("image/")?'<img class="shorts-image" src="'+src+'" alt="'+title+'" loading="lazy">':'<video class="shorts-video" src="'+src+'" '+(poster?'poster="'+poster+'"':'')+' playsinline autoplay muted loop preload="metadata" controlsList="nodownload noplaybackrate" disablepictureinpicture></video>')+'<button type="button" class="shorts-sound-toggle" aria-label="Activer le son" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="m16 9 5 6m0-6-5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button><div class="shorts-video-label">'+(category?'<span>'+category+'</span>':'')+'<strong>'+title+'</strong></div><div class="shorts-video-error" hidden>Cette vidéo ne peut pas être lue.</div><div class="shorts-social-rail" aria-label="Actions Shorts"><button type="button" class="shorts-rail-action shorts-action'+(video.liked?' is-liked':'')+'" data-shorts-like="'+id+'" aria-pressed="'+(video.liked?'true':'false')+'" aria-label="J’aime"><span aria-hidden="true" class="shorts-icon-like"><svg viewBox="0 0 24 24"><path d="M20.8 4.8a5.5 5.5 0 0 0-7.8 0L12 5.9l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.3 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/></svg></span><b>'+shortsFormatCount(video.likes_count)+'</b></button><button type="button" class="shorts-rail-action" data-shorts-comments="'+id+'" aria-label="Commentaires"><span aria-hidden="true" class="shorts-icon-comments"><svg viewBox="0 0 36 45"><path d="M18 2C8.6 2 1 8.8 1 17.2S8.6 32.4 18 32.4c2.1 0 4.1-.35 5.9-1.05L34 39V17.2C34 8.8 27.4 2 18 2Z" fill="#eee"/><circle cx="11" cy="17" r="2.6" fill="#555"/><circle cx="18" cy="17" r="2.6" fill="#555"/><circle cx="25" cy="17" r="2.6" fill="#555"/></svg></span><b>'+shortsFormatCount(video.comments_count)+'</b></button><button type="button" class="shorts-rail-action'+(video.favorited?' is-favorited':'')+'" data-shorts-favorite="'+id+'" aria-pressed="'+(video.favorited?'true':'false')+'" aria-label="Ajouter aux favoris"><span aria-hidden="true" class="shorts-icon-favorite"><svg viewBox="0 0 100 100"><path d="M18 8H82Q90 8 90 18V91L50 58 10 91V18Q10 8 18 8Z" fill="#fff" stroke="none"/></svg></span><b>'+shortsFormatCount(video.favorites_count)+'</b></button><button type="button" class="shorts-rail-action" data-shorts-share="'+id+'" aria-label="Partager"><span aria-hidden="true" class="shorts-icon-share"><svg viewBox="0 0 100 100"><path d="M58 8 94 44 58 80V59C31 59 17 70 7 92 7 54 25 33 58 33Z" fill="#fff"/></svg></span><b>'+shortsFormatCount(video.shares_count)+'</b></button></div><div class="shorts-progress"><i data-shorts-progress="'+id+'"></i></div></div><div class="shorts-video-info"><div class="shorts-video-copy"><strong>'+title+'</strong>'+(caption?'<p>'+caption+'</p>':'')+'</div>'+(shortsOwner()?'<div class="shorts-video-actions"><div class="shorts-admin-actions"><button type="button" data-shorts-edit="'+id+'">Modifier</button><button type="button" class="is-danger" data-shorts-delete="'+id+'">Supprimer</button></div></div>':'')+'</div><section class="shorts-comments" data-shorts-comments-panel="'+id+'" role="dialog" aria-modal="true" aria-label="Commentaires" hidden><div class="shorts-comments-backdrop" data-shorts-comments-close="'+id+'"></div><div class="shorts-comments-sheet"><header class="shorts-comments-header"><strong><span data-shorts-comments-count="'+id+'">'+shortsFormatCount(video.comments_count)+'</span> commentaires</strong><button type="button" data-shorts-comments-close="'+id+'" aria-label="Fermer les commentaires">×</button></header><div class="shorts-comments-list" data-shorts-comments-list="'+id+'"><p>Chargement des commentaires…</p></div><div class="shorts-comment-quick-reactions" aria-label="Réactions rapides"><button type="button" data-shorts-comment-emoji="😀">😀</button><button type="button" data-shorts-comment-emoji="🥰">🥰</button><button type="button" data-shorts-comment-emoji="😂">😂</button><button type="button" data-shorts-comment-emoji="😮">😮</button><button type="button" data-shorts-comment-emoji="😏">😏</button><button type="button" data-shorts-comment-emoji="🤩">🤩</button><button type="button" data-shorts-comment-emoji="🥺">🥺</button></div><form class="shorts-comment-form" data-shorts-comment-form="'+id+'"><span class="shorts-comment-user-avatar">'+escapeHtml(String(state.user?.name||"M").trim().charAt(0).toUpperCase())+'</span><input name="body" maxlength="800" required placeholder="Ajouter un commentaire…" aria-label="Ajouter un commentaire"><button type="submit" aria-label="Envoyer le commentaire">➤</button></form><p class="shorts-comment-status" data-shorts-comment-status="'+id+'" role="status"></p></div></section></article>';
      }).join("")+endCards.map(video=>{const id=Number(video.id);return '<article class="shorts-video-card shorts-end-card" data-shorts-card="'+id+'"><div class="shorts-video-stage"><img class="shorts-image" src="'+escapeHtml(video.video_url||"")+'" alt="'+escapeHtml(video.title||"Vous avez tout regardé")+'" loading="lazy"><div class="shorts-end-card-message"><strong>'+escapeHtml(video.title||"Vous avez tout regardé")+"</strong>"+(video.caption?'<span>'+escapeHtml(video.caption)+'</span>':"")+"</div></div>"+(shortsOwner()?'<div class="shorts-video-info"><div class="shorts-video-actions"><div class="shorts-admin-actions"><button type="button" class="is-danger" data-shorts-delete="'+id+'">Supprimer l’image</button></div></div></div>':"")+"</article>";}).join("");;
      feed.querySelectorAll(".shorts-video").forEach(video=>{video.controls=false;video.setAttribute("controlsList","nodownload noplaybackrate");video.setAttribute("disablepictureinpicture","");video.addEventListener("contextmenu",event=>event.preventDefault());const stage=video.closest(".shorts-video-stage");const soundButton=stage?.querySelector(".shorts-sound-toggle");video.muted=false;video.defaultMuted=false;video.volume=1;video.dataset.userPaused="false";stage?.classList.remove("is-paused");const markShortsVideoRatio=()=>{const ratio=video.videoWidth>0?video.videoWidth/video.videoHeight:1;video.classList.toggle("is-portrait-video",ratio>0&&ratio<1);video.classList.toggle("is-extra-tall-video",ratio>0&&ratio<0.52);};video.addEventListener("loadedmetadata",markShortsVideoRatio);markShortsVideoRatio();const updateSoundButton=()=>{if(soundButton)soundButton.style.display="none";};video.addEventListener("volumechange",updateSoundButton);updateSoundButton();soundButton?.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();const activating=video.muted||video.volume===0;if(activating)feed.querySelectorAll(".shorts-video").forEach(other=>{if(other!==video){other.muted=true;other.defaultMuted=true;}});video.muted=activating;saveShortsAudioPreference(!video.muted);if(!video.muted)video.volume=1;video.defaultMuted=video.muted;if(!video.muted){video.dataset.userPaused="false";video.play().catch(()=>{});}updateSoundButton();});video.addEventListener("pause",()=>{if(video.dataset.userPaused==="true")stage?.classList.add("is-paused");else stage?.classList.remove("is-paused");});video.addEventListener("play",()=>{video.dataset.userPaused="false";stage?.classList.remove("is-paused","is-buffering");});video.addEventListener("waiting",()=>{stage?.classList.add("is-buffering");stage?.classList.remove("is-paused");});video.addEventListener("stalled",()=>{stage?.classList.add("is-buffering");stage?.classList.remove("is-paused");});video.addEventListener("playing",()=>stage?.classList.remove("is-buffering","is-paused"));video.addEventListener("canplay",()=>{stage?.classList.remove("is-buffering");if(video.dataset.userPaused!=="true")video.play().catch(()=>{});});});
      feed.querySelectorAll(".shorts-video").forEach(video=>video.addEventListener("timeupdate",()=>{const bar=video.closest(".shorts-video-stage")?.querySelector("[data-shorts-progress]");if(bar&&video.duration>0)bar.style.width=(video.currentTime/video.duration*100)+"%";}));
      feed.querySelectorAll(".shorts-video-card").forEach(card=>{
        const video=shortsVideoCache.find(item=>String(item.id)===card.dataset.shortsCard);
        const raw=String(video?.video_url||"");
        let videoId="";
        try{
          const url=new URL(raw);
          if(url.hostname==="tiktok.com"||url.hostname.endsWith(".tiktok.com")){
            const parts=url.pathname.split("/").filter(Boolean);
            const marker=parts.indexOf("video")>=0?"video":parts.indexOf("v1")>=0?"v1":"";
            const markerIndex=marker?parts.indexOf(marker):-1;
            const candidate=markerIndex>=0?parts[markerIndex+1]:"";
            if(/^\d+$/.test(candidate))videoId=candidate;
          }
        }catch{}
        if(!videoId)return;
        const stage=card.querySelector(".shorts-video-stage");
        const oldVideo=stage?.querySelector("video.shorts-video");
        if(!stage||!oldVideo)return;
        const frame=document.createElement("iframe");
        frame.className="shorts-video shorts-tiktok-player";
        frame.src="https://www.tiktok.com/player/v1/"+videoId+"?autoplay=1&loop=1";
        frame.title="Vidéo TikTok intégrée";
        frame.setAttribute("allow","autoplay; encrypted-media; fullscreen; picture-in-picture");
        frame.setAttribute("allowfullscreen","");
        frame.setAttribute("loading","lazy");
        oldVideo.replaceWith(frame);
      });
      if(window.shortsVideoObserver)window.shortsVideoObserver.disconnect();
      if("IntersectionObserver" in window){
        window.shortsVideoObserver=new IntersectionObserver(entries=>entries.forEach(entry=>{const video=entry.target;const stage=video.closest(".shorts-video-stage");if(entry.isIntersecting&&entry.intersectionRatio>=0.6){document.querySelectorAll("#shortsPage .shorts-video").forEach(other=>{if(other!==video){other.muted=true;other.defaultMuted=true;other.dataset.userPaused="true";other.pause();}});video.dataset.userPaused="false";video.muted=false;video.defaultMuted=false;video.volume=1;video.play().catch(()=>{video.muted=true;video.defaultMuted=true;video.play().catch(()=>{});});}else if(entry.intersectionRatio<0.6){video.dataset.userPaused="true";video.pause();}}),{root:feed,threshold:[0,0.6,1]});
        feed.querySelectorAll("video.shorts-video").forEach(video=>window.shortsVideoObserver.observe(video));
      }
      shortsFeedLoaded=true;
      const focusId=shortsSharedId();
      restoreShortsPosition(feed,focusId);
    }catch(error){const message=error.name==="AbortError"?"Le chargement prend trop de temps. Vérifie ta connexion puis réessaie.":(error.message||"Vérifie ta connexion puis actualise.");feed.innerHTML='<div class="shorts-feed-empty"><strong>Shorts ne peut pas se charger</strong><span>'+escapeHtml(message)+'</span><button type="button" data-shorts-refresh>Réessayer</button></div>';shortsFeedLoaded=false;}
  })();
  try{await shortsLoadPromise;}finally{shortsLoadPromise=null;}
}
// Premier appui utilisateur : active le son (autoplay démarre muet pour respecter les navigateurs).
// Shorts: tap/clic = pause/reprise, double tap/clic = like.
{
  let singleTapTimer=null,lastTap=0,lastX=0,lastY=0,lastCard=null,lastTouchAt=0,touchStartX=0,touchStartY=0,touchStartCard=null;document.addEventListener("touchstart",event=>{const stage=event.target.closest("#shortsPage .shorts-video-stage");if(!stage||!event.touches?.length)return;touchStartX=event.touches[0].clientX;touchStartY=event.touches[0].clientY;touchStartCard=stage.closest(".shorts-video-card");},{passive:true});
  const getShortsVideo=event=>{
    const stage=event.target.closest("#shortsPage .shorts-video-stage");
    if(!stage||event.target.closest(".shorts-social-rail")||event.target.closest(".shorts-sound-toggle"))return null;
    return stage.querySelector("video.shorts-video");
  };
  const muteOtherShortsVideos=video=>document.querySelectorAll("#shortsPage .shorts-video").forEach(other=>{if(other!==video){other.muted=true;other.defaultMuted=true;}});
  const enableShortsAudio=video=>{
    if(!video)return false;
    const wasMuted=video.muted;
    saveShortsAudioPreference(true);
    muteOtherShortsVideos(video);
    video.muted=false;video.defaultMuted=false;video.volume=1;
    if(wasMuted)video.play().catch(()=>{});
    return wasMuted;
  };
  const toggleVideo=video=>{
    if(!video)return;
    window.shortsAudioEnabled=true;
    muteOtherShortsVideos(video);
    video.muted=false;video.defaultMuted=false;video.volume=1;
    if(video.paused){video.dataset.userPaused="false";video.play().catch(()=>{});}else{video.dataset.userPaused="true";video.pause();}
  };
  const likeVideo=video=>{
    if(!video)return;
    const card=video.closest(".shorts-video-card");
    shortsLikeFromGesture(card);
  };
  document.addEventListener("click",event=>{
    const video=getShortsVideo(event);
    if(!video||Date.now()-lastTouchAt<750)return;
    const wasMuted=enableShortsAudio(video);
    if(event.detail>=2){
      if(singleTapTimer){clearTimeout(singleTapTimer);singleTapTimer=null;}
      event.preventDefault();return;
    }
    if(event.detail===1){
      if(singleTapTimer)clearTimeout(singleTapTimer);
      if(wasMuted){singleTapTimer=null;return;}
      singleTapTimer=setTimeout(()=>{singleTapTimer=null;toggleVideo(video);},260);
    }
  });
  document.addEventListener("dblclick",event=>{
    const video=getShortsVideo(event);
    if(!video)return;
    event.preventDefault();if(singleTapTimer){clearTimeout(singleTapTimer);singleTapTimer=null;}likeVideo(video);
  });
  document.addEventListener("touchend",event=>{
    const video=getShortsVideo(event);
    if(!video||!event.changedTouches?.length)return;
    const touch=event.changedTouches[0],now=Date.now(),card=video.closest(".shorts-video-card");
    lastTouchAt=now;
    if(card===touchStartCard&&(Math.abs(touch.clientY-touchStartY)>35||Math.abs(touch.clientX-touchStartX)>35)){if(singleTapTimer){clearTimeout(singleTapTimer);singleTapTimer=null;}lastTap=0;return;}
    const wasMuted=enableShortsAudio(video);
    const isDouble=lastTap&&now-lastTap<320&&Math.abs(touch.clientX-lastX)<45&&Math.abs(touch.clientY-lastY)<45&&card===lastCard;
    lastTap=now;lastX=touch.clientX;lastY=touch.clientY;lastCard=card;
    if(isDouble){
      lastTap=0;if(singleTapTimer){clearTimeout(singleTapTimer);singleTapTimer=null;}
      event.preventDefault();likeVideo(video);
    }else{
      if(singleTapTimer)clearTimeout(singleTapTimer);
      if(wasMuted){singleTapTimer=null;return;}
      singleTapTimer=setTimeout(()=>{singleTapTimer=null;toggleVideo(video);},280);
    }
  },{passive:false});
}
// Geste vertical explicite pour faire défiler les Shorts sur mobile, même si le lecteur vidéo capte le swipe.
{
  let shortsSwipeStart = null;
  document.addEventListener("touchstart", event => {
    const stage = event.target.closest("#shortsPage .shorts-video-stage");
    if (!stage || !event.touches?.length) return;
    shortsSwipeStart = { y: event.touches[0].clientY, card: stage.closest(".shorts-video-card"), feed: stage.closest(".shorts-feed") };
  }, { passive: true });
  document.addEventListener("touchend", event => {
    if (!shortsSwipeStart || !event.changedTouches?.length) return;
    const start = shortsSwipeStart; shortsSwipeStart = null;
    const delta = start.y - event.changedTouches[0].clientY;
    if (Math.abs(delta) < 45 || !start.card || !start.feed) return;
    const cards = [...start.feed.querySelectorAll(".shorts-video-card")];
    const index = cards.indexOf(start.card);
    const next = cards[index + (delta > 0 ? 1 : -1)];
    if (!next) return;
    const top = next.getBoundingClientRect().top - start.feed.getBoundingClientRect().top + start.feed.scrollTop;
    start.feed.scrollTo({ top, behavior: "auto" });
  }, { passive: true });
}
window.loadShortsFeed=loadShortsFeed;
document.addEventListener("click",async event=>{
  const refresh=event.target.closest("[data-shorts-refresh]");
  if(refresh){loadShortsFeed(true);return;}
  const publishToggle=event.target.closest("#shortsPublishToggle");
  if(publishToggle){
    if(!shortsOwner())return;
    const panel=$("#shortsPublishPanel");
    if(!panel)return;
    panel.hidden=!panel.hidden;
    publishToggle.textContent=panel.hidden?"＋ Publier un Short":"✕ Fermer";
    if(!panel.hidden)panel.scrollIntoView({behavior:"smooth",block:"start"});
    return;
  }
  const edit=event.target.closest("[data-shorts-edit]");
  if(edit){
    if(!shortsOwner())return;
    const video=shortsVideoCache.find(item=>String(item.id)===edit.dataset.shortsEdit);
    const form=$("#shortsPublishForm"),panel=$("#shortsPublishPanel"),status=$("#shortsPublishStatus");
    if(!video||!form)return;
    form.elements.edit_id.value=String(video.id);
    form.elements.title.value=video.title||"";
    form.elements.video_url.value=video.video_url||"";
    form.elements.poster_url.value=video.poster_url||"";
    form.elements.category.value=video.category||"film";
    form.elements.caption.value=video.caption||"";
    form.querySelector(".shorts-publish-title strong").textContent="Modifier un Short";
    form.querySelector('[type="submit"]').textContent="Enregistrer les modifications";
    $("#shortsCancelEdit").hidden=false;
    if(status)status.textContent="Modification du Short #"+video.id;
    panel.hidden=false;const toggle=$("#shortsPublishToggle");if(toggle)toggle.textContent="✕ Fermer";panel.scrollIntoView({behavior:"smooth",block:"start"});
    return;
  }
  const remove=event.target.closest("[data-shorts-delete]");
  if(remove){
    if(!shortsOwner())return;
    const id=remove.dataset.shortsDelete;
    if(!window.confirm("Supprimer définitivement ce Short et ses commentaires/likes ?"))return;
    remove.disabled=true;
    try{
      const response=await fetch("/api/admin/shorts/"+id,{method:"DELETE",credentials:"same-origin"});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Suppression impossible.");
      shortsVideoCache=shortsVideoCache.filter(item=>String(item.id)!==id);
      shortsFeedLoaded=false;await loadShortsFeed(true);
    }catch(error){window.alert(error.message||"Suppression impossible.");remove.disabled=false;}
    return;
  }
  const like=event.target.closest("[data-shorts-like]");
  if(like){
    if(!state.user){const status=like.closest(".shorts-video-card")?.querySelector(".shorts-comment-status");if(status)status.textContent="Connecte-toi pour liker une vidéo.";return;}
    like.disabled=true;
    try{
      const response=await fetch("/api/shorts/"+like.dataset.shortsLike+"/like",{method:"POST",credentials:"same-origin"});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Like impossible.");
      like.classList.toggle("is-liked",payload.liked);like.setAttribute("aria-pressed",String(payload.liked));
      const count=like.querySelector("b");if(count)count.textContent=shortsFormatCount(payload.likes_count);
    }catch(error){const status=like.closest(".shorts-video-card")?.querySelector(".shorts-comment-status");if(status)status.textContent=error.message;}finally{like.disabled=false;}
    return;
  }
  const favorite=event.target.closest("[data-shorts-favorite]");
  if(favorite){
    if(!state.user){toast("Connecte-toi pour ajouter aux favoris.");return;}
    favorite.disabled=true;
    try{
      const response=await fetch("/api/shorts/"+favorite.dataset.shortsFavorite+"/favorite",{method:"POST",credentials:"same-origin"});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Favoris impossible.");
      favorite.classList.toggle("is-favorited",payload.favorited);favorite.setAttribute("aria-pressed",String(payload.favorited));
      const count=favorite.querySelector("b");if(count)count.textContent=shortsFormatCount(payload.favorites_count);
    }catch(error){toast(error.message||"Favoris impossible.");}finally{favorite.disabled=false;}
    return;
  }
  const share=event.target.closest("[data-shorts-share]");
  if(share){
    const id=share.dataset.shortsShare;
    const url="https://popcine.fr/shorts/"+id;
    try{
      if(navigator.share)await navigator.share({title:"Découvre ce Short sur PopCiné",text:"Regarde ce Short sur PopCiné",url});
      else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(url);toast("Lien Shorts copié.");}
      else {window.prompt("Copie ce lien pour le partager :",url);return;}
      const response=await fetch("/api/shorts/"+id+"/share",{method:"POST",credentials:"same-origin"});
      const payload=await response.json().catch(()=>({}));
      if(response.ok){const count=share.querySelector("b");if(count)count.textContent=shortsFormatCount(payload.shares_count);}
    }catch(error){if(error.name!=="AbortError")toast("Partage impossible pour le moment.");}
    return;
  }
  const closeComments=event.target.closest("[data-shorts-comments-close]");
  if(closeComments){const panel=document.querySelector('[data-shorts-comments-panel="'+closeComments.dataset.shortsCommentsClose+'"]');if(panel)panel.hidden=true;return;}
  const quickEmoji=event.target.closest("[data-shorts-comment-emoji]");
  if(quickEmoji){const input=quickEmoji.closest(".shorts-comments")?.querySelector(".shorts-comment-form input[name=body]");if(input){input.value+=quickEmoji.dataset.shortsCommentEmoji;input.focus();}return;}
  if(event.target.matches(".shorts-comments-backdrop")){event.target.closest(".shorts-comments").hidden=true;return;}
  const comments=event.target.closest("[data-shorts-comments]");
  if(comments){
    event.preventDefault();
    const id=comments.dataset.shortsComments;
    const panel=document.querySelector('[data-shorts-comments-panel="'+id+'"]');
    if(!panel){toast("Impossible d’ouvrir les commentaires.");return;}
    if(panel.hidden){
      panel.classList.add("shorts-comments-portal");
      document.body.appendChild(panel);
      panel.hidden=false;panel.style.display="flex";panel.setAttribute("aria-hidden","false");
      if(!panel.dataset.loaded){
        const list=panel.querySelector("[data-shorts-comments-list]");
        if(list)list.innerHTML='<p class="shorts-no-comments">Chargement des commentaires…</p>';
        try{
          const response=await fetch("/api/shorts/"+id+"/comments",{credentials:"same-origin"});
          const payload=await response.json().catch(()=>({}));
          if(!response.ok)throw new Error(payload.error||"Commentaires indisponibles.");
          if(list)list.innerHTML=payload.comments?.length?payload.comments.map(item=>{const author=String(item.author||"Membre"),body=String(item.body||""),date=item.created_at?new Date(item.created_at).toLocaleDateString("fr-FR"):"";return '<article class="shorts-comment"><div class="shorts-comment-avatar">'+escapeHtml(author.trim().charAt(0).toUpperCase())+'</div><div class="shorts-comment-content"><strong>'+escapeHtml(author)+'</strong><p>'+escapeHtml(body)+'</p><small>'+escapeHtml(date)+'</small></div></article>';}).join(""):'<p class="shorts-no-comments">Pas encore de commentaire. Lance la discussion !</p>';
          const countLabel=panel.querySelector('[data-shorts-comments-count="'+id+'"]');if(countLabel)countLabel.textContent=shortsFormatCount(payload.comments_count??payload.comments?.length??0);
          const cachedVideo=shortsVideoCache.find(item=>String(item.id)===String(id));if(cachedVideo&&payload.comments_count!=null)cachedVideo.comments_count=Number(payload.comments_count);
          panel.dataset.loaded="true";
        }catch(error){if(list)list.innerHTML='<p class="shorts-no-comments">'+escapeHtml(error.message||"Commentaires indisponibles.")+'</p>';}
      }
    }else{panel.hidden=true;panel.style.display="none";panel.setAttribute("aria-hidden","true");}
    return;
  }
});
$("#shortsPublishForm [name=video_file]")?.addEventListener("change",event=>{const file=event.target.files?.[0],category=$("#shortsPublishForm [name=category]");if(!category)return;if(file?.type.startsWith("image/"))category.value="none";else if(file?.type.startsWith("video/")&&category.value==="none")category.value="film";});
$("#shortsCancelEdit")?.addEventListener("click",()=>{
  const form=$("#shortsPublishForm");if(!form)return;
  form.reset();form.elements.edit_id.value="";
  form.querySelector(".shorts-publish-title strong").textContent="Publier un Short";
  form.querySelector('[type="submit"]').textContent="Publier la vidéo";
  $("#shortsCancelEdit").hidden=true;
  const status=$("#shortsPublishStatus");if(status)status.textContent="";
});
document.addEventListener("submit",async event=>{
  const publish=event.target.closest("#shortsPublishForm");
  if(publish){
    event.preventDefault();const status=$("#shortsPublishStatus"),button=publish.querySelector('[type="submit"]');const editingId=publish.elements.edit_id.value;
    if(status)status.textContent="Publication en cours…";if(button)button.disabled=true;
    const formData=new FormData(publish),file=formData.get("video_file");
    const data=Object.fromEntries(formData.entries());delete data.video_file;
    try{
      if(file instanceof File&&file.size){
        const progress=$("#shortsUploadProgress"),bar=$("#shortsUploadProgressBar"),percent=$("#shortsUploadPercent");
        if(progress)progress.hidden=false;if(bar)bar.value=0;if(percent)percent.textContent="0%";
        if(status)status.textContent="Envoi du fichier… 0%";
        const uploaded=await new Promise((resolve,reject)=>{
          const xhr=new XMLHttpRequest();
          xhr.open("POST","/api/admin/shorts/upload");
          xhr.withCredentials=true;
          xhr.setRequestHeader("Content-Type",file.type||"video/mp4");
          xhr.setRequestHeader("X-File-Name",encodeURIComponent(file.name));
          xhr.upload.addEventListener("progress",event=>{
            if(!event.lengthComputable)return;
            const value=Math.min(100,Math.round(event.loaded/event.total*100));
            if(bar)bar.value=value;if(percent)percent.textContent=value+"%";
            if(status)status.textContent="Envoi du fichier… "+value+"%";
          });
          xhr.addEventListener("load",()=>{
            let body={};try{body=JSON.parse(xhr.responseText||"{}");}catch{}
            if(xhr.status>=200&&xhr.status<300)resolve(body);
            else reject(new Error(body.error||"Envoi de la vidéo impossible."));
          });
          xhr.addEventListener("error",()=>reject(new Error("Envoi interrompu. Vérifie ta connexion et réessaie.")));
          xhr.addEventListener("abort",()=>reject(new Error("Envoi annulé.")));
          xhr.send(file);
        });
        if(bar)bar.value=100;if(percent)percent.textContent="100%";
        data.video_url=uploaded.video_url;if(String(uploaded.media_type||"").startsWith("image/"))data.category="none";
        if(progress)progress.hidden=true;
      }
      if(!String(data.video_url||"").trim())throw new Error("Choisis une vidéo ou une image dans ta galerie, ou ajoute un lien vidéo.");
      if(status)status.textContent="Publication en cours…";
      const response=await fetch(editingId?"/api/admin/shorts/"+editingId:"/api/admin/shorts",{method:editingId?"PUT":"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Publication impossible.");
      publish.reset();publish.elements.edit_id.value="";publish.querySelector(".shorts-publish-title strong").textContent="Publier un Short";publish.querySelector('[type="submit"]').textContent="Publier la vidéo";$("#shortsCancelEdit").hidden=true;if(status)status.textContent=editingId?"Short modifié !":"Short publié !";
      shortsFeedLoaded=false;await loadShortsFeed(true);
    }catch(error){if(status)status.textContent=error.message;}finally{const progress=$("#shortsUploadProgress");if(progress)progress.hidden=true;if(button)button.disabled=false;}
    return;
  }
  const commentForm=event.target.closest("[data-shorts-comment-form]");
  if(commentForm){
    event.preventDefault();const id=commentForm.dataset.shortsCommentForm,input=commentForm.elements.body,status=document.querySelector('[data-shorts-comment-status="'+id+'"]'),button=commentForm.querySelector("button");
    if(!state.user){if(status)status.textContent="Connecte-toi pour commenter.";return;}
    if(button)button.disabled=true;if(status)status.textContent="Envoi…";
    try{
      const response=await fetch("/api/shorts/"+id+"/comments",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({body:input.value})});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(payload.error||"Commentaire impossible.");
      const list=document.querySelector('[data-shorts-comments-list="'+id+'"]');
      const empty=list?.querySelector(".shorts-no-comments");empty?.remove();
      if(list){const author=String(payload.comment.author||"Moi");list.insertAdjacentHTML("beforeend",'<article class="shorts-comment"><div class="shorts-comment-avatar">'+escapeHtml(author.trim().charAt(0).toUpperCase())+'</div><div class="shorts-comment-content"><strong>'+escapeHtml(author)+'</strong><p>'+escapeHtml(payload.comment.body||"")+'</p></div></article>');}
      input.value="";if(status)status.textContent="Commentaire envoyé.";
      const cachedVideo=shortsVideoCache.find(item=>String(item.id)===String(id));if(cachedVideo)cachedVideo.comments_count=Number(cachedVideo.comments_count||0)+1;const total=Number(cachedVideo?.comments_count||0);const countButton=document.querySelector('[data-shorts-comments="'+id+'"] b');if(countButton)countButton.textContent=shortsFormatCount(total);const countLabel=document.querySelector('[data-shorts-comments-count="'+id+'"]');if(countLabel)countLabel.textContent=shortsFormatCount(total);
    }catch(error){if(status)status.textContent=error.message;}finally{if(button)button.disabled=false;}
  }
});
document.addEventListener("error",event=>{
  if(event.target.matches?.(".shorts-video")){const error=event.target.closest(".shorts-video-stage")?.querySelector(".shorts-video-error");if(error)error.hidden=false;}
},true);

async function init() {
  $("#yearNow").textContent = new Date().getFullYear();
  // Initialize the active view from the URL before cache restoration/rendering.
  const initialPath = window.location.pathname.replace(/\/+$/, "") || "/";
  if (initialPath === ROUTES.catalogue) state.view = "catalogue";
  else if (initialPath === ROUTES.tv) state.view = "tv";
  else if (initialPath === ROUTES.shorts || /^\/shorts\/\d+$/.test(initialPath)) state.view = "shorts";
  else if (initialPath === ROUTES.favorites) state.view = "favorites";
  else if (initialPath === ROUTES.requests) { state.view = "requests"; state.requestsLoading = true; }
  else if (initialPath === ROUTES.space) state.view = "space";
  else if (initialPath === ROUTES.news) state.view = "news";
  else if (initialPath === ROUTES.dmca) state.view = "dmca";
  else if (initialPath === ROUTES.conditions) state.view = "conditions";
  else if (/^\/(film|serie|anime|dessin|jeunesse|kdrama)\/\d+$/.test(initialPath)) state.view = "detail";
  else state.view = "home";
  const heroLoadingStartedAt = Date.now();
  // Restaure le catalogue en premier pour éviter le loader au retour sur le site.
  restoreCatalogCache();
  // Réaffiche les sections de l'accueil depuis le cache avant les appels réseau.
  restoreHomeSectionsCache();
  // Affiche immédiatement la dernière sélection « À la une » enregistrée,
  // puis loadTrending la remplacera avec les données actualisées.
  try {
    const cachedHero = JSON.parse(localStorage.getItem("popcine.featuredHero.v1") || "null");
    if (cachedHero && Array.isArray(cachedHero.titles) && cachedHero.titles.length) {
      state.heroTitles = cachedHero.titles.slice(0, 4);
      state.heroIndex = 0;
      renderFeaturedHero(0);
    }
  } catch {}

  try {
    const data = await api("/api/auth/me");
    state.user = data.user || null;
    state.profiles = data.profiles || [];
    state.activeProfile = state.profiles.find(p => String(p.id) === String(data.activeProfileId)) || null;
  } catch {
    state.user = null;
    state.profiles = [];
    state.activeProfile = null;
  }

  updateAccount();
  // Sur /tv, lancer le catalogue dès que la session est connue : ne pas attendre
  // les chargements du catalogue films, avatars ou favoris.
  if (initialPath === ROUTES.tv && String(state.user?.email || "").toLowerCase() === "mazuu.bs@gmail.com") {
    render();
    window.loadTvChannels?.();
  }
  await loadAvatarOrders();
  // Catalogue, demandes et favoris accessibles sans paiement.
  await loadTitles();
  if (state.user && state.activeProfile) await refreshFavorites();

  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === ROUTES.catalogue) goToView("catalogue", { replace: true, noScroll: true, noLoad: true });
  else if (path === ROUTES.tv) goToView("tv", { replace: true, noScroll: true });
  else if (path === ROUTES.shorts || /^\/shorts\/\d+$/.test(path)) goToView("shorts", { replace: true, noScroll: true });
  else if (path === ROUTES.requests) goToView("requests", { replace: true, noScroll: true });
  else if (path === ROUTES.favorites && state.user && state.activeProfile) await loadFavorites(false);
  else if (path === ROUTES.space) openMySpace(false);
  else if (path === ROUTES.news) goToView("news", { replace: true, noScroll: true });
  else if (path === ROUTES.dmca) goToView("dmca", { replace: true, noScroll: true });
  else if (/^\/(film|serie)\/(\d+)$/.test(path)) {
    const titleRoute = path.match(/^\/(film|serie)\/(\d+)$/);
    await openTitle(titleRoute[2], { fromRoute: true });
  } else {
    setRoute(ROUTES.home, true);
    state.view = "home";
    render();
    if (state.user && !state.activeProfile) showProfileChooser();
  }
  await Promise.all([loadWeeklyPick(), loadTrending(), loadTopRated()]);
  if (!$("#hero")?.classList.contains("is-ready")) {
    // Si aucune sélection « À la une » n'est disponible, garder le loader
    // visible au moins une seconde avant d'afficher le fallback.
    const remaining = Math.max(0, 1000 - (Date.now() - heroLoadingStartedAt));
    if (remaining) await new Promise(resolve => setTimeout(resolve, remaining));
    const hero = $("#hero");
    if (hero) {
      $("#heroTitle").textContent = "Bienvenue sur PopCiné";
      $("#heroDescription").textContent = "Découvre des films, des séries et des animés à regarder.";
      hero.classList.add("is-ready");
    }
    releaseHeroLoadingLock();
  }
}

document.addEventListener("click", event => {
  const discoverPassBanner = event.target.closest("#discoverPassBanner");
  if (!discoverPassBanner) return;
  event.preventDefault();
  event.stopPropagation();
  openLifetimeAccess().catch(error => {
    console.error("Ouverture du Passe PopCiné impossible :", error);
    toast("Impossible d’ouvrir le Passe pour le moment. Réessaie dans un instant.");
  });
}, true);

init().catch(error => {
  console.error("Initialisation de PopCiné impossible :", error);
  const hero = $("#hero");
  if (hero) {
    const title = $("#heroTitle");
    const description = $("#heroDescription");
    if (title) title.textContent = "Bienvenue sur PopCiné";
    if (description) description.textContent = "Découvre des films, des séries et des dessins animés à regarder.";
    hero.classList.add("is-ready");
  }
  releaseHeroLoadingLock();
  toast("Une partie de l’accueil n’a pas pu charger. Réessaie dans un instant.");
});


// Bouton flottant de retour en haut, visible après un léger défilement.
{
  const backToTop = document.getElementById("backToTop");
  if (backToTop) {
    const updateBackToTop = () => {
      backToTop.hidden = window.scrollY < 320;
    };
    window.addEventListener("scroll", updateBackToTop, { passive: true });
    updateBackToTop();
    backToTop.addEventListener("click", () => {
      window.scrollTo({
        top: 0,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"
      });
    });
  }
}
