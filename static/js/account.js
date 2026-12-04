/*
  Friday: account page (js/account.js)
  Connected to MongoDB via /api/register and /api/login.
  Verifies details + basic onboarding info, then opens assistant.html.
*/
(function () {
    "use strict";

    const $ = (sel) => document.querySelector(sel);
    const params = new URLSearchParams(location.search);
    let mode = params.get("mode") === "signin" ? "signin" : "create";

    function setMsg(text, kind) {
        const el = $("#acctMsg");
        el.textContent = text;
        el.classList.toggle("error", kind === "error");
        el.classList.toggle("ok", kind === "ok");
    }

    function setMode(next) {
        mode = next;
        const create = mode === "create";
        $("#tabCreate").setAttribute("aria-selected", String(create));
        $("#tabSignin").setAttribute("aria-selected", String(!create));
        document.querySelectorAll("[data-for='create']").forEach((el) => { el.hidden = !create; });
        $("#acct-title").textContent = create ? "Create your account" : "Welcome back";
        $("#acctLead").textContent = create
            ? "Enter your details and basic profile info. After verification, Friday opens automatically."
            : "Sign in to load your MongoDB schedule and open Friday.";
        $("#acctSubmit").textContent = create ? "Verify & Open Friday" : "Sign in & Open Friday";
        $("#password").autocomplete = create ? "new-password" : "current-password";
        setMsg("");
        updateStrength();
    }

    function score(pw) {
        if (!pw) return 0;
        let s = 0;
        if (pw.length >= 8) s++;
        if (pw.length >= 12) s++;
        if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
        if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) s++;
        else if (/\d/.test(pw) && /[A-Za-z]/.test(pw) && s < 2) s = Math.max(s, 1);
        return Math.min(4, Math.max(1, s));
    }

    function updateStrength() {
        const pw = $("#password").value;
        const s = mode === "create" ? score(pw) : 0;
        $("#strength").dataset.s = String(s);
        $("#strength").hidden = mode !== "create";
        const labels = ["Use 8 or more characters with letters and numbers.", "Weak: add more characters.", "Fair: add numbers or capitals.", "Good.", "Strong."];
        $("#strengthText").textContent = labels[s];
    }

    function validate() {
        const email = $("#email").value.trim();
        const pw = $("#password").value;
        if (mode === "create") {
            const name = $("#fullName").value.trim();
            if (name.length < 2) return "Enter your full name (at least 2 characters).";
            if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
            if (pw.length < 8) return "Your password needs at least 8 characters.";
            if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Use both letters and numbers in your password.";
            if ($("#confirm").value !== pw) return "The two passwords don't match.";
            if (!$("#obCallName").value.trim()) return "Enter what Friday should call you (e.g. Boss or your name).";
            if (!$("#obWakeCmd").value.trim()) return "Enter a wake command to activate Friday (e.g. Wake up Friday).";
            if (!$("#terms").checked) return "Please tick the box to continue.";
            return "";
        }
        if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
        if (!pw) return "Enter your password.";
        return "";
    }

    function saveSession(data) {
        localStorage.setItem("friday.user", JSON.stringify({
            user_id: data.user_id,
            full_name: data.full_name,
            email: data.email,
        }));
        const p = data.profile || {};
        if (window.Store) {
            const current = window.Store.read(window.Store.SETTINGS_KEY, {});
            if (p.call_name) current.callName = p.call_name;
            if (p.wake_command) current.wakeCommand = p.wake_command;
            if (p.assistant_name) current.assistantName = p.assistant_name;
            window.Store.write(window.Store.SETTINGS_KEY, current);
        }
    }

    async function submit(e) {
        e.preventDefault();
        const problem = validate();
        if (problem) return setMsg(problem, "error");

        const btn = $("#acctSubmit");
        btn.disabled = true;
        btn.textContent = mode === "create" ? "Verifying & creating…" : "Signing in…";
        setMsg("");

        try {
            const url = mode === "create" ? "/api/register" : "/api/login";
            const ageVal = parseInt($("#obAge").value, 10);
            const body = mode === "create"
                ? {
                    full_name: $("#fullName").value.trim(),
                    email: $("#email").value.trim(),
                    password: $("#password").value,
                    age: !isNaN(ageVal) && ageVal >= 5 ? ageVal : null,
                    profession: $("#obProfession").value.trim(),
                    occupation: $("#obOccupation").value.trim(),
                    call_name: $("#obCallName").value.trim(),
                    wake_command: $("#obWakeCmd").value.trim(),
                    daily_routine: $("#obRoutine").value.trim(),
                }
                : { email: $("#email").value.trim(), password: $("#password").value };

            const resp = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                credentials: "same-origin",
            });

            const data = await resp.json();
            if (!resp.ok) {
                setMsg(data.detail || "Something went wrong. Try again.", "error");
                return;
            }

            saveSession(data);
            setMsg(
                mode === "create"
                    ? `Verified! Welcome, ${data.full_name}. Opening Friday Assistant…`
                    : `Welcome back, ${data.full_name}! Opening Friday Assistant…`,
                "ok"
            );
            setTimeout(() => { window.location.href = "assistant.html"; }, 900);
        } catch (err) {
            setMsg("Could not reach the server. Is uvicorn running?", "error");
        } finally {
            btn.disabled = false;
            btn.textContent = mode === "create" ? "Verify & Open Friday" : "Sign in & Open Friday";
        }
    }

    $("#tabCreate").addEventListener("click", () => setMode("create"));
    $("#tabSignin").addEventListener("click", () => setMode("signin"));
    $("#accountForm").addEventListener("submit", submit);
    $("#password").addEventListener("input", updateStrength);
    $("#pwToggle").addEventListener("click", () => {
        const input = $("#password");
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        $("#confirm").type = show ? "text" : "password";
        $("#pwToggle").textContent = show ? "Hide" : "Show";
        $("#pwToggle").setAttribute("aria-pressed", String(show));
        $("#pwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
    });

    $("#fullName").addEventListener("input", (e) => {
        const val = e.target.value.trim();
        $("#idName").textContent = val || "Your name";
        if (!$("#obCallName").dataset.touched && val) {
            $("#obCallName").value = val.split(/\s+/)[0];
        }
    });
    $("#obCallName").addEventListener("input", () => { $("#obCallName").dataset.touched = "1"; });
    $("#email").addEventListener("input", (e) => { $("#idEmail").textContent = e.target.value.trim() || "you@example.com"; });

    setMode(mode);
})();
