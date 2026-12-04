/*  Friday: profile page (js/profile.js)  */
(function () {
    "use strict";
    const $ = (s) => document.querySelector(s);

    function setMsg(text, kind) {
        const el = $("#profileMsg");
        el.textContent = text;
        el.className = "form-msg" + (kind === "error" ? " error" : kind === "ok" ? " ok" : "");
    }

    async function loadMe() {
        try {
            const r = await fetch("/api/me", { credentials: "same-origin" });
            if (!r.ok) throw new Error("not logged in");
            const data = await r.json();
            $("#notLoggedIn").hidden = true;
            $("#profileSection").hidden = false;
            $("#welcomeLine").textContent = `Hello, ${data.full_name}! Keep your info up to date so Friday knows you better.`;

            const p = data.profile || {};
            if (p.age)          $("#pfAge").value       = p.age;
            if (p.profession)   $("#pfProfession").value = p.profession;
            if (p.occupation)   $("#pfOccupation").value = p.occupation;
            if (p.interests)    $("#pfInterests").value  = p.interests;
            if (p.daily_routine) $("#pfRoutine").value   = p.daily_routine;
        } catch {
            $("#notLoggedIn").hidden = false;
            $("#profileSection").hidden = true;
            $("#welcomeLine").textContent = "Sign in to access your profile.";
        }
    }

    $("#profileForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = $("#profileSave");
        btn.disabled = true;
        btn.textContent = "Saving…";
        try {
            const body = {
                profession: $("#pfProfession").value.trim(),
                occupation: $("#pfOccupation").value.trim(),
                interests:  $("#pfInterests").value.trim(),
                daily_routine: $("#pfRoutine").value.trim(),
            };
            const age = parseInt($("#pfAge").value);
            if (!isNaN(age) && age > 0) body.age = age;

            const r = await fetch("/api/profile", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                credentials: "same-origin",
            });
            if (!r.ok) throw new Error((await r.json()).detail || "Save failed");
            setMsg("Profile saved! Friday will use this in its answers.", "ok");
        } catch (err) {
            setMsg(err.message || "Could not save. Try again.", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Save profile";
        }
    });

    $("#logoutBtn").addEventListener("click", async () => {
        await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
        localStorage.removeItem("friday.user");
        window.location.href = "account.html";
    });

    loadMe();
})();
