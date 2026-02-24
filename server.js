import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as chrono from "chrono-node";
import { all, get, initDb, openDb, run } from "./db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT ? Number(process.env.PORT) : 5173;

const app = express();
app.use(express.json({ limit: "256kb" }));

// Simple session id support for context memory.
app.use((req, _res, next) => {
  req.sessionId =
    req.get("x-session-id") ||
    req.query.sessionId ||
    req.body?.sessionId ||
    "anon";
  next();
});

const db = openDb();
await initDb(db);

const EMERGENCY_KEYWORDS = ["bleeding", "pain", "urgent", "chest pain", "unconscious", "stroke"];

function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function detectEmergency(message) {
  const text = normalizeText(message);
  return EMERGENCY_KEYWORDS.some((k) => text.includes(k));
}

function detectLocale(message, requestedLocale) {
  const text = normalizeText(message);
  if (requestedLocale) return requestedLocale;
  if (text.includes("hindi") || text.includes("हिंदी")) return "hi-IN";
  if (text.includes("kannada") || text.includes("ಕನ್ನಡ")) return "kn-IN";
  if (text.includes("english")) return "en-US";
  return null;
}

function detectIntent(message) {
  const text = normalizeText(message);
  if (!text) return "smalltalk";

  if (detectEmergency(text)) return "emergency";

  if (text.includes("availability") || text.includes("available") || text.includes("slots")) {
    return "availability";
  }
  if (text.includes("book") || text.includes("appointment") || text.includes("schedule")) {
    return "book";
  }
  if (text.includes("leave a message") || text.startsWith("message") || text.includes("take a message")) {
    return "message";
  }
  if (text.includes("what did i say") || text.includes("last time") || text.includes("came last week")) {
    return "memory";
  }

  return "smalltalk";
}

function toDateTimeParts(dateObj) {
  const yyyy = dateObj.getFullYear();
  const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
  const dd = String(dateObj.getDate()).padStart(2, "0");
  const hh = String(dateObj.getHours()).padStart(2, "0");
  const min = String(dateObj.getMinutes()).padStart(2, "0");
  return { date: `${yyyy}-${mm}-${dd}`, time: `${hh}:${min}` };
}

async function isSlotTaken(date, time) {
  const row = await get(
    db,
    `SELECT id FROM appointments WHERE date = ? AND time = ? AND status = 'confirmed' LIMIT 1`,
    [date, time]
  );
  return Boolean(row);
}

async function findNextAvailable(date, time) {
  // Try the requested slot, then next 6 half-hour increments.
  const base = new Date(`${date}T${time}:00`);
  for (let i = 0; i < 7; i++) {
    const d = new Date(base.getTime() + i * 30 * 60 * 1000);
    const { date: dStr, time: tStr } = toDateTimeParts(d);
    // Keep suggestions on same date for simplicity.
    if (dStr !== date) break;
    if (!(await isSlotTaken(dStr, tStr))) return { date: dStr, time: tStr };
  }
  return null;
}

function replyForEmergency(locale) {
  if (locale === "hi-IN") {
    return "यह आपात स्थिति लगती है। कृपया तुरंत स्थानीय आपातकालीन नंबर पर कॉल करें। यदि यह मेडिकल इमरजेंसी है, तो तुरंत एम्बुलेंस बुलाएँ।";
  }
  if (locale === "kn-IN") {
    return "ಇದು ತುರ್ತು ಪರಿಸ್ಥಿತಿ ಆಗಿರಬಹುದು. ದಯವಿಟ್ಟು ತಕ್ಷಣ ಸ್ಥಳೀಯ ಎಮರ್ಜೆನ್ಸಿ ಸಂಖ್ಯೆಗೆ ಕರೆ ಮಾಡಿ. ವೈದ್ಯಕೀಯ ತುರ್ತು ಇದ್ದರೆ ಆಂಬ್ಯುಲೆನ್ಸ್ ಕರೆ ಮಾಡಿ.";
  }
  return "This sounds urgent. Please call your local emergency number immediately. If this is a medical emergency, call an ambulance now.";
}

