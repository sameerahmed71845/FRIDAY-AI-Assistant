/*
  Friday: shared page frame (js/layout.js)

  Every page loads this one file. It builds the navigation bar, the footer and the 3D background,
  and switches on the 3D effects (card tilt, fly-in on scroll, page transitions).

  To add a page to the menu, add one line to PAGES below. Nothing else needs touching.

  A page tells this file what it is with attributes on <body>:
      data-page="contacts"     which menu item is highlighted
      data-scene="calm"        3D background: "hero" (glasses), "calm" (floating shards), "minimal" (dust only), "none"
*/
(function () {
    "use strict";

    const doc = document;
    const root = doc.documentElement;
    const body = doc.body;
    const scriptSrc = doc.currentScript ? doc.currentScript.src : "";
    const reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    root.classList.add("js");

    // ----------------------------------------------------------- the page list
    // primary: shown in the main bar.  soon: planned but not built yet (marked "Soon" in the menu).
    const PAGES = [
        { id: "home", href: "index.html", label: "Home", primary: true },
        { id: "assistant", href: "assistant.html", label: "Assistant", primary: true },
        { id: "contacts", href: "contacts.html", label: "Contacts", primary: true },
        { id: "tasks", href: "tasks.html", label: "Tasks", primary: true },
        { id: "account", href: "account.html", label: "Account", primary: true },
        { id: "schedule", href: "schedule.html", label: "Schedule" },
        { id: "reminders", href: "reminders.html", label: "Reminders" },
        { id: "diet", href: "diet.html", label: "Diet & lifestyle" },
        { id: "profile", href: "profile.html", label: "Profile" },
        { id: "devices", href: "devices.html", label: "Devices", soon: true },
        { id: "history", href: "history.html", label: "History", soon: true },
        { id: "settings", href: "settings.html", label: "Settings", soon: true },
        { id: "help", href: "help.html", label: "Help" },
        { id: "about", href: "about.html", label: "About" },
        { id: "privacy", href: "privacy.html", label: "Privacy" },
    ];
    const currentId = body.dataset.page || "";

    function el(tag, className, text) {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function assistantName() {
        try {
            const s = window.Store ? window.Store.read(window.Store.SETTINGS_KEY, {}) : {};
            const n = String((s && s.assistantName) || "").trim();
            return n ? n.slice(0, 24) : "Friday";
        } catch (e) {
            return "Friday";
        }
    }

    // ---------------------------------------------------------------- the nav
    const LOGO =
        '<svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#b6e8ff"/><stop offset="1" stop-color="#7fd4ff"/></linearGradient></defs>' +
        '<rect x="3" y="12" width="14" height="14" rx="5" fill="none" stroke="url(#lg)" stroke-width="3"/>' +
        '<rect x="23" y="12" width="14" height="14" rx="5" fill="none" stroke="url(#lg)" stroke-width="3"/>' +
        '<path d="M17 18h6" stroke="url(#lg)" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="3.5" cy="19" r="2" fill="#ffb454"/><circle cx="36.5" cy="19" r="2" fill="#ffb454"/></svg>';

    function buildNav() {
        const header = el("header", "site-nav");

        const brand = el("a", "brand");
        brand.href = "index.html";
        brand.setAttribute("aria-label", "Home");
        brand.insertAdjacentHTML("beforeend", LOGO);
        brand.append(el("span", "brand-name", assistantName()));

        const nav = el("nav", "nav-links");
        nav.setAttribute("aria-label", "Main");
        for (const p of PAGES.filter((x) => x.primary)) {
            const a = el("a", "nav-link", p.label);
            a.href = p.href;
            if (p.id === currentId) a.setAttribute("aria-current", "page");
            nav.append(a);
        }

        const more = el("details", "nav-more");
        more.append(el("summary", "", "More"));
        const menu = el("div", "more-menu");
        for (const p of PAGES.filter((x) => !x.primary)) {
            const a = el("a", "more-item");
            a.href = p.href;
            a.append(el("span", "", p.label));
            if (p.soon) a.append(el("span", "soon-badge", "SOON"));
            if (p.id === currentId) a.setAttribute("aria-current", "page");
            menu.append(a);
        }
        more.append(menu);

        header.append(brand, nav, more);
        body.prepend(header);

        const skip = el("a", "skip-link", "Skip to content");
        skip.href = "#main";
        body.prepend(skip);

        // close the menu when you click elsewhere or press Escape
        doc.addEventListener("click", (e) => { if (more.open && !more.contains(e.target)) more.open = false; });
        doc.addEventListener("keydown", (e) => { if (e.key === "Escape" && more.open) { more.open = false; more.querySelector("summary").focus(); } });
    }

    function buildFooter() {
        if (doc.querySelector(".site-footer")) return;
        const footer = el("footer", "site-footer");
        footer.append(el("span", "", "Friday: a voice-first wearable AI assistant (prototype)"));
        const nav = el("nav");
        nav.setAttribute("aria-label", "Footer");
        for (const id of ["help", "about", "privacy"]) {
            const p = PAGES.find((x) => x.id === id);
            const a = el("a", "", p.label);
            a.href = p.href;
            nav.append(a);
        }
        footer.append(nav);
        body.append(footer);
    }

    // ------------------------------------------------------------- 3D effects
    function initTilt() {
        if (reduceMotion) return;
        const max = parseFloat(getComputedStyle(root).getPropertyValue("--tilt")) || 9;
        doc.querySelectorAll(".card3d").forEach((card) => {
            if (card.hasAttribute("data-notilt") || card.hasAttribute("data-tilt-bound")) return;
            card.setAttribute("data-tilt-bound", "");
            card.addEventListener("pointermove", (e) => {
                if (e.pointerType && e.pointerType !== "mouse") return; // touch scrolls instead of tilting
                const r = card.getBoundingClientRect();
                const px = (e.clientX - r.left) / r.width;
                const py = (e.clientY - r.top) / r.height;
                card.classList.add("is-tilting");
                card.style.setProperty("--ry", ((px - 0.5) * 2 * max).toFixed(2) + "deg");
                card.style.setProperty("--rx", ((0.5 - py) * 2 * max).toFixed(2) + "deg");
                card.style.setProperty("--mx", (px * 100).toFixed(1) + "%");
                card.style.setProperty("--my", (py * 100).toFixed(1) + "%");
            });
            card.addEventListener("pointerleave", () => {
                card.classList.remove("is-tilting");
                card.style.setProperty("--rx", "0deg");
                card.style.setProperty("--ry", "0deg");
            });
        });
    }

    let revealObserver = null;
    function initReveal() {
        const items = Array.from(doc.querySelectorAll(".reveal:not(.in):not([data-reveal-bound])"));
        if (!items.length) return;
        items.forEach((i) => i.setAttribute("data-reveal-bound", ""));
        // stagger: each item's delay depends on its position among its siblings
        const seen = new Map();
        items.forEach((item) => {
            const parent = item.parentElement;
            const n = seen.get(parent) || 0;
            seen.set(parent, n + 1);
            item.style.setProperty("--i", String(Math.min(n, 8)));
        });
        if (reduceMotion || !("IntersectionObserver" in window)) {
            items.forEach((i) => i.classList.add("in"));
            return;
        }
        revealObserver = revealObserver || new IntersectionObserver(
            (entries) => entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); revealObserver.unobserve(en.target); } }),
            { threshold: 0, rootMargin: "0px 0px -6% 0px" }   // 0 = as soon as any part shows, so very tall blocks never stay hidden
        );
        items.forEach((i) => revealObserver.observe(i));
    }

    function initTransitions() {
        if (reduceMotion) return;
        doc.addEventListener("click", (e) => {
            const a = e.target.closest && e.target.closest("a[href]");
            if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            if (a.target && a.target !== "_self") return;
            const url = new URL(a.href, location.href);
            if (url.origin !== location.origin || url.pathname === location.pathname || a.hasAttribute("download")) return;
            e.preventDefault();
            root.classList.add("leaving");
            setTimeout(() => { location.href = url.href; }, 240);
        });
        window.addEventListener("pageshow", () => root.classList.remove("leaving")); // back button
    }

    // --------------------------------------------------------- the 3D scenes
    function webglAvailable() {
        if (typeof window.WebGLRenderingContext === "undefined") return false;
        try {
            const c = doc.createElement("canvas");
            return !!(c.getContext("webgl2") || c.getContext("webgl"));
        } catch (e) {
            return false;
        }
    }

    function startScenes() {
        const sceneName = body.dataset.scene || "calm";
        if (sceneName === "none") return;
        if (!webglAvailable()) { root.classList.add("no-webgl"); return; }

        const canvas = el("canvas");
        canvas.id = "bg3d";
        canvas.setAttribute("aria-hidden", "true");
        body.prepend(canvas);
        const orbCanvas = doc.getElementById("orb3d");

        import(new URL("scene3d.js", scriptSrc || location.href).href)
            .then((mod) => {
                mod.mountBackground(canvas, { variant: sceneName });
                if (orbCanvas) {
                    mod.mountOrb(orbCanvas, { button: doc.getElementById("talk") });
                    root.classList.add("has-orb3d");
                }
            })
            .catch((err) => {
                console.warn("3D scene unavailable, using the flat fallback:", err && err.message ? err.message : err);
                root.classList.add("no-webgl");
                root.classList.remove("has-orb3d");
                canvas.remove();
            });
    }

    // ----------------------------------------------------------------- go
    const main = doc.querySelector("main");
    if (main) { main.classList.add("page"); if (!main.id) main.id = "main"; }
    buildNav();
    buildFooter();
    initTilt();
    initReveal();
    initTransitions();
    startScenes();

    // --------------------------------------------------------- Spoken reminders
    const spokenReminders = new Set();
    function speakReminder(text) {
        if (!("speechSynthesis" in window)) return;
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.0;
        window.speechSynthesis.speak(u);
    }

    async function checkReminders() {
        try {
            const r = await fetch("/api/reminders?pending_only=true", { credentials: "same-origin" });
            if (!r.ok) return;
            const list = await r.json();
            const now = new Date();
            const nowTime = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");

            list.forEach((item) => {
                const targetTime = (item.remind_at || "").slice(-5);
                if (targetTime === nowTime && !spokenReminders.has(item.id + "_" + nowTime)) {
                    spokenReminders.add(item.id + "_" + nowTime);
                    speakReminder("Reminder from Friday: " + item.text);
                    if (item.repeat === "once") {
                        fetch(`/api/reminders/${item.id}/done`, { method: "POST", credentials: "same-origin" }).catch(() => {});
                    }
                }
            });
        } catch (e) {}
    }

    setInterval(checkReminders, 25000);
    setTimeout(checkReminders, 3000);

    // --------------------------------------------------------- PWA registration
    if ("serviceWorker" in navigator) {
        window.addEventListener("load", () => {
            navigator.serviceWorker.register("/sw.js").catch(() => {});
        });
    }
    if (!doc.querySelector('link[rel="manifest"]')) {
        const link = doc.createElement("link");
        link.rel = "manifest";
        link.href = "/manifest.json";
        doc.head.appendChild(link);
    }

    // pages that add cards after load (contacts, tasks) call this so the new cards tilt and fly in too
    window.FridayLayout = { PAGES, refresh() { initTilt(); initReveal(); } };
})();