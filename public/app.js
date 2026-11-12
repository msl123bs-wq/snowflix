
const $ = (selector) => document.querySelector(selector);

const state = {
  user: null,
  profiles: [],
  activeProfile: null,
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
        : state.view === "catalogue"
          ? "Le <span>catalogue</span>"
          : "À découvrir <span>pour vous</span>";

  document.querySelectorAll("[data-filter]").forEach(button => {
    button.classList.toggle(
      "selected",
      button.dataset.filter === state.filter
    );
  });

  document.body.classList.toggle("mobile-catalogue", state.view === "catalogue" || state.view === "favorites");
  document.body.classList.toggle("mobile-home", state.view === "home");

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

function profileTile(profile, action = "select") {
  return `
    <button class="profile-tile" type="button" data-profile-action="${action}" data-profile-id="${profile.id}">
      <span class="profile-avatar">${escapeHtml((profile.name || "S").trim().charAt(0).toUpperCase())}</span>
      <span class="profile-name">${escapeHtml(profile.name)}</span>
      <span class="profile-action-hint">${action === "select" ? "Entrer" : "Modifier"}</span>
    </button>
  `;
}

function showProfileChooser() {
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">VOTRE ESPACE PERSONNEL</p>
      <h2>Qui regarde <span>Snowflix</span> ?</h2>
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
    closeModal();
    await refreshFavorites();
    updateAccount();
    render();
    toast(`Bienvenue, ${state.activeProfile?.name || "sur Snowflix"} !`);
  } catch (e) { toast(e.message); }
}