function defaultGreeting(locale) {
  if (locale === "hi-IN") return "नमस्ते! मैं VoiceDesk रिसेप्शनिस्ट हूँ। मैं अपॉइंटमेंट बुक कर सकती हूँ, उपलब्धता बता सकती हूँ, या संदेश ले सकती हूँ।";
  if (locale === "kn-IN") return "ನಮಸ್ಕಾರ! ನಾನು VoiceDesk ರಿಸೆಪ್ಷನಿಸ್ಟ್. ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಲು, ಲಭ್ಯತೆ ನೋಡಲು, ಅಥವಾ ಸಂದೇಶ ಬಿಡಲು ಸಹಾಯ ಮಾಡುತ್ತೇನೆ.";
  return "Hi! I’m VoiceDesk, your AI receptionist. I can book appointments, check availability, or take a message.";
}

async function logTurn({ sessionId, userMessage, aiReply, locale, intent }) {
  await run(
    db,
    `INSERT INTO conversation_logs (session_id, user_message, ai_reply, locale, intent) VALUES (?, ?, ?, ?, ?)`,
    [sessionId, userMessage, aiReply, locale || null, intent || null]
  );
}

app.get("/api/health", async (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/appointments", async (_req, res) => {
  const rows = await all(
    db,
    `SELECT id, name, date, time, status, notes, created_at FROM appointments ORDER BY date, time`
  );
  res.json({ appointments: rows });
});

