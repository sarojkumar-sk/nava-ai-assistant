/**
 * wake_mode.js  (v2 — TTS-echo-safe)
 *
 * "Hey Nova" / Ready activation mode for the Command Center.
 *
 * HOW IT WORKS
 * ─────────────
 * 1. User clicks "Hey Nova" button → mic permission → continuous background
 *    SpeechRecognition listens for activation phrases.
 * 2. On match → show/speak the activation reply ONCE → open command mic
 *    (after TTS finishes + a 1.2 s cooldown to let the acoustic tail clear).
 * 3. Command mic is the same startListening() used by the bottom mic button.
 *    Its onresult filters out Nova's own activation reply (echo guard).
 * 4. The spoken command reaches sendMessage() → /chat → normal flow.
 * 5. After the reply: session ends, wake rec restarts.
 *
 * KEY BUGS FIXED vs v1
 * ─────────────────────
 * A. TTS echo loop — Nova's own "Main ready hoon…" was picked up by the mic
 *    and re-processed as a command.
 *    Fix: (a) wait for utterance.onend before opening mic; (b) 1.2 s cooldown
 *         after TTS ends; (c) echo-filter rejects transcripts that match the
 *         activation reply.
 *
 * B. Race between TTS not-started and mic-open — the voice_state polling
 *    sometimes saw 'idle' before 'speaking' was set, opened the mic too early.
 *    Fix: use utterance.onend directly instead of polling voice state.
 *
 * C. Wake rec restart during active session could start a second recognition.
 *    Fix: _stopWakeRec() on activation and clear _restartTimer every time
 *         state → 'listening' fires.
 *
 * D. 'ready', 'रेडी' as standalone activation phrases were too broad.
 *    Fix: removed — only "hey nova" family remains.
 *
 * LOAD ORDER
 * ───────────
 * config.js → auth.js → prefs.js → script.js → voice_state.js → wake_mode.js
 */

'use strict';

