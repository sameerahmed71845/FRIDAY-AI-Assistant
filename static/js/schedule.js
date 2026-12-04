/* Friday: 1-Week Sunday-to-Sunday Timetable & Reminders (js/schedule.js) */
(function () {
    "use strict";
    const $ = (s) => document.querySelector(s);
    const WEEKDAYS = [
        { short: "Sun", full: "Sunday" },
        { short: "Mon", full: "Monday" },
        { short: "Tue", full: "Tuesday" },
        { short: "Wed", full: "Wednesday" },
        { short: "Thu", full: "Thursday" },
        { short: "Fri", full: "Friday" },
        { short: "Sat", full: "Saturday" },
    ];
    let schedules = [];
    let reminders = [];

    function setMsg(id, text, kind) {
        const el = $(id);
        if (!el) return;
        el.textContent = text;
        el.className = "form-msg" + (kind === "error" ? " error" : kind === "ok" ? " ok" : "");
    }

    function niceTime(hhmm) {
        if (!hhmm) return "";
        const [h, m] = hhmm.split(":").map(Number);
        if (isNaN(h)) return hhmm;
        return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }

    function dayMatches(daysStr, shortD, fullD) {
        const raw = (daysStr || "").toLowerCase();
        if (!raw || raw.includes("daily") || raw.includes("every")) return true;
        if (raw.includes("weekdays") && ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(shortD)) return true;
        if (raw.includes("weekends") && ["Sat", "Sun"].includes(shortD)) return true;
        return raw.includes(shortD.toLowerCase()) || raw.includes(fullD.toLowerCase());
    }

    function renderWeek() {
        const grid = $("#weekGrid");
        grid.innerHTML = "";

        WEEKDAYS.forEach((day) => {
            const dayScheds = schedules.filter((s) => dayMatches(s.days, day.short, day.full));
            const dayRems = reminders.filter((r) => {
                if (r.done) return false;
                const d = r.days || r.repeat || "";
                if (d === "once" || !d) return false;
                return dayMatches(d, day.short, day.full);
            });

            const card = document.createElement("div");
            card.className = "panel pad reveal in";
            const head = document.createElement("div");
            head.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:0.8rem";
            head.innerHTML = `<h3 style="margin:0;color:var(--ice)">${day.full}</h3><span class="pill ${dayScheds.length || dayRems.length ? "live" : ""}">${dayScheds.length + dayRems.length} items</span>`;
            card.appendChild(head);

            if (!dayScheds.length && !dayRems.length) {
                const empty = document.createElement("p");
                empty.className = "muted small";
                empty.style.margin = "0";
                empty.textContent = "Nothing scheduled yet.";
                card.appendChild(empty);
            } else {
                const ul = document.createElement("ul");
                ul.style.cssText = "list-style:none;padding:0;margin:0;display:grid;gap:0.5rem";

                dayScheds.forEach((s) => {
                    const li = document.createElement("li");
                    li.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:0.6rem;padding:0.5rem 0.65rem;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid var(--glass-line)";
                    li.innerHTML = `
                        <div>
                            <div style="font-weight:600">🗓️ ${s.title}</div>
                            <div class="muted small">${niceTime(s.start_time)}${s.end_time ? " – " + niceTime(s.end_time) : ""}${s.location ? " · " + s.location : ""}</div>
                        </div>
                        <button class="btn3d small danger" type="button" aria-label="Delete ${s.title}">✕</button>`;
                    li.querySelector("button").addEventListener("click", () => deleteSched(s.id));
                    ul.appendChild(li);
                });

                dayRems.forEach((r) => {
                    const li = document.createElement("li");
                    li.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:0.6rem;padding:0.5rem 0.65rem;border-radius:10px;background:rgba(255,180,84,0.08);border:1px solid rgba(255,180,84,0.28)";
                    li.innerHTML = `
                        <div>
                            <div style="font-weight:600">🔔 ${r.text}</div>
                            <div class="muted small">${niceTime(r.remind_at)} · ${r.repeat}</div>
                        </div>
                        <button class="btn3d small ghost" type="button" aria-label="Remove reminder">✕</button>`;
                    li.querySelector("button").addEventListener("click", () => deleteRem(r.id));
                    ul.appendChild(li);
                });

                card.appendChild(ul);
            }
            grid.appendChild(card);
        });

        // Show one-time / specific-date entries below if any exist
        const dated = schedules.filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.days || ""));
        const onceRems = reminders.filter((r) => !r.done && (!r.days && (r.repeat === "once" || !r.repeat)));
        if (dated.length || onceRems.length) {
            const extra = document.createElement("div");
            extra.className = "panel pad reveal in";
            extra.style.gridColumn = "1 / -1";
            extra.innerHTML = `<h3 style="margin-bottom:0.6rem;color:var(--amber)">Specific Dates &amp; One-Time Reminders</h3>`;
            const ul = document.createElement("ul");
            ul.style.cssText = "list-style:none;padding:0;margin:0;display:grid;gap:0.5rem";
            dated.forEach((s) => {
                const li = document.createElement("li");
                li.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0.65rem;border-radius:10px;background:rgba(255,255,255,0.04)";
                li.innerHTML = `<span>🗓️ <b>${s.title}</b> · ${s.days} ${niceTime(s.start_time)}</span><button class="btn3d small danger" type="button">✕</button>`;
                li.querySelector("button").addEventListener("click", () => deleteSched(s.id));
                ul.appendChild(li);
            });
            onceRems.forEach((r) => {
                const li = document.createElement("li");
                li.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0.65rem;border-radius:10px;background:rgba(255,180,84,0.08)";
                li.innerHTML = `<span>🔔 <b>${r.text}</b> · ${niceTime(r.remind_at)} (once)</span><button class="btn3d small ghost" type="button">✕</button>`;
                li.querySelector("button").addEventListener("click", () => deleteRem(r.id));
                ul.appendChild(li);
            });
            extra.appendChild(ul);
            grid.appendChild(extra);
        }
    }

    async function loadAll() {
        try {
            const [sr, rr] = await Promise.all([
                fetch("/api/schedules", { credentials: "same-origin" }),
                fetch("/api/reminders?pending_only=false", { credentials: "same-origin" }),
            ]);
            if (sr.status === 401 || rr.status === 401) { showLoginBanner(); return; }
            schedules = await sr.json();
            reminders = await rr.json();
            renderWeek();
        } catch { showLoginBanner(); }
    }

    function showLoginBanner() {
        $("#notLoggedIn").hidden = false;
        $("#mainSection").hidden = true;
    }

    async function deleteSched(id) {
        try {
            await fetch(`/api/schedules/${id}`, { method: "DELETE", credentials: "same-origin" });
            schedules = schedules.filter((s) => s.id !== id);
            renderWeek();
        } catch { setMsg("#schedMsg", "Could not delete.", "error"); }
    }

    async function deleteRem(id) {
        try {
            await fetch(`/api/reminders/${id}`, { method: "DELETE", credentials: "same-origin" });
            reminders = reminders.filter((r) => r.id !== id);
            renderWeek();
        } catch { setMsg("#wrMsg", "Could not delete reminder.", "error"); }
    }

    $("#schedForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = $("#scTitle").value.trim();
        const start = $("#scStart").value;
        if (!title) return setMsg("#schedMsg", "Enter a title.", "error");
        if (!start) return setMsg("#schedMsg", "Pick a start time.", "error");

        const checkedDays = [...document.querySelectorAll("input[name=days]:checked")].map((c) => c.value);
        const specificDate = $("#scDate").value;
        const days = specificDate || (checkedDays.length ? checkedDays.join(",") : "");
        if (!days) return setMsg("#schedMsg", "Select at least one day (Sun–Sat) or a specific date.", "error");

        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true; btn.textContent = "Saving…";
        try {
            const r = await fetch("/api/schedules", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    title, days, start_time: start,
                    end_time: $("#scEnd").value || "",
                    location: $("#scLocation").value.trim(),
                }),
                credentials: "same-origin",
            });
            const data = await r.json();
            if (!r.ok) throw new Error(data.detail || "Save failed");
            schedules.push({ id: data.id, title, days, start_time: start, end_time: $("#scEnd").value || "", location: $("#scLocation").value.trim() });
            renderWeek();
            e.target.reset();
            setMsg("#schedMsg", "Saved to your MongoDB timetable.", "ok");
        } catch (err) {
            setMsg("#schedMsg", err.message || "Could not save. Try again.", "error");
        } finally {
            btn.disabled = false; btn.textContent = "Save to Timetable";
        }
    });

    $("#weekRemForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = $("#wrText").value.trim();
        const time = $("#wrTime").value;
        const repeat = $("#wrRepeat").value;
        const checkedDays = [...document.querySelectorAll("input[name=remDays]:checked")].map((c) => c.value);

        if (!text) return setMsg("#wrMsg", "Enter reminder note.", "error");
        if (!time) return setMsg("#wrMsg", "Pick a time.", "error");
        if (repeat === "weekly" && !checkedDays.length) {
            return setMsg("#wrMsg", "Select at least one day for a weekly reminder.", "error");
        }

        const days = repeat === "daily" ? "daily" : checkedDays.join(",");
        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true; btn.textContent = "Saving…";
        try {
            const r = await fetch("/api/reminders", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text, remind_at: time, repeat, days }),
                credentials: "same-origin",
            });
            const data = await r.json();
            if (!r.ok) throw new Error(data.detail || "Save failed");
            reminders.push({ id: data.id, text, remind_at: time, repeat, days, done: false });
            renderWeek();
            e.target.reset();
            setMsg("#wrMsg", "Reminder saved to MongoDB.", "ok");
        } catch (err) {
            setMsg("#wrMsg", err.message || "Could not save reminder.", "error");
        } finally {
            btn.disabled = false; btn.textContent = "Save Reminder";
        }
    });

    fetch("/api/me", { credentials: "same-origin" })
        .then((r) => { if (!r.ok) throw 0; $("#mainSection").hidden = false; loadAll(); })
        .catch(() => showLoginBanner());
})();
