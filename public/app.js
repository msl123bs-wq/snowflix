
const $ = (s) => document.querySelector(s);

const state = {
  user: null,
  titles: [],
  favorites: [],
  filter: "all",
  view: "home",
  search: ""
};

const backdrop = $("#modalBackdrop");
const modalContent = $("#modalContent");

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
  }

  return data;
}

function toast(message) {
  const el = $("#toast");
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
  return ({ film: "Film", serie: "Série", anime: "Anime" })[type] || type;
}

function posterStyle(title) {
  const value = title.poster ||
    "linear-gradient(145deg,#30414c,#121722 60%,#9b7770)";

  return `--poster:${value}`;
}

function card(title) {
  return `
    <article class="title-card" data-title="${title.id}">
      <div class="poster" style="${posterStyle(title)}">
        <div class="poster-art">${escapeHtml(title.name)}</div>
        <span class="poster-badge">${typeLabel(title.type)}</span>
        <span class="poster-play">▶</span>
      </div>

      <div class="card-info">
        <div class="card-title-row">
          <span class="card-title">${escapeHtml(title.name)}</span>
          <span class="card-year">${title.year || ""}</span>
        </div>
        <div class="card-sub">
          ${escapeHtml(title.genre || "À découvrir")}
          ${title.rating ? " · " + escapeHtml(title.rating) : ""}
        </div>
      </div>
    </article>
  `;
}

function visibleTitles() {
  let list = state.view === "favorites"
    ? state.favorites
    : state.titles;

  if (state.filter !== "all") {
    list = list.filter(t => t.type === state.filter);
  }

  if (state.search) {
    list = list.filter(t =>
      `${t.name} ${t.genre} ${t.description}`
        .toLowerCase()
        .includes(state.search)
    );
  }

  return list;
}

function render() {
  const list = visibleTitles();

  $("#catalogGrid").innerHTML = list.length
    ? list.map(card).join("")
    : `<div class="empty-state">
        ${state.view === "favorites"
          ? "Ta liste est encore vide."
          : "Aucun résultat. Essaie une autre recherche."}
      </div>`;

  $("#resultCount").textContent =
    `${list.length} contenu${list.length > 1 ? "s" : ""}`;

  $("#sectionTitle").innerHTML =
    state.view === "favorites"
      ? "Ma <span>liste</span>"
      : state.search
        ? "Résultats <span>de recherche</span>"
        : "À découvrir <span>pour vous</span>";

  document.querySelectorAll("[data-filter]").forEach(b => {
    b.classList.toggle("selected", b.dataset.filter === state.filter);
  });
}

async function loadTitles() {
  try {
    const data = await api("/api/titles");
    state.titles = data.titles;
    render();
  } catch (e) {
    $("#catalogGrid").innerHTML =
      `<div class="empty-state">${escapeHtml(e.message)}</div>`;
  }
}

async function loadFavorites() {
  if (!state.user) return openAuth("login");

  try {
    state.favorites = (await api("/api/favorites")).titles;
    state.view = "favorites";
    state.filter = "all";
    render();

    $("#catalogue").scrollIntoView({ behavior: "smooth" });
  } catch (e) {
    toast(e.message);
  }
}