(function installWakeMode() {

  // ── Constants ────────────────────────────────────────────────
  const READY_TIMEOUT_MS  = 30_000;  // return to idle N ms after command mic opens
  const RESTART_DELAY_MS  = 800;     // delay before restarting wake rec after a session
  const TTS_COOLDOWN_MS   = 1200;    // wait after TTS ends before opening command mic

  const ACTIVATION_REPLY  = 'Main ready hoon. Aapki kya madad kar sakta hoon?';

  // Activation phrases — only unambiguous multi-word phrases.
  // Single words like "ready" excluded: too common in normal speech.
  const ACTIVATION_PHRASES = [
    'hey nova',
    'hey nova ready',
    'nova ready',
    'हे नोवा',      // "hey nova" Devanagari
    'नोवा रेडी',   // "nova ready" Devanagari
  ];

  // Echo-filter: transcripts that are too similar to what Nova just said.
  // Checked before forwarding a command to sendMessage().
  // Covers the activation reply and common STT variants of it.
  const ECHO_PHRASES = [
    'main ready hoon',
    'main ready hun',
    'ready hoon',
    'ready hun',
    'kya madad',
    'madad kar sakta',
    'aapki kya',
  ];

  // ── State ────────────────────────────────────────────────────
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const _supported = Boolean(SpeechRecognition);

  let _enabled         = false;  // user has turned on ready mode
  let _wakeRec         = null;   // SpeechRecognition for wake phrase detection
  let _isWakeListening = false;  // wake rec is currently running
  let _readyTimer      = null;   // inactivity timeout handle
  let _restartTimer    = null;   // delayed restart handle
  let _activated       = false;  // currently in an active command session
  let _commandMicOpen  = false;  // startListening() was called this session
  let _ttsCooldownActive = false; // in the post-TTS cooldown window

  // ── Public API ───────────────────────────────────────────────
  window.novaWakeMode = {
    get supported()          { return _supported; },
    get enabled()            { return _enabled; },
    get isWakeListening()    { return _isWakeListening; },
    get activated()          { return _activated; },
    toggle() { if (_enabled) _stop(); else _start(); },
    start()  { _start(); },
    stop()   { _stop(); },
  };

  // ── Helper ───────────────────────────────────────────────────
  function _hasFn(name) { return typeof window[name] === 'function'; }

  function _fireEvent(name, detail) {
    window.dispatchEvent(new CustomEvent(name, { detail, bubbles: false }));
  }

  // ── Phrase matching ──────────────────────────────────────────
  function _isActivationPhrase(text) {
    const t = text.toLowerCase().trim();
    return ACTIVATION_PHRASES.some(p => t.includes(p));
  }

  /** True when the transcript looks like Nova's own activation reply echo. */
  function _isEchoOfActivationReply(text) {
    const t = text.toLowerCase().trim();
    return ECHO_PHRASES.some(p => t.includes(p));
  }

  // ── Inactivity timer ─────────────────────────────────────────
  function _clearReadyTimer() {
    if (_readyTimer) { clearTimeout(_readyTimer); _readyTimer = null; }
  }

  function _startReadyTimer() {
    _clearReadyTimer();
    _readyTimer = setTimeout(() => {
      if (_activated) {
        _deactivate('timeout');
        if (_enabled) _scheduleRestart(RESTART_DELAY_MS);
      }
    }, READY_TIMEOUT_MS);
  }

  // ── Deactivate helper (single place to reset session state) ──
  function _deactivate(reason) {
    _activated       = false;
    _commandMicOpen  = false;
    _ttsCooldownActive = false;
    _clearReadyTimer();
    if (window.novaVoiceState && window.novaVoiceState.current === 'ready') {
      window.novaVoiceState.set('idle');
    }
    _fireEvent('nova:wakemode', { action: reason || 'deactivated' });
  }

  // ── Wake rec restart scheduling ───────────────────────────────
  function _scheduleRestart(delayMs) {
    if (_restartTimer) clearTimeout(_restartTimer);
    _restartTimer = setTimeout(() => {
      if (_enabled && !_isWakeListening && !_activated) {
        _startWakeRec();
      }
    }, delayMs);
  }

  // ── Build and start the continuous wake recognition session ───
  function _startWakeRec() {
    if (!_supported || _isWakeListening || _activated) return;

    const vs = window.novaVoiceState?.current;
    if (vs === 'listening') {
      // Main mic is open — try again shortly
      _scheduleRestart(1200);
      return;
    }

    _wakeRec = new SpeechRecognition();
    _wakeRec.lang            = 'hi-IN';
    _wakeRec.continuous      = true;
    _wakeRec.interimResults  = true;
    _wakeRec.maxAlternatives = 1;

    _wakeRec.onstart = () => {
      _isWakeListening = true;
      _fireEvent('nova:wakemode', { action: 'wake_listening_start' });
    };

    _wakeRec.onresult = (event) => {
      // Only process if we are still in wake-listening mode (not activated)
      if (_activated) return;

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0].transcript;
        if (_isActivationPhrase(transcript)) {
          _stopWakeRec(false);
          _activate();
          return;
        }
      }
    };

    _wakeRec.onerror = (event) => {
      _isWakeListening = false;
      _wakeRec = null;
      if (event.error === 'not-allowed' || event.error === 'audio-capture') {
        _stop();
        _fireEvent('nova:wakemode', { action: 'mic_denied', error: event.error });
        return;
      }
      if (_enabled && !_activated) _scheduleRestart(RESTART_DELAY_MS);
    };

    _wakeRec.onend = () => {
      _isWakeListening = false;
      _wakeRec = null;
      if (_enabled && !_activated) _scheduleRestart(RESTART_DELAY_MS);
    };

    try {
      _wakeRec.start();
    } catch {
      _isWakeListening = false;
      _wakeRec = null;
      if (_enabled) _scheduleRestart(RESTART_DELAY_MS * 2);
    }
  }

  // ── Stop the wake recognition session ─────────────────────────
  function _stopWakeRec(andScheduleRestart) {
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    if (_wakeRec) {
      try { _wakeRec.stop(); } catch { /* ignore */ }
      _wakeRec = null;
    }
    _isWakeListening = false;
    if (andScheduleRestart && _enabled && !_activated) {
      _scheduleRestart(RESTART_DELAY_MS);
    }
  }

  // ── Activation flow ───────────────────────────────────────────
  function _activate() {
    if (_activated) return;   // double-activation guard

    _activated       = true;
    _commandMicOpen  = false;
    _ttsCooldownActive = false;
    _clearReadyTimer();

    if (window.novaVoiceState) window.novaVoiceState.set('ready');
    _fireEvent('nova:wakemode', { action: 'activated' });

    // Show the reply in chat immediately (visual feedback even if TTS is off)
    if (_hasFn('addMessage')) window.addMessage(ACTIVATION_REPLY, 'bot');

    _speakActivationReply();
  }

  /**
   * Speak the activation reply and open the command mic only after TTS ends.
   *
   * We build the utterance directly here (instead of calling window.speak())
   * so we can attach onstart / onend handlers before the utterance queues.
   * This avoids the race condition in voice_state.js's one-shot intercept.
   *
   * If TTS is disabled (auto_speak off), we still wait TTS_COOLDOWN_MS
   * (a short pause to simulate "thinking") before opening the mic.
   */
  function _speakActivationReply() {
    const ttsEnabled = _hasFn('speak') &&
                       typeof getPref === 'function' &&
                       getPref('auto_speak') &&
                       ('speechSynthesis' in window);

    if (!ttsEnabled) {
      // No TTS — open mic after a brief pause so the DOM bubble renders first
      setTimeout(() => _openCommandMicAfterCooldown(), 300);
      return;
    }

    // Build utterance with direct lifecycle hooks
    const utterance = new SpeechSynthesisUtterance(ACTIVATION_REPLY);
    utterance.rate   = 0.92;
    utterance.pitch  = 1;
    utterance.volume = 1;

    utterance.onstart = () => {
      // Keep wake rec stopped while we're speaking
      if (_isWakeListening) _stopWakeRec(false);
    };

    utterance.onend = () => {
      // TTS finished — wait for the acoustic tail to clear before opening mic
      _openCommandMicAfterCooldown();
    };

    utterance.onerror = () => {
      // TTS failed — open mic anyway after a short pause
      setTimeout(() => _openCommandMicAfterCooldown(), 500);
    };

    // Pick a voice (same logic as script.js speak())
    const voices     = speechSynthesis.getVoices();
    const hiVoice    = voices.find(v => v.lang === 'hi-IN');
    const enInVoice  = voices.find(v => v.lang === 'en-IN');
    const enVoice    = voices.find(v => v.lang.startsWith('en'));
    utterance.voice  = hiVoice || enInVoice || enVoice || null;
    utterance.lang   = utterance.voice?.lang || 'en-IN';

    // Cancel any ongoing speech first
    speechSynthesis.cancel();

    if (voices.length === 0) {
      // Voices not loaded yet — wait for them, then speak
      speechSynthesis.addEventListener('voiceschanged', () => {
        const vs2     = speechSynthesis.getVoices();
        const hi2     = vs2.find(v => v.lang === 'hi-IN');
        const enIn2   = vs2.find(v => v.lang === 'en-IN');
        const en2     = vs2.find(v => v.lang.startsWith('en'));
        utterance.voice = hi2 || enIn2 || en2 || null;
        utterance.lang  = utterance.voice?.lang || 'en-IN';
        speechSynthesis.speak(utterance);
      }, { once: true });

      // Safety fallback: if voiceschanged never fires, open mic after 4 s
      setTimeout(() => {
        if (_activated && !_commandMicOpen) _openCommandMicAfterCooldown();
      }, 4000);
    } else {
      speechSynthesis.speak(utterance);

      // Safety fallback: if onend never fires (browser bug), open mic after 6 s
      setTimeout(() => {
        if (_activated && !_commandMicOpen) _openCommandMicAfterCooldown();
      }, 6000);
    }
  }

  /**
   * Wait TTS_COOLDOWN_MS then open the command mic.
   * The cooldown lets the microphone "hear" nothing while the speaker tail
   * is still present in the room, preventing echo transcription.
   */
  function _openCommandMicAfterCooldown() {
    if (!_activated || _commandMicOpen) return;

    _ttsCooldownActive = true;
    setTimeout(() => {
      _ttsCooldownActive = false;
      _openCommandMic();
    }, TTS_COOLDOWN_MS);
  }

  // ── Open mic for the command ──────────────────────────────────
  function _openCommandMic() {
    if (!_activated || _commandMicOpen) return;

    _commandMicOpen = true;
    _startReadyTimer();   // start the inactivity countdown

    // Brief gap so any residual audio fully clears before the new session starts
    setTimeout(() => {
      if (!_activated) return;
      if (_hasFn('startListening')) {
        window.startListening();
      }
    }, 100);
  }

  // ── voicestate listener ───────────────────────────────────────
  window.addEventListener('nova:voicestate', (e) => {
    const state = e.detail.state;

    if (state === 'idle' && _enabled) {
      if (_activated) {
        // Command cycle complete — deactivate and restart wake loop
        _deactivate('command_complete');
        _scheduleRestart(RESTART_DELAY_MS);
      } else if (!_isWakeListening) {
        _scheduleRestart(RESTART_DELAY_MS);
      }
    }

    // Main mic opened → make sure wake rec is stopped and no restart pending
    if (state === 'listening') {
      if (_isWakeListening) _stopWakeRec(false);
      if (_restartTimer)  { clearTimeout(_restartTimer); _restartTimer = null; }
    }
  });

  // ── Echo guard — installed on startListening ──────────────────
  // We wrap startListening() so that when the command mic fires, any
  // transcript that is Nova's own activation reply is silently discarded
  // instead of being sent to /chat.
  //
  // This runs ONCE at load time and patches window.startListening.
  // The patch only filters during an active wake session (_activated = true).
  (function _installEchoGuard() {
    if (typeof window.startListening !== 'function') return;

    const _originalStartListening = window.startListening;

    window.startListening = function startListeningWithEchoGuard() {
      // Call the original to set up recognition
      _originalStartListening();

      // Patch the onresult handler of the newly created recognition object
      // to intercept echo transcripts before they reach sendMessage().
      // We do this via a short setTimeout so the recognition object is
      // constructed first (startListening creates it synchronously).
      setTimeout(() => {
        // `recognition` is exposed on window._novaRec by startListening() in script.js
        const rec = window._novaRec;
        if (!rec || !rec.onresult) return;

        const _origOnResult = rec.onresult;
        rec.onresult = function echoFilteredOnResult(event) {
          // If we're not in a wake session, pass through unchanged
          if (!_activated) {
            return _origOnResult.call(this, event);
          }

          // Check if the final transcript is an echo of Nova's activation reply
          let finalTranscript = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            if (event.results[i].isFinal) {
              finalTranscript += event.results[i][0].transcript;
            }
          }

          if (finalTranscript && _isEchoOfActivationReply(finalTranscript)) {
            // Discard — this is Nova's own TTS being picked up by the mic
            console.debug('[wake_mode] Echo filtered:', finalTranscript);
            return;  // do NOT call original; mic will stay open
          }

          return _origOnResult.call(this, event);
        };
      }, 0);
    };
  })();

  // ── Enable / Disable ─────────────────────────────────────────
  async function _start() {
    if (!_supported) {
      _fireEvent('nova:wakemode', { action: 'unsupported' });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(t => t.stop());
    } catch (err) {
      _fireEvent('nova:wakemode', { action: 'mic_denied', error: err.name });
      return;
    }
    _enabled = true;
    _fireEvent('nova:wakemode', { action: 'enabled' });
    _startWakeRec();
  }

  function _stop() {
    _enabled       = false;
    _activated     = false;
    _commandMicOpen = false;
    _ttsCooldownActive = false;
    _clearReadyTimer();
    if (_restartTimer) { clearTimeout(_restartTimer); _restartTimer = null; }
    _stopWakeRec(false);
    if (window.novaVoiceState && window.novaVoiceState.current === 'ready') {
      window.novaVoiceState.set('idle');
    }
    _fireEvent('nova:wakemode', { action: 'disabled' });
  }

})();
