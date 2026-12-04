/*
  Friday: account page (js/account.js)

  For now this only VALIDATES the form. It saves nothing and sends nothing: no password is ever
  written to storage. When the online database is connected (next build step), the two
  placeholder calls in submit() below become real sign-up and sign-in calls.
*/
(function () {
    "use strict";

    const $ = (sel) => document.querySelector(sel);
    let mode = "create"; // "create" | "signin"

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
            ? "Your schedule, tasks and contacts will sync across your phone, laptop and earbuds."
            : "Sign in to pick up where you left off.";
        $("#acctSubmit").textContent = create ? "Create account" : "Sign in";
        $("#password").autocomplete = create ? "new-password" : "current-password";
        setMsg("");
        updateStrength();
    }

    // 0 = empty, 1 = weak ... 4 = strong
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
            if (name.length < 2) return "Enter your name (at least 2 characters).";
            if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
            if (pw.length < 8) return "Your password needs at least 8 characters.";
            if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Use both letters and numbers in your password.";
            if ($("#confirm").value !== pw) return "The two passwords don’t match.";
            if (!$("#terms").checked) return "Please tick the box to continue.";
            return "";
        }
        if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email address.";
        if (!pw) return "Enter your password.";
        return "";
    }

    function submit(e) {
        e.preventDefault();
        const problem = validate();
        if (problem) return setMsg(problem, "error");
        // Placeholder: the real sign-up / sign-in call goes here once the online database is connected.
        setMsg(
            mode === "create"
                ? "Looks good! Accounts switch on in the next build step, so nothing was created or saved yet."
                : "Details look fine. Sign-in switches on in the next build step.",
            "ok"
        );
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

    // the 3D ID card follows what you type (textContent only, so nothing you type can run as code)
    $("#fullName").addEventListener("input", (e) => { $("#idName").textContent = e.target.value.trim() || "Your name"; });
    $("#email").addEventListener("input", (e) => { $("#idEmail").textContent = e.target.value.trim() || "you@example.com"; });

    setMode("create");
})();