app.post("/api/chat", async (req, res) => {
  try {
    const sessionId = req.sessionId;
    const message = String(req.body?.message || "").trim();
    const requestedLocale = req.body?.locale || null;

    const inferredLocale = detectLocale(message, requestedLocale) || requestedLocale || "en-US";
    const intent = detectIntent(message);

    if (!message) {
      const reply = defaultGreeting(inferredLocale);
      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent });
    }

    if (intent === "emergency") {
      const reply = replyForEmergency(inferredLocale);
      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent, emergency: true });
    }

    if (intent === "memory") {
      const last = await get(
        db,
        `SELECT user_message, ai_reply, timestamp FROM conversation_logs
         WHERE session_id = ? AND user_message != ''
         ORDER BY id DESC LIMIT 1`,
        [sessionId]
      );
      const reply = last
        ? `Last time you said: "${last.user_message}". I replied: "${last.ai_reply}".`
        : "I don’t have any prior messages for this session yet.";
      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent });
    }

    if (intent === "message") {
      // Naive extraction: "my name is X" and phone numbers.
      const text = normalizeText(message);
      const nameMatch = text.match(/my name is ([a-z ]{2,40})/i);
      const phoneMatch = message.match(/(\+?\d[\d\s-]{7,}\d)/);
      const name = nameMatch ? nameMatch[1].trim() : null;
      const phone = phoneMatch ? phoneMatch[1].trim() : null;

      await run(
        db,
        `INSERT INTO messages (session_id, name, phone, message) VALUES (?, ?, ?, ?)`,
        [sessionId, name, phone, message]
      );

      const reply =
        inferredLocale === "hi-IN"
          ? "धन्यवाद। मैंने आपका संदेश दर्ज कर लिया है।"
          : inferredLocale === "kn-IN"
            ? "ಧನ್ಯವಾದಗಳು. ನಿಮ್ಮ ಸಂದೇಶವನ್ನು ದಾಖಲಿಸಿದ್ದೇನೆ."
            : "Thanks — I’ve saved your message. Someone will get back to you soon.";

      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent });
    }

    if (intent === "availability") {
      // If user mentions a date/time, check that slot; otherwise show today's next few open slots (simple).
      const parsed = chrono.parse(message, new Date(), { forwardDate: true });
      let reply = "";
      if (parsed?.length) {
        const dt = parsed[0].start.date();
        const { date, time } = toDateTimeParts(dt);
        const taken = await isSlotTaken(date, time);
        if (!taken) {
          reply = `Yes — ${date} at ${time} is available. Would you like me to book it?`;
        } else {
          const next = await findNextAvailable(date, time);
          reply = next
            ? `That slot is taken. Next available on ${next.date} is ${next.time}. Want me to book it?`
            : `That slot is taken, and I couldn't find another open slot that day near that time.`;
        }
      } else {
        reply = "Tell me the day and time you prefer, and I’ll check availability.";
      }
      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent });
    }

    if (intent === "book") {
      const parsed = chrono.parse(message, new Date(), { forwardDate: true });
      if (!parsed?.length) {
        const reply =
          inferredLocale === "hi-IN"
            ? "कृपया तारीख और समय बताइए (उदाहरण: कल शाम 5 बजे)।"
            : inferredLocale === "kn-IN"
              ? "ದಯವಿಟ್ಟು ದಿನ ಮತ್ತು ಸಮಯ ಹೇಳಿ (ಉದಾ: ನಾಳೆ ಸಂಜೆ 5)."
              : "Sure — what day and time would you like to book? (Example: tomorrow at 5pm)";
        await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
        return res.json({ reply, locale: inferredLocale, intent, needs: ["datetime"] });
      }

      const dt = parsed[0].start.date();
      const { date, time } = toDateTimeParts(dt);

      if (await isSlotTaken(date, time)) {
        const next = await findNextAvailable(date, time);
        const reply = next
          ? `That slot is already booked. I can book ${next.date} at ${next.time} instead — should I confirm?`
          : "That slot is already booked, and I don’t see nearby openings that day. Try another time?";
        await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
        return res.json({ reply, locale: inferredLocale, intent, suggested: next || null });
      }

      // Name extraction if provided; otherwise leave null.
      const text = normalizeText(message);
      const nameMatch = text.match(/(my name is|i am)\s+([a-z ]{2,40})/i);
      const name = nameMatch ? nameMatch[2].trim() : null;

      await run(
        db,
        `INSERT INTO appointments (name, date, time, status, notes) VALUES (?, ?, ?, 'confirmed', ?)`,
        [name, date, time, null]
      );

      const reply =
        inferredLocale === "hi-IN"
          ? `आपका अपॉइंटमेंट ${date} को ${time} बजे के लिए कन्फर्म हो गया है।`
          : inferredLocale === "kn-IN"
            ? `ನಿಮ್ಮ ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ${date} ರಂದು ${time}ಕ್ಕೆ ದೃಢವಾಗಿದೆ.`
            : `Your appointment is confirmed for ${date} at ${time}.`;

      await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
      return res.json({ reply, locale: inferredLocale, intent, booking: { date, time, name } });
    }

    // Smalltalk / fallback
    const reply =
      inferredLocale === "hi-IN"
        ? "मैं अपॉइंटमेंट बुक कर सकती हूँ, उपलब्धता बता सकती हूँ, या संदेश ले सकती हूँ। आप क्या करना चाहेंगे?"
        : inferredLocale === "kn-IN"
          ? "ನಾನು ಅಪಾಯಿಂಟ್‌ಮೆಂಟ್ ಬುಕ್ ಮಾಡಬಹುದು, ಲಭ್ಯತೆ ಹೇಳಬಹುದು, ಅಥವಾ ಸಂದೇಶ ತೆಗೆದುಕೊಳ್ಳಬಹುದು. ನೀವು ಏನು ಬೇಕು?"
          : "I can book an appointment, check availability, or take a message. What would you like to do?";

    await logTurn({ sessionId, userMessage: message, aiReply: reply, locale: inferredLocale, intent });
    res.json({ reply, locale: inferredLocale, intent });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

// Serve widget + demo page
app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log(`VoiceDesk running at http://localhost:${PORT}`);
});

