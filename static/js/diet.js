/* Friday: diet & lifestyle page (js/diet.js) */
(function () {
    "use strict";
    const $ = (s) => document.querySelector(s);
    let items = [];

    const typeIcons = {
        meal: "🥗",
        water: "💧",
        exercise: "🏋️",
        sleep: "🛌",
        goal: "🎯"
    };

    function setMsg(text, kind) {
        const el = $("#dietMsg");
        el.textContent = text;
        el.className = "form-msg" + (kind === "error" ? " error" : kind === "ok" ? " ok" : "");
    }

    function niceTime(hhmm) {
        if (!hhmm) return "";
        const [h, m] = hhmm.split(":").map(Number);
        return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }

    function render() {
        const list = $("#dietList");
        list.innerHTML = "";
        if (!items.length) {
            list.innerHTML = '<li class="ct-empty">No diet or lifestyle entries yet. Add your first routine above.</li>';
            return;
        }

        items.forEach((d) => {
            const icon = typeIcons[d.entry_type] || "✨";
            const li = document.createElement("li");
            li.className = "card3d reveal";
            li.style.cursor = "default";
            li.innerHTML = `
                <div class="inner" style="display:flex;justify-content:space-between;align-items:start;gap:1rem">
                    <div class="task-text lift-1">
                        <div style="font-weight:700;display:flex;align-items:center;gap:0.4rem">
                            <span>${icon}</span>
                            <span>${d.label}</span>
                        </div>
                        <div class="task-meta">
                            <span class="chip">${d.entry_type.toUpperCase()}</span>
                            ${d.time_of_day ? `<span class="chip">${niceTime(d.time_of_day)}</span>` : ""}
                            ${d.days ? `<span class="chip">${d.days}</span>` : ""}
                            ${d.notes ? `<span class="chip">${d.notes}</span>` : ""}
                        </div>
                    </div>
                    <button class="btn3d small danger lift-1" aria-label="Delete ${d.label}">✕</button>
                </div>`;
            li.querySelector("button").addEventListener("click", () => deleteItem(d.id));
            list.appendChild(li);
        });

        if (window.FridayLayout) window.FridayLayout.refresh();
        document.querySelectorAll(".task-list .reveal").forEach(n => n.classList.add("in"));
    }

    async function load() {
        try {
            const r = await fetch("/api/diet", { credentials: "same-origin" });
            if (r.status === 401) { showLoginBanner(); return; }
            items = await r.json();
            render();
        } catch { showLoginBanner(); }
    }

    function showLoginBanner() {
        $("#notLoggedIn").hidden = false;
        $("#mainSection").hidden = true;
    }

    async function deleteItem(id) {
        try {
            await fetch(`/api/diet/${id}`, { method: "DELETE", credentials: "same-origin" });
            items = items.filter(d => d.id !== id);
            render();
        } catch { setMsg("Could not delete. Try again.", "error"); }
    }

    $("#dietForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const type = $("#dtType").value;
        const label = $("#dtLabel").value.trim();
        const time = $("#dtTime").value || null;
        const days = $("#dtDays").value.trim() || "daily";
        const notes = $("#dtNotes").value.trim();

        if (!label) return setMsg("Enter a description or label.", "error");

        const btn = e.target.querySelector("button[type=submit]");
        btn.disabled = true; btn.textContent = "Saving…";
        try {
            const r = await fetch("/api/diet", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ entry_type: type, label, time_of_day: time, days, notes }),
                credentials: "same-origin",
            });
            if (!r.ok) throw new Error((await r.json()).detail);
            const result = await r.json();
            items.push({ id: result.id, entry_type: type, label, time_of_day: time, days, notes });
            render();
            $("#dtLabel").value = "";
            $("#dtTime").value = "";
            $("#dtNotes").value = "";
            setMsg("Routine item saved.", "ok");
        } catch (err) {
            setMsg(err.message || "Could not save. Try again.", "error");
        } finally {
            btn.disabled = false; btn.textContent = "Save Routine Item";
        }
    });

    // init check
    fetch("/api/me", { credentials: "same-origin" })
        .then(r => { if (!r.ok) throw 0; $("#mainSection").hidden = false; load(); })
        .catch(() => showLoginBanner());
})();
