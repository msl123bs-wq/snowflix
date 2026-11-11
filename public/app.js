
const $ = (selector) => document.querySelector(selector);

const state = {
  user: null,
  titles: [],
  favorites: [],
  filter: "all",
  view: "home",
  search: "",
  loading: false
};

const backdrop = $("#modalBackdrop");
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

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "Une erreur est survenue.");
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
    anime: "Anime"
  })[type] || "Autre";
}

function posterStyle(title) {
  const value = title.poster ||
    "linear-gradient(145deg,#30414c,#121722 60%,#9b7770)";

  return `--poster:${escapeHtml(value)}`;
}

function card(title) {
  return `
    <article class="title-card" data-title="${escapeHtml(title.id)}">
      <div class="poster" style="${posterStyle(title)}">
        <div class="poster-art">
          ${escapeHtml(title.name)}
        </div>

        <span class="poster-badge">
          ${escapeHtml(typeLabel(title.type))}
        </span>

        <span class="poster-play">▶</span>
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

function visibleTitles() {
  let list = state.view === "favorites"
    ? state.favorites
    : state.titles;

  if (state.filter !== "all") {
    list = list.filter(t => t.type === state.filter);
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

function render() {
  const grid = $("#catalogGrid");
  if (!grid) return;

  const list = visibleTitles();

  grid.innerHTML = list.length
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

  document.querySelectorAll("[data-filter]").forEach(button => {
    button.classList.toggle(
      "selected",
      button.dataset.filter === state.filter
    );
  });

  document.querySelectorAll("[data-view]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.view === state.view
    );
  });
}

async function loadTitles() {
  const grid = $("#catalogGrid");

  try {
    if (grid) {
      grid.innerHTML =
        `<div class="loading-state">Chargement du catalogue...</div>`;
    }

    const data = await api("/api/titles");

    state.titles = Array.isArray(data.titles)
      ? data.titles
      : [];

    render();

  } catch (e) {
    if (grid) {
      grid.innerHTML =
        `<div class="empty-state">${escapeHtml(e.message)}</div>`;
    }
  }
}

async function loadFavorites() {
  if (!state.user) {
    return openAuth("login");
  }

  try {
    const data = await api("/api/favorites");

    state.favorites = Array.isArray(data.titles)
      ? data.titles
      : [];

    state.view = "favorites";
    state.filter = "all";

    render();

    $("#catalogue").scrollIntoView({
      behavior: "smooth"
    });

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

function openAuth(mode = "login") {
  const register = mode === "register";

  showModal(`
    <h2>
      ${register
        ? "Rejoignez Snowflix."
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

      await refreshFavorites();

      updateAccount();
      closeModal();
      render();

      toast("Bienvenue sur Snowflix !");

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

async function openTitle(id) {
  try {
    const { title } = await api(
      `/api/titles/${encodeURIComponent(id)}`
    );

    if (!title) {
      throw new Error("Contenu introuvable.");
    }

    const isFav = state.favorites.some(
      t => String(t.id) === String(title.id)
    );

    showModal(`
      <div class="detail-visual" style="${posterStyle(title)}">
        <strong>${escapeHtml(title.name)}</strong>
      </div>

      <h2>${escapeHtml(title.name)}</h2>

      <div class="detail-meta">
        ${escapeHtml(typeLabel(title.type))}
        · ${escapeHtml(title.year || "")}
        · ${escapeHtml(title.genre || "")}
      </div>

      <p class="detail-description">
        ${escapeHtml(
          title.description ||
          "Aucune description disponible."
        )}
      </p>

      <div class="detail-actions">
        <button class="button button-primary" id="playTitle">
          ▶ Regarder
        </button>

        <button class="button button-glass" id="favoriteTitle">
          ${isFav
            ? "✓ Dans ma liste"
            : "＋ Ajouter à ma liste"}
        </button>
      </div>
    `);

    $("#playTitle").onclick = async () => {
      if (!state.user) {
        return openAuth("login");
      }

      try {
        const playback = await api(
          `/api/titles/${encodeURIComponent(id)}/play`
        );

        const videoUrl = new URL(
          playback.videoUrl,
          window.location.origin
        );

        if (
          !["http:", "https:"].includes(videoUrl.protocol)
        ) {
          throw new Error("Adresse vidéo invalide.");
        }

        showModal(`
          <h2>${escapeHtml(title.name)}</h2>

          <video
            controls
            autoplay
            playsinline
            style="width:100%;max-height:55vh;background:#000"
            src="${escapeHtml(videoUrl.href)}"
          ></video>
        `);

      } catch (e) {
        toast(e.message);
      }
    };

    $("#favoriteTitle").onclick = async () => {
      if (!state.user) {
        return openAuth("login");
      }

      const button = $("#favoriteTitle");
      button.disabled = true;

      try {
        if (isFav) {
          await api(
            `/api/favorites/${encodeURIComponent(id)}`,
            { method: "DELETE" }
          );

          state.favorites = state.favorites.filter(
            t => String(t.id) !== String(id)
          );

        } else {
          await api(
            `/api/favorites/${encodeURIComponent(id)}`,
            { method: "POST" }
          );

          await refreshFavorites();
        }

        closeModal();
        render();

        toast(
          isFav
            ? "Retiré de ta liste."
            : "Ajouté à ta liste."
        );

      } catch (e) {
        button.disabled = false;
        toast(e.message);
      }
    };

  } catch (e) {
    toast(e.message);
  }
}

function updateAccount() {
  const label = $("#accountLabel");
  const avatar = $(".avatar");
  const banner = $("#bannerAccount");

  if (label) {
    label.textContent = state.user
      ? state.user.name
      : "Connexion";
  }

  if (avatar) {
    avatar.textContent = state.user?.name
      ? state.user.name.slice(0, 1).toUpperCase()
      : "S";
  }

  if (banner) {
    banner.innerHTML = state.user
      ? "Mon espace ↗"
      : "Créer mon compte ↗";
  }
}

// Filtres

document.querySelectorAll("[data-filter]").forEach(button => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    state.view = "home";

    render();

    $("#catalogue").scrollIntoView({
      behavior: "smooth"
    });
  });
});

