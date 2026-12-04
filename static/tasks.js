/*
  Friday: daily tasks page (js/tasks.js)
  Tasks are saved per day through Store.tasks (this browser only for now).
*/
(function () {
    "use strict";

    const $ = (sel) => document.querySelector(sel);
    const T = window.Store.tasks;
    let tasks = T.load();
    let day = T.todayISO();

    function toDate(iso) {
        const [y, m, d] = iso.split("-").map(Number);
        return new Date(y, m - 1, d);
    }
    function dayLabel(iso) {
        const today = T.todayISO();
        if (iso === today) return "Today";
        if (iso === T.addDays(today, 1)) return "Tomorrow";
        if (iso === T.addDays(today, -1)) return "Yesterday";
        return toDate(iso).toLocaleDateString(undefined, { weekday: "long" });
    }
    function niceTime(hhmm) {
        const [h, m] = hhmm.split(":").map(Number);
        return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    function save() { T.save(tasks); }

    function setMsg(text, kind) {
        const el = $("#taskMsg");
        el.textContent = text;
        el.classList.toggle("error", kind === "error");
        el.classList.toggle("ok", kind === "ok");
    }

    function button(label, cls, onClick, aria) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn3d small " + cls;
        b.textContent = label;
        if (aria) b.setAttribute("aria-label", aria);
        b.addEventListener("click", onClick);
        return b;
    }

    function itemEl(t) {
        const li = document.createElement("li");
        li.className = "card3d task-item reveal" + (t.done ? " done" : "") + (t.priority === "high" ? " high" : "");
        li.dataset.id = t.id;
        const inner = document.createElement("div");
        inner.className = "inner";

        const box = document.createElement("input");
        box.type = "checkbox";
        box.className = "cb3d lift-2";
        box.checked = t.done;
        box.setAttribute("aria-label", (t.done ? "Mark not done: " : "Mark done: ") + t.text);
        box.addEventListener("change", () => toggle(t.id));

        const text = document.createElement("div");
        text.className = "task-text lift-1";
        const line = document.createElement("div");
        line.textContent = t.text;
        text.append(line);
        if (t.time || t.priority === "high") {
            const meta = document.createElement("div");
            meta.className = "task-meta";
            if (t.time) { const c = document.createElement("span"); c.className = "chip"; c.textContent = niceTime(t.time); meta.append(c); }
            if (t.priority === "high") { const c = document.createElement("span"); c.className = "chip high"; c.textContent = "High"; meta.append(c); }
            text.append(meta);
        }

        const actions = document.createElement("div");
        actions.className = "ct-actions lift-1";
        if (!t.done) actions.append(button("Next day", "ghost", () => move(t.id, 1), "Move to the next day: " + t.text));
        actions.append(button("✕", "danger", () => remove(t.id), "Delete: " + t.text));

        inner.append(box, text, actions);
        li.append(inner);
        return li;
    }

    function sortTodo(a, b) {
        if (a.priority !== b.priority) return a.priority === "high" ? -1 : 1;
        if (a.time && b.time) return a.time.localeCompare(b.time);
        if (a.time || b.time) return a.time ? -1 : 1;
        return 0; // keep the order they were added
    }

    function fill(list, items, emptyText) {
        list.textContent = "";
        if (!items.length) {
            const li = document.createElement("li");
            li.className = "ct-empty";
            li.textContent = emptyText;
            list.append(li);
            return;
        }
        items.forEach((t) => list.append(itemEl(t)));
    }

    function render() {
        const today = T.todayISO();
        const mine = tasks.filter((t) => t.date === day);
        const todo = mine.filter((t) => !t.done).sort(sortTodo);
        const done = mine.filter((t) => t.done);

        const pct = mine.length ? Math.round((done.length / mine.length) * 100) : 0;
        $("#ring").style.setProperty("--p", String(pct));
        $("#ring").setAttribute("aria-label", pct + " percent done");
        $("#ringPct").textContent = pct + "%";
        $("#ringText").textContent = mine.length ? done.length + " of " + mine.length + " done" : "no tasks yet";

        $("#dayLabel").textContent = dayLabel(day);
        $("#dayDate").textContent = toDate(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
        $("#dayPick").value = day;
        $("#todoCount").textContent = todo.length ? "(" + todo.length + ")" : "";
        $("#doneCount").textContent = done.length ? "(" + done.length + ")" : "";

        fill($("#todoList"), todo, mine.length ? "All done here. Nice work." : "No tasks for this day yet. Add one above.");
        fill($("#doneList"), done, "Nothing completed yet.");

        const overdue = day === today ? tasks.filter((t) => t.date < today && !t.done) : [];
        $("#overdue").hidden = !overdue.length;
        if (overdue.length) {
            $("#overdueText").textContent = "You have " + overdue.length + " unfinished " + (overdue.length === 1 ? "task" : "tasks") + " from earlier days.";
        }

        $("#clearDone").disabled = !done.length;
        if (window.FridayLayout) window.FridayLayout.refresh();
        document.querySelectorAll(".task-list .reveal").forEach((n) => n.classList.add("in"));
    }

    function toggle(id) {
        tasks = tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
        save();
        render();
    }
    function remove(id) {
        tasks = tasks.filter((t) => t.id !== id);
        save();
        render();
    }
    function move(id, delta) {
        tasks = tasks.map((t) => (t.id === id ? { ...t, date: T.addDays(t.date, delta) } : t));
        save();
        render();
        setMsg("Moved to " + dayLabel(T.addDays(day, delta)).toLowerCase() + ".", "ok");
    }
    function goTo(iso) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) { day = iso; render(); }
    }

    $("#taskForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const text = $("#taskText").value.trim().replace(/\s+/g, " ");
        const time = $("#taskTime").value;
        const priority = $("#taskPriority").value === "high" ? "high" : "normal";
        if (!text) return setMsg("Write what you need to do first.", "error");
        if (tasks.filter((t) => t.date === day).length >= T.max) return setMsg("That day already has " + T.max + " tasks. Finish or delete some first.", "error");
        tasks.push({ id: T.newId(), text: text.slice(0, 120), date: day, time: /^\d{2}:\d{2}$/.test(time) ? time : "", priority, done: false });
        if (!T.save(tasks)) return setMsg("Your browser blocked saving. Check that storage is allowed for this site.", "error");
        $("#taskText").value = "";
        $("#taskTime").value = "";
        $("#taskPriority").value = "normal";
        $("#taskText").focus();
        render();
        setMsg("Added to " + dayLabel(day).toLowerCase() + ".", "ok");
    });

    $("#dayPrev").addEventListener("click", () => goTo(T.addDays(day, -1)));
    $("#dayNext").addEventListener("click", () => goTo(T.addDays(day, 1)));
    $("#dayToday").addEventListener("click", () => goTo(T.todayISO()));
    $("#dayPick").addEventListener("change", (e) => goTo(e.target.value));
    $("#clearDone").addEventListener("click", () => {
        const n = tasks.filter((t) => t.date === day && t.done).length;
        tasks = tasks.filter((t) => !(t.date === day && t.done));
        save();
        render();
        setMsg(n ? "Cleared " + n + " completed " + (n === 1 ? "task" : "tasks") + "." : "", n ? "ok" : "");
    });
    $("#overdueMove").addEventListener("click", () => {
        const today = T.todayISO();
        tasks = tasks.map((t) => (t.date < today && !t.done ? { ...t, date: today } : t));
        save();
        render();
        setMsg("Moved your unfinished tasks to today.", "ok");
    });

    render();
})();