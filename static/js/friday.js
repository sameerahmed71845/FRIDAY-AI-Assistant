/*
  Friday: the voice assistant (js/friday.js). Loaded only by assistant.html (after store.js and layout.js).

  Features:
    - Hold-to-talk AND Tap-to-talk on the 3D Atomic Orb (or Spacebar)
    - Reliable Groq Whisper transcription (/api/transcribe)
    - Hands-free mode ("Wake up Friday" / custom wake command) with automatic Whisper VAD fallback
    - Streaming answers (/api/ask_stream) spoken sentence by sentence through Web Speech API
    - Live Bluetooth device name, Call name, and Wake command display at the bottom
    - Local quick-dial intents ("call Mom")
*/
(() => {
    "use strict";

    const $ = (sel) => document.querySelector(sel);
    const orb = $("#talk");
    const statusEl = $("#status");
    const logEl = $("#log");

    const DEFAULTS = {
        assistantName: "Friday",
        callName: "boss",
        wakeCommand: "Wake up Friday",
        voiceURI: "",
        rate: 1,
        voiceEnabled: true,
        greetOnDevice: true,
        askBeforeCall: true,
        earbudsName: "",
        earbudsText: "",
    };
    const STORAGE_KEY = "friday.phase0.settings";
    const SR_LANG = "en-IN";
    const IDLE_SLEEP_MS = 14000;
    const MIN_CONFIDENCE = 0.45;
    const DEVICE_CHECK_MS = 3000;
    const BUILTIN_RE = /(realtek|speakers?|microphone array|intel|smart sound|nvidia|amd|hdmi|display|built-?in|internal|high definition|laptop|monitor|stereo mix|virtual|cable|oculus)/i;

    function loadSettings() {
        try {
            return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") };
        } catch (e) {
            return { ...DEFAULTS };
        }
    }
    function saveSettings() {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (e) { /* ok */ }
    }

    const settings = loadSettings();
    const state = {
        mode: "idle",
        holding: false,
        tapMode: false,
        busy: false,
        discard: false,
        stream: null,
        recorder: null,
        chunks: [],
        startedAt: 0,
        tapSilenceSince: 0,
        tapHeardSpeech: false,
        history: [],
        audioCtx: null,
        analyser: null,
        raf: 0,
        speakId: 0,
        abort: null,
        fillerIdx: 0,
        ttsWatchdog: 0,
        ttsUnlocked: false,
    };

    const earbuds = { ok: true, deviceName: "Default audio device" };

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const hf = {
        enabled: false,
        awake: false,
        paused: false,
        useVadFallback: false,
        srNetErrors: 0,
        rec: null,
        idleTimer: 0,
        restartTimer: 0,
        vadTimer: 0,
        vadRecorder: null,
        vadChunks: [],
        vadSpeaking: false,
        vadSilenceSince: 0,
        vadStartedAt: 0,
        tapAudio: null,
        tapUrl: "",
        lastTap: 0,
    };

    let contacts = [];
    const pending = { type: null, contact: null, candidates: [], timer: 0 };

    // --------------------------------------------------------------- status/mode
    const DEFAULT_STATUS = {
        idle: "Ready. Tap or hold the orb to speak, or type below.",
        listening: "Listening… speak now.",
        thinking: "Thinking…",
        speaking: "Speaking…",
    };

    function defaultStatus(mode) {
        if (hf.enabled) {
            if (mode === "idle") {
                return hf.awake
                    ? "Awake. Go ahead, I’m listening."
                    : "Hands-free on. Say “" + (settings.wakeCommand || "Wake up " + settings.assistantName) + "”.";
            }
            if (mode === "listening" && hf.awake && !state.holding && !state.tapMode) {
                return "Awake. Go ahead, I’m listening.";
            }
        }
        return DEFAULT_STATUS[mode] || DEFAULT_STATUS.idle;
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
        state.tapMode = false;
        state.mode = "idle";
        document.body.dataset.mode = "idle";
        setStatus(err && err.message ? err.message : "Something went wrong. Try again.", "error");
    }

    // ----------------------------------------------------------------- log view
    function renderEmpty() {
        if ($("#emptyNote") || logEl.querySelector(".msg")) return;
        const p = document.createElement("p");
        p.className = "empty";
        p.id = "emptyNote";
        p.textContent =
            settings.assistantName +
            " is ready. Tap or hold the molecular orb to talk, or type below. Ask about your Monday–Sunday timetable, reminders, weather, or say “call Mom”.";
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
            line.append(extra.searched ? "Searched the web: " : "Source: ");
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
    function unlockTTS() {
        if (state.ttsUnlocked || !("speechSynthesis" in window)) return;
        state.ttsUnlocked = true;
        try {
            window.speechSynthesis.resume();
            const u = new SpeechSynthesisUtterance("");
            u.volume = 0;
            window.speechSynthesis.speak(u);
        } catch (e) { /* ok */ }
    }

    function populateVoices() {
        const select = $("#voice");
        if (!select || !("speechSynthesis" in window)) {
            if (select) select.disabled = true;
            return;
        }
        const voices = speechSynthesis.getVoices().slice().sort((a, b) => {
            const ae = a.lang.startsWith("en") ? 0 : 1;
            const be = b.lang.startsWith("en") ? 0 : 1;
            return ae - be || a.name.localeCompare(b.name);
        });
        select.textContent = "";
        const auto = document.createElement("option");
        auto.value = "";
        auto.textContent = "Browser default (English)";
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

    const speech = { id: 0, queued: 0, ended: true, began: false, queueTimer: 0 };

    function startTtsWatchdog() {
        clearInterval(state.ttsWatchdog);
        state.ttsWatchdog = setInterval(() => {
            if ("speechSynthesis" in window && speechSynthesis.paused) {
                speechSynthesis.resume();
            }
        }, 3500);
    }

    function stopTtsWatchdog() {
        clearInterval(state.ttsWatchdog);
        state.ttsWatchdog = 0;
    }

    function pickBestVoice() {
        const voices = speechSynthesis.getVoices();
        if (!voices.length) return null;
        if (settings.voiceURI) {
            const chosen = voices.find((x) => x.voiceURI === settings.voiceURI);
            if (chosen) return chosen;
        }
        return (
            voices.find((v) => /en[-_](IN|US|GB)/i.test(v.lang) && /natural|google|aria|neerja|zira|david|samantha/i.test(v.name)) ||
            voices.find((v) => v.lang.startsWith("en")) ||
            voices[0]
        );
    }

    function speechBegin() {
        if (!settings.voiceEnabled || !("speechSynthesis" in window)) {
            speech.began = false;
            return false;
        }
        const id = ++state.speakId;
        speech.id = id;
        speech.queued = 0;
        speech.ended = false;
        speech.began = true;
        clearTimeout(speech.queueTimer);
        if (hf.enabled) hfPause();
        if (speechSynthesis.speaking || speechSynthesis.pending) {
            speechSynthesis.cancel();
        }
        speechSynthesis.resume();
        startTtsWatchdog();
        return true;
    }

    function speechPush(text) {
        if (!speech.began || speech.ended) return;
        const clean = String(text || "").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
        if (!clean) return;
        const id = speech.id;
        speech.queued++;

        const doSpeak = () => {
            if (id !== state.speakId) return;
            const u = new SpeechSynthesisUtterance(clean);
            const v = pickBestVoice();
            if (v) { u.voice = v; u.lang = v.lang; }
            else { u.lang = "en-IN"; }
            u.rate = Number(settings.rate) || 1;
            u.volume = 1;

            let finished = false;
            const done = () => {
                if (finished) return;
                finished = true;
                if (id !== state.speakId) return;
                speech.queued = Math.max(0, speech.queued - 1);
                if (!speech.ended && speech.queued <= 0 && state.mode === "speaking") setMode("thinking");
                speechMaybeFinish(id);
            };
            u.onend = done;
            u.onerror = done;
            if (state.mode !== "speaking") setMode("speaking");
            speechSynthesis.resume();
            speechSynthesis.speak(u);
        };

        // Brief 35ms yield avoids Chrome dropping utterances immediately after cancel()
        setTimeout(doSpeak, 35);
    }

    function speechEnd() {
        if (!speech.began) return;
        speech.ended = true;
        setTimeout(() => speechMaybeFinish(speech.id), 60);
    }

    function speechMaybeFinish(id) {
        if (id !== state.speakId || !speech.ended || speech.queued > 0) return;
        speech.began = false;
        stopTtsWatchdog();
        if (state.mode === "speaking") setMode("idle");
        if (hf.enabled) hfAfterSpeak();
    }

    function speak(text) {
        if (!speechBegin()) {
            setMode("idle");
            return;
        }
        speechPush(text);
        speechEnd();
    }

    function stopSpeaking() {
        state.speakId++;
        speech.began = false;
        speech.ended = true;
        speech.queued = 0;
        stopTtsWatchdog();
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
        state.stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        try {
            state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            if (state.audioCtx.state === "suspended") await state.audioCtx.resume();
            state.analyser = state.audioCtx.createAnalyser();
            state.analyser.fftSize = 512;
            state.audioCtx.createMediaStreamSource(state.stream).connect(state.analyser);
        } catch (e) {
            state.analyser = null;
        }
    }

    function getRmsLevel() {
        if (!state.analyser) return 0;
        const buf = new Uint8Array(state.analyser.fftSize);
        state.analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
            const d = (buf[i] - 128) / 128;
            sum += d * d;
        }
        return Math.min(1, Math.sqrt(sum / buf.length) * 4);
    }

    function startMeter() {
        if (!state.analyser) return;
        if (state.audioCtx && state.audioCtx.state === "suspended") state.audioCtx.resume();
        const tick = () => {
            if (!state.analyser || (!state.holding && !state.tapMode)) return;
            const level = getRmsLevel();
            orb.style.setProperty("--level", level.toFixed(3));

            // Tap-to-talk auto-stops cleanly after ~1.5s of silence once user finishes speaking
            if (state.tapMode) {
                const now = performance.now();
                if (level > 0.08) {
                    state.tapHeardSpeech = true;
                    state.tapSilenceSince = 0;
                } else if (state.tapHeardSpeech) {
                    if (!state.tapSilenceSince) state.tapSilenceSince = now;
                    if (now - state.tapSilenceSince > 1450) {
                        stopTapRecording();
                        return;
                    }
                } else if (now - state.startedAt > 8000) {
                    stopTapRecording();
                    return;
                }
            }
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

    function stopTapRecording() {
        state.tapMode = false;
        state.holding = false;
        if (state.recorder && state.recorder.state === "recording") {
            state.recorder.stop();
        }
    }

    // ------------------------------------------------------------ press / tap
    async function press() {
        unlockTTS();
        // If already in tap-listening mode, tapping again sends immediately
        if (state.tapMode) {
            stopTapRecording();
            return;
        }
        if (state.holding) return;
        if (state.busy && !state.abort) return;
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
            fail(new Error("Microphone access is blocked. Please allow microphone permission for this site."));
            return;
        }
        if (!state.holding) return;
        beginRecording();
    }

    function release() {
        if (!state.holding) return;
        const heldMs = performance.now() - state.startedAt;
        // Quick tap (< 420ms) switches into smart Tap-to-Talk mode instead of discarding!
        if (heldMs < 420 && state.recorder && state.recorder.state === "recording") {
            state.holding = false;
            state.tapMode = true;
            state.tapHeardSpeech = false;
            state.tapSilenceSince = 0;
            setStatus("Listening… speak now (tap again when done).");
            return;
        }
        state.holding = false;
        if (state.recorder && state.recorder.state === "recording") state.recorder.stop();
    }

    function beginRecording() {
        const mime = pickMime();
        state.chunks = [];
        state.discard = false;
        state.tapMode = false;
        state.startedAt = performance.now();
        const rec = new MediaRecorder(state.stream, mime ? { mimeType: mime } : undefined);
        rec.ondataavailable = (e) => { if (e.data && e.data.size) state.chunks.push(e.data); };
        rec.onstop = () => onRecorded(rec.mimeType || mime || "audio/webm");
        rec.start(100);
        state.recorder = rec;
        setMode("listening");
        startMeter();
    }

    function onRecorded(mime) {
        stopMeter();
        if (state.discard) {
            state.discard = false;
            setMode("idle");
            return;
        }
        const duration = performance.now() - state.startedAt;
        const blob = new Blob(state.chunks, { type: mime });
        if (duration < 350 || blob.size < 1000) {
            setMode("idle", "Didn't catch any speech. Tap the orb, speak, then tap again.");
            return;
        }
        state.busy = true;
        sendVoice(blob, mime);
    }

    // ------------------------------------------------------------- talk to backend
    function say(text) {
        addMessage("assistant", text);
        speak(text);
    }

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
        for (;;) {
            const m = /[.!?]["')\]]*(?=\s)|\n/.exec(rest);
            if (!m) break;
            const end = m.index + m[0].length;
            const sentence = rest.slice(0, end).trim();
            rest = rest.slice(end);
            if (sentence) sentences.push(...splitLong(sentence));
        }
        if (!final && rest.length > 200) {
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
        const run = { buf: "", full: "", speech: null, filler: false, firstAnswerAt: 0, msg: null, final: null };

        const ensureSpeech = () => {
            if (run.speech === null) {
                run.speech = speechBegin();
                if (run.speech) state.busy = false;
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
                credentials: "same-origin",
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
            for (;;) {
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

            takeSentences(run.buf, true).sentences.forEach(speakAnswer);
            if (!run.msg) run.msg = createMessage("assistant");
            run.msg.what.textContent = run.final.reply;
            fillSources(run.msg.wrap, { searched: !!run.final.searched, sources: run.final.sources || [] });
            state.history.push({ role: "user", content: text }, { role: "assistant", content: run.final.reply });
            state.history = state.history.slice(-10);
            showTimings(
                { stt_ms: opts.sttMs || 0, first_ms: run.firstAnswerAt ? run.firstAnswerAt - t0 : 0 },
                performance.now() - t0
            );
            state.busy = false;
            if (state.abort === controller) state.abort = null;
            if (run.speech === null) speak(run.final.reply);
            else if (run.speech) speechEnd();
            else setMode("idle");
        } catch (err) {
            if (err && err.name === "AbortError") return;
            if (state.abort === controller) state.abort = null;
            stopSpeaking();
            fail(err);
        }
    }

    async function sendVoice(blob, mime) {
        setMode("thinking", "Transcribing your voice…");
        const t0 = performance.now();
        const fd = new FormData();
        fd.append("audio", blob, "speech." + extFor(mime));
        try {
            const res = await fetch("/api/transcribe", { method: "POST", body: fd, credentials: "same-origin" });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.detail || "Server error " + res.status);
            if (!data.transcript) {
                state.busy = false;
                setMode("idle", "Didn't catch that. Tap the orb and speak a little closer.");
                return;
            }
            await runUtterance(data.transcript, { fromVoice: true, t0, sttMs: (data.timings && data.timings.stt_ms) || 0 });
        } catch (err) {
            fail(err);
        }
    }

    // ------------------------------------------------------------- quick calls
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
            else if (k.split(" ").includes(q) || q.split(" ").includes(k)) sc = 0.9;
            else if ((k.length >= 3 && q.startsWith(k)) || (q.length >= 3 && k.startsWith(q))) sc = 0.8;
            else {
                const ratio = 1 - lev(k, q) / Math.max(k.length, q.length);
                if (ratio >= 0.72) sc = ratio * 0.85;
            }
            best = Math.max(best, sc);
        }
        return best;
    }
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

    function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

    function nameVariants() {
        const name = settings.assistantName.toLowerCase().trim();
        const list = [name];
        if (name === "friday") list.push("fry day", "fri day");
        return list.map(escapeRe);
    }

    function parseWake(text) {
        const custom = (settings.wakeCommand || "").trim();
        if (custom) {
            const customRe = new RegExp("(?:^|\\s)" + escapeRe(custom) + "[,.!?\\s]*", "i");
            const cm = text.match(customRe);
            if (cm) {
                const rest = (text.slice(0, cm.index) + " " + text.slice(cm.index + cm[0].length)).replace(/\s+/g, " ").trim();
                return { woke: true, rest };
            }
        }
        const names = nameVariants().join("|");
        const re = new RegExp(
            "(?:^|\\s)(?:wake\\s*up|hey|hi|hello|ok|okay)[,\\s]+(?:" + names + ")\\b[,.!?\\s]*" +
            "|^\\s*(?:" + names + ")\\b[,.!?\\s]*",
            "i"
        );
        const m = text.match(re);
        if (!m) return { woke: false, rest: text.trim() };
        const rest = (text.slice(0, m.index) + " " + text.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
        return { woke: true, rest };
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
            a.href = "tel:" + contact.number;
            a.rel = "noopener";
            a.style.display = "none";
            document.body.appendChild(a);
            a.click();
            a.remove();
        }, 700);
    }
    function proposeCall(contact, direct) {
        if (direct || !settings.askBeforeCall) { dial(contact); return; }
        startPending("confirm", { contact });
        say("Call " + contact.name + "? Say yes to call, or no to cancel.");
    }
    function handleLocalIntent(text) {
        const t = text.trim();
        contacts = Store.contacts.load();
        if (pending.type === "confirm") {
            if (YES_RE.test(t)) { dial(pending.contact); return true; }
            if (NO_RE.test(t)) { clearPending(); say("Okay, cancelled."); return true; }
            clearPending();
        } else if (pending.type === "choose") {
            if (NO_RE.test(t)) { clearPending(); say("Okay, cancelled."); return true; }
            const intent = parseCallIntent(t);
            const found = matchContacts(intent ? intent.target : t, pending.candidates);
            if (found.length === 1) { proposeCall(found[0], false); return true; }
            say("I still can’t tell which one. Say the full name, or say cancel.");
            return true;
        }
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

    // --------------------------------------------------------- Audio & Bluetooth detection
    function coreOf(label) {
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
        if (!select || !navigator.mediaDevices) return;
        const devices = await listAudioDevices();
        const seen = new Map();
        for (const d of devices) {
            if (!d.label) continue;
            const c = coreOf(d.label);
            if (c.key && !seen.has(c.key)) seen.set(c.key, c.text);
        }
        select.textContent = "";
        select.add(new Option("Auto-detect connected Bluetooth", ""));
        for (const [key, text] of seen) select.add(new Option(text, key));
        select.value = settings.earbudsName || "";
    }

    async function updateConnectedDeviceDisplay() {
        const el = $("#btDeviceName");
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
            earbuds.deviceName = "Browser audio default";
            if (el) el.textContent = earbuds.deviceName;
            return;
        }
        const devices = await listAudioDevices();
        const defaults = devices.filter((d) => d.deviceId === "default" || d.deviceId === "communications");
        const labeled = devices.filter((d) => d.label);

        let chosen = null;
        if (settings.earbudsName) {
            chosen = labeled.find((d) => coreOf(d.label).key === settings.earbudsName);
        }
        if (!chosen) {
            // Prefer non-built-in (Bluetooth / external headset) on active default first
            chosen = defaults.find((d) => d.label && !BUILTIN_RE.test(d.label)) ||
                     labeled.find((d) => d.label && !BUILTIN_RE.test(d.label)) ||
                     defaults.find((d) => d.label) ||
                     labeled[0];
        }

        if (chosen && chosen.label) {
            const clean = coreOf(chosen.label).text || chosen.label;
            const isBt = !BUILTIN_RE.test(chosen.label);
            earbuds.deviceName = isBt ? clean + " (Bluetooth)" : clean;
        } else {
            earbuds.deviceName = "Mic permission needed to read device name";
        }
        if (el) el.textContent = earbuds.deviceName;
    }

    function updateBottomBar() {
        if ($("#bottomCallName")) $("#bottomCallName").textContent = settings.callName || "boss";
        if ($("#bottomWakeCmd")) $("#bottomWakeCmd").textContent = settings.wakeCommand || ("Wake up " + settings.assistantName);
        if ($("#btDeviceName")) $("#btDeviceName").textContent = earbuds.deviceName;
    }

    // --------------------------------------------------------- Hands-free mode
    const BYE_RE = /\b(bye|goodbye|good bye|go to sleep|sleep now|that'?s all|stop listening)\b/i;

    function updateHfUi() {
        const stateEl = $("#hfState");
        const btn = $("#hfToggle");
        const cmd = settings.wakeCommand || ("Wake up " + settings.assistantName);
        $("#hfHelp").textContent =
            "Say “" + cmd + "” or tap your earbud, then speak. Uses Groq Whisper when browser speech isn't available.";
        btn.textContent = hf.enabled ? "Turn off" : "Turn on";
        btn.setAttribute("aria-pressed", String(hf.enabled));
        stateEl.dataset.on = String(hf.enabled);
        if (!hf.enabled) stateEl.textContent = "Off";
        else if (hf.awake) stateEl.textContent = "Awake, listening for your question";
        else stateEl.textContent = "Sleeping, waiting for “" + cmd + "”";
    }

    function hfStartRec() {
        if (!hf.enabled || hf.paused) return;
        if (hf.useVadFallback || !hf.rec) {
            startVadLoop();
            return;
        }
        try { hf.rec.start(); } catch (e) { /* already running */ }
    }

    function hfPause() {
        hf.paused = true;
        clearTimeout(hf.restartTimer);
        clearTimeout(hf.idleTimer);
        stopVadLoop();
        try { hf.rec && hf.rec.stop(); } catch (e) { /* ok */ }
    }

    function hfResume() {
        if (!hf.enabled) return;
        hf.paused = false;
        clearTimeout(hf.restartTimer);
        hf.restartTimer = setTimeout(hfStartRec, 300);
    }

    function hfAfterSpeak() {
        hfResume();
        if (hf.awake) {
            setMode("listening");
            hfArmIdle();
        }
    }

    function hfArmIdle() {
        clearTimeout(hf.idleTimer);
        if (!hf.enabled || !hf.awake) return;
        hf.idleTimer = setTimeout(() => {
            if (state.busy || state.mode === "speaking" || state.holding || state.tapMode) { hfArmIdle(); return; }
            hfSleep();
        }, pending.type ? 25000 : IDLE_SLEEP_MS);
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
            runUtterance(rest);
        } else {
            speak("Hey " + settings.callName + ", I’m listening.");
        }
    }

    function hfHeard(text) {
        text = (text || "").trim();
        if (!text) return;
        if (state.holding || state.tapMode || state.busy || state.mode === "speaking" || hf.paused) return;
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

    // ---- Local VAD + Groq Whisper fallback for Hands-Free (no Google Speech dependency)
    function startVadLoop() {
        if (hf.vadTimer || !state.stream || !state.analyser) return;
        hf.vadSpeaking = false;
        hf.vadSilenceSince = 0;

        hf.vadTimer = setInterval(() => {
            if (!hf.enabled || hf.paused || state.busy || state.mode === "speaking" || state.holding || state.tapMode) {
                return;
            }
            const level = getRmsLevel();
            if (hf.awake) orb.style.setProperty("--level", level.toFixed(3));

            const now = performance.now();
            if (!hf.vadSpeaking && level > 0.085) {
                hf.vadSpeaking = true;
                hf.vadSilenceSince = 0;
                hf.vadStartedAt = now;
                hf.vadChunks = [];
                const mime = pickMime();
                try {
                    const vr = new MediaRecorder(state.stream, mime ? { mimeType: mime } : undefined);
                    vr.ondataavailable = (e) => { if (e.data && e.data.size) hf.vadChunks.push(e.data); };
                    vr.onstop = async () => {
                        const dur = performance.now() - hf.vadStartedAt;
                        const blob = new Blob(hf.vadChunks, { type: vr.mimeType || mime || "audio/webm" });
                        if (dur < 400 || blob.size < 1500) return;
                        const fd = new FormData();
                        fd.append("audio", blob, "hf." + extFor(vr.mimeType || mime || "audio/webm"));
                        try {
                            const r = await fetch("/api/transcribe", { method: "POST", body: fd, credentials: "same-origin" });
                            const d = await r.json().catch(() => ({}));
                            if (r.ok && d.transcript) hfHeard(d.transcript);
                        } catch (e) { /* ignore network hiccup */ }
                    };
                    vr.start(100);
                    hf.vadRecorder = vr;
                } catch (e) {
                    hf.vadSpeaking = false;
                }
            } else if (hf.vadSpeaking) {
                if (level > 0.06) {
                    hf.vadSilenceSince = 0;
                } else {
                    if (!hf.vadSilenceSince) hf.vadSilenceSince = now;
                    if (now - hf.vadSilenceSince > 1100 || now - hf.vadStartedAt > 8000) {
                        hf.vadSpeaking = false;
                        if (hf.vadRecorder && hf.vadRecorder.state === "recording") {
                            try { hf.vadRecorder.stop(); } catch (e) { /* ok */ }
                        }
                        hf.vadRecorder = null;
                    }
                }
            }
        }, 90);
    }

    function stopVadLoop() {
        clearInterval(hf.vadTimer);
        hf.vadTimer = 0;
        hf.vadSpeaking = false;
        if (hf.vadRecorder && hf.vadRecorder.state === "recording") {
            try { hf.vadRecorder.stop(); } catch (e) { /* ok */ }
        }
        hf.vadRecorder = null;
    }

    function buildRecognizer() {
        const rec = new SR();
        rec.lang = SR_LANG;
        rec.continuous = true;
        rec.interimResults = true;
        rec.onresult = (e) => {
            hf.srNetErrors = 0;
            if (hf.awake && !state.busy && state.mode !== "speaking") hfArmIdle();
            for (let i = e.resultIndex; i < e.results.length; i++) {
                const r = e.results[i];
                if (!r.isFinal) continue;
                const best = r[0];
                if (best.confidence > 0 && best.confidence < MIN_CONFIDENCE) {
                    if (hf.awake) speak("Sorry " + settings.callName + ", I didn’t catch that. Say it again?");
                } else {
                    hfHeard(best.transcript);
                }
            }
        };
        rec.onend = () => {
            if (hf.enabled && !hf.paused && !hf.useVadFallback) {
                clearTimeout(hf.restartTimer);
                hf.restartTimer = setTimeout(hfStartRec, 350);
            }
        };
        rec.onerror = (e) => {
            if (e.error === "no-speech" || e.error === "aborted") return;
            if (e.error === "not-allowed" || e.error === "service-not-allowed") {
                hfDisable();
                fail(new Error("Hands-free needs microphone access. Allow it for this page, then turn hands-free on again."));
            } else if (e.error === "network") {
                hf.srNetErrors++;
                if (hf.srNetErrors >= 1) {
                    // Seamlessly switch to local Whisper VAD instead of spamming Google Speech errors!
                    hf.useVadFallback = true;
                    try { rec.stop(); } catch (err) { /* ok */ }
                    hf.rec = null;
                    setStatus("Hands-free active (using Groq Whisper voice detection).");
                    startVadLoop();
                }
            } else if (e.error === "audio-capture") {
                setStatus("No microphone found. Check your earbuds or laptop mic.", "error");
            }
        };
        return rec;
    }

    // ---- earbud tap via Media Session API
    function makeSilentWavUrl() {
        const rate = 8000, n = rate * 2;
        const buf = new ArrayBuffer(44 + n * 2);
        const v = new DataView(buf);
        const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
        v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        w(36, "data"); v.setUint32(40, n * 2, true);
        for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 2 ? 2 : -2, true);
        return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
    }

    function onEarbudTap() {
        const now = performance.now();
        if (now - hf.lastTap < 700) return;
        hf.lastTap = now;
        if (hf.tapAudio) hf.tapAudio.play().catch(() => { });
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        if (!hf.enabled) return;

        if (state.mode === "speaking") {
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
                try { navigator.mediaSession.setActionHandler(action, onEarbudTap); } catch (e) { /* ok */ }
            }
        } catch (e) { /* ok */ }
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

    async function hfEnable() {
        unlockTTS();
        try {
            await ensureStream();
        } catch (e) {
            fail(new Error("Microphone is blocked. Allow microphone access for this page, then try again."));
            return;
        }
        hf.useVadFallback = !SR;
        hf.srNetErrors = 0;
        hf.rec = SR ? buildRecognizer() : null;
        hf.enabled = true;
        hf.awake = false;
        hf.paused = false;
        startEarbudTap();
        updateHfUi();
        hfStartRec();
        const cmd = settings.wakeCommand || ("Wake up " + settings.assistantName);
        speak("Hands-free is on, " + settings.callName + ". Say " + cmd + " when you need me.");
    }

    function hfDisable() {
        hf.enabled = false;
        hf.awake = false;
        hf.paused = false;
        clearTimeout(hf.idleTimer);
        clearTimeout(hf.restartTimer);
        stopVadLoop();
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
        unlockTTS();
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
    if (greetBox) {
        greetBox.checked = !!settings.greetOnDevice;
        greetBox.addEventListener("change", () => { settings.greetOnDevice = greetBox.checked; saveSettings(); });
    }
    const askBox = $("#askBeforeCall");
    if (askBox) {
        askBox.checked = !!settings.askBeforeCall;
        askBox.addEventListener("change", () => { settings.askBeforeCall = askBox.checked; saveSettings(); });
    }
    const voiceToggle = $("#voiceToggle");
    if (voiceToggle) {
        const updateVoiceBtn = () => {
            voiceToggle.textContent = settings.voiceEnabled ? "🔊 Voice On" : "🔇 Muted";
            voiceToggle.setAttribute("aria-pressed", String(settings.voiceEnabled));
        };
        updateVoiceBtn();
        voiceToggle.addEventListener("click", () => {
            unlockTTS();
            settings.voiceEnabled = !settings.voiceEnabled;
            saveSettings();
            if (!settings.voiceEnabled) stopSpeaking();
            updateVoiceBtn();
        });
    }

    // settings inputs
    const nameInput = $("#assistantName");
    const callInput = $("#callName");
    const wakeInput = $("#wakeCommand");
    const rateInput = $("#rate");
    const budSelect = $("#earbudSelect");

    function syncInputsFromSettings() {
        if (nameInput) nameInput.value = settings.assistantName;
        if (callInput) callInput.value = settings.callName;
        if (wakeInput) wakeInput.value = settings.wakeCommand;
        if (rateInput) rateInput.value = settings.rate;
    }

    function applyTitle() {
        $("#title").textContent = settings.assistantName;
        document.title = settings.assistantName + " · Assistant";
        updateHfUi();
        updateBottomBar();
    }

    if (nameInput) {
        nameInput.addEventListener("input", () => {
            settings.assistantName = nameInput.value.trim() || DEFAULTS.assistantName;
            applyTitle(); saveSettings();
        });
    }
    if (callInput) {
        callInput.addEventListener("input", () => {
            settings.callName = callInput.value.trim() || DEFAULTS.callName;
            updateBottomBar(); saveSettings();
        });
    }
    if (wakeInput) {
        wakeInput.addEventListener("input", () => {
            settings.wakeCommand = wakeInput.value.trim() || ("Wake up " + settings.assistantName);
            updateHfUi(); updateBottomBar(); saveSettings();
        });
    }
    if (rateInput) rateInput.addEventListener("input", () => { settings.rate = Number(rateInput.value); saveSettings(); });
    if ($("#voice")) $("#voice").addEventListener("change", (e) => { settings.voiceURI = e.target.value; saveSettings(); });
    if ($("#testVoice")) {
        $("#testVoice").addEventListener("click", () => {
            unlockTTS();
            speak("Yes " + settings.callName + ", I’m " + settings.assistantName + " and voice output is working.");
        });
    }
    if (budSelect) {
        budSelect.addEventListener("change", () => {
            settings.earbudsName = budSelect.value;
            settings.earbudsText = budSelect.value ? budSelect.options[budSelect.selectedIndex].text : "";
            saveSettings();
            updateConnectedDeviceDisplay();
        });
    }

    if ("speechSynthesis" in window) {
        speechSynthesis.addEventListener("voiceschanged", populateVoices);
    }
    window.addEventListener("beforeunload", () => {
        stopTtsWatchdog();
        stopVadLoop();
        if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    });

    // Load user profile + recent chat history from MongoDB when logged in
    async function loadUserContext() {
        try {
            const r = await fetch("/api/me", { credentials: "same-origin" });
            if (r.ok) {
                const me = await r.json();
                const p = me.profile || {};
                if (p.call_name) settings.callName = p.call_name;
                if (p.wake_command) settings.wakeCommand = p.wake_command;
                if (p.assistant_name) settings.assistantName = p.assistant_name;
                saveSettings();
                syncInputsFromSettings();
                applyTitle();

                // Restore recent turns so flow continues seamlessly
                const hr = await fetch("/api/history", { credentials: "same-origin" });
                if (hr.ok) {
                    const turns = await hr.json();
                    if (Array.isArray(turns) && turns.length) {
                        turns.forEach((t) => addMessage(t.role, t.content));
                        state.history = turns.slice(-10);
                    }
                }
            }
        } catch (e) { /* offline or not logged in */ }
        renderEmpty();
    }

    // ------------------------------------------------------------------- start
    document.body.dataset.lock = "false";
    contacts = Store.contacts.load();
    syncInputsFromSettings();
    applyTitle();
    populateVoices();
    setMode("idle");
    loadUserContext();
    updateConnectedDeviceDisplay();
    populateEarbudChoices();

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
        navigator.mediaDevices.addEventListener("devicechange", () => {
            updateConnectedDeviceDisplay();
            populateEarbudChoices();
        });
    }
    setInterval(updateConnectedDeviceDisplay, DEVICE_CHECK_MS);

    fetch("/api/health")
        .then((r) => r.json())
        .then((h) => {
            if (!h.has_key) setStatus("Add your GROQ_API_KEY to the .env file, then restart the server.", "error");
        })
        .catch(() => setStatus("Can’t reach the server. Is uvicorn running?", "error"));
})();