// Navigation

document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    if (button.dataset.view === "favorites") {
      loadFavorites();
    } else {
      state.view = "home";
      state.filter = "all";
      render();

      window.scrollTo({
        top: 0,
        behavior: "smooth"
      });
    }

    $(".main-nav").classList.remove("open");
  });
});

// Recherche

$("#searchInput").addEventListener("input", e => {
  state.search = e.target.value.trim().toLowerCase();
  state.view = "home";
  render();
});

// Ouverture des fiches

$("#catalogGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");

  if (item) {
    openTitle(item.dataset.title);
  }
});

// Compte utilisateur

$("#accountButton").onclick = () => {
  if (!state.user) {
    return openAuth("login");
  }

  showModal(`
    <h2>Mon compte</h2>

    <p class="modal-lead">
      ${escapeHtml(state.user.email)}
    </p>

    <button
      class="button button-primary form-submit"
      id="logoutButton"
    >
      Se déconnecter
    </button>
  `);
};

$("#bannerAccount").onclick = () => {
  if (state.user) {
    loadFavorites();
  } else {
    openAuth("register");
  }
};

// Boutons de la page d'accueil

$("#heroExplore").onclick = () => {
  $("#catalogue").scrollIntoView({
    behavior: "smooth"
  });
};

$("#heroInfo").onclick = () => {
  toast("Bienvenue dans l'univers Snowflix.");
};

// Réinitialisation de la recherche et des filtres

$("#clearFilter").onclick = () => {
  state.filter = "all";
  state.search = "";

  $("#searchInput").value = "";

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

// Menu mobile

$("#mobileMenu").onclick = () => {
  $(".main-nav").classList.toggle("open");
};

// Déconnexion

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

async function init() {
  $("#yearNow").textContent = new Date().getFullYear();

  try {
    const data = await api("/api/auth/me");
    state.user = data.user || null;
  } catch {
    state.user = null;
  }

  updateAccount();

  if (state.user) {
    await refreshFavorites();
  }

  await loadTitles();
}

init();
