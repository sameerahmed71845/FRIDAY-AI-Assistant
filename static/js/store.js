/*
  Friday: shared storage (js/store.js)

  Everything the pages save lives in THIS browser (localStorage) for now.
  When the account system arrives, only this file changes: the pages keep calling Store.*.

  Keys
    friday.phase0.settings   assistant name, what to call you, voice, earbuds choice...
    friday.contacts          up to 10 quick-dial contacts
    friday.tasks             daily tasks
*/
(function () {
    "use strict";

    const SETTINGS_KEY = "friday.phase0.settings";
    const CONTACTS_KEY = "friday.contacts";
    const TASKS_KEY = "friday.tasks";
    const MAX_CONTACTS = 10;
    const MAX_TASKS_PER_DAY = 50;

    function read(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw == null ? fallback : JSON.parse(raw);
        } catch (e) {
            return fallback;
        }
    }
    function write(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (e) {
            return false; // storage can be blocked (private mode, full disk)
        }
    }
    function newId() {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    // ------------------------------------------------------------------ contacts
    function cleanNumber(raw) {
        const t = String(raw || "").replace(/[\s\-().]/g, "");
        return /^\+?\d{5,15}$/.test(t) ? t : "";
    }
    function validName(name) {
        return /^[\p{L}\p{N} .'\-]{1,24}$/u.test(String(name || ""));
    }
    function normName(str) {
        return String(str || "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
    }
    const contacts = {
        max: MAX_CONTACTS,
        cleanNumber,
        validName,
        norm: normName,
        newId,
        load() {
            const raw = read(CONTACTS_KEY, []);
            if (!Array.isArray(raw)) return [];
            return raw
                .filter((c) => c && typeof c.name === "string" && /^\+?\d{5,15}$/.test(c.number || ""))
                .slice(0, MAX_CONTACTS)
                .map((c) => ({
                    id: String(c.id || newId()),
                    name: c.name.slice(0, 24),
                    number: c.number,
                    aliases: Array.isArray(c.aliases) ? c.aliases.slice(0, 3).map((a) => String(a).slice(0, 24)) : [],
                }));
        },
        save(list) {
            const trimmed = list.slice(0, MAX_CONTACTS);
            const ok = write(CONTACTS_KEY, trimmed);
            if (ok) {
                fetch("/api/contacts/sync", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ contacts: trimmed }),
                    credentials: "same-origin",
                }).catch(() => {});
            }
            return ok;
        },
        async syncFromServer() {
            try {
                const r = await fetch("/api/contacts", { credentials: "same-origin" });
                if (!r.ok) return;
                const remote = await r.json();
                if (Array.isArray(remote) && remote.length) {
                    const local = contacts.load();
                    if (!local.length) {
                        write(CONTACTS_KEY, remote.slice(0, MAX_CONTACTS));
                    }
                }
            } catch (e) {}
        },
    };

    // --------------------------------------------------------------------- tasks
    function pad(n) { return String(n).padStart(2, "0"); }
    // "2026-11-28" in the user's own time zone (not UTC)
    function isoDate(d) {
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    }
    function todayISO() { return isoDate(new Date()); }
    function addDays(iso, days) {
        const [y, m, d] = iso.split("-").map(Number);
        return isoDate(new Date(y, m - 1, d + days));
    }
    const tasks = {
        max: MAX_TASKS_PER_DAY,
        newId,
        todayISO,
        addDays,
        load() {
            const raw = read(TASKS_KEY, []);
            if (!Array.isArray(raw)) return [];
            return raw
                .filter((t) => t && typeof t.text === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.date || ""))
                .map((t) => ({
                    id: String(t.id || newId()),
                    text: t.text.slice(0, 120),
                    date: t.date,
                    time: /^\d{2}:\d{2}$/.test(t.time || "") ? t.time : "",
                    priority: t.priority === "high" ? "high" : "normal",
                    done: !!t.done,
                }));
        },
        save(list) {
            const ok = write(TASKS_KEY, list);
            if (ok) {
                // Background sync to server database so the AI knows today's tasks
                fetch("/api/tasks/sync", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ tasks: list }),
                    credentials: "same-origin",
                }).catch(() => {});
            }
            return ok;
        },
        async syncFromServer() {
            try {
                const r = await fetch("/api/tasks", { credentials: "same-origin" });
                if (!r.ok) return;
                const remote = await r.json();
                if (Array.isArray(remote) && remote.length) {
                    const local = tasks.load();
                    const localIds = new Set(local.map(t => t.id));
                    let changed = false;
                    remote.forEach((rt) => {
                        if (!localIds.has(rt.id)) {
                            local.push({
                                id: rt.id,
                                text: rt.text,
                                date: rt.date,
                                time: rt.time || "",
                                priority: rt.priority || "normal",
                                done: !!rt.done,
                            });
                            changed = true;
                        }
                    });
                    if (changed) write(TASKS_KEY, local);
                }
            } catch (e) {}
        },
    };

    // Auto-sync tasks and contacts from server on startup
    setTimeout(() => { tasks.syncFromServer(); contacts.syncFromServer(); }, 1500);

    window.Store = {
        SETTINGS_KEY,
        CONTACTS_KEY,
        TASKS_KEY,
        read,
        write,
        contacts,
        tasks,
    };
})();