function openCreateProfile() {
  const avatars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">NOUVEAU PROFIL</p>
      <h2>Créer un <span>profil</span></h2>
      <p class="modal-lead">Un espace à part, avec ses propres favoris.</p>
      <label class="form-field"><span>Nom du profil</span><input id="profileNameInput" maxlength="24" minlength="2" placeholder="Ex. Alex" required></label>
      <span class="profile-avatar-label">Choisis une initiale</span>
      <div class="avatar-picker">${avatars.map((a,i) => `<button type="button" class="avatar-choice ${i===0?"selected":""}" data-avatar="${a}" aria-label="Avatar ${a}">${a}</button>`).join("")}</div>
      <p class="form-error" id="profileError"></p>
      <button class="button button-primary form-submit" id="createProfileSubmit">Créer le profil</button>
      <button class="text-button profile-cancel" id="cancelProfile">Retour</button>
    </div>
  `);
  let selectedAvatar = avatars[0];
  modalContent.querySelectorAll("[data-avatar]").forEach(button => {
    button.onclick = () => {
      selectedAvatar = button.dataset.avatar;
      modalContent.querySelectorAll("[data-avatar]").forEach(b => b.classList.toggle("selected", b === button));
    };
  });
  $("#cancelProfile").onclick = showProfileChooser;
  $("#createProfileSubmit").onclick = async () => {
    const name = $("#profileNameInput").value.trim();
    const error = $("#profileError");
    if (name.length < 2) { error.textContent = "Choisis un nom de 2 caractères minimum."; return; }
    const submit = $("#createProfileSubmit");
    submit.disabled = true;
    try {
      const data = await api("/api/profiles", { method: "POST", body: JSON.stringify({ name, avatar: selectedAvatar }) });
      state.profiles = data.profiles || [...state.profiles, data.profile];
      showProfileChooser();
    } catch (e) {
      error.textContent = e.message;
      submit.disabled = false;
    }
  };
}

function openMySpace() {
  if (!state.user) return openAuth("login");
  showModal(`
    <div class="profile-screen space-screen">
      <p class="section-overline">VOTRE UNIVERS SNOWFLIX</p>
      <h2>Mon <span>espace</span></h2>
      <p class="modal-lead">Retrouve tes profils, tes favoris et les informations de ton compte au même endroit.</p>
      <div class="space-account">
        <span class="space-account-avatar">${escapeHtml((state.activeProfile?.name || state.user?.name || "S").trim().charAt(0).toUpperCase())}</span>
        <div><strong>${escapeHtml(state.activeProfile?.name || state.user?.name || "Mon compte")}</strong><small>${escapeHtml(state.user?.email || "")}</small></div>
      </div>
      <div class="space-actions">
        <button class="space-action" id="spaceProfiles"><span class="space-action-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5.5a3.5 3.5 0 0 1 0 6.8M18 14a5.5 5.5 0 0 1 3.5 5"/></svg></span><span><strong>Gérer mes profils</strong><small>Ajouter, modifier ou changer de profil</small></span><b>›</b></button>
        <button class="space-action" id="spaceFavorites"><span class="space-action-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.8c0 5-8.8 11-8.8 11s-8.8-6-8.8-11A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 8.8 2.8Z"/></svg></span><span><strong>Ma liste</strong><small>Retrouver mes films et séries favoris</small></span><b>›</b></button>
        <button class="space-action" id="spaceAccount"><span class="space-action-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.5 2.6-1.7-.7a8 8 0 0 1-1.6.9l-.3 1.8h-3l-.3-1.8a8 8 0 0 1-1.6-.9l-1.7.7-1.5-2.6 1.4-1.1a8 8 0 0 1 0-1.9l-1.4-1.1 1.5-2.6 1.7.7a8 8 0 0 1 1.6-.9l.3-1.8h3l.3 1.8a8 8 0 0 1 1.6.9l1.7-.7 1.5 2.6-1.4 1.1a8 8 0 0 1 0 1.8Z"/></svg></span><span><strong>Compte</strong><small>Adresse e-mail et session</small></span><b>›</b></button>
      </div>
      <button class="text-button profile-logout" id="logoutButton">Se déconnecter</button>
      <button class="text-button profile-cancel" id="spaceClose">Retour à Snowflix</button>
    </div>
  `);
  $("#spaceProfiles").onclick = openProfiles;
  $("#spaceFavorites").onclick = async () => {
    closeModal();
    await loadFavorites();
    $("#catalogue").scrollIntoView({behavior:"smooth"});
  };
  $("#spaceAccount").onclick = () => {
    showModal(`
      <div class="profile-screen">
        <p class="section-overline">INFORMATIONS PERSONNELLES</p>
        <h2>Mon <span>compte</span></h2>
        <p class="modal-lead">Compte Snowflix connecté avec cette adresse e-mail.</p>
        <div class="space-account"><span class="space-account-avatar"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg></span><div><strong>Adresse e-mail</strong><small>${escapeHtml(state.user?.email || "")}</small></div></div>
        <p class="profile-account-email">Pour le moment, la modification de l'adresse e-mail et du mot de passe n'est pas disponible sur le site.</p>
        <button class="text-button profile-cancel" id="spaceAccountBack">Retour à mon espace</button>
      </div>
    `);
    $("#spaceAccountBack").onclick = openMySpace;
  };
  $("#spaceClose").onclick = closeModal;
}

function openProfiles() {
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">GESTION DU COMPTE</p>
      <h2>Mes <span>profils</span></h2>
      <p class="modal-lead">Chaque profil conserve sa propre liste de favoris.</p>
      <div class="profile-grid profile-grid-manage">${state.profiles.map(p => profileTile(p, "edit")).join("")}</div>
      <button class="button button-glass profile-add" id="manageAddProfile" ${state.profiles.length >= 5 ? "disabled" : ""}>＋ Ajouter un profil <small>${state.profiles.length}/5</small></button>
      <button class="text-button profile-cancel" id="switchProfileButton">Changer de profil</button>
      <p class="profile-account-email">${escapeHtml(state.user?.email || "")}</p>
      <button class="text-button profile-logout" id="logoutButton">Se déconnecter</button>
      <button class="text-button profile-cancel" id="backToActiveProfile">Retour à Snowflix</button>
    </div>
  `);
  modalContent.querySelectorAll("[data-profile-action='edit']").forEach(button => {
    button.onclick = () => editProfile(button.dataset.profileId);
  });
  $("#manageAddProfile").onclick = openCreateProfile;
  $("#switchProfileButton").onclick = showProfileChooser;
  $("#backToActiveProfile").onclick = closeModal;
}