function showModal(html) {
  modalContent.innerHTML = html;
  backdrop.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeModal() {
  backdrop.classList.add("hidden");
  document.body.style.overflow = "";
}

function openAuth(mode = "login") {
  const register = mode === "register";

  showModal(`
    <h2>${register ? "Rejoignez Snowflix." : "Ravi de vous revoir."}</h2>
    <p class="modal-lead">
      ${register
        ? "Créez votre espace et gardez vos découvertes."
        : "Connectez-vous pour retrouver votre univers."}
    </p>

    <form id="authForm">
      ${register ? `
        <label class="form-field">
          <span>Votre prénom</span>
          <input name="name" required minlength="2" maxlength="60">
        </label>
      ` : ""}

      <label class="form-field">
        <span>Adresse e-mail</span>
        <input name="email" type="email" required>
      </label>

      <label class="form-field">
        <span>Mot de passe</span>
        <input name="password" type="password" required
          minlength="${register ? 10 : 1}">
      </label>

      <div class="form-error" id="authError"></div>

      <button class="button button-primary form-submit">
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

  $("#switchAuth").onclick = () =>
    openAuth(register ? "login" : "register");

  $("#authForm").onsubmit = async e => {
    e.preventDefault();

    const payload = Object.fromEntries(
      new FormData(e.currentTarget).entries()
    );

    try {
      const data = await api(
        register ? "/api/auth/register" : "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify(payload)
        }
      );

      state.user = data.user;
      updateAccount();
      closeModal();
      toast("Bienvenue sur Snowflix !");
    } catch (err) {
      $("#authError").textContent = err.message;
    }
  };
}

async function openTitle(id) {
  try {
    const { title } = await api(`/api/titles/${id}`);

    const isFav = state.favorites.some(t => t.id === title.id);

    showModal(`
      <div class="detail-visual" style="${posterStyle(title)}">
        <strong>${escapeHtml(title.name)}</strong>
      </div>

      <h2>${escapeHtml(title.name)}</h2>

      <div class="detail-meta">
        ${typeLabel(title.type)} · ${title.year || ""}
        · ${escapeHtml(title.genre || "")}
      </div>

      <p class="detail-description">
        ${escapeHtml(title.description || "Aucune description disponible.")}
      </p>

      <div class="detail-actions">
        <button class="button button-primary" id="playTitle">
          ▶ Regarder
        </button>
        <button class="button button-glass" id="favoriteTitle">
          ${isFav ? "✓ Dans ma liste" : "＋ Ajouter à ma liste"}
        </button>
      </div>
    `);

    $("#playTitle").onclick = async () => {
      if (!state.user) return openAuth("login");

      try {
        const playback = await api(`/api/titles/${id}/play`);

        showModal(`
          <h2>${escapeHtml(title.name)}</h2>
          <video controls autoplay playsinline
            style="width:100%;max-height:55vh;background:#000"
            src="${escapeHtml(playback.videoUrl)}">
          </video>
        `);
      } catch (e) {
        toast(e.message);
      }
    };

    $("#favoriteTitle").onclick = async () => {
      if (!state.user) return openAuth("login");

      try {
        if (isFav) {
          await api(`/api/favorites/${id}`, { method: "DELETE" });
          state.favorites =
            state.favorites.filter(t => t.id !== id);
        } else {
          await api(`/api/favorites/${id}`, { method: "POST" });
          state.favorites.push(title);
        }

        closeModal();
        render();
        toast(isFav ? "Retiré de ta liste." : "Ajouté à ta liste.");
      } catch (e) {
        toast(e.message);
      }
    };

  } catch (e) {
    toast(e.message);
  }
}

function updateAccount() {
  $("#accountLabel").textContent =
    state.user ? state.user.name : "Connexion";

  $(".avatar").textContent = state.user
    ? state.user.name.slice(0, 1).toUpperCase()
    : "S";

  $("#bannerAccount").textContent = state.user
    ? "Mon espace ↗"
    : "Créer mon compte ↗";
}

document.querySelectorAll("[data-filter]").forEach(button => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    state.view = "home";
    render();
    $("#catalogue").scrollIntoView({ behavior: "smooth" });
  });
});

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    if (button.dataset.view === "favorites") {
      loadFavorites();
    } else {
      state.view = "home";
      state.filter = "all";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
});

$("#searchInput").addEventListener("input", e => {
  state.search = e.target.value.trim().toLowerCase();
  state.view = "home";
  render();
});

$("#catalogGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");
  if (item) openTitle(item.dataset.title);
});

$("#accountButton").onclick = () => {
  if (!state.user) return openAuth("login");

  showModal(`
    <h2>Mon compte</h2>
    <p class="modal-lead">${escapeHtml(state.user.email)}</p>
    <button class="button button-primary form-submit" id="logoutButton">
      Se déconnecter
    </button>
  `);
};

$("#bannerAccount").onclick = () =>
  state.user ? loadFavorites() : openAuth("register");

$("#heroExplore").onclick = () =>
  $("#catalogue").scrollIntoView({ behavior: "smooth" });

$("#heroInfo").onclick = () =>
  toast("Bienvenue dans l'univers Snowflix.");

$("#clearFilter").onclick = () => {
  state.filter = "all";
  state.search = "";
  $("#searchInput").value = "";
  render();
};

$("#modalClose").onclick = closeModal;

backdrop.addEventListener("click", e => {
  if (e.target === backdrop) closeModal();
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape") closeModal();
});

$("#mobileMenu").onclick = () =>
  $(".main-nav").classList.toggle("open");

modalContent.addEventListener("click", async e => {
  if (e.target.id === "logoutButton") {
    await api("/api/auth/logout", { method: "POST" });
    state.user = null;
    state.favorites = [];
    updateAccount();
    closeModal();
    toast("Déconnexion effectuée.");
  }
});

(async function init() {
  $("#yearNow").textContent = new Date().getFullYear();

  try {
    state.user = (await api("/api/auth/me")).user;
  } catch {}

  updateAccount();
  await loadTitles();
})();
