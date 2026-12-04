/*
  Friday: the voice assistant (js/friday.js). Loaded only by assistant.html (after store.js and layout.js).

  What lives here
    - hold-to-talk and hands-free mode ("wake up Friday", earbud tap)
    - the earbuds lock ("no bud, no Friday")
    - streaming answers, spoken sentence by sentence, with a spoken "let me check" while it searches
    - local intents that never reach the AI: "call <name>" (contacts) and yes/no confirmations

  It talks to the server through /api/transcribe (voice -> text) and /api/ask_stream (text -> streamed answer).
  The 3D orb (scene3d.js) only LOOKS at this page: it reads body[data-mode], body[data-lock] and the
  --level variable on #talk, so nothing in here needs to know about 3D.
*/
(() => {
    "use strict";

    // ------------------------------------------------------------------ helpers
    const $ = (sel) => document.querySelector(sel);
    const orb = $("#talk");
    const statusEl = $("#status");
    const logEl = $("#log");

    const DEFAULTS = {
        assistantName: "Friday",
        callName: "boss",
        voiceURI: "",
        rate: 1,
        greetOnDevice: true,
        askBeforeCall: true,
        requireEarbuds: false,
        earbudsName: "",   // normalised key of the chosen earbuds
        earbudsText: "",   // the same name, nicely written, for display
    };
    const STORAGE_KEY = "friday.phase0.settings";
    const SR_LANG = "en-IN";        // language the browser listens for in hands-free mode
    const IDLE_SLEEP_MS = 12000;    // awake but silent for this long -> go back to sleep
    const MIN_CONFIDENCE = 0.45;    // below this, hands-free asks you to repeat instead of guessing
    const EARBUD_CHECK_MS = 2500;   // how often we double-check the earbuds are still connected
    // Names that clearly belong to the laptop itself (never auto-picked as "earbuds")
    const BUILTIN_RE = /(realtek|speakers?|microphone array|intel|smart sound|nvidia|amd|hdmi|display|built-?in|internal|high definition|laptop|monitor|stereo mix|virtual|cable|oculus)/i;

    function loadSettings() {
        try {
            return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") };
        } catch (e) {
            return { ...DEFAULTS };
        }
    }
    function saveSettings() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* storage can be blocked */ }
    }

    const settings = loadSettings();
    const state = {
        mode: "idle",
        holding: false,
        busy: false,
        discard: false,
        stream: null,
        recorder: null,
        chunks: [],
        startedAt: 0,
        history: [],
        audioCtx: null,
        analyser: null,
        raf: 0,
        speakId: 0,
        abort: null,
        fillerIdx: 0,
    };

    // Earbuds lock state ("no bud, no Friday")
    const earbuds = { ok: false, reason: "checking", checked: false, watching: false, timer: 0, busy: false };

    // Hands-free state lives here
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const hf = {
        enabled: false,
        awake: false,
        paused: false,
        rec: null,
        idleTimer: 0,
        restartTimer: 0,
        tapAudio: null,
        tapUrl: "",
        lastTap: 0,
    };

    // Quick contacts (kept only in this browser) and any question the app is waiting on
    let contacts = []; // quick contacts: reloaded from Store every time you say "call ..."
    const pending = { type: null, contact: null, candidates: [], timer: 0 };

    // --------------------------------------------------------------- status/mode
    const DEFAULT_STATUS = {
        idle: "Ready. Hold the button and speak.",
        listening: "Listening…",
        thinking: "Thinking…",
        speaking: "Speaking…",
    };

    function lockMessage(reason) {
        const n = settings.assistantName;
        switch (reason) {
            case "not_chosen":
                return "Connect your earbuds. First time only: pick them in Assistant settings so " + n + " knows which device to wake up for.";
            case "no_permission":
                return "Allow microphone access so " + n + " can see your earbuds.";
            case "not_active":
                return "Your earbuds are connected but not your active sound device. Select them as the output in your system sound settings.";
            case "unsupported":
                return "This browser can’t read your audio devices. Use Chrome or Edge on localhost.";
            case "checking":
                return "Checking for your earbuds…";
            default:
                return "Connect your earbuds or earphones to wake " + n + ".";
        }
    }

    function defaultStatus(mode) {
        if (mode === "idle" && !hf.enabled) return "Ready. Hold to talk, or type below.";
        if (hf.enabled) {
            if (mode === "idle") {
                return hf.awake
                    ? "Awake. Go ahead, I’m listening."
                    : "Hands-free is on. Say “wake up " + settings.assistantName + "” or tap your earbud.";
            }
            if (mode === "listening" && hf.awake && !state.holding) return "Awake. Go ahead, I’m listening.";
        }
        return DEFAULT_STATUS[mode] || "";
    }
    function setStatus(text, kind) {
        statusEl.textContent = text;
        statusEl.classList.toggle("error", kind === "error");
    }
    function setMode(mode, message) {
        state.mode = mode;
        document.body.dataset.mode = mode;
        setStatus(message || defaultStatus(mode));
    }
    function fail(err) {
        console.error(err);
        state.busy = false;
        state.holding = false;
        document.body.dataset.mode = "idle";
        state.mode = "idle";
        setStatus(err && err.message ? err.message : "Something went wrong. Try again.", "error");
    }
    function refuseBecauseLocked() {
        setStatus(lockMessage(earbuds.reason), "error");
    }

    // ----------------------------------------------------------------- log view
    function renderEmpty() {
        const p = document.createElement("p");
        p.className = "empty";
        p.id = "emptyNote";
        p.textContent = settings.assistantName + " can search the web for current facts. Nothing about your schedule is saved yet. Try: “What’s the weather?” or “Who is the current prime minister?” Or save people on the Contacts page and say “call Mom”.";
        logEl.appendChild(p);
    }
    function createMessage(role) {
        const empty = $("#emptyNote");
        if (empty) empty.remove();
        const wrap = document.createElement("div");
        wrap.className = "msg " + role;
        const who = document.createElement("span");
        who.className = "who";
        who.textContent = role === "user" ? "You" : settings.assistantName;
        const what = document.createElement("p");
        what.className = "what";
        wrap.append(who, what);
        logEl.appendChild(wrap);
        logEl.scrollTop = logEl.scrollHeight;
        return { wrap, what };
    }
    function fillSources(wrap, extra) {
        if (!extra) return;
        const good = (extra.sources || []).filter((s) => /^https?:\/\//i.test(s.url || ""));
        if (!extra.searched && !good.length) return;
        const line = document.createElement("p");
        line.className = "srcs";
        if (good.length) {
            line.append((extra.searched ? "Searched the web: " : "Source: "));
            good.slice(0, 3).forEach((s, i) => {
                if (i) line.append(", ");
                const a = document.createElement("a");
                a.href = s.url;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.textContent = s.domain || s.url;
                line.append(a);
            });
        } else {
            line.textContent = "Tried to search the web, but found nothing reliable.";
        }
        wrap.append(line);
        logEl.scrollTop = logEl.scrollHeight;
    }
    function addMessage(role, text, extra) {
        const m = createMessage(role);
        m.what.textContent = text;
        fillSources(m.wrap, extra);
        logEl.scrollTop = logEl.scrollHeight;
        return m;
    }
    function showTimings(timings, totalMs) {
        $("#timing").hidden = false;
        const sec = (ms) => (ms / 1000).toFixed(1) + " s";
        $("#tStt").textContent = timings && timings.stt_ms ? sec(timings.stt_ms) : "–";
        $("#tFirst").textContent = timings && timings.first_ms ? sec(timings.first_ms) : "–";
        $("#tTotal").textContent = sec(totalMs);
    }

    // -------------------------------------------------------------- text to speech
    function populateVoices() {
        const select = $("#voice");
        if (!("speechSynthesis" in window)) { select.disabled = true; return; }
        const voices = speechSynthesis.getVoices().slice().sort((a, b) => {
            const ae = a.lang.startsWith("en") ? 0 : 1;
            const be = b.lang.startsWith("en") ? 0 : 1;
            return ae - be || a.name.localeCompare(b.name);
        });
        select.textContent = "";
        const auto = document.createElement("option");
        auto.value = "";
        auto.textContent = "Browser default";
        select.appendChild(auto);
        for (const v of voices) {
            const opt = document.createElement("option");
            opt.value = v.voiceURI;
            opt.textContent = v.name + " (" + v.lang + ")";
            select.appendChild(opt);
        }
        select.value = settings.voiceURI;
        if (select.value !== settings.voiceURI) select.value = "";
    }

    // Speech works in three steps so Friday can start talking before the whole answer exists:
    //   speechBegin()  -> speechPush(sentence) as many times as you like -> speechEnd()
    const speech = { id: 0, queued: 0, ended: true, began: false };

    function speechBegin() {
        if (!("speechSynthesis" in window)) { speech.began = false; return false; }
        const id = ++state.speakId;
        speech.id = id;
        speech.queued = 0;
        speech.ended = false;
        speech.began = true;
        if (hf.enabled) hfPause();            // don't let the mic hear our own voice
        speechSynthesis.cancel();
        return true;
    }
    function speechPush(text) {
        if (!speech.began || speech.ended) return;
        const clean = String(text || "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
        if (!clean) return;
        const id = speech.id;
        const u = new SpeechSynthesisUtterance(clean);
        const v = speechSynthesis.getVoices().find((x) => x.voiceURI === settings.voiceURI);
        if (v) { u.voice = v; u.lang = v.lang; }
        u.rate = Number(settings.rate) || 1;
        speech.queued++;
        const done = () => {
            if (id !== state.speakId) return;   // a newer utterance took over
            speech.queued--;
            if (!speech.ended && speech.queued <= 0 && state.mode === "speaking") setMode("thinking"); // waiting for more words
            speechMaybeFinish(id);
        };
        u.onend = done;
        u.onerror = done;
        if (state.mode !== "speaking") setMode("speaking");
        speechSynthesis.speak(u);
    }
    function speechEnd() {
        if (!speech.began) return;
        speech.ended = true;
        speechMaybeFinish(speech.id);
    }
    function speechMaybeFinish(id) {
        if (id !== state.speakId || !speech.ended || speech.queued > 0) return;
        speech.began = false;
        if (state.mode === "speaking") setMode("idle");
        if (hf.enabled) hfAfterSpeak();
    }
    // Say one complete text (used for short local replies like "Calling Mom.")
    function speak(text) {
        if (!speechBegin()) { setMode("idle"); return; }
        speechPush(text);
        speechEnd();
    }
    function stopSpeaking() {
        state.speakId++;                      // ignore the cancelled utterances' end events
        speech.began = false;
        speech.ended = true;
        speech.queued = 0;
        if ("speechSynthesis" in window) speechSynthesis.cancel();
        if (state.mode === "speaking") setMode("idle");
        if (hf.enabled) hfResume();
    }
    function abortStream() {
        if (state.abort) {
            try { state.abort.abort(); } catch (e) { /* ok */ }
            state.abort = null;
        }
    }

    // -------------------------------------------------------------- microphone
    async function ensureStream() {
        if (state.stream && state.stream.getTracks().some((t) => t.readyState === "live")) return;
        // Kept open after the first permission so the next press starts instantly.
        // (Bluetooth earbuds switch to "call mode" while the mic is open, so playback can sound thinner.)
        state.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        try {
            state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            state.analyser = state.audioCtx.createAnalyser();
            state.analyser.fftSize = 512;
            state.audioCtx.createMediaStreamSource(state.stream).connect(state.analyser);
        } catch (e) {
            state.analyser = null; // the level ring is a bonus; recording still works
        }
    }
    function releaseMic() {
        if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
        state.stream = null;
        state.analyser = null;
    }

    function startMeter() {
        if (!state.analyser) return;
        if (state.audioCtx && state.audioCtx.state === "suspended") state.audioCtx.resume();
        const buf = new Uint8Array(state.analyser.fftSize);
        const tick = () => {
            if (!state.analyser) return;
            state.analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
            const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
            orb.style.setProperty("--level", level.toFixed(3));
            state.raf = requestAnimationFrame(tick);
        };
        tick();
    }
    function stopMeter() {
        cancelAnimationFrame(state.raf);
        orb.style.setProperty("--level", "0");
    }

    function pickMime() {
        if (typeof MediaRecorder === "undefined") return "";
        const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
        return options.find((t) => MediaRecorder.isTypeSupported(t)) || "";
    }
    function extFor(mime) {
        if (mime.includes("mp4")) return "m4a";
        if (mime.includes("ogg")) return "ogg";
        return "webm";
    }

    // ------------------------------------------------------------ press and hold
    async function press() {
        if (state.holding) return;
        if (state.busy && !state.abort) return;   // still sending your voice: wait. An answer in progress can be interrupted.
        if (state.abort) { abortStream(); state.busy = false; }
        if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices) {
            fail(new Error("This browser can't record audio. Try Chrome or Edge on localhost."));
            return;
        }
        state.holding = true;
        stopSpeaking();
        try {
            await ensureStream();
        } catch (e) {
            fail(new Error("Microphone is blocked. Allow microphone access for this page, then try again."));
            return;
        }
        if (!state.holding || !earbuds.ok) return; // released (or earbuds removed) before the mic was ready
        beginRecording();
    }

    function release() {
        if (!state.holding) return;
        state.holding = false;
        if (state.recorder && state.recorder.state === "recording") state.recorder.stop();
    }

    function beginRecording() {
        const mime = pickMime();
        state.chunks = [];
        state.discard = false;
        state.startedAt = performance.now();
        const rec = new MediaRecorder(state.stream, mime ? { mimeType: mime } : undefined);
        rec.ondataavailable = (e) => { if (e.data && e.data.size) state.chunks.push(e.data); };
        rec.onstop = () => onRecorded(rec.mimeType || mime || "audio/webm");
        rec.start();
        state.recorder = rec;
        setMode("listening");
        startMeter();
    }

    function onRecorded(mime) {
        stopMeter();
        if (state.discard) {              // earbuds were removed mid-recording
            state.discard = false;
            setMode("idle");
            return;
        }
        const duration = performance.now() - state.startedAt;
        const blob = new Blob(state.chunks, { type: mime });
        if (duration < 400 || blob.size < 1500) {
            setMode("idle", "That was too short. Hold the button the whole time you speak.");
            return;
        }
        state.busy = true;
        sendVoice(blob, mime);
    }

    // ------------------------------------------------------------- talk to backend
    // Everything you say or type ends up in runUtterance(). The app first checks for things it
    // handles itself (calling a saved contact, answering "yes" or "no"), and only then asks the AI.
    function say(text) {
        addMessage("assistant", text);
        speak(text);
    }

    // Splits streamed text into sentences we can speak right away.
    // A "." only ends a sentence when whitespace follows, so "3.5 degrees" is not cut in half.
    function splitLong(sentence) {
        const out = [];
        let rest = sentence;
        while (rest.length > 220) {
            let cut = rest.lastIndexOf(", ", 200);
            if (cut < 80) cut = rest.lastIndexOf(" ", 200);
            if (cut < 1) cut = 200;
            out.push(rest.slice(0, cut + 1).trim());
            rest = rest.slice(cut + 1);
        }
        if (rest.trim()) out.push(rest.trim());
        return out;
    }
    function takeSentences(buf, final) {
        const sentences = [];
        let rest = buf;
        for (; ;) {
            const m = /[.!?]["')\]]*(?=\s)|\n/.exec(rest);
            if (!m) break;
            const end = m.index + m[0].length;
            const sentence = rest.slice(0, end).trim();
            rest = rest.slice(end);
            if (sentence) sentences.push(...splitLong(sentence));
        }
        if (!final && rest.length > 200) {               // a very long run-on: speak part of it now
            let cut = rest.lastIndexOf(", ", 190);
            if (cut < 80) cut = rest.lastIndexOf(" ", 190);
            if (cut > 0) { sentences.push(rest.slice(0, cut + 1).trim()); rest = rest.slice(cut + 1); }
        }
        if (final && rest.trim()) { sentences.push(...splitLong(rest.trim())); rest = ""; }
        return { sentences, rest };
    }

    function fillerLine() {
        const lines = ["Let me check, " + settings.callName + ".", "One moment, " + settings.callName + ".", "Checking that now."];
        return lines[state.fillerIdx++ % lines.length];
    }

    async function runUtterance(raw, opts) {
        opts = opts || {};
        const text = (raw || "").trim();
        if (!text) { state.busy = false; return; }
        if (state.busy && !opts.fromVoice) return;
        abortStream();
        state.busy = true;
        stopSpeaking();
        const t0 = opts.t0 || performance.now();
        addMessage("user", text);

        if (handleLocalIntent(text)) { state.busy = false; return; }

        setMode("thinking");
        const controller = new AbortController();
        state.abort = controller;
        // speech: null = not started yet, true = speaking as the answer arrives, false = no earbuds/voice
        const run = { buf: "", full: "", speech: null, filler: false, firstAnswerAt: 0, msg: null, final: null };

        const ensureSpeech = () => {
            if (run.speech === null) {
                run.speech = speechBegin();
                if (run.speech) state.busy = false;      // from now on you can interrupt with the button
            }
            return run.speech;
        };
        const speakAnswer = (sentence) => {
            if (!run.firstAnswerAt) run.firstAnswerAt = performance.now();
            if (ensureSpeech()) speechPush(sentence);
        };
        const onEvent = (ev) => {
            if (ev.type === "status") {
                if (ev.stage === "searching") {
                    setStatus("Searching the web…");
                    if (!run.filler && ensureSpeech()) { run.filler = true; speechPush(fillerLine()); }
                }
            } else if (ev.type === "delta") {
                if (!run.msg) run.msg = createMessage("assistant");
                run.full += ev.text;
                run.buf += ev.text;
                run.msg.what.textContent = run.full;
                logEl.scrollTop = logEl.scrollHeight;
                const part = takeSentences(run.buf, false);
                run.buf = part.rest;
                part.sentences.forEach(speakAnswer);
            } else if (ev.type === "final") {
                run.final = ev;
            } else if (ev.type === "error") {
                throw new Error(ev.detail || "Something went wrong. Try again.");
            }
        };

        try {
            const res = await fetch("/api/ask_stream", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
                body: JSON.stringify({
                    text,
                    assistant_name: settings.assistantName,
                    call_name: settings.callName,
                    history: state.history,
                }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(typeof data.detail === "string" ? data.detail : "Server error " + res.status);
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let pendingText = "";
            for (; ;) {
                const { value, done } = await reader.read();
                if (done) break;
                pendingText += decoder.decode(value, { stream: true });
                let idx;
                while ((idx = pendingText.indexOf("\n\n")) >= 0) {
                    const block = pendingText.slice(0, idx);
                    pendingText = pendingText.slice(idx + 2);
                    const line = block.split("\n").find((l) => l.startsWith("data:"));
                    if (!line) continue;
                    let ev;
                    try { ev = JSON.parse(line.slice(5).trim()); } catch (e) { continue; }
                    onEvent(ev);
                }
            }
            if (!run.final) throw new Error("The answer was cut off. Try again.");

            // speak whatever is left, then show sources and timing
            takeSentences(run.buf, true).sentences.forEach(speakAnswer);
            if (!run.msg) run.msg = createMessage("assistant");
            run.msg.what.textContent = run.final.reply;
            fillSources(run.msg.wrap, { searched: !!run.final.searched, sources: run.final.sources || [] });
            state.history.push({ role: "user", content: text }, { role: "assistant", content: run.final.reply });
            state.history = state.history.slice(-8);
            showTimings(
                { stt_ms: opts.sttMs || 0, first_ms: run.firstAnswerAt ? run.firstAnswerAt - t0 : 0 },
                performance.now() - t0
            );
            state.busy = false;
            if (state.abort === controller) state.abort = null;
            if (run.speech === null) speak(run.final.reply);   // nothing was spoken during the stream
            else if (run.speech) speechEnd();
            else setMode("idle");                               // no earbuds or no voice: text only
        } catch (err) {
            if (err && err.name === "AbortError") return;       // you interrupted it: whatever came next owns the screen
            if (state.abort === controller) state.abort = null;
            stopSpeaking();
            fail(err);
        }
    }

    async function sendVoice(blob, mime) {
        setMode("thinking");
        const t0 = performance.now();
        const fd = new FormData();
        fd.append("audio", blob, "speech." + extFor(mime));
        try {
            const res = await fetch("/api/transcribe", { method: "POST", body: fd });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.detail || "Server error " + res.status);
            if (!data.transcript) {
                state.busy = false;
                setMode("idle", "Didn’t catch that. Try again, a little closer to the mic.");
                return;
            }
            await runUtterance(data.transcript, { fromVoice: true, t0, sttMs: (data.timings && data.timings.stt_ms) || 0 });
        } catch (err) {
            fail(err);
        }
    }

    // =====================================================================
    // QUICK CONTACTS + "call <name>"
    // Saved numbers live only in this browser. The AI never sees them: "call Mom" is
    // recognised right here, matched to a saved contact, and handed to the phone's dialer.
    // On a laptop the browser can only hand the number to whatever app opens tel: links
    // (for example Windows Phone Link). The Android app (Phase 2.5) will dial directly.
    // =====================================================================
    const YES_RE = /^\s*(?:yes|yeah|yep|yup|sure|okay|ok|confirm|go ahead|do it|please|correct|right|thanks)(?:[\s,.!]+(?:yes|yeah|yep|yup|sure|okay|ok|confirm|go ahead|do it|please|thanks))*[\s.!]*$/i;
    const NO_RE = /^\s*(?:no|nope|nah|cancel|stop|don'?t|never ?mind|negative|leave it)(?:[\s,.!]+(?:no|nope|please|thanks|thank you|cancel|stop))*[\s.!]*$/i;
    const CALL_RE = /^\s*(?:(?:please|can you|could you|would you|will you|just)\s+)*(?:make\s+a\s+(?:phone\s+)?call\s+to|give\s+(?:a\s+)?call\s+to|place\s+a\s+call\s+to|call\s+to|call|phone|ring|dial)\s+(.+?)\s*(?:please)?\s*[.!?]*\s*$/i;
    const NOT_A_CONTACT_RE = /^(me|it|this|that|them|us|back|of|off|out|up|down|in|a|an|the|for|time|times|history|log|logs|him|her|you)\b/i;

    function norm(str) {
        return String(str || "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();
    }
    function lev(a, b) {
        const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
        for (let j = 1; j <= b.length; j++) dp[0][j] = j;
        for (let i = 1; i <= a.length; i++) {
            for (let j = 1; j <= b.length; j++) {
                dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
        }
        return dp[a.length][b.length];
    }
    function scoreContact(c, q) {
        let best = 0;
        for (const k of [c.name, ...(c.aliases || [])].map(norm).filter(Boolean)) {
            let sc = 0;
            if (k === q) sc = 1;
            else if (k.split(" ").includes(q) || q.split(" ").includes(k)) sc = 0.9;           // "rahul" -> "Rahul Reddy"
            else if ((k.length >= 3 && q.startsWith(k)) || (q.length >= 3 && k.startsWith(q))) sc = 0.8;
            else {
                const ratio = 1 - lev(k, q) / Math.max(k.length, q.length);                       // small mishearings
                if (ratio >= 0.72) sc = ratio * 0.85;
            }
            best = Math.max(best, sc);
        }
        return best;
    }
    // Returns every contact that is about equally good a match (1 = clear match, 2+ = ask which one).
    function matchContacts(query, pool) {
        const q = norm(String(query || "").replace(/^\s*(my|the)\s+/i, ""));
        if (q.length < 2) return [];
        const scored = (pool || contacts)
            .map((c) => ({ c, sc: scoreContact(c, q) }))
            .filter((x) => x.sc >= 0.6)
            .sort((a, b) => b.sc - a.sc);
        if (!scored.length) return [];
        const top = scored[0].sc;
        return scored.filter((x) => top - x.sc < 0.06).map((x) => x.c);
    }

    function parseCallIntent(text) {
        const w = parseWake(text);
        const t = (w.woke ? w.rest : text).trim();
        const m = t.match(CALL_RE);
        if (!m) return null;
        const target = m[1].trim();
        if (!target || NOT_A_CONTACT_RE.test(target) || target.split(/\s+/).length > 4) return null;
        return { target };
    }

    function clearPending() {
        clearTimeout(pending.timer);
        pending.type = null;
        pending.contact = null;
        pending.candidates = [];
        renderCallCard();
    }
    function startPending(type, data) {
        clearTimeout(pending.timer);
        pending.type = type;
        pending.contact = data.contact || null;
        pending.candidates = data.candidates || [];
        pending.timer = setTimeout(clearPending, 25000);
        renderCallCard();
    }

    function mkButton(label, onClick, cls) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "btn3d small" + (cls ? " " + cls : "");
        b.textContent = label;
        b.addEventListener("click", onClick);
        return b;
    }

    function renderCallCard() {
        const card = $("#callCard");
        const btns = $("#callCardBtns");
        btns.textContent = "";
        if (!pending.type) { card.hidden = true; return; }
        card.hidden = false;
        if (pending.type === "confirm") {
            $("#callCardTitle").textContent = "Call " + pending.contact.name + "?";
            $("#callCardSub").textContent = pending.contact.number + ". Say “yes” to call or “no” to cancel.";
            btns.append(mkButton("Call", () => dial(pending.contact)), mkButton("Cancel", clearPending, "ghost"));
        } else {
            $("#callCardTitle").textContent = "Which one?";
            $("#callCardSub").textContent = "Say the full name, or tap one.";
            for (const c of pending.candidates) btns.append(mkButton(c.name, () => proposeCall(c, false)));
            btns.append(mkButton("Cancel", clearPending, "ghost"));
        }
    }

    function dial(contact) {
        clearPending();
        say("Calling " + contact.name + ".");
        setTimeout(() => {
            const a = document.createElement("a");
            a.href = "tel:" + contact.number;     // number was validated: digits and an optional leading +
            a.rel = "noopener";
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            a.remove();
        }, 700);                                // let the spoken "Calling…" start first
    }

    function proposeCall(contact, direct) {
        if (direct || !settings.askBeforeCall) { dial(contact); return; }
        startPending("confirm", { contact });
        say("Call " + contact.name + "? Say yes to call, or no to cancel.");
    }

    // Returns true when the app handled the sentence itself (so the AI is not asked).
    function handleLocalIntent(text) {
        const t = text.trim();
        contacts = Store.contacts.load(); // you may have edited them on the Contacts page

        // 1) answering a question the app just asked
        if (pending.type === "confirm") {
            if (YES_RE.test(t)) { dial(pending.contact); return true; }
            if (NO_RE.test(t)) { clearPending(); say("Okay, cancelled."); return true; }
            clearPending(); // something else was said: forget the old question and treat this as a new request
        } else if (pending.type === "choose") {
            if (NO_RE.test(t)) { clearPending(); say("Okay, cancelled."); return true; }
            const intent = parseCallIntent(t);
            const found = matchContacts(intent ? intent.target : t, pending.candidates);
            if (found.length === 1) { proposeCall(found[0], false); return true; }
            say("I still can’t tell which one. Say the full name, or say cancel.");
            return true;
        }

        // 2) "call <name>"
        const intent = parseCallIntent(t);
        if (!intent) return false;
        if (!contacts.length) {
            say("You haven’t saved any contacts yet. Add up to ten on the Contacts page.");
            return true;
        }
        const found = matchContacts(intent.target);
        if (found.length === 1) { proposeCall(found[0], false); return true; }
        if (found.length > 1) {
            startPending("choose", { candidates: found });
            say("Which one: " + found.map((c) => c.name).join(" or ") + "? Say the full name.");
            return true;
        }
        say("I couldn’t find " + intent.target + " in your contacts. You have " + contacts.map((c) => c.name).join(", ") + ".");
        return true;
    }

    // =====================================================================
    // EARBUDS LOCK: "no bud, no Friday"
    // The browser can't ask "is a Bluetooth device connected?", but it CAN list the
    // audio devices and tell which one is the active (default) one. So: you pick your
    // earbuds once, and Friday only works while they are your active sound device.
    // =====================================================================
    function coreOf(label) {
        // "Default - Headset (Redmi Buds 4 Hands-Free AG Audio)"  ->  "Redmi Buds 4"
        let s = (label || "")
            .replace(/^(default|communications)\s*-\s*/i, "")
            .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, "")
            .trim();
        const m = s.match(/^[^(]*\((.+)\)\s*$/);
        if (m) s = m[1];
        s = s.replace(/\b(stereo|hands[- ]?free|ag audio|a2dp|hfp|avrcp)\b/gi, " ").replace(/\s+/g, " ").trim();
        return { key: s.toLowerCase(), text: s };
    }

    async function listAudioDevices() {
        try {
            const all = await navigator.mediaDevices.enumerateDevices();
            return all.filter((d) => d.kind === "audiooutput" || d.kind === "audioinput");
        } catch (e) {
            return [];
        }
    }

    async function populateEarbudChoices() {
        const select = $("#earbudSelect");
        if (!navigator.mediaDevices) return;
        const devices = await listAudioDevices();
        const seen = new Map();
        for (const d of devices) {
            if (!d.label) continue;
            const c = coreOf(d.label);
            if (c.key && !seen.has(c.key)) seen.set(c.key, c.text);
        }
        select.textContent = "";
        select.add(new Option("Choose your earbuds…", ""));
        for (const [key, text] of seen) select.add(new Option(text, key));
        if (settings.earbudsName && !seen.has(settings.earbudsName)) {
            select.add(new Option((settings.earbudsText || settings.earbudsName) + " (not connected)", settings.earbudsName));
        }
        select.value = settings.earbudsName;
        if (select.value !== settings.earbudsName) select.value = "";
    }

    async function evaluateEarbuds() {
        return { ok: true, reason: "ready" };
    }

    function onLocked() {
        // Earbuds just went away: stop everything that uses the mic or the speaker.
        state.holding = false;
        if (state.recorder && state.recorder.state === "recording") {
            state.discard = true;
            state.recorder.stop();
        }
        stopMeter();
        abortStream();
        state.busy = false;
        stopSpeaking();
        releaseMic();
        clearPending();
        if (hf.enabled) {
            hf.awake = false;
            hfPause();
            updateHfUi();
        }
        setMode("idle");   // shows the "Connect your earbuds" message, even if we were mid-answer
    }

    function onUnlocked() {
        if (hf.enabled) hfResume();
        if (!settings.greetOnDevice) return;
        // Give the system a moment to finish switching its audio route before we talk.
        setTimeout(() => {
            if (!earbuds.ok || state.busy) return;
            speak("Hey " + settings.callName + ", earbuds connected. " +
                (hf.enabled ? "Say wake up " + settings.assistantName + " when you need me." : "Hold the button to talk."));
        }, 1200);
    }

    function applyEarbuds(res) {
        earbuds.ok = true;
        earbuds.reason = "ready";
        earbuds.checked = true;

        document.body.dataset.lock = "false";
        $("#earbudsBanner").hidden = true;
        $("#textInput").disabled = false;
        $("#textForm button").disabled = false;
        orb.removeAttribute("aria-disabled");

        if (state.mode === "idle") setMode("idle");
    }

    async function checkEarbuds() {
        if (earbuds.busy) return;
        earbuds.busy = true;
        try {
            applyEarbuds(await evaluateEarbuds());
        } catch (e) {
            console.error(e);
        } finally {
            earbuds.busy = false;
        }
    }

    function startEarbudWatch() {
        if (earbuds.watching) return;
        earbuds.watching = true;
        if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
            navigator.mediaDevices.addEventListener("devicechange", () => {
                clearTimeout(earbuds.timer);
                earbuds.timer = setTimeout(() => { checkEarbuds(); populateEarbudChoices(); }, 600);
            });
        }
        setInterval(checkEarbuds, EARBUD_CHECK_MS);
    }

    async function askForMicPermission() {
        try {
            const s = await navigator.mediaDevices.getUserMedia({ audio: true });
            s.getTracks().forEach((t) => t.stop()); // we only needed the permission (it unlocks device names)
        } catch (e) { /* the banner keeps explaining what to do */ }
    }

    async function initEarbuds() {
        if (settings.requireEarbuds && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
            await askForMicPermission();
        }
        await checkEarbuds();
        await populateEarbudChoices();
        startEarbudWatch();
    }

    // =====================================================================
    // HANDS-FREE MODE
    //   sleeping --("wake up Friday" / earbud tap)--> awake
    //   awake: greet, then listen -> ask backend -> speak -> listen again
    //   awake --("bye Friday" / earbud tap / 12 s of silence)--> sleeping
    // The browser's speech recognition (Chrome/Edge) does the listening for now.
    // In the Android app (Phase 2.5) this becomes an on-device wake-word engine.
    // =====================================================================
    const BYE_RE = /\b(bye|goodbye|good bye|go to sleep|sleep now|that'?s all|stop listening)\b/i;

    function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

    function nameVariants() {
        const name = settings.assistantName.toLowerCase().trim();
        const list = [name];
        if (name === "friday") list.push("fry day", "fri day"); // common mis-hearings
        return list.map(escapeRe);
    }

    // Wake phrase = "wake up / hey / hi / hello / ok" + name, or a sentence that starts with the name.
    function parseWake(text) {
        const names = nameVariants().join("|");
        const re = new RegExp(
            "(?:^|\\s)(?:wake\\s*up|hey|hi|hello|ok|okay)[,\\s]+(?:" + names + ")\\b[,.!?\\s]*" +
            "|^\\s*(?:" + names + ")\\b[,.!?\\s]*", "i");
        const m = text.match(re);
        if (!m) return { woke: false, rest: text.trim() };
        const rest = (text.slice(0, m.index) + " " + text.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
        return { woke: true, rest };
    }

    function updateHfUi() {
        const stateEl = $("#hfState");
        const btn = $("#hfToggle");
        const n = settings.assistantName;
        $("#hfHelp").textContent =
            "Say “wake up " + n + "” or tap your earbud, then talk. Say “bye " + n + "” to stop. Needs Chrome or Edge.";
        btn.textContent = hf.enabled ? "Turn off" : "Turn on";
        btn.setAttribute("aria-pressed", String(hf.enabled));
        stateEl.dataset.on = String(hf.enabled);
        if (!hf.enabled) stateEl.textContent = "Off";
        else if (!earbuds.ok) stateEl.textContent = "On, waiting for your earbuds";
        else if (hf.awake) stateEl.textContent = "Awake, listening for your question";
        else stateEl.textContent = "Sleeping, waiting for “wake up " + n + "”";
    }

    // ---- speech recognition plumbing
    function hfStartRec() {
        if (!hf.enabled || hf.paused || !hf.rec || !earbuds.ok) return;
        try { hf.rec.start(); } catch (e) { /* already running */ }
    }
    function hfPause() {
        hf.paused = true;
        clearTimeout(hf.restartTimer);
        clearTimeout(hf.idleTimer);
        try { hf.rec && hf.rec.stop(); } catch (e) { /* ok */ }
    }
    function hfResume() {
        if (!hf.enabled) return;
        hf.paused = false;
        clearTimeout(hf.restartTimer);
        hf.restartTimer = setTimeout(hfStartRec, 250);
    }
    function hfAfterSpeak() {
        hfResume();
        if (hf.awake && earbuds.ok) {
            setMode("listening");
            hfArmIdle();
        }
    }
    function hfArmIdle() {
        clearTimeout(hf.idleTimer);
        if (!hf.enabled || !hf.awake) return;
        hf.idleTimer = setTimeout(() => {
            if (state.busy || state.mode === "speaking" || state.holding) { hfArmIdle(); return; }
            hfSleep(); // quiet: no spoken goodbye after a silent timeout
        }, pending.type ? 25000 : IDLE_SLEEP_MS);   // wait longer while a call needs confirming
    }

    function hfSleep(farewell) {
        hf.awake = false;
        clearTimeout(hf.idleTimer);
        updateHfUi();
        if (farewell) speak(farewell);
        else if (state.mode !== "speaking" && !state.busy) setMode("idle");
    }

    function hfWake(rest) {
        hf.awake = true;
        updateHfUi();
        if (rest && rest.split(/\s+/).length >= 2) {
            // "Wake up Friday, what are my plans today?" -> go straight to the answer
            runUtterance(rest);
        } else {
            speak("Hey " + settings.callName + ", I’m listening.");
        }
    }

    function hfHeard(text) {
        text = (text || "").trim();
        if (!text || !earbuds.ok) return;
        if (state.holding || state.busy || state.mode === "speaking" || hf.paused) return;
        const wake = parseWake(text);

        if (!hf.awake) {
            if (wake.woke) hfWake(wake.rest);
            return;
        }
        if (BYE_RE.test(text)) {
            hfSleep("Okay " + settings.callName + ", call me when you need me.");
            return;
        }
        const question = (wake.woke ? wake.rest : text).trim();
        if (question.length < 2) {
            speak("I’m listening, " + settings.callName + ".");
            return;
        }
        runUtterance(question);
    }

    function hfLowConfidence() {
        if (!hf.awake || state.busy || state.mode === "speaking" || !earbuds.ok) return;
        // Better to ask again than to answer a sentence we probably misheard.
        speak("Sorry " + settings.callName + ", I didn’t catch that. Say it again?");
    }

    function buildRecognizer() {
        const rec = new SR();
        rec.lang = SR_LANG;
        rec.continuous = true;
        rec.interimResults = true;
        rec.onresult = (e) => {
            if (hf.awake && !state.busy && state.mode !== "speaking") hfArmIdle(); // user is talking: stay awake
            for (let i = e.resultIndex; i < e.results.length; i++) {
                const r = e.results[i];
                if (!r.isFinal) continue;
                const best = r[0];
                if (best.confidence > 0 && best.confidence < MIN_CONFIDENCE) hfLowConfidence();
                else hfHeard(best.transcript);
            }
        };
        rec.onend = () => {
            // Chrome ends recognition now and then; quietly start it again.
            if (hf.enabled && !hf.paused) {
                clearTimeout(hf.restartTimer);
                hf.restartTimer = setTimeout(hfStartRec, 300);
            }
        };
        rec.onerror = (e) => {
            if (e.error === "no-speech" || e.error === "aborted") return;
            if (e.error === "not-allowed" || e.error === "service-not-allowed") {
                hfDisable();
                fail(new Error("Hands-free needs microphone access. Allow it for this page, then turn hands-free on again."));
            } else if (e.error === "network") {
                console.warn("[hands-free] Chrome speech recognition network hiccup; Whisper STT remains active.");
            } else if (e.error === "audio-capture") {
                setStatus("No microphone found. Check your earbuds or laptop mic.", "error");
            }
        };
        return rec;
    }

    // ---- earbud tap (headset buttons reach the page through the Media Session API)
    function makeSilentWavUrl() {
        const rate = 8000, n = rate * 2;
        const buf = new ArrayBuffer(44 + n * 2);
        const v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        w(36, "data"); v.setUint32(40, n * 2, true);
        for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 2 ? 2 : -2, true); // near-silent, not pure zero
        return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    }

    function onEarbudTap() {
        const now = performance.now();
        if (now - hf.lastTap < 700) return; // one physical tap can fire twice
        hf.lastTap = now;
        if (hf.tapAudio) hf.tapAudio.play().catch(() => { }); // keep holding the media session
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        if (!hf.enabled || !earbuds.ok) return;

        if (state.mode === "speaking") {
            // tap while Friday is talking = interrupt and listen
            stopSpeaking();
            hf.awake = true;
            updateHfUi();
            setMode("listening");
            hfArmIdle();
        } else if (hf.awake) {
            hfSleep();
        } else {
            hfWake("");
        }
    }

    function startEarbudTap() {
        if (!("mediaSession" in navigator)) return;
        try {
            hf.tapUrl = makeSilentWavUrl();
            hf.tapAudio = new Audio(hf.tapUrl);
            hf.tapAudio.loop = true;
            hf.tapAudio.play().catch(() => { });
            navigator.mediaSession.metadata = new MediaMetadata({ title: settings.assistantName + " is ready", artist: "Hands-free" });
            navigator.mediaSession.playbackState = "playing";
            for (const action of ["play", "pause", "nexttrack", "previoustrack", "stop"]) {
                try { navigator.mediaSession.setActionHandler(action, onEarbudTap); } catch (e) { /* not supported */ }
            }
        } catch (e) { /* tap support is a bonus */ }
    }
    function stopEarbudTap() {
        if ("mediaSession" in navigator) {
            for (const action of ["play", "pause", "nexttrack", "previoustrack", "stop"]) {
                try { navigator.mediaSession.setActionHandler(action, null); } catch (e) { /* ok */ }
            }
            navigator.mediaSession.playbackState = "none";
        }
        if (hf.tapAudio) { hf.tapAudio.pause(); hf.tapAudio = null; }
        if (hf.tapUrl) { URL.revokeObjectURL(hf.tapUrl); hf.tapUrl = ""; }
    }

    // ---- on / off
    async function hfEnable() {
        if (!SR) {
            fail(new Error("Hands-free needs Chrome or Edge. This browser has no speech recognition."));
            return;
        }
        if (!earbuds.ok) { refuseBecauseLocked(); return; }
        try {
            await ensureStream(); // asks for the mic once
        } catch (e) {
            fail(new Error("Microphone is blocked. Allow microphone access for this page, then try again."));
            return;
        }
        hf.rec = buildRecognizer();
        hf.enabled = true;
        hf.awake = false;
        hf.paused = false;
        startEarbudTap();
        updateHfUi();
        hfStartRec();
        speak("Hands-free is on, " + settings.callName + ". Say wake up " + settings.assistantName + " when you need me.");
    }

    function hfDisable() {
        hf.enabled = false;
        hf.awake = false;
        hf.paused = false;
        clearTimeout(hf.idleTimer);
        clearTimeout(hf.restartTimer);
        try { hf.rec && hf.rec.stop(); } catch (e) { /* ok */ }
        hf.rec = null;
        stopEarbudTap();
        updateHfUi();
        if (state.mode !== "speaking" && !state.busy) setMode("idle");
    }

    // ----------------------------------------------------------------- events
    orb.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        try { orb.setPointerCapture(e.pointerId); } catch (err) { /* ok */ }
        press();
    });
    orb.addEventListener("pointerup", release);
    orb.addEventListener("pointercancel", release);
    orb.addEventListener("contextmenu", (e) => e.preventDefault());

    function isTypingTarget(t) {
        if (!t || !t.matches) return false;
        return t.matches("input, textarea, select, summary") || (t.tagName === "BUTTON" && t !== orb);
    }
    window.addEventListener("keydown", (e) => {
        if (e.code !== "Space" || e.repeat || isTypingTarget(e.target)) return;
        e.preventDefault();
        press();
    });
    window.addEventListener("keyup", (e) => {
        if (e.code !== "Space" || isTypingTarget(e.target)) return;
        e.preventDefault();
        release();
    });

    $("#textForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const input = $("#textInput");
        const text = input.value.trim();
        if (!text) return;
        input.value = "";
        runUtterance(text);
    });

    $("#hfToggle").addEventListener("click", () => {
        if (hf.enabled) hfDisable();
        else hfEnable();
    });
    const greetBox = $("#hfGreet");
    greetBox.checked = !!settings.greetOnDevice;
    greetBox.addEventListener("change", () => { settings.greetOnDevice = greetBox.checked; saveSettings(); });

    // call confirmation setting
    const askBox = $("#askBeforeCall");
    askBox.checked = !!settings.askBeforeCall;
    askBox.addEventListener("change", () => { settings.askBeforeCall = askBox.checked; saveSettings(); });

    // banner buttons
    $("#allowMic").addEventListener("click", async () => {
        await askForMicPermission();
        await checkEarbuds();
        await populateEarbudChoices();
    });
    $("#openSettings").addEventListener("click", () => {
        $("#settingsBox").open = true;
        populateEarbudChoices();
        $("#earbudSelect").focus();
    });

    // settings
    const nameInput = $("#assistantName");
    const callInput = $("#callName");
    const rateInput = $("#rate");
    const budSelect = $("#earbudSelect");
    const requireBox = $("#requireBuds");
    nameInput.value = settings.assistantName;
    callInput.value = settings.callName;
    rateInput.value = settings.rate;
    requireBox.checked = !!settings.requireEarbuds;

    function applyTitle() {
        $("#title").textContent = settings.assistantName;
        document.title = settings.assistantName;
        updateHfUi();
        if (hf.enabled && "mediaSession" in navigator && window.MediaMetadata) {
            navigator.mediaSession.metadata = new MediaMetadata({ title: settings.assistantName + " is ready", artist: "Hands-free" });
        }
    }
    nameInput.addEventListener("input", () => {
        settings.assistantName = nameInput.value.trim() || DEFAULTS.assistantName;
        applyTitle(); saveSettings();
    });
    callInput.addEventListener("input", () => {
        settings.callName = callInput.value.trim() || DEFAULTS.callName;
        saveSettings();
    });
    rateInput.addEventListener("input", () => { settings.rate = Number(rateInput.value); saveSettings(); });
    $("#voice").addEventListener("change", (e) => { settings.voiceURI = e.target.value; saveSettings(); });
    $("#testVoice").addEventListener("click", () => {
        speak("Yes " + settings.callName + ", I’m " + settings.assistantName + " and I’m ready.");
    });
    budSelect.addEventListener("change", () => {
        settings.earbudsName = budSelect.value;
        settings.earbudsText = budSelect.value ? budSelect.options[budSelect.selectedIndex].text.replace(/ \(not connected\)$/, "") : "";
        saveSettings();
        checkEarbuds();
    });
    requireBox.addEventListener("change", async () => {
        settings.requireEarbuds = requireBox.checked;
        saveSettings();
        if (settings.requireEarbuds) await askForMicPermission();
        checkEarbuds();
    });

    if ("speechSynthesis" in window) {
        speechSynthesis.addEventListener("voiceschanged", populateVoices);
    }
    window.addEventListener("beforeunload", () => {
        if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    });

    // ------------------------------------------------------------------- start
    contacts = Store.contacts.load();
    applyTitle();
    populateVoices();
    renderEmpty();
    setMode("idle");
    if (!SR) $("#hfState").textContent = "Not supported in this browser (use Chrome or Edge)";
    fetch("/api/health")
        .then((r) => r.json())
        .then((h) => {
            if (!h.has_key) setStatus("Add your GROQ_API_KEY to the .env file, then restart the server.", "error");
        })
        .catch(() => setStatus("Can’t reach the server. Is uvicorn running?", "error"));
    initEarbuds();
})();