function editProfile(id) {
  const profile = state.profiles.find(p => String(p.id) === String(id));
  if (!profile) return;
  const avatars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  showModal(`
    <div class="profile-screen">
      <p class="section-overline">PERSONNALISATION</p>
      <h2>Modifier le <span>profil</span></h2>
      <label class="form-field"><span>Nom</span><input id="editProfileName" maxlength="24" value="${escapeHtml(profile.name)}"></label>
      <span class="profile-avatar-label">Avatar</span>
      <div class="avatar-picker">${avatars.map(a => `<button type="button" class="avatar-choice ${a===profile.avatar?"selected":""}" data-avatar="${a}">${a}</button>`).join("")}</div>
      <p class="form-error" id="profileError"></p>
      <button class="button button-primary form-submit" id="saveProfile">Enregistrer</button>
      <button class="text-button profile-cancel" id="deleteProfile">Supprimer ce profil</button>
      <button class="text-button profile-cancel" id="cancelEditProfile">Annuler</button>
    </div>
  `);
  let selectedAvatar = avatars.includes(profile.avatar) ? profile.avatar : (profile.name || "S").trim().charAt(0).toUpperCase();
  modalContent.querySelectorAll("[data-avatar]").forEach(button => {
    button.onclick = () => {
      selectedAvatar = button.dataset.avatar;
      modalContent.querySelectorAll("[data-avatar]").forEach(b => b.classList.toggle("selected", b === button));
    };
  });
  $("#cancelEditProfile").onclick = openProfiles;
  $("#saveProfile").onclick = async () => {
    try {
      const data = await api(`/api/profiles/${id}`, { method: "PATCH", body: JSON.stringify({ name: $("#editProfileName").value.trim(), avatar: selectedAvatar }) });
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

  if (label) label.textContent = state.user ? (state.activeProfile?.name || "Profils") : "Connexion";
  if (avatar) avatar.textContent = (state.activeProfile?.name || state.user?.name || "S").trim().charAt(0).toUpperCase();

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
    state.view = "catalogue";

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
    } else if (button.dataset.view === "catalogue") {
      state.view = "catalogue";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      state.view = "home";
      state.filter = "all";
      state.search = "";
      $("#searchInput").value = "";
      $("#catalogueSearchInput").value = "";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    $(".main-nav").classList.remove("open");
  });
});

// Recherche

$("#searchInput").addEventListener("input", e => {
  state.search = e.target.value.trim().toLowerCase();
  state.view = "catalogue";
  $("#catalogueSearchInput").value = e.target.value;
  render();
});

$("#catalogueSearchInput").addEventListener("input", e => {
  state.search = e.target.value.trim().toLowerCase();
  $("#searchInput").value = e.target.value;
  state.view = "catalogue";
  render();
});

$("#mobileFavoritesButton").onclick = () => loadFavorites();

// Ouverture des fiches

$("#catalogGrid").addEventListener("click", e => {
  const item = e.target.closest("[data-title]");

  if (item) {
    openTitle(item.dataset.title);
  }
});

// Compte utilisateur

$("#accountButton").onclick = () => {
  if (!state.user) return openAuth("login");
  openProfiles();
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
  state.view = "catalogue";
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
};

$("#heroInfo").onclick = () => {
  toast("Bienvenue dans l'univers Snowflix.");
};

// Réinitialisation de la recherche et des filtres

$("#clearFilter").onclick = () => {
  state.filter = "all";
  state.search = "";

  $("#searchInput").value = "";
  $("#catalogueSearchInput").value = "";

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

// Accès à l'espace depuis la barre mobile
$("#mobileSpaceButton").onclick = openMySpace;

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

async function init() {
  $("#yearNow").textContent = new Date().getFullYear();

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
  if (state.user) {
    if (state.activeProfile) await refreshFavorites();
    else showProfileChooser();
  }
  await loadTitles();
}

init();
