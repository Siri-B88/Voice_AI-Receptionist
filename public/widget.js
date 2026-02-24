(() => {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    return node;
  }

  function pickVoiceForLocale(locale) {
    const voices = window.speechSynthesis.getVoices();
    if (!voices?.length) return null;
    const exact = voices.find((v) => v.lang === locale);
    if (exact) return exact;
    const base = locale.split("-")[0];
    return voices.find((v) => v.lang?.startsWith(base)) || null;
  }

  function speak(text, { locale } = {}) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (locale) u.lang = locale;
    const v = locale ? pickVoiceForLocale(locale) : null;
    if (v) u.voice = v;
    u.rate = 1.0;
    u.pitch = 1.0;
    window.speechSynthesis.speak(u);
  }

  function createSessionId() {
    return "vd_" + Math.random().toString(16).slice(2) + "_" + Date.now().toString(16);
  }

  async function postJson(url, body, headers = {}) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${text}`);
    }
    return res.json();
  }

  function mount(options = {}) {
    const apiBase = options.apiBase || "";
    const brand = options.brand || "VoiceDesk";
    const position = options.position || "bottom-right";

    const sessionId = createSessionId();
    let locale = "en-US";
    let isOpen = false;
    let isListening = false;

    const launcher = el(
      "button",
      {
        class: `vd-launcher vd-pos-${position}`,
        type: "button",
        title: "Talk to receptionist",
        "aria-label": "Open VoiceDesk",
      },
      [
        el("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
          el("path", {
            d: "M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 14 0h-2Zm-5 9a7 7 0 0 0 7-7h-2a5 5 0 0 1-10 0H5a7 7 0 0 0 7 7Z",
          }),
        ]),
      ]
    );

    const statusDot = el("span", { class: "vd-dot" });
    const statusText = el("span", { text: "Idle" });
    const statusBadge = el("div", { class: "vd-badge" }, [statusDot, statusText]);

    const langSelect = el(
      "select",
      { class: "vd-select", title: "Language" },
      [
        el("option", { value: "en-US", text: "English" }),
        el("option", { value: "hi-IN", text: "Hindi" }),
        el("option", { value: "kn-IN", text: "Kannada" }),
      ]
    );

    const closeBtn = el("button", { class: "vd-btn", type: "button", text: "Close" });
    const stopVoiceBtn = el("button", { class: "vd-btn vd-btn--danger", type: "button", text: "Stop voice" });

    const header = el("div", { class: "vd-header" }, [
      el("div", { class: "vd-brand" }, [el("strong", { text: brand }), el("span", { text: "24/7 voice receptionist" })]),
      el("div", { class: "vd-actions" }, [langSelect, stopVoiceBtn, closeBtn]),
    ]);

    const body = el("div", { class: "vd-body" }, []);

    const input = el("input", {
      class: "vd-input",
      placeholder: "Type a message (or use the mic)…",
      autocomplete: "off",
      inputmode: "text",
    });

    const micBtn = el(
      "button",
      { class: "vd-mic", type: "button", title: "Talk", "aria-pressed": "false" },
      [
        el("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, [
          el("path", {
            d: "M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 14 0h-2Z",
          }),
        ]),
      ]
    );

    const footer = el("div", { class: "vd-footer" }, [
      el("div", {}, [statusBadge, el("div", { style: "height: 8px" }), input]),
      micBtn,
    ]);

    const panel = el("div", { class: `vd-panel vd-panel-${position}`, role: "dialog", "aria-label": "VoiceDesk" }, [
      header,
      body,
      footer,
    ]);

    function setStatus({ listening = false, danger = false, text = "Idle" } = {}) {
      statusText.textContent = text;
      statusDot.className = "vd-dot" + (listening ? " vd-dot--on" : "") + (danger ? " vd-dot--danger" : "");
    }

    function addMessage(text, who) {
      const msg = el("div", { class: `vd-msg vd-msg--${who}`, text });
      body.appendChild(msg);
      body.scrollTop = body.scrollHeight;
    }

    async function sendToBackend(text) {
      addMessage(text, "user");
      setStatus({ listening: isListening, text: "Thinking…" });
      const data = await postJson(`${apiBase}/api/chat`, { message: text, locale, sessionId }, { "x-session-id": sessionId });
      if (data?.locale) locale = data.locale;
      addMessage(data.reply, "ai");
      setStatus({ listening: isListening, danger: Boolean(data.emergency), text: data.emergency ? "Emergency" : "Idle" });
      speak(data.reply, { locale });
    }

    // SpeechRecognition
    let recognizer = null;
    if (SpeechRecognition) {
      recognizer = new SpeechRecognition();
      recognizer.continuous = false;
      recognizer.interimResults = true;
      recognizer.maxAlternatives = 1;
    }

    let interim = "";

    function startListening() {
      if (!recognizer) {
        addMessage("SpeechRecognition is not supported in this browser. Try Chrome/Edge.", "ai");
        speak("Speech recognition is not supported in this browser. Please try Chrome or Edge.", { locale });
        return;
      }
      if (isListening) return;
      isListening = true;
      interim = "";
      recognizer.lang = locale;
      micBtn.setAttribute("aria-pressed", "true");
      setStatus({ listening: true, text: "Listening…" });
      try {
        recognizer.start();
      } catch {
        // ignore: start can throw if called too quickly
      }
    }

    function stopListening() {
      if (!recognizer) return;
      isListening = false;
      micBtn.setAttribute("aria-pressed", "false");
      setStatus({ listening: false, text: "Idle" });
      try {
        recognizer.stop();
      } catch {
        // ignore
      }
    }

    if (recognizer) {
      recognizer.onresult = (ev) => {
        let finalText = "";
        interim = "";
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const res = ev.results[i];
          const txt = res[0]?.transcript || "";
          if (res.isFinal) finalText += txt;
          else interim += txt;
        }
        setStatus({ listening: true, text: interim ? `Listening… (${interim.trim()})` : "Listening…" });
        if (finalText.trim()) {
          stopListening();
          sendToBackend(finalText.trim()).catch((e) => {
            addMessage(`Error: ${e.message}`, "ai");
            setStatus({ listening: false, danger: true, text: "Error" });
          });
        }
      };

      recognizer.onerror = (ev) => {
        stopListening();
        addMessage(`Mic error: ${ev.error || "unknown"}`, "ai");
        setStatus({ listening: false, danger: true, text: "Mic error" });
      };

      recognizer.onend = () => {
        if (isListening) {
          // If ended unexpectedly, update UI.
          isListening = false;
          micBtn.setAttribute("aria-pressed", "false");
          setStatus({ listening: false, text: "Idle" });
        }
      };
    }

    // UI events
    launcher.addEventListener("click", () => {
      isOpen = !isOpen;
      panel.style.display = isOpen ? "flex" : "none";
      if (isOpen && body.childNodes.length === 0) {
        const hello =
          locale === "hi-IN"
            ? "नमस्ते! आप बोलकर या लिखकर अपॉइंटमेंट बुक कर सकते हैं।"
            : locale === "kn-IN"
              ? "ನಮಸ್ಕಾರ! ನೀವು ಮಾತನಾಡಿ ಅಥವಾ ಟೈಪ್ ಮಾಡಿ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಬಹುದು."
              : "Hi! Tap the mic and speak, or type your request.";
        addMessage(hello, "ai");
        speak(hello, { locale });
      }
      if (!isOpen) stopListening();
    });

    closeBtn.addEventListener("click", () => {
      isOpen = false;
      panel.style.display = "none";
      stopListening();
    });

    stopVoiceBtn.addEventListener("click", () => {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    });

    micBtn.addEventListener("click", () => {
      if (isListening) stopListening();
      else startListening();
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const text = input.value.trim();
        if (!text) return;
        input.value = "";
        sendToBackend(text).catch((err) => {
          addMessage(`Error: ${err.message}`, "ai");
          setStatus({ listening: false, danger: true, text: "Error" });
        });
      }
    });

    langSelect.addEventListener("change", () => {
      locale = langSelect.value;
      if (recognizer) recognizer.lang = locale;
      const msg =
        locale === "hi-IN"
          ? "भाषा हिंदी में सेट कर दी गई है।"
          : locale === "kn-IN"
            ? "ಭಾಷೆಯನ್ನು ಕನ್ನಡಕ್ಕೆ ಸೆಟ್ ಮಾಡಲಾಗಿದೆ."
            : "Language set to English.";
      addMessage(msg, "ai");
      speak(msg, { locale });
    });

    // Ensure voices list is populated (Chrome loads async).
    window.speechSynthesis.onvoiceschanged = () => {
      pickVoiceForLocale(locale);
    };

    // Mount
    document.body.appendChild(launcher);
    document.body.appendChild(panel);
    panel.style.display = "none";

    setStatus({ listening: false, text: "Idle" });
    langSelect.value = locale;
  }

  window.VoiceDeskWidget = { mount };
})();

