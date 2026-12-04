/* Friday: reminders page (js/reminders.js) */
(function () {
    "use strict";
    const $ = (s) => document.querySelector(s);
    let items = [];

    function setMsg(text, kind) {
        const el = $("#remMsg");
        el.textContent = text;
        el.className = "form-msg" + (kind === "error" ? " error" : kind === "ok" ? " ok" : "");
    }

    function niceTime(hhmm) {
        if (!hhmm) return "";
        const [h, m] = hhmm.split(":").map(Number);
        return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }

    function render() {
        const list = $("#remList");
        list.innerHTML = "";
        const pending = items.filter(r => !r.done);
        if (!pending.length) {
            list.innerHTML = '<li class="ct-empty">No active reminders. Add one above.</li>';
            return;
        }

        pending.forEach((r) => {
            const li = document.createElement("li");
            li.className = "card3d reveal";
            li.style.cursor = "default";
            li.innerHTML = `
                <div class="inner" style="display:flex;justify-content:space-between;align-items:start;gap:1rem">
                    <div class="task-text lift-1">
                        <div style="font-weight:700;display:flex;align-items:center;gap:0.4rem">
                            <span>🔔</span>
                            <span>${r.text}</span>
                        </div>
                        <div class="task-meta">
                            <span class="chip">${niceTime(r.remind_at)}</span>
                            <span class="chip">${r.repeat}</span>
                        </div>
                    </div>
                    <button class="btn3d small ghost lift-1" aria-label="Mark done: ${r.text}">✓ Done</button>
                </div>`;
            li.querySelector("button").addEventListener("click", () => markDone(r.id));
            list.appendChild(li);
        });

        if (window.FridayLayout) window.FridayLayout.refresh();
        document.querySelectorAll(".task-list .reveal").forEach(n => n.classList.add("in"));
    }

    async function load() {
        try {
            const r = await fetch("/api/reminders?pending_only=false", { credentials: "same-origin" });
            if (r.status === 401) { showLoginBanner(); return; }
            items = await r.json();
            render();
        } catch { showLoginBanner(); }
    }

    function showLoginBanner() {
        $("#notLoggedIn").hidden = false;
        $("#mainSection").hidden = true;
    }

    async function markDone(id) {
        try {
            await fetch(`/api/reminders/${id}/done`, { method: "POST", credentials: "same-origin" });
            items = items.map(r => r.id === id ? { ...r, done: 1 } : r);
            render();
        } catch { setMsg("Could not update reminder.", "error"); }
    }

    $("#remForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = $("#rmText").value.trim();
        const time = $("#rmTime").value;
        const repeat = $("#rmRepeat").value;

        if (!text) return setMsg("Enter reminder details.", "error");
        if (!time) return setMsg("Select a reminder time.", "error");

        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true; btn.textContent = "Setting…";
        try {
            const r = await fetch("/api/reminders", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text, remind_at: time, repeat }),
                credentials: "same-origin",
            });
            if (!r.ok) throw new Error((await r.json()).detail);
            const result = await r.json();
            items.push({ id: result.id, text, remind_at: time, repeat, done: 0 });
            render();
            $("#rmText").value = "";
            $("#rmTime").value = "";
            setMsg("Reminder scheduled.", "ok");
        } catch (err) {
            setMsg(err.message || "Could not save. Try again.", "error");
        } finally {
            btn.disabled = false; btn.textContent = "Set Reminder";
        }
    });

    fetch("/api/me", { credentials: "same-origin" })
        .then(r => { if (!r.ok) throw 0; $("#mainSection").hidden = false; load(); })
        .catch(() => showLoginBanner());
})();
