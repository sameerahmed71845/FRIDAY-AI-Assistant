/*
  Friday: contacts page (js/contacts.js)
  Add, edit and delete up to 10 quick-dial contacts. Saved through Store.contacts (this browser only).
  The Assistant page reads the same list when you say "call <name>".
*/
(function () {
    "use strict";

    const $ = (sel) => document.querySelector(sel);
    const C = window.Store.contacts;
    let contacts = C.load();
    let editingId = null;

    function setMsg(text, kind) {
        const el = $("#ctMsg");
        el.textContent = text;
        el.classList.toggle("error", kind === "error");
        el.classList.toggle("ok", kind === "ok");
    }

    function initials(name) {
        const parts = name.trim().split(/\s+/).filter(Boolean);
        const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || "?").slice(0, 2);
        return letters.toUpperCase();
    }

    function button(label, cls, onClick) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn3d small " + cls;
        b.textContent = label;
        b.addEventListener("click", onClick);
        return b;
    }

    function render() {
        const list = $("#ctList");
        list.textContent = "";
        if (!contacts.length) {
            const li = document.createElement("li");
            li.className = "ct-empty panel pad";
            li.textContent = "No contacts yet. Add your first one on the right.";
            list.append(li);
        }
        contacts.forEach((c, i) => {
            const li = document.createElement("li");
            li.className = "card3d ct-item reveal";
            const inner = document.createElement("div");
            inner.className = "inner";

            const avatar = document.createElement("div");
            avatar.className = "avatar lift-2" + (i % 3 ? " c" + (i % 3) : "");
            avatar.textContent = initials(c.name);
            avatar.setAttribute("aria-hidden", "true");

            const info = document.createElement("div");
            info.className = "ct-info lift-1";
            const name = document.createElement("div");
            name.className = "ct-name";
            name.textContent = c.name;
            const num = document.createElement("div");
            num.className = "ct-num";
            num.textContent = c.number + (c.aliases.length ? ", also: " + c.aliases.join(", ") : "");
            info.append(name, num);

            const actions = document.createElement("div");
            actions.className = "ct-actions lift-1";
            const call = document.createElement("a");
            call.className = "btn3d small";
            call.href = "tel:" + c.number; // validated: digits with an optional leading +
            call.textContent = "Call";
            call.setAttribute("aria-label", "Call " + c.name);
            actions.append(call, button("Edit", "ghost", () => edit(c.id)), button("Delete", "danger", () => remove(c.id)));

            inner.append(avatar, info, actions);
            li.append(inner);
            list.append(li);
        });

        $("#ctCount").textContent = contacts.length + " of " + C.max + " saved";
        const meter = $("#ctMeter");
        meter.style.setProperty("--p", (contacts.length / C.max) * 100 + "%");
        meter.classList.toggle("warn", contacts.length >= C.max - 1);
        $("#ctSave").disabled = !editingId && contacts.length >= C.max;
        if (window.FridayLayout) window.FridayLayout.refresh();
        list.querySelectorAll(".reveal").forEach((n) => n.classList.add("in"));
    }

    function resetForm() {
        editingId = null;
        $("#ctName").value = "";
        $("#ctNumber").value = "";
        $("#ctAliases").value = "";
        $("#ctSave").textContent = "Save contact";
        $("#form-h").textContent = "Add a contact";
        $("#ctCancelEdit").hidden = true;
    }

    function edit(id) {
        const c = contacts.find((x) => x.id === id);
        if (!c) return;
        editingId = id;
        $("#ctName").value = c.name;
        $("#ctNumber").value = c.number;
        $("#ctAliases").value = (c.aliases || []).join(", ");
        $("#ctSave").textContent = "Update contact";
        $("#form-h").textContent = "Edit " + c.name;
        $("#ctCancelEdit").hidden = false;
        $("#ctSave").disabled = false;
        $("#ctName").focus();
        setMsg("");
    }

    function remove(id) {
        const c = contacts.find((x) => x.id === id);
        if (!c || !window.confirm("Delete " + c.name + " from your quick contacts?")) return;
        contacts = contacts.filter((x) => x.id !== id);
        C.save(contacts);
        if (editingId === id) resetForm();
        render();
        setMsg("Deleted " + c.name + ".", "ok");
    }

    function submit(e) {
        e.preventDefault();
        const name = $("#ctName").value.trim().replace(/\s+/g, " ");
        const number = C.cleanNumber($("#ctNumber").value);
        const aliases = $("#ctAliases").value.split(",").map((a) => a.trim()).filter(Boolean).slice(0, 3).map((a) => a.slice(0, 24));

        if (!C.validName(name)) return setMsg("Enter a name: letters and numbers, up to 24 characters.", "error");
        if (!number) return setMsg("Enter a valid number: 5 to 15 digits, with an optional + at the start.", "error");
        if (!editingId && contacts.length >= C.max) return setMsg("You already have " + C.max + " contacts. Delete one first.", "error");
        if (contacts.some((c) => c.id !== editingId && C.norm(c.name) === C.norm(name))) {
            return setMsg(name + " is already saved. Use Edit to change it.", "error");
        }

        if (editingId) {
            contacts = contacts.map((c) => (c.id === editingId ? { ...c, name, number, aliases } : c));
        } else {
            contacts.push({ id: C.newId(), name, number, aliases });
        }
        if (!C.save(contacts)) return setMsg("Your browser blocked saving. Check that storage is allowed for this site.", "error");
        resetForm();
        render();
        setMsg("Saved " + name + ". Try saying: “call " + name + "”.", "ok");
    }

    $("#ctForm").addEventListener("submit", submit);
    $("#ctCancelEdit").addEventListener("click", () => { resetForm(); render(); setMsg(""); });
    render();
})();