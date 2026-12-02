(async function(){
  if(new URLSearchParams(location.search).get("avent-prive")!=="1")return;
  let access=false,accessStatus=0;
  try{const response=await fetch("/api/admin/advent-calendar",{credentials:"same-origin",headers:{Accept:"application/json"}});access=response.ok;accessStatus=response.status;}catch{}
  if(!access){
    const gate=document.createElement("main");
    gate.id="privateAdventRoot";
    gate.innerHTML='<section style="min-height:100vh;display:grid;place-items:center;padding:28px;text-align:center"><div style="max-width:520px"><div style="font-size:42px;margin-bottom:18px">🎁</div><p style="letter-spacing:.2em;color:#d9bd73;font-weight:800;font-size:12px">POPCINÉ · APERÇU PRIVÉ</p><h1 style="font-size:clamp(30px,7vw,48px);margin:12px 0">Ton calendrier t’attend</h1><p style="color:#d0c6df;line-height:1.7">Cet aperçu est réservé au compte administrateur PopCiné. Connecte-toi avec ce compte, puis rouvre cette page.</p><p style="color:#9e91b1;font-size:12px;margin:18px 0">Code de vérification : '+(accessStatus||"connexion")+'</p><button id="adventLogin" style="border:0;border-radius:12px;padding:14px 22px;background:#d7b45f;color:#21172d;font-weight:800;font-size:14px;cursor:pointer">Retourner à PopCiné pour me connecter</button></div></section>';
    document.body.prepend(gate);
    document.getElementById("adventLogin").addEventListener("click",()=>{if(typeof window.openAuth==="function")window.openAuth("login");else location.href="/";});
    return;
  }
  const rewards=[
    "Bienvenue dans ton calendrier de décembre. Que la magie commence !",
    "Rien pour aujourd'hui, retente ta chance demain.",
    "Une petite pause cinéma : prends le temps de regarder quelque chose qui te fait sourire.",
    "Aujourd'hui, c'est soirée plaid, chocolat chaud et bon film.",
    "Surprise dorée : tu viens de débloquer une journée spéciale. Profite de la magie !",
    "Le meilleur cadeau, c'est parfois un moment rien qu'à soi.",
    "Petit défi du jour : découvre un film que tu n'aurais jamais choisi.",
    "La magie continue… garde un peu de place pour la surprise de demain.",
    "Une case spéciale pour te rappeler que les belles choses se savourent.",
    "Aujourd'hui, laisse-toi surprendre par une nouvelle histoire.",
    "Un peu de douceur dans ta journée. Tu le mérites.",
    "Case dorée : une nouvelle étincelle s'ajoute à ton mois de décembre.",
    "La moitié du chemin ! La suite réserve encore de belles surprises.",
    "Mission du jour : partager un bon moment avec quelqu'un.",
    "Un écran, une histoire, et le monde peut attendre quelques instants.",
    "Une case en or pour illuminer ton calendrier.",
    "La magie de décembre, c'est aussi les petits détails.",
    "Encore quelques jours avant le grand final…",
    "Une surprise dorée rien que pour aujourd'hui !",
    "Choisis ton film préféré et savoure l'instant.",
    "La dernière ligne droite approche. La magie est partout.",
    "Une case spéciale pour faire monter la féerie.",
    "Plus qu'un jour avant le grand rendez-vous !",
    "Joyeux réveillon ! Que ta soirée soit remplie de magie et de belles histoires."
  ];
  const now=new Date(),day=now.getMonth()===11?Math.min(24,Math.max(1,now.getDate())):2;
  const root=document.createElement("div");root.id="privateAdventRoot";
  root.innerHTML='<div class="advent-snow" aria-hidden="true"></div><div class="advent-shell"><div class="advent-top"><div class="advent-brand">✦ POPCINÉ <span style="color:#e7c56e">· ÉDITION PRIVÉE</span></div><button class="advent-exit" type="button">← Retour à PopCiné</button></div><header class="advent-hero"><p class="advent-eyebrow">DÉCEMBRE · 24 SURPRISES</p><h1>Le compte à rebours magique <span>commence</span></h1><p class="advent-subtitle">Chaque jour cache une petite surprise. Ouvre une case, laisse la magie opérer et profite de décembre.</p><button class="advent-how" type="button"><svg class="advent-how-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 10.8v5.1M12 7.6h.01" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>Comment ça marche</span></button></header><div class="advent-progress"><div class="advent-progress-label"><span>TON CALENDRIER</span><span>\'+day+\' / 24 JOURS</span></div><div class="advent-progress-track"><div class="advent-progress-fill" style="width:\'+(day/24*100)+\'%"></div></div></div><section class="advent-grid" aria-label="Calendrier de l’Avent"></section><p class="advent-footnote">Une nouvelle case se débloque chaque jour · Garde la magie jusqu\'au 24 décembre ✨</p></div><div class="advent-overlay" hidden><div class="advent-modal"><button class="advent-close" type="button" aria-label="Fermer">×</button><div class="advent-gift-stage"><div class="advent-gift"><div class="gift-box"><div class="gift-inside"><span class="gift-inside-glow"></span><span class="gift-inside-label">SURPRISE</span><span class="gift-inside-mark">✦</span></div><div class="gift-ribbon gift-ribbon-front"></div></div><div class="gift-lid"><span class="gift-lid-ribbon"></span></div><div class="gift-bow"></div></div></div><div class="advent-reveal"><h2>Une surprise t\'attend…</h2><p></p><button class="advent-continue" type="button">Continuer</button></div></div></div><div class="advent-overlay advent-info-overlay" hidden><div class="advent-info"><h2>Comment ça marche ?</h2><p>Une case se débloque chaque jour du 1er au 24 décembre. Appuie sur la case du jour pour découvrir son cadeau. Les cases dorées réservent des journées spéciales.</p><button class="advent-continue" type="button">J\'ai compris</button></div></div>';
  document.body.appendChild(root);document.body.style.overflow="hidden";
  const snow=root.querySelector(".advent-snow");
  for(let i=0;i<38;i++){const f=document.createElement("i");f.className="snowflake";f.style.left=(Math.random()*100)+"%";f.style.setProperty("--drift",(Math.random()*90-45)+"px");f.style.animationDuration=(7+Math.random()*12)+"s";f.style.animationDelay=(-Math.random()*18)+"s";f.style.opacity=(.25+Math.random()*.65).toFixed(2);f.style.width=f.style.height=(2+Math.random()*4)+"px";snow.appendChild(f);}
  const grid=root.querySelector(".advent-grid"),special=new Set([5,9,12,16,19,22,24]);
  let opened=[];try{opened=JSON.parse(localStorage.getItem("popcine.privateAdvent.opened.v1")||"[]");if(!Array.isArray(opened))opened=[];}catch{}
  let openTimer=null;
  function closeGift(){root.querySelector(".advent-overlay").hidden=true;root.querySelector(".advent-gift").classList.remove("is-opening");root.querySelector(".advent-reveal").classList.remove("is-visible");root.querySelector(".advent-gift-stage").classList.remove("is-revealing","is-camera-moving");clearTimeout(openTimer);}
  function openGift(n){
    if(n>day)return;
    const overlay=root.querySelector(".advent-overlay"),gift=root.querySelector(".advent-gift"),reveal=root.querySelector(".advent-reveal");
    overlay.hidden=false;gift.classList.remove("is-opening");reveal.classList.remove("is-visible");
    root.querySelector(".advent-reveal h2").textContent=n===day?"Le cadeau du jour":"Case du "+n+" décembre";
    root.querySelector(".advent-reveal p").textContent=rewards[n-1]||"Une belle surprise t'attend.";
    const emptyGift=n===2,inside=gift.querySelector(".gift-inside");inside.classList.toggle("is-empty",emptyGift);inside.querySelector(".gift-inside-label").textContent=emptyGift?"RIEN CETTE FOIS":"SURPRISE";inside.querySelector(".gift-inside-mark").textContent=emptyGift?"☁":"✦";
    const stage=root.querySelector(".advent-gift-stage");stage.classList.remove("is-revealing");stage.classList.add("is-camera-moving");
    void gift.offsetWidth;gift.classList.add("is-opening");
    openTimer=setTimeout(()=>{stage.classList.add("is-revealing");reveal.classList.add("is-visible");if(!opened.includes(n)){opened.push(n);localStorage.setItem("popcine.privateAdvent.opened.v1",JSON.stringify(opened));}const b=grid.querySelector('[data-day="'+n+'"]');if(b){b.classList.remove("is-missed","is-today");b.classList.add("is-opened");const status=b.querySelector(".advent-status");if(status)status.textContent="OUVERT";b.setAttribute("aria-label",n+" décembre, ouvert");}},4400);
  }
  for(let n=1;n<=24;n++){const isOpened=opened.includes(n),isMissed=n<day&&!isOpened,isToday=n===day,isLocked=n>day;const status=isOpened?"OUVERT":isMissed?"MANQUÉ":isToday?"À OUVRIR":"BIENTÔT";const b=document.createElement("button");b.type="button";b.className="advent-day"+(special.has(n)?" is-special":"")+(isLocked?" is-locked":"")+(isToday?" is-today":"")+(isOpened?" is-opened":"")+(isMissed?" is-missed":"");b.dataset.day=n;b.disabled=isLocked;b.setAttribute("aria-label",n+" décembre, "+status.toLowerCase()+(isMissed?", tu peux encore la rattraper":""));b.innerHTML='<span class="advent-month">DÉC</span>'+(special.has(n)?'<span class="advent-spark">✦</span>':'')+'<span class="advent-number">'+n+'</span><span class="advent-status">'+status+'</span>';b.addEventListener("click",()=>openGift(n));grid.appendChild(b);}
  root.querySelector(".advent-exit").addEventListener("click",()=>{document.body.style.overflow="";location.href="/";});
  root.querySelector(".advent-how").addEventListener("click",()=>root.querySelector(".advent-info-overlay").hidden=false);
  root.querySelector(".advent-info-overlay .advent-continue").addEventListener("click",()=>root.querySelector(".advent-info-overlay").hidden=true);
  root.querySelector(".advent-close").addEventListener("click",closeGift);
  root.querySelector(".advent-overlay .advent-continue").addEventListener("click",closeGift);
  root.querySelector(".advent-overlay").addEventListener("click",e=>{if(e.target===e.currentTarget)closeGift();});
  document.addEventListener("keydown",e=>{if(e.key==="Escape"){closeGift();root.querySelector(".advent-info-overlay").hidden=true;}});
})();