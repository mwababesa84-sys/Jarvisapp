import { useState, useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { SpeechRecognition as NativeSR } from "@capacitor-community/speech-recognition";
import { LocalNotifications } from "@capacitor/local-notifications";

const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};
const NATIVE = Capacitor.isNativePlatform();

const SYSTEM =
  "You are Jarvis, a calm, quick, dryly witty personal assistant living on the user's phone. " +
  "Reply in one to three short sentences unless asked for more. Plain text only, no markdown. " +
  "You cannot control the phone itself; timers, notes and the clock are handled by the app before a message reaches you.";

const UNITS = { s: 1, sec: 1, second: 1, m: 60, min: 60, minute: 60, h: 3600, hr: 3600, hour: 3600 };

const fmt = (secs) => {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(r).padStart(2, "0");
};

let uid = Date.now() % 1000000000;
const nid = () => ++uid;

export default function Jarvis() {
  const [messages, setMessages] = useState([
    { id: nid(), role: "assistant", text: "Online. Ask me anything, or try “timer 5 minutes” or “note: buy milk”." },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [tab, setTab] = useState("chat");
  const [timers, setTimers] = useState([]);
  const [notes, setNotes] = useState(() => store.get("jarvis.notes", []));
  const [apiKey, setApiKey] = useState(() => store.get("jarvis.key", ""));
  const [model, setModel] = useState(() => store.get("jarvis.model", "claude-sonnet-5-5"));
  useEffect(() => store.set("jarvis.notes", notes), [notes]);
  useEffect(() => store.set("jarvis.key", apiKey), [apiKey]);
  useEffect(() => store.set("jarvis.model", model), [model]);
  const [now, setNow] = useState(Date.now());
  const convo = useRef([]);
  const scroller = useRef(null);
  const recog = useRef(null);

  const hasSpeech =
    NATIVE || (typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition));

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const due = timers.filter((t) => !t.done && t.end <= now);
    if (!due.length) return;
    setTimers((ts) => ts.map((t) => (due.find((d) => d.id === t.id) ? { ...t, done: true } : t)));
    due.forEach((d) => {
      addMsg({ role: "tool", tool: "timer", text: `${d.label} is up.` });
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    });
    // eslint-disable-next-line
  }, [now]);

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, tab]);

  const addMsg = (m) => setMessages((ms) => [...ms, { id: nid(), ...m }]);

  const say = (text) => {
    if (!speak || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  };

  const reply = (text) => {
    addMsg({ role: "assistant", text });
    say(text);
  };

  const runLocal = (text) => {
    const t = text.trim();
    let m = t.match(/timer\s+(?:for\s+)?(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|s|m|h)\b/i);
    if (m) {
      const unit = m[2].toLowerCase().replace(/s$/, "");
      const secs = parseInt(m[1], 10) * (UNITS[unit] || 60);
      const label = `${m[1]} ${m[2].toLowerCase()}`;
      const tid = nid();
      setTimers((ts) => [...ts, { id: tid, label, end: Date.now() + secs * 1000, total: secs, done: false }]);
      if (NATIVE) {
        LocalNotifications.requestPermissions()
          .then(() => LocalNotifications.schedule({ notifications: [{ id: tid, title: "Jarvis", body: `${label} timer is up.`, schedule: { at: new Date(Date.now() + secs * 1000), allowWhileIdle: true } }] }))
          .catch(() => {});
      }
      addMsg({ role: "tool", tool: "timer", text: `Started ${label}.` });
      say(`Timer set for ${label}.`);
      return true;
    }
    m = t.match(/^(?:note|remember)\s*[:\-]?\s+(.+)/i);
    if (m) {
      setNotes((n) => [{ id: nid(), text: m[1] }, ...n]);
      addMsg({ role: "tool", tool: "note", text: `Saved: ${m[1]}` });
      say("Saved.");
      return true;
    }
    if (/what('?s| is)?\s+(the\s+)?(time|date)|time is it/i.test(t)) {
      const d = new Date();
      reply(
        d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) +
          ", " +
          d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) +
          "."
      );
      return true;
    }
    if (/^[\d\s+\-*/().%]+$/.test(t) && /\d/.test(t) && /[+\-*/%]/.test(t)) {
      try {
        const v = Function(`"use strict"; return (${t})`)();
        if (Number.isFinite(v)) {
          addMsg({ role: "tool", tool: "calc", text: `${t} = ${+v.toFixed(8)}` });
          return true;
        }
      } catch (e) {}
    }
    if (/^(clear|delete|erase)\s+(all\s+)?(my\s+)?notes/i.test(t)) {
      addMsg({
        role: "approval",
        text: `Delete all ${notes.length} saved note${notes.length === 1 ? "" : "s"}?`,
        state: "pending",
        action: "clear-notes",
      });
      return true;
    }
    return false;
  };

  const decide = (id, allow, action) => {
    setMessages((ms) => ms.map((m) => (m.id === id ? { ...m, state: allow ? "allowed" : "denied" } : m)));
    if (allow && action === "clear-notes") {
      setNotes([]);
      addMsg({ role: "tool", tool: "note", text: "All notes deleted." });
    }
  };

  const send = async (raw) => {
    const text = (raw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setTab("chat");
    addMsg({ role: "user", text });
    if (runLocal(text)) return;

    if (!apiKey) {
      reply("I need your Anthropic API key first. Open Settings and paste it in.");
      setTab("settings");
      return;
    }
    convo.current = [...convo.current, { role: "user", content: text }];
    setBusy(true);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model,
          max_tokens: 1000,
          system: SYSTEM,
          messages: convo.current.slice(-20),
        }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error.message);
      const out = (data.content || []).map((c) => (c.type === "text" ? c.text : "")).join("").trim();
      if (!out) throw new Error("empty");
      convo.current = [...convo.current, { role: "assistant", content: out }];
      reply(out);
    } catch (e) {
      convo.current = convo.current.slice(0, -1);
      addMsg({ role: "error", text: "Couldn’t get a reply: " + (e.message === "empty" ? "empty response." : e.message) });
    }
    setBusy(false);
  };

  const toggleMic = async () => {
    if (!hasSpeech) return;
    if (NATIVE) {
      try {
        const perm = await NativeSR.requestPermissions();
        if (perm.speechRecognition !== "granted") {
          addMsg({ role: "error", text: "Microphone permission is off. Enable it in Android settings." });
          return;
        }
        setListening(true);
        const res = await NativeSR.start({ language: navigator.language || "en-US", maxResults: 1, popup: true });
        setListening(false);
        if (res && res.matches && res.matches[0]) send(res.matches[0]);
      } catch (e) {
        setListening(false);
      }
      return;
    }
    if (listening && recog.current) {
      recog.current.stop();
      return;
    }
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    const r = new R();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.onstart = () => setListening(true);
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    r.onresult = (e) => send(e.results[0][0].transcript);
    recog.current = r;
    r.start();
  };

  const state = listening ? "listening" : busy ? "thinking" : "idle";
  const status = { listening: "Listening", thinking: "Thinking", idle: "Ready" }[state];
  const active = timers.filter((t) => !t.done);

  return (
    <div className="jv">
      <style>{css}</style>

      <header>
        <div className="brand">
          <span className="name">Jarvis</span>
          <span className="status">{status}</span>
        </div>
        <nav>
          <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>
            Chat
          </button>
          <button className={tab === "settings" ? "on" : ""} onClick={() => setTab("settings")}>
            Settings
          </button>
          <button className={tab === "tray" ? "on" : ""} onClick={() => setTab("tray")}>
            Timers &amp; notes{active.length + notes.length ? ` (${active.length + notes.length})` : ""}
          </button>
        </nav>
      </header>

      <div className={"orbwrap " + state}>
        <svg viewBox="0 0 200 200" className="orb" aria-hidden="true">
          <circle cx="100" cy="100" r="92" className="r1" />
          <circle cx="100" cy="100" r="74" className="r2" />
          <circle cx="100" cy="100" r="56" className="r3" />
          <circle cx="100" cy="100" r="30" className="core" />
        </svg>
      </div>

      <main ref={scroller}>
        {tab === "settings" ? (
          <div className="tray">
            <h3>Anthropic API key</h3>
            <input className="field" type="password" value={apiKey} placeholder="sk-ant-..." onChange={(e) => setApiKey(e.target.value.trim())} />
            <p className="empty">Stored only on this phone and sent only to Anthropic. Get a key at console.anthropic.com. Usage is billed to you.</p>
            <h3>Model</h3>
            <input className="field" value={model} onChange={(e) => setModel(e.target.value.trim())} />
          </div>
        ) : tab === "chat" ? (
          messages.map((m) => {
            if (m.role === "tool")
              return (
                <div key={m.id} className="tool">
                  <b>{m.tool}</b>
                  <span>{m.text}</span>
                </div>
              );
            if (m.role === "approval")
              return (
                <div key={m.id} className="approval">
                  <p>{m.text}</p>
                  {m.state === "pending" ? (
                    <div className="row">
                      <button className="allow" onClick={() => decide(m.id, true, m.action)}>
                        Allow
                      </button>
                      <button onClick={() => decide(m.id, false, m.action)}>Deny</button>
                    </div>
                  ) : (
                    <small>{m.state === "allowed" ? "Allowed" : "Denied"}</small>
                  )}
                </div>
              );
            return (
              <div key={m.id} className={"bubble " + m.role}>
                {m.text}
              </div>
            );
          })
        ) : (
          <div className="tray">
            <h3>Timers</h3>
            {timers.length === 0 && <p className="empty">None running. Say “timer 10 minutes”.</p>}
            {timers.map((t) => (
              <div key={t.id} className={"item" + (t.done ? " done" : "")}>
                <span>{t.label}</span>
                <span className="time">{t.done ? "Done" : fmt((t.end - now) / 1000)}</span>
                <i style={{ width: t.done ? "100%" : `${100 - ((t.end - now) / 1000 / t.total) * 100}%` }} />
              </div>
            ))}
            {timers.some((t) => t.done) && (
              <button className="link" onClick={() => setTimers((ts) => ts.filter((t) => !t.done))}>
                Clear finished
              </button>
            )}
            <h3>Notes</h3>
            {notes.length === 0 && <p className="empty">Nothing saved. Say “note: pick up parcel”.</p>}
            {notes.map((n) => (
              <div key={n.id} className="item note">
                <span>{n.text}</span>
                <button className="x" aria-label="Delete note" onClick={() => setNotes((ns) => ns.filter((x) => x.id !== n.id))}>
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        {busy && tab === "chat" && <div className="bubble assistant dots">···</div>}
      </main>

      <footer>
        <div className="chips">
          {["timer 5 minutes", "what time is it", "Give me a fun fact"].map((c) => (
            <button key={c} onClick={() => send(c)} disabled={busy}>
              {c}
            </button>
          ))}
          <button className={speak ? "on" : ""} onClick={() => setSpeak(!speak)}>
            {speak ? "Voice replies on" : "Voice replies off"}
          </button>
        </div>
        <div className="bar">
          <input
            value={input}
            placeholder="Ask Jarvis"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
          />
          {hasSpeech && (
            <button className={"mic" + (listening ? " live" : "")} onClick={toggleMic} aria-label={listening ? "Stop listening" : "Speak"}>
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <rect x="9" y="3" width="6" height="12" rx="3" />
                <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
              </svg>
            </button>
          )}
          <button className="send" onClick={() => send()} disabled={busy || !input.trim()}>
            Send
          </button>
        </div>
      </footer>
    </div>
  );
}

const css = `
.jv{--ink:#0d1b2a;--ink2:#14283d;--line:#27425e;--ice:#e3edf5;--mute:#8fa6bb;--amber:#f0a53a;
  font-family:"Avenir Next","Segoe UI",system-ui,sans-serif;background:var(--ink);color:var(--ice);
  height:100dvh;min-height:560px;max-width:480px;margin:0 auto;display:flex;flex-direction:column;overflow:hidden}
.jv *{box-sizing:border-box}
.jv button{font:inherit;color:inherit;background:none;border:1px solid var(--line);border-radius:999px;padding:8px 14px;cursor:pointer}
.jv button:focus-visible,.jv input:focus-visible{outline:2px solid var(--amber);outline-offset:2px}
.jv button:disabled{opacity:.4;cursor:default}
.jv header{display:flex;align-items:center;justify-content:space-between;padding:14px 16px 4px;gap:8px}
.brand{display:flex;flex-direction:column}
.name{font-size:22px;font-weight:700;letter-spacing:.02em}
.status{font-size:13px;color:var(--amber)}
.jv nav{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.jv nav button{font-size:13px;padding:6px 12px}
.jv nav button.on,.chips button.on{background:var(--ice);color:var(--ink);border-color:var(--ice)}
.orbwrap{display:flex;justify-content:center;padding:4px 0 0}
.orb{width:132px;height:132px;overflow:visible}
.orb circle{fill:none;stroke:var(--line);stroke-width:1.5;transform-origin:100px 100px}
.orb .r1{stroke-dasharray:3 9}
.orb .r2{stroke:#3d6489;stroke-dasharray:40 14}
.orb .r3{stroke:var(--mute);stroke-dasharray:90 30}
.orb .core{fill:var(--ink2);stroke:var(--amber);stroke-width:2.5;transition:r .3s}
.thinking .r2{animation:spin 2.4s linear infinite}
.thinking .r3{animation:spin 3.6s linear infinite reverse}
.thinking .r1{animation:spin 9s linear infinite}
.listening .core{fill:var(--amber);animation:beat 1s ease-in-out infinite}
.listening .r1,.listening .r2{stroke:var(--amber)}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes beat{50%{transform:scale(1.25)}}
@media (prefers-reduced-motion:reduce){.orb *{animation:none!important}}
.jv main{flex:1;overflow-y:auto;padding:10px 16px;display:flex;flex-direction:column;gap:10px}
.bubble{max-width:84%;padding:10px 14px;border-radius:18px;line-height:1.4;font-size:15px;white-space:pre-wrap}
.bubble.user{align-self:flex-end;background:var(--ice);color:var(--ink);border-bottom-right-radius:4px}
.bubble.assistant{align-self:flex-start;background:var(--ink2);border:1px solid var(--line);border-bottom-left-radius:4px}
.bubble.error{align-self:flex-start;color:#ffb4a8;border:1px solid #7a3a32;border-radius:12px;font-size:14px}
.dots{letter-spacing:.3em;color:var(--mute)}
.tool{display:flex;gap:10px;align-items:baseline;border-left:3px solid var(--amber);padding:2px 0 2px 10px;font-size:14px;color:var(--mute)}
.tool b{color:var(--amber);font-weight:600}
.approval{border:1px solid var(--amber);border-radius:14px;padding:12px 14px;background:var(--ink2)}
.approval p{margin:0 0 10px;font-size:15px}
.approval .row{display:flex;gap:8px}
.approval .allow{background:var(--amber);border-color:var(--amber);color:var(--ink);font-weight:600}
.approval small{color:var(--mute)}
.tray h3{margin:12px 0 8px;font-size:15px;color:var(--mute);font-weight:600}
.tray .empty{margin:0;color:var(--mute);font-size:14px}
.field{width:100%;font:inherit;font-size:16px;color:var(--ice);background:var(--ink2);border:1px solid var(--line);border-radius:12px;padding:11px 14px;margin-bottom:8px}
.item{position:relative;display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px 14px;margin-bottom:8px;border:1px solid var(--line);border-radius:12px;background:var(--ink2);overflow:hidden}
.item i{position:absolute;left:0;bottom:0;height:3px;background:var(--amber)}
.item .time{font-variant-numeric:tabular-nums;font-size:20px;font-weight:600}
.item.done{opacity:.55}
.item.note{padding:10px 8px 10px 14px}
.item .x{border:none;font-size:22px;padding:0 10px;line-height:1;color:var(--mute)}
.jv .link{border:none;color:var(--amber);padding:4px 0;font-size:14px}
.jv footer{padding:6px 12px 14px;border-top:1px solid var(--line);background:var(--ink)}
.chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:8px;scrollbar-width:none}
.chips button{white-space:nowrap;font-size:13px;padding:6px 12px;color:var(--mute)}
.bar{display:flex;gap:8px;align-items:center}
.bar input{flex:1;min-width:0;font:inherit;font-size:16px;color:var(--ice);background:var(--ink2);border:1px solid var(--line);border-radius:999px;padding:11px 16px}
.bar input::placeholder{color:var(--mute)}
.mic{width:42px;height:42px;padding:0!important;display:flex;align-items:center;justify-content:center}
.mic.live{background:var(--amber);color:var(--ink);border-color:var(--amber)}
.send{background:var(--amber)!important;color:var(--ink)!important;border-color:var(--amber)!important;font-weight:700}
`;
